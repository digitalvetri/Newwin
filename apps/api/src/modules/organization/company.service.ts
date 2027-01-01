import { Inject, Injectable } from '@nestjs/common';
import type { CompanyRequest } from '@newwin/contracts';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { todayIst } from '../../common/dates';
import { AppError, invalid } from '../../common/errors';
import { CONFIG, type AppConfig } from '../../config/config';
import { DATABASE, type Database, type Executor } from '../../db/database';

const FIELDS = [
  'display_name', 'legal_name', 'entity_type', 'registration_no', 'registered_on',
  'rbi_registration_no', 'rbi_registered_on', 'rbi_file_id', 'tn_mle_registration_no', 'tn_mle_registered_on', 'tn_mle_valid_until', 'tn_mle_file_id',
  'other_licence_name', 'other_licence_no', 'other_licence_valid_until', 'other_licence_file_id',
  'registered_address', 'office_address', 'phone', 'whatsapp', 'email', 'website',
  'grievance_name', 'grievance_phone', 'grievance_email', 'gst_no', 'pan_no', 'logo_file_id', 'receipt_note', 'payment_qr_file_id',
] as const;
const FILES = ['rbi_file_id', 'tn_mle_file_id', 'other_licence_file_id', 'logo_file_id', 'payment_qr_file_id'] as const;
const PICTURES = ['logo_file_id', 'payment_qr_file_id'] as const;
const DAY_MS = 86_400_000;

/** What every paper of the company prints. null: not filled in. */
export interface PaperCompany {
  display_name: string;
  legal_name: string | null;
  registration_no: string | null;
  grievance_contact: string | null;
  address: string | null;
  phone: string | null;
  receipt_note: string | null;
}

/** Company details (NEWWIN_FINAL C-10): the one place for the company's name, numbers and contacts. */
@Injectable()
export class CompanyService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly audit: AuditService,
  ) {}

  private async row(db: Executor, lock = false) {
    let q = db.selectFrom('organizations').select(['id', 'filled_in_at', 'updated_at', ...FIELDS]).orderBy('created_at').limit(1);
    if (lock) q = q.forUpdate();
    const { legal_name, entity_type, ...r } = await q.executeTakeFirstOrThrow();
    // The start values of an empty installation are not details of the company.
    return { ...r, legal_name: legal_name === 'TBD' ? null : legal_name, entity_type: entity_type === 'unconfirmed' ? null : entity_type };
  }

  async get(p: Principal) {
    const { id: _id, ...r } = await this.row(this.db);
    const today = todayIst();
    const licences = [
      { name: 'Tamil Nadu money-lending licence', valid_until: r.tn_mle_valid_until },
      { name: r.other_licence_name ?? 'Other licence', valid_until: r.other_licence_valid_until },
    ];
    const reminders = licences.flatMap((l) => (l.valid_until ? [{ name: l.name, valid_until: l.valid_until, days_left: Math.round((Date.parse(l.valid_until) - Date.parse(today)) / DAY_MS) }] : [])).filter((l) => l.days_left <= 60);
    return { ...r, reminders: p.baseRole === 'ADMIN' ? reminders : [] };
  }

  async save(ctx: RequestContext, input: CompanyRequest) {
    return this.db.transaction().execute(async (trx) => {
      const before = await this.row(trx, true);
      const changed = FIELDS.filter((k) => (before[k] ?? null) !== (input[k] ?? null));
      for (const k of FILES) {
        const id = input[k];
        if (!id || !changed.includes(k)) continue;
        const f = await trx.selectFrom('files').select(['uploaded_by', 'mime_type', 'scan_status', 'deleted_at']).where('id', '=', id).executeTakeFirst();
        if (!f || f.deleted_at || f.uploaded_by !== ctx.principal!.userId) throw invalid(k, 'Upload the file first');
        if (f.scan_status === 'infected') throw invalid(k, 'The virus scan rejected this file');
        if ((PICTURES as readonly string[]).includes(k) && !f.mime_type.startsWith('image/')) throw invalid(k, 'Choose a JPG or PNG picture');
      }
      if (changed.length || !before.filled_in_at) {
        const set = Object.fromEntries(changed.map((k) => [k, input[k]]));
        await trx.updateTable('organizations').set({ ...set, filled_in_at: before.filled_in_at ?? new Date(), updated_at: new Date() }).where('id', '=', before.id).execute();
        await this.audit.write(ctx, { action: 'organization.update', entityType: 'organization', entityId: before.id, before: Object.fromEntries(changed.map((k) => [k, before[k]])), after: set }, trx);
      }
      return { saved: changed.length };
    });
  }

  /**
   * For receipts, forms, statements and reports. A paper that was made keeps what it was printed
   * with. Production makes no paper until the Admin has filled in the page (rule 1).
   */
  async forPapers(db: Executor = this.db): Promise<PaperCompany> {
    const r = await this.row(db);
    if (!r.filled_in_at && this.config.env === 'production') throw new AppError(409, 'company_not_filled');
    return {
      display_name: r.display_name,
      legal_name: r.legal_name,
      registration_no: r.rbi_registration_no ?? r.tn_mle_registration_no ?? r.registration_no,
      grievance_contact: r.grievance_name && r.grievance_phone ? `${r.grievance_name}, ${r.grievance_phone}` : null,
      address: r.registered_address,
      phone: r.phone,
      receipt_note: r.receipt_note,
    };
  }
}
