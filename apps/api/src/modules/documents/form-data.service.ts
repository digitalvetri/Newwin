import { Inject, Injectable } from '@nestjs/common';
import { PAY_WAYS, payWay, type CardRow, type LoanCardView } from '@newwin/contracts';
import { inr, tamilNumber } from '@newwin/documents';
import Decimal from 'decimal.js';
import { sql } from 'kysely';
import sharp from 'sharp';
import { todayIst } from '../../common/dates';
import { notFound } from '../../common/errors';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { FileStorage } from '../files/file-storage';
import { build, feeAmount, loadPolicy, type PolicyRow, termsMissing } from '../loans/terms';
import { CompanyService } from '../organization/company.service';

/** The loan amounts printed on the application (C-26). Any other amount goes beside the last, empty box. */
const FORM_AMOUNTS = ['5000.00', '7000.00', '10000.00', '12000.00', '15000.00', '20000.00'];
/** The income rows printed on the application: the highest yearly income of each box. */
const BANDS = { rural: [30_000, 60_000, 100_000], urban: [70_000, 120_000, 160_000] } as const;
const ROWS_ON_A_CARD = 20;
const FAMILY_ROWS = 4;
const DAYS = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const day = (v: unknown) => (v ? String(v).slice(0, 10) : null);
const money = (v: Decimal.Value) => new Decimal(v).toFixed(2);
const two = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n).padStart(2, '0'));
const digits = (d: string | null) => (d ? d.slice(8, 10) + d.slice(5, 7) + d.slice(0, 4) : '');
const plain = (v: Decimal.Value) => inr(money(v)).replace('₹', '').replace(/\.00$/, '');
const weekday = (d: string | null) => (d ? DAYS[new Date(`${d}T00:00:00Z`).getUTCDay() || 7]! : '');
const joined = (...parts: (string | null | undefined)[]) => parts.map((p) => p?.trim()).filter(Boolean).join(', ') || null;

/** The paper has boxes for husband, son and daughter; anyone else goes to "Other". */
const onPaper = (relationship: string) => {
  const r = relationship.trim().toLowerCase();
  return ['husband', 'son', 'daughter'].includes(r) ? { relationship: r, relationship_other: null } : { relationship: 'other', relationship_other: relationship };
};

export interface Figures {
  application_id: string;
  application_no: string;
  loan_type: string;
  member_id: string;
  customer_id: string;
  /** The approved figures once there are any, else the ones asked for. */
  amount: string;
  times: number;
  policy: PolicyRow;
}
type Card = LoanCardView & { print: Record<string, unknown> };

/**
 * What goes into the blanks of New Win's papers (C-24, C-26). Read from the database at one moment;
 * identity numbers are the covered copies only (rule 5). A blank the app does not know stays empty for the pen.
 */
