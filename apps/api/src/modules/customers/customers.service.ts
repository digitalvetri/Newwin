import { Inject, Injectable } from '@nestjs/common';
import type {
  aadhaarAddressRequest,
  addressPutRequest,
  branchMoveRequest,
  coBorrowerRequest,
  creditPullRequest,
  customerListQuery,
  customerMapQuery,
  customerPatchRequest,
  familyIncomeRequest,
  housePinRequest,
  idCardRequest,
  identifierPutRequest,
  tryLoanQuery,
} from '@newwin/contracts';
import Decimal from 'decimal.js';
import { sql, type Insertable } from 'kysely';
import type { z } from 'zod';
import { assertOldEnough } from '../../common/age';
import type { Principal, RequestContext } from '../../common/access';
import { notifyAdmins } from '../../common/admins';
import { AuditService } from '../../common/audit.service';
import { todayIst } from '../../common/dates';
import { AppError, conflict, invalid, notFound } from '../../common/errors';
import { mobileFor } from '../../common/mobile';
import { decodeOffsetCursor, likePattern, pageResult, mobileLike } from '../../common/pagination';
import { ScopeService } from '../../common/scope.service';
import { CONFIG, type AppConfig } from '../../config/config';
import { DATABASE, type Database, type Executor } from '../../db/database';
import type { DB } from '../../db/schema';
import { CreditBureauService } from '../credit/credit-bureau.service';
import { FilesService } from '../files/files.service';
import { DuplicatesService } from '../people/duplicates.service';
import { IdCardsService } from '../people/id-cards.service';
import type { RepaymentRules } from '../people/repayment';
import { RepaymentService } from '../people/repayment.service';
import { StatementsService } from '../people/statements.service';
import { SettingsService } from '../settings/settings.service';
import { aadhaarChanged, aadhaarOf } from '../verifications/aadhaar-rule';
import { refusesMock, shownAs } from '../verifications/shown';
import { normalizeIdentifier } from './identifiers';

type Warning = { code: string; message: string };
const POSSIBLE: Warning = { code: 'duplicate_possible', message: 'A customer with these details may already exist. Request a review.' };
const SHARED_MOBILE: Warning = { code: 'shared_mobile', message: 'Another customer uses this mobile number. Families often share a phone.' };

/** The registration form's parts, in order (C-08), as v_customer_ready names them. */
const PARTS = ['personal', 'documents', 'address', 'family', 'co_borrower'] as const;

type AddressRow = Insertable<DB['customer_addresses']>;
/** A stored date compares with a typed one as YYYY-MM-DD. */
const isoOf = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v);

interface NewCustomer {
  full_name: string;
  date_of_birth: string;
  primary_mobile: string;
  branch_id: string;
  duplicate_ack: boolean;
}

/**
 * Customer registration and profile (§9, §27.9). Every method checks the caller's scope first and
 * answers 404 outside it (§4.3). Agents reached only through a loan they collect (rule 5) get a
 * short profile and cannot edit.
 */
