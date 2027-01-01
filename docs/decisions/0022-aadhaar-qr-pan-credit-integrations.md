# 0022. Aadhaar QR check, PAN and credit score at verification, Integrations page

Status: accepted (owner, chat 19 Dec 2026: "provide options for both the Aadhaar API and for this
credit score API, and inside the verification page you should keep this pull credit score and the
Aadhaar details"; plan approved "Approve, build it"). Replaces "Why no automatic check yet" in 0011
and extends 0012.

## One flow: Aadhaar, PAN and credit, register
- The Secure QR is read on New Win's own server and UIDAI's signature is checked with the nine
  certificates shipped in the API. No outside service and no AI. The reader comes from the owner's
  MMGC-app KYC module, without its mobile matching and without its test key.
- **Verified without an admin** only when: UIDAI signed the QR; its name, date of birth and gender
  match the walk-in and its last four digits match both sides of the card; it has a photo; and the
  agent ticked that the photo matches the person. The server decides from the uploaded file, never
  from what the screen showed. Recorded as `offline_qr`.
- Everything else goes to an admin with the reason: no QR, old QR, unreadable, not signed by UIDAI,
  details differ, no photo, photo not confirmed, or the check is switched off.
- A QR is read in two steps (preview, then upload). The preview stores nothing.
- Stored card images still have the number masked and every QR covered. The QR's photo is kept as a
  private photo file. No QR text, number or value goes to the logs or the audit log.
- Development can trust a DUMMY signing key (`AADHAAR_QR_TEST_SIGNER_FILE`). Such results are labelled
  DUMMY and `is_mock`; production refuses the setting (rule 6).
- `aadhaar_ovse_registration` [Q-19] still blocks the check in production until confirmed.

## PAN and credit score
- The PAN (encrypted) and its card can be saved on the walk-in, and move to the customer. A PAN that
  another customer has is refused.
- The credit score is optional and needs the person's credit-bureau consent on record. An admin sees
  the score. A field agent sees only that the check was done, also through the API. The score stays
  out of the audit log. Every call is in `integration_logs`.

## Easier registration
- Carried over: name, date of birth, gender, father's or husband's name (S/O, D/O, W/O; C/O is not
  guessed), address, photo, last four digits, PAN, documents. An e-Aadhaar page counts as both sides.
- One short form asks only for what is missing. The full sections stay below it.
- The customer's Documents section lists what is submitted, missing or optional.
- The field agent dashboard uses the full width on a computer; phones are unchanged.

## Settings → Integrations
- Aadhaar QR check on/off. Credit score: provider, web address (https only), key, on/off.
- The API key is stored encrypted and is never sent back or audited.

Migration 0016 adds the columns. Nothing is removed.
