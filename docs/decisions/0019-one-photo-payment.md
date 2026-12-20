# 0019. Two-step payment with one photo

Status: accepted (owner, chat 19 Dec 2026: "make this process. still easier'", then "adding photo
and that process can be reduced"; plan approved "Approve, build it"). Replaces the four-step layout
of decision 0018; its server rules stay.

1. **Approve the payment:** tick that the borrower signed the paper form, choose how to pay (cash is
   preselected), send. The other admin sees the amount in large text and enters their password.
   The password is asked every time; the screen sends the shown amount as `confirm_amount`, which
   is no longer typed. The server still checks the amount, the password and the person (Q-64).
2. **Money given:** one photo of the signed receipt (or payment screenshot) and one button. The
   first due date (7 days on, Q-27), the time and, for cash, the receipt number (the payment's own
   NWDB number) are filled in and can be changed. UPI, bank and other need the reference typed.
   "Payment didn't go through" records a failure.

**Signed form on paper (Q-60, §17.5 rule 6).** The photo of the signed form is no longer needed
before a payment. The preparer confirms it is signed and kept on paper: stored on the payment
(`form_signed_on_paper`, migration 0014) and in the audit log, with the person and time. The
approving admin sees this. A signed copy can still be uploaded from the Documents tab, and then no
tick is asked.

- New setting `disbursement_paper_signature_accepted` (true, unconfirmed). Off: the upload is
  required again. Production refuses to prepare a payment until it is confirmed (rule 1).
- Risk accepted by the owner: if the paper is lost, the app has no copy of the signature. A lawyer
  should confirm this before real loans.

**Kept:** the proof photo. §17.5 rules 1 and 7 require it and the database refuses success without it.
