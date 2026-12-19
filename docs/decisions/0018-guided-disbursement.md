# 0018. Guided Disbursement screen

Status: accepted (owner, chat 19 Dec 2026: "from here i donot understand" on the Disbursement tab;
plan approved "Approve, build it").

A sanctioned loan's Disbursement tab is now four steps. Only the current one is open, and it says
what is missing. Sanctioned loans open on this tab for people who may prepare a payment.

1. **Signed form:** make, print, get signed, upload. If the required form is still a draft, an
   admin with `template.manage` views it and switches it on here, after ticking that they read it.
   Decision 0014 removed the Templates page, which had left no screen to do this. The app never
   switches a form on by itself.
2. **Prepare:** the fee and net come from the frozen policy and cannot be typed. A bank transfer
   picks one of the borrower's saved accounts instead of asking for an internal ID.
3. **Authorise:** names who can do it. If nobody can, it says so and links to "Invite an admin". It
   also warns an admin whose preparing would leave nobody to authorise.
4. **Pay and record:** unchanged fields, plainer labels. A failed payment shows the retry here.

Server: the rules of §17, Q-64 and Q-27 are unchanged. Added `GET /disbursements/readiness?loan_id=`
(not in §27.20; permission `disbursement.prepare`, outside scope 404, reads only). Prepare and
readiness share one fee calculation. `GET /disbursements/:id` also returns `separate_people` and,
while pending, the names of `authorisers`.

Saving a form that uses a fresh upload now waits for its virus check (it runs every 10 seconds)
instead of failing with "still being checked".
