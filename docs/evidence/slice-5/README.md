# Slice 5 gate evidence

All output below was produced by the commands named, on 2026-12-18, with DUMMY data only.

| Gate item | Command | File |
|---|---|---|
| 1. Group of five, different amounts, saved, browser closed at step 3 of 5, resumed, submitted (360 px) | `node tests/e2e/group-application-360.mjs http://127.0.0.1:8080 docs/evidence/slice-5/screenshots` on a fresh `pnpm dev:up` | `e2e-group-application-360.txt`, `screenshots/01` to `06` |
| 2. Refused for allocation mismatch (with the difference) and missing leader; database refuses two leaders | `apps/api/test/sales.test.ts` "gate 2" | `api-sales-test.txt` |
| 3. Check without consent refused by the API (422 consent_required) and the database (missing, wrong purpose, withdrawn, other customer's) | `sales.test.ts` "gate 3"; `database/tests/rules.test.ts` 16 and S5-1 to S5-4 | `api-sales-test.txt`, `db-rules-test.txt` |
| 4. Returned application: only flagged fields open, unflagged 409 not_editable, resubmit works | `sales.test.ts` "gate 4"; e2e screens | `api-sales-test.txt`, `screenshots/07` to `09` |
| 5. Agent's verification response is status only | `sales.test.ts` "gate 5" (agent and admin JSON, agent keys) | `api-sales-test.txt` |
