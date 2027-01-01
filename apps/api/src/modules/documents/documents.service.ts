import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { FORM_NAMES, formName, KEPT_FORMS, PAY_WAYS, payWay, SIGNED_FORMS, type ApplicationFormsView, type FormCode, type GeneratableTemplate, type generatedDocumentListQuery, type KeptForm, type LoanCardView, type signedCopyRequest } from '@newwin/contracts';
import { readAllTemplates, renderBundle, renderHtml, type FieldSchema, type PageSetup, type TemplateFiles, type TemplateVersion } from '@newwin/documents';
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
import { build, feeAmount, loadPolicy, type PolicyRow, termsMissing } from '../loans/terms';
import { CompanyService } from '../organization/company.service';
import { PdfClient, PdfUnavailable } from '../templates/pdf.client';
import { splitOf } from '../collections/split';
import { FormDataService } from './form-data.service';

const RETRY_EVERY_MS = 30_000;
/** About an hour of 30 s retries; after that the document is marked failed (rule 8). */
const MAX_ATTEMPTS = 120;

export interface QueuedReceipt {
  template_code: 'PAYMENT_RECEIPT';
  id: string | null;
  document_no: string | null;
  status: 'queued' | 'not_generated';
  reason?: string;
}

/** Loan documents a person asks for, plus the closure certificate the system queues itself (§18.7). */
export type LoanDocumentCode = GeneratableTemplate | 'CLOSURE_CERTIFICATE' | 'GROUP_FORM';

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
type KeptCode = (typeof KEPT_FORMS)[number];
/** The app's own receipts: figures and the company's details, no legal wording. */
type ReceiptCode = 'PAYMENT_RECEIPT' | 'PAYOUT_RECEIPT';
const MODES: Readonly<Record<string, string>> = { cash: 'Cash', upi: 'UPI', bank_transfer: 'Bank' };
const isKept = (code: string): code is KeptCode => (KEPT_FORMS as readonly string[]).includes(code);
const notMade = (code: string) => `${formName(code)}: New Win has given no paper for this, so none is made`;

/** JSON with sorted keys, so a snapshot read back from the database compares equal to a fresh one. */
const canonical = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
/** What the paper says, without its own number and the age, which grows by itself. */
const said = (snapshot: unknown) => {
  const { document: _d, ...rest } = snapshot as { document?: unknown; customer?: Record<string, unknown> };
  return canonical({ ...rest, customer: rest.customer ? { ...rest.customer, age_digits: null } : undefined });
};