@Injectable()
export class FormDataService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly company: CompanyService,
    private readonly storage: FileStorage,
  ) {}

  async figures(db: Executor, memberId: string): Promise<Figures> {
    const m = await db
      .selectFrom('application_members as m')
      .innerJoin('loan_applications as a', 'a.id', 'm.application_id')
      .innerJoin('loan_products as p', 'p.id', 'a.product_id')
      .select(['m.id', 'm.customer_id', 'm.requested_amount', 'm.sanctioned_amount', 'm.tenure_weeks', 'm.sanctioned_tenure_weeks', 'a.id as application_id', 'a.application_no', 'a.loan_type', 'a.tenure_weeks as all_weeks', 'a.interest_policy_id', 'p.default_interest_policy_id'])
      .where('m.id', '=', memberId)
      .executeTakeFirstOrThrow();
    const policyId = m.interest_policy_id ?? m.default_interest_policy_id;
    const policy = policyId ? await loadPolicy(db, policyId) : null;
    const times = m.sanctioned_tenure_weeks ?? m.tenure_weeks ?? m.all_weeks;
    if (!policy || !times) throw termsMissing();
    return { application_id: m.application_id, application_no: m.application_no, loan_type: m.loan_type, member_id: m.id, customer_id: m.customer_id, amount: money(m.sanctioned_amount ?? m.requested_amount), times, policy };
  }

  /** The instalments before the money is given: the amounts are final, the dates are not known yet. */
  private planned(f: Pick<Figures, 'amount' | 'times' | 'policy'>) {
    return build(f.policy, f.amount, f.times, todayIst(), { holidays: [], weeklyOffDays: [] }).schedule.instalments;
  }

  /** Page 1 of the application, for a member of an application or for a customer who has none yet. */
  async application(db: Executor, who: { memberId: string } | { customerId: string }, documentNo: string) {
    const m =
      'memberId' in who
        ? await db
            .selectFrom('application_members as m')
            .innerJoin('loan_applications as a', 'a.id', 'm.application_id')
            .leftJoin('centers as ce', 'ce.id', 'a.center_id')
            .innerJoin('branches as b', 'b.id', 'a.branch_id')
            .select(['m.customer_id', 'm.cycle_type', 'm.requested_amount', 'm.income_assessment_id', 'm.nominee_id', 'm.co_borrower_id', 'm.guarantor_id', 'b.name as branch_name', 'b.city as branch_city', 'ce.name as center_name'])
            .where('m.id', '=', who.memberId)
            .executeTakeFirstOrThrow()
        : null;
    const customerId = m?.customer_id ?? (who as { customerId: string }).customerId;
    const c = await db.selectFrom('customers').selectAll().where('id', '=', customerId).executeTakeFirstOrThrow();
    const home = await db.selectFrom('branches as b').leftJoin('centers as ce', (j) => j.on('ce.id', '=', c.center_id)).select(['b.name', 'b.city', 'ce.name as center']).where('b.id', '=', c.branch_id).executeTakeFirstOrThrow();
    const ids = await db.selectFrom('customer_identifiers').select(['id_type', 'masked_value']).where('customer_id', '=', customerId).where('superseded_at', 'is', null).execute();
    const id = (t: string) => ids.find((i) => i.id_type === t)?.masked_value ?? null;
    const addr = await db.selectFrom('customer_addresses').selectAll().where('customer_id', '=', customerId).where('address_type', '=', 'present').where('is_current', '=', true).executeTakeFirst();
    const nominee = await db.selectFrom('nominees').select(['full_name', 'relationship', 'age_at_capture']).where('customer_id', '=', customerId).where((eb) => (m?.nominee_id ? eb('id', '=', m.nominee_id) : eb('is_current', '=', true))).executeTakeFirst();
    // The paper says Guarantor; it is the co-borrower (C-08). Older loans may have a guarantor instead.
    const co = await db.selectFrom('co_borrowers').select(['full_name', 'relationship']).where('customer_id', '=', customerId).where((eb) => (m?.co_borrower_id ? eb('id', '=', m.co_borrower_id) : eb('is_current', '=', true))).executeTakeFirst();
    const old = !co && m?.guarantor_id ? await db.selectFrom('guarantors').select(['full_name', 'relationship', 'relationship_other', 'date_of_birth']).where('id', '=', m.guarantor_id).executeTakeFirst() : null;
    const family = await db.selectFrom('family_members').select(['full_name', 'age', 'relationship', 'education', 'occupation']).where('customer_id', '=', customerId).orderBy('serial_no').execute();
    let incomes = db.selectFrom('income_assessments').selectAll().where('customer_id', '=', customerId).orderBy('assessed_at', 'desc');
    if (m?.income_assessment_id) incomes = incomes.where('id', '=', m.income_assessment_id);
    const income = await incomes.executeTakeFirst();
    const housing = await db.selectFrom('housing_assessments').select(['pucca_tile_flooring', 'pucca_cement_flooring', 'patra_roof_wall', 'pucca_with_slab']).where('customer_id', '=', customerId).orderBy('assessed_at', 'desc').executeTakeFirst();
    const assets = await db.selectFrom('customer_assets').select(['asset_type', 'size_sqft', 'description']).where('customer_id', '=', customerId).execute();
    const property = assets.filter((a) => ['land', 'shop', 'other_property'].includes(a.asset_type));
    const dob = day(c.date_of_birth);
    const amount = m ? money(m.requested_amount) : null;
    const people = family.map((f, i) => ({ no: i + 1, ...f }));
    const aadhaar = id('aadhaar');
    return {
      document: { document_no: documentNo },
      branch: m ? { city: m.branch_city, name: m.branch_name } : { city: home.city, name: home.name },
      center: { name: m?.center_name ?? home.center },
      ids: { ration_card: id('ration_card'), voter_id: id('voter_id'), aadhaar: aadhaar ? `XXXX XXXX ${aadhaar.slice(-4)}` : null, pan: id('pan') },
      member: { cycle_type: m?.cycle_type ?? null },
      customer: {
        customer_code: c.customer_code,
        full_name: c.full_name,
        photo_file_id: c.photo_file_id,
        dob_digits: digits(dob),
        age_digits: dob ? two(ageOn(dob, todayIst())) : '',
        marital_status: c.marital_status,
        father_name: c.father_name,
        father_dob: day(c.father_dob),
        spouse_name: c.spouse_name,
        spouse_dob: day(c.spouse_dob),
        primary_mobile: c.primary_mobile,
        mobile_owner: null,
      },
      guarantor: co
        ? { full_name: co.full_name, ...onPaper(co.relationship), date_of_birth: null }
        : old
          ? { full_name: old.full_name, ...onPaper(old.relationship === 'other' ? (old.relationship_other ?? 'other') : old.relationship), date_of_birth: day(old.date_of_birth) }
          : {},
      nominee: nominee ? { full_name: nominee.full_name, relationship: nominee.relationship, age: nominee.age_at_capture } : {},
      address: addr
        ? {
            line1: joined(addr.door_number, addr.street),
            line2: addr.area,
            landmark: addr.landmark,
            city: addr.city,
            village: addr.village,
            state: addr.state,
            pin_code: addr.pin_code,
            years_digits: addr.residence_years === null ? '' : two(Math.floor(Number(addr.residence_years))),
            ownership_status: addr.ownership_status,
          }
        : {},
      housing: housing ?? {},
      assets: {
        ...Object.fromEntries(assets.map((a) => [a.asset_type, true])),
        other_specify: property.find((a) => a.asset_type === 'other_property')?.description ?? null,
        size_sqft: property.map((a) => a.size_sqft).find((s) => s !== null) ?? null,
      },
      loan: { amount_applied: amount, amount_other: amount !== null && !FORM_AMOUNTS.includes(amount), amount_label: amount === null ? null : `₹ ${plain(amount).replace(/,/g, '')}` },
      family: { size_digits: two(income?.family_size), earning_digits: two(income?.earning_members), dependent_digits: two(income?.dependent_members), first: people.slice(0, FAMILY_ROWS), more: people.slice(FAMILY_ROWS) },
      income: income ? band(income.area_type, income.household_monthly_income === null ? income.household_annual_income : new Decimal(income.household_monthly_income).mul(12)) : { band: null, above: null },
      // Filled only when the money goes to a bank, which is chosen at the payout, after this page is signed. Until then the lines are for the pen.
      bank: {},
    };
  }

  /** Page 2 of the application. Its words are New Win's own; only the blanks come from here. */
  async tamil(db: Executor, memberId: string, documentNo: string) {
    const f = await this.figures(db, memberId);
    const who = await db
      .selectFrom('application_members as m')
      .innerJoin('customers as c', 'c.id', 'm.customer_id')
      .innerJoin('loan_applications as a', 'a.id', 'm.application_id')
      .leftJoin('users as u', 'u.id', 'a.agent_id')
      .select(['c.full_name', 'c.customer_code', 'u.full_name as executive', 'a.group_id'])
      .where('m.id', '=', memberId)
      .executeTakeFirstOrThrow();
    const rupees = new Decimal(f.amount);
    return {
      document: { document_no: documentNo },
      customer: { customer_code: who.customer_code },
      form: {
        name: who.full_name,
        amount: f.amount,
        amount_words: rupees.isInteger() ? tamilNumber(rupees.toNumber()) : null,
        instalment: money(this.planned(f)[0]!.total),
        count: f.times,
        leader: who.group_id ? await this.leader(db, who.group_id) : null,
        executive: who.executive,
        // The wording says "group" and "once a week". Until New Win gives wording for the rest, it is a sample (C-26).
        sample: f.loan_type !== 'group' || payWay(f.policy.periods_per_year) !== 'weekly',
      },
    };
  }

  async group(db: Executor, applicationId: string, documentNo: string) {
    const a = await db
      .selectFrom('loan_applications as a')
      .innerJoin('groups as g', 'g.id', 'a.group_id')
      .innerJoin('loan_products as p', 'p.id', 'a.product_id')
      .innerJoin('branches as b', 'b.id', 'a.branch_id')
      .leftJoin('centers as ce', 'ce.id', 'a.center_id')
      .leftJoin('users as u', 'u.id', 'a.agent_id')
      .select(['a.application_no', 'a.center_id', 'g.id as group_id', 'g.group_code', 'g.name', 'g.formed_on', 'p.name as product_name', 'b.name as branch_name', 'ce.name as center_name', 'u.full_name as executive'])
      .where('a.id', '=', applicationId)
      .executeTakeFirstOrThrow();
    const rows = await this.members(db, applicationId);
    const members = [];
    let way = '';
    for (const [i, m] of rows.entries()) {
      const f = await this.figures(db, m.id);
      way = PAY_WAYS[payWay(f.policy.periods_per_year)].label;
      members.push({ no: i + 1, full_name: m.full_name, customer_code: m.customer_code, primary_mobile: m.primary_mobile, amount: f.amount, count: f.times });
    }
    const centerLeader = a.center_id ? await db.selectFrom('center_leaders as l').innerJoin('customers as c', 'c.id', 'l.customer_id').select('c.full_name').where('l.center_id', '=', a.center_id).where('l.effective_to', 'is', null).executeTakeFirst() : null;
    return {
      document: { document_no: documentNo },
      group: { code: a.group_code, name: a.name, leader: await this.leader(db, a.group_id), center_leader: centerLeader?.full_name ?? null, formed_on: day(a.formed_on), total: money(members.reduce((s, m) => s.plus(m.amount), new Decimal(0))) },
      branch: { name: a.branch_name },
      center: { name: a.center_name },
      executive: { name: a.executive },
      application: { application_no: a.application_no },
      loan: { product_name: a.product_name, emi_mode: way },
      members,
    };
  }

  /** All costs and the yearly rate, from the terms frozen at the approval. */
  async terms(db: Executor, loanId: string, documentNo: string) {
    const l = await db
      .selectFrom('loans as l')
      .innerJoin('customers as c', 'c.id', 'l.customer_id')
      .innerJoin('loan_applications as a', 'a.id', 'l.application_id')
      .innerJoin('loan_products as p', 'p.id', 'a.product_id')
      .leftJoin('loan_terms as t', 't.loan_id', 'l.id')
      .leftJoin('groups as g', 'g.id', 'l.group_id')
      .select(['l.loan_no', 'l.sanctioned_amount', 'l.sanctioned_at', 'c.full_name', 'c.customer_code', 'p.name as product_name', 'g.name as group_name', 'g.group_code', 't.interest_policy_id', 't.tenure_weeks', 't.annual_rate_pct', 't.effective_annual_rate_pct', 't.processing_fee', 't.document_charge', 't.periods_per_year', 't.method'])
      .where('l.id', '=', loanId)
      .executeTakeFirstOrThrow();
    if (!l.interest_policy_id || !l.tenure_weeks) throw termsMissing();
    const policy = (await loadPolicy(db, l.interest_policy_id))!;
    const rows = this.planned({ amount: money(l.sanctioned_amount), times: l.tenure_weeks, policy });
    const interest = rows.reduce((s, r) => s.plus(r.interest), new Decimal(0));
    const first = money(rows[0]!.total);
    const last = money(rows[rows.length - 1]!.total);
    return {
      document: { document_no: documentNo },
      customer: { full_name: l.full_name, customer_code: l.customer_code },
      group: { name: l.group_code ? `${l.group_name} (${l.group_code})` : '-' },
      loan: {
        loan_no: l.loan_no,
        approved_on: todayIst(l.sanctioned_at as Date),
        product_name: l.product_name,
        amount: money(l.sanctioned_amount),
        method: l.method === 'flat' ? 'flat' : 'on the balance left',
        rate: money(l.annual_rate_pct!),
        interest: money(interest),
        processing_charges: money(l.processing_fee!),
        document_charges: money(l.document_charge!),
        all_costs: money(interest.plus(l.processing_fee!).plus(l.document_charge!)),
        yearly_rate: money(l.effective_annual_rate_pct!),
        emi_mode: PAY_WAYS[payWay(l.periods_per_year)].label,
        count: l.tenure_weeks,
        instalment: first,
        last_differs: first !== last,
        last_instalment: last,
        to_pay: money(interest.plus(l.sanctioned_amount)),
      },
    };
  }

  /**
   * The loan card as it is now. Before the money is given: the planned amounts with no dates. After: the
   * loan's own schedule, each row filled from the payments that reached it. A reversed payment leaves nothing.
   */
  async card(db: Executor, memberId: string, now = new Date()): Promise<Card> {
    const m = await db
      .selectFrom('application_members as m')
      .innerJoin('customers as c', 'c.id', 'm.customer_id')
      .innerJoin('loan_applications as a', 'a.id', 'm.application_id')
      .innerJoin('branches as b', 'b.id', 'a.branch_id')
      .leftJoin('centers as ce', 'ce.id', 'a.center_id')
      .leftJoin('groups as g', 'g.id', 'a.group_id')
      .leftJoin('loans as l', 'l.application_member_id', 'm.id')
      .leftJoin('co_borrowers as co', 'co.id', 'm.co_borrower_id')
      .leftJoin('guarantors as gu', 'gu.id', 'm.guarantor_id')
      .select([
        'm.application_id', 'c.id as customer_id', 'c.full_name', 'c.customer_code', 'c.primary_mobile', 'c.alternate_mobile', 'c.photo_file_id',
        'b.code as branch_code', 'b.name as branch_name', 'b.address as branch_address', 'b.phone as branch_phone',
        'ce.meeting_weekday', 'ce.meeting_time', 'g.group_code', 'g.name as group_name',
        'l.id as loan_id', 'l.loan_no', 'l.activated_at', 'l.disbursed_amount',
        sql<string | null>`coalesce(co.full_name, gu.full_name)`.as('guarantor_name'),
        sql<string | null>`coalesce(co.phone, gu.phone)`.as('guarantor_phone'),
      ])
      .where('m.id', '=', memberId)
      .executeTakeFirst();
    if (!m) throw notFound();
    const terms = m.loan_id ? await db.selectFrom('loan_terms').select(['processing_fee', 'document_charge', 'periods_per_year']).where('loan_id', '=', m.loan_id).executeTakeFirst() : null;
    const saved = m.loan_id ? await this.savedRows(db, m.loan_id, todayIst(now)) : null;
    const f = saved && terms ? null : await this.figures(db, memberId);
    const amount = saved ? saved.principal : f!.amount;
    let left = new Decimal(amount);
    const rows: CardRow[] =
      saved?.rows ??
      this.planned(f!).map((i) => {
        const before = money(left);
        left = left.minus(i.principal);
        return { no: i.number, before, principal: money(i.principal), interest: money(i.interest), total: money(i.total), due_date: null, paid_on: null, day: '', collected_by: null, paid: '0.00', left: money(i.total), status: 'planned' as const };
      });
    const way = payWay(terms?.periods_per_year ?? f!.policy.periods_per_year);
    const unit = PAY_WAYS[way].unit.toUpperCase();
    const paid = rows.reduce((s, r) => s.plus(r.paid), new Decimal(0));
    const total = rows.reduce((s, r) => s.plus(r.total), new Decimal(0));
    const company = await this.company.forPapers(db);
    const org = await db.selectFrom('organizations').select('payment_qr_file_id').executeTakeFirst();
    const count = m.group_code ? (await this.members(db, m.application_id)).length : null;
    const lines = rows.map((r) => ({
      no: r.no,
      before: r.before,
      principal: r.principal,
      interest: r.interest,
      total: r.total,
      due_date: r.due_date,
      paid_on: r.paid_on,
      day: r.day,
      note: r.collected_by ?? '',
      part: r.status === 'part_paid' ? `Part paid ${plain(r.paid)}, due ${plain(r.left)}` : null,
    }));
    const pages = [];
    for (let i = 0; i < lines.length; i += ROWS_ON_A_CARD) {
      const some: Record<string, unknown>[] = lines.slice(i, i + ROWS_ON_A_CARD);
      while (some.length < ROWS_ON_A_CARD) some.push({ no: '', before: '', principal: '', interest: '', total: '', due_date: null, paid_on: null, day: '', note: '', part: null });
      pages.push({ page: pages.length + 1, rows: some });
    }
    const late = rows.find((r) => r.due_date && r.due_date < todayIst(now) && Number(r.left) > 0);
    return {
      loan_id: m.loan_id,
      loan_no: m.loan_no,
      customer: { full_name: m.full_name, customer_code: m.customer_code },
      amount,
      emi_mode: PAY_WAYS[way].emi,
      paid_so_far: money(paid),
      still_to_pay: money(total.minus(paid)),
      days_late: late?.due_date ? (Date.parse(todayIst(now)) - Date.parse(late.due_date)) / 86_400_000 : 0,
      rows,
      print: {
        document: { document_no: m.loan_no ?? '', printed_at: now.toISOString() },
        company: { contact: [...new Set([m.branch_phone, company.phone].filter(Boolean))].join(', ') },
        branch: { code: m.branch_code, label: /branch/i.test(m.branch_name) ? m.branch_name : `${m.branch_name} BRANCH`, address: m.branch_address },
        customer: { full_name: m.full_name, customer_code: m.customer_code, primary_mobile: m.primary_mobile, alternate_mobile: m.alternate_mobile, alternate_whose: null, photo_file_id: m.photo_file_id },
        group: { code: m.group_code ?? '-', name: m.group_name ?? '-', count: count ?? '-' },
        guarantor: { full_name: m.guarantor_name, phone: m.guarantor_phone },
        center: { meeting: joined(m.meeting_weekday ? DAYS[m.meeting_weekday] : null, m.meeting_time ? String(m.meeting_time).slice(0, 5) : null)?.replace(', ', ' ') ?? null },
        loan: {
          amount: plain(amount),
          count: rows.length,
          periods_name: `${unit}S`,
          number_name: `NO.OF ${unit}`,
          emi_mode: PAY_WAYS[way].emi.toUpperCase(),
          disbursed_on: m.activated_at ? todayIst(m.activated_at as Date) : null,
          first_emi_date: rows[0]?.due_date ?? null,
          end_emi_date: rows[rows.length - 1]?.due_date ?? null,
          processing_charges: plain(terms ? terms.processing_fee : feeAmount(f!.policy, amount)),
          document_charges: plain(terms ? terms.document_charge : f!.policy.document_charge),
        },
        qr_file_id: org?.payment_qr_file_id ?? null,
        pages,
        page_count: pages.length,
      },
    };
  }

  /** The schedule in force and what is paid of it: payments less their reversals, row by row. */
  private async savedRows(db: Executor, loanId: string, today: string): Promise<{ principal: string; rows: CardRow[] } | null> {
    const s = await db.selectFrom('repayment_schedules').select(['id', 'principal_total']).where('loan_id', '=', loanId).where('is_current', '=', true).executeTakeFirst();
    if (!s) return null;
    const r = await sql<{ instalment_no: number; due_date: unknown; principal_due: string; interest_due: string; paid: string; collected_at: Date | null; collector: string | null }>`
      SELECT i.instalment_no, i.due_date, i.principal_due, i.interest_due,
             coalesce((SELECT sum(a.amount) FROM payment_allocations a WHERE a.instalment_id = i.id AND a.component IN ('principal','interest')), 0) AS paid,
             last.collected_at, last.full_name AS collector
        FROM repayment_instalments i
        LEFT JOIN LATERAL (
          SELECT p.collected_at, u.full_name FROM payment_allocations a JOIN payments p ON p.id = a.payment_id JOIN users u ON u.id = p.collected_by
           WHERE a.instalment_id = i.id AND a.component IN ('principal','interest') AND a.amount > 0
             AND NOT EXISTS (SELECT 1 FROM payment_allocations x WHERE x.reverses_allocation_id = a.id)
           ORDER BY p.collected_at DESC, p.id DESC LIMIT 1) last ON true
       WHERE i.schedule_id = ${s.id} ORDER BY i.instalment_no`.execute(db);
    let left = new Decimal(s.principal_total);
    let next = false;
    const rows = r.rows.map((i): CardRow => {
      const before = money(left);
      left = left.minus(i.principal_due);
      const total = new Decimal(i.principal_due).plus(i.interest_due);
      const paid = new Decimal(i.paid);
      const due = day(i.due_date)!;
      const paidOn = paid.gt(0) && i.collected_at ? todayIst(i.collected_at) : null;
      let status: CardRow['status'] = paid.gte(total) ? 'paid' : paid.gt(0) ? 'part_paid' : due < today ? 'overdue' : 'upcoming';
      if (status === 'upcoming' && !next) {
        status = 'next';
        next = true;
      }
      return { no: i.instalment_no, before, principal: money(i.principal_due), interest: money(i.interest_due), total: money(total), due_date: due, paid_on: paidOn, day: weekday(paidOn ?? due), collected_by: paidOn ? i.collector : null, paid: money(paid), left: money(total.minus(paid)), status };
    });
    return { principal: money(s.principal_total), rows };
  }

  /** The members still in an application, in member order. */
  members(db: Executor, applicationId: string) {
    return db
      .selectFrom('application_members as m')
      .innerJoin('customers as c', 'c.id', 'm.customer_id')
      .select(['m.id', 'm.customer_id', 'm.member_status', 'c.full_name', 'c.customer_code', 'c.primary_mobile'])
      .where('m.application_id', '=', applicationId)
      .where('m.member_status', 'not in', ['removed', 'rejected'])
      .orderBy('m.member_application_no')
      .execute();
  }

  private async leader(db: Executor, groupId: string): Promise<string | null> {
    const l = await db.selectFrom('group_leaders as l').innerJoin('group_members as gm', 'gm.id', 'l.group_member_id').innerJoin('customers as c', 'c.id', 'gm.customer_id').select('c.full_name').where('l.group_id', '=', groupId).where('l.effective_to', 'is', null).executeTakeFirst();
    return l?.full_name ?? null;
  }

  /** Puts the pictures in, small enough to print a whole group at once. The saved snapshot keeps only which file it was. */
  async withPictures(snapshot: unknown, db: Executor = this.db): Promise<unknown> {
    const s = snapshot as { customer?: { photo_file_id?: string | null }; qr_file_id?: string | null };
    const photo = s.customer?.photo_file_id ? await this.picture(db, s.customer.photo_file_id, 420) : null;
    const qr = s.qr_file_id ? await this.picture(db, s.qr_file_id, 480) : null;
    return { ...s, ...(photo ? { customer: { ...s.customer, photo } } : {}), ...(qr ? { qr } : {}) };
  }

  private async picture(db: Executor, fileId: string, size: number): Promise<string> {
    const f = await db.selectFrom('files').select(['id', 'storage_key', 'is_encrypted']).where('id', '=', fileId).executeTakeFirstOrThrow();
    const small = await sharp(await this.storage.open(f), { failOn: 'error' }).rotate().resize(size, size, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 82 }).toBuffer();
    return `data:image/jpeg;base64,${small.toString('base64')}`;
  }
}

function band(area: string, yearly: Decimal.Value | null): { band: string | null; above: string | null } {
  if (yearly === null || !(area in BANDS)) return { band: null, above: null };
  const income = new Decimal(yearly);
  const i = BANDS[area as keyof typeof BANDS].findIndex((top) => income.lte(top));
  // Above the last box nothing is ticked; the amount is written in the row's heading instead.
  return i < 0 ? { band: null, above: `Rs. ${plain(income)}` } : { band: `${area}_${i + 1}`, above: null };
}

export function ageOn(dob: string, today: string): number {
  const [y, m, d] = dob.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = today.split('-').map(Number) as [number, number, number];
  return ty - y - (tm < m || (tm === m && td < d) ? 1 : 0);
}
