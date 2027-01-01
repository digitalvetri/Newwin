import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase } from './helpers.js';

/**
 * §24.6 rule tests. Each of the 22 attempts runs against a freshly migrated database and must be
 * refused by the database itself, with no application code involved. Deferred constraint
 * triggers are forced to fire with SET CONSTRAINTS ALL IMMEDIATE, which is what COMMIT does.
 *
 * Every blocked attempt has a matching control that succeeds, so a test cannot pass just because
 * the fixture is broken.
 */

let db: { url: string; drop: () => Promise<void> };
let c: pg.Client;
const ids: Record<string, string> = {};

async function one(sql: string, params: unknown[] = []): Promise<string> {
  const r = await c.query<{ id: string }>(sql, params);
  return r.rows[0]!.id;
}

/** Runs `attempt` in a transaction that is always rolled back; resolves to the database error. */
async function attempt(fn: () => Promise<unknown>): Promise<Error | null> {
  await c.query('BEGIN');
  try {
    await fn();
    await c.query('SET CONSTRAINTS ALL IMMEDIATE');
    return null;
  } catch (err) {
    return err as Error;
  } finally {
    await c.query('ROLLBACK');
  }
}

async function blocked(fn: () => Promise<unknown>, pattern: RegExp): Promise<void> {
  const err = await attempt(fn);
  expect(err, 'the database accepted an attempt that must be blocked').not.toBeNull();
  expect(err!.message).toMatch(pattern);
}

async function allowed(fn: () => Promise<unknown>): Promise<void> {
  const err = await attempt(fn);
  expect(err?.message ?? null).toBeNull();
}

beforeAll(async () => {
  db = await freshDatabase('nw_rules');
  c = new pg.Client({ connectionString: db.url });
  await c.connect();

  ids.org = await one('SELECT id FROM organizations LIMIT 1');
  ids.branch = await one(`INSERT INTO branches (organization_id, code, name, city) VALUES ($1,'BR-T','DUMMY','Coimbatore') RETURNING id`, [ids.org]);
  ids.center = await one(`INSERT INTO centers (branch_id, code, name) VALUES ($1,'C-T','DUMMY') RETURNING id`, [ids.branch]);
  ids.admin = await one(`INSERT INTO users (organization_id, full_name, phone, password_hash) VALUES ($1,'DUMMY Admin','9000000901','x') RETURNING id`, [ids.org]);
  ids.admin2 = await one(`INSERT INTO users (organization_id, full_name, phone, password_hash) VALUES ($1,'DUMMY Admin 2','9000000902','x') RETURNING id`, [ids.org]);
  ids.agent = await one(`INSERT INTO users (organization_id, full_name, phone, password_hash) VALUES ($1,'DUMMY Agent','9000000903','x') RETURNING id`, [ids.org]);
  await c.query(`INSERT INTO agent_profiles (user_id, agent_code, branch_id) VALUES ($1,'AG-T',$2)`, [ids.agent, ids.branch]);

  const file = (key: string, cls: string) =>
    one(`INSERT INTO files (storage_key, original_name, mime_type, size_bytes, sha256, classification) VALUES ($1,'dummy.jpg','image/jpeg',10,repeat('a',64),$2) RETURNING id`, [key, cls]);
  ids.identityFile = await file('k-identity', 'identity');
  ids.generalFile = await file('k-general', 'general');
  ids.evidenceFile = await file('k-evidence', 'financial');

  const customer = (code: string, mobile: string) =>
    one(`INSERT INTO customers (customer_code, organization_id, branch_id, center_id, full_name, date_of_birth, primary_mobile, created_by) VALUES ($1,$2,$3,$4,'DUMMY','1990-01-01',$5,$6) RETURNING id`, [code, ids.org, ids.branch, ids.center, mobile, ids.agent]);
  ids.cust1 = await customer('T-1', '9000000911');
  ids.cust2 = await customer('T-2', '9000000912');
  ids.cust3 = await customer('T-3', '9000000913');

  const group = (code: string) =>
    one(`INSERT INTO groups (group_code, name, branch_id, center_id, main_location, formed_on, created_by) VALUES ($1,'DUMMY',$2,$3,'DUMMY','2026-12-01',$4) RETURNING id`, [code, ids.branch, ids.center, ids.agent]);
  ids.group1 = await group('G-1');
  ids.group2 = await group('G-2');
  const member = (g: string, cu: string) => one(`INSERT INTO group_members (group_id, customer_id, joined_on) VALUES ($1,$2,'2026-12-01') RETURNING id`, [g, cu]);
  ids.member1 = await member(ids.group1, ids.cust1);
  ids.member2 = await member(ids.group1, ids.cust2);
  ids.memberOther = await member(ids.group2, ids.cust3);
  await c.query(`INSERT INTO group_leaders (group_id, group_member_id, effective_from, appointed_by) VALUES ($1,$2,'2026-12-01',$3)`, [ids.group1, ids.member1, ids.admin]);

  ids.product = await one(`INSERT INTO loan_products (organization_id, code, name, loan_type) VALUES ($1,'P-T','DUMMY','individual') RETURNING id`, [ids.org]);
  ids.app = await one(`INSERT INTO loan_applications (application_no, product_id, loan_type, branch_id, agent_id, requested_total, tenure_weeks, purpose, status) VALUES ('A-T',$1,'individual',$2,$3,10000.00,10,'DUMMY','approved') RETURNING id`, [ids.product, ids.branch, ids.agent]);
  ids.appMember = await one(`INSERT INTO application_members (application_id, customer_id, member_application_no, requested_amount, sanctioned_amount, member_status, cycle_type, tenure_weeks, purpose) VALUES ($1,$2,'A-T-1',10000.00,10000.00,'approved','first',10,'DUMMY purpose') RETURNING id`, [ids.app, ids.cust1]);
  ids.loan = await one(`INSERT INTO loans (loan_no, application_id, application_member_id, customer_id, branch_id, loan_type, sanctioned_amount, disbursed_amount, status, sanctioned_at, activated_at) VALUES ('L-T',$1,$2,$3,$4,'individual',10000.00,10000.00,'active',now(),now()) RETURNING id`, [ids.app, ids.appMember, ids.cust1, ids.branch]);
  ids.schedule = await one(`INSERT INTO repayment_schedules (loan_id, version_no, principal_total, interest_total, instalment_count, reason, engine_version, created_by) VALUES ($1,1,10000.00,0,1,'DUMMY','test',$2) RETURNING id`, [ids.loan, ids.admin]);
  ids.instalment = await one(`INSERT INTO repayment_instalments (schedule_id, loan_id, instalment_no, due_date, principal_due, interest_due) VALUES ($1,$2,1,'2027-01-04',10000.00,100.00) RETURNING id`, [ids.schedule, ids.loan]);

  // A correctly posted payment: payment, allocation and ledger credit in one transaction.
  await c.query('BEGIN');
  ids.payment = await one(`INSERT INTO payments (payment_no, client_uuid, loan_id, amount, payment_mode, collected_by, collected_at, status) VALUES ('PAY-1','11111111-1111-4111-8111-111111111111',$1,500.00,'cash',$2,now(),'posted') RETURNING id`, [ids.loan, ids.agent]);
  await c.query(`INSERT INTO payment_allocations (payment_id, instalment_id, component, amount) VALUES ($1,$2,'principal',500.00)`, [ids.payment, ids.instalment]);
  ids.ledgerRow = (await c.query(`INSERT INTO loan_ledger (loan_id, posting_id, entry_type, component, credit, value_date, payment_id, narration, posted_by) VALUES ($1,gen_random_uuid(),'payment','principal',500.00,'2027-01-04',$2,'DUMMY payment',$3) RETURNING id`, [ids.loan, ids.payment, ids.agent])).rows[0]!.id;
  await c.query('COMMIT');
}, 60_000);

