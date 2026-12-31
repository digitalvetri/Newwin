import { Inject, Injectable } from '@nestjs/common';
import type { disbursementAuthoriseRequest, disbursementListQuery, disbursementPrepareRequest, disbursementResultRequest, disbursementRetryRequest, disbursementReverseRequest } from '@newwin/contracts';
import Decimal from 'decimal.js';
import { sql } from 'kysely';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { todayIst } from '../../common/dates';
import { AppError, isUniqueViolation, notFound } from '../../common/errors';
import { IdempotencyService } from '../../common/idempotency.service';
import { nextYearlyNumber } from '../../common/numbers';
import { decodeOffsetCursor, pageResult } from '../../common/pagination';
import { requireRecentReauth } from '../../common/reauth';
import { ScopeService } from '../../common/scope.service';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { DocumentsService } from '../documents/documents.service';
import { FilesService } from '../files/files.service';
import { firstDueOn, build, ENGINE_VERSION, feeAmount, loadPolicy, workingCalendar, termsMissing } from '../loans/terms';
import { SettingsService } from '../settings/settings.service';

const money = (v: unknown) => new Decimal(String(v ?? 0)).toFixed(2);

/**
 * §17 disbursement: prepare → authorise (another person, fresh password) → record the
 * bank's answer. Only a recorded success with a reference and evidence moves money in the books:
 * principal posted, loan active, schedule built. A failure is retried on the same instruction as
 * the next attempt, after a fresh authorisation. A reversal is allowed only before any repayment.
 */
