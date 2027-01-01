import { Inject, Injectable } from '@nestjs/common';
import { SECOND_ID_NAMES, type SecondIdType, type idCardReadRequest, type idCardRequest } from '@newwin/contracts';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { completedYears } from '../../common/age';
import { todayIst } from '../../common/dates';
import { AppError, invalid, isUniqueViolation } from '../../common/errors';
import { log } from '../../common/logger';
import { CONFIG, type AppConfig } from '../../config/config';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { FieldCipher, hmacBase64Url } from '../auth/crypto';
import { nameSimilarity, normalizeIdentifier } from '../customers/identifiers';
import { FileStorage } from '../files/file-storage';
import { FilesService } from '../files/files.service';
import { SettingsService } from '../settings/settings.service';
import { AadhaarImageProcessor } from '../walk-ins/aadhaar-image';
import { DuplicatesService } from './duplicates.service';
import { parseIdCard } from './id-card-text';
import { columnOf, keyOf, personOf, type Subject } from './subject';

/** The customer document that shows this card. */
const documentOf = (t: SecondIdType) => (t === 'voter_id' ? ('voter_id_front' as const) : t);
/** One card for a whole family: the same number on two customers is not a duplicate. */
const SHARED: ReadonlySet<SecondIdType> = new Set(['ration_card']);

/**
 * The second ID (C-05): any one of five cards. Its words are read on this server from the photo, or
 * typed. The number is stored encrypted; the screen gets it masked.
 */