afterAll(async () => {
  await c?.end();
  await db?.drop();
});

const insertPayment = (no: string, clientUuid: string, status = 'posted') =>
  c.query(`INSERT INTO payments (payment_no, client_uuid, loan_id, amount, payment_mode, collected_by, collected_at, status) VALUES ($1,$2,$3,200.00,'cash',$4,now(),$5) RETURNING id`, [no, clientUuid, ids.loan, ids.agent, status]);

const insertDisbursement = (no: string, status: string) =>
  c.query(`INSERT INTO disbursements (disbursement_no, loan_id, approved_amount, net_amount, payment_method, beneficiary_name, status, prepared_by, authorised_by, disbursed_on) VALUES ($1,$2,10000.00,10000.00,'cash','DUMMY',$3,$4,$5,'2027-01-01') RETURNING id`, [no, ids.loan, status, ids.admin, ids.admin2]);

/** Slice 6 (0005): a successful disbursement must also show its principal in the ledger. */
const postPrincipal = (disbursementId: string) =>
  c.query(`INSERT INTO loan_ledger (loan_id, posting_id, entry_type, component, debit, value_date, disbursement_id, narration, posted_by) VALUES ($1,gen_random_uuid(),'disbursement','principal',10000.00,'2027-01-01',$2,'DUMMY disbursement',$3) RETURNING id`, [ids.loan, disbursementId, ids.admin]);

