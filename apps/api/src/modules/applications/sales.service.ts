import { Inject, Injectable } from '@nestjs/common';
import {
  BUSINESS_KINDS,
  addMoney,
  counted,
  isMoneyAboveZero,
  parseMoney,
  payWay,
  rupees,
  saleData,
  type ApplicationStatus,
  type BusinessKind,
  type FieldError,
  type LoanPreview,
  type ProductType,
  type SaleData,
  type SaleMemberView,
  type SaleNeed,
  type SalePerson,
  type SaleResult,
  type SaleView,
  type salePeopleQuery,
  type saleSaveRequest,
} from '@newwin/contracts';
import Decimal from 'decimal.js';
import { sql, type RawBuilder } from 'kysely';
import type { z } from 'zod';
import { minimumAge } from '../../common/age';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { todayIst } from '../../common/dates';
import { AppError, conflict, invalid, notFound } from '../../common/errors';
import { maskText } from '../../common/masking';
import { mobileFor } from '../../common/mobile';
import { nextYearlyNumber } from '../../common/numbers';
import { decodeOffsetCursor, likePattern, pageResult, mobileLike } from '../../common/pagination';
import { ScopeService } from '../../common/scope.service';
import { CONFIG, type AppConfig } from '../../config/config';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { DocumentsService } from '../documents/documents.service';
import { GroupsService } from '../groups/groups.service';
import { loadPolicy, type PolicyRow } from '../loans/terms';
import { ProductsService, productTerms } from '../products/products.service';
import { SettingsService } from '../settings/settings.service';
import { refusesMock } from '../verifications/shown';
import { askChanged, evaluate, gaps } from './checks';

type Draft = { id: string; kind: ProductType; status: string; data: unknown; group_code: string | null; group_id: string | null; application_id: string | null; version: number; created_by: string; updated_at: Date | string };
type Member = SaleData['members'][number];
type OpenFields = NonNullable<SaleView['correction']>;
/** Everything worked out from what was typed; the page and "Submit application" use the same one. */
type Worked = { view: SaleView; terms: PolicyRow | null };

const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);
const purposeOf = (m: Member) => (m.purpose === 'Other' ? m.purpose_other.trim() : m.purpose);

/**
 * The loan form (C-18 to C-22): one page for a group, an individual or a business loan. What is typed is kept
 * in sales_drafts; "Submit application" makes the group, its members and leaders, and the applications from
 * it in one transaction. Nothing about a person is asked again. A form belongs to who started it.
 */
/** Member `gm` of the group at stage `s` whose own loan the approver refused: free for another group, though this one goes on. */
const refusedIn = sql<boolean>`EXISTS (SELECT 1 FROM application_members am WHERE am.application_id = s.application_id AND am.customer_id = gm.customer_id AND am.member_status = 'rejected')`;

