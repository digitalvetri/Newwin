# 0017. Shorter customer registration and a 3-step individual loan

Status: accepted (owner, chat 19 Dec 2026: "the customer registration seems to be tough and
clumsy . also when the loan is taken by individual it is not correct"; plan approved "Approve,
build it").

Screens only, plus one optional field on walk-in create. The server's readiness rules and the
§15.3 pre-submission checks are unchanged.

- **Walk-in:** a second, unticked box records the loan-processing consent with the Aadhaar one
  (`loan_processing_notice_version` on `POST /walk-ins`, checked against the current notice).
  It moves to the customer on registration with the other consents. Not ticked: asked again later.
- **Complete customer** (`/customers/:id/complete`): one page with six parts (photo and ID,
  personal, consent, address, household and income, nominee and bank). Each part saves on its own
  and shows ✓ or ⚠; after a save the next unfinished part opens. A `back` address (in-app paths
  only) returns the agent to the loan. The 7-step wizard stays at `/register` for "Edit".
- **What loans need is shown up front:** when an active product requires a check, its document
  (PAN card) and its consent (PAN verification) are marked as needed. Consents are labelled, never
  ticked for the customer.
- **Individual loan:** Borrower (readiness in plain words, "Finish profile"), Loan (weekly amount
  from the approved rate through `POST /policies/preview`, nothing saved), Review and submit
  (nominee, problems with "Fix" links, checks, submit). Old step links map to the new steps.
- The separate Nominee step is gone: the application's `nominee_id` is never read by checks or
  documents; documents print the customer's current nominee.

Why: in a walk-through, registration took 9 screens with consent asked twice, and an individual
loan showed missing items only at step 5, let the profile step look done when it was not, and
called the PAN card optional while the product required the PAN check.