describe('§24.6 rule tests: the database refuses each attempt', () => {
  it('1. mark disbursement successful with no transaction evidence', async () => {
    await blocked(() => insertDisbursement('D-1', 'successful'), /no matching successful transaction/);
    // Decision 0020: a success with no proof file is refused unless the row itself says without_proof.
    const bare = async (withoutProof: boolean) => {
      const d = (await insertDisbursement('D-0', 'processing')).rows[0].id;
      await c.query(`INSERT INTO disbursement_transactions (disbursement_id, attempt_no, amount, result, transaction_reference, without_proof, occurred_at, recorded_by) VALUES ($1,1,10000.00,'successful','D-0',$2,now(),$3)`, [d, withoutProof, ids.admin]);
    };
    await blocked(() => bare(false), /disbursement_transactions_proof_check/);
    await allowed(async () => {
      const d = (await insertDisbursement('D-1', 'processing')).rows[0].id;
      await c.query(`INSERT INTO disbursement_transactions (disbursement_id, attempt_no, amount, result, transaction_reference, evidence_file_id, occurred_at, recorded_by) VALUES ($1,1,10000.00,'successful','UTR-DUMMY-1',$2,now(),$3)`, [d, ids.evidenceFile, ids.admin]);
      await postPrincipal(d);
      await c.query(`UPDATE disbursements SET status = 'successful' WHERE id = $1`, [d]);
    });
  });

  it('2. posted payment with no allocation or ledger rows', async () => {
    await blocked(() => insertPayment('PAY-2', '22222222-2222-4222-8222-222222222222'), /out of balance/);
    // A UPI payment may wait for confirmation with no ledger effect (since 0006 a cash payment may not).
    await allowed(() => c.query(`INSERT INTO payments (payment_no, client_uuid, loan_id, amount, payment_mode, transaction_reference, collected_by, collected_at, status) VALUES ('PAY-2','22222222-2222-4222-8222-222222222222',$1,200.00,'upi','UPI-DUMMY-2',$2,now(),'pending_confirmation')`, [ids.loan, ids.agent]));
  });

  it('3. same device payment sent twice (client_uuid)', async () => {
    await blocked(async () => {
      await insertPayment('PAY-3a', '33333333-3333-4333-8333-333333333333', 'pending_confirmation');
      await insertPayment('PAY-3b', '33333333-3333-4333-8333-333333333333', 'pending_confirmation');
    }, /payments_client_uuid_key/);
  });

  it('4. edit the amount of a posted payment', async () => {
    await blocked(() => c.query('UPDATE payments SET amount = 1.00 WHERE id = $1', [ids.payment]), /only payment status may change/);
  });

  it('5. delete a payment', async () => {
    await blocked(() => c.query('DELETE FROM payments WHERE id = $1', [ids.payment]), /payments are never deleted/);
  });

  it('6. update a ledger row', async () => {
    await blocked(() => c.query(`UPDATE loan_ledger SET credit = 1.00 WHERE id = $1`, [ids.ledgerRow]), /loan_ledger is append-only; UPDATE is not allowed/);
  });

  it('7. delete a ledger row', async () => {
    await blocked(() => c.query('DELETE FROM loan_ledger WHERE id = $1', [ids.ledgerRow]), /loan_ledger is append-only; DELETE is not allowed/);
  });

  it('8. demand interest twice for one instalment', async () => {
    const demand = () => c.query(`INSERT INTO loan_ledger (loan_id, posting_id, entry_type, component, debit, value_date, instalment_id, narration, posted_by) VALUES ($1,gen_random_uuid(),'interest_demand','interest',100.00,'2027-01-04',$2,'DUMMY interest',$3)`, [ids.loan, ids.instalment, ids.admin]);
    await blocked(async () => { await demand(); await demand(); }, /ux_interest_demand/);
    await allowed(demand);
  });

  it('9. requester approves own payment reversal', async () => {
    const reversal = (decider: string) => c.query(`INSERT INTO payment_reversals (payment_id, reason, status, requested_by, decided_by, decided_at) VALUES ($1,'DUMMY wrong amount','approved',$2,$3,now())`, [ids.payment, ids.agent, decider]);
    await blocked(() => reversal(ids.agent!), /payment_reversals_check1/);
    await allowed(() => reversal(ids.admin!));
  });

  it('10. mark payment reversed without reversing ledger', async () => {
    await blocked(() => c.query(`UPDATE payments SET status = 'reversed' WHERE id = $1`, [ids.payment]), /out of balance: status reversed/);
    await allowed(async () => {
      // Since 0006 a reversal also needs an approved request, decided by someone else.
      await c.query(`INSERT INTO payment_reversals (payment_id, reason, status, requested_by, decided_by, decided_at) VALUES ($1,'DUMMY wrong amount','approved',$2,$3,now())`, [ids.payment, ids.agent, ids.admin]);
      await c.query(`UPDATE payments SET status = 'reversed' WHERE id = $1`, [ids.payment]);
      const alloc = await c.query<{ id: string }>('SELECT id FROM payment_allocations WHERE payment_id = $1', [ids.payment]);
      await c.query(`INSERT INTO payment_allocations (payment_id, instalment_id, component, amount, reverses_allocation_id) VALUES ($1,$2,'principal',-500.00,$3)`, [ids.payment, ids.instalment, alloc.rows[0]!.id]);
      await c.query(`INSERT INTO loan_ledger (loan_id, posting_id, entry_type, component, debit, value_date, payment_id, reverses_entry_id, narration, posted_by) VALUES ($1,gen_random_uuid(),'payment_reversal','principal',500.00,'2027-01-05',$2,$3,'DUMMY reversal',$4)`, [ids.loan, ids.payment, ids.ledgerRow, ids.admin]);
    });
  });

  it('11. second live disbursement for one loan', async () => {
    await blocked(async () => { await insertDisbursement('D-11a', 'pending'); await insertDisbursement('D-11b', 'pending'); }, /ux_disbursement_live/);
  });

  it('12. second active group leader', async () => {
    await blocked(() => c.query(`INSERT INTO group_leaders (group_id, group_member_id, effective_from, appointed_by) VALUES ($1,$2,'2026-12-02',$3)`, [ids.group1, ids.member2, ids.admin]), /ux_group_leader_active/);
    await allowed(async () => {
      await c.query(`UPDATE group_leaders SET effective_to = '2026-12-02' WHERE group_id = $1 AND effective_to IS NULL`, [ids.group1]);
      await c.query(`INSERT INTO group_leaders (group_id, group_member_id, effective_from, appointed_by) VALUES ($1,$2,'2026-12-02',$3)`, [ids.group1, ids.member2, ids.admin]);
    });
  });

  it('13. leader who is not a member of that group', async () => {
    await blocked(() => c.query(`INSERT INTO group_leaders (group_id, group_member_id, effective_from, appointed_by) VALUES ($1,$2,'2026-12-01',$3)`, [ids.group2, ids.member1, ids.admin]), /group_leaders_group_member_id_group_id_fkey/);
    await allowed(() => c.query(`INSERT INTO group_leaders (group_id, group_member_id, effective_from, appointed_by) VALUES ($1,$2,'2026-12-01',$3)`, [ids.group2, ids.memberOther, ids.admin]));
  });

  it('14. store a full Aadhaar number', async () => {
    const ident = (masked: string, enc: string | null) => c.query(`INSERT INTO customer_identifiers (customer_id, id_type, masked_value, value_enc) VALUES ($1,'aadhaar',$2,$3)`, [ids.cust1, masked, enc]);
    await blocked(() => ident('234123412346', null), /customer_identifiers_check/);
    await blocked(() => ident('XXXXXXXX2346', '\\x0102'), /customer_identifiers_check/);
    await allowed(() => ident('XXXXXXXX2346', null));
  });

  it('15. store an unmasked Aadhaar image record', async () => {
    const doc = (masked: boolean) => c.query(`INSERT INTO customer_documents (customer_id, document_type, file_id, is_masked, uploaded_by) VALUES ($1,'aadhaar_front',$2,$3,$4)`, [ids.cust1, ids.identityFile, masked, ids.agent]);
    await blocked(() => doc(false), /customer_documents_check/);
    await allowed(() => doc(true));
  });

  it('16. start verification without consent', async () => {
    await blocked(() => c.query(`INSERT INTO verifications (customer_id, verification_type, status) VALUES ($1,'pan','processing')`, [ids.cust1]), /verifications_check/);
    await allowed(async () => {
      const consent = await one(`INSERT INTO consent_records (customer_id, purpose, notice_version, language, method, captured_by) VALUES ($1,'pan_verification','DUMMY-v1','ta','signature',$2) RETURNING id`, [ids.cust1, ids.agent]);
      await c.query(`INSERT INTO verifications (customer_id, verification_type, status, consent_id) VALUES ($1,'pan','processing',$2)`, [ids.cust1, consent]);
    });
  });

  it('17. store GPS without consent', async () => {
    await blocked(() => c.query(`INSERT INTO customer_addresses (customer_id, city, pin_code, latitude, longitude) VALUES ($1,'Coimbatore','641001',11.0168,76.9558)`, [ids.cust1]), /customer_addresses_check/);
    await allowed(() => c.query(`INSERT INTO customer_addresses (customer_id, city, pin_code) VALUES ($1,'Coimbatore','641001')`, [ids.cust1]));
  });

  it('18. approve an interest policy with no approver or start date (a signed document is optional, decision 0016)', async () => {
    const policy = (by: string | null, from: string | null, file: string | null) => c.query(`INSERT INTO interest_policies (code, version, method, annual_rate_pct, periods_per_year, processing_fee_type, allocation_order, rounding_unit, rounding_mode, holiday_rule, status, approved_by, effective_from, approval_document_file_id, created_by) VALUES ('DUMMY',1,'flat',0,52,'none','{interest,principal}',1.00,'half_up','no_shift','approved',$1,$2,$3,$4)`, [by, from, file, ids.admin]);
    await blocked(() => policy(null, '2027-01-01', null), /interest_policies_approved_check/);
    await blocked(() => policy(ids.admin!, null, null), /interest_policies_approved_check/);
    await allowed(() => policy(ids.admin!, '2027-01-01', null));
    await allowed(() => policy(ids.admin!, '2027-01-01', ids.evidenceFile!));
  });

  it('19. activate the Tamil undertaking without confirmed text', async () => {
    const tpl = (confirmedBy: string | null) => c.query(`INSERT INTO document_templates (code, version, name, language, html_body, field_schema, page_setup, status, approved_by, approved_at, source_file_id, legal_text_confirmed_by, created_by) VALUES ('TAMIL_UNDERTAKING',1,'DUMMY','ta','<p>PENDING</p>','{}','{}','active',$1,now(),$2,$3,$1)`, [ids.admin, ids.generalFile, confirmedBy]);
    await blocked(() => tpl(null), /document_templates_check1/);
    await allowed(() => tpl('DUMMY signatory'));
  });

  it('20. reject an application with no reason', async () => {
    await blocked(() => c.query(`INSERT INTO approvals (application_id, decision, decided_by, decided_at) VALUES ($1,'rejected',$2,now())`, [ids.app, ids.admin]), /approvals_check2/);
    await blocked(() => c.query(`INSERT INTO approval_history (application_id, action, actor_id) VALUES ($1,'rejected',$2)`, [ids.app, ids.admin]), /approval_history_check/);
    await allowed(() => c.query(`INSERT INTO approvals (application_id, decision, decided_by, decided_at, remarks) VALUES ($1,'rejected',$2,now(),'DUMMY reason')`, [ids.app, ids.admin]));
  });

  it('21. copy an identity document to Google Drive', async () => {
    await blocked(() => c.query(`INSERT INTO file_replicas (file_id) VALUES ($1)`, [ids.identityFile]), /not cleared for Google Drive/);
  });

  it('22. mark an identity document as allowed on Google Drive', async () => {
    await blocked(() => c.query(`UPDATE files SET drive_allowed = true WHERE id = $1`, [ids.identityFile]), /files_check/);
    await allowed(async () => {
      await c.query(`UPDATE files SET drive_allowed = true WHERE id = $1`, [ids.generalFile]);
      await c.query(`INSERT INTO file_replicas (file_id) VALUES ($1)`, [ids.generalFile]);
    });
  });
});

