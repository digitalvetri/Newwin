/**
 * C-12 with real records: nobody is tied to a branch. The two managers see every record of every
 * branch. A role that the Admin set to "only the customers given to them" gets 404 for every other
 * record, sees none of them in a list, a dashboard or a report, and changes nothing. DUMMY data only.
 */
import { randomUUID } from 'node:crypto';
import { REPORT_CODES, REPORT_NEEDS } from '@newwin/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { activeGroupLoans, activeIndividualLoan, cleanFile, completeCustomer, fillSale, makeSale, reauth } from './loan-fixtures';

const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

let h: Harness;
let s: Record<'admin' | 'agentA' | 'manager' | 'credit' | 'manager2' | 'credit2', Session>;
/** One record of each kind, none of them given to the two people of the 'own' roles. */
let r: Record<'customer' | 'group' | 'application' | 'draft' | 'training' | 'trainee' | 'loan' | 'groupLoan' | 'waiting' | 'cash' | 'upi' | 'walkIn' | 'verification' | 'receiptNo' | 'member' | 'photo' | 'product' | 'category', string>;

const post = (who: Session, path: string, body: object = {}) => who.agent.post(`/api/v1${path}`).set({ 'X-CSRF-Token': who.csrf, 'Idempotency-Key': randomUUID() }).send(body);
const get = (who: Session, path: string) => who.agent.get(`/api/v1${path}`);

beforeAll(async () => {
  h = await startHarness('api_roles');
  s = {
    admin: await adminSession(h), agentA: await agentSession(h, 'agentA'),
    manager: await officeSession(h, 'manager'), credit: await officeSession(h, 'credit'),
    manager2: await officeSession(h, 'manager', 'own'), credit2: await officeSession(h, 'credit', 'own'),
  };
  const paid = addDays(today, -8);
  const at = `${paid}T10:00:00+05:30`;
  const one = await activeIndividualLoan(h, s, { name: 'DUMMY Branch One Person', amount: '10000.00', weeks: 10, disbursedAt: at, prefix: 'RA' });
  const waiting = await activeIndividualLoan(h, s, { name: 'DUMMY Waiting Person', amount: '20000.00', weeks: 10, disbursedAt: at, prefix: 'RB', payLater: true });
  const g = await activeGroupLoans(h, s, { names: ['DUMMY G One', 'DUMMY G Two', 'DUMMY G Three', 'DUMMY G Four', 'DUMMY G Five'], amount: '10000.00', weeks: 10, disbursedAt: at, groupName: 'DUMMY Branch One Group', prefix: 'RG' });
  const pay = (mode: string, amount: string, extra: object = {}) => post(s.credit, '/collections', { client_uuid: randomUUID(), loan_id: one.loan.id, amount, payment_mode: mode, collected_at: new Date().toISOString(), ...extra });
  const cash = await pay('cash', '500.00');
  expect(cash.status, cash.text).toBe(201);
  const upi = await pay('upi', '100.00', { transaction_reference: 'DUMMY-ROLES-1' });
  expect(upi.status, upi.text).toBe(201);
  const w = await post(s.manager, '/walk-ins', { full_name: 'DUMMY Branch One Walk In', date_of_birth: '1990-01-01', primary_mobile: '9876500901', branch_id: h.ids.branch1, consent: { notice_version: 'DUMMY-v1', language: 'ta', method: 'in_app' } });
  expect(w.status, w.text).toBe(201);
  const category = (await post(s.admin, '/expense-categories', { name: 'DUMMY Rent' })).body.data.id;
  expect((await post(s.credit, '/expenses', { branch_id: h.ids.branch1, category_id: category, expense_date: today, amount: '700.00' })).status).toBe(201);
  const product = (await ownerQuery(h, "SELECT id FROM loan_products WHERE loan_type = 'individual' AND is_active"))[0]!.id;
  const draft = await fillSale(h, s.manager, { kind: 'individual', productId: product, members: [{ id: one.customerId, amount: '10000', times: 10 }] });
  expect(draft.status, draft.text).toBe(200);
  const again = await completeCustomer(h, 'DUMMY In Training', 'RT');
  const others = [];
  for (let i = 0; i < 4; i++) others.push(await completeCustomer(h, `DUMMY In Training ${i + 2}`, 'RT'));
  const groupProduct = (await ownerQuery(h, "SELECT id FROM loan_products WHERE code = 'DUMMY-GROUP'"))[0]!.id;
  const training = await makeSale(h, s.manager, { productId: groupProduct, name: 'DUMMY Group In Training', members: [again, ...others].map((c) => ({ id: c.id, amount: '10000', times: 10 })) });
  const id = async (q: string, p: unknown[] = []) => (await ownerQuery<{ v: string }>(h, q, p))[0]!.v;
  r = {
    customer: one.customerId, group: g.groupId, application: one.applicationId, draft: draft.id, training: training.groupId, trainee: again.id, loan: one.loan.id, groupLoan: g.loans[0]!.id, waiting: waiting.loan.id,
    
    cash: cash.body.data.payment_id, upi: upi.body.data.payment_id, walkIn: w.body.data.id,
    verification: await id('SELECT id AS v FROM verifications WHERE customer_id = $1 LIMIT 1', [one.customerId]),
    receiptNo: await id('SELECT receipt_no AS v FROM collection_receipts WHERE payment_id = $1', [cash.body.data.payment_id]),
    member: await id('SELECT id AS v FROM group_members WHERE group_id = $1 LIMIT 1', [g.groupId]),
    photo: await id('SELECT photo_file_id AS v FROM customers WHERE id = $1', [one.customerId]),
    product, category,
  };
}, 180_000);
afterAll(async () => { await h?.close(); });

