# 0011. Verify a walk-in before registering them as a customer

> The QR signature check it left open is in decision 0022.

Status: accepted (owner decision in chat, 19 Dec 2026: "If someone comes, first their verification
should be completed, and then only they will be registered as a customer"; plan approved the same
day). Change request to §8 (verification), §9.3 (customer registration) and the §5.1 menu.

## What changes
- A new **Verification** menu item (agents see "Walk-ins") lists walk-ins with tabs: All, Waiting,
  Manual review, Verified, Failed, Customers. "+ New walk-in" replaces "Register customer".
- A walk-in is recorded with name, date of birth, gender, mobile, branch, center and consent for
  Aadhaar verification (notice version from `consent_notice_versions`, still DUMMY, Q-53).
- The agent uploads the Aadhaar as card photos (front and back) or the e-Aadhaar PDF with its
  password. The server, in memory only:
  1. renders page 1 of a PDF with poppler `pdftoppm` (stdin to stdout; the password is used once
     and never stored or logged);
  2. finds QR codes with zxing and blacks them out (an Aadhaar QR can hold the number);
  3. finds the printed number with Tesseract and blacks out every 4-digit group except the last;
  4. runs the existing masking check on the result and refuses the upload if any Aadhaar-like
     number can still be read.
  Only the masked JPEG is stored (`walk_in_documents`, `is_masked` CHECK). The last four digits
  are kept as `walk_ins.aadhaar_last4` and shown as `XXXXXXXX1234`.
- "Verify Aadhaar" creates a `verifications` row for the walk-in and one `verification_attempts`
  row. **Every submission goes to manual review** (see "Why no automatic check"). The attempt is
  labelled `DUMMY-offline-qr`, `is_mock = true`. Admins get an in-app notification.
- An admin compares the masked card with the typed details and accepts or rejects with remarks
  (remarks containing an Aadhaar-like number are refused). A rejected walk-in can upload again.
- Only a walk-in with a verified Aadhaar check can be registered ("Register as customer"). The
  customer is created in the same transaction; the check and consent rows gain the `customer_id`
  and keep `walk_in_id`; the masked images become the customer's `aadhaar_front`/`aadhaar_back`
  documents and `XXXXXXXX1234` becomes the customer's Aadhaar identifier. A database trigger refuses
  `converted` without a verified Aadhaar check.

## Why no automatic check yet
Automatic verification means checking UIDAI's signature on the secure QR. UIDAI does not publish
the secure QR byte format, does not say which of its listed certificates signs current QR codes,
and the two "Secure QR Code" certificates on its download page expired in 2020 and 2021.
Rule 1 forbids guessing a format. The check is behind `AadhaarVerifier`; the DUMMY implementation
always answers "manual". See `docs/later.md`.

## Production guard
`aadhaar_ovse_registration` (Q-19) ships as `DUMMY-NOT-REGISTERED`, unconfirmed. Submitting a
walk-in reads it, so production refuses until the OVSE registration is confirmed.
`PROVIDER_AADHAAR=mock` cannot start in production (rule 6).

## Schema (migration 0010)
New tables `walk_ins` and `walk_in_documents`; `consent_records.customer_id` and
`verifications.customer_id` become nullable with a `walk_in_id` and a CHECK that one of them is
set; the consent trigger accepts a consent of the same walk-in; number sequence `NWW-`.

## Not enforced yet
`POST /customers` still creates a customer without a walk-in. The screens send every new person
through a walk-in, but the API does not refuse a direct registration (tests and the demo seed use
it). Locking it is listed in `docs/later.md`.

## Not in this slice
The credit (CIBIL) check after Aadhaar: no bureau access or provider yet (Q-11, Q-17).
