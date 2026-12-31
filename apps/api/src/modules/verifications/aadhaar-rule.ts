import { sql } from 'kysely';
import type { AuditService } from '../../common/audit.service';
import type { RequestContext } from '../../common/access';
import type { Executor } from '../../db/database';
import { isMockResult } from './shown';

/**
 * "Aadhaar first" (A6), in one place: every loan rests on the Aadhaar. It is enough when it was read
 * from its signed QR, or when the admin looked at the card and the last four digits are saved. A
 * picture with no QR and no number read is never enough by itself.
 */
export interface AadhaarCheck {
  status: string;
  method: string | null;
  reviewed_by: string | null;
  is_mock: boolean;
}

/** Why this Aadhaar cannot carry a loan yet, in words for the screen, or null when it can. */
export function whyAadhaarNotEnough(check: AadhaarCheck | undefined, last4Saved: boolean, refuseMock: boolean): string | null {
  if (refuseMock && check?.is_mock && check.status === 'verified') return 'the Aadhaar was only checked with a DUMMY test card, which does not count';
  if (check?.status === 'manual_review') return 'the Admin has not looked at the Aadhaar card yet';
  if (check?.status === 'rejected') return 'the Admin did not accept the Aadhaar card';
  if (check?.status !== 'verified' || (!check.reviewed_by && check.method !== 'offline_qr')) return 'the Aadhaar is not checked yet. Its QR must be read, or the Admin must look at the card';
  if (!last4Saved) return 'the last four digits of the Aadhaar are not saved';
  return null;
}

/** Each customer's newest Aadhaar check, and whether the last four digits are saved. */
export async function aadhaarOf(db: Executor, customerIds: string[], refuseMock: boolean): Promise<Map<string, { check?: AadhaarCheck; why: string | null }>> {
  const out = new Map<string, { check?: AadhaarCheck; why: string | null }>();
  if (!customerIds.length) return out;
  const checks = await db
    .selectFrom('verifications')
    .select(['customer_id', 'status', 'method', 'reviewed_by', isMockResult('verifications.id').as('is_mock')])
    .where('customer_id', 'in', customerIds)
    .where('verification_type', '=', 'aadhaar')
    .orderBy('created_at', 'desc')
    .orderBy('id')
    .execute();
  const saved = await db.selectFrom('customer_identifiers').select('customer_id').where('customer_id', 'in', customerIds).where('id_type', '=', 'aadhaar').where('superseded_at', 'is', null).execute();
  for (const id of customerIds) {
    const check = checks.find((c) => c.customer_id === id);
    out.set(id, { check, why: whyAadhaarNotEnough(check, saved.some((s) => s.customer_id === id), refuseMock) });
  }
  return out;
}

/**
 * The checked Aadhaar no longer fits the customer: the card's picture, the digits or the date of
 * birth changed. The check goes back to Pending, so the card is looked at again before a loan. A
 * first picture does the same to a check already settled, but leaves one still waiting for the admin.
 */
export async function aadhaarChanged(trx: Executor, audit: AuditService, ctx: RequestContext, customerId: string, changed: 'document' | 'first_document' | 'last4' | 'date_of_birth') {
  const reset = await trx
    .updateTable('verifications')
    .set({ status: 'pending', reviewed_by: null, reviewed_at: null, review_remarks: null, valid_until: null, updated_at: sql<Date>`now()` })
    .where('customer_id', '=', customerId)
    .where('verification_type', '=', 'aadhaar')
    .where('status', 'in', changed === 'first_document' ? ['verified', 'expired'] : ['manual_review', 'verified', 'expired'])
    .returning('id')
    .execute();
  for (const v of reset) await audit.write(ctx, { action: 'verification.aadhaar_changed', entityType: 'verification', entityId: v.id, after: { status: 'pending', changed } }, trx);
}