/** Pages both branch roles open, and pages of one role. */
const reads = () => [
  `/customers/${r.customer}`, `/customers/${r.customer}/history`, `/customers/${r.customer}/documents`, `/customers/${r.customer}/documents/application-form.pdf`,
  `/groups/${r.group}`, `/groups/${r.training}`, `/sales/${r.draft}`, `/applications/${r.application}`, `/applications/${r.application}/history`, `/walk-ins/${r.walkIn}`, `/verifications/${r.verification}`,
  `/loans/${r.loan}`, `/loans/${r.loan}/ledger`, `/loans/${r.loan}/schedule`, `/loans/${r.loan}/closure-quote`, `/loans/${r.loan}/followups`, `/loans/${r.loan}/documents/loan-card.pdf`,
  `/savings/loans/${r.loan}`, `/savings/customers/${r.customer}`, `/collections/${r.cash}`, `/receipts/${r.receiptNo}`, `/branches/${h.ids.branch1}`, `/centers/${h.ids.center1}`,
];
const readsOfCredit = () => [`/disbursements/applications/${r.application}`, `/disbursements/readiness?loan_id=${r.waiting}`];

const counts = async () => (await ownerQuery(h, `SELECT ${['customers', 'groups', 'group_members', 'loan_applications', 'loans', 'disbursements', 'disbursement_transactions', 'payments', 'payment_reversals', 'followups', 'expenses', 'walk_ins', 'loan_ledger', 'consent_records', 'verifications', 'income_assessments', 'nominees', 'generated_documents'].map((t) => `(SELECT count(*)::int FROM ${t}) AS ${t}`).join(', ')}, (SELECT md5(string_agg(c::text, '' ORDER BY id)) FROM customers c) AS c, (SELECT md5(string_agg(a::text, '' ORDER BY id)) FROM loan_applications a) AS a, (SELECT md5(string_agg(p::text, '' ORDER BY id)) FROM payments p) AS p`))[0];

