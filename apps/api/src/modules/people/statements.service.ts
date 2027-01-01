import { Inject, Injectable } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import type { RequestContext } from '../../common/access';
import { notifyAdmins } from '../../common/admins';
import { AuditService } from '../../common/audit.service';
import { AppError, notFound } from '../../common/errors';
import { log } from '../../common/logger';
import { CONFIG, type AppConfig } from '../../config/config';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { nameSimilarity } from '../customers/identifiers';
import { FileStorage } from '../files/file-storage';
import { sniffType } from '../files/file-type';
import { SettingsService } from '../settings/settings.service';
import { isPasswordError } from '../walk-ins/aadhaar-image';
import type { RepaymentRules } from './repayment';
import { figuresOf, readStatement } from './statement-text';
import { columnOf, keyOf, personOf, type Subject } from './subject';

/** Three months at least (C-05); six is what the page asks for. */
const LEAST_MONTHS = 3;

/**
 * Bank statements (C-05), read on this server. What stays: the PDF, encrypted and without its
 * password, and the figures. The single entries and the password are never stored or logged.
 */
@Injectable()
export class StatementsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly storage: FileStorage,
  ) {}

  private poppler(command: string, args: string[], pdf: Buffer, requestId: string): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const child = execFile(command, args, { timeout: this.config.pdfText.timeoutMs, maxBuffer: 64 * 1024 * 1024, encoding: 'buffer' }, (err, stdout, stderr) => {
        if (!err) return resolve(stdout);
        if (isPasswordError(stderr.toString('utf8'))) return reject(new AppError(422, 'wrong_pdf_password'));
        log.warn('statement PDF could not be opened', { request_id: requestId, error: (err as NodeJS.ErrnoException).code ?? 'failed' });
        reject(new AppError(422, 'file_unusable', { detail: 'This PDF cannot be opened. Ask for the statement again from the bank' }));
      });
      child.stdin?.on('error', (e) => log.warn('pdf reader closed early', { request_id: requestId, error: e.message }));
      child.stdin?.end(pdf);
    });
  }

  /** The caller has checked that this person is in scope. */
  async add(ctx: RequestContext, s: Subject, body: unknown, password: string | undefined) {
    if (!Buffer.isBuffer(body) || body.length === 0) throw new AppError(400, 'malformed_request', { detail: 'Send the file bytes as the request body' });
    if (sniffType(body.subarray(0, 16)) !== 'application/pdf') throw new AppError(415, 'unsupported_type', { detail: 'A bank statement must be a PDF' });
    // The password goes to a child process in this container only; it is never logged and never stored.
    const pw = password ? ['-upw', password] : [];
    const text = (await this.poppler(this.config.pdfText.textCommand, ['-layout', ...pw, '-', '-'], body, ctx.requestId)).toString('utf8');
    const rules = await this.settings.get<RepaymentRules>('repayment_rules');
    const r = readStatement(text);
    const f = r.readable ? figuresOf(r, { largeCash: rules.large_cash_deposit, bounceMonths: rules.bounce_months }) : null;
    if (f && f.months_covered < LEAST_MONTHS) throw new AppError(422, 'statement_too_short');
    const status = !f ? 'unreadable' : r.problems.length ? 'changed' : 'read';
    const kept = password ? await this.poppler(this.config.pdfText.unlockCommand, ['-pdf', ...pw, '-', '-'], body, ctx.requestId) : body;

    const fileId = randomUUID();
    const key = this.storage.newKey('pdf');
    await this.storage.write(key, this.storage.seal(fileId, kept));
    try {
      return await this.db.transaction().execute(async (trx) => {
        const person = await personOf(trx, s);
        await trx
          .insertInto('files')
          .values({ id: fileId, storage_key: key, original_name: 'bank-statement.pdf', mime_type: 'application/pdf', size_bytes: String(kept.length), sha256: createHash('sha256').update(kept).digest('hex'), classification: 'financial', is_encrypted: true, scan_status: 'pending', uploaded_by: ctx.principal!.userId })
          .execute();
        await trx.updateTable('bank_statements').set({ is_current: false }).where(columnOf(s), '=', s.id).where('is_current', '=', true).execute();
        const row = await trx
          .insertInto('bank_statements')
          .values({
            ...keyOf(s),
            file_id: fileId,
            status,
            problems: r.problems,
            holder_name: r.holder_name,
            name_match: r.holder_name ? nameSimilarity(r.holder_name, person.full_name) === 'match' : null,
            period_from: r.period_from,
            period_to: r.period_to,
            ...(f ? { months_covered: f.months_covered, months: JSON.stringify(f.months), average_money_in: f.average_money_in, average_balance: f.average_balance, lowest_balance: f.lowest_balance, bounced: f.bounced, bounced_recent: f.bounced_recent, loan_payments_monthly: f.loan_payments_monthly, large_cash_deposits: JSON.stringify(f.large_cash_deposits), entries_read: r.entries.length } : {}),
            added_by: ctx.principal!.userId,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        if (status !== 'read') await notifyAdmins(trx, 'statement_review', { [columnOf(s)]: s.id, statement_id: row.id, status });
        // The outcome only: amounts are financial data and stay in their own table.
        await this.audit.write(ctx, { action: `${s.kind}.bank_statement`, entityType: s.kind, entityId: s.id, after: { statement_id: row.id, status, problems: r.problems, months_covered: f?.months_covered ?? null, password_used: Boolean(password) } }, trx);
        return { id: row.id, status };
      });
    } catch (err) {
      await this.storage.remove(key);
      throw err;
    }
  }

  current(s: Subject, db: Executor = this.db) {
    return db
      .selectFrom('bank_statements as b')
      .innerJoin('users as u', 'u.id', 'b.added_by')
      .leftJoin('users as r', 'r.id', 'b.reviewed_by')
      .selectAll('b')
      .select(['u.full_name as added_by_name', 'r.full_name as reviewed_by_name'])
      .where(s.kind === 'customer' ? 'b.customer_id' : 'b.walk_in_id', '=', s.id)
      .where('b.is_current', '=', true)
      .executeTakeFirst();
  }

  /** The Admin looked at a statement that could not be read or may have been changed. The result keeps saying so. */
  async review(ctx: RequestContext, id: string, remarks: string) {
    return this.db.transaction().execute(async (trx) => {
      const row = await trx.updateTable('bank_statements').set({ reviewed_by: ctx.principal!.userId, reviewed_at: new Date(), review_remarks: remarks }).where('id', '=', id).where('is_current', '=', true).where('status', '!=', 'read').where('reviewed_by', 'is', null).returning(['id', 'customer_id', 'walk_in_id']).executeTakeFirst();
      if (!row) throw notFound();
      await this.audit.write(ctx, { action: 'bank_statement.review', entityType: row.customer_id ? 'customer' : 'walk_in', entityId: (row.customer_id ?? row.walk_in_id)!, after: { statement_id: id }, reason: remarks }, trx);
      return { id };
    });
  }
}
