# 0006 Reports: export records and results (Slice 8)

Status: **approved** with the Slice 8 plan (change request: two tables added, nothing removed)
Date: 2026-12-18
Slice: 8

## What the spec says

- §22.4: exports are built in the background, links expire, and each export is logged with its
  filters and row count. §27.25 `GET /jobs/{id}` reports a background job to its owner.
- §22.3: a financial report that does not reconcile "cannot be exported as final".
- §24.3 has no table for report exports or background jobs.

## Change (migration 0007)

| Change | Why |
|---|---|
| Table `report_exports` (append-only): report, format, final or draft, filters, who asked and when | The request, written with its audit row (`report.export`) before the 202 answer. |
| Table `report_export_results` (append-only, one row per export): `ready` with the file and row count, or `failed` with the reason | Written once when the build ends. No result row means the export is still queued, so neither table is ever updated (rule 3). |
| The API builds the file after the response; while the pdf service is down the export stays queued and is retried every 30 s, for up to an hour, then marked failed | Same pattern as receipts (decision 0005). No silent failure: every failure is logged and recorded. |
| Final exports re-check reconciliation when the file is built | Records can change between the request and the build. A final file that does not reconcile is never written; the result is `failed` with `does_not_reconcile`. |
| Files are classification `financial`, `drive_allowed` false, uploaded by the requester | The file is reached only through a short-lived view link, and only by the person who asked (`GET /jobs/{id}` answers 404 to anyone else). |
| New API dependency `exceljs` | Excel with real numbers, dates and two sheets. Text cells that start with `=`, `+`, `-`, `@`, tab or carriage return are prefixed with `'`. |

## Definitions used

- Money KPIs read the ledger or the schedule (§6.1); the reports read payments, allocations,
  disbursements and schedules. Each money KPI is compared with one report total in
  `apps/api/test/reports.test.ts` and `tests/e2e/reports.mjs`.
- The principal check (§22.3) rebuilds principal from disbursements, positive allocations and
  approved reversals, and compares it with the ledger's principal balance at the end date.
  Waived and written off are ₹0.00 until waiver and write-off exist (Q-47).
- The date range is at most 366 days (422 `range_too_long`). The screen shows the first 500 rows;
  totals and exports cover every row.
- Agents may run Daily Collection, Active Loan, Overdue and Sales, on the loans their scope
  reaches (§4.3: customers they serve fully, plus loans they collect). Disbursement and Financial
  Summary answer 403 to agents.
- The agent dashboard and the agent ranking count the same loans as the agent's reports.
  Complaints in the ranking show "—" until grievances exist (R2).
