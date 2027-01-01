import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { type ReportFilters, type reportExportRequest, rupees } from '@newwin/contracts';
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
import { reportHtml, reportXlsx } from './report-files';
import { ReportsService } from './reports.service';

export { safeCell } from '../../common/sheet';

const RETRY_EVERY_MS = 30_000;
/** About an hour of retries while the pdf service is down; then the export is marked failed (rule 8). */
const GIVE_UP_AFTER_MS = 60 * 60_000;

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
      const meta = { generatedBy: principal.fullName, generatedAt: new Date(), final: e.final, company: await this.company.forPapers() };
      const bytes = e.format === 'pdf' ? await this.pdf.render(reportHtml(report, meta)) : await reportXlsx(report, meta);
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
}
