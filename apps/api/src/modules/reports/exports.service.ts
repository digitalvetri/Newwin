import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { REPORT_TITLES, type ReportCode, type ReportFilters, counted, type reportExportRequest, rupees } from '@newwin/contracts';
import ExcelJS from 'exceljs';
import { createHash, randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { AppError, notFound } from '../../common/errors';
import { CONFIG, type AppConfig } from '../../config/config';
import { DATABASE, type Database } from '../../db/database';
import { FileStorage } from '../files/file-storage';
import { FilesService } from '../files/files.service';
import { SessionService } from '../auth/session.service';
import { CompanyService } from '../organization/company.service';
import { PdfClient, PdfUnavailable } from '../templates/pdf.client';
import { ReportsService, type ReportResult } from './reports.service';

const RETRY_EVERY_MS = 30_000;
/** About an hour of retries while the pdf service is down; then the export is marked failed (rule 8). */
const GIVE_UP_AFTER_MS = 60 * 60_000;

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
/** §22.4: a text cell that starts with = + - or @ is escaped so a spreadsheet never runs it. */
export const safeCell = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
const inr = (v: unknown) => Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

interface ExportRow {
  id: string;
  report_code: string;
  format: string;
  final: boolean;
  filters: unknown;
  requested_by: string;
  requested_at: Date | string;
}

/**
 * Report exports (§22.4, §27.25): a request is recorded and answered 202; the file is built after
 * the response and its outcome written once (report_export_results). A final export is refused
 * while the report does not reconcile (§22.3); a draft carries DRAFT on every page.
 */
@Injectable()
export class ExportsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Exports');
  private readonly inFlight = new Set<string>();
  private readonly running = new Set<Promise<void>>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly reports: ReportsService,
    private readonly audit: AuditService,
    private readonly company: CompanyService,
    private readonly files: FilesService,
    private readonly storage: FileStorage,
    private readonly pdf: PdfClient,
    private readonly sessions: SessionService,
  ) {}

  onModuleInit() {
    if (this.config.env === 'test') return;
    this.timer = setInterval(() => void this.retryQueued().catch((e) => this.log.error(`export retry failed: ${(e as Error).message}`)), RETRY_EVERY_MS);
    this.timer.unref();
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await Promise.allSettled([...this.running]);
  }

  /** Waits for exports started by this process (tests). */
  async drain() {
    await Promise.allSettled([...this.running]);
  }

  async request(ctx: RequestContext, code: string, b: z.infer<typeof reportExportRequest>) {
    const principal = ctx.principal!;
    const report = await this.reports.run(principal, code, b.filters);
    if (b.final && report.reconciliation && !report.reconciliation.matches) {
      throw new AppError(409, 'does_not_reconcile', { detail: `Difference ${rupees(report.reconciliation.difference)} between the report and the ledger; export a draft or correct the records first` });
    }
    const id = randomUUID();
    await this.db.transaction().execute(async (trx) => {
      await trx.insertInto('report_exports').values({ id, report_code: report.code, format: b.format, final: b.final, filters: JSON.stringify(b.filters), requested_by: principal.userId }).execute();
      await this.audit.write(ctx, { action: 'report.export', entityType: 'report_export', entityId: id, after: { report: report.code, format: b.format, final: b.final, filters: b.filters, rows: report.row_count } }, trx);
    });
    this.start(id, principal);
    return { job_id: id, status: 'queued' as const };
  }

  /** §27.25 GET /jobs/{id}: own jobs only. */
  async job(ctx: RequestContext, id: string) {
    const e = await this.db
      .selectFrom('report_exports as e')
      .leftJoin('report_export_results as r', 'r.export_id', 'e.id')
      .select(['e.id', 'e.report_code', 'e.format', 'e.final', 'e.requested_by', 'e.requested_at', 'r.status', 'r.file_id', 'r.row_count', 'r.error_message', 'r.finished_at'])
      .where('e.id', '=', id)
      .executeTakeFirst();
    if (!e || e.requested_by !== ctx.principal!.userId) throw notFound();
    const base = { id: e.id, report: e.report_code, format: e.format, final: e.final, requested_at: e.requested_at, row_count: e.row_count, finished_at: e.finished_at };
    if (!e.status) return { ...base, status: 'queued' as const };
    if (e.status === 'failed') return { ...base, status: 'failed' as const, error: e.error_message };
    const link = await this.files.issueViewLink(ctx, e.file_id!, `report ${e.report_code} export`);
    return { ...base, status: 'ready' as const, download_url: link.url, expires_in: link.expires_in };
  }

  /** Exports still queued after a restart or while the pdf service was down. */
  async retryQueued(olderThanMs = RETRY_EVERY_MS) {
    const cutoff = new Date(Date.now() - olderThanMs);
    const rows = await this.db
      .selectFrom('report_exports as e')
      .leftJoin('report_export_results as r', 'r.export_id', 'e.id')
      .innerJoin('users as u', 'u.id', 'e.requested_by')
      .select(['e.id', 'e.requested_by', 'u.full_name'])
      .where('r.export_id', 'is', null)
      .where('e.requested_at', '<', cutoff)
      .orderBy('e.requested_at')
      .limit(10)
      .execute();
    let started = 0;
    for (const x of rows) {
      if (this.inFlight.has(x.id)) continue;
      // The role the person has now decides what the file may hold.
      const access = await this.sessions.access(x.requested_by);
      const principal: Principal = { userId: x.requested_by, sessionId: '', fullName: x.full_name, ...access, agentId: access.seesAll ? null : x.requested_by, expiresAt: new Date(0), csrfToken: '' };
      this.start(x.id, principal);
      started += 1;
    }
    return started;
  }

  private start(id: string, principal: Principal) {
    if (this.inFlight.has(id)) return;
    this.inFlight.add(id);
    const job = this.build(id, principal).finally(() => {
      this.inFlight.delete(id);
      this.running.delete(job);
    });
    this.running.add(job);
  }

  private async build(id: string, principal: Principal): Promise<void> {
    const e = (await this.db.selectFrom('report_exports').selectAll().where('id', '=', id).executeTakeFirstOrThrow()) as ExportRow;
    try {
      const report = await this.reports.run(principal, e.report_code, e.filters as Partial<ReportFilters>);
      if (e.final && report.reconciliation && !report.reconciliation.matches) {
        // The records changed between the request and the build: never write a final file that does not reconcile.
        return await this.finish(id, { status: 'failed', error: `does_not_reconcile: difference ${rupees(report.reconciliation.difference)}` });
      }
      const meta = { generatedBy: principal.fullName, generatedAt: new Date(), final: e.final, lender: (await this.company.forPapers()).legal_name };
      const bytes = e.format === 'pdf' ? await this.pdf.render(this.html(report, meta)) : await this.xlsx(report, meta);
      const key = this.storage.newKey(e.format);
      await this.storage.write(key, bytes);
      const fileId = randomUUID();
      const name = `${report.code}_${report.range.from}_${report.range.to}${e.final ? '' : '_DRAFT'}.${e.format}`;
      try {
        await this.db.transaction().execute(async (trx) => {
          await trx
            .insertInto('files')
            .values({
              id: fileId,
              storage_key: key,
              original_name: name,
              mime_type: e.format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              size_bytes: String(bytes.length),
              sha256: createHash('sha256').update(bytes).digest('hex'),
              classification: 'financial',
              scan_status: 'clean', // our own output from our own data
              uploaded_by: e.requested_by,
              drive_allowed: false,
            })
            .execute();
          await trx.insertInto('report_export_results').values({ export_id: id, status: 'ready', file_id: fileId, row_count: report.row_count }).execute();
          await this.audit.write(null, { action: 'report.export_ready', entityType: 'report_export', entityId: id, after: { file_id: fileId, rows: report.row_count, bytes: bytes.length } }, trx);
        });
      } catch (err) {
        await this.storage.remove(key);
        throw err;
      }
    } catch (err) {
      const age = Date.now() - new Date(e.requested_at).getTime();
      if (err instanceof PdfUnavailable && age < GIVE_UP_AFTER_MS) {
        this.log.error(`export ${id} not built: pdf service unavailable; stays queued`);
        return;
      }
      const message = err instanceof AppError ? `${err.code}: ${err.message}` : (err as Error).message;
      this.log.error(`export ${id} failed: ${message}`);
      await this.finish(id, { status: 'failed', error: message });
    }
  }

  private async finish(id: string, r: { status: 'failed'; error: string }) {
    await this.db.insertInto('report_export_results').values({ export_id: id, status: r.status, error_message: r.error.slice(0, 500) }).onConflict((oc) => oc.column('export_id').doNothing()).execute();
    await this.audit.write(null, { action: 'report.export_failed', entityType: 'report_export', entityId: id, after: { error: r.error.slice(0, 500) } });
  }

  // ---------- Formats ----------

  private filterLines(report: ReportResult) {
    if (report.filter_words) return [['Period', `${report.range.from} to ${report.range.to}`], ...report.filter_words];
    const f = report.filters as Record<string, unknown>;
    return [['Period', `${report.range.from} to ${report.range.to}`], ...Object.entries(f).filter(([k, v]) => v !== undefined && k !== 'from' && k !== 'to').map(([k, v]) => [k.replace(/_/g, ' '), String(v)])];
  }

  /** §22.4 PDF: letterhead, filters, page numbers, generated-by and time. */
  html(report: ReportResult, meta: { generatedBy: string; generatedAt: Date; final: boolean; lender: string | null }) {
    const money = new Set(report.columns.filter((c) => c.type === 'money').map((c) => c.key));
    const rc = report.reconciliation;
    const stamp = meta.generatedAt.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
    const lender = meta.lender ?? 'DUMMY lender – legal name not filled in';
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
@page { size: A4 landscape; margin: 14mm 10mm 16mm 10mm;
  @bottom-left { content: "${esc(report.title)} · generated by ${esc(meta.generatedBy)} · ${esc(stamp)} IST"; font: 8pt sans-serif; color: #555; }
  @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 8pt sans-serif; color: #555; }
  ${meta.final ? '' : '@top-center { content: "DRAFT – NOT FINAL"; font: bold 10pt sans-serif; color: #b00020; }'} }
body { font: 9pt/1.35 sans-serif; color: #111; }
h1 { font-size: 14pt; margin: 0 0 2mm; } .lender { font-size: 11pt; font-weight: bold; }
table { width: 100%; border-collapse: collapse; } th, td { border-bottom: 0.2mm solid #ccc; padding: 1mm 1.5mm; text-align: left; vertical-align: top; }
th { background: #f1f1f1; } td.n, th.n { text-align: right; font-variant-numeric: tabular-nums; }
.box { border: 0.3mm solid #999; padding: 2mm; margin: 3mm 0; } .bad { border-color: #b00020; color: #b00020; }
.draft { position: fixed; top: 40%; left: 10%; font-size: 72pt; color: rgba(176,0,32,0.12); transform: rotate(-20deg); }
</style></head><body>
${meta.final ? '' : '<div class="draft">DRAFT</div>'}
<div class="lender">${esc(lender)}</div>
<h1>${esc(report.title)} report</h1>
<table style="width:auto;margin-bottom:3mm">${this.filterLines(report).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>
${rc && !rc.matches ? `<div class="box bad"><b>Does not reconcile.</b> Difference ₹${esc(inr(rc.difference))}.</div>` : ''}
<table><thead><tr>${report.columns.map((c) => `<th class="${money.has(c.key) || c.type === 'int' ? 'n' : ''}">${esc(c.label)}</th>`).join('')}</tr></thead><tbody>
${report.rows.map((r) => `<tr>${report.columns.map((c) => (money.has(c.key) ? `<td class="n">${esc(inr(r[c.key]))}</td>` : `<td class="${c.type === 'int' ? 'n' : ''}">${esc(r[c.key])}</td>`)).join('')}</tr>`).join('')}
</tbody></table>
<div class="box"><b>Totals</b> (${counted(report.row_count, 'row')})<table>${Object.entries(report.total_labels).map(([k, label]) => `<tr><td>${esc(label)}</td><td class="n">${typeof report.totals[k] === 'number' ? esc(report.totals[k]) : `₹${esc(inr(report.totals[k]))}`}</td></tr>`).join('')}</table></div>
${rc ? `<div class="box ${rc.matches ? '' : 'bad'}"><b>Principal check (§22.3)</b><table>
<tr><td>Opening principal</td><td class="n">${esc(inr(rc.opening_principal))}</td></tr>
<tr><td>+ Disbursed</td><td class="n">${esc(inr(rc.disbursed))}</td></tr>
<tr><td>− Disbursement reversals</td><td class="n">${esc(inr(rc.disbursement_reversals))}</td></tr>
<tr><td>− Principal collected</td><td class="n">${esc(inr(rc.principal_collected))}</td></tr>
<tr><td>+ Principal reversed</td><td class="n">${esc(inr(rc.principal_reversed))}</td></tr>
<tr><td>− Waived · − Written off</td><td class="n">${esc(inr(rc.waived))} · ${esc(inr(rc.written_off))}</td></tr>
<tr><td>= Closing principal</td><td class="n">${esc(inr(rc.closing_principal))}</td></tr>
<tr><td>Ledger balance at ${esc(report.range.to)}</td><td class="n">${esc(inr(rc.ledger_closing_principal))}</td></tr>
<tr><td><b>Difference</b></td><td class="n"><b>${esc(inr(rc.difference))}</b> ${rc.matches ? 'reconciles' : 'DOES NOT RECONCILE'}</td></tr></table></div>` : ''}
${report.notes.map((n) => `<p>${esc(n)}</p>`).join('')}
</body></html>`;
  }

  /** §22.4 Excel: numbers as numbers, dates as dates, a data sheet and a filters sheet, formula injection escaped. */
  async xlsx(report: ReportResult, meta: { generatedBy: string; generatedAt: Date; final: boolean; lender: string | null }): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'NEWWIN Microfinance';
    wb.created = meta.generatedAt;
    const data = wb.addWorksheet(meta.final ? 'Data' : 'Data (DRAFT)');
    data.columns = report.columns.map((c) => ({ header: c.label, key: c.key, width: c.type === 'money' ? 14 : c.type === 'date' ? 12 : 20, style: c.type === 'money' ? { numFmt: '#,##0.00' } : c.type === 'date' ? { numFmt: 'yyyy-mm-dd' } : {} }));
    data.getRow(1).font = { bold: true };
    for (const r of report.rows) {
      data.addRow(
        Object.fromEntries(
          report.columns.map((c) => {
            const v = r[c.key];
            if (v === null || v === undefined || v === '') return [c.key, null];
            if (c.type === 'money' || c.type === 'int') return [c.key, Number(v)];
            if (c.type === 'date') return [c.key, new Date(`${String(v).slice(0, 10)}T00:00:00Z`)];
            return [c.key, safeCell(String(v))];
          }),
        ),
      );
    }
    const f = wb.addWorksheet('Filters');
    f.columns = [{ header: 'Item', key: 'k', width: 34 }, { header: 'Value', key: 'v', width: 40 }];
    f.getRow(1).font = { bold: true };
    const add = (k: string, v: string | number) => f.addRow({ k: safeCell(k), v: typeof v === 'number' ? v : safeCell(v) });
    add('Lender', meta.lender ?? 'DUMMY lender – legal name not filled in');
    add('Report', REPORT_TITLES[report.code as ReportCode]);
    add('Status', meta.final ? 'Final' : 'DRAFT – not final');
    for (const [k, v] of this.filterLines(report)) add(k!, v!);
    add('Rows', report.row_count);
    for (const [k, label] of Object.entries(report.total_labels)) {
      const v = report.totals[k];
      const row = f.addRow({ k: safeCell(label), v: Number(v) });
      if (typeof v === 'string') row.getCell('v').numFmt = '#,##0.00';
    }
    if (report.reconciliation) {
      const rc = report.reconciliation;
      for (const [k, v] of Object.entries(rc)) {
        if (k === 'matches') add('Reconciles', v ? 'Yes' : 'NO – does not reconcile');
        else f.addRow({ k: k.replace(/_/g, ' '), v: Number(v) }).getCell('v').numFmt = '#,##0.00';
      }
    }
    add('Generated by', meta.generatedBy);
    add('Generated at (IST)', meta.generatedAt.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }));
    return Buffer.from(await wb.xlsx.writeBuffer());
  }
}
