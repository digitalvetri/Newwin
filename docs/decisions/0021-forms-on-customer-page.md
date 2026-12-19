# 0021. The company's two documents on each customer's page

Status: accepted (owner, chat 19 Dec 2026: "make the income gen and another document to be placed in
the each customer also . so whenever required they can download that"; plan approved "Approve, build
it", with the other document taken as the loan card, the second of the two kept by decision 0014).

- A "Forms to download" section near the top of every customer's page, newest loan first.
- **Income generation application:** the newest saved copy for that loan, with the loan amount. If
  none is saved, the button makes one. A customer with no loan gets the copy filled from their
  registration, with no loan amount, once registration is complete (as before).
- **Loan card:** made when downloaded, from the loan's current schedule. Before the payment is
  recorded there are no due dates, so it says "Available after payment".
- Access is unchanged: existing endpoints and permissions. An agent gets only their own customers;
  others are 404. Only the masked Aadhaar number is printed.
- `GET /customers/:id/history` now includes each loan's `sanctioned_amount`.
