import argon2 from 'argon2';
import type pg from 'pg';

/**
 * DUMMY DATA for development, tests and staging demos (§31 "database/demo").
 * Refuses to run in production (CLAUDE.md rule 6). Every name and code starts with DUMMY so it can
 * never be mistaken for a real record. Amounts are dummy values, not policy.
 *
 * The layout exercises all five agent-scope rules of §4.3 for Agent A, and gives Agent B one
 * customer of their own, so the security tests can ask "Agent B, show me Agent A's record".
 */
export const DEMO_PASSWORD = 'Dummy-Passw0rd-2026';

/** DEMO_PASSWORD is public (it is in the repository), so a site on the internet must bring its own. */
export function demoPassword(env: string, own: string | undefined = process.env.DEMO_LOGIN_PASSWORD): string {
  if (env !== 'staging') return own || DEMO_PASSWORD;
  if (!own || own.length < 12 || own === DEMO_PASSWORD) throw new Error('DEMO_LOGIN_PASSWORD must be set to a password of at least 12 characters of its own before demo data is loaded on staging');
  return own;
}

export const DEMO = {
  admin: { phone: '9000000001', email: 'admin@dummy.test', name: 'DUMMY Admin' },
  /** A second admin, so "a different person authorises the disbursement" (Q-64) can be shown. */
  admin2: { phone: '9000000004', email: 'admin2@dummy.test', name: 'DUMMY Admin Two' },
  /** The office of DUMMY Branch Coimbatore: one person in each role (A7). */
  manager: { phone: '9000000005', email: 'manager@dummy.test', name: 'DUMMY Branch Manager' },
  credit: { phone: '9000000006', email: 'credit@dummy.test', name: 'DUMMY Credit Manager' },
  agentA: { phone: '9000000002', code: 'AG-001', name: 'DUMMY Executive A' },
  agentB: { phone: '9000000003', code: 'AG-002', name: 'DUMMY Executive B' },
  branches: [
    { code: 'BR-01', name: 'DUMMY Branch Coimbatore', city: 'Coimbatore' },
    { code: 'BR-02', name: 'DUMMY Branch Tiruppur', city: 'Tiruppur' },
  ],
} as const;

export interface DemoIds {
  organizationId: string;
  branch1: string;
  branch2: string;
  center1: string;
  center2: string;
  center3: string;
  adminId: string;
  admin2Id: string;
  managerId: string;
  creditId: string;
  agentA: string;
  agentB: string;
  group1: string;
  /** Keyed by the §4.3 rule that puts the customer in Agent A's scope. */
  customers: { direct: string; viaGroup: string; viaCenter: string; createdBy: string; viaLoan: string; agentB: string; nobody: string };
  loanViaCollection: string;
}

const hashOf = (password: string) => argon2.hash(password, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2 });

/** DUMMY Branch Manager and DUMMY Credit Manager of BR-01, for those not there yet. Returns how many were added. */
async function loadOffice(client: pg.ClientBase, hash: string): Promise<number> {
  let added = 0;
  for (const [who, role] of [[DEMO.manager, 'BRANCH_MANAGER'], [DEMO.credit, 'CREDIT_MANAGER']] as const) {
    const r = await client.query(
      `WITH u AS (
         INSERT INTO users (organization_id, full_name, phone, email, password_hash, status, branch_id)
         SELECT b.organization_id, $1, $2, $3, $4, 'active', b.id FROM branches b WHERE b.code = 'BR-01'
         ON CONFLICT DO NOTHING RETURNING id)
       INSERT INTO user_roles (user_id, role_id) SELECT u.id, r.id FROM u, roles r WHERE r.code = $5`,
      [who.name, who.phone, who.email, hash, role],
    );
    added += r.rowCount ?? 0;
  }
  return added;
}

/**
 * The test site (decision 0033): only the two DUMMY Admins, in a database without any user. Once somebody
 * can sign in it never adds anything again, so what the Admin removed does not come back with a deploy.
 */
