import { sql } from 'kysely';

/**
 * How a check is shown to people, in one place (R-01, R-04). The stored status does not change; only
 * the words do. A check the admin settled by looking at the card is never called "verified", and the
 * result of a MOCK, or of a card signed with the DUMMY test key, is "not checked": nobody checked it.
 */
export type ShownCheck = 'checked_by_hand' | 'not_checked' | (string & {});

export function shownAs(v: { status: string; reviewed_by: string | null; is_mock: boolean }): ShownCheck {
  if (v.is_mock && (v.status === 'verified' || v.status === 'failed')) return 'not_checked';
  if (v.status === 'verified' && v.reviewed_by) return 'checked_by_hand';
  return v.status;
}

/** Whether the result now standing came from a MOCK: the newest attempt decides, so a later look by the admin counts. */
export const isMockResult = (verificationId: string) =>
  sql<boolean>`COALESCE((SELECT a.is_mock FROM verification_attempts a WHERE a.verification_id = ${sql.ref(verificationId)} ORDER BY a.attempt_no DESC LIMIT 1), false)`;

/** R-04: production never counts a MOCK result, even one already stored. Tests and the test site may. */
export const refusesMock = (config: { env: string }) => config.env === 'production';

/** The last four digits as they are stored and shown. The full number never exists here (rule 5). */
export const maskedLast4 = (last4: string) => `XXXXXXXX${last4}`;

/** For a query on `verifications as v`: whether this Aadhaar's last four digits are saved on the customer. */
export const savedAadhaar = sql<string | null>`(SELECT i.masked_value FROM customer_identifiers i WHERE i.customer_id = v.customer_id AND i.id_type = 'aadhaar' AND i.superseded_at IS NULL LIMIT 1)`;
