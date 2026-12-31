import { Inject, Injectable } from '@nestjs/common';
import {
  APPLICATION_FIELDS,
  type ApplicationStatus,
  type CorrectionField,
  type FieldError,
  type applicationCreateRequest,
  type applicationListQuery,
  type applicationMembersRequest,
  type applicationPatchRequest,
  type requestCorrectionRequest,
  type responsibleAgentQuery,
} from '@newwin/contracts';
import Decimal from 'decimal.js';
import { sql } from 'kysely';
import type { z } from 'zod';
import { minimumAge } from '../../common/age';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { yearIst } from '../../common/dates';
import { AppError, conflict, invalid, notFound } from '../../common/errors';
import { maskText } from '../../common/masking';
import { decodeOffsetCursor, pageResult } from '../../common/pagination';
import { ScopeService } from '../../common/scope.service';
import { CONFIG, type AppConfig } from '../../config/config';
import { periodsOf } from '../loans/terms';
import { productTerms } from '../products/products.service';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { SettingsService } from '../settings/settings.service';
import { DocumentsService } from '../documents/documents.service';
import { DEPENDS, evaluate } from './checks';
import { refusesMock } from '../verifications/shown';

/** §15.2: every allowed status change, and nothing else. */
const TRANSITIONS: Record<ApplicationStatus, ApplicationStatus[]> = {
  draft: ['submitted'],
  submitted: ['verification_pending', 'verification_completed'],
  verification_pending: ['verification_completed'],
  verification_completed: ['under_review'],
  under_review: ['correction_required', 'approved', 'rejected'],
  correction_required: ['submitted'],
  approved: [],
  rejected: [],
};

type AppRow = { id: string; status: string; version: number; loan_type: string; group_id: string | null; product_id: string; requested_total: string; created_at: Date | string; interest_policy_id: string | null };

/**
 * Loan applications (§10, §11, §15, §27.16) and the two review steps brought forward from §27.18
 * (decision 0003). Every method checks scope first (404 outside it). Approval and rejection stay
 * in Slice 6.
 */
