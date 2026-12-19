import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  addressPutRequest,
  bankAccountRequest,
  customerCreateRequest,
  customerListQuery,
  customerPatchRequest,
  guarantorRequest,
  householdPutRequest,
  identifierPutRequest,
  incomeAssessmentRequest,
  nomineeRequest,
} from '@newwin/contracts';
import { sql } from 'kysely';
import type { z } from 'zod';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { AppError, conflict, invalid, isUniqueViolation, notFound } from '../../common/errors';
import { decodeOffsetCursor, likePattern, pageResult } from '../../common/pagination';
import { ScopeService } from '../../common/scope.service';
import { CONFIG, type AppConfig } from '../../config/config';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { FieldCipher, hmacBase64Url } from '../auth/crypto';
import { FilesService } from '../files/files.service';
import { SettingsService } from '../settings/settings.service';
import { matchPanAgainstCustomer, normalizeIdentifier } from './identifiers';

type Warning = { code: string; message: string };
const POSSIBLE: Warning = { code: 'duplicate_possible', message: 'A customer with these details may already exist. Request a review.' };
const SHARED_MOBILE: Warning = { code: 'shared_mobile', message: 'Another customer uses this mobile number. Families often share a phone.' };

/** The registration wizard's steps, in order (web: CustomerWizard). */
export const WIZARD_STEPS = ['basics', 'personal', 'consent', 'address', 'identity', 'household', 'nominee'] as const;

/**
 * Customer registration and profile (§9, §27.9). Every method checks the caller's scope first and
 * answers 404 outside it (§4.3). Agents reached only through a loan they collect (rule 5) get a
 * short profile and cannot edit.
 */
