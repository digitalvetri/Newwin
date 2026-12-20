# 0012. Fill the basic details from the Aadhaar

> Reading from the signed QR, and the shorter form after it, are in decision 0022.

Status: accepted (owner, chat 19 Dec 2026: "once register as a customer is given all basic details
must be automatically filled. never use or claude api anywhere without consent"; plan approved:
"Approve, build it"). Builds on decision 0011.

## What changes
- **New walk-in, step 1:** consent first, then card photos or the e-Aadhaar PDF, then "Read
  Aadhaar". `POST /walk-ins/read-aadhaar?part=front|back|pdf` (permission
  `verification.initiate`, raw file body, header `X-Aadhaar-Consent: given`, PDF password in
  `X-Document-Password`) reads the English text printed on the card with Tesseract on New Win's
  own server and returns name, date of birth, gender and address parts. It stores nothing and logs
  only how many fields were read.
- **Step 2:** the form is filled from what was read; the agent checks and corrects every field.
  Fields that could not be read are listed as "please type", never guessed. Saving creates the
  walk-in, then uploads the same files, which are masked as in decision 0011.
- **Registration:** name, date of birth, gender, mobile, branch, center, the masked Aadhaar and
  now the address (present and permanent) carry over. The address step stays open until years at
  the address and ownership are entered.
- Migration 0011 adds `walk_ins.address` (jsonb). A CHECK refuses any 12-digit number in it.

## Rules kept
- Rule 5: every 12-digit Aadhaar number and 16-digit VID is removed from the OCR text before
  parsing; no response, row, log or audit holds one.
- No AI service and no third party: the reading runs locally (Tesseract, English only). No Claude
  or other AI API is called anywhere in the application, and none may be added without the
  owner's consent.
- Rule 7: Tamil text on the card is not read.

## Not in this decision
Reading the secure QR (exact data and photo): needs a real e-Aadhaar PDF to confirm the format,
and the UIDAI certificate. The card photo as the customer photo. See `docs/later.md`.