let shipped: Map<string, TemplateFiles> | null = null;
/** The forms that ship with the app. Read once. */
const shippedForm = (code: FormCode | ReceiptCode): TemplateFiles => {
  shipped ??= new Map(readAllTemplates().map((t) => [t.code, t]));
  const t = shipped.get(code);
  if (!t) throw new Error(`The form ${code} is missing from this build`);
  return t;
};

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
    private readonly files: FilesService,
    private readonly storage: FileStorage,
    private readonly pdf: PdfClient,
    private readonly company: CompanyService,
    private readonly forms: FormDataService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit() {
    if (this.config.env === 'test') return; // tests call retryQueued themselves
    this.timer = setInterval(() => void this.retryQueued().catch((e) => this.log.error(`retry loop failed: ${(e as Error).message}`)), RETRY_EVERY_MS);
    this.timer.unref();
  }

  /** What has been started is finished before the database closes. */
  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.drain();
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
    if (isKept(code)) return this.queueForLoan(trx, ctx, code, loanId);
    const template = code === 'PAYOUT_RECEIPT' ? await this.builtIn(trx, ctx, code) : await trx.selectFrom('document_templates').select(['id', 'version']).where('code', '=', code).where('status', '=', 'active').executeTakeFirst();
    // C-24: with the approval come the terms sheet and, when the approved figures differ, a new Tamil page and group form.
    if (!template && code === 'SANCTION_LETTER') return this.queueForLoan(trx, ctx, 'LOAN_TERMS_SHEET', loanId);
    if (!template) return { template_code: code, id: null, document_no: null, status: 'not_generated', reason: notMade(code) };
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

  /** A form of a loan. The papers of its application are made again only when what they say has changed. */
  private async queueForLoan(trx: Executor, ctx: RequestContext, code: KeptCode, loanId: string): Promise<QueuedDocument> {
    const loan = await trx.selectFrom('loans').select(['application_id', 'application_member_id']).where('id', '=', loanId).executeTakeFirstOrThrow();
    if (!(await trx.selectFrom('loan_terms').select('loan_id').where('loan_id', '=', loanId).executeTakeFirst())) throw termsMissing();
    if (code !== 'LOAN_TERMS_SHEET') {
      // Once made, a person asking again gets the paper there is: it may be signed already.
      const have = (await this.newest(trx, loan.application_id, code, loan.application_member_id)) ?? null;
      if (have && have.status !== 'failed') return { template_code: code, id: have.id, document_no: have.document_no, status: 'queued' };
      return this.keep(trx, ctx, code, { applicationId: loan.application_id, memberId: loan.application_member_id }, (no) => this.contents(trx, code, loan.application_id, loan.application_member_id, null, no));
    }
    await this.queueApplicationForms(trx, ctx, loan.application_id, ['TAMIL_LOAN_FORM', 'GROUP_FORM']);
    return this.keep(trx, ctx, code, { applicationId: loan.application_id, memberId: loan.application_member_id, loanId }, (no) => this.forms.terms(trx, loanId, no));
  }

  private contents(trx: Executor, code: KeptCode, applicationId: string, memberId: string, loanId: string | null, no: string): Promise<unknown> {
    if (code === 'GROUP_FORM') return this.forms.group(trx, applicationId, no);
    if (code === 'TAMIL_LOAN_FORM') return this.forms.tamil(trx, memberId, no);
    if (code === 'LOAN_TERMS_SHEET') return this.forms.terms(trx, loanId!, no);
    return this.forms.application(trx, { memberId }, no);
  }

  /**
   * C-24: at every submission the whole set is made at once, with nobody typing or switching anything on:
   * the application and the Tamil page of each member, and the group form. A paper that would say the same
   * is kept, with its signed copy; a changed one gets a new number and both are kept.
   */
  async queueApplicationForms(trx: Executor, ctx: RequestContext, applicationId: string, codes: KeptCode[] = ['INCOME_GEN_APPLICATION', 'TAMIL_LOAN_FORM', 'GROUP_FORM']): Promise<QueuedDocument[]> {
    const app = await trx.selectFrom('loan_applications').select('group_id').where('id', '=', applicationId).forUpdate().executeTakeFirstOrThrow();
    const out: QueuedDocument[] = [];
    for (const m of await this.forms.members(trx, applicationId))
      for (const code of codes) if (code !== 'GROUP_FORM') out.push(await this.keep(trx, ctx, code, { applicationId, memberId: m.id }, (no) => this.contents(trx, code, applicationId, m.id, null, no)));
    if (app.group_id && codes.includes('GROUP_FORM')) out.push(await this.keep(trx, ctx, 'GROUP_FORM', { applicationId }, (no) => this.forms.group(trx, applicationId, no)));
    return out;
  }

  private newest(db: Executor, applicationId: string, code: string, memberId?: string) {
    let q = db
      .selectFrom('generated_documents as g')
      .innerJoin('document_templates as t', 't.id', 'g.template_id')
      .select(['g.id', 'g.document_no', 'g.status', 'g.data_snapshot', 'g.template_id'])
      .where('g.application_id', '=', applicationId)
      .where('t.code', '=', code)
      .where('g.voided_at', 'is', null)
      .orderBy('g.generated_at', 'desc')
      .orderBy('g.document_no', 'desc')
      .limit(1);
    q = memberId ? q.where('g.application_member_id', '=', memberId) : q.where('g.application_member_id', 'is', null);
    return q.executeTakeFirst();
  }

  /** Saves a form unless the newest one already says the same. */
  private async keep(trx: Executor, ctx: RequestContext, code: KeptCode, of: { applicationId: string; memberId?: string; loanId?: string }, fill: (documentNo: string) => Promise<unknown>): Promise<QueuedDocument> {
    const last = await this.newest(trx, of.applicationId, code, of.memberId);
    const draft = await fill('');
    if (last && last.status !== 'failed' && said(last.data_snapshot) === said(draft)) return { template_code: code, id: last.id, document_no: last.document_no, status: 'queued' };
    const template = await this.builtIn(trx, ctx, code);
    const documentNo = await nextYearlyNumber(trx, 'document', 'NWD');
    const row = await trx
      .insertInto('generated_documents')
      .values({
        document_no: documentNo,
        template_id: template.id,
        loan_id: of.loanId ?? null,
        application_id: of.applicationId,
        application_member_id: of.memberId ?? null,
        data_snapshot: JSON.stringify({ ...(draft as object), document: { document_no: documentNo } }),
        status: 'queued',
        // Not now(): papers made in one transaction would all carry the same time.
        generated_at: sql<Date>`clock_timestamp()`,
        generated_by: ctx.principal!.userId,
      })
      .returning(['id', 'document_no'])
      .executeTakeFirstOrThrow();
    await this.audit.write(ctx, { action: 'document.queue', entityType: 'generated_document', entityId: row.id, after: { form: `${code} v${template.version}`, application_id: of.applicationId, application_member_id: of.memberId ?? null, loan_id: of.loanId ?? null, document_no: documentNo, replaces: last?.document_no ?? null } }, trx);
    return { template_code: code, id: row.id, document_no: row.document_no, status: 'queued' };
  }

  /** The row of a form that ships with the app, added the first time and whenever a new release changed the form. */
  private async builtIn(trx: Executor, ctx: RequestContext, code: KeptCode | ReceiptCode): Promise<{ id: string; version: number }> {
    const t = shippedForm(code);
    await sql`SELECT pg_advisory_xact_lock(hashtext(${`template:${code}`}))`.execute(trx);
    const last = await trx.selectFrom('document_templates').select(['id', 'version', 'status', 'built_in', 'html_body', 'css_body', 'field_schema', 'page_setup']).where('code', '=', code).orderBy('version', 'desc').limit(1).executeTakeFirst();
    const same = last && last.html_body === t.html_body && last.css_body === t.css_body && canonical(last.field_schema) === canonical(t.field_schema) && canonical(last.page_setup) === canonical(t.page_setup);
    if (same && last.status === 'active') return last;
    await trx.updateTable('document_templates').set({ status: 'retired', built_in: true }).where('code', '=', code).where('status', '=', 'active').execute();
    const row = same
      ? await trx.updateTable('document_templates').set({ status: 'active', built_in: true }).where('id', '=', last.id).returning(['id', 'version']).executeTakeFirstOrThrow()
      : await trx
          .insertInto('document_templates')
          .values({ code, version: (last?.version ?? 0) + 1, name: t.name, language: t.language, html_body: t.html_body, css_body: t.css_body, field_schema: JSON.stringify(t.field_schema), page_setup: JSON.stringify(t.page_setup), status: 'active', built_in: true, created_by: ctx.principal!.userId })
          .returning(['id', 'version'])
          .executeTakeFirstOrThrow();
    await this.audit.write(ctx, { action: 'document.form_version', entityType: 'document_template', entityId: row.id, after: { code, version: row.version } }, trx);
    return row;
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
   * A receipt for a posted payment (§23.6). `variant` marks a reprint DUPLICATE or a reversed receipt VOID.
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
        'p.paid_by_name',
        'p.collected_at',
        'l.id as loan_id',
        'l.loan_no',
        'l.application_id',
        'l.application_member_id',
        'c.customer_code',
        'c.full_name',
        'u.full_name as agent_name',
        'g.name as group_name',
        'b.name as business_name',
        'r.receipt_no',
        'r.outstanding_after',
      ])
      .where('p.id', '=', paymentId)
      .executeTakeFirstOrThrow();
    const code = 'PAYMENT_RECEIPT';
    const template = await this.builtIn(trx, ctx, code);
    const money = await splitOf(trx, p.loan_id, paymentId);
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
      document: { document_no: documentNo },
      lender: await this.lender(trx),
      customer: { customer_code: p.customer_code, full_name: p.full_name },
      loan: { loan_no: p.loan_no, group: p.group_name ?? '', business: p.business_name ?? '' },
      receipt: {
        receipt_no: p.receipt_no,
        duplicate: variant.duplicate,
        void: variant.void,
        received_at: (p.collected_at as Date).toISOString(),
        payment_label: lo === null ? '' : `${lo === hi ? lo : `${lo} to ${hi}`} of ${Number(count.n)}`,
        amount: new Decimal(p.amount).toFixed(2),
        ...money,
        principal: sumOf('principal'),
        interest: sumOf('interest'),
        mode: MODES[p.payment_mode] ?? p.payment_mode,
        reference: p.transaction_reference ?? '',
        paid_by_name: p.paid_by_name ?? '',
        balance: new Decimal(p.outstanding_after).toFixed(2),
      },
      agent: { name: p.agent_name },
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

  /** Call only after the queuing transaction has committed. The other waiting papers of the same application go with them. */
  renderQueued(ids: string[]) {
    if (!ids.length) return;
    const all = this.withSiblings(ids)
      .catch((e) => {
        this.log.error(`could not look for waiting papers: ${(e as Error).message}`);
        return ids;
      })
      .then((found) => this.start(found))
      .finally(() => this.running.delete(all));
    this.running.add(all);
  }

  private async withSiblings(ids: string[]): Promise<string[]> {
    const rows = await this.db
      .selectFrom('generated_documents')
      .select('id')
      .where('status', '=', 'queued')
      .where('attempts', '=', 0)
      .where('application_id', 'in', (eb) => eb.selectFrom('generated_documents').select('application_id').where('id', 'in', ids).where('application_id', 'is not', null))
      .execute();
    return [...new Set([...ids, ...rows.map((r) => r.id)])];
  }

  private start(ids: string[]) {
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
      const bytes = await this.pdf.render(renderHtml(t, await this.forms.withPictures(d.data_snapshot)));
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
        'p.name as product_name',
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
      // The due dates follow from the day the money is given, so before that the amounts are final and the dates are not.
      const planned = current ? null : build(policy, amount, l.tenure_weeks!, todayIst(l.sanctioned_at as Date), { holidays: [], weeklyOffDays: [] }).schedule.instalments;
      const rows = current ?? planned!.map((i) => ({ instalment_no: i.number, due_date: null, principal: i.principal, interest: i.interest, total: i.total, balance: i.principalLeft }));
      const totalInterest = rows.reduce((s, r) => s.plus(r.interest), new Decimal(0));
      const terms = await trx.selectFrom('loan_terms').select(['effective_annual_rate_pct', 'processing_fee', 'document_charge']).where('loan_id', '=', loanId).executeTakeFirstOrThrow();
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
            frequency: PAY_WAYS[payWay(policy.periods_per_year)].label,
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
          total_fees: new Decimal(terms.processing_fee).plus(terms.document_charge).toFixed(2),
          total_interest: totalInterest.toFixed(2),
          total_payable: totalInterest.plus(amount).toFixed(2),
          tenure: l.tenure_weeks,
          frequency: PAY_WAYS[payWay(policy.periods_per_year)].label,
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
    if (code === 'PAYOUT_RECEIPT') {
      const d = await trx
        .selectFrom('disbursements as d')
        .innerJoin('disbursement_transactions as x', (j) => j.onRef('x.disbursement_id', '=', 'd.id').on('x.result', '=', 'successful'))
        .innerJoin('users as u', 'u.id', 'x.recorded_by')
        .select(['d.disbursement_no', 'd.net_amount', 'd.payment_method', 'd.charges', 'd.charges_mode', 'x.transaction_reference', 'x.occurred_at', 'u.full_name'])
        .where('d.loan_id', '=', loanId)
        .where('d.status', '=', 'successful')
        .executeTakeFirst();
      if (!d) throw new AppError(409, 'invalid_transition', { detail: 'The payout receipt is made after the money is given' });
      const charges = ((d.charges ?? []) as unknown as { name: string; amount: string }[]).map(({ name, amount }) => ({ name, amount }));
      return {
        document: { document_no: document.document_no },
        lender: await this.lender(trx),
        customer,
        loan: { loan_no: l.loan_no, group: l.group_name ?? '' },
        payout: {
          no: d.disbursement_no,
          given_at: (d.occurred_at as Date).toISOString(),
          mode: MODES[d.payment_method] ?? d.payment_method,
          reference: d.transaction_reference ?? '',
          amount: new Decimal(d.net_amount).toFixed(2),
          has_charges: charges.length > 0,
          charges,
          charges_total: charges.reduce((t, x) => t.plus(x.amount), new Decimal(0)).toFixed(2),
          charges_mode: d.charges_mode ? (MODES[d.charges_mode] ?? d.charges_mode) : '',
          by_name: d.full_name,
        },
      };
    }
    throw new Error(`No contents for ${code}`);
  }

  /** The application of a customer who may have no loan yet: made from their details as they are now, and not kept. */
  async renderCustomerApplicationPdf(principal: Principal, customerId: string): Promise<{ bytes: Buffer; filename: string }> {
    if ((await this.scope.customerAccess(principal, customerId)) !== 'full') throw notFound();
    const data = await this.forms.application(this.db, { customerId }, '');
    const bytes = await this.pdf.render(renderHtml({ ...shippedForm('INCOME_GEN_APPLICATION'), version: 0 }, await this.forms.withPictures(data)));
    return { bytes, filename: `application-${data.customer.customer_code}.pdf` };
  }

  // ---------- Loan card (C-26: live, from the payments) ----------

  async card(principal: Principal, loanId: string): Promise<LoanCardView> {
    if (!(await this.scope.loanVisible(principal, loanId))) throw notFound();
    const { print: _p, ...view } = await this.forms.card(this.db, await this.memberOf(loanId));
    return view;
  }

  async renderLoanCardPdf(principal: Principal, loanId: string): Promise<{ bytes: Buffer; filename: string }> {
    if (!(await this.scope.loanVisible(principal, loanId))) throw notFound();
    return this.cardPdf(await this.memberOf(loanId));
  }

  /** The card of a member before there is a loan: the planned amounts, with no dates. */
  async renderMemberCardPdf(principal: Principal, applicationId: string, memberId: string) {
    const m = (await this.seen(principal, applicationId)).find((x) => x.id === memberId);
    if (!m) throw notFound();
    return this.cardPdf(memberId);
  }

  private async cardPdf(memberId: string) {
    const card = await this.forms.card(this.db, memberId);
    const bytes = await this.pdf.render(renderHtml({ ...shippedForm('LOAN_CARD'), version: 0 }, await this.forms.withPictures(card.print)));
    return { bytes, filename: `loan-card-${card.loan_no ?? card.customer.customer_code}.pdf` };
  }

  private async memberOf(loanId: string): Promise<string> {
    return (await this.db.selectFrom('loans').select('application_member_id').where('id', '=', loanId).executeTakeFirstOrThrow()).application_member_id;
  }

  // ---------- The Forms part of an application (C-24) ----------

  /** The members of an application whose own page this person may open. None at all is 404. */
  private async seen(principal: Principal, applicationId: string) {
    if (!(await this.scope.applicationVisible(principal, applicationId))) throw notFound();
    const out = [];
    for (const m of await this.forms.members(this.db, applicationId)) if ((await this.scope.customerAccess(principal, m.customer_id)) === 'full') out.push(m);
    if (!out.length) throw notFound();
    return out;
  }

  /** The papers of an application, newest first, with their signed copies. */
  private async papers(applicationId: string) {
    const rows = await this.db
      .selectFrom('generated_documents as g')
      .innerJoin('document_templates as t', 't.id', 'g.template_id')
      .select(['g.id', 'g.document_no', 'g.status', 'g.error_message', 'g.application_member_id', 't.code', sql<boolean>`coalesce((g.data_snapshot #>> '{form,sample}')::boolean, false)`.as('sample')])
      .where('g.application_id', '=', applicationId)
      .where('t.code', 'in', [...KEPT_FORMS])
      .where('g.voided_at', 'is', null)
      .orderBy('g.generated_at', 'desc')
      .orderBy('g.document_no', 'desc')
      .execute();
    const signed = rows.length ? await this.db.selectFrom('signed_documents').select(['id', 'generated_document_id', 'file_id', 'signed_on', 'uploaded_at']).where('generated_document_id', 'in', rows.map((r) => r.id)).orderBy('uploaded_at', 'desc').execute() : [];
    const copy = (id: string) => {
      const s = signed.find((x) => x.generated_document_id === id);
      return s ? { id: s.id, file_id: s.file_id, signed_on: String(s.signed_on).slice(0, 10), uploaded_at: (s.uploaded_at as Date).toISOString() } : null;
    };
    return (code: KeptCode, memberId: string | null, otherwise: 'after_approval' | 'missing'): KeptForm => {
      const [now, ...before] = rows.filter((r) => r.code === code && r.application_member_id === memberId);
      return {
        code,
        name: FORM_NAMES[code],
        status: now ? (now.status === 'ready' ? 'ready' : now.status === 'failed' ? 'failed' : 'making') : otherwise,
        id: now?.id ?? null,
        document_no: now?.document_no ?? null,
        error: now && now.status !== 'ready' ? now.error_message : null,
        sample: now?.sample ?? false,
        needs_signature: (SIGNED_FORMS as readonly string[]).includes(code),
        signed: now ? copy(now.id) : null,
        earlier: before.map((r) => ({ id: r.id, document_no: r.document_no, signed: copy(r.id) })),
      };
    };
  }

  async applicationForms(principal: Principal, applicationId: string): Promise<ApplicationFormsView> {
    const members = await this.seen(principal, applicationId);
    const a = await this.db.selectFrom('loan_applications as a').leftJoin('groups as g', 'g.id', 'a.group_id').select(['a.id', 'a.application_no', 'a.group_id', 'g.group_code', 'g.name']).where('a.id', '=', applicationId).executeTakeFirstOrThrow();
    const loans = await this.db.selectFrom('loans').select(['id', 'loan_no', 'status', 'application_member_id']).where('application_id', '=', applicationId).execute();
    const paper = await this.papers(applicationId);
    return {
      application_id: a.id,
      application_no: a.application_no,
      group: a.group_id ? { id: a.group_id, group_code: a.group_code!, name: a.name! } : null,
      members: members.map((m) => {
        const loan = loans.find((l) => l.application_member_id === m.id) ?? null;
        return {
          member_id: m.id,
          customer_id: m.customer_id,
          customer_code: m.customer_code,
          full_name: m.full_name,
          loan: loan ? { id: loan.id, loan_no: loan.loan_no, status: loan.status } : null,
          forms: [paper('INCOME_GEN_APPLICATION', m.id, 'missing'), paper('TAMIL_LOAN_FORM', m.id, 'missing'), paper('LOAN_TERMS_SHEET', m.id, loan ? 'missing' : 'after_approval')],
        };
      }),
      group_form: a.group_id ? paper('GROUP_FORM', null, 'missing') : null,
    };
  }

  /** For an application sent in before the forms made themselves, or a form that failed: makes what is missing, nothing else. */
  async makeMissing(ctx: RequestContext, applicationId: string): Promise<ApplicationFormsView> {
    await this.seen(ctx.principal!, applicationId);
    const ids = await this.db.transaction().execute(async (trx) => {
      const a = await trx.selectFrom('loan_applications').select(['status', 'submitted_at', 'group_id']).where('id', '=', applicationId).forUpdate().executeTakeFirstOrThrow();
      if (!a.submitted_at) throw new AppError(409, 'invalid_transition', { detail: 'The forms are made when the application is submitted' });
      const made: QueuedDocument[] = [];
      const missing = async (code: KeptCode, memberId: string | undefined, loanId?: string) => {
        const have = await this.newest(trx, applicationId, code, memberId);
        if (have && have.status !== 'failed') return;
        made.push(await this.keep(trx, ctx, code, { applicationId, ...(memberId ? { memberId } : {}), ...(loanId ? { loanId } : {}) }, (no) => this.contents(trx, code, applicationId, memberId ?? '', loanId ?? null, no)));
      };
      for (const m of await this.forms.members(trx, applicationId)) {
        await missing('INCOME_GEN_APPLICATION', m.id);
        await missing('TAMIL_LOAN_FORM', m.id);
        const loan = await trx.selectFrom('loans').select('id').where('application_member_id', '=', m.id).executeTakeFirst();
        if (loan) await missing('LOAN_TERMS_SHEET', m.id, loan.id);
      }
      if (a.group_id) await missing('GROUP_FORM', undefined);
      return made.map((d) => d.id!);
    });
    this.renderQueued(ids);
    return this.applicationForms(ctx.principal!, applicationId);
  }

  /** Every paper of the application in member order, each with its loan card as it is now, and the group form last. */
  async printAll(ctx: RequestContext, applicationId: string): Promise<{ bytes: Buffer; filename: string }> {
    const view = await this.applicationForms(ctx.principal!, applicationId);
    const items: { template: TemplateVersion; snapshot: unknown }[] = [];
    const add = async (f: KeptForm) => {
      if (f.id) items.push(await this.saved(f.id));
    };
    for (const m of view.members) {
      for (const f of m.forms) await add(f);
      items.push({ template: { ...shippedForm('LOAN_CARD'), version: 0 }, snapshot: await this.forms.withPictures((await this.forms.card(this.db, m.member_id)).print) });
    }
    if (view.group_form) await add(view.group_form);
    const bytes = await this.pdf.render(renderBundle(items, `Forms ${view.application_no}`));
    await this.audit.write(ctx, { action: 'document.print_all', entityType: 'application', entityId: applicationId, after: { papers: items.length } });
    return { bytes, filename: `forms-${view.application_no}.pdf` };
  }

  private async saved(documentId: string): Promise<{ template: TemplateVersion; snapshot: unknown }> {
    const d = await this.db.selectFrom('generated_documents as g').innerJoin('document_templates as t', 't.id', 'g.template_id').select(['g.data_snapshot', 't.code', 't.version', 't.language', 't.html_body', 't.css_body', 't.field_schema', 't.page_setup']).where('g.id', '=', documentId).executeTakeFirstOrThrow();
    return {
      template: { code: d.code, version: d.version, language: d.language as TemplateVersion['language'], html_body: d.html_body, css_body: d.css_body, field_schema: d.field_schema as unknown as FieldSchema, page_setup: d.page_setup as unknown as PageSetup },
      snapshot: await this.forms.withPictures(d.data_snapshot),
    };
  }

  /** The saved PDF of one paper. */
  async openPaper(ctx: RequestContext, documentId: string): Promise<{ bytes: Buffer; filename: string }> {
    const d = await this.reach(ctx.principal!, documentId);
    if (d.status !== 'ready' || !d.file_id) throw conflict('file_not_ready');
    const f = await this.db.selectFrom('files').select(['id', 'storage_key', 'is_encrypted']).where('id', '=', d.file_id).executeTakeFirstOrThrow();
    const bytes = await this.storage.open(f);
    await this.audit.write(ctx, { action: 'document.open', entityType: 'generated_document', entityId: d.id, after: { document_no: d.document_no } });
    return { bytes, filename: `${d.document_no}.pdf` };
  }

  /** A paper this person may open: of a loan they see, or of a member (or group) of an application they see. Else 404. */
  private async reach(principal: Principal, documentId: string) {
    const d = await this.db.selectFrom('generated_documents as g').leftJoin('application_members as m', 'm.id', 'g.application_member_id').select(['g.id', 'g.document_no', 'g.status', 'g.file_id', 'g.loan_id', 'g.application_id', 'g.application_member_id', 'm.customer_id', 'g.voided_at']).where('g.id', '=', documentId).executeTakeFirst();
    if (!d) throw notFound();
    if (d.loan_id) {
      if (!(await this.scope.loanVisible(principal, d.loan_id))) throw notFound();
    } else if (!d.application_id || !(await this.scope.applicationVisible(principal, d.application_id)) || (d.customer_id && (await this.scope.customerAccess(principal, d.customer_id)) !== 'full')) {
      throw notFound();
    }
    return d;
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
    // The papers made at the submission carry the member, not the loan, which came later.
    if (q.loan_id) base = base.where((eb) => eb.or([eb('g.loan_id', '=', q.loan_id!), eb('g.application_member_id', '=', eb.selectFrom('loans').select('application_member_id').where('id', '=', q.loan_id!))]));
    if (q.application_id) base = base.where('g.application_id', '=', q.application_id);
    const rows = await base
      .select(['g.id', 'g.document_no', 'g.status', 'g.error_message', 'g.file_id', 'g.loan_id', 'g.application_id', 'g.application_member_id', 'g.generated_at', 'g.voided_at', 'g.void_reason', 't.code as template_code', 't.version as template_version'])
      .orderBy('g.generated_at', 'desc')
      .orderBy('g.document_no', 'desc')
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
    const d = await this.reach(ctx.principal!, documentId);
    if (d.status !== 'ready') throw new AppError(409, 'not_signable', { detail: 'The form is still being made. Try again in a moment' });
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

  /**
   * Which of the required forms this member has not signed. Only the newest paper counts: when the approved
   * amount differs from the one signed, the new page must be signed. A sample wording never counts in production.
   */
  async unsigned(db: Executor, loanId: string, required: string[]): Promise<string[]> {
    if (!required.length) return [];
    const loan = await db.selectFrom('loans').select(['application_id', 'application_member_id']).where('id', '=', loanId).executeTakeFirstOrThrow();
    const missing: string[] = [];
    for (const code of required) {
      const d = await this.newest(db, loan.application_id, code, loan.application_member_id);
      const signed = d?.status === 'ready' ? await db.selectFrom('signed_documents').select('id').where('generated_document_id', '=', d.id).limit(1).executeTakeFirst() : null;
      const sample = (d?.data_snapshot as { form?: { sample?: boolean } } | undefined)?.form?.sample === true;
      if (!signed || (sample && this.config.env === 'production')) missing.push(code);
    }
    return missing;
  }
}