describe('limited application user (migration 0002, §34.3)', () => {
  // SET LOCAL lasts only until the enclosing transaction (opened by attempt()) rolls back.
  const asApp = async (sql: string, params: unknown[] = []) => {
    await c.query('SET LOCAL ROLE newwin_app');
    return c.query(sql, params);
  };
  it('cannot update or delete append-only tables even before the triggers run', async () => {
    for (const sql of ['UPDATE audit_logs SET reason = $1', 'DELETE FROM loan_ledger WHERE id = $1::bigint', 'UPDATE approval_history SET reason = $1']) {
      const err = await attempt(() => asApp(sql, ['1']));
      expect(err?.message).toMatch(/permission denied/);
    }
  });
  it('cannot delete business rows', async () => {
    const err = await attempt(() => asApp('DELETE FROM customers WHERE id = $1', [ids.cust3]));
    expect(err?.message).toMatch(/permission denied/);
  });
  it('can insert into the audit log and read customers', async () => {
    await allowed(() => asApp(`INSERT INTO audit_logs (action, entity_type, entity_id) VALUES ('test','test','1')`));
    const err = await attempt(() => asApp('SELECT count(*) FROM customers'));
    expect(err).toBeNull();
  });
});

describe('schema shape', () => {
  it('has the 71 tables of §24.3, plus application_correction_items (0004), the two reconciliation tables (0005) and payment_confirmations (0006), the two report export tables (0007), walk_ins and walk_in_documents (0010), expense_categories and expenses (0012), attendance_days and attendance_rules (0019), the ID cards, statements, paid checks, house pins, co-borrowers and branch moves (0020), center leaders, the two GRT tables and the unfinished sales forms (0022), the decisions, repeating expenses and skipped months of expenses (0026), the five salary tables (0024), the savings tables (0025), and the views', async () => {
    const t = await c.query(`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'`);
    const v = await c.query(`SELECT count(*)::int AS n FROM information_schema.views WHERE table_schema='public'`);
    expect(t.rows[0].n).toBe(105);
    expect(v.rows[0].n).toBe(11);
    const added = await c.query(`SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='application_correction_items'`);
    expect(added.rowCount).toBe(1);
  });
});

