import { sql } from 'kysely';

/**
 * How a check is shown to people, in one place (R-01). The stored status does not change; only the
 * words do. A check the admin settled by looking at the card is never called "verified".
 */
export type ShownCheck = 'checked_by_hand' | (string & {});

export function shownAs(v: { status: string; reviewed_by: string | null }): ShownCheck {
  if (v.status === 'verified' && v.reviewed_by) return 'checked_by_hand';
  return v.status;
}

/** The last four digits as they are stored and shown. The full number never exists here (rule 5). */
export const maskedLast4 = (last4: string) => `XXXXXXXX${last4}`;

/** For a query on `verifications as v`: whether this Aadhaar's last four digits are saved on the customer. */
export const savedAadhaar = sql<string | null>`(SELECT i.masked_value FROM customer_identifiers i WHERE i.customer_id = v.customer_id AND i.id_type = 'aadhaar' AND i.superseded_at IS NULL LIMIT 1)`;
