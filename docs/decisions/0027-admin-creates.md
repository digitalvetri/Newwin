# 0027 The Admin may also add customers, verify and apply

Date: 2 January 2027. Asked for and approved by the owner. It replaces, for the Admin only, the rows
"Walk-in, Aadhaar, PAN", "Customers, groups, documents" and "Loan application" of the table in K3 and A7
(decision 0024), which let the Admin only view them.

- The Admin may add walk-ins, run the checks (paid ones too), fill in and correct customers, and create
  and submit group, individual and business loans.
- **One person still never does two steps on one loan.** Whoever created, changed or submitted it
  cannot approve, reject or pay it (a change to somebody else's form is written to the audit log as
  `sale.edit`). Whoever added a person, uploaded the card or started the check cannot decide the manual check. The server
  refuses this with `same_person` and the pages say who must do it instead.
- So a company with one Admin needs the Branch Manager to apply, or a second Admin to approve.
- Not covered: an Admin who corrects a customer's own details, such as the income, may still decide that
  customer's loan. Each correction is in the audit log.
- CGT, GRT, collections, follow-up and entering expenses stay with the other roles.

## Faster customer steps

- Tesseract ran several threads for each reading. When the CPU is short they wait for each other.
  `OMP_THREAD_LIMIT=1` in the API image stops that. One reading, several threads then one thread:
  on the test server 2.2 to 3.1 s, then 0.7 s. On a Mac with
  CPU to spare there is hardly a difference.
- The worker looks for new uploads every second, not every 10 (`SCAN_INTERVAL_SECONDS`), and the page asks
  again every 0.6 seconds. The wait for the file check, 8 uploads on a Mac with the mock scanner: 7.6 to
  10.7 s before, 0.6 to 1.3 s now. After an error the worker waits 10 seconds, as before.
- Nothing about the checks themselves changed.