describe('Slice 5 rules (migration 0004): the database refuses each attempt', () => {
  const consent = (customer: string, purpose: string, extra = '') =>
    one(`INSERT INTO consent_records (customer_id, purpose, notice_version, language, method, captured_by${extra ? ', withdrawn_at, withdrawal_reason' : ''}) VALUES ($1,$2,'DUMMY-v1','ta','signature',$3${extra ? ", now(), 'DUMMY'" : ''}) RETURNING id`, [customer, purpose, ids.agent]);
  const start = (customer: string, type: string, consentId: string, status = 'processing') =>
    c.query(`INSERT INTO verifications (customer_id, verification_type, status, consent_id) VALUES ($1,$2,$3,$4) RETURNING id`, [customer, type, status, consentId]);

  it('S5-1. start a PAN check with consent for another purpose', async () => {
    await blocked(async () => start(ids.cust2!, 'pan', await consent(ids.cust2!, 'credit_bureau')), /needs pan_verification consent/);
    await allowed(async () => start(ids.cust2!, 'pan', await consent(ids.cust2!, 'pan_verification')));
  });

  it('S5-2. start a check with a withdrawn consent', async () => {
    await blocked(async () => start(ids.cust2!, 'pan', await consent(ids.cust2!, 'pan_verification', 'withdrawn')), /withdrawn or expired/);
  });

  it("S5-3. start a check with another customer's consent", async () => {
    await blocked(async () => start(ids.cust2!, 'pan', await consent(ids.cust3!, 'pan_verification')), /belongs to another person/);
  });

  it('S5-4. restart a failed check after the consent was withdrawn', async () => {
    await blocked(async () => {
      const cid = await consent(ids.cust2!, 'pan_verification');
      const v = (await start(ids.cust2!, 'pan', cid, 'failed')).rows[0]!.id;
      await c.query(`UPDATE consent_records SET withdrawn_at = now(), withdrawal_reason = 'DUMMY' WHERE id = $1`, [cid]);
      await c.query(`UPDATE verifications SET status = 'processing' WHERE id = $1`, [v]);
    }, /withdrawn or expired/);
    // A result decided after withdrawal is not undone: manual review to verified still works.
    await allowed(async () => {
      const cid = await consent(ids.cust2!, 'pan_verification');
      const v = (await start(ids.cust2!, 'pan', cid, 'manual_review')).rows[0]!.id;
      await c.query(`UPDATE consent_records SET withdrawn_at = now(), withdrawal_reason = 'DUMMY' WHERE id = $1`, [cid]);
      await c.query(`UPDATE verifications SET status = 'verified' WHERE id = $1`, [v]);
    });
  });

  it('S5-5. two open checks of one type for one customer', async () => {
    await blocked(async () => {
      const cid = await consent(ids.cust2!, 'pan_verification');
      await start(ids.cust2!, 'pan', cid);
      await start(ids.cust2!, 'pan', cid);
    }, /ux_verification_open/);
  });

  it('S5-6. correction item for a member of another application', async () => {
    const otherApp = () => one(`INSERT INTO loan_applications (application_no, product_id, loan_type, branch_id, agent_id, requested_total, tenure_weeks, purpose) VALUES ('A-T2',$1,'individual',$2,$3,10000.00,10,'DUMMY') RETURNING id`, [ids.product, ids.branch, ids.agent]);
    await blocked(async () => c.query(`INSERT INTO application_correction_items (application_id, application_member_id, field, requested_by) VALUES ($1,$2,'address',$3)`, [await otherApp(), ids.appMember, ids.admin]), /violates foreign key constraint "application_correction_items_application_member_id/);
    await allowed(() => c.query(`INSERT INTO application_correction_items (application_id, application_member_id, field, requested_by) VALUES ($1,$2,'address',$3)`, [ids.app, ids.appMember, ids.admin]));
  });
});

describe('Slice 6 rules (migration 0005): the database refuses each attempt', () => {
  const policy = (code: string, status: string) =>
    one(`INSERT INTO interest_policies (code, version, method, annual_rate_pct, periods_per_year, processing_fee_type, allocation_order, rounding_unit, rounding_mode, holiday_rule, status, approved_by, effective_from, approval_document_file_id, created_by) VALUES ($1,1,'flat',12,52,'none','{interest,principal}',1.00,'half_up','no_shift',$2,$3,'2027-01-01',$4,$3) RETURNING id`, [code, status, ids.admin, ids.evidenceFile]);

  it('S6-1. edit the rate of an approved interest policy', async () => {
    await blocked(async () => c.query(`UPDATE interest_policies SET annual_rate_pct = 24 WHERE id = $1`, [await policy('S6-A', 'approved')]), /is approved; draft a new version instead/);
    await blocked(async () => c.query(`DELETE FROM interest_policies WHERE id = $1`, [await policy('S6-B', 'approved')]), /never deleted/);
    // Retiring an approved version, unchanged otherwise, is allowed; a draft can still be edited.
    await allowed(async () => c.query(`UPDATE interest_policies SET status = 'retired' WHERE id = $1`, [await policy('S6-C', 'approved')]));
    await allowed(async () => {
      const d = await one(`INSERT INTO interest_policies (code, version, method, annual_rate_pct, periods_per_year, processing_fee_type, allocation_order, rounding_unit, rounding_mode, holiday_rule, created_by) VALUES ('S6-D',1,'flat',12,52,'none','{interest,principal}',1.00,'half_up','no_shift',$1) RETURNING id`, [ids.admin]);
      await c.query(`UPDATE interest_policies SET annual_rate_pct = 10 WHERE id = $1`, [d]);
    });
  });

  it('S6-2. mark a disbursement successful with evidence but no principal in the ledger', async () => {
    const withEvidence = async () => {
      const d = (await insertDisbursement('D-S6', 'processing')).rows[0].id as string;
      await c.query(`INSERT INTO disbursement_transactions (disbursement_id, attempt_no, amount, result, transaction_reference, evidence_file_id, occurred_at, recorded_by) VALUES ($1,1,10000.00,'successful','UTR-DUMMY-S6',$2,now(),$3)`, [d, ids.evidenceFile, ids.admin]);
      return d;
    };
    await blocked(async () => c.query(`UPDATE disbursements SET status = 'successful' WHERE id = $1`, [await withEvidence()]), /the ledger shows principal 0/);
    await allowed(async () => {
      const d = await withEvidence();
      await postPrincipal(d);
      await c.query(`UPDATE disbursements SET status = 'successful' WHERE id = $1`, [d]);
    });
  });

  it('S6-3. mark a disbursement reversed without reversing its principal', async () => {
    const successful = async () => {
      const d = (await insertDisbursement('D-S6R', 'processing')).rows[0].id as string;
      await c.query(`INSERT INTO disbursement_transactions (disbursement_id, attempt_no, amount, result, transaction_reference, evidence_file_id, occurred_at, recorded_by) VALUES ($1,1,10000.00,'successful','UTR-DUMMY-S6R',$2,now(),$3)`, [d, ids.evidenceFile, ids.admin]);
      const row = (await postPrincipal(d)).rows[0].id as string;
      await c.query(`UPDATE disbursements SET status = 'successful' WHERE id = $1`, [d]);
      return { d, row };
    };
    await blocked(async () => {
      const { d } = await successful();
      await c.query(`UPDATE disbursements SET status = 'reversed' WHERE id = $1`, [d]);
    }, /is reversed but its principal is not reversed/);
    await allowed(async () => {
      const { d, row } = await successful();
      await c.query(`INSERT INTO loan_ledger (loan_id, posting_id, entry_type, component, credit, value_date, disbursement_id, reverses_entry_id, narration, posted_by) VALUES ($1,gen_random_uuid(),'disbursement_reversal','principal',10000.00,'2027-01-02',$2,$3,'DUMMY reversal',$4)`, [ids.loan, d, row, ids.admin]);
      await c.query(`UPDATE disbursements SET status = 'reversed' WHERE id = $1`, [d]);
    });
  });

  it('S6-4. change or delete a reconciliation result', async () => {
    const run = () => one(`INSERT INTO reconciliation_runs (run_date, checks, loans_checked, finding_count, started_at, finished_at, triggered_by) VALUES ('2027-01-05','{1}',1,1,now(),now(),'manual') RETURNING id`);
    await blocked(async () => c.query(`UPDATE reconciliation_runs SET finding_count = 0 WHERE id = $1`, [await run()]), /reconciliation_runs is append-only/);
    await blocked(async () => {
      const r = await run();
      await c.query(`INSERT INTO reconciliation_findings (run_id, check_code, loan_id, detail) VALUES ($1,'ledger_principal',$2,'DUMMY')`, [r, ids.loan]);
      await c.query(`DELETE FROM reconciliation_findings WHERE run_id = $1`, [r]);
    }, /reconciliation_findings is append-only/);
  });
});

describe('Slice 7 rules (migration 0006): the database refuses each attempt', () => {
  /** A posted cash payment of 200.00 on instalment 1, balanced, with its receipt. */
  const postedCash = async (n: string) => {
    const p = await one(`INSERT INTO payments (payment_no, client_uuid, loan_id, amount, payment_mode, collected_by, collected_at, status) VALUES ($1,gen_random_uuid(),$2,200.00,'cash',$3,now(),'posted') RETURNING id`, [`PAY-S7-${n}`, ids.loan, ids.agent]);
    const a = await one(`INSERT INTO payment_allocations (payment_id, instalment_id, component, amount) VALUES ($1,$2,'principal',200.00) RETURNING id`, [p, ids.instalment]);
    const l = await one(`INSERT INTO loan_ledger (loan_id, posting_id, entry_type, component, credit, value_date, payment_id, instalment_id, narration, posted_by) VALUES ($1,gen_random_uuid(),'payment','principal',200.00,'2027-01-04',$2,$3,'DUMMY payment',$4) RETURNING id`, [ids.loan, p, ids.instalment, ids.agent]);
    const r = await one(`INSERT INTO collection_receipts (receipt_no, payment_id, outstanding_after) VALUES ($1,$2,9800.00) RETURNING id`, [`NWR-S7-${n}`, p]);
    return { p, a, l, r };
  };
  const mirror = async (x: { p: string; a: string; l: string }) => {
    await c.query(`INSERT INTO payment_allocations (payment_id, instalment_id, component, amount, reverses_allocation_id) VALUES ($1,$2,'principal',-200.00,$3)`, [x.p, ids.instalment, x.a]);
    await c.query(`INSERT INTO loan_ledger (loan_id, posting_id, entry_type, component, debit, value_date, payment_id, instalment_id, reverses_entry_id, narration, posted_by) VALUES ($1,gen_random_uuid(),'payment_reversal','principal',200.00,'2027-01-05',$2,$3,$4,'DUMMY reversal',$5)`, [ids.loan, x.p, ids.instalment, x.l, ids.admin]);
  };
  const upi = (n: string) =>
    one(`INSERT INTO payments (payment_no, client_uuid, loan_id, amount, payment_mode, transaction_reference, collected_by, collected_at, status) VALUES ($1,gen_random_uuid(),$2,200.00,'upi',$3,$4,now(),'pending_confirmation') RETURNING id`, [`PAY-S7-${n}`, ids.loan, `UPI-S7-${n}`, ids.agent]);

  it('S7-1. reverse a payment with no approved reversal request', async () => {
    await blocked(async () => {
      const x = await postedCash('1a');
      await mirror(x);
      await c.query(`UPDATE payments SET status = 'reversed' WHERE id = $1`, [x.p]);
    }, /reversed without an approved reversal request/);
    await blocked(async () => {
      const x = await postedCash('1b');
      await c.query(`INSERT INTO payment_reversals (payment_id, reason, requested_by) VALUES ($1,'DUMMY',$2)`, [x.p, ids.agent]);
      await mirror(x);
      await c.query(`UPDATE payments SET status = 'reversed' WHERE id = $1`, [x.p]);
    }, /reversed without an approved reversal request/);
    await allowed(async () => {
      const x = await postedCash('1c');
      const r = await one(`INSERT INTO payment_reversals (payment_id, reason, requested_by) VALUES ($1,'DUMMY',$2) RETURNING id`, [x.p, ids.agent]);
      await c.query(`UPDATE payment_reversals SET status = 'approved', decided_by = $2, decided_at = now() WHERE id = $1`, [r, ids.admin]);
      await mirror(x);
      await c.query(`UPDATE payments SET status = 'reversed' WHERE id = $1`, [x.p]);
    });
  });

  it('S7-2. post or reject a UPI payment without an admin confirmation; cash waiting for confirmation', async () => {
    await blocked(async () => c.query(`UPDATE payments SET status = 'rejected' WHERE id = $1`, [await upi('2a')]), /without an admin confirmation/);
    await blocked(() => insertPayment('PAY-S7-2b', '27272727-2727-4727-8727-272727272727', 'pending_confirmation'), /cash payment PAY-S7-2b cannot be pending_confirmation/);
    await allowed(async () => {
      const p = await upi('2c');
      await c.query(`INSERT INTO payment_confirmations (payment_id, decision, remarks, decided_by) VALUES ($1,'rejected','DUMMY not on statement',$2)`, [p, ids.admin]);
      await c.query(`UPDATE payments SET status = 'rejected' WHERE id = $1`, [p]);
    });
  });

  it('S7-3. change a decided reversal request, or delete one', async () => {
    const decided = async (n: string) => {
      const x = await postedCash(n);
      return one(`INSERT INTO payment_reversals (payment_id, reason, status, requested_by, decided_by, decided_at) VALUES ($1,'DUMMY','rejected',$2,$3,now()) RETURNING id`, [x.p, ids.agent, ids.admin]);
    };
    await blocked(async () => c.query(`UPDATE payment_reversals SET status = 'approved' WHERE id = $1`, [await decided('3a')]), /already rejected/);
    await blocked(async () => c.query(`DELETE FROM payment_reversals WHERE id = $1`, [await decided('3b')]), /never deleted/);
    await blocked(async () => {
      const x = await postedCash('3c');
      const r = await one(`INSERT INTO payment_reversals (payment_id, reason, requested_by) VALUES ($1,'DUMMY',$2) RETURNING id`, [x.p, ids.agent]);
      await c.query(`UPDATE payment_reversals SET reason = 'DUMMY changed' WHERE id = $1`, [r]);
    }, /only the decision of a reversal request may be recorded/);
  });

  it('S7-4. change a receipt amount, void it twice, or delete it', async () => {
    await blocked(async () => c.query(`UPDATE collection_receipts SET outstanding_after = 0 WHERE id = $1`, [(await postedCash('4a')).r]), /cannot be changed/);
    await blocked(async () => {
      const { r } = await postedCash('4b');
      await c.query(`UPDATE collection_receipts SET voided_at = now(), void_reason = 'DUMMY' WHERE id = $1`, [r]);
      await c.query(`UPDATE collection_receipts SET voided_at = now(), void_reason = 'DUMMY again' WHERE id = $1`, [r]);
    }, /already void/);
    await blocked(async () => c.query(`UPDATE collection_receipts SET voided_at = now() WHERE id = $1`, [(await postedCash('4c')).r]), /needs a reason/);
    await blocked(async () => c.query(`DELETE FROM collection_receipts WHERE id = $1`, [(await postedCash('4d')).r]), /never deleted/);
    await allowed(async () => c.query(`UPDATE collection_receipts SET voided_at = now(), void_reason = 'DUMMY reversed' WHERE id = $1`, [(await postedCash('4e')).r]));
  });

  it('S7-5. edit or delete a follow-up or a payment confirmation', async () => {
    const f = () => one(`INSERT INTO followups (loan_id, agent_id, channel, contacted_at, outcome, notes) VALUES ($1,$2,'meeting',now(),'not_available','DUMMY') RETURNING id`, [ids.loan, ids.agent]);
    await blocked(async () => c.query(`UPDATE followups SET notes = 'DUMMY changed' WHERE id = $1`, [await f()]), /followups is append-only/);
    await blocked(async () => c.query(`DELETE FROM followups WHERE id = $1`, [await f()]), /followups is append-only/);
    await blocked(async () => {
      const p = await upi('5a');
      const k = await one(`INSERT INTO payment_confirmations (payment_id, decision, decided_by) VALUES ($1,'rejected',$2) RETURNING id`, [p, ids.admin]);
      await c.query(`UPDATE payment_confirmations SET decision = 'posted' WHERE id = $1`, [k]);
    }, /payment_confirmations is append-only/);
  });
});

describe('Slice 8 rules (migration 0007): the database refuses each attempt', () => {
  const exp = () => one(`INSERT INTO report_exports (report_code, format, final, filters, requested_by) VALUES ('daily_collection','xlsx',true,'{}',$1) RETURNING id`, [ids.admin]);

  it('S8-1. change or delete a report export, or its result', async () => {
    await blocked(async () => c.query(`UPDATE report_exports SET final = false WHERE id = $1`, [await exp()]), /report_exports is append-only/);
    await blocked(async () => c.query(`DELETE FROM report_exports WHERE id = $1`, [await exp()]), /report_exports is append-only/);
    await blocked(async () => {
      const e = await exp();
      await c.query(`INSERT INTO report_export_results (export_id, status, error_message) VALUES ($1,'failed','DUMMY')`, [e]);
      await c.query(`UPDATE report_export_results SET status = 'ready' WHERE export_id = $1`, [e]);
    }, /report_export_results is append-only/);
  });

  it('S8-2. a ready result without its file, or a second result for one export', async () => {
    await blocked(async () => c.query(`INSERT INTO report_export_results (export_id, status, row_count) VALUES ($1,'ready',3)`, [await exp()]), /check constraint/);
    await blocked(async () => {
      const e = await exp();
      await c.query(`INSERT INTO report_export_results (export_id, status, error_message) VALUES ($1,'failed','DUMMY')`, [e]);
      await c.query(`INSERT INTO report_export_results (export_id, status, error_message) VALUES ($1,'failed','DUMMY again')`, [e]);
    }, /duplicate key/);
    await blocked(async () => c.query(`INSERT INTO report_exports (report_code, format, final, filters, requested_by) VALUES ('cash_book','pdf',true,'{}',$1)`, [ids.admin]), /check constraint/);
  });
});

describe('Slice 9 rules (migration 0008): the database refuses each attempt', () => {
  const doc = async (n: string) => {
    const t = await one(`INSERT INTO document_templates (code, version, name, language, html_body, field_schema, page_setup, status, created_by) VALUES ('CLOSURE_CERTIFICATE',$1,'DUMMY','en','<p>DUMMY</p>','{}','{}','draft',$2) RETURNING id`, [100 + Number(n), ids.admin]);
    return one(`INSERT INTO generated_documents (document_no, template_id, loan_id, data_snapshot, generated_by) VALUES ($1,$2,$3,'{}',$4) RETURNING id`, [`DUMMY-S9-${n}`, t, ids.loan, ids.admin]);
  };

  it('S9-1. void a document without a reason or a person, or make a voided one valid again', async () => {
    await blocked(async () => c.query(`UPDATE generated_documents SET voided_at = now() WHERE id = $1`, [await doc('1')]), /ck_gendoc_void/);
    await blocked(async () => {
      const d = await doc('2');
      await c.query(`UPDATE generated_documents SET voided_at = now(), voided_by = $2, void_reason = 'DUMMY reopened' WHERE id = $1`, [d, ids.admin]);
      await c.query(`UPDATE generated_documents SET voided_at = NULL, voided_by = NULL, void_reason = NULL WHERE id = $1`, [d]);
    }, /a voided document stays void/);
    await allowed(async () => c.query(`UPDATE generated_documents SET voided_at = now(), voided_by = $2, void_reason = 'DUMMY reopened' WHERE id = $1`, [await doc('3'), ids.admin]));
  });

  it('S9-2. the backup user reads no customer data and writes nothing; it may replicate', async () => {
    const r = await c.query(`SELECT rolreplication, rolsuper,
        has_table_privilege('newwin_backup', 'customers', 'SELECT') AS customers,
        has_table_privilege('newwin_backup', 'loan_ledger', 'SELECT') AS ledger,
        has_table_privilege('newwin_backup', 'files', 'INSERT') AS files_insert,
        has_column_privilege('newwin_backup', 'files', 'storage_key', 'SELECT') AS storage_key,
        has_column_privilege('newwin_backup', 'files', 'original_name', 'SELECT') AS original_name,
        has_function_privilege('newwin_backup', 'pg_ls_archive_statusdir()', 'EXECUTE') AS archive_status,
        has_function_privilege('newwin_backup', 'pg_ls_dir(text)', 'EXECUTE') AS ls_dir
      FROM pg_roles WHERE rolname = 'newwin_backup'`);
    expect(r.rows[0]).toEqual({ rolreplication: true, rolsuper: false, customers: false, ledger: false, files_insert: false, storage_key: true, original_name: false, archive_status: true, ls_dir: false });
  });
});

describe('Walk-in rules (migration 0010): the database refuses each attempt', () => {
  const walkIn = () =>
    one(`INSERT INTO walk_ins (walk_in_code, organization_id, branch_id, center_id, full_name, date_of_birth, primary_mobile, created_by)
         VALUES ('NWW-T' || floor(random()*1e9)::text, $1, $2, $3, 'DUMMY Walk In', '1990-01-01', '9876500000', $4) RETURNING id`, [ids.org, ids.branch, ids.center, ids.agent]);

  it('W-1. MFA columns are gone', async () => {
    const r = await c.query(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema='public' AND column_name LIKE 'mfa%'`);
    expect(r.rows[0].n).toBe(0);
  });

  it('W-2. a consent or a check must belong to a customer or a walk-in', async () => {
    await blocked(() => c.query(`INSERT INTO consent_records (purpose, notice_version, language, method, captured_by) VALUES ('aadhaar_verification','DUMMY-v1','ta','in_app',$1)`, [ids.agent]), /consent_has_subject/);
    await blocked(() => c.query(`INSERT INTO verifications (verification_type) VALUES ('aadhaar')`), /verification_has_subject/);
  });

  it("W-3. a walk-in check cannot use another walk-in's consent", async () => {
    const a = await walkIn();
    const b = await walkIn();
    const consentB = await one(`INSERT INTO consent_records (walk_in_id, purpose, notice_version, language, method, captured_by) VALUES ($1,'aadhaar_verification','DUMMY-v1','ta','in_app',$2) RETURNING id`, [b, ids.agent]);
    await blocked(() => c.query(`INSERT INTO verifications (walk_in_id, verification_type, status, consent_id) VALUES ($1,'aadhaar','manual_review',$2)`, [a, consentB]), /belongs to another person/);
    await allowed(() => c.query(`INSERT INTO verifications (walk_in_id, verification_type, status, consent_id) VALUES ($1,'aadhaar','manual_review',$2)`, [b, consentB]));
  });

  it('W-4. a walk-in becomes a customer only with a verified Aadhaar check', async () => {
    const w = await walkIn();
    await blocked(() => c.query(`UPDATE walk_ins SET status='converted', customer_id=$2 WHERE id=$1`, [w, ids.cust2]), /no verified Aadhaar check/);
  });

  it('W-5. walk-in Aadhaar images must be flagged masked', async () => {
    const w = await walkIn();
    const f = await one(`INSERT INTO files (storage_key, original_name, mime_type, size_bytes, sha256, classification, uploaded_by) VALUES ('t/w5','x.jpg','image/jpeg',1,repeat('a',64),'identity',$1) RETURNING id`, [ids.agent]);
    await blocked(() => c.query(`INSERT INTO walk_in_documents (walk_in_id, document_type, file_id, is_masked, uploaded_by) VALUES ($1,'aadhaar_front',$2,false,$3)`, [w, f, ids.agent]), /walk_in_documents_is_masked_check/);
  });
});

describe('C-31 salary rules (migration 0024): the database refuses each attempt', () => {
  const by = () => ids.admin ?? ids.agent;
  const pay = (over: Record<string, unknown> = {}) => {
    const v = { month: '2026-11-01', user_id: by(), staff_code: 'DUMMY', full_name: 'DUMMY', role_name: 'DUMMY', days_in_month: 30, paid_days: 28.5, leave_days: 0, absent_days: 1.5, monthly_salary: '18250', salary: '17338', allowances: '1000', correction: '0', advance: '2000', deductions: '250', pf: '0', esi: '0', professional_tax: '0', net_pay: '16088', ...over };
    return one(`INSERT INTO salary_lines (${Object.keys(v).join(',')}) VALUES (${Object.keys(v).map((_k, i) => `$${i + 1}`).join(',')}) RETURNING id`, Object.values(v));
  };
  it('a pay slip that does not add up, a month paid twice, and any later edit', async () => {
    await blocked(() => pay(), /salary_lines_month_fkey/);
    await c.query(`INSERT INTO salary_months (month, paid_on, mode, branch_id, company_name, paid_by) VALUES ('2026-11-01','2026-12-01','bank',$1,'DUMMY',$2)`, [ids.branch, by()]);
    await blocked(() => pay({ salary: '17337', net_pay: '16087' }), /salary_for_paid_days/);
    await blocked(() => pay({ net_pay: '16089' }), /net_pay_adds_up/);
    await blocked(() => pay({ advance: '20000', net_pay: '-1912' }), /net_pay_check/);
    const id = await pay();
    await blocked(() => pay(), /salary_lines_month_user_id_key/);
    await blocked(() => c.query(`INSERT INTO salary_months (month, paid_on, mode, branch_id, company_name, paid_by) VALUES ('2026-11-01','2026-12-01','bank',$1,'DUMMY',$2)`, [ids.branch, by()]), /salary_months_pkey/);
    await blocked(() => c.query('UPDATE salary_lines SET net_pay = 1 WHERE id = $1', [id]), /salary_lines is append-only/);
    await blocked(() => c.query('DELETE FROM salary_months'), /salary_months is append-only/);
  });
});

describe('Expense rules (migration 0012): the database refuses each attempt', () => {
  const by = () => ids.admin ?? ids.agent;
  const category = (name: string) => one(`INSERT INTO expense_categories (name, created_by) VALUES ($1, $2) RETURNING id`, [name, by()]);

  it('X-1. expenses are append-only', async () => {
    const cat = await category('DUMMY X1');
    const e = await one(`INSERT INTO expenses (branch_id, category_id, expense_date, amount, created_by) VALUES ($1,$2,'2027-01-01',10,$3) RETURNING id`, [ids.branch, cat, by()]);
    await blocked(() => c.query(`UPDATE expenses SET amount = 11 WHERE id = $1`, [e]), /append-only/);
    await blocked(() => c.query(`DELETE FROM expenses WHERE id = $1`, [e]), /append-only/);
  });

  it('X-2. only a correction is negative, it needs a reason, and an entry is corrected once', async () => {
    const cat = await category('DUMMY X2');
    const e = await one(`INSERT INTO expenses (branch_id, category_id, expense_date, amount, created_by) VALUES ($1,$2,'2027-01-01',10,$3) RETURNING id`, [ids.branch, cat, by()]);
    await blocked(() => c.query(`INSERT INTO expenses (branch_id, category_id, expense_date, amount, created_by) VALUES ($1,$2,'2027-01-01',-10,$3)`, [ids.branch, cat, by()]), /expenses_check/);
    await blocked(() => c.query(`INSERT INTO expenses (branch_id, category_id, expense_date, amount, created_by) VALUES ($1,$2,'2027-01-01',0,$3)`, [ids.branch, cat, by()]), /expenses_amount_check/);
    await blocked(() => c.query(`INSERT INTO expenses (branch_id, category_id, expense_date, amount, reverses_expense_id, created_by) VALUES ($1,$2,'2027-01-01',-10,$3,$4)`, [ids.branch, cat, e, by()]), /expenses_check1/);
    await c.query(`INSERT INTO expenses (branch_id, category_id, expense_date, amount, reverses_expense_id, note, created_by) VALUES ($1,$2,'2027-01-01',-10,$3,'DUMMY typo',$4)`, [ids.branch, cat, e, by()]);
    await blocked(() => c.query(`INSERT INTO expenses (branch_id, category_id, expense_date, amount, reverses_expense_id, note, created_by) VALUES ($1,$2,'2027-01-01',-10,$3,'again',$4)`, [ids.branch, cat, e, by()]), /expenses_reverses_expense_id_key/);
  });

  it('X-3. category names are unique, ignoring case and spaces', async () => {
    await category('DUMMY Rent X3');
    await blocked(() => category(' dummy rent x3 '), /ux_expense_category_name/);
  });

  it('X-4. a new expense waits; its answer comes from someone else, once, and is never changed (0026)', async () => {
    const cat = await category('DUMMY X4');
    const other = ids.agent === by() ? ids.agent2 ?? ids.admin : ids.agent;
    const add = (extra = '') => one(`INSERT INTO expenses (branch_id, category_id, expense_date, amount, created_by${extra ? ', needs_ok' : ''}) VALUES ($1,$2,'2027-01-01',10,$3${extra}) RETURNING id`, [ids.branch, cat, by()]);
    const status = async (id: string) => (await c.query('SELECT status, is_counted FROM v_expenses WHERE id = $1', [id])).rows[0];
    const decide = (id: string, who: unknown, decision = 'approved', reason: string | null = null) => c.query('INSERT INTO expense_decisions (expense_id, decision, reason, decided_by) VALUES ($1,$2,$3,$4)', [id, decision, reason, who]);
    const e = await add();
    expect(await status(e)).toEqual({ status: 'waiting', is_counted: false });
    await blocked(() => decide(e, by()), /does not wait for the OK of this person/);
    await blocked(() => decide(e, other, 'rejected'), /expense_decisions_check/);
    await decide(e, other);
    expect(await status(e)).toEqual({ status: 'counted', is_counted: true });
    await blocked(() => decide(e, other), /expense_decisions_pkey/);
    await blocked(() => c.query(`UPDATE expense_decisions SET decision = 'rejected', reason = 'DUMMY' WHERE expense_id = $1`, [e]), /append-only/);
    await blocked(() => c.query('DELETE FROM expense_decisions WHERE expense_id = $1', [e]), /append-only/);
    const counted = await add(', false');
    await blocked(() => decide(counted, other), /does not wait/);
    // In use: hidden, not deleted.
    await blocked(() => c.query('DELETE FROM expense_categories WHERE id = $1', [cat]), /foreign key/);
  });

  it('X-5. one salary or credit check, and one month of a repeating expense, comes in once (0026)', async () => {
    const cat = await category('DUMMY X5');
    const auto = (id: string) => c.query(`INSERT INTO expenses (branch_id, category_id, expense_date, amount, created_by, source, source_id) VALUES ($1,$2,'2027-01-01',10,$3,'salary',$4)`, [ids.branch, cat, by(), id]);
    const paid = '00000000-0000-4000-8000-00000000c029';
    await auto(paid);
    await blocked(() => auto(paid), /expenses_source_once/);
    const r = await one(`INSERT INTO expense_repeats (category_id, branch_id, amount, payment_mode, day_of_month, first_month, created_by) VALUES ($1,$2,500,'cash',31,'2026-11-01',$3) RETURNING id`, [cat, ids.branch, by()]);
    const month = () => c.query(`INSERT INTO expenses (branch_id, category_id, expense_date, amount, created_by, repeat_id, repeat_month) VALUES ($1,$2,'2026-11-30',500,$3,$4,'2026-11-01')`, [ids.branch, cat, by(), r]);
    expect((await c.query("SELECT due_on::text FROM v_expenses_prepared WHERE repeat_id = $1 AND month = '2026-11-01'", [r])).rows).toEqual([{ due_on: '2026-11-30' }]);
    await month();
    await blocked(month, /expenses_repeat_once/);
    expect((await c.query("SELECT 1 FROM v_expenses_prepared WHERE repeat_id = $1 AND month = '2026-11-01'", [r])).rowCount).toBe(0);
    await c.query(`INSERT INTO expense_repeat_skips (repeat_id, month, reason, skipped_by) VALUES ($1,'2026-12-01','DUMMY free',$2)`, [r, by()]);
    await blocked(() => c.query('DELETE FROM expense_repeat_skips WHERE repeat_id = $1', [r]), /append-only/);
  });
});

describe('sales (migration 0022): the database refuses each attempt', () => {
  it('a second leader of one center at the same time', async () => {
    const lead = (customer: string) => c.query(`INSERT INTO center_leaders (center_id, customer_id, effective_from, appointed_by) VALUES ($1,$2,'2026-12-01',$3)`, [ids.center, customer, ids.admin]);
    await blocked(async () => { await lead(ids.cust1!); await lead(ids.cust2!); }, /duplicate key/);
  });
  it('changing or removing the history of the GRT dates', async () => {
    const add = () => one(`INSERT INTO grt_dates (group_id, old_on, new_on, reason, changed_by) VALUES ($1,'2026-12-02','2026-12-03','DUMMY',$2) RETURNING id`, [ids.group1, ids.admin]);
    await blocked(async () => c.query(`UPDATE grt_dates SET reason = 'x' WHERE id = $1`, [await add()]), /grt_dates is append-only/);
    await blocked(async () => c.query(`DELETE FROM grt_dates WHERE id = $1`, [await add()]), /grt_dates is append-only/);
  });
});