@Injectable()
export class SalesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly groups: GroupsService,
    private readonly products: ProductsService,
    private readonly documents: DocumentsService,
  ) {}

  // ---------- Finding a form ----------

  private mine(p: Principal): RawBuilder<boolean> {
    if (p.seesAll) return sql<boolean>`true`;
    const scope = this.scope.of(p);
    return sql<boolean>`(d.created_by = ${p.userId} OR d.data ->> 'agent_id' = ${p.userId} OR d.application_id IN (SELECT id FROM (${this.scope.applicationsOf(scope as { all: false; agentId: string })}) s))`;
  }

  private async load(p: Principal, id: string, db: Executor, lock = false): Promise<Draft> {
    let q = db.selectFrom('sales_drafts as d').select(['d.id', 'd.kind', 'd.status', 'd.data', 'd.group_code', 'd.group_id', 'd.application_id', 'd.version', 'd.created_by', 'd.updated_at']).where('d.id', '=', id).where(this.mine(p));
    if (lock) q = q.forUpdate();
    const d = await q.executeTakeFirst();
    if (!d || d.status === 'dropped') throw notFound();
    return d as Draft;
  }

  /** "Continue an unfinished group": started, not submitted, with something typed in it. */
  async list(p: Principal) {
    const rows = await this.db
      .selectFrom('sales_drafts as d')
      .innerJoin('users as u', 'u.id', 'd.created_by')
      .leftJoin('centers as ct', (j) => j.on(sql<boolean>`ct.id::text = d.data ->> 'center_id'`))
      .leftJoin('loan_applications as a', 'a.id', 'd.application_id')
      .select([
        'd.id', 'd.kind', 'd.group_code', 'd.updated_at', 'u.full_name as created_by_name', 'ct.name as center_name',
        sql<string>`coalesce(d.data ->> 'name', '')`.as('name'),
        sql<number>`jsonb_array_length(coalesce(d.data -> 'members', '[]'))`.as('members'),
        sql<string | null>`(SELECT c.full_name FROM customers c WHERE c.id::text = d.data #>> '{members,0,customer_id}')`.as('first_borrower'),
        sql<boolean>`coalesce(a.status = 'correction_required', false)`.as('sent_back'),
      ])
      .where('d.status', '=', 'open')
      .where(this.mine(p))
      .where(sql<boolean>`(d.version > 1 OR d.group_id IS NOT NULL OR d.application_id IS NOT NULL)`)
      .orderBy('d.updated_at', 'desc')
      .limit(200)
      .execute();
    return { data: rows, meta: { next_cursor: null, total: rows.length } };
  }

  /** An empty form of this person is used again, so opening the page twice makes no second group number. */
  async start(ctx: RequestContext, kind: ProductType) {
    const p = ctx.principal!;
    return this.db.transaction().execute(async (trx) => {
      await trx.selectFrom('users').select('id').where('id', '=', p.userId).forUpdate().execute();
      const empty = await trx.selectFrom('sales_drafts').select('id').where('created_by', '=', p.userId).where('kind', '=', kind).where('status', '=', 'open').where('version', '=', 1).where('group_id', 'is', null).where('application_id', 'is', null).executeTakeFirst();
      const handler = await sql`SELECT 1 FROM (${this.scope.handlers()}) h WHERE h.id = ${p.userId}`.execute(trx);
      const branches = await trx.selectFrom('branches').select('id').where('status', '=', 'active').limit(2).execute();
      const data = JSON.stringify({ created_on: todayIst(), agent_id: handler.rows.length ? p.userId : null, branch_id: kind === 'group' && branches.length === 1 ? branches[0]!.id : null });
      if (empty) {
        await trx.updateTable('sales_drafts').set({ data, updated_at: new Date() }).where('id', '=', empty.id).execute();
        return empty;
      }
      let code: string | null = null;
      if (kind === 'group') {
        const seq = await trx.updateTable('number_sequences').set({ last_value: sql<string>`last_value + 1` }).where('scope', '=', 'group').returning(['prefix', 'last_value', 'pad_length']).executeTakeFirstOrThrow();
        code = `${seq.prefix}${String(seq.last_value).padStart(seq.pad_length, '0')}`;
      }
      return trx.insertInto('sales_drafts').values({ kind, data, group_code: code, created_by: p.userId }).returning('id').executeTakeFirstOrThrow();
    });
  }

  async get(p: Principal, id: string): Promise<SaleView> {
    return (await this.work(p, await this.load(p, id, this.db), this.db)).view;
  }

  async drop(ctx: RequestContext, id: string) {
    await this.db.transaction().execute(async (trx) => {
      const d = await this.load(ctx.principal!, id, trx, true);
      if (d.status !== 'open') throw conflict('not_editable', 'This application was submitted already');
      if (d.application_id) {
        const a = await trx.selectFrom('loan_applications').select('status').where('id', '=', d.application_id).executeTakeFirstOrThrow();
        if (a.status !== 'draft') throw conflict('not_editable', 'An application that was sent back cannot be deleted. Correct it and submit it again, or ask the approver to reject it');
      }
      await trx.updateTable('sales_drafts').set({ status: 'dropped', updated_at: new Date(), version: d.version + 1 }).where('id', '=', id).execute();
      if (d.group_id) await trx.updateTable('groups').set({ status: 'dissolved', updated_at: new Date() }).where('id', '=', d.group_id).execute();
      await this.audit.write(ctx, { action: 'sale.drop', entityType: 'sales_draft', entityId: id, before: { group_code: d.group_code } }, trx);
    });
  }

  // ---------- The people who can be added (C-19) ----------

  /** Why a person cannot be on this loan at all, whatever their registration says. */
  private blocked(d: Pick<Draft, 'id' | 'kind' | 'group_id'>, branchId: string | null): RawBuilder<string | null> {
    if (d.kind !== 'group') return sql<string | null>`CASE WHEN c.status <> 'active' THEN 'Marked inactive' END`;
    return sql<string | null>`CASE
      WHEN c.status <> 'active' THEN 'Marked inactive'
      WHEN c.branch_id <> ${branchId}::uuid THEN 'Belongs to the branch ' || (SELECT b.name FROM branches b WHERE b.id = c.branch_id)
      WHEN EXISTS (SELECT 1 FROM sales_drafts x WHERE x.status = 'open' AND x.kind = 'group' AND x.id <> ${d.id} AND x.data -> 'members' @> jsonb_build_array(jsonb_build_object('customer_id', c.id))) THEN
        'Already in the unfinished group ' || (SELECT x.group_code FROM sales_drafts x WHERE x.status = 'open' AND x.kind = 'group' AND x.id <> ${d.id} AND x.data -> 'members' @> jsonb_build_array(jsonb_build_object('customer_id', c.id)) LIMIT 1)
      WHEN EXISTS (SELECT 1 FROM group_members gm JOIN v_group_stage s ON s.group_id = gm.group_id WHERE gm.customer_id = c.id AND gm.left_on IS NULL AND gm.group_id IS DISTINCT FROM ${d.group_id}::uuid AND s.stage NOT IN ('unfinished','rejected','closed') AND NOT ${refusedIn}) THEN
        'Already in the group ' || (SELECT g.name FROM group_members gm JOIN v_group_stage s ON s.group_id = gm.group_id JOIN groups g ON g.id = gm.group_id WHERE gm.customer_id = c.id AND gm.left_on IS NULL AND gm.group_id IS DISTINCT FROM ${d.group_id}::uuid AND s.stage NOT IN ('unfinished','rejected','closed') AND NOT ${refusedIn} LIMIT 1)
      WHEN EXISTS (SELECT 1 FROM loans l WHERE l.customer_id = c.id AND l.status IN ('sanctioned','active')) THEN 'Has a running loan'
    END`;
  }

  private async persons(p: Principal, db: Executor, d: Pick<Draft, 'id' | 'kind' | 'group_id'>, branchId: string | null, ids: string[], pan: boolean): Promise<Map<string, SalePerson>> {
    if (!ids.length) return new Map();
    const rows = await db
      .selectFrom('customers as c')
      .leftJoin('centers as ct', 'ct.id', 'c.center_id')
      .select(['c.id', 'c.customer_code', 'c.full_name', 'c.primary_mobile', 'c.photo_file_id', 'ct.name as center_name', this.blocked(d, branchId).as('blocked'), sql<boolean>`EXISTS (SELECT 1 FROM loans l WHERE l.customer_id = c.id AND l.status IN ('sanctioned','active'))`.as('running_loan')])
      .where('c.id', 'in', ids)
      .execute();
    const missing = await gaps(db, ids, { pan, minimumAge: await minimumAge(this.settings, db), refuseMock: refusesMock(this.config) });
    return new Map(rows.map((c) => {
      const all = missing.get(c.id) ?? [];
      const age = all.find((g) => g.field === 'date_of_birth');
      return [c.id, {
        customer_id: c.id, customer_code: c.customer_code, full_name: c.full_name, primary_mobile: mobileFor(p, c.primary_mobile), photo_file_id: c.photo_file_id, center_name: c.center_name,
        cannot: c.blocked ?? age?.message ?? null, running_loan: c.running_loan,
        missing: all.filter((g) => g !== age && g.message !== 'the customer record is not active').map((g) => g.message),
      }];
    }));
  }

  /** Customers of the caller's scope: the ones who can be added first, newest first, then the others with the reason. */
  async people(p: Principal, id: string, q: z.infer<typeof salePeopleQuery>) {
    const d = await this.load(p, id, this.db);
    const data = saleData.parse(d.data);
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const scope = this.scope.of(p);
    let base = this.db.selectFrom('customers as c').where('c.status', '!=', 'merged');
    if (!scope.all) base = base.where('c.id', 'in', sql<string>`(SELECT id FROM (${this.scope.customersFull(scope)}) s)`);
    if (q.q) {
      const like = likePattern(q.q);
      base = base.where((eb) => eb.or([eb('c.full_name', 'ilike', like), eb('c.customer_code', 'ilike', like), eb('c.primary_mobile', 'like', mobileLike(p, q.q!))]));
    }
    const total = Number((await base.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirst())?.n ?? 0);
    const rows = await base
      .innerJoin('v_customer_ready as r', 'r.customer_id', 'c.id')
      .select('c.id')
      .orderBy(sql`(r.is_ready AND ${this.blocked(d, data.branch_id)} IS NULL) DESC`)
      .orderBy('c.created_at', 'desc')
      .orderBy('c.id')
      .limit(page.limit)
      .offset(page.offset)
      .execute();
    const pan = data.product_id ? Boolean((await this.db.selectFrom('loan_products').select('pan_needed').where('id', '=', data.product_id).executeTakeFirst())?.pan_needed) : false;
    const found = await this.persons(p, this.db, d, data.branch_id, rows.map((r) => r.id), pan);
    return pageResult(rows.map((r) => found.get(r.id)!), page, total);
  }

  // ---------- What the app works out ----------

  /** Sent back by the approver: which boxes are open again (§15.4). An item for nobody by name is for everybody. */
  private async openFields(db: Executor, applicationId: string): Promise<OpenFields> {
    const items = await db
      .selectFrom('application_correction_items as i')
      .leftJoin('application_members as m', 'm.id', 'i.application_member_id')
      .select(['i.field', 'm.customer_id'])
      .where('i.application_id', '=', applicationId)
      .where('i.resolved_at', 'is', null)
      .execute();
    const all = await db.selectFrom('application_members').select('customer_id').where('application_id', '=', applicationId).where('member_status', '!=', 'removed').execute();
    const members: Record<string, string[]> = {};
    const add = (id: string, f: string) => (members[id] = [...new Set([...(members[id] ?? []), f])]);
    for (const i of items) {
      const field = i.field === 'requested_total' ? 'requested_amount' : i.field;
      if (field === 'members') continue;
      for (const id of i.customer_id ? [i.customer_id] : all.map((m) => m.customer_id)) add(id, field);
    }
    const last = await db.selectFrom('approval_history').select('reason').where('application_id', '=', applicationId).where('action', '=', 'correction_requested').orderBy('id', 'desc').executeTakeFirst();
    return { reason: last?.reason ?? null, application: items.some((i) => i.field === 'members') ? ['members'] : [], members };
  }

  private async work(p: Principal, d: Draft, db: Executor): Promise<Worked> {
    const data = saleData.parse(d.data);
    const app = d.application_id ? await db.selectFrom('loan_applications').select(['status', 'interest_policy_id']).where('id', '=', d.application_id).executeTakeFirstOrThrow() : null;
    const correction = d.status === 'open' && app?.status === 'correction_required' ? await this.openFields(db, d.application_id!) : null;
    const creator = await db.selectFrom('users').select('full_name').where('id', '=', d.created_by).executeTakeFirstOrThrow();
    const minimum = d.kind === 'group' ? await this.settings.get<number>('group_minimum_members', db) : 1;
    const product = data.product_id ? await db.selectFrom('loan_products').select(['id', 'name', 'loan_type', 'is_active', 'pan_needed', 'default_interest_policy_id']).where('id', '=', data.product_id).executeTakeFirst() : undefined;
    const needs: SaleNeed[] = [];
    const need = (field: string, text: string, more: Partial<SaleNeed> = {}) => needs.push({ field, text, ...more });

    // The rate: a new sale has the product's terms of today; one that was sent keeps its own (C-14).
    let terms: PolicyRow | null = null;
    let badProduct: string | null = null;
    if (product) {
      if (app?.interest_policy_id) terms = await loadPolicy(db, app.interest_policy_id);
      else if (product.loan_type !== d.kind) badProduct = 'Choose a product of this kind of loan';
      else if (!product.is_active) badProduct = 'This product is turned off';
      else {
        try {
          terms = await productTerms(db, this.config.env, product);
        } catch (e) {
          if (!(e instanceof AppError)) throw e;
          badProduct = e.message;
        }
      }
    }
    const options = product ? await db.selectFrom('loan_product_options').select(['option_type', 'value']).where('product_id', '=', product.id).where('is_active', '=', true).where('option_set', '=', 'product').execute() : [];
    const sentWith = app?.interest_policy_id ? await db.selectFrom('application_members').select(['customer_id', 'requested_amount', 'tenure_weeks']).where('application_id', '=', d.application_id!).where('member_status', '!=', 'removed').execute() : [];
    const largest = [...options.filter((o) => o.option_type === 'amount').map((o) => o.value), ...sentWith.map((m) => m.requested_amount)].reduce((a, v) => Decimal.max(a, v), new Decimal(0));
    const times = new Set([...options.filter((o) => o.option_type === 'tenure_weeks').map((o) => Number(o.value)), ...sentWith.map((m) => m.tenure_weeks)]);

    // A and B: where, and the group.
    const center = data.center_id
      ? await db.selectFrom('centers').select(['id', 'name', 'code', 'branch_id', 'status', 'meeting_weekday', 'meeting_time']).where('id', '=', data.center_id).executeTakeFirst()
      : undefined;
    const leads = center ? await this.groups.centerLeader(db, center.id) : null;
    const today = todayIst();
    if (d.kind === 'group' && !correction) {
      if (!data.branch_id) need('branch_id', 'the branch');
      if (!center) need('center_id', 'the center');
      else if (center.branch_id !== data.branch_id) need('center_id', 'a center of this branch', { wrong: true });
      else if (center.status !== 'active') need('center_id', 'another center, this one is closed', { wrong: true });
      if (!data.cgt.name.trim()) need('cgt.name', 'the CGT name');
      if (!isDay(data.cgt.date)) need('cgt.date', 'the CGT date', { wrong: data.cgt.date !== '' });
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(data.cgt.time)) need('cgt.time', 'the CGT time', { wrong: data.cgt.time !== '' });
      if (!data.name.trim()) need('name', 'the group name');
      else if (center && (await this.groups.nameUsed(db, center.id, data.name.trim(), d.group_id))) need('name', 'another name, this center has a group with this one', { wrong: true });
      if (!isDay(data.created_on)) need('created_on', 'the group created date', { wrong: data.created_on !== '' });
      else if (data.created_on > today) need('created_on', 'a group created date that is not in the future', { wrong: true });
      else if (isDay(data.cgt.date) && data.cgt.date < data.created_on) need('cgt.date', 'a CGT date on or after the group created date', { wrong: true });
    }
    if (!correction) {
      if (!data.agent_id) need('agent_id', 'the Field Executive');
      if (!product) need('product_id', 'the product');
      else if (badProduct) need('product_id', badProduct, { wrong: true });
    }

    // C: the members, each with their own amount, number of payments and purpose.
    const ids = data.members.map((m) => m.customer_id);
    const people = await this.persons(p, db, d, data.branch_id, ids, product?.pan_needed ?? false);
    const ask = await askChanged(db, ids, d.application_id);
    const statements = ids.length ? new Set((await db.selectFrom('bank_statements').select('customer_id').where('customer_id', 'in', ids).execute()).map((s) => s.customer_id)) : new Set();
    const previews = new Map<string, LoanPreview | null>();
    const members: SaleMemberView[] = [];
    if (d.kind === 'group' && data.members.length < minimum) need('members', data.members.length ? `${counted(minimum - data.members.length, 'more member')}` : `${minimum} members or more`);
    if (d.kind !== 'group' && data.members.length !== 1) need('members', 'the borrower');
    data.members.forEach((m, i) => {
      const who = people.get(m.customer_id);
      if (!who) return need('members', `member ${i + 1} is not a customer any more: take them off`, { customer_id: m.customer_id, wrong: true });
      const of = d.kind === 'group' ? ` for member ${i + 1}` : '';
      const more = { customer_id: m.customer_id };
      if (who.cannot) need('member', `${who.full_name} cannot be on this loan: ${who.cannot}`, { ...more, wrong: true });
      else if (who.missing.length) need('member', `${who.full_name}: ${who.missing.join(', ')}`, { ...more, wrong: true });
      else if (ask.has(m.customer_id)) need('changed', `${who.full_name}: is anything changed since the last loan?`, more);
      const amount = parseMoney(m.amount);
      if (!m.amount.trim()) need('amount', `the amount${of}`, more);
      else if (!amount || !isMoneyAboveZero(m.amount)) need('amount', `an amount such as 10,000${of}`, { ...more, wrong: true });
      else if (product && !badProduct && new Decimal(amount).gt(largest)) need('amount', `an amount up to ${rupees(largest.toFixed(2))}${of}`, { ...more, wrong: true });
      if (!m.times) need('times', `the number of payments${of}`, more);
      else if (product && !badProduct && !times.has(m.times)) need('times', `a listed number of payments${of}`, { ...more, wrong: true });
      if (!purposeOf(m)) need('purpose', `the purpose${of}`, more);
      let loan: LoanPreview | null = null;
      if (terms && amount && m.times && times.has(m.times) && new Decimal(amount).gt(0) && new Decimal(amount).lte(largest)) {
        const key = `${amount}/${m.times}`;
        if (!previews.has(key)) previews.set(key, this.products.previewOf(terms, amount, m.times));
        loan = previews.get(key)!;
        if (!loan || new Decimal(loan.each).lt(1)) need('amount', `an amount that can be shared over ${counted(m.times, 'payment')}${of}`, { ...more, wrong: true });
      }
      members.push({ ...who, loan, ask_changed: ask.has(m.customer_id), note: who.missing.length ? who.missing[0]! : d.status === 'open' && who.running_loan ? 'Has a running loan' : statements.has(m.customer_id) ? 'Ready' : 'No bank statement' });
    });
    if (new Set(ids).size !== ids.length) need('members', 'each person only once', { wrong: true });
    if (d.kind === 'group' && data.members.length) {
      if (!data.leader_id || !ids.includes(data.leader_id)) need('leader_id', 'the group leader');
      if (!leads && !data.center_leader_id) need('center_leader_id', 'the center leader');
      if (data.center_leader_id && !ids.includes(data.center_leader_id) && data.center_leader_id !== leads?.customer_id) need('center_leader_id', 'a center leader who is one of the members', { wrong: true });
    }
    if (d.kind === 'business') {
      const b = data.business;
      if (!b.name.trim()) need('business.name', 'the business name');
      if (!(b.business_type in BUSINESS_KINDS)) need('business.business_type', 'the kind of business');
      else if (b.business_type === 'other' && !b.business_type_other.trim()) need('business.business_type_other', 'what kind of business it is');
      if (!b.address.trim()) need('business.address', 'the business address');
    }

    const full = members.length > 0 && members.length === data.members.length && members.every((m) => m.loan);
    const view: SaleView = {
      id: d.id, kind: d.kind, status: d.status as SaleView['status'], version: d.version, updated_at: new Date(d.updated_at).toISOString(), created_by_name: creator.full_name, group_code: d.group_code, data,
      center: center ? { id: center.id, name: center.name, code: center.code, meeting_weekday: center.meeting_weekday, meeting_time: center.meeting_time, leader: leads ? { customer_id: leads.customer_id, full_name: leads.full_name } : null } : null,
      members, minimum_members: minimum,
      total: addMoney(data.members.map((m) => m.amount)),
      longest: data.members.reduce((t, m) => Math.max(t, m.times ?? 0), 0),
      together: full ? addMoney(members.map((m) => m.loan!.each)) : null,
      way: terms ? payWay(terms.periods_per_year) : null,
      needs: d.status === 'open' ? needs : [], correction, result: d.status === 'sent' ? await this.result(db, d.application_id!) : null,
    };
    return { view, terms };
  }

  private async result(db: Executor, applicationId: string): Promise<SaleResult> {
    const a = await db
      .selectFrom('loan_applications as a')
      .leftJoin('groups as g', 'g.id', 'a.group_id')
      .select(['a.id', 'a.application_no', 'a.requested_total', 'a.group_id', 'g.group_code', 'g.name', 'g.photo_file_id', 'g.cgt_on', 'g.cgt_time'])
      .where('a.id', '=', applicationId)
      .executeTakeFirstOrThrow();
    const members = await db
      .selectFrom('application_members as m')
      .innerJoin('customers as c', 'c.id', 'm.customer_id')
      .select(['m.member_application_no', 'c.full_name', 'm.requested_amount', sql<boolean>`EXISTS (SELECT 1 FROM bank_statements s WHERE s.customer_id = c.id)`.as('statement')])
      .where('m.application_id', '=', applicationId)
      .where('m.member_status', '!=', 'removed')
      .orderBy('m.member_application_no')
      .execute();
    return {
      group_id: a.group_id, group_code: a.group_code, group_name: a.name, application_id: a.id, application_no: a.application_no,
      applications: members.map((m) => ({ application_no: m.member_application_no, full_name: m.full_name, amount: m.requested_amount })),
      total: a.requested_total, cgt_on: a.cgt_on ? String(a.cgt_on).slice(0, 10) : null, cgt_time: a.cgt_time,
      still_to_give: [...(a.group_id && !a.photo_file_id ? ['Group photo, needed before GRT is done'] : []), ...members.filter((m) => !m.statement).map((m) => `Bank statement of ${m.full_name}, if there is one`)],
    };
  }

  // ---------- Saving what is typed ----------

  async save(ctx: RequestContext, id: string, b: z.infer<typeof saleSaveRequest>): Promise<SaleView> {
    const p = ctx.principal!;
    return this.db.transaction().execute(async (trx) => {
      const d = await this.load(p, id, trx, true);
      if (d.status !== 'open') throw conflict('not_editable', 'This application was submitted already');
      if (d.version !== b.version) throw conflict('version_conflict');
      const was = saleData.parse(d.data);
      const now = b.data;
      const scope = this.scope.of(p);
      if (d.application_id) await this.assertOpen(trx, d, was, now);
      if (now.agent_id && now.agent_id !== was.agent_id) {
        if (scope.agentId && now.agent_id !== scope.agentId) throw invalid('agent_id', 'Only the office can choose another Field Executive');
        await this.scope.requireAgent(now.agent_id, trx);
      }
      if (now.center_id && now.center_id !== was.center_id) ScopeService.require(await this.scope.centerIds(p, trx), now.center_id);
      if (now.photo_file_id && now.photo_file_id !== was.photo_file_id) await this.groups.photo(p, now.photo_file_id, 'photo_file_id', trx);
      if (now.cgt.user_id && now.cgt.user_id !== was.cgt.user_id) {
        const u = await trx.selectFrom('users').select('full_name').where('id', '=', now.cgt.user_id).where('status', '=', 'active').executeTakeFirst();
        if (!u) throw invalid('cgt.name', 'Choose an active user, or type the name');
        now.cgt.name = u.full_name;
      }
      if (now.members.length > 1 && d.kind !== 'group') throw invalid('members', 'This loan has exactly one borrower');
      const added = now.members.map((m) => m.customer_id).filter((x) => !was.members.some((m) => m.customer_id === x));
      if (added.length) await this.assertCanJoin(p, trx, d, now, added);
      // Off the list, off the titles.
      const left = new Set(now.members.map((m) => m.customer_id));
      if (now.leader_id && !left.has(now.leader_id)) now.leader_id = null;
      if (now.center_leader_id && !left.has(now.center_leader_id)) now.center_leader_id = null;
      // Who changed somebody else's form may not decide that loan (`loanPeople`). One line for each person: the form saves as it is typed.
      if (p.userId !== d.created_by && JSON.stringify(was) !== JSON.stringify(now)) {
        const known = await trx.selectFrom('audit_logs').select('id').where('entity_type', '=', 'sales_draft').where('entity_id', '=', id).where('action', '=', 'sale.edit').where('actor_id', '=', p.userId).executeTakeFirst();
        if (!known) await this.audit.write(ctx, { action: 'sale.edit', entityType: 'sales_draft', entityId: id }, trx);
      }
      const row = await trx.updateTable('sales_drafts').set({ data: JSON.stringify(now), version: d.version + 1, updated_at: new Date() }).where('id', '=', id).returning(['version', 'updated_at']).executeTakeFirstOrThrow();
      return (await this.work(p, { ...d, data: now, version: row.version, updated_at: row.updated_at }, trx)).view;
    });
  }

  /** Checked with the people locked, so one person never lands in two unfinished groups at the same moment. */
  private async assertCanJoin(p: Principal, trx: Executor, d: Draft, data: SaleData, ids: string[]) {
    for (const id of ids) if ((await this.scope.customerAccess(p, id, trx)) !== 'full') throw notFound();
    await trx.selectFrom('customers').select('id').where('id', 'in', ids).orderBy('id').forUpdate().execute();
    const product = data.product_id ? await trx.selectFrom('loan_products').select('pan_needed').where('id', '=', data.product_id).executeTakeFirst() : undefined;
    const people = await this.persons(p, trx, d, data.branch_id, ids, product?.pan_needed ?? false);
    const errors: FieldError[] = [];
    for (const x of people.values()) {
      const why = x.cannot ?? (x.missing.length ? `Not ready for a loan yet: ${x.missing.join(', ')}` : null);
      if (why) errors.push({ field: 'members', message: `${x.full_name}: ${why}`, member_id: x.customer_id });
    }
    if (errors.length) throw new AppError(422, 'validation_failed', { detail: errors[0]!.message, errors });
  }

  /** A form that was sent back: only what the approver named can be different. */
  private async assertOpen(trx: Executor, d: Draft, was: SaleData, now: SaleData) {
    const a = await trx.selectFrom('loan_applications').select('status').where('id', '=', d.application_id!).executeTakeFirstOrThrow();
    if (a.status !== 'correction_required') return;
    const open = await this.openFields(trx, d.application_id!);
    const errors: FieldError[] = [];
    const refuse = (field: string, member_id?: string) => errors.push({ field, message: 'The approver did not ask to change this', ...(member_id ? { member_id } : {}) });
    const group = open.application.includes('members');
    const { members: wasMembers, leader_id: l1, center_leader_id: c1, ...restWas } = was;
    const { members: nowMembers, leader_id: l2, center_leader_id: c2, ...restNow } = now;
    for (const k of Object.keys(restWas) as (keyof typeof restWas)[]) if (JSON.stringify(restWas[k]) !== JSON.stringify(restNow[k])) refuse(k);
    if (!group && (l1 !== l2 || c1 !== c2)) refuse('leader_id');
    if (!group && (wasMembers.length !== nowMembers.length || wasMembers.some((m, i) => m.customer_id !== nowMembers[i]!.customer_id))) refuse('members');
    if (!group) {
      for (const m of nowMembers) {
        const o = wasMembers.find((x) => x.customer_id === m.customer_id);
        const may = new Set(open.members[m.customer_id] ?? []);
        if (!o) continue;
        if (o.amount !== m.amount && !may.has('requested_amount')) refuse('requested_amount', m.customer_id);
        if (o.times !== m.times && !may.has('tenure_weeks')) refuse('tenure_weeks', m.customer_id);
        if ((o.purpose !== m.purpose || o.purpose_other !== m.purpose_other) && !may.has('purpose')) refuse('purpose', m.customer_id);
      }
    }
    if (errors.length) throw new AppError(409, 'not_editable', { detail: 'Only what the approver asked for can be changed', errors });
  }

  // ---------- "Submit application" ----------

  /**
   * One transaction: the group, its members and leaders, the application with one numbered row for each
   * member, the terms, and the papers. If one cannot be made, none is. Pressed twice, or sent again by a slow
   * network, the second time finds the form sent and gives the same result.
   */
  async submit(ctx: RequestContext, id: string, version: number): Promise<SaleView> {
    const p = ctx.principal!;
    const out = await this.db.transaction().execute(async (trx) => {
      const d = await this.load(p, id, trx, true);
      if (d.status === 'sent') return { d, forms: [] };
      if (d.version !== version) throw conflict('version_conflict');
      const data = saleData.parse(d.data);
      const ids = data.members.map((m) => m.customer_id);
      if (ids.length) await trx.selectFrom('customers').select('id').where('id', 'in', ids).orderBy('id').forUpdate().execute();
      if (data.center_id) await trx.selectFrom('centers').select('id').where('id', '=', data.center_id).forUpdate().execute();
      const { view, terms } = await this.work(p, d, trx);
      if (view.needs.length) throw new AppError(422, 'submission_incomplete', { errors: view.needs.map((n) => ({ field: n.field, message: `Needed: ${n.text}`, ...(n.customer_id ? { member_id: n.customer_id } : {}) })) });

      const me = p.userId;
      const now = new Date();
      const again = view.correction !== null;
      const groupId = d.kind === 'group' ? await this.writeGroup(ctx, trx, d, data, again) : null;
      const borrower = d.kind === 'group' ? null : await trx.selectFrom('customers').select(['id', 'branch_id', 'center_id', 'full_name']).where('id', '=', ids[0]!).executeTakeFirstOrThrow();
      const amounts = data.members.map((m) => ({ customer_id: m.customer_id, amount: parseMoney(m.amount)!, times: m.times!, purpose: purposeOf(m) }));
      const values = {
        product_id: data.product_id!, loan_type: d.kind, branch_id: borrower ? borrower.branch_id : data.branch_id!, center_id: borrower ? borrower.center_id : data.center_id, group_id: groupId, agent_id: data.agent_id,
        business_id: d.kind === 'business' ? await this.writeBusiness(trx, borrower!, data.business) : null,
        requested_total: addMoney(amounts.map((m) => m.amount)), tenure_weeks: view.longest, purpose: [...new Set(amounts.map((m) => m.purpose))].join(', ').slice(0, 500), updated_at: now,
      };
      let app: { id: string; application_no: string; status: string; version: number };
      if (d.application_id) app = await trx.updateTable('loan_applications').set({ ...values, version: sql<number>`version + 1` }).where('id', '=', d.application_id).returning(['id', 'application_no', 'status', 'version']).executeTakeFirstOrThrow();
      else app = await trx.insertInto('loan_applications').values({ ...values, application_no: await nextYearlyNumber(trx, 'application', 'NWA'), created_by: d.created_by }).returning(['id', 'application_no', 'status', 'version']).executeTakeFirstOrThrow();
      await this.writeMembers(trx, app, amounts, now);

      // The rules once more on what was really written, not on what was typed.
      const ev = await evaluate(trx, app.id, { minimumMembers: d.kind === 'group' ? view.minimum_members : null, minimumAge: await minimumAge(this.settings, trx), refuseMock: refusesMock(this.config) });
      if (ev.errors.length) throw new AppError(422, 'submission_incomplete', { errors: ev.errors });
      const to: ApplicationStatus = ev.verificationsDone ? 'verification_completed' : 'verification_pending';
      await trx.updateTable('application_correction_items').set({ resolved_at: now, resolved_by: me }).where('application_id', '=', app.id).where('resolved_at', 'is', null).execute();
      // C-14: from here on the application keeps the terms the product has now. Sent back and sent again, it keeps them.
      await trx.updateTable('loan_applications').set({ status: to, submitted_at: now, ...(again ? {} : { interest_policy_id: terms!.id }) }).where('id', '=', app.id).execute();
      await trx.insertInto('approval_history').values({ application_id: app.id, action: again ? 'resubmitted' : 'submitted', from_status: again ? 'correction_required' : 'draft', to_status: to, actor_id: me }).execute();
      await trx.updateTable('sales_drafts').set({ status: 'sent', sent_at: now, updated_at: now, group_id: groupId, application_id: app.id, version: d.version + 1 }).where('id', '=', id).execute();
      await this.audit.write(ctx, { action: again ? 'application.resubmit' : 'application.submit', entityType: 'application', entityId: app.id, after: { application_no: app.application_no, status: to, group_id: groupId, total: values.requested_total, members: amounts, agent_id: data.agent_id } }, trx);
      const forms = await this.documents.queueApplicationForms(trx, ctx, app.id);
      return { d: { ...d, status: 'sent', version: d.version + 1, group_id: groupId, application_id: app.id, updated_at: now }, forms };
    });
    this.documents.renderQueued(out.forms.filter((f) => f.id).map((f) => f.id!));
    return (await this.work(p, out.d, this.db)).view;
  }

  /** The group as typed, its fixed members, and both leaders. */
  private async writeGroup(ctx: RequestContext, trx: Executor, d: Draft, data: SaleData, again: boolean): Promise<string> {
    const me = ctx.principal!.userId;
    const today = todayIst();
    const typed = { name: data.name.trim(), branch_id: data.branch_id!, center_id: data.center_id!, formed_on: data.created_on, photo_file_id: data.photo_file_id, cgt_by: data.cgt.user_id, cgt_name: data.cgt.name.trim(), cgt_on: data.cgt.date, cgt_time: data.cgt.time };
    let id = d.group_id;
    if (!id) {
      id = (await trx.insertInto('groups').values({ ...typed, group_code: d.group_code!, status: 'active', created_by: d.created_by }).returning('id').executeTakeFirstOrThrow()).id;
      await this.audit.write(ctx, { action: 'group.create', entityType: 'group', entityId: id, after: { ...typed, group_code: d.group_code, members: data.members.length } }, trx);
    } else if (!again) await trx.updateTable('groups').set({ ...typed, status: 'active', version: sql<number>`version + 1`, updated_at: new Date() }).where('id', '=', id).execute();

    const ids = data.members.map((m) => m.customer_id);
    const had = await trx.selectFrom('group_members').select(['id', 'customer_id', 'joined_on']).where('group_id', '=', id).where('left_on', 'is', null).execute();
    for (const m of had.filter((x) => !ids.includes(x.customer_id))) {
      await trx.updateTable('group_leaders').set({ effective_to: today }).where('group_member_id', '=', m.id).where('effective_to', 'is', null).execute();
      await trx.updateTable('group_members').set({ left_on: today, leave_reason: 'Taken off before the approval' }).where('id', '=', m.id).execute();
    }
    const fresh = ids.filter((x) => !had.some((m) => m.customer_id === x));
    if (fresh.length) {
      // An old group that is over, or that refused them a loan, no longer holds its members.
      await sql`UPDATE group_members gm SET left_on = greatest(gm.joined_on, ${today}::date), leave_reason = 'Joined another group' FROM v_group_stage s
                 WHERE s.group_id = gm.group_id AND gm.left_on IS NULL AND gm.group_id <> ${id} AND gm.customer_id = ANY(${fresh}::uuid[]) AND (s.stage IN ('unfinished','rejected','closed') OR ${refusedIn})`.execute(trx);
      await trx.insertInto('group_members').values(fresh.map((customer_id) => ({ group_id: id!, customer_id, joined_on: again ? today : data.created_on }))).execute();
      await trx.updateTable('customers').set({ center_id: data.center_id }).where('id', 'in', fresh).where('center_id', 'is', null).execute();
      // Someone new after the GRT has not been at it: it is held again for them.
      if (again) await trx.updateTable('groups').set({ grt_done_at: null, grt_done_by: null }).where('id', '=', id).where('grt_done_at', 'is not', null).execute();
    }
    if (data.agent_id) {
      const serves = await trx.selectFrom('agent_assignments').select(['id', 'agent_id']).where('group_id', '=', id).where('effective_to', 'is', null).execute();
      if (!serves.some((s) => s.agent_id === data.agent_id)) {
        if (serves.length) await trx.updateTable('agent_assignments').set({ effective_to: new Date() }).where('id', 'in', serves.map((s) => s.id)).execute();
        await trx.insertInto('agent_assignments').values({ agent_id: data.agent_id, group_id: id, assigned_by: me, reason: 'Chosen in the loan form' }).execute();
      }
    }
    await this.groups.writeLeader(ctx, trx, id, data.leader_id!);
    if (data.center_leader_id) await this.groups.writeCenterLeader(ctx, trx, data.center_id!, data.center_leader_id);
    return id;
  }

  private async writeBusiness(trx: Executor, owner: { id: string; full_name: string }, b: SaleData['business']): Promise<string> {
    const values = { name: b.name.trim(), business_type: b.business_type as BusinessKind, business_type_other: b.business_type === 'other' ? b.business_type_other.trim() : null, address: b.address.trim() };
    // The same shop for a second loan is the same record.
    const known = await trx.selectFrom('businesses').select('id').where('customer_id', '=', owner.id).where('status', '=', 'active').where(sql<boolean>`lower(name) = lower(${values.name})`).executeTakeFirst();
    if (known) return (await trx.updateTable('businesses').set({ ...values, updated_at: new Date() }).where('id', '=', known.id).returning('id').executeTakeFirstOrThrow()).id;
    return (await trx.insertInto('businesses').values({ ...values, customer_id: owner.id, owner_name: owner.full_name }).returning('id').executeTakeFirstOrThrow()).id;
  }

  /**
   * One numbered row for each borrower, with everything of theirs as it is today: income, co-borrower, nominee,
   * papers, and a short profile (never an Aadhaar number, rule 5). One taken off keeps its number as "removed".
   */
  private async writeMembers(trx: Executor, app: { id: string; application_no: string }, members: { customer_id: string; amount: string; times: number; purpose: string }[], now: Date) {
    const had = await trx.selectFrom('application_members').select(['id', 'customer_id', 'member_status']).where('application_id', '=', app.id).execute();
    let next = had.length;
    for (const m of members) {
      const c = await trx.selectFrom('customers').select(['customer_code', 'full_name', 'date_of_birth', 'primary_mobile']).where('id', '=', m.customer_id).executeTakeFirstOrThrow();
      const current = async (table: 'nominees' | 'guarantors' | 'co_borrowers') => (await trx.selectFrom(table).select('id').where('customer_id', '=', m.customer_id).where('is_current', '=', true).executeTakeFirst())?.id ?? null;
      const income = await trx.selectFrom('income_assessments').select('id').where('customer_id', '=', m.customer_id).orderBy('assessed_at', 'desc').executeTakeFirst();
      const before = await trx.selectFrom('loans').select('id').where('customer_id', '=', m.customer_id).executeTakeFirst();
      const values = {
        requested_amount: m.amount, tenure_weeks: m.times, purpose: m.purpose, member_status: 'pending', cycle_type: before ? 'repeat' : 'first',
        nominee_id: await current('nominees'), guarantor_id: await current('guarantors'), co_borrower_id: await current('co_borrowers'), income_assessment_id: income?.id ?? null,
        profile_snapshot: JSON.stringify({ ...c, primary_mobile: maskText(c.primary_mobile), snapshot_at: now.toISOString() }),
      };
      const was = had.find((x) => x.customer_id === m.customer_id);
      if (!was) next += 1;
      const id = was
        ? (await trx.updateTable('application_members').set(values).where('id', '=', was.id).returning('id').executeTakeFirstOrThrow()).id
        : (await trx.insertInto('application_members').values({ ...values, application_id: app.id, customer_id: m.customer_id, member_application_no: `${app.application_no}-${String(next).padStart(2, '0')}` }).returning('id').executeTakeFirstOrThrow()).id;
      // Pin the document versions this submission was made with (§24.3 application_documents).
      await sql`INSERT INTO application_documents (application_id, application_member_id, customer_document_id, label)
                SELECT ${app.id}, ${id}, d.id, d.document_type FROM customer_documents d WHERE d.customer_id = ${m.customer_id} AND d.is_current
                   AND NOT EXISTS (SELECT 1 FROM application_documents x WHERE x.application_id = ${app.id} AND x.customer_document_id = d.id)`.execute(trx);
    }
    const gone = had.filter((x) => x.member_status !== 'removed' && !members.some((m) => m.customer_id === x.customer_id)).map((x) => x.id);
    if (gone.length) await trx.updateTable('application_members').set({ member_status: 'removed' }).where('id', 'in', gone).execute();
  }
}
