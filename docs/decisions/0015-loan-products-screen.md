# 0015. Loan products screen

Status: accepted (owner, chat 19 Dec 2026: "Build a products screen", plan approved "Approve, build it").

## Why
The group and individual loan screens said "No active product": every product is seeded off
(rule 1: no invented rate), and nothing in the app could turn one on.

## What
- `PATCH /products/{id}` and `PUT /products/{id}/options` from §27.15, permission `product.manage`
  (admin), each audited (`product.update`, `product.activate`, `product.deactivate`,
  `product.options`).
- Turning a product on is refused (409 `product_incomplete`, listing what is missing) unless it has
  an **approved** interest policy and at least one amount and one number of weeks in the "new CRM"
  list. Production also refuses a DUMMY policy. Business loans stay "coming later" and cannot be on.
- An active product cannot lose its policy or the last value of a required list.
- Options: one list per call; the "new CRM" and "paper form" lists never merge (§10.2). Removed
  values are switched off, never deleted. The paper form lists amounts only.
- `GET /products` now also returns, for admins, `missing`: what each product still needs.
- Settings → Loan products: one card per product with policy, guarantor rule, the group-total
  rule (group only), the three lists, what is missing, Save and Turn on / Turn off.

## Not here
- No rate, fee or amount is supplied by the system. The interest rate is set under Loan Approval →
  Interest policies and approved with the company's signed decision.
- Creating new products (`POST /products`) is in docs/later.md.