@Injectable()
export class DisbursementsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly files: FilesService,
    private readonly documents: DocumentsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  private isAgent(p: Principal) {
    return this.scope.of(p).kind === 'agent';
  }

  // ---------- Reading ----------

  async list(principal: Principal, q: z.infer<typeof disbursementListQuery>) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const scope = this.scope.of(principal);
    let base = this.db.selectFrom('disbursements as d').innerJoin('loans as l', 'l.id', 'd.loan_id').innerJoin('customers as c', 'c.id', 'l.customer_id').leftJoin('groups as g', 'g.id', 'l.group_id');
    if (scope.kind === 'agent') base = base.where('l.id', 'in', sql<string>`(SELECT id FROM (${this.scope.loansOf(scope.agentId)}) s)`);
    if (q.status) base = base.where('d.status', '=', q.status);
    if (q.branch_id) base = base.where('l.branch_id', '=', q.branch_id);
    if (q.group_id) base = base.where('l.group_id', '=', q.group_id);
    if (q.loan_id) base = base.where('d.loan_id', '=', q.loan_id);
    if (q.from) base = base.where(sql<string>`(d.created_at AT TIME ZONE 'Asia/Kolkata')::date`, '>=', q.from);
    if (q.to) base = base.where(sql<string>`(d.created_at AT TIME ZONE 'Asia/Kolkata')::date`, '<=', q.to);
    const total = Number((await base.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirst())?.n ?? 0);
    const rows = await base
      .select([
        'd.id',
        'd.disbursement_no',
        'd.status',
        'd.loan_id',
        'd.approved_amount',
        'd.net_amount',
        'd.payment_method',
        'd.disbursed_on',
        'd.created_at',
        'd.prepared_by',
        'd.authorised_by',
        'l.loan_no',
        'c.full_name',
        'c.customer_code',
        'g.name as group_name',
        sql<number>`(SELECT count(*)::int FROM disbursement_transactions x WHERE x.disbursement_id = d.id)`.as('attempts'),
        sql<string | null>`(SELECT x.failure_reason FROM disbursement_transactions x WHERE x.disbursement_id = d.id ORDER BY x.attempt_no DESC LIMIT 1)`.as('last_failure_reason'),
      ])
      .orderBy('d.created_at', 'desc')
      .orderBy('d.id')
      .limit(page.limit)
      .offset(page.offset)
      .execute();
    // §27.20: agents see the status only.
    const data = this.isAgent(principal)
      ? rows.map((r) => ({ id: r.id, loan_id: r.loan_id, loan_no: r.loan_no, full_name: r.full_name, status: r.status, disbursed_on: r.disbursed_on }))
      : rows.map((r) => ({ ...r, approved_amount: money(r.approved_amount), net_amount: money(r.net_amount) }));
    return pageResult(data, page, total);
  }

  async get(principal: Principal, id: string) {
    const d = await this.db
      .selectFrom('disbursements as d')
      .innerJoin('loans as l', 'l.id', 'd.loan_id')
      .innerJoin('customers as c', 'c.id', 'l.customer_id')
      .innerJoin('users as p', 'p.id', 'd.prepared_by')
      .leftJoin('users as a', 'a.id', 'd.authorised_by')
      .leftJoin('customer_bank_accounts as ba', 'ba.id', 'd.bank_account_id')
      .select([
        'd.id',
        'd.disbursement_no',
        'd.status',
        'd.loan_id',
        'd.approved_amount',
        'd.net_amount',
        'd.deductions',
        'd.payment_method',
        'd.beneficiary_name',
        'd.form_signed_on_paper',
        'd.bank_account_id',
        'd.disbursed_on',
        'd.created_at',
        'd.updated_at',
        'd.prepared_by',
        'd.authorised_by',
        'p.full_name as prepared_by_name',
        'a.full_name as authorised_by_name',
        'ba.bank_name',
        'ba.account_last4',
        'ba.ifsc',
        'l.loan_no',
        'l.application_id',
        'c.full_name',
        'c.customer_code',
      ])
      .where('d.id', '=', id)
      .executeTakeFirst();
    if (!d || !(await this.scope.loanVisible(principal, d.loan_id))) throw notFound();
    if (this.isAgent(principal)) return { id: d.id, loan_id: d.loan_id, loan_no: d.loan_no, full_name: d.full_name, status: d.status, disbursed_on: d.disbursed_on };
    const attempts = await this.db
      .selectFrom('disbursement_transactions as x')
      .innerJoin('users as u', 'u.id', 'x.recorded_by')
      .select(['x.id', 'x.attempt_no', 'x.amount', 'x.result', 'x.transaction_reference', 'x.evidence_file_id', 'x.failure_reason', 'x.occurred_at', 'x.recorded_at', 'u.full_name as recorded_by'])
      .where('x.disbursement_id', '=', id)
      .orderBy('x.attempt_no')
      .execute();
    const sanctioner = await this.db.selectFrom('approvals').select('decided_by').where('application_id', '=', d.application_id).executeTakeFirst();
    const separate = await this.settings.get<boolean>('separate_approver_and_disburser');
    const authorisers = d.status === 'pending' ? await this.authorisers(separate ? [d.prepared_by, sanctioner?.decided_by] : []) : [];
    return { ...d, approved_amount: money(d.approved_amount), net_amount: money(d.net_amount), sanctioned_by: sanctioner?.decided_by ?? null, separate_people: separate, proof_required: await this.settings.get<boolean>('disbursement_proof_required'), authorisers, attempts: attempts.map((a) => ({ ...a, amount: money(a.amount) })) };
  }

  /** Names of active users who may authorise, leaving out those the separation rule (Q-64) excludes. */
  private async authorisers(excluded: (string | null | undefined)[]): Promise<string[]> {
    const out = excluded.filter((x): x is string => !!x);
    let q = this.db
      .selectFrom('users as u')
      .select('u.full_name')
      .where('u.status', '=', 'active')
      .where((eb) =>
        eb.exists(
          eb.selectFrom('user_roles as ur').innerJoin('role_permissions as rp', 'rp.role_id', 'ur.role_id').select('ur.user_id').whereRef('ur.user_id', '=', 'u.id').where('rp.permission_code', '=', 'disbursement.authorise'),
        ),
      );
    if (out.length) q = q.where('u.id', 'not in', out);
    return (await q.orderBy('u.full_name').execute()).map((r) => r.full_name);
  }

  /** The fee the frozen policy deducts, and the net left to pay. Prepare checks against the same figures. */
  private async split(db: Executor, loanId: string, sanctioned: string) {
    const terms = await db.selectFrom('loan_terms').select('interest_policy_id').where('loan_id', '=', loanId).executeTakeFirst();
    if (!terms) throw termsMissing();
    const policy = (await loadPolicy(db, terms.interest_policy_id))!;
    const approved = new Decimal(sanctioned);
    const fee = policy.processing_fee_collection === 'deducted' ? new Decimal(feeAmount(policy, approved.toFixed(2))) : new Decimal(0);
    return { policy, approved, fee };
  }

  /** Decision 0018: what the guided screen shows before and while a loan is paid. Reads only. */
  async readiness(principal: Principal, loanId: string) {
    if (!(await this.scope.loanVisible(principal, loanId))) throw notFound();
    const loan = await this.db.selectFrom('loans').select(['id', 'application_id', 'customer_id', 'sanctioned_amount']).where('id', '=', loanId).executeTakeFirstOrThrow();
    const [required, separate] = await Promise.all([this.settings.get<string[]>('disbursement_required_signed_documents'), this.settings.get<boolean>('separate_approver_and_disburser')]);
    const { policy, approved, fee } = await this.split(this.db, loanId, loan.sanctioned_amount);
    const missing = await this.documents.unsigned(this.db, loanId, required);
    const templates = required.length
      ? await this.db.selectFrom('document_templates').select(['id', 'code', 'version', 'name', 'status']).where('code', 'in', required).where('status', 'in', ['draft', 'active']).orderBy('version', 'desc').execute()
      : [];
    const sanction = await this.db.selectFrom('approvals as a').innerJoin('users as u', 'u.id', 'a.decided_by').select(['a.decided_by', 'u.full_name']).where('a.application_id', '=', loan.application_id).executeTakeFirst();
    const banks = await this.db.selectFrom('customer_bank_accounts').select(['id', 'bank_name', 'account_last4', 'ifsc', 'is_primary']).where('customer_id', '=', loan.customer_id).where('retired_at', 'is', null).orderBy('is_primary', 'desc').execute();
    return {
      sanctioned_amount: money(approved),
      fee_deducted: fee.toFixed(2),
      net_amount: approved.minus(fee).toFixed(2),
      policy: `${policy.code} v${policy.version}`,
      documents: required.map((code) => {
        const active = templates.find((t) => t.code === code && t.status === 'active');
        const draft = active ? undefined : templates.find((t) => t.code === code);
        return { code, signed: !missing.includes(code), template_active: !!active, draft: draft ? { id: draft.id, version: draft.version, name: draft.name } : null };
      }),
      paper_form_accepted: await this.settings.get<boolean>('disbursement_paper_signature_accepted'),
      separate_people: separate,
      sanctioned_by: sanction?.decided_by ?? null,
      sanctioned_by_name: sanction?.full_name ?? null,
      /** Who could authorise if the person asking prepares the instruction. */
      authorisers: await this.authorisers(separate ? [principal.userId, sanction?.decided_by] : []),
      bank_accounts: banks,
    };
  }

  // ---------- Prepare ----------

  async prepare(ctx: RequestContext, b: z.infer<typeof disbursementPrepareRequest>) {
    const required = await this.settings.get<string[]>('disbursement_required_signed_documents');
    try {
      return await this.db.transaction().execute(async (trx) => {
        const loan = await trx.selectFrom('loans').select(['id', 'loan_no', 'status', 'sanctioned_amount', 'customer_id']).where('id', '=', b.loan_id).forUpdate().executeTakeFirst();
        if (!loan) throw notFound();
        if (loan.status !== 'sanctioned') throw new AppError(409, 'invalid_transition', { detail: `A ${loan.status} loan cannot be disbursed` });
        const live = await trx.selectFrom('disbursements').select(['disbursement_no', 'status']).where('loan_id', '=', b.loan_id).where('status', 'in', ['pending', 'processing', 'successful']).executeTakeFirst();
        if (live) throw new AppError(409, 'live_disbursement_exists', { detail: `${live.disbursement_no} is ${live.status}` });
        const { policy, approved, fee } = await this.split(trx, b.loan_id, loan.sanctioned_amount);
        const missing = await this.documents.unsigned(trx, b.loan_id, required);
        const onPaper = missing.length > 0 && b.form_signed_on_paper === true && (await this.settings.get<boolean>('disbursement_paper_signature_accepted', trx));
        if (missing.length && !onPaper) throw new AppError(409, 'documents_unsigned', { detail: `Upload the signed ${missing.join(', ')} first`, errors: missing.map((m) => ({ field: 'documents', message: `${m} has no signed copy` })) });

        const deducted = b.deductions.reduce((s, x) => s.plus(x.amount), new Decimal(0));
        const net = new Decimal(b.net_amount);
        if (!deducted.eq(fee) || !net.plus(deducted).eq(approved)) {
          throw new AppError(422, 'deductions_mismatch', {
            detail: `Sanctioned ₹${approved.toFixed(2)} = net ₹${approved.minus(fee).toFixed(2)} + processing fee deducted ₹${fee.toFixed(2)} under ${policy.code} v${policy.version}`,
          });
        }
        if (b.payment_method === 'bank_transfer') {
          if (!b.bank_account_id) throw new AppError(422, 'validation_failed', { errors: [{ field: 'bank_account_id', message: 'Choose the borrower’s bank account' }] });
          const acct = await trx.selectFrom('customer_bank_accounts').select('id').where('id', '=', b.bank_account_id).where('customer_id', '=', loan.customer_id).where('retired_at', 'is', null).executeTakeFirst();
          if (!acct) throw new AppError(422, 'validation_failed', { errors: [{ field: 'bank_account_id', message: 'Not a current account of this borrower' }] });
        }
        const no = await nextYearlyNumber(trx, 'disbursement', 'NWDB');
        const row = await trx
          .insertInto('disbursements')
          .values({
            disbursement_no: no,
            loan_id: b.loan_id,
            approved_amount: approved.toFixed(2),
            net_amount: net.toFixed(2),
            deductions: JSON.stringify(b.deductions.map((x) => ({ type: x.type, amount: new Decimal(x.amount).toFixed(2) }))),
            payment_method: b.payment_method,
            beneficiary_name: b.beneficiary_name,
            bank_account_id: b.bank_account_id ?? null,
            status: 'pending',
            form_signed_on_paper: onPaper,
            prepared_by: ctx.principal!.userId,
          })
          .returning(['id', 'disbursement_no', 'status', 'net_amount', 'approved_amount'])
          .executeTakeFirstOrThrow();
        await this.audit.write(ctx, { action: 'disbursement.prepare', entityType: 'disbursement', entityId: row.id, after: { loan: loan.loan_no, net_amount: net.toFixed(2), deductions: deducted.toFixed(2), method: b.payment_method, ...(onPaper ? { signed_on_paper: missing } : {}) } }, trx);
        return { ...row, net_amount: money(row.net_amount), approved_amount: money(row.approved_amount) };
      });
    } catch (e) {
      if (isUniqueViolation(e, 'ux_disbursement_live')) throw new AppError(409, 'live_disbursement_exists');
      throw e;
    }
  }

  private async locked(trx: Executor, id: string) {
    const d = await trx
      .selectFrom('disbursements as d')
      .innerJoin('loans as l', 'l.id', 'd.loan_id')
      .select(['d.id', 'd.disbursement_no', 'd.status', 'd.loan_id', 'd.approved_amount', 'd.net_amount', 'd.deductions', 'd.prepared_by', 'd.authorised_by', 'l.loan_no', 'l.application_id', 'l.branch_id', 'l.status as loan_status'])
      .where('d.id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!d) throw notFound();
    return d;
  }

  // ---------- Authorise ----------

  async authorise(ctx: RequestContext, id: string, b: z.infer<typeof disbursementAuthoriseRequest>) {
    const me = ctx.principal!.userId;
    await requireRecentReauth(this.db, ctx.principal!);
    const separate = await this.settings.get<boolean>('separate_approver_and_disburser');
    return this.db.transaction().execute(async (trx) => {
      const d = await this.locked(trx, id);
      if (d.status !== 'pending') throw new AppError(409, 'invalid_transition', { detail: `A ${d.status} disbursement cannot be authorised` });
      if (separate) {
        const sanction = await trx.selectFrom('approvals').select('decided_by').where('application_id', '=', d.application_id).executeTakeFirst();
        if (d.prepared_by === me) throw new AppError(409, 'same_person', { detail: 'You prepared this instruction; another admin must authorise it (Q-64)' });
        if (sanction?.decided_by === me) throw new AppError(409, 'same_person', { detail: 'You sanctioned this loan; another admin must authorise the payment (Q-64)' });
      }
      if (!new Decimal(b.confirm_amount).eq(d.net_amount)) throw new AppError(422, 'validation_failed', { errors: [{ field: 'confirm_amount', message: `Type the net amount ₹${money(d.net_amount)} to confirm` }] });
      const row = await trx.updateTable('disbursements').set({ status: 'processing', authorised_by: me, updated_at: new Date() }).where('id', '=', id).returning(['id', 'status', 'authorised_by']).executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'disbursement.authorise', entityType: 'disbursement', entityId: id, before: { status: d.status }, after: { status: 'processing', net_amount: money(d.net_amount) } }, trx);
      return row;
    });
  }

  // ---------- Result ----------

  async recordResult(ctx: RequestContext, id: string, key: string, b: z.infer<typeof disbursementResultRequest>) {
    const me = ctx.principal!.userId;
    if (b.result === 'successful' && !(b.evidence_file_id && b.transaction_reference)) {
      // Decision 0020: proof may be left out only when the recorder says so and the setting allows it.
      if (!b.without_proof || (await this.settings.get<boolean>('disbursement_proof_required'))) {
        throw new AppError(422, 'evidence_required', {
          errors: [
            ...(b.evidence_file_id ? [] : [{ field: 'evidence_file_id', message: 'Attach the bank confirmation or receipt' }]),
            ...(b.transaction_reference ? [] : [{ field: 'transaction_reference', message: 'Enter the UTR or receipt number' }]),
          ],
        });
      }
    }
    if (new Date(b.occurred_at).getTime() > Date.now() + 60_000) throw new AppError(422, 'validation_failed', { errors: [{ field: 'occurred_at', message: 'Cannot be in the future' }] });
    if (b.result === 'successful' && b.evidence_file_id) {
      const f = await this.files.visible(ctx.principal!, b.evidence_file_id);
      if (!f) throw new AppError(422, 'evidence_required', { errors: [{ field: 'evidence_file_id', message: 'Evidence file not found' }] });
      if (f.scan_status !== 'clean') throw new AppError(409, 'file_not_ready');
    }
    let result;
    try {
      result = await this.idempotency.run(ctx, `disbursement.result:${id}`, key, b, async (trx) => {
        const d = await this.locked(trx, id);
        if (d.status !== 'processing') throw new AppError(409, 'invalid_transition', { detail: `Record a result only for an authorised (processing) disbursement; this one is ${d.status}` });
        const last = await trx.selectFrom('disbursement_transactions').select(sql<number>`coalesce(max(attempt_no), 0)`.as('n')).where('disbursement_id', '=', id).executeTakeFirstOrThrow();
        const attemptNo = Number(last.n) + 1;
        const at = new Date(b.occurred_at);

        if (b.result === 'failed') {
          await trx.insertInto('disbursement_transactions').values({ disbursement_id: id, attempt_no: attemptNo, amount: d.net_amount, result: 'failed', failure_reason: b.failure_reason, occurred_at: at, recorded_by: me }).execute();
          await trx.updateTable('disbursements').set({ status: 'failed', updated_at: new Date() }).where('id', '=', id).execute();
          await this.audit.write(ctx, { action: 'disbursement.failed', entityType: 'disbursement', entityId: id, after: { attempt_no: attemptNo, reason: b.failure_reason } }, trx);
          return { id, status: 'failed', attempt_no: attemptNo, documents: [] as { id: string | null; status: string }[] };
        }

        const disbursedOn = todayIst(at);
        // F-09: the CRM sets this date. A different one sent in is refused, never quietly replaced.
        const firstDue = firstDueOn(disbursedOn);
        if (b.first_due_date && b.first_due_date !== firstDue) throw new AppError(422, 'validation_failed', { errors: [{ field: 'first_due_date', message: `The first instalment is due 7 days after the money is given: ${firstDue.split('-').reverse().join('-')}` }] });
        // Without a bank reference the payment carries its own number.
        const reference = b.transaction_reference ?? d.disbursement_no;
        const withoutProof = !b.evidence_file_id;
        const dup = await trx.selectFrom('disbursement_transactions').select('id').where('transaction_reference', '=', reference).where('result', '=', 'successful').executeTakeFirst();
        if (dup) throw new AppError(409, 'reference_in_use', { detail: 'This UTR is already recorded on another disbursement' });
        await trx
          .insertInto('disbursement_transactions')
          .values({ disbursement_id: id, attempt_no: attemptNo, amount: d.net_amount, result: 'successful', transaction_reference: reference, evidence_file_id: b.evidence_file_id ?? null, without_proof: withoutProof, occurred_at: at, recorded_by: me })
          .execute();
        await trx.updateTable('disbursements').set({ status: 'successful', disbursed_on: disbursedOn, updated_at: new Date() }).where('id', '=', id).execute();

        // §24.4: principal debit for the sanctioned amount; a deducted fee is demanded and netted.
        const posting = randomUUID();
        const approved = money(d.approved_amount);
        await trx.insertInto('loan_ledger').values({ loan_id: d.loan_id, posting_id: posting, entry_type: 'disbursement', component: 'principal', debit: approved, value_date: disbursedOn, disbursement_id: id, narration: `Disbursed ${d.disbursement_no} (reference ${reference})`, posted_by: me }).execute();
        const fee = ((d.deductions as { type: string; amount: string }[]) ?? []).reduce((s, x) => s.plus(x.amount), new Decimal(0));
        if (fee.gt(0)) {
          await trx.insertInto('loan_ledger').values({ loan_id: d.loan_id, posting_id: posting, entry_type: 'fee_demand', component: 'fee', debit: fee.toFixed(2), value_date: disbursedOn, disbursement_id: id, narration: 'Processing fee', posted_by: me }).execute();
          await trx.insertInto('loan_ledger').values({ loan_id: d.loan_id, posting_id: posting, entry_type: 'fee_netted', component: 'fee', credit: fee.toFixed(2), value_date: disbursedOn, disbursement_id: id, narration: 'Processing fee deducted from the disbursement', posted_by: me }).execute();
        }
        await trx.updateTable('loans').set({ status: 'active', disbursed_amount: approved, activated_at: at, version: sql<number>`version + 1` }).where('id', '=', d.loan_id).where('status', '=', 'sanctioned').execute();

        // §17.1: the schedule is built from the frozen terms and the first due date, 7 days after the money was given (F-09).
        const t = await trx.selectFrom('loan_terms').select(['interest_policy_id', 'tenure_weeks']).where('loan_id', '=', d.loan_id).executeTakeFirst();
        if (!t) throw termsMissing();
        const policy = (await loadPolicy(trx, t.interest_policy_id))!;
        const built = build(policy, approved, t.tenure_weeks, firstDue, await workingCalendar(trx, this.settings, d.branch_id, policy.holiday_rule));
        const s = await trx
          .insertInto('repayment_schedules')
          .values({ loan_id: d.loan_id, version_no: 1, principal_total: approved, interest_total: built.schedule.totalInterest, instalment_count: built.schedule.instalments.length, is_current: true, reason: 'disbursement', engine_version: ENGINE_VERSION, created_by: me })
          .returning('id')
          .executeTakeFirstOrThrow();
        await trx
          .insertInto('repayment_instalments')
          .values(built.schedule.instalments.map((i) => ({ schedule_id: s.id, loan_id: d.loan_id, instalment_no: i.number, due_date: i.dueDate, principal_due: i.principal, interest_due: i.interest })))
          .execute();
        await this.audit.write(
          ctx,
          { action: 'disbursement.successful', entityType: 'disbursement', entityId: id, after: { attempt_no: attemptNo, reference, without_proof: withoutProof, loan: d.loan_no, principal: approved, fee: fee.toFixed(2), first_due_date: firstDue, instalments: built.schedule.instalments.length } },
          trx,
        );
        const ack = await this.documents.queue(trx, ctx, 'DISBURSEMENT_ACK', d.loan_id);
        return { id, status: 'successful', attempt_no: attemptNo, loan_status: 'active', documents: [{ id: ack.id, status: ack.status }] };
      });
    } catch (e) {
      if (isUniqueViolation(e, 'ux_disb_txn_ref')) throw new AppError(409, 'reference_in_use');
      throw e;
    }
    if (!result.replayed) this.documents.renderQueued(result.data.documents.filter((x) => x.status === 'queued').map((x) => x.id!));
    return { ...result.data, replayed: result.replayed };
  }

  // ---------- Retry ----------

  async retry(ctx: RequestContext, id: string, b: z.infer<typeof disbursementRetryRequest>) {
    try {
      return await this.db.transaction().execute(async (trx) => {
        const d = await this.locked(trx, id);
        if (d.status !== 'failed') throw new AppError(409, 'invalid_transition', { detail: `Only a failed disbursement is retried; this one is ${d.status}` });
        if (d.loan_status !== 'sanctioned') throw new AppError(409, 'invalid_transition', { detail: `The loan is ${d.loan_status}` });
        // Back to pending: the next attempt needs a fresh authorisation (approved decision 3).
        const row = await trx.updateTable('disbursements').set({ status: 'pending', authorised_by: null, updated_at: new Date() }).where('id', '=', id).returning(['id', 'status']).executeTakeFirstOrThrow();
        await this.audit.write(ctx, { action: 'disbursement.retry', entityType: 'disbursement', entityId: id, before: { status: 'failed', authorised_by: d.authorised_by }, after: { status: 'pending' }, reason: b.reason }, trx);
        return row;
      });
    } catch (e) {
      if (isUniqueViolation(e, 'ux_disbursement_live')) throw new AppError(409, 'live_disbursement_exists');
      throw e;
    }
  }

  // ---------- Reverse ----------

  async reverse(ctx: RequestContext, id: string, b: z.infer<typeof disbursementReverseRequest>) {
    const me = ctx.principal!.userId;
    await requireRecentReauth(this.db, ctx.principal!);
    const f = await this.files.visible(ctx.principal!, b.evidence_file_id);
    if (!f) throw new AppError(422, 'evidence_required', { errors: [{ field: 'evidence_file_id', message: 'Evidence file not found' }] });
    if (f.scan_status !== 'clean') throw new AppError(409, 'file_not_ready');
    return this.db.transaction().execute(async (trx) => {
      const d = await this.locked(trx, id);
      if (d.status !== 'successful') throw new AppError(409, 'invalid_transition', { detail: `Only a successful disbursement is reversed; this one is ${d.status}` });
      const paid = await trx.selectFrom('payments').select('id').where('loan_id', '=', d.loan_id).where('status', 'in', ['pending_confirmation', 'posted']).executeTakeFirst();
      if (paid) throw new AppError(409, 'repayments_exist', { detail: 'A repayment is recorded on this loan; reversal is no longer allowed' });
      const last = await trx.selectFrom('disbursement_transactions').select(sql<number>`coalesce(max(attempt_no), 0)`.as('n')).where('disbursement_id', '=', id).executeTakeFirstOrThrow();
      const today = todayIst();
      await trx.insertInto('disbursement_transactions').values({ disbursement_id: id, attempt_no: Number(last.n) + 1, amount: d.net_amount, result: 'reversed', evidence_file_id: b.evidence_file_id, occurred_at: new Date(), recorded_by: me }).execute();
      const posting = randomUUID();
      const principal = await trx.selectFrom('loan_ledger').select(['id', 'debit']).where('disbursement_id', '=', id).where('entry_type', '=', 'disbursement').execute();
      for (const e of principal) {
        await trx.insertInto('loan_ledger').values({ loan_id: d.loan_id, posting_id: posting, entry_type: 'disbursement_reversal', component: 'principal', credit: money(e.debit), value_date: today, disbursement_id: id, reverses_entry_id: e.id, narration: `Reversal of ${d.disbursement_no}: ${b.reason}`, posted_by: me }).execute();
      }
      // Interest already demanded on the cancelled loan is waived entry by entry, so balances return to zero.
      const interest = await trx.selectFrom('loan_ledger').select(['id', 'debit', 'instalment_id']).where('loan_id', '=', d.loan_id).where('entry_type', '=', 'interest_demand').execute();
      for (const e of interest) {
        await trx.insertInto('loan_ledger').values({ loan_id: d.loan_id, posting_id: posting, entry_type: 'waiver', component: 'interest', credit: money(e.debit), value_date: today, instalment_id: e.instalment_id, reverses_entry_id: e.id, narration: `Interest waived: disbursement ${d.disbursement_no} reversed`, posted_by: me }).execute();
      }
      await trx.updateTable('disbursements').set({ status: 'reversed', updated_at: new Date() }).where('id', '=', id).execute();
      await trx.updateTable('loans').set({ status: 'cancelled', version: sql<number>`version + 1` }).where('id', '=', d.loan_id).execute();
      await this.audit.write(ctx, { action: 'disbursement.reverse', entityType: 'disbursement', entityId: id, before: { status: 'successful' }, after: { status: 'reversed', loan_status: 'cancelled', evidence_file_id: b.evidence_file_id }, reason: b.reason }, trx);
      return { id, status: 'reversed', loan_status: 'cancelled' };
    });
  }
}