describe('one record that is not given to a person', () => {
  it('opens for both managers', async () => {
    const wrong: string[] = [];
    for (const [who, paths] of [['manager', reads()], ['credit', [...reads(), ...readsOfCredit()]]] as const) {
      for (const p of paths) {
        const x = await get(s[who], p);
        // The printed forms need the PDF service, which this test does not start; anything but "not yours" is fine there.
        if (p.endsWith('.pdf') ? [403, 404].includes(x.status) : x.status !== 200 && !(p.endsWith('closure-quote') && x.status === 409)) wrong.push(`${who} ${p} -> ${x.status} ${x.text.slice(0, 140)}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('is 404 for a role that sees only its own customers, the same as a record that does not exist', async () => {
    const wrong: string[] = [];
    for (const [who, paths] of [['manager2', reads()], ['credit2', [...reads(), ...readsOfCredit()]]] as const) {
      // Branches are one list for everybody (C-12): a name and an address, no customer in it.
      for (const p of paths.filter((x) => !x.startsWith('/branches/'))) {
        const x = await get(s[who], p);
        if (x.status !== 404) wrong.push(`${who} ${p} -> ${x.status} ${x.text.slice(0, 140)}`);
      }
    }
    for (const who of ['manager2', 'credit2'] as const) {
      const f = await post(s[who], `/files/${r.photo}/view-link`, { purpose: 'DUMMY' });
      if (f.status !== 404) wrong.push(`${who} photo -> ${f.status}`);
    }
    expect(wrong).toEqual([]);
  });

  it('cannot be changed by a role that sees only its own customers', async () => {
    // With a fresh password, so nothing but whose customer it is stands in the way.
    await reauth(s.credit2);
    const before = await counts();
    const person = { full_name: 'DUMMY Nobody', relationship: 'spouse', age: 40, phone: '9000000066', agreed: true, is_nominee: true };
    const file2 = await cleanFile(h, s.credit2.userId, 'financial');
    const version = (await ownerQuery(h, 'SELECT version FROM customers WHERE id = $1', [r.customer]))[0]!.version;
    const { version: draftVersion, data: draftData } = (await ownerQuery(h, 'SELECT version, data FROM sales_drafts WHERE id = $1', [r.draft]))[0]!;
    const draftNow = async () => ownerQuery(h, 'SELECT version, status FROM sales_drafts ORDER BY id');
    const drafts = await draftNow();
    const byManager: [string, string, object][] = [
      ['patch', `/customers/${r.customer}`, { version, full_name: 'DUMMY Changed' }],
      ['put', `/customers/${r.customer}/co-borrower`, person],
      ['post', `/walk-ins/${r.walkIn}/aadhaar/submit`, { photo_matches: true }],
      ['put', `/walk-ins/${r.walkIn}/id-card`, { id_type: 'pan', number: 'ABCDE1234F' }],
      ['put', `/groups/${r.group}/leader`, { customer_id: r.customer }],
      ['put', `/groups/${r.training}/cgt`, { user_id: null, name: 'DUMMY Trainer', date: today, time: '10:00' }],
      ['post', `/groups/${r.training}/cgt-done`, {}],
      ['put', `/sales/${r.draft}`, { version: draftVersion, data: draftData }],
      ['post', `/sales/${r.draft}/submit`, { version: draftVersion }],
      ['delete', `/sales/${r.draft}`, {}],
      ['post', `/customers/${r.customer}/nothing-changed`, {}],
      ['post', '/documents/generate', { template_code: 'INCOME_GEN_APPLICATION', loan_id: r.loan }],
    ];
    const byCredit: [string, string, object][] = [
      ['post', '/disbursements', { loan_id: r.waiting, payment_method: 'cash' }],
      ['post', '/disbursements/failed', { loan_id: r.waiting, payment_method: 'upi', upi_id: 'dummy@upi', reason: 'DUMMY' }],
      ['post', '/disbursements/requests', { kind: 'send_back', loan_id: r.waiting, reason: 'DUMMY' }],
      ['post', '/savings/returns', { loan_id: r.loan }],
      ['post', '/collections', { client_uuid: randomUUID(), loan_id: r.loan, amount: '100.00', payment_mode: 'cash', collected_at: new Date().toISOString() }],
      ['post', `/collections/${r.cash}/reversal-requests`, { reason: 'DUMMY', evidence_file_id: file2 }],
      ['post', '/followups', { loan_id: r.loan, channel: 'phone', outcome: 'other', contacted_at: new Date().toISOString() }],
    ];
    const wrong: string[] = [];
    for (const [who, calls] of [['manager2', byManager], ['credit2', byCredit]] as const) {
      for (const [method, path, body] of calls) {
        const agent = s[who].agent as unknown as Record<string, (p: string) => ReturnType<Session['agent']['post']>>;
        const x = await agent[method]!(`/api/v1${path}`).set({ 'X-CSRF-Token': s[who].csrf, 'Idempotency-Key': randomUUID() }).send(body);
        // A record named inside the body may be refused as "not found" on that field (422).
        if (x.status !== 404 && !(x.status === 422 && /branch|not found|customer/i.test(x.text))) wrong.push(`${who} ${method} ${path} -> ${x.status} ${x.text.slice(0, 160)}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(await counts()).toEqual(before);
    expect(await draftNow()).toEqual(drafts);
  });
});

describe('lists, dashboard and reports', () => {
  const lists = () => ['/customers', '/groups', '/sales', '/applications', '/loans', '/walk-ins', '/verifications', '/collections', `/collections/due?date=${today}`, '/overdue', '/reversal-requests', '/centers'];

  it('hold nothing that is not theirs, and both managers find it there', async () => {
    const wrong: string[] = [];
    const ours = new Set([r.customer, r.group, r.training, r.application, r.draft, r.loan, r.groupLoan, r.waiting, r.cash, r.upi, r.walkIn, r.verification, h.ids.agentA, h.ids.center1]);
    const found = (rows: Record<string, unknown>[]) => rows.some((x) => Object.values(x).some((v) => typeof v === 'string' && ours.has(v)));
    for (const path of lists()) {
      for (const who of ['manager2', 'credit2', 'manager', 'credit'] as const) {
        const x = await get(s[who], path);
        const seen = x.status === 200 && found(x.body.data);
        const should = !who.endsWith('2') && path !== '/reversal-requests';
        if (x.status !== 200 || seen !== should) wrong.push(`${who} ${path} -> ${x.status}, rows of others: ${seen}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('count only the customers the person sees', async () => {
    const mine = (await get(s.credit, '/dashboard/summary')).body.data;
    const all = (await get(s.admin, '/dashboard/summary')).body.data;
    expect(mine.day.collected).toBe('500.00');
    for (const k of ['principal_outstanding', 'day', 'week', 'left', 'total_active_loans'] as const) expect(mine[k], k).toEqual(all[k]);
    for (const who of ['manager2', 'credit2'] as const) {
      const d = (await get(s[who], `/dashboard/summary?from=${addDays(today, -30)}&to=${today}`)).body.data;
      for (const k of ['total_active_loans', 'approved_loans', 'pending_approvals', 'total_active_groups']) expect(d[k], `${who} ${k}`).toBe(0);
      for (const k of ['principal_outstanding', 'interest_outstanding', 'total_disbursed']) expect(d[k], `${who} ${k}`).toBe('0.00');
      expect([d.day.collected, d.day.collection, d.week.total.overall, d.left.overdue, d.left.not_collected], who).toEqual(['0.00', '0.00', '0.00', { amount: '0.00', people: 0 }, { amount: '0.00', people: 0 }]);
      const w = (await get(s[who], '/dashboard/work')).body.data;
      expect(JSON.stringify(w), who).not.toMatch(/DUMMY (Branch One|G |Waiting|Agent A)/);
      expect([...Object.values(w.tabs), w.sales, w.collected].filter(Boolean).map((t) => (t as { count: number }).count).filter(Boolean), who).toEqual([]);
      // Their own customers only: what the customer list shows them.
      const own = (await get(s[who], '/customers?limit=100')).body.data.map((c: { full_name: string }) => c.full_name);
      for (const c of w.enrolment?.rows ?? []) expect(own, who).toContain(c.full_name);
      expect(w.other.filter((x: { key: string; count: number }) => x.count > (x.key === 'customers_not_ready' ? own.length : 0)), who).toEqual([]);
      // Asking for a branch by its ID changes nothing.
      expect((await get(s[who], `/dashboard/summary?branch_id=${h.ids.branch1}`)).body.data?.principal_outstanding ?? '0.00').toBe('0.00');
    }
    const work = async (who: 'admin' | 'manager' | 'credit') => {
      const w = (await get(s[who], '/dashboard/work')).body.data as { tabs: Record<string, { count: number } | null>; other: { key: string; count: number }[] };
      return { tabs: Object.fromEntries(Object.entries(w.tabs).map(([k, t]) => [k, t && t.count])), other: Object.fromEntries(w.other.map((x) => [x.key, x.count])) };
    };
    // R-06: the Credit Manager recorded the UPI payment, so it waits for the Admin and not for them.
    expect((await work('admin')).other.payments_to_confirm).toBe(1);
    // One approved here and one the demo data brings.
    expect(await work('credit')).toEqual({ tabs: { approvals: null, verification: null, to_disburse: 2, overdue: 6, not_collected: 0 }, other: { payments_to_confirm: 0, payouts_failed: 0, savings_to_return: 0 } });
    expect(await work('manager')).toEqual({ tabs: { approvals: null, verification: 1, to_disburse: null, overdue: 6, not_collected: 0 }, other: { applications_returned: 0, applications_to_submit: 1, cgt_due: 1, grt_due: 0, customers_not_ready: 7 } });
  });

  it('every report runs for the roles that may open its page, on the customers the person sees', async () => {
    for (const code of REPORT_CODES) {
      const range = `from=${addDays(today, -30)}&to=${today}`;
      for (const who of ['manager', 'credit', 'manager2', 'credit2'] as const) {
        const x = await get(s[who], `/reports/${code}?${range}`);
        // Payouts are not a page of the Branch Manager; the company's money is not for who sees only their own customers; salaries are for the Admin.
        if (code === 'salary' || (code === 'disbursement' && who.startsWith('manager')) || (['financial_summary', 'income_expenses', 'expenses_by_category', 'charges'].includes(code) && who.endsWith('2'))) {
          expect(x.status, `${who} ${code} needs ${REPORT_NEEDS[code]}`).toBe(403);
          continue;
        }
        expect(x.status, `${who} ${code} ${x.text.slice(0, 200)}`).toBe(200);
        const names = /DUMMY (Branch One|G |Waiting)|NWL/.test(JSON.stringify(x.body.data));
        if (who.endsWith('2')) expect(names, `${who} ${code}`).toBe(false);
      }
      if (code === 'salary') continue;
      // Everybody but the Admin sees their own days only.
      if (code === 'attendance') { expect((await get(s.manager, `/reports/${code}?${range}`)).body.data.rows).toHaveLength(1); continue; }
      const own = (await get(code === 'disbursement' ? s.credit : s.manager, `/reports/${code}?${range}`)).body.data;
      const whole = (await get(s.admin, `/reports/${code}?${range}`)).body.data;
      expect(own.rows, code).toEqual(whole.rows);
      expect(own.totals, code).toEqual(whole.totals);
    }
  });
});