@Injectable()
export class ApplicationsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly documents: DocumentsService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private assertTransition(from: string, to: ApplicationStatus) {
    if (!TRANSITIONS[from as ApplicationStatus]?.includes(to)) throw new AppError(409, 'invalid_transition', { detail: `An application cannot go from ${from} to ${to}` });
  }

  private async locked(principal: Principal, id: string, trx: Executor): Promise<AppRow> {
    if (!(await this.scope.applicationVisible(principal, id, trx))) throw notFound();
    return trx
      .selectFrom('loan_applications')
      .select(['id', 'status', 'version', 'loan_type', 'group_id', 'product_id', 'requested_total', 'created_at', 'interest_policy_id'])
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirstOrThrow();
  }

  private async groupSizeLimits(): Promise<{ min: number; max: number } | null> {
    return this.settings.getOrNull<{ min: number; max: number }>('group_size_limits');
  }

  /** Open correction items, and every field they open (§15.4: "plus anything that depends on them"). */
  private async openFields(trx: Executor, appId: string) {
    const items = await trx.selectFrom('application_correction_items').select(['id', 'field', 'application_member_id']).where('application_id', '=', appId).where('resolved_at', 'is', null).execute();
    const app = new Set<string>();
    const member = new Map<string, Set<string>>();
    const all = new Set<string>();
    for (const i of items) {
      const fields = [i.field, ...(DEPENDS[i.field as CorrectionField] ?? [])];
      for (const f of fields) {
        all.add(f);
        if ((APPLICATION_FIELDS as readonly string[]).includes(f) || !i.application_member_id) app.add(f);
        else {
          if (!member.has(i.application_member_id)) member.set(i.application_member_id, new Set());
          member.get(i.application_member_id)!.add(f);
        }
      }
      // A member item for requested_amount also opens the group total, which depends on it.
      if (i.application_member_id && i.field === 'requested_amount') app.add('requested_total');
    }
    return { items, app, member, all };
  }

  private async options(trx: Executor, productId: string) {
    const rows = await trx.selectFrom('loan_product_options').select(['option_type', 'value']).where('product_id', '=', productId).where('option_set', '=', 'product').where('is_active', '=', true).execute();
    return {
      amounts: new Set(rows.filter((r) => r.option_type === 'amount').map((r) => new Decimal(r.value).toFixed(2))),
      tenures: new Set(rows.filter((r) => r.option_type === 'tenure_weeks').map((r) => Number(r.value))),
    };
  }

  // ---------- List and detail ----------

  async list(principal: Principal, q: z.infer<typeof applicationListQuery>) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const scope = this.scope.of(principal);
    let base = this.db
      .selectFrom('loan_applications as a')
      .innerJoin('loan_products as p', 'p.id', 'a.product_id')
      .leftJoin('groups as g', 'g.id', 'a.group_id');
    if (!scope.all) base = base.where('a.id', 'in', sql<string>`(SELECT id FROM (${this.scope.applicationsOf(scope)}) s)`);
    if (q.agent_id) base = base.where('a.agent_id', '=', q.agent_id);
    if (q.status) base = base.where('a.status', '=', q.status);
    if (q.loan_type) base = base.where('a.loan_type', '=', q.loan_type);
    if (q.branch_id) base = base.where('a.branch_id', '=', q.branch_id);
    if (q.center_id) base = base.where('a.center_id', '=', q.center_id);
    if (q.from) base = base.where(sql<boolean>`(a.created_at AT TIME ZONE 'Asia/Kolkata')::date >= ${q.from}::date`);
    if (q.to) base = base.where(sql<boolean>`(a.created_at AT TIME ZONE 'Asia/Kolkata')::date <= ${q.to}::date`);
    const total = Number((await base.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirst())?.n ?? 0);
    const rows = await base
      .select([
        'a.id',
        'a.application_no',
        'a.loan_type',
        'a.requested_total',
        'a.tenure_weeks',
        periodsOf.as('periods_per_year'),
        'a.status',
        'a.created_at',
        'a.updated_at',
        'a.submitted_at',
        'p.name as product_name',
        'g.name as group_name',
        sql<string | null>`(SELECT c.full_name FROM application_members m JOIN customers c ON c.id = m.customer_id WHERE m.application_id = a.id AND m.member_status <> 'removed' ORDER BY m.member_application_no LIMIT 1)`.as('first_borrower'),
        sql<number>`(SELECT count(*)::int FROM application_members m WHERE m.application_id = a.id AND m.member_status <> 'removed')`.as('members'),
      ])
      .orderBy('a.updated_at', 'desc')
      .orderBy('a.id')
      .limit(page.limit)
      .offset(page.offset)
      .execute();
    return pageResult(rows, page, total);
  }

  async get(principal: Principal, id: string) {
    if (!(await this.scope.applicationVisible(principal, id))) throw notFound();
    const a = await this.db
      .selectFrom('loan_applications as a')
      .innerJoin('loan_products as p', 'p.id', 'a.product_id')
      .innerJoin('branches as b', 'b.id', 'a.branch_id')
      .leftJoin('centers as ct', 'ct.id', 'a.center_id')
      .leftJoin('groups as g', 'g.id', 'a.group_id')
      .leftJoin('users as u', 'u.id', 'a.agent_id')
      .leftJoin('users as cr', 'cr.id', 'a.created_by')
      .selectAll('a')
      .select(['p.name as product_name', 'p.code as product_code', 'b.name as branch_name', 'ct.name as center_name', 'g.name as group_name', 'g.group_code', 'u.full_name as agent_name', 'cr.full_name as created_by_name', periodsOf.as('periods_per_year')])
      .where('a.id', '=', id)
      .executeTakeFirstOrThrow();
    const ev = await evaluate(this.db, id, { groupSizeLimits: await this.groupSizeLimits(), minimumAge: await minimumAge(this.settings), refuseMock: refusesMock(this.config) });
    const open = await this.openFields(this.db, id);
    const items = await this.db
      .selectFrom('application_correction_items')
      .select(['id', 'field', 'application_member_id', 'requested_at', 'resolved_at'])
      .where('application_id', '=', id)
      .orderBy('requested_at', 'desc')
      .execute();
    const lastReturn = await this.db.selectFrom('approval_history').select(['reason', 'acted_at']).where('application_id', '=', id).where('action', '=', 'correction_requested').orderBy('id', 'desc').executeTakeFirst();
    const opts = await this.options(this.db, a.product_id);
    const editable =
      a.status === 'draft'
        ? { all: true, application: [...APPLICATION_FIELDS], members: {} as Record<string, string[]> }
        : a.status === 'correction_required'
          ? { all: false, application: [...open.app], members: Object.fromEntries([...open.member].map(([k, v]) => [k, [...v]])) }
          : { all: false, application: [], members: {} };
    return {
      ...a,
      members: ev.members,
      missing: ev.errors,
      warnings: ev.warnings,
      correction: { reason: lastReturn?.reason ?? null, requested_at: lastReturn?.acted_at ?? null, items },
      editable,
      options: { amounts: [...opts.amounts].sort((x, y) => Number(x) - Number(y)), tenure_weeks: [...opts.tenures].sort((x, y) => x - y) },
    };
  }

  async history(principal: Principal, id: string) {
    if (!(await this.scope.applicationVisible(principal, id))) throw notFound();
    const rows = await this.db
      .selectFrom('approval_history as h')
      .innerJoin('users as u', 'u.id', 'h.actor_id')
      .select(['h.action', 'h.from_status', 'h.to_status', 'h.reason', 'h.acted_at', 'u.full_name as actor'])
      .where('h.application_id', '=', id)
      .orderBy('h.id')
      .execute();
    return { data: rows, meta: { next_cursor: null, total: rows.length } };
  }

  // ---------- Draft ----------

  /** The agent a new application for this borrower or group would belong to (decision 0009). */
  async responsibleAgent(principal: Principal, q: z.infer<typeof responsibleAgentQuery>) {
    if (q.customer_id ? (await this.scope.customerAccess(principal, q.customer_id)) !== 'full' : !(await this.scope.groupVisible(principal, q.group_id!))) throw notFound();
    const scope = this.scope.of(principal);
    // An agent's own applications are always theirs, whoever else serves the borrower.
    if (scope.agentId) {
      const me = await this.db.selectFrom('users').select(['id', 'full_name']).where('id', '=', scope.agentId).executeTakeFirstOrThrow();
      return me;
    }
    return this.scope.responsibleAgent(q.customer_id ? { customerId: q.customer_id } : { groupId: q.group_id! });
  }

  async create(ctx: RequestContext, b: z.infer<typeof applicationCreateRequest>) {
    const principal = ctx.principal!;
    const scope = this.scope.of(principal);
    return this.db.transaction().execute(async (trx) => {
      const product = await trx.selectFrom('loan_products').select(['id', 'loan_type', 'is_active', 'name', 'default_interest_policy_id']).where('id', '=', b.product_id).executeTakeFirst();
      if (!product) throw invalid('product_id', 'Choose a product');
      if (!product.is_active) throw new AppError(422, 'product_inactive');
      // F-06: no loan starts without a rate. What goes wrong is said with where to put it right.
      await productTerms(trx, this.config.env, product);
      if ((product.loan_type === 'business') !== Boolean(b.business)) throw invalid('business', b.business ? 'Only a business loan has a business' : 'Enter the business name, kind and address');
      if (!b.requested_total || !b.tenure_weeks || !b.purpose) {
        throw new AppError(422, 'validation_failed', {
          errors: [
            ...(!b.requested_total ? [{ field: 'requested_total', message: 'Required' }] : []),
            ...(!b.tenure_weeks ? [{ field: 'tenure_weeks', message: 'Required' }] : []),
            ...(!b.purpose ? [{ field: 'purpose', message: 'Required' }] : []),
          ],
        });
      }
      const opts = await this.options(trx, product.id);
      const optionErrors: FieldError[] = [];
      if (!opts.tenures.has(b.tenure_weeks)) optionErrors.push({ field: 'tenure_weeks', message: 'Choose one of the listed numbers' });
      let branchId: string;
      let centerId: string | null;
      let groupId: string | null = null;
      let customerId: string | null = null;
      let defaultAgent: string | null = null;
      if (product.loan_type === 'group') {
        if (!b.group_id) throw invalid('group_id', 'Choose the group');
        if (b.customer_id) throw invalid('customer_id', 'A group application takes its borrowers from the group');
        if (!(await this.scope.groupVisible(principal, b.group_id, trx))) throw notFound();
        const g = await trx.selectFrom('groups').select(['id', 'branch_id', 'center_id', 'status']).where('id', '=', b.group_id).executeTakeFirstOrThrow();
        if (g.status === 'dissolved') throw invalid('group_id', 'This group is dissolved');
        branchId = g.branch_id;
        centerId = g.center_id;
        groupId = g.id;
        defaultAgent = (await this.scope.responsibleAgent({ groupId: g.id }, trx))?.id ?? null;
      } else {
        if (b.group_id) throw invalid('group_id', 'This loan is for one person and has no group');
        if (!b.customer_id) throw invalid('customer_id', 'Choose the borrower');
        if ((await this.scope.customerAccess(principal, b.customer_id, trx)) !== 'full') throw notFound();
        const c = await trx.selectFrom('customers').select(['id', 'branch_id', 'center_id', 'status']).where('id', '=', b.customer_id).executeTakeFirstOrThrow();
        if (c.status !== 'active') throw invalid('customer_id', 'Only an active customer can borrow');
        if (!opts.amounts.has(new Decimal(b.requested_total).toFixed(2))) optionErrors.push({ field: 'requested_total', message: opts.amounts.size ? 'Choose one of the listed amounts' : 'No amount options are confirmed for this product' });
        branchId = c.branch_id;
        centerId = c.center_id;
        customerId = c.id;
        defaultAgent = (await this.scope.responsibleAgent({ customerId: c.id }, trx))?.id ?? null;
      }
      if (optionErrors.length) throw new AppError(422, 'option_not_allowed', { errors: optionErrors });
      // A field agent's application is theirs. From the office the agent is optional: a branch may have none.
      let agentId: string | null;
      if (scope.agentId) {
        if (b.agent_id && b.agent_id !== scope.agentId) throw invalid('agent_id', 'Only the office can choose another Field Executive');
        agentId = scope.agentId;
      } else {
        agentId = b.agent_id ?? defaultAgent;
        if (agentId) await this.scope.requireAgent(agentId, trx);
      }
      let businessId: string | null = null;
      if (b.business) {
        const owner = await trx.selectFrom('customers').select('full_name').where('id', '=', customerId!).executeTakeFirstOrThrow();
        const { business_type_other = null, ...rest } = b.business;
        // The same shop for a second loan is the same record.
        const known = await trx.selectFrom('businesses').select('id').where('customer_id', '=', customerId!).where('status', '=', 'active').where(sql<boolean>`lower(name) = lower(${rest.name})`).executeTakeFirst();
        businessId = known
          ? (await trx.updateTable('businesses').set({ ...rest, business_type_other, updated_at: new Date() }).where('id', '=', known.id).returning('id').executeTakeFirstOrThrow()).id
          : (await trx.insertInto('businesses').values({ ...rest, business_type_other, customer_id: customerId!, owner_name: owner.full_name }).returning('id').executeTakeFirstOrThrow()).id;
      }
      const applicationNo = await this.nextApplicationNo(trx);
      const row = await trx
        .insertInto('loan_applications')
        .values({
          application_no: applicationNo,
          product_id: product.id,
          loan_type: product.loan_type,
          branch_id: branchId,
          center_id: centerId,
          group_id: groupId,
          business_id: businessId,
          agent_id: agentId,
          created_by: principal.userId,
          requested_total: b.requested_total,
          tenure_weeks: b.tenure_weeks,
          purpose: b.purpose,
        })
        .returning(['id', 'application_no', 'status'])
        .executeTakeFirstOrThrow();
      if (customerId) await this.writeMembers(trx, row.id, applicationNo, [{ customer_id: customerId, requested_amount: b.requested_total }]);
      await this.audit.write(ctx, { action: 'application.create', entityType: 'application', entityId: row.id, after: { ...b, application_no: applicationNo, agent_id: agentId } }, trx);
      return row;
    });
  }

  /** NWA-<IST year>-000001; one counter row per year, row-locked so a rolled-back draft leaves no gap. */
  private async nextApplicationNo(trx: Executor): Promise<string> {
    const year = yearIst();
    const scope = `application:${year}`;
    await trx.insertInto('number_sequences').values({ scope, prefix: `NWA-${year}-`, last_value: 0, pad_length: 6 }).onConflict((oc) => oc.column('scope').doNothing()).execute();
    const seq = await trx
      .updateTable('number_sequences')
      .set({ last_value: sql<string>`last_value + 1` })
      .where('scope', '=', scope)
      .returning(['prefix', 'last_value', 'pad_length'])
      .executeTakeFirstOrThrow();
    return `${seq.prefix}${String(seq.last_value).padStart(seq.pad_length, '0')}`;
  }

  async discardDraft(ctx: RequestContext, id: string) {
    return this.db.transaction().execute(async (trx) => {
      const a = await this.locked(ctx.principal!, id, trx);
      if (a.status !== 'draft') throw new AppError(409, 'invalid_transition', { detail: `Only draft applications can be deleted (this one is ${a.status.replace(/_/g, ' ')})` });
      await trx.deleteFrom('application_members').where('application_id', '=', id).execute();
      await trx.deleteFrom('loan_applications').where('id', '=', id).execute();
      await this.audit.write(ctx, { action: 'application.delete', entityType: 'application', entityId: id, before: { status: a.status } }, trx);
    });
  }

  async patch(ctx: RequestContext, id: string, b: z.infer<typeof applicationPatchRequest>) {
    return this.db.transaction().execute(async (trx) => {
      const a = await this.locked(ctx.principal!, id, trx);
      if (a.version !== b.version) throw conflict('version_conflict');
      const { version: _v, ...changes } = b;
      const fields = Object.keys(changes);
      await this.assertEditable(trx, a, fields);
      const opts = await this.options(trx, a.product_id);
      if (b.tenure_weeks !== undefined && !opts.tenures.has(b.tenure_weeks)) throw new AppError(422, 'option_not_allowed', { errors: [{ field: 'tenure_weeks', message: 'Choose one of the listed numbers' }] });
      if (b.requested_total !== undefined && a.loan_type === 'group') throw invalid('requested_total', 'The total is worked out from the members');
      if (b.requested_total !== undefined && !opts.amounts.has(new Decimal(b.requested_total).toFixed(2))) {
        throw new AppError(422, 'option_not_allowed', { errors: [{ field: 'requested_total', message: 'Choose one of the listed amounts' }] });
      }
      const after = await trx
        .updateTable('loan_applications')
        .set({ ...changes, version: a.version + 1, updated_at: new Date() })
        .where('id', '=', id)
        .where('version', '=', b.version)
        .returning(['id', 'version'])
        .executeTakeFirst();
      if (!after) throw conflict('version_conflict');
      // An individual loan has one borrower, whose amount is the loan amount.
      if (b.requested_total !== undefined && a.loan_type !== 'group') {
        await trx.updateTable('application_members').set({ requested_amount: b.requested_total }).where('application_id', '=', id).where('member_status', '!=', 'removed').execute();
      }
      await this.audit.write(ctx, { action: 'application.update', entityType: 'application', entityId: id, before: { requested_total: a.requested_total }, after: changes }, trx);
      return after;
    });
  }

  /** Draft: anything. Returned: only the open items and what depends on them. Otherwise: nothing (§15.4). */
  private async assertEditable(trx: Executor, a: AppRow, fields: string[], memberFields?: Map<string, string[]>) {
    if (a.status === 'draft') return;
    if (a.status !== 'correction_required') throw new AppError(409, 'not_editable', { detail: `A ${a.status.replace(/_/g, ' ')} application cannot be changed` });
    const open = await this.openFields(trx, a.id);
    const refused: FieldError[] = fields.filter((f) => !open.app.has(f)).map((f) => ({ field: f, message: 'Not flagged for correction' }));
    for (const [memberId, fs] of memberFields ?? []) {
      for (const f of fs) {
        if (!open.app.has('members') && !open.member.get(memberId)?.has(f)) refused.push({ field: f, message: 'Not flagged for correction', member_id: memberId });
      }
    }
    if (refused.length) throw new AppError(409, 'not_editable', { detail: 'Only the items the admin flagged can be changed', errors: refused });
  }

  async putMembers(ctx: RequestContext, id: string, b: z.infer<typeof applicationMembersRequest>) {
    return this.db.transaction().execute(async (trx) => {
      const a = await this.locked(ctx.principal!, id, trx);
      const current = await trx.selectFrom('application_members').select(['id', 'customer_id', 'requested_amount', 'nominee_id', 'guarantor_id', 'member_status']).where('application_id', '=', id).execute();
      const live = current.filter((m) => m.member_status !== 'removed');

      // What changes, per member, decides what must be open on a returned application.
      const changed = new Map<string, string[]>();
      let setChanged = live.length !== b.members.length;
      for (const m of b.members) {
        const was = live.find((x) => x.customer_id === m.customer_id);
        if (!was) {
          setChanged = true;
          continue;
        }
        const fs: string[] = [];
        if (!new Decimal(was.requested_amount).eq(m.requested_amount)) fs.push('requested_amount');
        if (m.nominee_id !== undefined && m.nominee_id !== was.nominee_id) fs.push('nominee');
        if (m.guarantor_id !== undefined && m.guarantor_id !== was.guarantor_id) fs.push('guarantor');
        if (fs.length) changed.set(was.id, fs);
      }
      await this.assertEditable(trx, a, setChanged ? ['members'] : [], changed);

      const errors: FieldError[] = [];
      if (a.loan_type !== 'group' && b.members.length !== 1) throw invalid('members', 'This loan has exactly one borrower');
      const seen = new Set<string>();
      for (const [i, m] of b.members.entries()) {
        if (seen.has(m.customer_id)) errors.push({ field: `members[${i}].customer_id`, message: 'This customer is listed twice' });
        seen.add(m.customer_id);
      }
      if (a.loan_type === 'group') {
        const active = await trx.selectFrom('group_members').select('customer_id').where('group_id', '=', a.group_id!).where('left_on', 'is', null).execute();
        const bad = b.members.map((m, i) => ({ m, i })).filter(({ m }) => !active.some((x) => x.customer_id === m.customer_id));
        if (bad.length) throw new AppError(422, 'not_a_member', { errors: bad.map(({ i }) => ({ field: `members[${i}].customer_id`, message: 'Not an active member of this group' })) });
      } else {
        const only = live[0];
        if (only && only.customer_id !== b.members[0]!.customer_id) throw invalid('members[0].customer_id', 'Start a new application for another borrower');
      }
      const opts = await this.options(trx, a.product_id);
      for (const [i, m] of b.members.entries()) {
        if ((await this.scope.customerAccess(ctx.principal!, m.customer_id, trx)) !== 'full') throw notFound();
        if (!opts.amounts.has(new Decimal(m.requested_amount).toFixed(2))) errors.push({ field: `members[${i}].requested_amount`, message: opts.amounts.size ? 'Choose one of the listed amounts' : 'No amount options are confirmed for this product' });
        if (m.nominee_id) {
          const n = await trx.selectFrom('nominees').select('id').where('id', '=', m.nominee_id).where('customer_id', '=', m.customer_id).executeTakeFirst();
          if (!n) errors.push({ field: `members[${i}].nominee_id`, message: 'Choose one of this customer’s nominees' });
        }
        if (m.guarantor_id) {
          const g = await trx.selectFrom('guarantors').select('id').where('id', '=', m.guarantor_id).where('customer_id', '=', m.customer_id).executeTakeFirst();
          if (!g) errors.push({ field: `members[${i}].guarantor_id`, message: 'Choose one of this customer’s guarantors' });
        }
      }
      if (errors.length) throw new AppError(422, errors.some((e) => e.field.endsWith('requested_amount')) ? 'option_not_allowed' : 'validation_failed', { errors });

      const appNo = (await trx.selectFrom('loan_applications').select('application_no').where('id', '=', id).executeTakeFirstOrThrow()).application_no;
      await this.writeMembers(trx, id, appNo, b.members);
      // C-21: the loan total is what the members add up to. Nobody types it.
      const total = b.members.reduce((s, m) => s.plus(m.requested_amount), new Decimal(0)).toFixed(2);
      const v = await trx.updateTable('loan_applications').set({ requested_total: total, version: sql<number>`version + 1`, updated_at: new Date() }).where('id', '=', id).returning(['version', 'requested_total']).executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'application.members', entityType: 'application', entityId: id, after: { members: b.members } }, trx);
      return { requested_total: v.requested_total, version: v.version };
    });
  }

  /**
   * Upserts the borrower rows. A borrower taken off a draft becomes "removed" rather than deleted,
   * so member application numbers are never reused.
   */
  private async writeMembers(trx: Executor, appId: string, appNo: string, members: { customer_id: string; requested_amount: string; nominee_id?: string | null; guarantor_id?: string | null }[]) {
    const existing = await trx.selectFrom('application_members').select(['id', 'customer_id', 'member_status']).where('application_id', '=', appId).execute();
    let next = existing.length;
    for (const m of members) {
      const nominee = m.nominee_id ?? (await trx.selectFrom('nominees').select('id').where('customer_id', '=', m.customer_id).where('is_current', '=', true).executeTakeFirst())?.id ?? null;
      const guarantor = m.guarantor_id ?? (await trx.selectFrom('guarantors').select('id').where('customer_id', '=', m.customer_id).where('is_current', '=', true).executeTakeFirst())?.id ?? null;
      const priorLoan = await trx.selectFrom('loans').select('id').where('customer_id', '=', m.customer_id).executeTakeFirst();
      const cycle = priorLoan ? 'repeat' : 'first';
      const was = existing.find((e) => e.customer_id === m.customer_id);
      if (was) {
        await trx.updateTable('application_members').set({ requested_amount: m.requested_amount, nominee_id: nominee, guarantor_id: guarantor, member_status: 'pending', cycle_type: cycle }).where('id', '=', was.id).execute();
      } else {
        next += 1;
        await trx
          .insertInto('application_members')
          .values({ application_id: appId, customer_id: m.customer_id, member_application_no: `${appNo}-${String(next).padStart(2, '0')}`, requested_amount: m.requested_amount, nominee_id: nominee, guarantor_id: guarantor, cycle_type: cycle })
          .execute();
      }
    }
    const keep = members.map((m) => m.customer_id);
    const gone = existing.filter((e) => !keep.includes(e.customer_id) && e.member_status !== 'removed').map((e) => e.id);
    if (gone.length) await trx.updateTable('application_members').set({ member_status: 'removed' }).where('id', 'in', gone).execute();
  }

  // ---------- Submit ----------

  async submit(ctx: RequestContext, id: string, version: number) {
    const out = await this.db.transaction().execute(async (trx) => {
      const a = await this.locked(ctx.principal!, id, trx);
      if (a.version !== version) throw conflict('version_conflict');
      if (a.status !== 'draft' && a.status !== 'correction_required') throw new AppError(409, 'invalid_transition', { detail: `A ${a.status.replace(/_/g, ' ')} application cannot be submitted` });
      const ev = await evaluate(trx, id, { groupSizeLimits: a.loan_type === 'group' ? await this.groupSizeLimits() : null, minimumAge: await minimumAge(this.settings, trx), refuseMock: refusesMock(this.config) });
      if (ev.errors.length) throw new AppError(422, 'submission_incomplete', { errors: ev.errors });

      const resubmit = a.status === 'correction_required';
      // C-14: from here on the application keeps the terms the product has now. Sent back and sent again, it keeps them.
      const terms = a.interest_policy_id ? null : await productTerms(trx, this.config.env, await trx.selectFrom('loan_products').select(['name', 'default_interest_policy_id']).where('id', '=', a.product_id).executeTakeFirstOrThrow());
      const to: ApplicationStatus = ev.verificationsDone ? 'verification_completed' : 'verification_pending';
      this.assertTransition(a.status, 'submitted');
      this.assertTransition('submitted', to);
      const now = new Date();
      const members = await trx.selectFrom('application_members').select(['id', 'customer_id', 'income_assessment_id']).where('application_id', '=', id).where('member_status', '!=', 'removed').execute();
      for (const m of members) {
        const c = await trx.selectFrom('customers').select(['customer_code', 'full_name', 'date_of_birth', 'primary_mobile']).where('id', '=', m.customer_id).executeTakeFirstOrThrow();
        const partner = await trx.selectFrom('co_borrowers').select('id').where('customer_id', '=', m.customer_id).where('is_current', '=', true).executeTakeFirst();
        const income = await trx.selectFrom('income_assessments').select('id').where('customer_id', '=', m.customer_id).orderBy('assessed_at', 'desc').executeTakeFirst();
        // The profile as it stood when submitted; the full Aadhaar never exists to be copied (rule 5).
        await trx
          .updateTable('application_members')
          .set({ income_assessment_id: income?.id ?? null, co_borrower_id: partner?.id ?? null, profile_snapshot: JSON.stringify({ ...c, primary_mobile: maskText(c.primary_mobile), snapshot_at: now.toISOString() }) })
          .where('id', '=', m.id)
          .execute();
        // Pin the document versions this submission was made with (§24.3 application_documents).
        const docs = await trx.selectFrom('customer_documents').select(['id', 'document_type']).where('customer_id', '=', m.customer_id).where('is_current', '=', true).execute();
        for (const d of docs) {
          const pinned = await trx.selectFrom('application_documents').select('id').where('application_id', '=', id).where('customer_document_id', '=', d.id).executeTakeFirst();
          if (!pinned) await trx.insertInto('application_documents').values({ application_id: id, application_member_id: m.id, customer_document_id: d.id, label: d.document_type }).execute();
        }
      }
      await trx.updateTable('application_correction_items').set({ resolved_at: now, resolved_by: ctx.principal!.userId }).where('application_id', '=', id).where('resolved_at', 'is', null).execute();
      const after = await trx
        .updateTable('loan_applications')
        .set({ status: to, submitted_at: now, version: a.version + 1, updated_at: now, ...(terms ? { interest_policy_id: terms.id } : {}) })
        .where('id', '=', id)
        .returning(['id', 'status', 'version'])
        .executeTakeFirstOrThrow();
      await trx.insertInto('approval_history').values({ application_id: id, action: resubmit ? 'resubmitted' : 'submitted', from_status: a.status, to_status: to, actor_id: ctx.principal!.userId }).execute();
      await this.audit.write(ctx, { action: resubmit ? 'application.resubmit' : 'application.submit', entityType: 'application', entityId: id, before: { status: a.status }, after: { status: to, warnings: ev.warnings.map((w) => w.code) } }, trx);
      // E5: the form as submitted, one PDF per borrower, kept for every submission.
      const forms = await this.documents.queueApplicationForms(trx, ctx, id);
      return { ...after, warnings: ev.warnings, application_forms: forms };
    });
    this.documents.renderQueued(out.application_forms.filter((f) => f.id).map((f) => f.id!));
    return out;
  }

  /**
   * §15.2 "Verification Pending → Verification Completed, automatic": called after a check on any
   * of these customers ends.
   */
  async refreshVerificationState(trx: Executor, customerIds: string[]) {
    if (!customerIds.length) return;
    const apps = await trx
      .selectFrom('loan_applications as a')
      .select(['a.id', 'a.status'])
      .where('a.status', '=', 'verification_pending')
      .where('a.id', 'in', (eb) => eb.selectFrom('application_members').select('application_id').where('customer_id', 'in', customerIds).where('member_status', '!=', 'removed'))
      .forUpdate()
      .execute();
    for (const app of apps) {
      const ev = await evaluate(trx, app.id, { groupSizeLimits: null, minimumAge: null, refuseMock: refusesMock(this.config) });
      if (!ev.verificationsDone) continue;
      this.assertTransition(app.status, 'verification_completed');
      await trx.updateTable('loan_applications').set({ status: 'verification_completed', version: sql<number>`version + 1`, updated_at: new Date() }).where('id', '=', app.id).execute();
      await this.audit.write(null, { action: 'application.verification_completed', entityType: 'application', entityId: app.id, before: { status: app.status }, after: { status: 'verification_completed' } }, trx);
    }
  }

  // ---------- Review steps brought forward from §27.18 (decision 0003) ----------

  async startReview(ctx: RequestContext, id: string, version: number) {
    return this.db.transaction().execute(async (trx) => {
      const a = await this.locked(ctx.principal!, id, trx);
      if (a.version !== version) throw conflict('version_conflict');
      this.assertTransition(a.status, 'under_review');
      const existing = await trx.selectFrom('approvals').select('id').where('application_id', '=', id).executeTakeFirst();
      if (existing) await trx.updateTable('approvals').set({ assigned_to: ctx.principal!.userId }).where('id', '=', existing.id).execute();
      else await trx.insertInto('approvals').values({ application_id: id, assigned_to: ctx.principal!.userId }).execute();
      const after = await trx.updateTable('loan_applications').set({ status: 'under_review', version: a.version + 1, updated_at: new Date() }).where('id', '=', id).returning(['id', 'status', 'version']).executeTakeFirstOrThrow();
      await trx.insertInto('approval_history').values({ application_id: id, action: 'review_started', from_status: a.status, to_status: 'under_review', actor_id: ctx.principal!.userId }).execute();
      await this.audit.write(ctx, { action: 'application.review_start', entityType: 'application', entityId: id, before: { status: a.status }, after: { status: 'under_review' } }, trx);
      return after;
    });
  }

  async requestCorrection(ctx: RequestContext, id: string, b: z.infer<typeof requestCorrectionRequest>) {
    if (!b.reason.trim() || !b.items.length) throw new AppError(422, 'reason_required');
    if (/\b\d{4}[ -]?\d{4}[ -]?\d{4}\b/.test(b.reason)) throw new AppError(422, 'full_aadhaar_refused');
    return this.db.transaction().execute(async (trx) => {
      const a = await this.locked(ctx.principal!, id, trx);
      if (a.version !== b.version) throw conflict('version_conflict');
      this.assertTransition(a.status, 'correction_required');
      const members = await trx.selectFrom('application_members').select('id').where('application_id', '=', id).where('member_status', '!=', 'removed').execute();
      const errors: FieldError[] = [];
      for (const [i, item] of b.items.entries()) {
        const isApp = (APPLICATION_FIELDS as readonly string[]).includes(item.field);
        if (isApp && item.member_id) errors.push({ field: `items[${i}].member_id`, message: 'This item belongs to the application, not one member' });
        if (!isApp && !item.member_id) errors.push({ field: `items[${i}].member_id`, message: 'Choose the member this item is about' });
        if (item.member_id && !members.some((m) => m.id === item.member_id)) errors.push({ field: `items[${i}].member_id`, message: 'Not a borrower on this application' });
      }
      if (errors.length) throw new AppError(422, 'validation_failed', { errors });
      await trx
        .insertInto('application_correction_items')
        .values(b.items.map((item) => ({ application_id: id, application_member_id: item.member_id ?? null, field: item.field, requested_by: ctx.principal!.userId })))
        .execute();
      const after = await trx.updateTable('loan_applications').set({ status: 'correction_required', version: a.version + 1, updated_at: new Date() }).where('id', '=', id).returning(['id', 'status', 'version']).executeTakeFirstOrThrow();
      await trx.insertInto('approval_history').values({ application_id: id, action: 'correction_requested', from_status: a.status, to_status: 'correction_required', reason: b.reason, actor_id: ctx.principal!.userId }).execute();
      await this.audit.write(ctx, { action: 'application.correction_request', entityType: 'application', entityId: id, after: { items: b.items }, reason: b.reason }, trx);
      return after;
    });
  }
}
