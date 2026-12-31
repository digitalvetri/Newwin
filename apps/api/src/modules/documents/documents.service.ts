import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { GeneratableTemplate, generatedDocumentListQuery, signedCopyRequest } from '@newwin/contracts';
import { renderHtml, type FieldSchema, type PageSetup, type TemplateVersion } from '@newwin/documents';
import Decimal from 'decimal.js';
import { sql } from 'kysely';
import { createHash, randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { todayIst } from '../../common/dates';
import { AppError, conflict, notFound } from '../../common/errors';
import { nextYearlyNumber } from '../../common/numbers';
import { ScopeService } from '../../common/scope.service';
import { CONFIG, type AppConfig } from '../../config/config';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { FileStorage } from '../files/file-storage';
import { FilesService } from '../files/files.service';
import { build, feeAmount, loadPolicy, workingCalendar, type PolicyRow, termsMissing } from '../loans/terms';
import { CompanyService } from '../organization/company.service';
import { SettingsService } from '../settings/settings.service';
import { PdfClient, PdfUnavailable } from '../templates/pdf.client';

const RETRY_EVERY_MS = 30_000;
/** About an hour of 30 s retries; after that the document is marked failed (rule 8). */
const MAX_ATTEMPTS = 120;

export interface QueuedReceipt {
  template_code: 'WEEKLY_RECEIPT' | 'INDIVIDUAL_RECEIPT' | 'BUSINESS_RECEIPT';
  id: string | null;
  document_no: string | null;
  status: 'queued' | 'not_generated';
  reason?: string;
}

/** Loan documents a person asks for, plus the closure certificate the system queues itself (§18.7). */
export type LoanDocumentCode = GeneratableTemplate | 'CLOSURE_CERTIFICATE';

export interface QueuedDocument {
  template_code: LoanDocumentCode;
  id: string | null;
  document_no: string | null;
  status: 'queued' | 'not_generated';
  reason?: string;
}

/**
 * Loan documents (§23): the data snapshot is taken in the caller's transaction, so it matches
 * what was decided; the PDF is rendered after commit by this process and the row moves to ready
 * or failed (never silently dropped). Signed copies are scans uploaded against a generated
 * document, one row per signer.
 */
/** The paper has boxes for husband, son and daughter; anyone else goes to "Other". */
const onPaper = (relationship: string) => {
  const r = relationship.trim().toLowerCase();
  return ['husband', 'son', 'daughter'].includes(r) ? { relationship: r, relationship_other: null } : { relationship: 'other', relationship_other: relationship };
};

/** The loan amounts printed on the company's application form (decision 0014). */
const FORM_AMOUNTS = ['5000.00', '7000.00', '10000.00', '12000.00', '15000.00', '20000.00'];

@Injectable()
export class DocumentsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Documents');
  private readonly running = new Set<Promise<void>>();
  private readonly inFlight = new Set<string>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly files: FilesService,
    private readonly storage: FileStorage,
    private readonly pdf: PdfClient,
    private readonly company: CompanyService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit() {
    if (this.config.env === 'test') return; // tests call retryQueued themselves
    this.timer = setInterval(() => void this.retryQueued().catch((e) => this.log.error(`retry loop failed: ${(e as Error).message}`)), RETRY_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * Re-renders documents still queued because the pdf service was unavailable (or because the
   * process stopped before rendering). Runs every 30 s; returns how many it picked up.
   */
  async retryQueued(olderThanMs = RETRY_EVERY_MS): Promise<number> {
    const cutoff = new Date(Date.now() - olderThanMs);
    const rows = await this.db
      .selectFrom('generated_documents')
      .select('id')
      .where('status', '=', 'queued')
      .where('generated_at', '<', cutoff)
      .where((w) => w.or([w('last_attempt_at', 'is', null), w('last_attempt_at', '<', cutoff)]))
      .orderBy('generated_at')
      .limit(20)
      .execute();
    const ids = rows.map((r) => r.id).filter((id) => !this.inFlight.has(id));
    this.renderQueued(ids);
    return ids.length;
  }

  /** Tests wait for background renders with this. */
  async drain() {
    while (this.running.size) await Promise.allSettled([...this.running]);
  }

  // ---------- Queue and render ----------

  /**
   * Takes the snapshot and inserts a queued row. With no active template the document is not
   * generated and the caller reports that (the response says so; nothing is hidden).
   */
  async queue(trx: Executor, ctx: RequestContext, code: LoanDocumentCode, loanId: string): Promise<QueuedDocument> {
    const template = await trx.selectFrom('document_templates').select(['id', 'version']).where('code', '=', code).where('status', '=', 'active').executeTakeFirst();
    if (!template) return { template_code: code, id: null, document_no: null, status: 'not_generated', reason: code === 'INCOME_GEN_APPLICATION' ? 'The application form is not switched on yet: an admin does it from step 1 of the Disbursement tab' : `No active ${code} template: the company prints only the application and the loan card (decision 0014)` };
    if (!(await trx.selectFrom('loan_terms').select('loan_id').where('loan_id', '=', loanId).executeTakeFirst())) throw termsMissing();
    const documentNo = await nextYearlyNumber(trx, 'document', 'NWD');
    const loan = await trx.selectFrom('loans').select(['application_id', 'application_member_id']).where('id', '=', loanId).executeTakeFirstOrThrow();
    const data = await this.snapshot(trx, code, loanId, { document_no: documentNo, template_label: `${code} v${template.version}` });
    const row = await trx
      .insertInto('generated_documents')
      .values({
        document_no: documentNo,
        template_id: template.id,
        loan_id: loanId,
        application_id: loan.application_id,
        application_member_id: loan.application_member_id,
        data_snapshot: JSON.stringify(data),
        status: 'queued',
        generated_by: ctx.principal!.userId,
      })
      .returning(['id', 'document_no'])
      .executeTakeFirstOrThrow();
    await this.audit.write(ctx, { action: 'document.queue', entityType: 'generated_document', entityId: row.id, after: { template: `${code} v${template.version}`, loan_id: loanId, document_no: documentNo } }, trx);
    return { template_code: code, id: row.id, document_no: row.document_no, status: 'queued' };
  }

  /**
   * E5 (§33.4 "both PDF versions kept"): at every submission each borrower's application form is
   * generated from the data as submitted, with application_id and member set and no loan. Earlier
   * versions are never replaced; the list numbers them v1, v2… per member.
   */
  async queueApplicationForms(trx: Executor, ctx: RequestContext, applicationId: string): Promise<QueuedDocument[]> {
    const code = 'INCOME_GEN_APPLICATION' as const;
    const template = await trx.selectFrom('document_templates').select(['id', 'version']).where('code', '=', code).where('status', '=', 'active').executeTakeFirst();
    const members = await trx.selectFrom('application_members').select(['id', 'customer_id']).where('application_id', '=', applicationId).where('member_status', '!=', 'removed').orderBy('member_application_no').execute();
    if (!template) {
      const reason = `No active ${code} template; an admin switches it on from a sanctioned loan’s Disbursement tab (decision 0018)`;
      await this.audit.write(ctx, { action: 'document.not_generated', entityType: 'application', entityId: applicationId, after: { template: code, reason } }, trx);
      return members.map(() => ({ template_code: code, id: null, document_no: null, status: 'not_generated', reason }));
    }
    const out: QueuedDocument[] = [];
    for (const m of members) {
      const documentNo = await nextYearlyNumber(trx, 'document', 'NWD');
      const data = await this.applicationForm(trx, m.id, m.customer_id, { document_no: documentNo, template_label: `${code} v${template.version}` });
      const row = await trx
        .insertInto('generated_documents')
        .values({ document_no: documentNo, template_id: template.id, application_id: applicationId, application_member_id: m.id, data_snapshot: JSON.stringify(data), status: 'queued', generated_by: ctx.principal!.userId })
        .returning(['id', 'document_no'])
        .executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'document.queue', entityType: 'generated_document', entityId: row.id, after: { template: `${code} v${template.version}`, application_id: applicationId, application_member_id: m.id, document_no: documentNo } }, trx);
      out.push({ template_code: code, id: row.id, document_no: row.document_no, status: 'queued' });
    }
    return out;
  }

  /**
   * A reversal reopened a closed loan: its closure certificates stop being valid. The rows keep
   * their numbers and files and are marked void (migration 0008), each with an audit row.
   */
  async voidClosureCertificates(trx: Executor, ctx: RequestContext, loanId: string, reason: string): Promise<string[]> {
    const rows = await trx
      .updateTable('generated_documents as g')
      .set({ voided_at: new Date(), voided_by: ctx.principal!.userId, void_reason: reason.slice(0, 500) })
      .from('document_templates as t')
      .whereRef('t.id', '=', 'g.template_id')
      .where('t.code', '=', 'CLOSURE_CERTIFICATE')
      .where('g.loan_id', '=', loanId)
      .where('g.voided_at', 'is', null)
      .returning(['g.id', 'g.document_no'])
      .execute();
    for (const r of rows) await this.audit.write(ctx, { action: 'document.void', entityType: 'generated_document', entityId: r.id, after: { document_no: r.document_no, reason: reason.slice(0, 500) } }, trx);
    return rows.map((r) => r.id);
  }

  /**
   * A receipt for a posted payment (§23.6): WEEKLY_RECEIPT for group loans, INDIVIDUAL_RECEIPT or
   * BUSINESS_RECEIPT otherwise. `variant` marks a reprint DUPLICATE or a reversed receipt VOID.
   */
  async queueReceipt(trx: Executor, ctx: RequestContext, paymentId: string, variant: { duplicate: boolean; void: boolean } = { duplicate: false, void: false }): Promise<QueuedReceipt> {
    const p = await trx
      .selectFrom('payments as p')
      .innerJoin('collection_receipts as r', 'r.payment_id', 'p.id')
      .innerJoin('loans as l', 'l.id', 'p.loan_id')
      .innerJoin('customers as c', 'c.id', 'l.customer_id')
      .innerJoin('users as u', 'u.id', 'p.collected_by')
      .leftJoin('groups as g', 'g.id', 'l.group_id')
      .leftJoin('businesses as b', 'b.id', 'l.business_id')
      .select([
        'p.id',
        'p.amount',
        'p.payment_mode',
        'p.transaction_reference',
        'p.collected_at',
        'l.id as loan_id',
        'l.loan_no',
        'l.loan_type',
        'l.application_id',
        'l.application_member_id',
        'c.customer_code',
        'c.full_name',
        'u.full_name as agent_name',
        'u.staff_code',
        'g.name as group_name',
        'g.group_code',
        'b.name as business_name',
        'r.receipt_no',
        'r.outstanding_after',
      ])
      .where('p.id', '=', paymentId)
      .executeTakeFirstOrThrow();
    const code = p.loan_type === 'group' ? 'WEEKLY_RECEIPT' : p.loan_type === 'business' ? 'BUSINESS_RECEIPT' : 'INDIVIDUAL_RECEIPT';
    const template = await trx.selectFrom('document_templates').select(['id', 'version']).where('code', '=', code).where('status', '=', 'active').executeTakeFirst();
    if (!template) return { template_code: code, id: null, document_no: null, status: 'not_generated', reason: `No active ${code} template: the company prints only the application and the loan card (decision 0014)` };
    const split = await trx
      .selectFrom('payment_allocations as a')
      .leftJoin('repayment_instalments as i', 'i.id', 'a.instalment_id')
      .select(['a.component', 'a.amount', 'i.instalment_no'])
      .where('a.payment_id', '=', paymentId)
      .where('a.amount', '>', '0')
      .execute();
    const sumOf = (c: string) => split.filter((x) => x.component === c).reduce((t, x) => t.plus(x.amount), new Decimal(0)).toFixed(2);
    const nos = split.map((x) => x.instalment_no).filter((n): n is number => n !== null);
    const count = await trx.selectFrom('repayment_instalments as i').innerJoin('repayment_schedules as s', (j) => j.onRef('s.id', '=', 'i.schedule_id').on('s.is_current', '=', true)).select((eb) => eb.fn.countAll<string>().as('n')).where('i.loan_id', '=', p.loan_id).executeTakeFirstOrThrow();
    const lo = nos.length ? Math.min(...nos) : null;
    const hi = nos.length ? Math.max(...nos) : null;
    const documentNo = await nextYearlyNumber(trx, 'document', 'NWD');
    const data = {
      document: { document_no: documentNo, template_label: `${code} v${template.version}` },
      lender: await this.lender(trx),
      customer: { customer_code: p.customer_code, full_name: p.full_name },
      loan: { loan_no: p.loan_no },
      ...(p.loan_type === 'group' ? { group: { name: p.group_name, group_code: p.group_code } } : {}),
      ...(p.loan_type === 'business' ? { business: { name: p.business_name } } : {}),
      receipt: {
        receipt_no: p.receipt_no,
        duplicate: variant.duplicate,
        void: variant.void,
        received_at: (p.collected_at as Date).toISOString(),
        instalment_label: lo === null ? '' : `${lo === hi ? lo : `${lo}–${hi}`} of ${Number(count.n)}`,
        amount: new Decimal(p.amount).toFixed(2),
        principal: sumOf('principal'),
        interest: sumOf('interest'),
        mode: p.payment_mode,
        reference: p.transaction_reference ?? '',
        balance: new Decimal(p.outstanding_after).toFixed(2),
      },
      agent: { name: p.agent_name, code: p.staff_code },
    };
    const row = await trx
      .insertInto('generated_documents')
      .values({
        document_no: documentNo,
        template_id: template.id,
        loan_id: p.loan_id,
        application_id: p.application_id,
        application_member_id: p.application_member_id,
        payment_id: paymentId,
        data_snapshot: JSON.stringify(data),
        status: 'queued',
        generated_by: ctx.principal!.userId,
      })
      .returning(['id', 'document_no'])
      .executeTakeFirstOrThrow();
    await this.audit.write(ctx, { action: 'document.queue', entityType: 'generated_document', entityId: row.id, after: { template: `${code} v${template.version}`, payment_id: paymentId, receipt_no: p.receipt_no, ...variant } }, trx);
    return { template_code: code, id: row.id, document_no: row.document_no, status: 'queued' };
  }

  /** Call only after the queuing transaction has committed. */
  renderQueued(ids: string[]) {
    for (const id of ids) {
      if (this.inFlight.has(id)) continue;
      this.inFlight.add(id);
      const job = this.render(id).finally(() => {
        this.running.delete(job);
        this.inFlight.delete(id);
      });
      this.running.add(job);
    }
  }

  private async render(id: string): Promise<void> {
    let attempts = 0;
    try {
      const d = await this.db
        .selectFrom('generated_documents as g')
        .innerJoin('document_templates as t', 't.id', 'g.template_id')
        .select(['g.id', 'g.document_no', 'g.data_snapshot', 'g.status', 't.code', 't.version', 't.language', 't.html_body', 't.css_body', 't.field_schema', 't.page_setup'])
        .where('g.id', '=', id)
        .executeTakeFirstOrThrow();
      if (d.status !== 'queued') return;
      attempts = (await this.db
        .updateTable('generated_documents')
        .set((eb) => ({ attempts: eb('attempts', '+', 1), last_attempt_at: new Date() }))
        .where('id', '=', id)
        .returning('attempts')
        .executeTakeFirstOrThrow()).attempts;
      const t: TemplateVersion = {
        code: d.code,
        version: d.version,
        language: d.language as TemplateVersion['language'],
        html_body: d.html_body,
        css_body: d.css_body,
        field_schema: d.field_schema as unknown as FieldSchema,
        page_setup: d.page_setup as unknown as PageSetup,
      };
      const bytes = await this.pdf.render(renderHtml(t, d.data_snapshot));
      const key = this.storage.newKey('pdf');
      await this.storage.write(key, bytes);
      const fileId = randomUUID();
      try {
        await this.db.transaction().execute(async (trx) => {
          await trx
            .insertInto('files')
            .values({
              id: fileId,
              storage_key: key,
              original_name: `${d.document_no}.pdf`,
              mime_type: 'application/pdf',
              size_bytes: String(bytes.length),
              sha256: createHash('sha256').update(bytes).digest('hex'),
              classification: 'generated_document',
              // Our own output from our own template and data: nothing to scan.
              scan_status: 'clean',
              uploaded_by: null,
            })
            .execute();
          await trx.updateTable('generated_documents').set({ status: 'ready', file_id: fileId, error_message: null }).where('id', '=', id).where('status', '=', 'queued').execute();
          await this.audit.write(null, { action: 'document.ready', entityType: 'generated_document', entityId: id, after: { file_id: fileId, size_bytes: bytes.length } }, trx);
        });
      } catch (e) {
        await this.storage.remove(key);
        throw e;
      }
    } catch (e) {
      if (e instanceof PdfUnavailable && attempts < MAX_ATTEMPTS) {
        // Not the document's fault: it stays queued, visibly, and the retry loop tries again.
        this.log.error(`document ${id} not rendered (attempt ${attempts}): pdf service unavailable; stays queued`);
        await this.db.updateTable('generated_documents').set({ error_message: `pdf service unavailable (attempt ${attempts}); retrying` }).where('id', '=', id).where('status', '=', 'queued').execute();
        return;
      }
      const message = e instanceof AppError ? e.code : (e as Error).message;
      this.log.error(`document ${id} failed to render: ${message}`);
      await this.db.updateTable('generated_documents').set({ status: 'failed', error_message: message.slice(0, 500) }).where('id', '=', id).where('status', '=', 'queued').execute();
      await this.audit.write(null, { action: 'document.failed', entityType: 'generated_document', entityId: id, after: { error: message.slice(0, 500) } });
    }
  }

  // ---------- Snapshots ----------

  private lender(db: Executor = this.db) {
    return this.company.forPapers(db);
  }

  private rateLabel(p: PolicyRow, value: string) {
    return p.code.startsWith('DUMMY') ? `DUMMY ${value}` : value;
  }

  private async snapshot(trx: Executor, code: LoanDocumentCode, loanId: string, document: { document_no: string; template_label: string }) {
    const l = await trx
      .selectFrom('loans as l')
      .innerJoin('customers as c', 'c.id', 'l.customer_id')
      .innerJoin('loan_applications as a', 'a.id', 'l.application_id')
      .innerJoin('loan_products as p', 'p.id', 'a.product_id')
      .innerJoin('loan_terms as t', 't.loan_id', 'l.id')
      .leftJoin('groups as g', 'g.id', 'l.group_id')
      .select([
        'l.id',
        'l.loan_no',
        'l.sanctioned_amount',
        'l.sanctioned_at',
        'l.branch_id',
        'l.application_member_id',
        'c.id as customer_id',
        'c.customer_code',
        'c.full_name',
        'a.application_no',
        'a.proposed_first_due_date',
        'p.name as product_name',
        'p.repayment_frequency',
        't.interest_policy_id',
        't.tenure_weeks',
        'g.name as group_name',
      ])
      .where('l.id', '=', loanId)
      .executeTakeFirstOrThrow();
    const policy = (await loadPolicy(trx, l.interest_policy_id))!;
    const customer = { customer_code: l.customer_code, full_name: l.full_name };
    const amount = new Decimal(l.sanctioned_amount).toFixed(2);
    const current = await this.currentSchedule(trx, loanId);
    if (code === 'SANCTION_LETTER' || code === 'TERMS_STATEMENT') {
      // Before money moves the schedule is a preview from the proposed first due date (Q-27).
      const preview = current ? null : l.proposed_first_due_date ? build(policy, amount, l.tenure_weeks, String(l.proposed_first_due_date).slice(0, 10), await workingCalendar(trx, this.settings, l.branch_id, policy.holiday_rule)) : null;
      const rows = current ?? preview?.schedule.instalments.map((i) => ({ instalment_no: i.number, due_date: i.dueDate, principal: i.principal, interest: i.interest, total: i.total, balance: i.principalLeft })) ?? [];
      const totalInterest = rows.reduce((s, r) => s.plus(r.interest), new Decimal(0));
      const terms = await trx.selectFrom('loan_terms').select(['effective_annual_rate_pct', 'processing_fee']).where('loan_id', '=', loanId).executeTakeFirstOrThrow();
      const base = { document, lender: await this.lender(trx), customer, application: { application_no: l.application_no } };
      if (code === 'SANCTION_LETTER') {
        return {
          ...base,
          sanction: { date: todayIst(l.sanctioned_at as Date) },
          loan: {
            product_name: l.product_name,
            amount,
            interest_method: policy.method,
            interest_rate: this.rateLabel(policy, new Decimal(policy.annual_rate_pct).toFixed(2)),
            tenure: l.tenure_weeks,
            frequency: l.repayment_frequency,
            instalment_amount: rows[0]?.total ?? null,
            first_due_date: rows[0]?.due_date ?? null,
            processing_fee: feeAmount(policy, amount),
          },
        };
      }
      return {
        ...base,
        loan: {
          amount,
          interest_method: policy.method,
          interest_rate: this.rateLabel(policy, new Decimal(policy.annual_rate_pct).toFixed(2)),
          effective_annual_rate: this.rateLabel(policy, new Decimal(terms.effective_annual_rate_pct).toFixed(2)),
          total_fees: new Decimal(terms.processing_fee).toFixed(2),
          total_interest: rows.length ? totalInterest.toFixed(2) : null,
          total_payable: rows.length ? totalInterest.plus(amount).toFixed(2) : null,
          tenure: l.tenure_weeks,
          frequency: l.repayment_frequency,
        },
        schedule: rows,
      };
    }
    if (code === 'CLOSURE_CERTIFICATE') {
      // §18.7: issued when everything is paid. Figures come from the ledger, not from the cache.
      const closed = await trx.selectFrom('loans').select(['status', 'closed_at', 'activated_at']).where('id', '=', loanId).executeTakeFirstOrThrow();
      if (closed.status !== 'closed' || !closed.closed_at) throw new AppError(409, 'invalid_transition', { detail: 'The no-dues certificate is issued only for a closed loan' });
      const paid = await trx
        .selectFrom('payment_allocations as a')
        .innerJoin('payments as p', 'p.id', 'a.payment_id')
        .select((eb) => eb.fn.coalesce(eb.fn.sum<string>('a.amount'), sql<string>`0`).as('n'))
        .where('p.loan_id', '=', loanId)
        .executeTakeFirstOrThrow();
      const bal = await trx.selectFrom('v_loan_balances').select(['principal_outstanding', 'interest_due_unpaid', 'fees_due_unpaid', 'penalty_due_unpaid']).where('loan_id', '=', loanId).executeTakeFirstOrThrow();
      const outstanding = new Decimal(String(bal.principal_outstanding)).plus(String(bal.interest_due_unpaid)).plus(String(bal.fees_due_unpaid)).plus(String(bal.penalty_due_unpaid));
      const closedOn = todayIst(closed.closed_at as Date);
      return {
        document,
        lender: await this.lender(trx),
        customer,
        loan: { loan_no: l.loan_no, amount, disbursed_on: closed.activated_at ? todayIst(closed.activated_at as Date) : null, closed_on: closedOn, total_repaid: new Decimal(String(paid.n)).toFixed(2), outstanding: outstanding.toFixed(2) },
        certificate: { issued_on: todayIst() },
      };
    }
    if (code === 'DISBURSEMENT_ACK') {
      const d = await trx
        .selectFrom('disbursements as d')
        .innerJoin('disbursement_transactions as x', (j) => j.onRef('x.disbursement_id', '=', 'd.id').on('x.result', '=', 'successful'))
        .innerJoin('users as u', 'u.id', 'x.recorded_by')
        .select(['d.net_amount', 'd.payment_method', 'x.transaction_reference', 'x.occurred_at', 'u.full_name'])
        .where('d.loan_id', '=', loanId)
        .where('d.status', '=', 'successful')
        .executeTakeFirst();
      if (!d) throw new AppError(409, 'invalid_transition', { detail: 'The acknowledgement is generated after a successful disbursement' });
      return {
        document,
        lender: await this.lender(trx),
        customer,
        group: { name: l.group_name },
        loan: { loan_no: l.loan_no },
        disbursement: { amount: new Decimal(d.net_amount).toFixed(2), disbursed_at: (d.occurred_at as Date).toISOString(), mode: d.payment_method, reference: d.transaction_reference, by_name: d.full_name, by_code: null },
      };
    }
    return this.applicationForm(trx, l.application_member_id, l.customer_id, document);
  }

  /**
   * INCOME_GEN_APPLICATION: the borrower's application form as captured (§14.2). Identity
   * numbers are the masked copies only (rule 5); fields not captured print blank.
   */
  private async applicationForm(trx: Executor, memberId: string, customerId: string, document: { document_no: string; template_label: string }) {
    const c0 = await trx.selectFrom('customers').select(['customer_code', 'full_name']).where('id', '=', customerId).executeTakeFirstOrThrow();
    const customer = { customer_code: c0.customer_code, full_name: c0.full_name };
    const m = await trx
      .selectFrom('application_members as m')
      .innerJoin('loan_applications as a', 'a.id', 'm.application_id')
      .innerJoin('customers as c', 'c.id', 'm.customer_id')
      .innerJoin('branches as b', 'b.id', 'a.branch_id')
      .leftJoin('centers as ce', 'ce.id', 'a.center_id')
      .leftJoin('groups as g', 'g.id', 'a.group_id')
      .leftJoin('income_assessments as ia', 'ia.id', 'm.income_assessment_id')
      .select([
        'm.cycle_type',
        'm.requested_amount',
        'a.application_no',
        'a.submitted_at',
        'a.created_at',
        'b.name as branch_name',
        'b.city as branch_city',
        'ce.name as center_name',
        'g.rc_no',
        'g.vc_no',
        'c.date_of_birth',
        'c.marital_status',
        'c.father_name',
        'c.father_dob',
        'c.spouse_name',
        'c.spouse_dob',
        'c.primary_mobile',
        'ia.family_size',
        'ia.earning_members',
        'ia.dependent_members',
        'ia.household_annual_income',
      ])
      .where('m.id', '=', memberId)
      .executeTakeFirstOrThrow();
    const ids = await trx.selectFrom('customer_identifiers').select(['id_type', 'masked_value']).where('customer_id', '=', customerId).where('superseded_at', 'is', null).execute();
    const addr = await trx
      .selectFrom('customer_addresses')
      .select(['door_number', 'street', 'area', 'landmark', 'city', 'village', 'state', 'pin_code', 'residence_years', 'ownership_status'])
      .where('customer_id', '=', customerId)
      .where('address_type', '=', 'present')
      .where('is_current', '=', true)
      .executeTakeFirst();
    const dob = String(m.date_of_birth).slice(0, 10);
    return {
      document: { ...document, agent_copy: false },
      lender: { legal_name: (await this.lender(trx)).legal_name },
      application: { application_no: m.application_no, application_date: todayIst((m.submitted_at ?? m.created_at) as Date) },
      branch: { name: m.branch_name, city: m.branch_city },
      center: { name: m.center_name },
      group: { rc_no: m.rc_no, vc_no: m.vc_no },
      identifiers: { aadhaar: ids.find((i) => i.id_type === 'aadhaar')?.masked_value ?? null, pan: ids.find((i) => i.id_type === 'pan')?.masked_value ?? null },
      member: { cycle_type: m.cycle_type },
      customer: {
        ...customer,
        date_of_birth: dob,
        age: ageOn(dob, todayIst()),
        marital_status: m.marital_status,
        father_name: m.father_name,
        father_dob: m.father_dob ? String(m.father_dob).slice(0, 10) : null,
        spouse_name: m.spouse_name,
        spouse_dob: m.spouse_dob ? String(m.spouse_dob).slice(0, 10) : null,
        primary_mobile: m.primary_mobile,
      },
      address: addr ? { door_no: addr.door_number, street: addr.street, area: addr.area, landmark: addr.landmark, city: addr.city, village: addr.village, state: addr.state, pin_code: addr.pin_code, residence_years: addr.residence_years === null ? null : Number(addr.residence_years), ownership_status: addr.ownership_status } : {},
      loan: { amount_applied: new Decimal(m.requested_amount).toFixed(2), amount_other: !FORM_AMOUNTS.includes(new Decimal(m.requested_amount).toFixed(2)) },
      family: { family_size: m.family_size, earning_members: m.earning_members, dependent_members: m.dependent_members, members: [] },
      income: { band: null },
    };
  }

  /**
   * On-demand PDF for a customer: builds a snapshot from registration data (no application needed)
   * and renders the latest INCOME_GEN_APPLICATION template. Used by the Download button on the
   * customer profile once registration is complete.
   */
  async renderCustomerApplicationPdf(principal: Principal, customerId: string): Promise<{ bytes: Buffer; filename: string }> {
    if ((await this.scope.customerAccess(principal, customerId)) !== 'full') throw notFound();
    const template = await this.latestTemplate('INCOME_GEN_APPLICATION');
    if (!template) throw new AppError(409, 'template_not_active', { detail: 'No INCOME_GEN_APPLICATION template is loaded' });

    const c = await this.db.selectFrom('customers').selectAll().where('id', '=', customerId).executeTakeFirstOrThrow();
    const branchRow = await this.db.selectFrom('branches').select(['name', 'city', 'code', 'address']).where('id', '=', c.branch_id).executeTakeFirstOrThrow();
    const centerRow = c.center_id ? await this.db.selectFrom('centers').select(['name', 'code', 'meeting_weekday', 'meeting_time']).where('id', '=', c.center_id).executeTakeFirst() : null;
    const idsRows = await this.db.selectFrom('customer_identifiers').select(['id_type', 'masked_value']).where('customer_id', '=', customerId).where('superseded_at', 'is', null).execute();
    const addr = await this.db
      .selectFrom('customer_addresses')
      .select(['door_number', 'street', 'area', 'landmark', 'city', 'village', 'state', 'pin_code', 'residence_years', 'ownership_status'])
      .where('customer_id', '=', customerId)
      .where('address_type', '=', 'present')
      .where('is_current', '=', true)
      .executeTakeFirst();
    const nominee = await this.db
      .selectFrom('nominees')
      .select(['full_name', 'relationship', 'age_at_capture'])
      .where('customer_id', '=', customerId)
      .where('is_current', '=', true)
      .executeTakeFirst();
    const guarantor = await this.db.selectFrom('co_borrowers').select(['full_name', 'relationship']).where('customer_id', '=', customerId).where('is_current', '=', true).executeTakeFirst();
    const family = await this.db
      .selectFrom('family_members')
      .select(['serial_no', 'full_name', 'age', 'relationship', 'education', 'occupation', 'is_earning'])
      .where('customer_id', '=', customerId)
      .orderBy('serial_no')
      .execute();
    const income = await this.db
      .selectFrom('income_assessments')
      .select(['area_type', 'family_size', 'earning_members', 'dependent_members', 'customer_monthly_income', 'household_annual_income'])
      .where('customer_id', '=', customerId)
      .orderBy('assessed_at', 'desc')
      .executeTakeFirst();
    const housing = await this.db.selectFrom('housing_assessments').selectAll().where('customer_id', '=', customerId).orderBy('assessed_at', 'desc').executeTakeFirst();
    const assets = await this.db.selectFrom('customer_assets').select(['asset_type']).where('customer_id', '=', customerId).execute();
    const lender = await this.lender(this.db);
    const dob = String(c.date_of_birth).slice(0, 10);

    const snapshot = {
      document: { document_no: `NWD-ONDEMAND-${customerId.slice(0, 8)}`, template_label: `${template.code} v${template.version}`, agent_copy: false, date: todayIst() },
      lender: { legal_name: lender.legal_name },
      application: { application_no: null, application_date: todayIst() },
      branch: { name: branchRow.name, city: branchRow.city, code: branchRow.code, address: branchRow.address },
      center: { name: centerRow?.name ?? null, code: centerRow?.code ?? null },
      group: { rc_no: null, vc_no: null, name: null, group_code: null, member_count: null },
      identifiers: {
        aadhaar: idsRows.find((i) => i.id_type === 'aadhaar')?.masked_value ?? null,
        pan: idsRows.find((i) => i.id_type === 'pan')?.masked_value ?? null,
      },
      member: { cycle_type: 'first' },
      customer: {
        customer_code: c.customer_code,
        full_name: c.full_name,
        date_of_birth: dob,
        age: ageOn(dob, todayIst()),
        marital_status: c.marital_status,
        father_name: c.father_name,
        father_dob: c.father_dob ? String(c.father_dob).slice(0, 10) : null,
        spouse_name: c.spouse_name,
        spouse_dob: c.spouse_dob ? String(c.spouse_dob).slice(0, 10) : null,
        primary_mobile: c.primary_mobile,
        photo: null,
      },
      demographics: { religion: null, caste_category: null },
      address: addr
        ? { door_no: addr.door_number, street: addr.street, area: addr.area, landmark: addr.landmark, city: addr.city, village: addr.village, state: addr.state, pin_code: addr.pin_code, residence_years: addr.residence_years === null ? null : Number(addr.residence_years), ownership_status: addr.ownership_status, owned_by: null }
        : {},
      housing: housing ?? {},
      assets: Object.fromEntries((assets ?? []).map((a) => [a.asset_type, true])),
      nominee: nominee ? { full_name: nominee.full_name, relationship: nominee.relationship, age: nominee.age_at_capture } : {},
      // The paper says Guarantor; it is the co-borrower (C-08).
      guarantor: guarantor ? { full_name: guarantor.full_name, ...onPaper(guarantor.relationship), date_of_birth: null } : {},
      loan: { amount_applied: null, amount_other: false },
      family: { family_size: income?.family_size ?? null, earning_members: income?.earning_members ?? null, dependent_members: income?.dependent_members ?? null, members: family ?? [] },
      // The income band is ticked by the audit officer on paper (the form says so).
      income: { band: null },
      // The Credit Manager takes these at the payout (C-08): the lines stay empty for the pen.
      bank: {},
      terms: { clauses: [], undertaking_body: null },
    };
    const html = renderHtml(template, snapshot);
    const bytes = await this.pdf.render(html);
    return { bytes, filename: `application-${c.customer_code}.pdf` };
  }

  /**
   * On-demand loan card PDF: used by the Download button on the loan detail once approved/active.
   */
  async renderLoanCardPdf(principal: Principal, loanId: string): Promise<{ bytes: Buffer; filename: string }> {
    if (!(await this.scope.loanVisible(principal, loanId))) throw notFound();
    const template = await this.latestTemplate('LOAN_CARD');
    if (!template) throw new AppError(409, 'template_not_active', { detail: 'No LOAN_CARD template is loaded' });

    const loan = await this.db
      .selectFrom('loans as l')
      .innerJoin('customers as c', 'c.id', 'l.customer_id')
      .leftJoin('loan_applications as a', 'a.id', 'l.application_id')
      .leftJoin('groups as g', 'g.id', 'a.group_id')
      .leftJoin('branches as b', 'b.id', 'l.branch_id')
      .leftJoin('centers as ce', 'ce.id', 'a.center_id')
      .select([
        'l.loan_no', 'l.sanctioned_amount', 'l.disbursed_amount', 'l.activated_at', 'l.status',
        'c.full_name as customer_name', 'c.customer_code', 'c.primary_mobile', 'c.alternate_mobile',
        'g.name as group_name', 'g.group_code',
        'b.name as branch_name', 'b.code as branch_code', 'b.address as branch_address',
        'ce.name as center_name', 'ce.meeting_weekday', 'ce.meeting_time',
      ])
      .where('l.id', '=', loanId)
      .executeTakeFirstOrThrow();
    const guarantor = await this.db
      .selectFrom('loans as l')
      .innerJoin('application_members as m', 'm.id', 'l.application_member_id')
      // The one who signed for this loan, not whoever is the co-borrower today.
      .leftJoin('co_borrowers as b', 'b.id', 'm.co_borrower_id')
      .leftJoin('guarantors as g', 'g.id', 'm.guarantor_id')
      .select([sql<string | null>`coalesce(b.full_name, g.full_name)`.as('full_name'), sql<string | null>`coalesce(b.phone, g.phone)`.as('phone')])
      .where('l.id', '=', loanId)
      .executeTakeFirst();
    const schedule = (await this.currentSchedule(this.db, loanId)) ?? [];
    const terms = await this.db.selectFrom('loan_terms').select('processing_fee').where('loan_id', '=', loanId).executeTakeFirst();
    const lender = await this.lender(this.db);
    const memberCount = loan.group_code
      ? Number((await this.db.selectFrom('group_members').select((eb) => eb.fn.countAll<string>().as('n')).where('group_id', 'in', (eb) => eb.selectFrom('groups').select('id').where('group_code', '=', loan.group_code!)).where('left_on', 'is', null).executeTakeFirstOrThrow()).n)
      : null;
    const weekdays = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

    const firstEmi = schedule[0]?.due_date ?? null;
    const lastEmi = schedule.length ? schedule[schedule.length - 1]!.due_date : null;
    const snapshot = {
      document: { document_no: `NWD-LC-${loanId.slice(0, 8)}`, template_label: `${template.code} v${template.version}`, agent_copy: false, date: todayIst() },
      lender: { legal_name: lender.legal_name, contact_phones: lender.grievance_contact ?? '' },
      branch: { name: loan.branch_name, code: loan.branch_code, address: loan.branch_address },
      center: { name: loan.center_name, meeting_day: loan.meeting_weekday ? weekdays[loan.meeting_weekday] : '', meeting_time: loan.meeting_time ? String(loan.meeting_time).slice(0, 5) : '' },
      group: { name: loan.group_name ?? '', group_code: loan.group_code ?? '', member_count: memberCount ?? '' },
      customer: { customer_code: loan.customer_code, full_name: loan.customer_name, primary_mobile: loan.primary_mobile, alternate_mobile: loan.alternate_mobile ?? '', photo: null },
      guarantor: guarantor?.full_name ? { full_name: guarantor.full_name, phone: guarantor.phone ?? '' } : {},
      loan: {
        loan_no: loan.loan_no,
        amount: new Decimal(loan.disbursed_amount ?? loan.sanctioned_amount).toFixed(2),
        tenure_weeks: schedule.length,
        emi_mode: 'Weekly',
        // activated_at is a timestamp (a Date): String(date).slice(0, 10) gave 'Sat Oct 03', printed as 2001.
        disbursed_on: loan.activated_at ? todayIst(loan.activated_at as Date) : null,
        first_emi_date: firstEmi,
        end_emi_date: lastEmi,
        processing_charges: terms ? new Decimal(terms.processing_fee).toFixed(2) : null,
        // No document charge exists in the CRM (no policy given); the box stays blank.
        document_charges: null,
        payment_qr_label: loan.loan_no,
      },
      schedule: schedule.map((r, i) => ({
        instalment_no: r.instalment_no,
        due_date: r.due_date,
        due_day: r.due_date ? weekdays[new Date(r.due_date).getUTCDay() === 0 ? 7 : new Date(r.due_date).getUTCDay()] : '',
        outstanding_before: i === 0 ? new Decimal(loan.sanctioned_amount).toFixed(2) : schedule[i - 1]!.balance,
        principal: r.principal,
        interest: r.interest,
        total: r.total,
      })),
    };
    const html = renderHtml(template, snapshot);
    const bytes = await this.pdf.render(html);
    return { bytes, filename: `loan-card-${loan.loan_no}.pdf` };
  }

  /** Latest version of a template, regardless of status. Lets the on-demand downloads use draft versions. */
  private async latestTemplate(code: string): Promise<TemplateVersion | null> {
    const row = await this.db
      .selectFrom('document_templates')
      .select(['code', 'version', 'language', 'html_body', 'css_body', 'field_schema', 'page_setup'])
      .where('code', '=', code)
      .orderBy('version', 'desc')
      .executeTakeFirst();
    if (!row) return null;
    return {
      code: row.code,
      version: row.version,
      language: row.language as TemplateVersion['language'],
      html_body: row.html_body,
      css_body: row.css_body,
      field_schema: row.field_schema as unknown as FieldSchema,
      page_setup: row.page_setup as unknown as PageSetup,
    };
  }

  private async currentSchedule(db: Executor, loanId: string) {
    const rows = await db
      .selectFrom('repayment_instalments as i')
      .innerJoin('repayment_schedules as s', 's.id', 'i.schedule_id')
      .select(['i.instalment_no', 'i.due_date', 'i.principal_due', 'i.interest_due'])
      .where('i.loan_id', '=', loanId)
      .where('s.is_current', '=', true)
      .orderBy('i.instalment_no')
      .execute();
    if (!rows.length) return null;
    const sched = await db.selectFrom('repayment_schedules').select('principal_total').where('loan_id', '=', loanId).where('is_current', '=', true).executeTakeFirstOrThrow();
    let left = new Decimal(sched.principal_total);
    return rows.map((r) => {
      left = left.minus(r.principal_due);
      return {
        instalment_no: r.instalment_no,
        due_date: String(r.due_date).slice(0, 10),
        principal: new Decimal(r.principal_due).toFixed(2),
        interest: new Decimal(r.interest_due).toFixed(2),
        total: new Decimal(r.principal_due).plus(r.interest_due).toFixed(2),
        balance: left.toFixed(2),
      };
    });
  }

  // ---------- Endpoints ----------

  async generate(ctx: RequestContext, code: GeneratableTemplate, loanId: string) {
    if (!(await this.scope.loanVisible(ctx.principal!, loanId))) throw notFound();
    const q = await this.db.transaction().execute(async (trx) => {
      const loan = await trx.selectFrom('loans').select(['id', 'status']).where('id', '=', loanId).forUpdate().executeTakeFirstOrThrow();
      if (loan.status === 'cancelled') throw new AppError(409, 'invalid_transition', { detail: 'The loan is cancelled' });
      return this.queue(trx, ctx, code, loanId);
    });
    if (q.status === 'not_generated') throw new AppError(409, 'template_not_active', { detail: q.reason });
    this.renderQueued([q.id!]);
    return q;
  }

  async list(principal: Principal, q: z.infer<typeof generatedDocumentListQuery>) {
    if (!q.loan_id && !q.application_id) throw new AppError(422, 'validation_failed', { errors: [{ field: 'loan_id', message: 'Give a loan or an application' }] });
    if (q.loan_id && !(await this.scope.loanVisible(principal, q.loan_id))) throw notFound();
    if (q.application_id && !(await this.scope.applicationVisible(principal, q.application_id))) throw notFound();
    let base = this.db.selectFrom('generated_documents as g').innerJoin('document_templates as t', 't.id', 'g.template_id');
    if (q.loan_id) base = base.where('g.loan_id', '=', q.loan_id);
    if (q.application_id) base = base.where('g.application_id', '=', q.application_id);
    const rows = await base
      .select(['g.id', 'g.document_no', 'g.status', 'g.error_message', 'g.file_id', 'g.loan_id', 'g.application_id', 'g.application_member_id', 'g.generated_at', 'g.voided_at', 'g.void_reason', 't.code as template_code', 't.version as template_version'])
      .orderBy('g.generated_at', 'desc')
      .execute();
    const signed = rows.length
      ? await this.db
          .selectFrom('signed_documents')
          .select(['id', 'generated_document_id', 'signer_role', 'signer_name', 'signature_method', 'file_id', 'signed_on', 'uploaded_at'])
          .where('generated_document_id', 'in', rows.map((r) => r.id))
          .orderBy('uploaded_at')
          .execute()
      : [];
    return { data: rows.map((r) => ({ ...r, signed_copies: signed.filter((s) => s.generated_document_id === r.id) })) };
  }

  async addSignedCopy(ctx: RequestContext, documentId: string, b: z.infer<typeof signedCopyRequest>) {
    const d = await this.db.selectFrom('generated_documents').select(['id', 'loan_id', 'status']).where('id', '=', documentId).executeTakeFirst();
    if (!d || !d.loan_id || !(await this.scope.loanVisible(ctx.principal!, d.loan_id))) throw notFound();
    if (d.status !== 'ready') throw new AppError(409, 'not_signable', { detail: 'Only a generated document that is ready can be signed' });
    if (b.signed_on > todayIst()) throw new AppError(422, 'validation_failed', { errors: [{ field: 'signed_on', message: 'Cannot be in the future' }] });
    const f = await this.files.visible(ctx.principal!, b.file_id);
    if (!f) throw notFound();
    if (f.classification !== 'signed_document') throw new AppError(422, 'validation_failed', { errors: [{ field: 'file_id', message: 'Upload the scan as a signed document' }] });
    if (f.scan_status !== 'clean') throw conflict('file_not_ready');
    return this.db.transaction().execute(async (trx) => {
      const row = await trx
        .insertInto('signed_documents')
        .values({ generated_document_id: documentId, signer_role: b.signer_role, signer_name: b.signer_name, signature_method: b.signature_method, file_id: b.file_id, signed_on: b.signed_on, uploaded_by: ctx.principal!.userId })
        .returning(['id', 'signer_role', 'signed_on'])
        .executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'document.signed_copy', entityType: 'generated_document', entityId: documentId, after: { signer_role: b.signer_role, signature_method: b.signature_method, file_id: b.file_id } }, trx);
      return row;
    });
  }

  /** Template codes in `required` that have no signed copy of a ready document for the loan. */
  async unsigned(db: Executor, loanId: string, required: string[]): Promise<string[]> {
    if (!required.length) return [];
    const have = await db
      .selectFrom('generated_documents as g')
      .innerJoin('document_templates as t', 't.id', 'g.template_id')
      .innerJoin('signed_documents as s', 's.generated_document_id', 'g.id')
      .select('t.code')
      .distinct()
      .where('g.loan_id', '=', loanId)
      .where('g.status', '=', 'ready')
      .where('t.code', 'in', required)
      .execute();
    return required.filter((c) => !have.some((h) => h.code === c));
  }
}

function ageOn(dob: string, today: string): number {
  const [y, m, d] = dob.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = today.split('-').map(Number) as [number, number, number];
  return ty - y - (tm < m || (tm === m && td < d) ? 1 : 0);
}