@Injectable()
export class IdCardsService {
  private readonly cipher: FieldCipher;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly files: FilesService,
    private readonly storage: FileStorage,
    private readonly images: AadhaarImageProcessor,
    private readonly duplicates: DuplicatesService,
  ) {
    this.cipher = new FieldCipher(config.keys.field);
  }

  allowed(db: Executor = this.db) {
    return this.settings.get<SecondIdType[]>('second_id_types', db);
  }

  /** The words on a photo the caller uploaded, sorted into the boxes of that card. Saves nothing. */
  async read(ctx: RequestContext, b: z.infer<typeof idCardReadRequest>) {
    const f = await this.files.visible(ctx.principal!, b.file_id);
    if (!f || f.classification !== 'identity' || !f.mime_type.startsWith('image/')) throw invalid('file_id', 'Upload the photo of the card first');
    const text = await this.images.readText(await this.storage.open(f), ctx.requestId);
    const found = parseIdCard(b.id_type, text);
    // Which boxes were filled, never what is in them.
    log.info('id card read', { request_id: ctx.requestId, id_type: b.id_type, fields_read: Object.keys(found).length });
    return { ...found, fields_read: Object.keys(found) };
  }

  private index(type: SecondIdType, value: string): Buffer | null {
    return SHARED.has(type) ? null : Buffer.from(hmacBase64Url(this.config.keys.index, `${type}:${value}`), 'base64url');
  }

  private async holder(db: Executor, type: SecondIdType, index: Buffer | null): Promise<string | null> {
    if (!index) return null;
    const r = await db.selectFrom('customer_identifiers').select('customer_id').where('id_type', '=', type).where('blind_index', '=', index).where('superseded_at', 'is', null).executeTakeFirst();
    return r?.customer_id ?? null;
  }

  /** The caller has checked that this person is in scope and can still be changed. */
  async save(ctx: RequestContext, trx: Executor, s: Subject, b: z.infer<typeof idCardRequest>) {
    if (!(await this.allowed(trx)).includes(b.id_type)) throw invalid('id_type', `${SECOND_ID_NAMES[b.id_type]} is not accepted as a second ID`);
    const n = normalizeIdentifier(b.id_type, b.number);
    const today = todayIst();
    if (b.valid_until && b.valid_until < today) throw invalid('valid_until', `This ${SECOND_ID_NAMES[b.id_type].toLowerCase()} is out of date. Ask for another ID`);
    const person = await personOf(trx, s);
    const index = this.index(b.id_type, n.plain!);
    const holder = await this.holder(trx, b.id_type, index);
    if (holder && !(s.kind === 'customer' && holder === s.id)) throw await this.duplicates.strong(ctx, s, b.id_type, holder);
    const old = await trx.selectFrom('id_cards').select(['id', 'file_id']).where(columnOf(s), '=', s.id).where('id_type', '=', b.id_type).where('is_current', '=', true).executeTakeFirst();
    const fileId = b.file_id ?? old?.file_id ?? null;
    if (b.file_id) {
      const f = await this.files.visible(ctx.principal!, b.file_id, trx);
      if (!f || f.classification !== 'identity') throw invalid('file_id', 'Upload the photo of the card first');
      if (f.scan_status === 'infected') throw new AppError(409, 'file_unusable', { detail: 'The virus scan rejected this file' });
      const elsewhere = await trx
        .selectFrom('id_cards')
        .select('id')
        .where('file_id', '=', b.file_id)
        .where((eb) => eb.or([eb(columnOf(s), 'is', null), eb(columnOf(s), '!=', s.id)]))
        .executeTakeFirst();
      if (elsewhere) throw new AppError(409, 'file_unusable', { detail: 'This file belongs to another record' });
    }

    const same = (name: string | null | undefined) => (name ? nameSimilarity(name, person.full_name) === 'match' : null);
    // A ration card may be in another family member's name: this person must be on its list.
    const nameMatch = b.id_type === 'ration_card' ? same(b.name_on_card) || b.family.some((m) => same(m.full_name)) || (b.name_on_card || b.family.length ? false : null) : same(b.name_on_card);
    const age = b.age_on_card ?? null;
    const dobMatch = b.date_of_birth ? b.date_of_birth === person.date_of_birth : age !== null ? completedYears(person.date_of_birth, today) - age >= 0 : null;
    if (old) await trx.updateTable('id_cards').set({ is_current: false }).where('id', '=', old.id).execute();
    const id = randomUUID();
    const aad = `id_card:${id}`;
    await trx
      .insertInto('id_cards')
      .values({
        id,
        ...keyOf(s),
        id_type: b.id_type,
        masked_value: n.masked,
        value_enc: this.cipher.encrypt(n.plain!, aad),
        enc_aad: aad,
        blind_index: index,
        name_on_card: b.name_on_card ?? null,
        relative_name: b.relative_name ?? null,
        date_of_birth: b.date_of_birth ?? null,
        age_on_card: age,
        address: b.address ?? null,
        valid_until: b.valid_until ?? null,
        family: JSON.stringify(b.family),
        file_id: fileId,
        read_from_photo: b.read_from_photo && b.file_id !== null,
        name_match: nameMatch,
        dob_match: dobMatch,
        added_by: ctx.principal!.userId,
      })
      .execute();
    if (s.kind === 'customer') await this.toCustomer(trx, s.id, { id_type: b.id_type, plain: n.plain!, masked: n.masked, file_id: fileId, added_by: ctx.principal!.userId });
    await this.audit.write(ctx, { action: `${s.kind}.id_card`, entityType: s.kind, entityId: s.id, after: { id_type: b.id_type, masked: n.masked, file_id: fileId, read_from_photo: b.read_from_photo, name_match: nameMatch, dob_match: dobMatch } }, trx);
    return { id, id_type: b.id_type, masked: n.masked, name_match: nameMatch, dob_match: dobMatch };
  }

  /** The number among the customer's IDs and the photo among the documents, where every other page looks. */
  private async toCustomer(trx: Executor, customerId: string, c: { id_type: SecondIdType; plain: string; masked: string; file_id: string | null; added_by: string }) {
    await trx.updateTable('customer_identifiers').set({ superseded_at: new Date() }).where('customer_id', '=', customerId).where('id_type', '=', c.id_type).where('superseded_at', 'is', null).execute();
    try {
      await trx
        .insertInto('customer_identifiers')
        .values({ customer_id: customerId, id_type: c.id_type, masked_value: c.masked, value_enc: this.cipher.encrypt(c.plain, `identifier:${c.id_type}:${customerId}`), blind_index: this.index(c.id_type, c.plain), key_version: FieldCipher.KEY_VERSION })
        .execute();
    } catch (err) {
      if (isUniqueViolation(err, 'ux_identifier_blind')) throw new AppError(409, 'duplicate_strong');
      throw err;
    }
    if (!c.file_id) return;
    const type = documentOf(c.id_type);
    const known = await trx.selectFrom('customer_documents').select('id').where('customer_id', '=', customerId).where('file_id', '=', c.file_id).where('is_current', '=', true).executeTakeFirst();
    if (known) return;
    const last = await trx.selectFrom('customer_documents').select((eb) => eb.fn.max('version').as('v')).where('customer_id', '=', customerId).where('document_type', '=', type).executeTakeFirst();
    await trx.updateTable('customer_documents').set({ is_current: false }).where('customer_id', '=', customerId).where('document_type', '=', type).where('is_current', '=', true).execute();
    await trx.insertInto('customer_documents').values({ customer_id: customerId, document_type: type, file_id: c.file_id, version: Number(last?.v ?? 0) + 1, is_current: true, is_masked: false, uploaded_by: c.added_by }).execute();
  }

  /** Everything given at the walk-in belongs to the customer made from it: nobody asks again. */
  async carryOver(ctx: RequestContext, trx: Executor, walkInId: string, customerId: string) {
    const cards = await trx.selectFrom('id_cards').selectAll().where('walk_in_id', '=', walkInId).where('is_current', '=', true).execute();
    for (const c of cards) {
      const type = c.id_type as SecondIdType;
      const plain = this.cipher.decrypt(c.value_enc, c.enc_aad).toString('utf8');
      const holder = await this.holder(trx, type, this.index(type, plain));
      if (holder) throw await this.duplicates.strong(ctx, { kind: 'walk_in', id: walkInId }, type, holder);
      await this.toCustomer(trx, customerId, { id_type: type, plain, masked: c.masked_value, file_id: c.file_id, added_by: c.added_by });
    }
    await trx.updateTable('id_cards').set({ customer_id: customerId }).where('walk_in_id', '=', walkInId).execute();
  }

  /** Masked, for the screen. Newest first. */
  list(s: Subject, db: Executor = this.db) {
    return db
      .selectFrom('id_cards as i')
      .innerJoin('users as u', 'u.id', 'i.added_by')
      .select(['i.id', 'i.id_type', 'i.masked_value', 'i.name_on_card', 'i.relative_name', 'i.date_of_birth', 'i.age_on_card', 'i.address', 'i.valid_until', 'i.family', 'i.file_id', 'i.read_from_photo', 'i.name_match', 'i.dob_match', 'i.added_at', 'u.full_name as added_by_name'])
      .where(s.kind === 'customer' ? 'i.customer_id' : 'i.walk_in_id', '=', s.id)
      .where('i.is_current', '=', true)
      .orderBy('i.added_at', 'desc')
      .execute();
  }

  /** The PAN, opened for a credit check. Null when none is on record. */
  async pan(s: Subject): Promise<string | null> {
    if (s.kind === 'customer') {
      const row = await this.db.selectFrom('customer_identifiers').select('value_enc').where('customer_id', '=', s.id).where('id_type', '=', 'pan').where('superseded_at', 'is', null).executeTakeFirst();
      return row?.value_enc ? this.cipher.decrypt(row.value_enc, `identifier:pan:${s.id}`).toString('utf8') : null;
    }
    const row = await this.db.selectFrom('id_cards').select(['value_enc', 'enc_aad']).where('walk_in_id', '=', s.id).where('id_type', '=', 'pan').where('is_current', '=', true).executeTakeFirst();
    return row ? this.cipher.decrypt(row.value_enc, row.enc_aad).toString('utf8') : null;
  }
}