@Injectable()
export class CustomersService {
  private readonly cipher: FieldCipher;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly files: FilesService,
  ) {
    this.cipher = new FieldCipher(config.keys.field);
  }

  private readonly log = new Logger(CustomersService.name);

  private blindIndex(idType: string, value: string): Buffer {
    return Buffer.from(hmacBase64Url(this.config.keys.index, `${idType}:${value}`), 'base64url');
  }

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
    let base = this.db.selectFrom('customers as c').leftJoin('centers as ct', 'ct.id', 'c.center_id');
    if (scope.kind === 'agent') {
      base = base.where(
        'c.id',
        'in',
        sql<string>`(SELECT id FROM (${this.scope.customersFull(scope.agentId)} UNION ${this.scope.customersViaCollection(scope.agentId)}) s)`,
      );
    }
    if (q.agent_id) base = base.where('c.id', 'in', sql<string>`(SELECT id FROM (${this.scope.customersFull(q.agent_id)}) s)`);
    if (q.branch_id) base = base.where('c.branch_id', '=', q.branch_id);
    if (q.center_id) base = base.where('c.center_id', '=', q.center_id);
    base = base.where('c.status', '=', q.status ?? 'active');
    if (q.q) {
      const p = likePattern(q.q);
      base = base.where((eb) => eb.or([eb('c.full_name', 'ilike', p), eb('c.customer_code', 'ilike', p), eb('c.primary_mobile', 'like', p)]));
    }
    const total = Number((await base.select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n);
    const rows = await base
      .select([
        'c.id', 'c.customer_code', 'c.full_name', 'c.primary_mobile', 'c.status', 'c.created_at', 'ct.name as center',
        sql<number>`(SELECT count(*)::int FROM loans l WHERE l.customer_id = c.id AND l.status = 'active')`.as('active_loans'),
      ])
      .orderBy('c.created_at', 'desc')
      .orderBy('c.id')
      .limit(page.limit)
      .offset(page.offset)
      .execute();
    return pageResult(rows, page, total);
  }

  // ---------- Duplicates (§9.4) ----------

  /**
   * Records a medium signal for admin review: an audit row and an in-app note to each active admin.
   * The agent only ever sees the generic warning text.
   */
  private async raiseReview(ctx: RequestContext, trx: Executor, customerId: string, signal: string, matchIds: string[]) {
    await this.audit.write(ctx, { action: 'customer.duplicate_review', entityType: 'customer', entityId: customerId, after: { signal, possible_match_ids: matchIds } }, trx);
    const admins = await trx
      .selectFrom('users as u')
      .select('u.id')
      .where('u.status', '=', 'active')
      .where((eb) => eb.exists(eb.selectFrom('user_roles as ur').innerJoin('roles as r', 'r.id', 'ur.role_id').select('ur.user_id').whereRef('ur.user_id', '=', 'u.id').where('r.base_role', '=', 'ADMIN')))
      .execute();
    if (admins.length) {
      await trx
        .insertInto('notifications')
        .values(admins.map((a) => ({ user_id: a.id, channel: 'in_app', template_code: 'duplicate_review', payload: JSON.stringify({ customer_id: customerId, signal, possible_match_ids: matchIds }) })))
        .execute();
    }
  }

  /** The existing ID goes back only when the caller may already see that customer (§9.4). */
  private async inScopeId(principal: Principal, ids: string[], trx: Executor): Promise<string | undefined> {
    for (const id of ids) if ((await this.scope.customerAccess(principal, id, trx)) === 'full') return id;
    return undefined;
  }

  private async similarityThreshold(): Promise<number> {
    return (await this.settings.get<number>('duplicate_name_similarity')) / 100;
  }

  // ---------- Create ----------

  async create(ctx: RequestContext, b: z.infer<typeof customerCreateRequest>) {
    return this.db.transaction().execute((trx) => this.createIn(trx, ctx, b));
  }

  /** The create steps inside a caller's transaction (walk-in conversion uses this, decision 0011). */
  async createIn(trx: Executor, ctx: RequestContext, b: z.infer<typeof customerCreateRequest>) {
    const principal = ctx.principal!;
    {
      const center = await trx.selectFrom('centers').select(['id', 'branch_id']).where('id', '=', b.center_id).executeTakeFirst();
      if (!center || center.branch_id !== b.branch_id) throw invalid('center_id', 'Choose a center in this branch');
      const branches = await this.scope.branchIds(principal, trx);
      if (branches !== 'all' && !branches.includes(b.branch_id)) throw invalid('branch_id', 'Choose your own branch');
      const centers = await this.scope.centerIds(principal, trx);
      if (centers !== 'all' && !centers.includes(b.center_id)) throw invalid('center_id', 'Choose a center you serve');

      const sameMobile = await trx.selectFrom('customers').select(['id', 'date_of_birth']).where('primary_mobile', '=', b.primary_mobile).where('status', '!=', 'merged').execute();
      const mobileAndDob = sameMobile.filter((c) => c.date_of_birth === b.date_of_birth).map((c) => c.id);
      if (mobileAndDob.length && !b.duplicate_ack) {
        throw new AppError(409, 'duplicate_possible', { existingCustomerId: await this.inScopeId(principal, mobileAndDob, trx) });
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
          center_id: b.center_id,
          full_name: b.full_name,
          full_name_ta: b.full_name_ta ?? null,
          date_of_birth: b.date_of_birth,
          primary_mobile: b.primary_mobile,
          created_by: principal.userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'customer.create', entityType: 'customer', entityId: row.id, after: { customer_code: code, ...b } }, trx);

      const warnings: Warning[] = [];
      if (mobileAndDob.length) {
        await this.raiseReview(ctx, trx, row.id, 'mobile_and_dob', mobileAndDob);
        warnings.push(POSSIBLE);
      } else if (sameMobile.length) {
        warnings.push(SHARED_MOBILE);
      }
      return { data: { id: row.id, customer_code: code }, warnings };
    }
  }

  // ---------- Read ----------

  async get(principal: Principal, id: string) {
    const access = await this.scope.customerAccess(principal, id);
    if (!access) throw notFound();
    const c = await this.db
      .selectFrom('customers as c')
      .innerJoin('branches as b', 'b.id', 'c.branch_id')
      .leftJoin('centers as ct', 'ct.id', 'c.center_id')
      .selectAll('c')
      .select(['b.name as branch_name', 'ct.name as center_name', sql<number>`date_part('year', age(current_date, c.date_of_birth))::int`.as('age')])
      .where('c.id', '=', id)
      .executeTakeFirstOrThrow();
    if (access === 'collection_only') {
      // §4.3 rule 5: enough to collect, nothing more.
      return { id: c.id, customer_code: c.customer_code, full_name: c.full_name, primary_mobile: c.primary_mobile, center_name: c.center_name, access };
    }

    const [addresses, identifiers, nominees, guarantors, banks, family, housing, assets, income, consents, documents] = await Promise.all([
      this.db.selectFrom('customer_addresses').selectAll().where('customer_id', '=', id).orderBy('created_at', 'desc').execute(),
      this.db.selectFrom('customer_identifiers').select(['id_type', 'masked_value', 'created_at', 'superseded_at']).where('customer_id', '=', id).orderBy('created_at', 'desc').execute(),
      this.db.selectFrom('nominees').selectAll().where('customer_id', '=', id).orderBy('created_at', 'desc').execute(),
      this.db.selectFrom('guarantors').selectAll().where('customer_id', '=', id).orderBy('created_at', 'desc').execute(),
      this.db
        .selectFrom('customer_bank_accounts')
        .select(['id', 'account_holder_name', 'account_last4', 'bank_name', 'branch_address', 'ifsc', 'verification_status', 'is_primary', 'created_at', 'retired_at'])
        .where('customer_id', '=', id)
        .orderBy('created_at', 'desc')
        .execute(),
      this.db.selectFrom('family_members').selectAll().where('customer_id', '=', id).orderBy('serial_no').execute(),
      this.db.selectFrom('housing_assessments').selectAll().where('customer_id', '=', id).orderBy('assessed_at', 'desc').limit(1).executeTakeFirst(),
      this.db.selectFrom('customer_assets').selectAll().where('customer_id', '=', id).orderBy('asset_type').execute(),
      this.db.selectFrom('income_assessments').selectAll().where('customer_id', '=', id).orderBy('assessed_at', 'desc').execute(),
      this.db.selectFrom('consent_records').selectAll().where('customer_id', '=', id).orderBy('granted_at', 'desc').execute(),
      this.db.selectFrom('customer_documents').select(['id', 'document_type', 'version', 'file_id', 'is_masked']).where('customer_id', '=', id).where('is_current', '=', true).execute(),
    ]);
    const current = identifiers.filter((i) => !i.superseded_at);
    const docTypes = new Set(documents.map((d) => d.document_type));
    const activeConsent = (p: string) => consents.some((x) => x.purpose === p && !x.withdrawn_at);
    const done: Record<(typeof WIZARD_STEPS)[number], boolean> = {
      basics: true,
      personal: Boolean(c.gender && c.marital_status && c.occupation),
      consent: activeConsent('loan_processing'),
      // An address taken from the Aadhaar (decision 0012) lacks years and ownership: the step stays open.
      address: addresses.some((a) => a.is_current && a.address_type === 'present' && a.residence_years !== null && a.ownership_status !== null),
      identity: Boolean(c.photo_file_id) && current.some((i) => i.id_type === 'aadhaar') && docTypes.has('aadhaar_front') && docTypes.has('aadhaar_back'),
      household: Boolean(housing) && income.length > 0,
      nominee: nominees.some((n) => n.is_current),
    };
    const firstIncomplete = WIZARD_STEPS.find((s) => !done[s]) ?? null;
    return {
      ...c,
      access,
      identifiers: identifiers.map((i) => ({ type: i.id_type, masked: i.masked_value, status: 'pending', current: !i.superseded_at, created_at: i.created_at })),
      addresses: addresses.map((a) => ({ ...a, gps_consent_id: a.gps_consent_id })),
      nominees,
      guarantors,
      bank_accounts: banks,
      family,
      housing: housing ?? null,
      assets,
      income_assessments: income,
      consents,
      documents,
      readiness: { steps: WIZARD_STEPS.map((s) => ({ step: s, done: done[s] })), first_incomplete: firstIncomplete },
    };
  }

  // ---------- Edit ----------

  async patch(ctx: RequestContext, id: string, b: z.infer<typeof customerPatchRequest>) {
    return this.db.transaction().execute(async (trx) => {
      const before = await this.editable(ctx.principal!, id, trx);
      if (before.version !== b.version) throw conflict('version_conflict');
      const { version: _v, ...changes } = b;
      const mobile = changes.primary_mobile ?? before.primary_mobile;
      const alt = changes.alternate_mobile === undefined ? before.alternate_mobile : changes.alternate_mobile;
      if (alt && alt === mobile) throw invalid('alternate_mobile', 'Use a number different from the primary mobile');
      if (changes.photo_file_id) {
        const f = await this.files.visible(ctx.principal!, changes.photo_file_id, trx);
        if (!f || f.classification !== 'photo') throw invalid('photo_file_id', 'Upload the photograph first');
      }
      const updated = await trx
        .updateTable('customers')
        .set({ ...changes, version: before.version + 1, updated_at: new Date() })
        .where('id', '=', id)
        .where('version', '=', b.version)
        .returning('version')
        .executeTakeFirst();
      if (!updated) throw conflict('version_conflict');
      const beforeSubset = Object.fromEntries(Object.keys(changes).map((k) => [k, (before as Record<string, unknown>)[k]]));
      await this.audit.write(ctx, { action: 'customer.update', entityType: 'customer', entityId: id, before: beforeSubset, after: changes }, trx);
      return { id, version: updated.version };
    });
  }

  async putAddress(ctx: RequestContext, id: string, b: z.infer<typeof addressPutRequest>) {
    const threshold = await this.similarityThreshold();
    return this.db.transaction().execute(async (trx) => {
      const c = await this.editable(ctx.principal!, id, trx);
      if (b.gps) {
        const consent = await trx
          .selectFrom('consent_records')
          .select('id')
          .where('id', '=', b.gps.consent_id)
          .where('customer_id', '=', id)
          .where('purpose', '=', 'location_capture')
          .where('withdrawn_at', 'is', null)
          .executeTakeFirst();
        if (!consent) throw new AppError(422, 'consent_required', { errors: [{ field: 'gps.consent_id', message: 'Record location consent before saving GPS' }] });
      }
      await trx.updateTable('customer_addresses').set({ is_current: false }).where('customer_id', '=', id).where('address_type', '=', b.address_type).where('is_current', '=', true).execute();
      const row = await trx
        .insertInto('customer_addresses')
        .values({
          customer_id: id,
          address_type: b.address_type,
          door_number: b.door_number ?? null,
          street: b.street ?? null,
          area: b.area ?? null,
          village: b.village ?? null,
          city: b.city,
          district: b.district ?? null,
          state: b.state,
          pin_code: b.pin_code,
          landmark: b.landmark ?? null,
          residence_years: String(b.residence_years),
          ownership_status: b.ownership_status,
          latitude: b.gps ? String(b.gps.latitude) : null,
          longitude: b.gps ? String(b.gps.longitude) : null,
          gps_accuracy_m: b.gps ? String(b.gps.accuracy_m) : null,
          gps_consent_id: b.gps?.consent_id ?? null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'customer.address_set', entityType: 'customer', entityId: id, after: { ...b, address_id: row.id } }, trx);

      const warnings: Warning[] = [];
      const similar = await sql<{ id: string }>`
        SELECT c.id FROM customers c
          JOIN customer_addresses a ON a.customer_id = c.id AND a.is_current AND a.address_type = 'present'
         WHERE c.id <> ${id} AND c.status <> 'merged' AND c.date_of_birth = ${c.date_of_birth}
           AND a.pin_code = ${b.pin_code} AND similarity(c.full_name, ${c.full_name}) >= ${threshold}`.execute(trx);
      if (b.address_type === 'present' && similar.rows.length) {
        await this.raiseReview(ctx, trx, id, 'name_dob_pin', similar.rows.map((r) => r.id));
        warnings.push(POSSIBLE);
      }
      return { data: { id: row.id }, warnings };
    });
  }

  async putIdentifier(ctx: RequestContext, id: string, b: z.infer<typeof identifierPutRequest>) {
    const n = normalizeIdentifier(b.id_type, b.value);
    const threshold = n.idType === 'aadhaar' ? await this.similarityThreshold() : 0;
    return this.db.transaction().execute(async (trx) => {
      const c = await this.editable(ctx.principal!, id, trx);
      const index = n.plain ? this.blindIndex(n.idType, n.plain) : null;
      if (index) {
        const holder = await trx
          .selectFrom('customer_identifiers')
          .select('customer_id')
          .where('id_type', '=', n.idType)
          .where('blind_index', '=', index)
          .where('superseded_at', 'is', null)
          .executeTakeFirst();
        if (holder?.customer_id === id) return { data: { id_type: n.idType, masked: n.masked }, warnings: [] };
        if (holder) throw await this.strongDuplicate(ctx, id, n.idType, holder.customer_id);
      }
      await trx.updateTable('customer_identifiers').set({ superseded_at: new Date() }).where('customer_id', '=', id).where('id_type', '=', n.idType).where('superseded_at', 'is', null).execute();
      try {
        await trx
          .insertInto('customer_identifiers')
          .values({
            customer_id: id,
            id_type: n.idType,
            masked_value: n.masked,
            value_enc: n.plain ? this.cipher.encrypt(n.plain, `identifier:${n.idType}:${id}`) : null,
            blind_index: index,
            key_version: FieldCipher.KEY_VERSION,
          })
          .execute();
      } catch (err) {
        if (isUniqueViolation(err, 'ux_identifier_blind')) throw new AppError(409, 'duplicate_strong');
        throw err;
      }
      await this.audit.write(ctx, { action: 'customer.identifier_set', entityType: 'customer', entityId: id, after: { id_type: n.idType, masked: n.masked } }, trx);

      const warnings: Warning[] = [];
      if (n.idType === 'aadhaar') {
        // §9.4: last four, name and date of birth all match. Last four alone proves nothing.
        const match = await sql<{ id: string }>`
          SELECT c.id FROM customers c
            JOIN customer_identifiers i ON i.customer_id = c.id AND i.id_type = 'aadhaar' AND i.superseded_at IS NULL
           WHERE c.id <> ${id} AND c.status <> 'merged' AND i.masked_value = ${n.masked}
             AND c.date_of_birth = ${c.date_of_birth} AND similarity(c.full_name, ${c.full_name}) >= ${threshold}`.execute(trx);
        if (match.rows.length) {
          await this.raiseReview(ctx, trx, id, 'aadhaar_last4_name_dob', match.rows.map((r) => r.id));
          warnings.push(POSSIBLE);
        }
      }
      return { data: { id_type: n.idType, masked: n.masked }, warnings };
    });
  }

  /**
   * A strong match blocks the save (§9.4). The blocked attempt is recorded outside the failed
   * transaction so the admin still sees it. The agent's error carries no personal data.
   */
  private async strongDuplicate(ctx: RequestContext, id: string, idType: string, existingId: string): Promise<AppError> {
    await this.db.transaction().execute(async (t) => {
      await this.audit.write(ctx, { action: 'customer.duplicate_blocked', entityType: 'customer', entityId: id, after: { id_type: idType, existing_customer_id: existingId } }, t);
      await this.raiseReview(ctx, t, id, `same_${idType}`, [existingId]);
    });
    return new AppError(409, 'duplicate_strong', { existingCustomerId: await this.inScopeId(ctx.principal!, [existingId], this.db) });
  }

  async putHousehold(ctx: RequestContext, id: string, b: z.infer<typeof householdPutRequest>) {
    return this.db.transaction().execute(async (trx) => {
      await this.editable(ctx.principal!, id, trx);
      const before = {
        family: await trx.selectFrom('family_members').select(['serial_no', 'full_name', 'age', 'relationship', 'education', 'occupation', 'is_earning']).where('customer_id', '=', id).execute(),
        assets: await trx.selectFrom('customer_assets').select(['asset_type', 'size_sqft', 'description']).where('customer_id', '=', id).execute(),
      };
      await trx.deleteFrom('family_members').where('customer_id', '=', id).execute();
      await trx.deleteFrom('customer_assets').where('customer_id', '=', id).execute();
      if (b.family.length) {
        await trx
          .insertInto('family_members')
          .values(b.family.map((f) => ({ customer_id: id, serial_no: f.serial_no, full_name: f.full_name, age: f.age ?? null, relationship: f.relationship, education: f.education ?? null, occupation: f.occupation ?? null, is_earning: f.is_earning })))
          .execute();
      }
      if (b.assets.length) {
        await trx
          .insertInto('customer_assets')
          .values(b.assets.map((a) => ({ customer_id: id, asset_type: a.asset_type, size_sqft: a.size_sqft === undefined ? null : String(a.size_sqft), description: a.description ?? null })))
          .execute();
      }
      await trx.insertInto('housing_assessments').values({ customer_id: id, ...b.housing, assessed_by: ctx.principal!.userId }).execute();
      await this.audit.write(ctx, { action: 'customer.household_set', entityType: 'customer', entityId: id, before, after: b }, trx);
      return { saved: true };
    });
  }

  async addIncome(ctx: RequestContext, id: string, b: z.infer<typeof incomeAssessmentRequest>) {
    return this.db.transaction().execute(async (trx) => {
      await this.editable(ctx.principal!, id, trx);
      const row = await trx
        .insertInto('income_assessments')
        .values({
          customer_id: id,
          area_type: b.area_type,
          family_size: b.family_size,
          earning_members: b.earning_members,
          dependent_members: b.dependent_members,
          customer_monthly_income: b.customer_monthly_income,
          household_annual_income: b.household_annual_income,
          other_income_sources: b.other_income_sources ?? null,
          existing_loans: JSON.stringify(b.existing_loans),
          existing_monthly_obligations: b.existing_monthly_obligations,
          evidence_notes: b.evidence_notes ?? null,
          assessed_by: ctx.principal!.userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'customer.income_add', entityType: 'customer', entityId: id, after: { ...b, income_assessment_id: row.id } }, trx);
      return { id: row.id };
    });
  }

  async addNominee(ctx: RequestContext, id: string, b: z.infer<typeof nomineeRequest>) {
    return this.db.transaction().execute(async (trx) => {
      await this.editable(ctx.principal!, id, trx);
      await trx.updateTable('nominees').set({ is_current: false }).where('customer_id', '=', id).where('is_current', '=', true).execute();
      const row = await trx
        .insertInto('nominees')
        .values({ customer_id: id, full_name: b.full_name, relationship: b.relationship, age_at_capture: b.age, phone: b.phone ?? null, address: b.address ?? null })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'customer.nominee_add', entityType: 'customer', entityId: id, after: { ...b, nominee_id: row.id } }, trx);
      return { id: row.id };
    });
  }

  async addGuarantor(ctx: RequestContext, id: string, b: z.infer<typeof guarantorRequest>) {
    return this.db.transaction().execute(async (trx) => {
      const c = await this.editable(ctx.principal!, id, trx);
      if (b.full_name.trim().toLowerCase() === c.full_name.trim().toLowerCase() && (!b.date_of_birth || b.date_of_birth === c.date_of_birth)) {
        throw invalid('full_name', 'The guarantor cannot be the borrower');
      }
      if (b.document_file_id && !(await this.files.visible(ctx.principal!, b.document_file_id, trx))) throw invalid('document_file_id', 'Upload the document first');
      const row = await trx
        .insertInto('guarantors')
        .values({
          customer_id: id,
          full_name: b.full_name,
          date_of_birth: b.date_of_birth ?? null,
          relationship: b.relationship,
          relationship_other: b.relationship === 'other' ? (b.relationship_other ?? null) : null,
          phone: b.phone ?? null,
          address: b.address ?? null,
          document_file_id: b.document_file_id ?? null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'customer.guarantor_add', entityType: 'customer', entityId: id, after: { ...b, guarantor_id: row.id } }, trx);
      return { id: row.id };
    });
  }

  async addBankAccount(ctx: RequestContext, id: string, b: z.infer<typeof bankAccountRequest>) {
    return this.db.transaction().execute(async (trx) => {
      await this.editable(ctx.principal!, id, trx);
      if (b.is_primary) {
        await trx.updateTable('customer_bank_accounts').set({ is_primary: false }).where('customer_id', '=', id).where('is_primary', '=', true).where('retired_at', 'is', null).execute();
      }
      const last4 = b.account_number.slice(-4);
      const row = await trx
        .insertInto('customer_bank_accounts')
        .values({
          customer_id: id,
          account_holder_name: b.account_holder_name,
          account_number_enc: this.cipher.encrypt(b.account_number, `bank:${id}`),
          account_last4: last4,
          bank_name: b.bank_name,
          branch_address: b.branch_address ?? null,
          ifsc: b.ifsc,
          is_primary: b.is_primary,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const { account_number: _n, ...safe } = b;
      await this.audit.write(ctx, { action: 'customer.bank_account_add', entityType: 'customer', entityId: id, after: { ...safe, account_last4: last4, bank_account_id: row.id } }, trx);
      return { id: row.id, account_last4: last4 };
    });
  }

  /**
   * Capture PAN from the physical card, save it as a current identifier, and compare demographics
   * to what came from Aadhaar. Pure local comparison — no external network call. Verdict + per-field
   * result go to the audit log and are returned to the caller for the UI.
   */
  async capturePan(
    ctx: RequestContext,
    id: string,
    b: { pan_number: string; name_on_pan: string; date_of_birth_on_pan: string; father_name_on_pan?: string },
  ) {
    const panNumber = b.pan_number.trim().toUpperCase();
    return this.db.transaction().execute(async (trx) => {
      const c = await this.editable(ctx.principal!, id, trx);

      // Upsert PAN as the customer's current identifier
      const n = normalizeIdentifier('pan', panNumber);
      const index = n.plain ? this.blindIndex('pan', n.plain) : null;
      if (index) {
        const holder = await trx
          .selectFrom('customer_identifiers')
          .select('customer_id')
          .where('id_type', '=', 'pan')
          .where('blind_index', '=', index)
          .where('superseded_at', 'is', null)
          .executeTakeFirst();
        if (holder && holder.customer_id !== id) throw await this.strongDuplicate(ctx, id, 'pan', holder.customer_id);
      }
      await trx.updateTable('customer_identifiers').set({ superseded_at: new Date() }).where('customer_id', '=', id).where('id_type', '=', 'pan').where('superseded_at', 'is', null).execute();
      try {
        await trx
          .insertInto('customer_identifiers')
          .values({
            customer_id: id,
            id_type: 'pan',
            masked_value: n.masked,
            value_enc: n.plain ? this.cipher.encrypt(n.plain, `identifier:pan:${id}`) : null,
            blind_index: index,
            key_version: FieldCipher.KEY_VERSION,
          })
          .execute();
      } catch (err) {
        if (isUniqueViolation(err, 'ux_identifier_blind')) throw new AppError(409, 'duplicate_strong');
        throw err;
      }

      const match = matchPanAgainstCustomer(
        { name: b.name_on_pan, dob: b.date_of_birth_on_pan, father: b.father_name_on_pan ?? null },
        { name: c.full_name, dob: String(c.date_of_birth).slice(0, 10), father: c.father_name ?? null },
      );

      await this.audit.write(ctx, {
        action: 'customer.pan_capture',
        entityType: 'customer',
        entityId: id,
        after: {
          pan_masked: n.masked,
          verdict: match.verdict,
          name_match: match.name_match,
          dob_match: match.dob_match,
          father_name_match: match.father_name_match,
          reasons: match.reasons,
        },
      }, trx);

      return {
        identifier: { id_type: 'pan' as const, masked: n.masked },
        match,
      };
    });
  }

  /**
   * Pull a fresh credit report for the customer through the configured bureau provider and store
   * a redacted summary in credit_reports. No cache: each call hits the provider (and the wallet).
   */
  async pullCreditReport(ctx: RequestContext, id: string) {
    const principal = ctx.principal!;
    if ((await this.scope.customerAccess(principal, id)) !== 'full') throw notFound();

    const enabled = await this.settings.getOrNull<boolean>('integration_credit_bureau_enabled');
    const providerKey = (await this.settings.getOrNull<string>('integration_credit_bureau_provider')) ?? 'none';
    if (!enabled || providerKey === 'none') {
      throw new AppError(503, 'provider_not_configured', { detail: 'Credit bureau is switched off. Enable a provider under Settings → Integrations.' });
    }
    if (!providerKey.startsWith('surepass_')) {
      throw new AppError(503, 'provider_not_configured', { detail: `No adapter for provider ${providerKey}` });
    }
    const bureau = providerKey.slice('surepass_'.length) as 'cibil' | 'experian' | 'equifax';
    if (bureau !== 'cibil' && bureau !== 'experian' && bureau !== 'equifax') {
      throw new AppError(503, 'provider_not_configured', { detail: `Unsupported SurePass bureau: ${bureau}` });
    }
    const apiKey = await this.settings.getOrNull<string>('integration_credit_bureau_api_key');
    if (!apiKey) throw new AppError(503, 'provider_not_configured', { detail: 'Credit bureau API key is not configured' });
    const baseUrl = (await this.settings.getOrNull<string>('integration_credit_bureau_base_url')) ?? 'https://kyc-api.surepass.io';

    const customer = await this.db
      .selectFrom('customers')
      .select(['id', 'full_name', 'date_of_birth', 'primary_mobile', 'gender'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (!customer) throw notFound();

    const panRow = await this.db
      .selectFrom('customer_identifiers')
      .select(['value_enc'])
      .where('customer_id', '=', id)
      .where('id_type', '=', 'pan')
      .where('superseded_at', 'is', null)
      .executeTakeFirst();
    if (!panRow?.value_enc) {
      throw new AppError(422, 'validation_failed', { errors: [{ field: 'pan', message: 'Capture the PAN before pulling a credit report' }] });
    }
    let pan: string;
    try { pan = this.cipher.decrypt(panRow.value_enc, `identifier:pan:${id}`).toString('utf-8'); }
    catch (e) {
      this.log.warn(`Could not decrypt PAN for ${id}: ${e instanceof Error ? e.message : String(e)}`);
      throw new AppError(500, 'validation_failed', { detail: 'Could not read the stored PAN' });
    }

    const attemptRef = randomUUID();
    const { SurepassCreditBureauProvider } = await import('@newwin/integrations');
    const provider = new SurepassCreditBureauProvider({ bureau, baseUrl, apiKey });

    const started = new Date();
    const result = await provider.verify({
      check: 'credit_bureau',
      attemptReference: attemptRef,
      fullName: customer.full_name,
      dateOfBirth: String(customer.date_of_birth).slice(0, 10),
      pan,
      ...(customer.primary_mobile ? { mobile: String(customer.primary_mobile) } : {}),
      ...(customer.gender ? { gender: String(customer.gender) } : {}),
    });

    const validDays = (await this.settings.getOrNull<Record<string, number | null>>('verification_validity_days'))?.credit_bureau ?? 90;
    const expiresAt = new Date(Date.now() + Math.max(1, validDays) * 86_400_000);

    let credit_report_id: string | null = null;
    if (result.credit) {
      const inserted = await this.db
        .insertInto('credit_reports')
        .values({
          verification_attempt_id: null,
          customer_id: id,
          bureau,
          report_reference: result.credit.reference,
          score: result.credit.score,
          score_note: result.credit.scoreNote,
          active_loan_count: result.credit.activeLoanCount,
          is_mock: provider.isMock,
          pulled_at: started,
          expires_at: expiresAt,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      credit_report_id = inserted.id;
    }

    await this.audit.write(ctx, {
      action: 'customer.credit_pull',
      entityType: 'customer',
      entityId: id,
      after: {
        provider: provider.name,
        bureau,
        outcome: result.outcome,
        error_code: result.errorCode,
        score: result.credit?.score ?? null,
        active_loan_count: result.credit?.activeLoanCount ?? null,
        attempt_reference: attemptRef,
      },
    });

    return {
      id: credit_report_id,
      bureau,
      provider: provider.name,
      is_mock: provider.isMock,
      outcome: result.outcome,
      error_code: result.errorCode,
      score: result.credit?.score ?? null,
      score_note: result.credit?.scoreNote ?? null,
      active_loan_count: result.credit?.activeLoanCount ?? null,
      pulled_at: started.toISOString(),
      expires_at: expiresAt.toISOString(),
      summary: result.summary,
    };
  }

  async latestCreditReport(principal: Principal, id: string) {
    if ((await this.scope.customerAccess(principal, id)) !== 'full') throw notFound();
    const row = await this.db
      .selectFrom('credit_reports')
      .select(['id', 'bureau', 'report_reference', 'score', 'score_note', 'active_loan_count', 'is_mock', 'pulled_at', 'expires_at'])
      .where('customer_id', '=', id)
      .orderBy('pulled_at', 'desc')
      .executeTakeFirst();
    return row ?? null;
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
      this.db.selectFrom('loans').select(['id', 'loan_no', 'status', 'sanctioned_amount', 'sanctioned_at', 'activated_at', 'closed_at']).where('customer_id', '=', id).orderBy('sanctioned_at', 'desc').execute(),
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
