# 0020. Recording a payment without proof, and one document per loan

Status: accepted (owner, chat 19 Dec 2026: "that payment upi or screenshot will not be done by them .
so we can record once it is approved", plan approved "Approve, build it"; then "that one income gen
document is enough no need of other document generation"). Changes the proof photo kept by 0019.

**Recording a payment**
- A payment is recorded as given without a bank reference or proof file. It carries its own NWDB
  number as the reference, shows "No proof attached", and keeps who recorded it and when.
- With one person (`separate_approver_and_disburser` off), approving and recording are one press with
  the password. With two people, one approves and either records with one press.
- A reference and photo can still be added while recording. "Payment didn't go through" stays.
- **This changes §17.5 rules 1 and 7, which are marked confirmed [C].** The caller must send
  `without_proof`, and the database refuses a success with no file unless the row says
  `without_proof` (migration 0015). Nothing can leave proof out by accident.
- New setting `disbursement_proof_required` (false, unconfirmed, Q-65). On: both are required again.
  Production refuses to record without proof until it is confirmed.
- Unchanged: reversal still needs evidence, is allowed only before a repayment, and cancels the loan.
- Risk accepted by the owner: in a dispute the app shows only that a person pressed the button.

**Documents**
- A loan's Documents tab offers only the income generation application. The terms statement,
  sanction letter and disbursement acknowledgement were never made by themselves here, because their
  templates are drafts (decision 0014); their buttons are gone. The API still supports them.
- To check before real loans: the specification (§23 and the compliance table) says Tamil Nadu law
  and RBI rules call for a terms statement given to the borrower before the loan is paid.