@Injectable()
export class CustomersService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly files: FilesService,
    private readonly credit: CreditBureauService,
    private readonly duplicates: DuplicatesService,
    private readonly idCards: IdCardsService,
    private readonly statements: StatementsService,
    private readonly repayment: RepaymentService,
  ) {}

  /** Full access or 404, inside the caller's transaction, with the customer row locked. */
  private async editable(principal: Principal, id: string, trx: Executor) {
    if ((await this.scope.customerAccess(principal, id, trx)) !== 'full') throw notFound();
    const c = await trx.selectFrom('customers').selectAll().where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
    if (c.status === 'merged') throw new AppError(409, 'customer_merged');
    return c;
  }

  // ---------- List ----------

  async list(principal: Principal, q: z.infer<typeof customerListQuery>) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const scope = this.scope.of(principal);
    let base = this.db.selectFrom('customers as c').innerJoin('branches as b', 'b.id', 'c.branch_id').leftJoin('centers as ct', 'ct.id', 'c.center_id');
    if (!scope.all) {
      base = base.where(
        'c.id',
        'in',
        sql<string>`(SELECT id FROM (${this.scope.customersFull(scope)} UNION ${this.scope.customersViaCollection(scope)}) s)`,
      );
    }
    if (q.agent_id) base = base.where('c.id', 'in', sql<string>`(SELECT id FROM (${this.scope.customersFull(q.agent_id)}) s)`);
    if (q.branch_id) base = base.where('c.branch_id', '=', q.branch_id);
    if (q.center_id) base = base.where('c.center_id', '=', q.center_id);
    base = base.where('c.status', '=', q.status ?? 'active');
    if (q.ready) base = base.where('c.id', 'in', sql<string>`(SELECT customer_id FROM v_customer_ready WHERE is_ready = ${q.ready === 'yes'})`);
    if (q.q) {
      // NWC-1001, nwc1001 or 1001 (C-06); a mobile with its space, or a part of it; or a name.
      const digits = q.q.replace(/\s/g, '');
      const number = /^(?:nwc-?)?0*(\d{1,12})$/i.exec(digits)?.[1];
      const name = likePattern(q.q);
      base = base.where((eb) =>
        eb.or([
          eb('c.full_name', 'ilike', name),
          eb('c.customer_code', 'ilike', name),
          ...(number ? [eb(sql<string>`(substring(c.customer_code FROM '^NWC-0*(\\d{1,12})$'))::bigint`, '=', number)] : []),
          ...(/^\d{4,10}$/.test(digits) ? [eb('c.primary_mobile', 'like', mobileLike(principal, digits))] : []),
        ]),
      );
    }
    const total = Number((await base.select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n);
    const found = await base
      .select([
        'c.id', 'c.customer_code', 'c.full_name', 'c.primary_mobile', 'c.status', 'c.photo_file_id', 'c.created_at', 'b.name as branch', 'ct.name as center',
        sql<number>`(SELECT count(*)::int FROM loans l WHERE l.customer_id = c.id AND l.status = 'active')`.as('active_loans'),
      ])
      .orderBy('c.created_at', 'desc')
      .orderBy('c.id')
      .limit(page.limit)
      .offset(page.offset)
      .execute();
    const ready = await this.readiness(found.map((c) => c.id));
    const rows = found.map((c) => ({ ...c, primary_mobile: mobileFor(principal, c.primary_mobile), readiness: ready.get(c.id)! }));
    return pageResult(rows, page, total);
  }

  /** Ready for a loan, or what is still missing (C-08). One place for the list, the page and the application. */
  async readiness(ids: string[], db: Executor = this.db) {
    const rows = ids.length ? await db.selectFrom('v_customer_ready').selectAll().where('customer_id', 'in', ids).execute() : [];
    return new Map(
      rows.map((v) => {
        const done = v.parts_done ?? [];
        return [v.customer_id!, { is_ready: v.is_ready!, missing: v.missing ?? [], parts_done: done, parts: PARTS.length, first_open: PARTS.find((p) => !done.includes(p)) ?? null }] as const;
      }),
    );
  }

  /** Whether a person read from an Aadhaar may already be a customer: the same birthday and nearly the same name (C-04 point 8). */
  async alreadyThere(principal: Principal, d: { full_name?: string | undefined; date_of_birth?: string | undefined }) {
    if (!d.full_name || !d.date_of_birth) return null;
    const threshold = await this.similarityThreshold();
    const found = await sql<{ id: string; customer_code: string }>`
      SELECT id, customer_code FROM customers WHERE status <> 'merged' AND date_of_birth = ${d.date_of_birth} AND similarity(full_name, ${d.full_name}) >= ${threshold}
       ORDER BY similarity(full_name, ${d.full_name}) DESC LIMIT 5`.execute(this.db);
    if (!found.rows.length) return null;
    const id = await this.duplicates.inScopeId(principal, found.rows.map((x) => x.id), this.db);
    const own = found.rows.find((x) => x.id === id);
    return { id: own?.id ?? null, customer_code: own?.customer_code ?? null };
  }

  private async similarityThreshold(): Promise<number> {
    return (await this.settings.get<number>('duplicate_name_similarity')) / 100;
  }

  // ---------- Create ----------

  /** Called only by the registration of a checked walk-in: nobody can add a customer any other way (C-06). */
  async createIn(trx: Executor, ctx: RequestContext, b: NewCustomer) {
    const principal = ctx.principal!;
    await assertOldEnough(this.settings, b.date_of_birth, trx);
    {
      const sameMobile = await trx.selectFrom('customers').select(['id', 'date_of_birth']).where('primary_mobile', '=', b.primary_mobile).where('status', '!=', 'merged').execute();
      const mobileAndDob = sameMobile.filter((c) => c.date_of_birth === b.date_of_birth).map((c) => c.id);
      if (mobileAndDob.length && !b.duplicate_ack) {
        throw new AppError(409, 'duplicate_possible', { existingCustomerId: await this.duplicates.inScopeId(principal, mobileAndDob, trx) });
      }

      const seq = await trx
        .updateTable('number_sequences')
        .set({ last_value: sql<string>`last_value + 1` })
        .where('scope', '=', 'customer')
        .returning(['prefix', 'last_value', 'pad_length'])
        .executeTakeFirst();
      if (!seq) throw new Error('number_sequences has no customer row; run the migrations');
      const code = `${seq.prefix}${String(seq.last_value).padStart(seq.pad_length, '0')}`;
      const org = await trx.selectFrom('branches').select('organization_id').where('id', '=', b.branch_id).executeTakeFirstOrThrow();
      const row = await trx
        .insertInto('customers')
        .values({
          customer_code: code,
          organization_id: org.organization_id,
          branch_id: b.branch_id,
          full_name: b.full_name,
          date_of_birth: b.date_of_birth,
          primary_mobile: b.primary_mobile,
          created_by: principal.userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'customer.create', entityType: 'customer', entityId: row.id, after: { customer_code: code, ...b } }, trx);

      const warnings: Warning[] = [];
      if (mobileAndDob.length) {
        await this.duplicates.raiseReview(ctx, trx, row.id, 'mobile_and_dob', mobileAndDob);
        warnings.push(POSSIBLE);
      } else if (sameMobile.length) {
        warnings.push(SHARED_MOBILE);
      }
      return { data: { id: row.id, customer_code: code }, warnings };
    }
  }

  // ---------- Read ----------

  async tryLoan(ctx: RequestContext, id: string, q: z.infer<typeof tryLoanQuery>) {
    if ((await this.scope.customerAccess(ctx.principal!, id)) !== 'full') throw notFound();
    return this.repayment.tryLoan({ kind: 'customer', id }, q);
  }

  async get(ctx: RequestContext, id: string) {
    const principal = ctx.principal!;
    const access = await this.scope.customerAccess(principal, id);
    if (!access) throw notFound();
    const c = await this.db
      .selectFrom('customers as c')
      .innerJoin('branches as b', 'b.id', 'c.branch_id')
      .leftJoin('centers as ct', 'ct.id', 'c.center_id')
      .leftJoin('files as pf', 'pf.id', 'c.photo_file_id')
      .leftJoin('users as pu', 'pu.id', 'pf.uploaded_by')
      .selectAll('c')
      .select(['b.name as branch_name', 'ct.name as center_name', 'pf.created_at as photo_at', 'pu.full_name as photo_by', sql<number>`date_part('year', age(business_today(), c.date_of_birth))::int`.as('age')])
      .where('c.id', '=', id)
      .executeTakeFirstOrThrow();
    const primary_mobile = mobileFor(principal, c.primary_mobile);
    if (access === 'collection_only') {
      // §4.3 rule 5: enough to collect, nothing more.
      return { id: c.id, customer_code: c.customer_code, full_name: c.full_name, primary_mobile, center_name: c.center_name, access };
    }

    const by = <T extends 'nominees' | 'guarantors'>(t: T) => this.db.selectFrom(t as 'nominees').selectAll().where('customer_id', '=', id).orderBy('created_at', 'desc').execute();
    const [addresses, identifiers, nominees, guarantors, coBorrower, family, housing, assets, income, consents, documents, pin, loans] = await Promise.all([
      this.db.selectFrom('customer_addresses').selectAll().where('customer_id', '=', id).orderBy('created_at', 'desc').execute(),
      this.db.selectFrom('customer_identifiers').select(['id_type', 'masked_value', 'created_at', 'superseded_at']).where('customer_id', '=', id).orderBy('created_at', 'desc').execute(),
      by('nominees'),
      by('guarantors'),
      this.db.selectFrom('co_borrowers').selectAll().where('customer_id', '=', id).where('is_current', '=', true).executeTakeFirst(),
      this.db.selectFrom('family_members').selectAll().where('customer_id', '=', id).orderBy('serial_no').execute(),
      this.db.selectFrom('housing_assessments').select(['pucca_tile_flooring', 'pucca_cement_flooring', 'patra_roof_wall', 'pucca_with_slab', 'assessed_at']).where('customer_id', '=', id).orderBy('assessed_at', 'desc').limit(1).executeTakeFirst(),
      this.db.selectFrom('customer_assets').selectAll().where('customer_id', '=', id).orderBy('asset_type').execute(),
      this.db.selectFrom('income_assessments').selectAll().where('customer_id', '=', id).orderBy('assessed_at', 'desc').execute(),
      this.db.selectFrom('consent_records').selectAll().where('customer_id', '=', id).orderBy('granted_at', 'desc').execute(),
      this.db.selectFrom('customer_documents').select(['id', 'document_type', 'name', 'version', 'file_id', 'is_masked', 'uploaded_at']).where('customer_id', '=', id).where('is_current', '=', true).execute(),
      this.db
        .selectFrom('house_pins as h')
        .leftJoin('users as u', 'u.id', 'h.pinned_by')
        .select(['h.latitude', 'h.longitude', 'h.accuracy_m', 'h.moved_by_hand', 'h.pinned_at', 'u.full_name as pinned_by_name'])
        .where('h.customer_id', '=', id)
        .where('h.is_current', '=', true)
        .executeTakeFirst(),
      this.db.selectFrom('loans').select(({ fn }) => fn.countAll<string>().as('n')).where('customer_id', '=', id).executeTakeFirstOrThrow(),
    ]);
    const aadhaar = (await aadhaarOf(this.db, [id], refusesMock(this.config))).get(id)!;
    const subject = { kind: 'customer' as const, id };
    // ID cards, statements and scores: the Admin and the managers only (C-05).
    const checks = principal.permissions.has('verification.read')
      ? {
          id_cards: await this.idCards.list(subject),
          statement: (await this.statements.current(subject)) ?? null,
          credit: await this.credit.overview(ctx, subject),
          repayment: await this.repayment.of(subject),
        }
      : null;
    return {
      ...c,
      primary_mobile,
      alternate_mobile: mobileFor(principal, c.alternate_mobile),
      extra_mobiles: c.extra_mobiles.map((m) => mobileFor(principal, m)),
      access,
      /** Whether the Aadhaar can carry a loan (A6), and how it was checked (R-01). */
      aadhaar_check: { shown: shownAs(aadhaar.check ?? { status: 'not_submitted', reviewed_by: null, is_mock: false }), enough: aadhaar.why === null, why: aadhaar.why },
      identifiers: identifiers.map((i) => ({ type: i.id_type, masked: i.masked_value, current: !i.superseded_at, created_at: i.created_at })),
      addresses,
      house_pin: pin ?? null,
      co_borrower: coBorrower ? { ...coBorrower, phone: mobileFor(principal, coBorrower.phone) } : null,
      nominees: nominees.map((n) => ({ ...n, phone: mobileFor(principal, n.phone) })),
      guarantors: guarantors.map((n) => ({ ...n, phone: mobileFor(principal, n.phone) })),
      family,
      housing: housing ?? null,
      assets,
      income_assessments: income,
      consents,
      documents,
      id_types: await this.idCards.allowed(),
      checks,
      readiness: (await this.readiness([id])).get(id)!,
      loans: Number(loans.n),
    };
  }

  // ---------- Edit ----------

  async patch(ctx: RequestContext, id: string, b: z.infer<typeof customerPatchRequest>) {
    return this.db.transaction().execute(async (trx) => {
      const before = await this.editable(ctx.principal!, id, trx);
      if (before.version !== b.version) throw conflict('version_conflict');
      const { version: _v, correction_reason: reason, ...changes } = b;
      const signed = this.locked(before, Object.keys(changes).filter((k) => String((changes as Record<string, unknown>)[k] ?? '') !== String(isoOf((before as Record<string, unknown>)[k]) ?? '')), reason);
      const mobile = changes.primary_mobile ?? before.primary_mobile;
      const alt = changes.alternate_mobile === undefined ? before.alternate_mobile : changes.alternate_mobile;
      if (alt && alt === mobile) throw invalid('alternate_mobile', 'Use a number different from the primary mobile');
      const more = (changes.extra_mobiles ?? before.extra_mobiles).filter((m, i, all) => m !== mobile && m !== alt && all.indexOf(m) === i);
      if (changes.extra_mobiles && more.length !== changes.extra_mobiles.length) throw invalid('extra_mobiles', 'This number is already on the page');
      if (changes.date_of_birth) await assertOldEnough(this.settings, changes.date_of_birth, trx);
      if (changes.photo_file_id) {
        const f = await this.files.visible(ctx.principal!, changes.photo_file_id, trx);
        if (!f || f.classification !== 'photo') throw invalid('photo_file_id', 'Upload the photograph first');
      }
      if (changes.status && changes.status !== before.status) {
        if (before.status !== 'active' && before.status !== 'inactive') throw invalid('status', `A customer marked ${before.status} cannot be changed here`);
        if (changes.status === 'inactive') {
          const loan = await trx.selectFrom('loans').select('id').where('customer_id', '=', id).where('status', 'in', ['sanctioned', 'active']).limit(1).executeTakeFirst();
          const open = await trx
            .selectFrom('application_members as m')
            .innerJoin('loan_applications as a', 'a.id', 'm.application_id')
            .select('a.id')
            .where('m.customer_id', '=', id)
            .where('m.member_status', '!=', 'removed')
            .where('a.status', 'in', ['submitted', 'verification_pending', 'verification_completed', 'under_review', 'correction_required'])
            .limit(1)
            .executeTakeFirst();
          if (loan || open) throw conflict('customer_has_loan');
        }
      }
      const updated = await trx
        .updateTable('customers')
        .set({
          ...changes,
          // A corrected field did not come from the Aadhaar any more; a new number has not been compared with it.
          ...(signed.length ? { aadhaar_fields: before.aadhaar_fields.filter((f) => !signed.includes(f)) } : {}),
          ...(changes.primary_mobile && changes.primary_mobile !== before.primary_mobile ? { mobile_matches_aadhaar: null } : {}),
          version: before.version + 1,
          updated_at: new Date(),
        })
        .where('id', '=', id)
        .where('version', '=', b.version)
        .returning('version')
        .executeTakeFirst();
      if (!updated) throw conflict('version_conflict');
      if (changes.date_of_birth && String(changes.date_of_birth) !== String(before.date_of_birth).slice(0, 10)) await aadhaarChanged(trx, this.audit, ctx, id, 'date_of_birth');
      const beforeSubset = Object.fromEntries(Object.keys(changes).map((k) => [k, (before as Record<string, unknown>)[k]]));
      await this.audit.write(ctx, { action: 'customer.update', entityType: 'customer', entityId: id, before: beforeSubset, after: changes, reason: reason ?? null }, trx);
      return { id, version: updated.version };
    });
  }

  /** Which of these fields came from the checked Aadhaar. Correcting one needs a reason (C-04 point 5). */
  private locked(c: { aadhaar_fields: string[] }, fields: string[], reason: string | undefined): string[] {
    const signed = fields.filter((f) => c.aadhaar_fields.includes(f));
    if (signed.length && !reason) throw new AppError(422, 'aadhaar_locked', { errors: signed.map((field) => ({ field, message: 'This came from the Aadhaar. Write why it must change' })) });
    return signed;
  }

  private async replaceAddress(trx: Executor, id: string, type: 'present' | 'permanent', a: Omit<AddressRow, 'customer_id' | 'address_type'>) {
    await trx.updateTable('customer_addresses').set({ is_current: false }).where('customer_id', '=', id).where('address_type', '=', type).where('is_current', '=', true).execute();
    return trx.insertInto('customer_addresses').values({ ...a, customer_id: id, address_type: type }).returning('id').executeTakeFirstOrThrow();
  }

  private current(trx: Executor, id: string, type: 'present' | 'permanent') {
    return trx
      .selectFrom('customer_addresses')
      .select(['door_number', 'street', 'area', 'village', 'city', 'district', 'state', 'pin_code', 'landmark', 'residence_years', 'ownership_status', 'same_as_aadhaar'])
      .where('customer_id', '=', id)
      .where('address_type', '=', type)
      .where('is_current', '=', true)
      .executeTakeFirst();
  }

  /** Where the person lives now (C-08 part 3): typed, or the Aadhaar address by one tick. */
  async putAddress(ctx: RequestContext, id: string, b: z.infer<typeof addressPutRequest>) {
    const threshold = await this.similarityThreshold();
    return this.db.transaction().execute(async (trx) => {
      const c = await this.editable(ctx.principal!, id, trx);
      const lives = { residence_years: String(b.residence_years), ownership_status: b.ownership_status, same_as_aadhaar: b.same_as_aadhaar };
      let parts;
      if (b.same_as_aadhaar) {
        const card = await this.current(trx, id, 'permanent');
        if (!card) throw invalid('same_as_aadhaar', 'Type the Aadhaar address first');
        const { residence_years: _y, ownership_status: _o, same_as_aadhaar: _s, ...rest } = card;
        parts = rest;
      } else {
        parts = { door_number: b.door_number || null, street: b.street || null, area: b.area || null, village: b.village || null, city: b.city, district: b.district || null, state: b.state, pin_code: b.pin_code, landmark: b.landmark || null };
      }
      const row = await this.replaceAddress(trx, id, 'present', { ...parts, ...lives });
      await this.audit.write(ctx, { action: 'customer.address_set', entityType: 'customer', entityId: id, after: { ...parts, ...lives, address_id: row.id } }, trx);

      const warnings: Warning[] = [];
      const similar = await sql<{ id: string }>`
        SELECT c.id FROM customers c
          JOIN customer_addresses a ON a.customer_id = c.id AND a.is_current AND a.address_type = 'present'
         WHERE c.id <> ${id} AND c.status <> 'merged' AND c.date_of_birth = ${c.date_of_birth}
           AND a.pin_code = ${parts.pin_code} AND similarity(c.full_name, ${c.full_name}) >= ${threshold}`.execute(trx);
      if (similar.rows.length) {
        await this.duplicates.raiseReview(ctx, trx, id, 'name_dob_pin', similar.rows.map((r) => r.id));
        warnings.push(POSSIBLE);
      }
      return { data: { id: row.id }, warnings };
    });
  }

  /** The address on the card. When it came from the QR it is locked and a correction needs a reason. */
  async putAadhaarAddress(ctx: RequestContext, id: string, b: z.infer<typeof aadhaarAddressRequest>) {
    return this.db.transaction().execute(async (trx) => {
      const c = await this.editable(ctx.principal!, id, trx);
      const signed = this.locked(c, ['address'], b.correction_reason);
      const before = await this.current(trx, id, 'permanent');
      const parts = { door_number: b.door_number || null, street: b.street || null, area: b.area || null, village: b.village || null, city: b.city, district: b.district || null, state: b.state, pin_code: b.pin_code, landmark: b.landmark || null };
      const row = await this.replaceAddress(trx, id, 'permanent', parts);
      const present = await this.current(trx, id, 'present');
      if (present?.same_as_aadhaar) await this.replaceAddress(trx, id, 'present', { ...parts, residence_years: present.residence_years, ownership_status: present.ownership_status, same_as_aadhaar: true });
      if (signed.length) await trx.updateTable('customers').set({ aadhaar_fields: c.aadhaar_fields.filter((f) => f !== 'address') }).where('id', '=', id).execute();
      await this.audit.write(ctx, { action: 'customer.aadhaar_address_set', entityType: 'customer', entityId: id, before: before ?? null, after: parts, reason: b.correction_reason ?? null }, trx);
      return { id: row.id };
    });
  }

  /** Pin this house (C-08 part 3). Without the customer's consent there is no pin. */
  async pinHouse(ctx: RequestContext, id: string, b: z.infer<typeof housePinRequest>) {
    const versions = await this.settings.get<Record<string, string>>('consent_notice_versions');
    return this.db.transaction().execute(async (trx) => {
      await this.editable(ctx.principal!, id, trx);
      let consent = await trx.selectFrom('consent_records').select('id').where('customer_id', '=', id).where('purpose', '=', 'location_capture').where('withdrawn_at', 'is', null).orderBy('granted_at', 'desc').executeTakeFirst();
      if (!consent) {
        if (!b.consent) throw new AppError(422, 'consent_required', { detail: 'Ask the customer first and tick that they agree' });
        if (versions.location_capture !== b.consent.notice_version) throw new AppError(422, 'notice_outdated');
        consent = await trx.insertInto('consent_records').values({ customer_id: id, purpose: 'location_capture', notice_version: b.consent.notice_version, language: b.consent.language, method: 'in_app', captured_by: ctx.principal!.userId }).returning('id').executeTakeFirstOrThrow();
      }
      await trx.updateTable('house_pins').set({ is_current: false }).where('customer_id', '=', id).where('is_current', '=', true).execute();
      const row = await trx
        .insertInto('house_pins')
        .values({ customer_id: id, latitude: b.latitude.toFixed(6), longitude: b.longitude.toFixed(6), accuracy_m: b.accuracy_m === null ? null : b.accuracy_m.toFixed(1), moved_by_hand: b.moved_by_hand, consent_id: consent.id, pinned_by: ctx.principal!.userId })
        .returning('id')
        .executeTakeFirstOrThrow();
      // That a pin was set, not where: the place is personal and stays in its own table.
      await this.audit.write(ctx, { action: 'customer.house_pin', entityType: 'customer', entityId: id, after: { pin_id: row.id, accuracy_m: b.accuracy_m, moved_by_hand: b.moved_by_hand } }, trx);
      return { id: row.id };
    });
  }

  /** The pins of the customers this person may see, each with what it owes today (C-08). Every opening is logged. */
  async map(ctx: RequestContext, q: z.infer<typeof customerMapQuery>) {
    const principal = ctx.principal!;
    const scope = this.scope.of(principal);
    const today = todayIst();
    const rows = await sql<{ id: string; customer_code: string; full_name: string; primary_mobile: string; latitude: string; longitude: string; branch: string; center: string | null; late: string; due: string; due_all: string }>`
      SELECT c.id, c.customer_code, c.full_name, c.primary_mobile, h.latitude::text, h.longitude::text, b.name AS branch, ct.name AS center,
             coalesce((SELECT sum(o.overdue_amount) FROM v_overdue_loans o JOIN loans l ON l.id = o.loan_id WHERE l.customer_id = c.id), 0)::text AS late,
             coalesce(t.due, 0)::text AS due, coalesce(t.due_all, 0)::text AS due_all
        FROM customers c JOIN house_pins h ON h.customer_id = c.id AND h.is_current
        JOIN branches b ON b.id = c.branch_id LEFT JOIN centers ct ON ct.id = c.center_id
        LEFT JOIN LATERAL (
          SELECT sum(i.total_due - i.principal_paid - i.interest_paid) AS due, sum(i.total_due) AS due_all FROM loans l
            JOIN repayment_schedules s ON s.loan_id = l.id AND s.is_current JOIN repayment_instalments i ON i.schedule_id = s.id AND i.due_date = ${today}
           WHERE l.customer_id = c.id AND l.status IN ('active','closed')) t ON true
       WHERE c.status = 'active'
         ${scope.all ? sql`` : sql`AND c.id IN (SELECT id FROM (${this.scope.customersFull(scope)} UNION ${this.scope.customersViaCollection(scope)}) s)`}
         ${q.branch_id ? sql`AND c.branch_id = ${q.branch_id}` : sql``}
         ${q.center_id ? sql`AND c.center_id = ${q.center_id}` : sql``}
         ${q.agent_id ? sql`AND c.id IN (SELECT id FROM (${this.scope.customersFull(q.agent_id)}) s)` : sql``}
       ORDER BY c.customer_code`.execute(this.db);
    const pins = rows.rows.map(({ late, due, due_all, primary_mobile, ...c }) => {
      const overdue = new Decimal(late);
      const left = new Decimal(due);
      const state = overdue.gt(0) ? ('overdue' as const) : left.gt(0) ? ('not_paid' as const) : new Decimal(due_all).gt(0) ? ('paid' as const) : ('nothing_due' as const);
      return { ...c, primary_mobile: mobileFor(principal, primary_mobile), amount_due: overdue.plus(left).toFixed(2), state };
    });
    await this.audit.write(ctx, { action: 'customer.map_view', entityType: 'customer', entityId: 'map', after: { ...q, pins: pins.length } });
    return pins.filter((p) => !q.state || p.state === q.state);
  }

  /**
   * C-08: a returning borrower said that address, income and other loans are as they were. The last assessment is
   * written again with today's date and who asked, so the next loan rests on an answer given for it.
   */
  async nothingChanged(ctx: RequestContext, id: string) {
    return this.db.transaction().execute(async (trx) => {
      await this.editable(ctx.principal!, id, trx);
      const last = await trx.selectFrom('income_assessments').selectAll().where('customer_id', '=', id).orderBy('assessed_at', 'desc').executeTakeFirst();
      if (!last) throw conflict('not_editable', 'There is no income on record yet. Fill it in on the customer page');
      const { id: _id, assessed_at: _at, assessed_by: _by, existing_loans, ...same } = last;
      const row = await trx.insertInto('income_assessments').values({ ...same, existing_loans: JSON.stringify(existing_loans), assessed_by: ctx.principal!.userId }).returning('id').executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'customer.nothing_changed', entityType: 'customer', entityId: id, after: { income_assessment_id: row.id } }, trx);
      return { id: row.id };
    });
  }

  /** Only the Admin, with a reason (C-07). The ID, loans and savings stay; past collections stay with the old branch. */
  async moveBranch(ctx: RequestContext, id: string, b: z.infer<typeof branchMoveRequest>) {
    return this.db.transaction().execute(async (trx) => {
      const c = await this.editable(ctx.principal!, id, trx);
      if (c.branch_id === b.branch_id) throw invalid('branch_id', 'The customer is in this branch already');
      const branch = await trx.selectFrom('branches').select(['id', 'status']).where('id', '=', b.branch_id).executeTakeFirst();
      if (!branch || branch.status !== 'active') throw invalid('branch_id', 'Choose an open branch');
      if (b.center_id && !(await trx.selectFrom('centers').select('id').where('id', '=', b.center_id).where('branch_id', '=', b.branch_id).executeTakeFirst())) throw invalid('center_id', 'Choose a center in that branch');
      const loans = await trx.selectFrom('loans').select(['id', 'branch_id']).where('customer_id', '=', id).where('status', 'in', ['sanctioned', 'active']).where('branch_id', '!=', b.branch_id).forUpdate().execute();
      for (const l of loans) {
        await trx.insertInto('loan_branch_moves').values({ loan_id: l.id, from_branch_id: l.branch_id, to_branch_id: b.branch_id, moved_by: ctx.principal!.userId, reason: b.reason }).execute();
        await trx.updateTable('loans').set({ branch_id: b.branch_id }).where('id', '=', l.id).execute();
      }
      await trx.updateTable('customers').set({ branch_id: b.branch_id, center_id: b.center_id, version: c.version + 1, updated_at: new Date() }).where('id', '=', id).execute();
      await this.audit.write(ctx, { action: 'customer.branch_move', entityType: 'customer', entityId: id, before: { branch_id: c.branch_id, center_id: c.center_id }, after: { branch_id: b.branch_id, center_id: b.center_id, loans_moved: loans.length }, reason: b.reason }, trx);
      return { id, loans_moved: loans.length };
    });
  }

  /** The last four digits of the Aadhaar, typed only when no QR gave them. */
  async putIdentifier(ctx: RequestContext, id: string, b: z.infer<typeof identifierPutRequest>) {
    const n = normalizeIdentifier(b.id_type, b.value);
    const threshold = await this.similarityThreshold();
    return this.db.transaction().execute(async (trx) => {
      const c = await this.editable(ctx.principal!, id, trx);
      if (c.aadhaar_fields.length) throw new AppError(422, 'aadhaar_locked', { detail: 'These digits were signed in the QR of the Aadhaar' });
      const old = await trx.updateTable('customer_identifiers').set({ superseded_at: new Date() }).where('customer_id', '=', id).where('id_type', '=', 'aadhaar').where('superseded_at', 'is', null).returning('masked_value').execute();
      if (old.some((o) => o.masked_value !== n.masked)) await aadhaarChanged(trx, this.audit, ctx, id, 'last4');
      await trx.insertInto('customer_identifiers').values({ customer_id: id, id_type: 'aadhaar', masked_value: n.masked }).execute();
      await this.audit.write(ctx, { action: 'customer.identifier_set', entityType: 'customer', entityId: id, after: { id_type: 'aadhaar', masked: n.masked } }, trx);

      const warnings: Warning[] = [];
      // §9.4: last four, name and date of birth all match. Last four alone proves nothing.
      const match = await sql<{ id: string }>`
        SELECT c.id FROM customers c
          JOIN customer_identifiers i ON i.customer_id = c.id AND i.id_type = 'aadhaar' AND i.superseded_at IS NULL
         WHERE c.id <> ${id} AND c.status <> 'merged' AND i.masked_value = ${n.masked}
           AND c.date_of_birth = ${c.date_of_birth} AND similarity(c.full_name, ${c.full_name}) >= ${threshold}`.execute(trx);
      if (match.rows.length) {
        await this.duplicates.raiseReview(ctx, trx, id, 'aadhaar_last4_name_dob', match.rows.map((r) => r.id));
        warnings.push(POSSIBLE);
      }
      return { data: { id_type: 'aadhaar' as const, masked: n.masked }, warnings };
    });
  }

  // ---------- Second ID, statement, score (C-05), later than the walk-in ----------

  putIdCard(ctx: RequestContext, id: string, b: z.infer<typeof idCardRequest>) {
    return this.db.transaction().execute(async (trx) => {
      await this.editable(ctx.principal!, id, trx);
      return this.idCards.save(ctx, trx, { kind: 'customer', id }, b);
    });
  }

  async addStatement(ctx: RequestContext, id: string, body: unknown, password: string | undefined) {
    if ((await this.scope.customerAccess(ctx.principal!, id)) !== 'full') throw notFound();
    return this.statements.add(ctx, { kind: 'customer', id }, body, password);
  }

  async pullCreditReport(ctx: RequestContext, id: string, b: z.infer<typeof creditPullRequest>) {
    if ((await this.scope.customerAccess(ctx.principal!, id)) !== 'full') throw notFound();
    const c = await this.db.selectFrom('customers').select(['full_name', 'date_of_birth', 'primary_mobile', 'gender']).where('id', '=', id).executeTakeFirstOrThrow();
    const pan = await this.idCards.pan({ kind: 'customer', id });
    if (!pan) throw invalid('pan', 'The score needs a PAN. Add the PAN first');
    return this.credit.pull(ctx, { kind: 'customer', id }, { ...c, date_of_birth: String(c.date_of_birth).slice(0, 10), pan }, b);
  }

  async creditOverview(ctx: RequestContext, id: string) {
    if ((await this.scope.customerAccess(ctx.principal!, id)) !== 'full') throw notFound();
    return this.credit.overview(ctx, { kind: 'customer', id });
  }

  // ---------- Family and income, co-borrower (C-08 parts 4 and 5) ----------

  async putFamily(ctx: RequestContext, id: string, b: z.infer<typeof familyIncomeRequest>) {
    if (new Decimal(b.household_monthly_income).lt(b.customer_monthly_income)) throw invalid('household_monthly_income', 'The household earns at least what the customer earns');
    const rules = await this.settings.get<RepaymentRules>('repayment_rules');
    return this.db.transaction().execute(async (trx) => {
      const c = await this.editable(ctx.principal!, id, trx);
      await trx.selectFrom('customers').select('id').where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
      const newest = await trx.selectFrom('income_assessments').select('id').where('customer_id', '=', id).orderBy('assessed_at', 'desc').limit(1).executeTakeFirst();
      if (b.based_on !== undefined && (newest?.id ?? null) !== b.based_on) {
        throw new AppError(409, 'version_conflict', { detail: 'Somebody saved the family and income while this form was open. Load the new details, then make your change again' });
      }
      const before = await trx.selectFrom('family_members').select(['full_name', 'age', 'relationship', 'is_earning', 'work_place', 'monthly_income', 'education', 'occupation']).where('customer_id', '=', id).orderBy('serial_no').execute();
      // Nor for the schooling and work of a family member.
      const kept = (f: { full_name: string; relationship: string }) => {
        const old = before.find((x) => x.full_name === f.full_name && x.relationship === f.relationship);
        return old ? { education: old.education, occupation: old.occupation } : {};
      };
      await trx.deleteFrom('family_members').where('customer_id', '=', id).execute();
      if (b.family.length) {
        await trx
          .insertInto('family_members')
          .values(b.family.map((f, i) => ({ customer_id: id, serial_no: i + 1, full_name: f.full_name, age: f.age ?? null, relationship: f.relationship, is_earning: f.is_earning, work_place: f.is_earning ? f.work_place! : null, monthly_income: f.is_earning ? f.monthly_income! : null, ...kept(f) })))
          .execute();
      }
      if (b.assets) {
        const assets = await trx.selectFrom('customer_assets').select(['asset_type', 'size_sqft', 'description']).where('customer_id', '=', id).execute();
        // The form does not ask for a size or a description: what was noted before stays.
        const had = (a: { asset_type: string; size_sqft?: number | undefined; description?: string | undefined }) => {
          const old = a.size_sqft === undefined && a.description === undefined ? assets.find((x) => x.asset_type === a.asset_type) : undefined;
          return old ? { size_sqft: old.size_sqft, description: old.description } : {};
        };
        await trx.deleteFrom('customer_assets').where('customer_id', '=', id).execute();
        if (b.assets.length) await trx.insertInto('customer_assets').values(b.assets.map((a) => ({ customer_id: id, asset_type: a.asset_type, size_sqft: a.size_sqft === undefined ? null : String(a.size_sqft), description: a.description ?? null, ...had(a) }))).execute();
      }
      if (b.housing) await trx.insertInto('housing_assessments').values({ customer_id: id, ...b.housing, assessed_by: ctx.principal!.userId }).execute();
      const size = b.family.length + 1;
      const earning = b.family.filter((f) => f.is_earning).length + (new Decimal(b.customer_monthly_income).gt(0) ? 1 : 0);
      const yearly = new Decimal(b.household_monthly_income).mul(12);
      const row = await trx
        .insertInto('income_assessments')
        .values({
          customer_id: id,
          area_type: b.area_type,
          family_size: size,
          earning_members: earning,
          dependent_members: size - earning,
          customer_monthly_income: b.customer_monthly_income,
          household_monthly_income: b.household_monthly_income,
          household_annual_income: yearly.toFixed(2),
          other_income_sources: b.other_income_sources || null,
          existing_loans: JSON.stringify(b.existing_loans),
          existing_monthly_obligations: b.existing_loans.reduce((t, l) => t.plus(l.instalment), new Decimal(0)).toFixed(2),
          assessed_by: ctx.principal!.userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const warnings: Warning[] = [];
      if (yearly.gt(rules.household_yearly_warning)) {
        warnings.push({ code: 'household_income_high', message: 'The household earns more than the yearly limit for a microfinance loan. The Admin was told.' });
        await notifyAdmins(trx, 'household_income_high', { customer_id: id, customer_code: c.customer_code });
      }
      await this.audit.write(ctx, { action: 'customer.family_set', entityType: 'customer', entityId: id, before: { family: before }, after: { ...b, based_on: undefined, income_assessment_id: row.id } }, trx);
      return { data: { id: row.id, family_size: size, earning_members: earning }, warnings };
    });
  }

  async putCoBorrower(ctx: RequestContext, id: string, b: z.infer<typeof coBorrowerRequest>) {
    return this.db.transaction().execute(async (trx) => {
      const c = await this.editable(ctx.principal!, id, trx);
      const same = (x: string) => x.trim().replace(/\s+/g, ' ').toLowerCase();
      if (same(b.full_name) === same(c.full_name) && b.phone === c.primary_mobile) throw invalid('full_name', 'The co-borrower must be another person');
      for (const [field, file, kind] of [['id_file_id', b.id_file_id, 'identity'], ['signature_file_id', b.signature_file_id, 'signed_document']] as const) {
        if (!file) continue;
        const f = await this.files.visible(ctx.principal!, file, trx);
        if (!f || f.classification !== kind) throw invalid(field, 'Upload the photo first');
        if (f.scan_status === 'infected') throw new AppError(409, 'file_unusable', { detail: 'The virus scan rejected this file' });
        const other = await trx.selectFrom('co_borrowers').select('id').where(field, '=', file).where('customer_id', '!=', id).executeTakeFirst();
        if (other) throw new AppError(409, 'file_unusable', { detail: 'This file belongs to another record' });
      }
      const old = await trx.updateTable('co_borrowers').set({ is_current: false }).where('customer_id', '=', id).where('is_current', '=', true).returning(['id', 'is_nominee']).executeTakeFirst();
      const row = await trx
        .insertInto('co_borrowers')
        .values({ customer_id: id, full_name: b.full_name, relationship: b.relationship, age_at_capture: b.age, phone: b.phone, agreed: b.agreed, id_type: b.id_type, id_file_id: b.id_file_id, signature_file_id: b.signature_file_id, is_nominee: b.is_nominee, created_by: ctx.principal!.userId })
        .returning('id')
        .executeTakeFirstOrThrow();
      const nominee = b.is_nominee ? { full_name: b.full_name, relationship: b.relationship, age: b.age, phone: b.phone } : b.nominee;
      if (nominee || old?.is_nominee) await trx.updateTable('nominees').set({ is_current: false }).where('customer_id', '=', id).where('is_current', '=', true).execute();
      if (nominee) await trx.insertInto('nominees').values({ customer_id: id, full_name: nominee.full_name, relationship: nominee.relationship, age_at_capture: nominee.age, phone: nominee.phone ?? null }).execute();
      await this.audit.write(ctx, { action: 'customer.co_borrower_set', entityType: 'customer', entityId: id, after: { ...b, co_borrower_id: row.id, replaces: old?.id ?? null } }, trx);
      return { id: row.id };
    });
  }

  async history(principal: Principal, id: string) {
    if ((await this.scope.customerAccess(principal, id)) !== 'full') throw notFound();
    const [applications, loans, verifications, audit] = await Promise.all([
      this.db
        .selectFrom('application_members as m')
        .innerJoin('loan_applications as a', 'a.id', 'm.application_id')
        .select(['a.id', 'a.application_no', 'a.loan_type', 'a.status', 'm.requested_amount', 'a.created_at'])
        .where('m.customer_id', '=', id)
        .orderBy('a.created_at', 'desc')
        .execute(),
      this.db
        .selectFrom('loans as l')
        .leftJoin('v_overdue_loans as o', 'o.loan_id', 'l.id')
        .select(['l.id', 'l.application_id', 'l.loan_no', 'l.status', 'l.sanctioned_amount', 'l.sanctioned_at', 'l.activated_at', 'l.closed_at', 'o.days_overdue as days_late'])
        .where('l.customer_id', '=', id)
        .orderBy('l.sanctioned_at', 'desc')
        .execute(),
      this.db.selectFrom('verifications').select(['id', 'verification_type', 'status', 'created_at']).where('customer_id', '=', id).orderBy('created_at', 'desc').execute(),
      this.db
        .selectFrom('audit_logs as l')
        .leftJoin('users as u', 'u.id', 'l.actor_id')
        .select(['l.id', 'l.action', 'l.occurred_at', 'u.full_name as actor'])
        .where('l.entity_type', '=', 'customer')
        .where('l.entity_id', '=', id)
        .orderBy('l.occurred_at', 'desc')
        .limit(100)
        .execute(),
    ]);
    // Cycles, collections and overdue arrive with loans (Slices 4 to 9); the keys are fixed now (§27.9).
    return { applications, loans, cycles: [], verifications, collections: [], overdue: [], audit };
  }
}