export async function addAdmins(client: pg.ClientBase, env: string, log: (m: string) => void = console.log): Promise<void> {
  if (env === 'production') throw new Error('Demo data cannot be loaded in production');
  if ((await client.query('SELECT 1 FROM users LIMIT 1')).rowCount) { log('users are there already; no DUMMY Admin added'); return; }
  const hash = await hashOf(demoPassword(env));
  await client.query('BEGIN');
  try {
    for (const who of [DEMO.admin, DEMO.admin2]) {
      const r = await client.query(
        `WITH u AS (
           INSERT INTO users (organization_id, full_name, phone, email, password_hash, status)
           SELECT o.id, $1, $2, $3, $4, 'active' FROM organizations o ORDER BY o.created_at LIMIT 1 RETURNING id)
         INSERT INTO user_roles (user_id, role_id) SELECT u.id, r.id FROM u, roles r WHERE r.code = 'ADMIN'`,
        [who.name, who.phone, who.email, hash],
      );
      if (r.rowCount !== 1) throw new Error('demo-admins: no organization or no Admin role. Run "migrate" (which seeds) first.');
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
  log('two DUMMY Admins added; there is no other sample data');
}

/** Loads the demo data and returns the IDs the tests use. */
export async function loadDemo(client: pg.ClientBase, env: string, log: (m: string) => void = console.log): Promise<DemoIds> {
  await addDemo(client, env, log);
  return readDemoIds(client);
}

/**
 * What a deploy runs. It looks for no demo person by name: names change, in the code and by hand on
 * the test site, and a renamed DUMMY customer must not stop the site from starting.
 */
export async function addDemo(client: pg.ClientBase, env: string, log: (m: string) => void = console.log): Promise<void> {
  if (env === 'production') throw new Error('Demo data cannot be loaded in production');
  const existing = await client.query("SELECT 1 FROM branches WHERE code = 'BR-01'");
  if (existing.rowCount) {
    // Demo data from before the office roles gains the two DUMMY managers; nothing else changes.
    const added = await loadOffice(client, await hashOf(demoPassword(env)));
    log(added ? `demo data already loaded; added ${added} DUMMY office users` : 'demo data already loaded');
    return;
  }
  const password = demoPassword(env);
  const hash = await hashOf(password);

  await client.query('BEGIN');
  try {
    const one = async <T = Record<string, string>>(sql: string, params: unknown[] = []): Promise<T> => {
      const r = await client.query(sql, params);
      if (!r.rows[0]) throw new Error(`demo: expected a row from: ${sql.split('\n')[0]}`);
      return r.rows[0] as T;
    };
    const orgRow = (await client.query<{ id: string }>('SELECT id FROM organizations ORDER BY created_at LIMIT 1')).rows[0];
    if (!orgRow) throw new Error('demo: no organization found. Run "migrate" (which seeds) before "demo".');
    const org = orgRow;
    const role = async (code: string) => (await one<{ id: string }>('SELECT id FROM roles WHERE code = $1', [code])).id;
    const adminRole = await role('ADMIN');
    const agentRole = await role('FIELD_AGENT');

    const b: string[] = [];
    for (const br of DEMO.branches) {
      b.push(
        (await one<{ id: string }>(
          'INSERT INTO branches (organization_id, code, name, city) VALUES ($1,$2,$3,$4) RETURNING id',
          [org.id, br.code, br.name, br.city],
        )).id,
      );
    }
    const center = async (branch: string, code: string, name: string, weekday: number) =>
      (await one<{ id: string }>(
        `INSERT INTO centers (branch_id, code, name, meeting_weekday, meeting_time) VALUES ($1,$2,$3,$4,'10:00') RETURNING id`,
        [branch, code, name, weekday],
      )).id;
    const c1 = await center(b[0]!, 'C-01', 'DUMMY Center Ganapathy', 1);
    const c2 = await center(b[0]!, 'C-02', 'DUMMY Center Peelamedu', 3);
    const c3 = await center(b[1]!, 'C-03', 'DUMMY Center Avinashi', 5);

    const user = async (name: string, phone: string, email: string | null, roleId: string, status = 'active') => {
      const id = (await one<{ id: string }>(
        `INSERT INTO users (organization_id, full_name, phone, email, password_hash, status)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [org.id, name, phone, email, hash, status],
      )).id;
      await client.query('INSERT INTO user_roles (user_id, role_id) VALUES ($1,$2)', [id, roleId]);
      return id;
    };
    const adminId = await user(DEMO.admin.name, DEMO.admin.phone, DEMO.admin.email, adminRole);
    await user(DEMO.admin2.name, DEMO.admin2.phone, DEMO.admin2.email, adminRole);
    await loadOffice(client, hash);
    const agentA = await user(DEMO.agentA.name, DEMO.agentA.phone, null, agentRole);
    const agentB = await user(DEMO.agentB.name, DEMO.agentB.phone, null, agentRole);
    // Agent A works in BR-01, Agent B in BR-02, so branch scope can be told apart.
    for (const [id, code, branchId] of [
      [agentA, DEMO.agentA.code, b[0]!],
      [agentB, DEMO.agentB.code, b[1]!],
    ] as const) {
      await client.query(
        `INSERT INTO agent_profiles (user_id, agent_code, branch_id, joined_on) VALUES ($1,$2,$3,'2026-12-01')`,
        [id, code, branchId],
      );
    }

    let n = 0;
    const customer = async (name: string, centerId: string | null, createdBy: string, branchId: string = b[0]!) => {
      n += 1;
      return (await one<{ id: string }>(
        // The ID comes from the same counter as at registration: NWC-1001, NWC-1002 (C-06).
        `WITH s AS (UPDATE number_sequences SET last_value = last_value + 1 WHERE scope = 'customer' RETURNING prefix || lpad(last_value::text, greatest(pad_length, length(last_value::text)), '0') AS code)
         INSERT INTO customers (customer_code, organization_id, branch_id, center_id, full_name, date_of_birth, gender, primary_mobile, created_by)
         SELECT s.code,$1,$2,$3,$4,'1990-01-01','female',$5,$6 FROM s RETURNING id`,
        [org.id, branchId, centerId, name, `90000001${String(n).padStart(2, '0')}`, createdBy],
      )).id;
    };
    const customers = {
      direct: await customer('DUMMY Customer Direct', c1, adminId),
      viaGroup: await customer('DUMMY Customer In Group', c1, adminId),
      viaCenter: await customer('DUMMY Customer In Center', c2, adminId),
      createdBy: await customer('DUMMY Customer Created By A', c1, agentA),
      viaLoan: await customer('DUMMY Customer Collection Only', c1, adminId),
      agentB: await customer('DUMMY Customer Of Executive B', c3, adminId, b[1]!),
      nobody: await customer('DUMMY Customer Unassigned', c1, adminId),
    };

    const group1 = (await one<{ id: string }>(
      `INSERT INTO groups (group_code, name, branch_id, center_id, main_location, formed_on, status, created_by)
       VALUES ('DUMMY-GR-0001','DUMMY Group Lotus',$1,$2,'DUMMY location','2026-12-01','active',$3) RETURNING id`,
      [b[0], c1, adminId],
    )).id;
    await client.query(`INSERT INTO group_members (group_id, customer_id, joined_on) VALUES ($1,$2,'2026-12-01')`, [
      group1,
      customers.viaGroup,
    ]);

    const assign = async (agent: string, col: 'center_id' | 'group_id' | 'customer_id', target: string) =>
      client.query(
        `INSERT INTO agent_assignments (agent_id, ${col}, assigned_by, reason) VALUES ($1,$2,$3,'DUMMY demo assignment')`,
        [agent, target, adminId],
      );
    await assign(agentA, 'customer_id', customers.direct);
    await assign(agentA, 'group_id', group1);
    await assign(agentA, 'center_id', c2);
    await assign(agentB, 'customer_id', customers.agentB);

    // Rule 5: Agent A collects one loan for a customer they are not otherwise assigned to.
    const product = (await one<{ id: string }>(
      `INSERT INTO loan_products (organization_id, code, name, loan_type) VALUES ($1,'DUMMY-IND','DUMMY Individual product','individual') RETURNING id`,
      [org.id],
    )).id;
    const app = (await one<{ id: string }>(
      `INSERT INTO loan_applications (application_no, product_id, loan_type, branch_id, center_id, agent_id, created_by, requested_total, tenure_weeks, purpose, status)
       VALUES ('DUMMY-APP-0001',$1,'individual',$2,$3,$4,$4,10000.00,10,'DUMMY purpose','approved') RETURNING id`,
      [product, b[0], c1, agentB],
    )).id;
    const member = (await one<{ id: string }>(
      `INSERT INTO application_members (application_id, customer_id, member_application_no, requested_amount, sanctioned_amount, member_status, cycle_type, tenure_weeks, purpose)
       VALUES ($1,$2,'DUMMY-APP-0001-01',10000.00,10000.00,'approved','first',10,'DUMMY purpose') RETURNING id`,
      [app, customers.viaLoan],
    )).id;
    const loan = (await one<{ id: string }>(
      `INSERT INTO loans (loan_no, application_id, application_member_id, customer_id, branch_id, loan_type, sanctioned_amount, sanctioned_at)
       VALUES ('DUMMY-LN-0001',$1,$2,$3,$4,'individual',10000.00,now()) RETURNING id`,
      [app, member, customers.viaLoan, b[0]],
    )).id;
    await client.query(
      `INSERT INTO collection_assignments (loan_id, agent_id, effective_from, assigned_by) VALUES ($1,$2,'2026-12-01',$3)`,
      [loan, agentA, adminId],
    );

    // Loan products (C-14). The company's own products have no rate until it decides one; these DUMMY ones
    // are on, so a loan can be made. The numbers are made up, and production refuses DUMMY terms (rule 6).
    const groupProduct = (await one<{ id: string }>(
      `INSERT INTO loan_products (organization_id, code, name, loan_type) VALUES ($1,'DUMMY-GROUP','DUMMY Group Loan','group') RETURNING id`,
      [org.id],
    )).id;
    const ready = async (id: string, code: string, name: string, amounts: string[]) => {
      const terms = await one<{ id: string }>(
        `INSERT INTO interest_policies (code, version, method, annual_rate_pct, periods_per_year, processing_fee_type, allocation_order, rounding_unit, rounding_mode, holiday_rule, created_by, status, approved_by, effective_from)
         VALUES ($1,1,'flat',12.0000,52,'none','{penalty,fee,interest,principal}',1.00,'down','previous_working_day',$2,'approved',$2,'2026-01-01') RETURNING id`,
        [code, adminId],
      );
      await client.query(`UPDATE loan_products SET is_active = true, name = $2, default_interest_policy_id = $3 WHERE id = $1`, [id, name, terms.id]);
      for (const [type, values] of [['amount', amounts], ['tenure_weeks', ['10', '15', '20', '25', '30', '35', '40', '50']]] as const) {
        for (const v of values) await client.query(`INSERT INTO loan_product_options (product_id, option_set, option_type, value) VALUES ($1,'product',$2,$3)`, [id, type, v]);
      }
    };
    await ready(product, 'DUMMY-IND', 'DUMMY Individual Loan', ['10000', '15000', '20000', '25000', '30000', '40000', '50000']);
    await ready(groupProduct, 'DUMMY-GROUP', 'DUMMY Group Loan', ['5000', '7000', '10000', '12000', '15000', '20000']);

    await client.query('COMMIT');
  log(password === DEMO_PASSWORD ? `DUMMY demo data loaded. Every demo user's password is ${DEMO_PASSWORD} (DUMMY, development only).` : "DUMMY demo data loaded. Every demo user's password is the one in DEMO_LOGIN_PASSWORD.");
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

export async function readDemoIds(client: pg.ClientBase): Promise<DemoIds> {
  const id = async (sql: string, params: unknown[] = []) => {
    const r = await client.query<{ id: string }>(sql, params);
    if (!r.rows[0]) throw new Error(`Demo record missing: ${sql} ${JSON.stringify(params)}`);
    return r.rows[0].id;
  };
  const cust = (name: string) => id('SELECT id FROM customers WHERE full_name = $1', [name]);
  return {
    organizationId: await id('SELECT id FROM organizations ORDER BY created_at LIMIT 1'),
    branch1: await id("SELECT id FROM branches WHERE code='BR-01'"),
    branch2: await id("SELECT id FROM branches WHERE code='BR-02'"),
    center1: await id("SELECT id FROM centers WHERE code='C-01'"),
    center2: await id("SELECT id FROM centers WHERE code='C-02'"),
    center3: await id("SELECT id FROM centers WHERE code='C-03'"),
    adminId: await id('SELECT id FROM users WHERE phone=$1', [DEMO.admin.phone]),
    admin2Id: await id('SELECT id FROM users WHERE phone=$1', [DEMO.admin2.phone]),
    managerId: await id('SELECT id FROM users WHERE phone=$1', [DEMO.manager.phone]),
    creditId: await id('SELECT id FROM users WHERE phone=$1', [DEMO.credit.phone]),
    agentA: await id('SELECT id FROM users WHERE phone=$1', [DEMO.agentA.phone]),
    agentB: await id('SELECT id FROM users WHERE phone=$1', [DEMO.agentB.phone]),
    group1: await id("SELECT id FROM groups WHERE group_code='DUMMY-GR-0001'"),
    customers: {
      direct: await cust('DUMMY Customer Direct'),
      viaGroup: await cust('DUMMY Customer In Group'),
      viaCenter: await cust('DUMMY Customer In Center'),
      createdBy: await cust('DUMMY Customer Created By A'),
      viaLoan: await cust('DUMMY Customer Collection Only'),
      agentB: await cust('DUMMY Customer Of Executive B'),
      nobody: await cust('DUMMY Customer Unassigned'),
    },
    loanViaCollection: await id("SELECT id FROM loans WHERE loan_no='DUMMY-LN-0001'"),
  };
}
