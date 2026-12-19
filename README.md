# New Win Microfinance CRM

Source of truth: [docs/NEW_WIN_MICROFINANCE_CRM.md](docs/NEW_WIN_MICROFINANCE_CRM.md). Working rules: [CLAUDE.md](CLAUDE.md).
Current slice: **5, Groups, applications and verification** (Appendix C). Slices 1 to 4 are merged.

## Layout

| Path | What |
|---|---|
| `apps/api` | NestJS API (`/api/v1`): auth (password only, decision 0010), sessions, access guard, scope, audit, organization, agents, settings, customers, files, consents, document templates, products (read), groups, applications, verification |
| `apps/web` | React app for admin and agent: customers, sales wizards (group and individual), groups, verification queue, settings |
| `apps/pdf` | PDF service: HTML to PDF in Chromium with JavaScript off and every outside request blocked; on the internal data network only |
| `apps/worker` | Background worker: heartbeat, and virus scan of uploads (ClamAV; a labelled mock in development) |
| `packages/contracts` | Zod request and response schemas shared by API and web |
| `packages/finance-engine` | Pure repayment engine (§18): schedules, rounding, holidays, allocation, overdue, closure quote, effective rate. No database, network or clock |
| `packages/documents` | Template engine (§23): restricted Handlebars, safety and field checks, and the shipped templates (`templates/<CODE>/`) |
| `packages/integrations` | Provider interfaces; mocks are labelled and refused in production |
| `database` | SQL migrations (0001 is §24.3 verbatim), seed, DUMMY demo data, rule tests |
| `infra/docker` | Dockerfile, Caddyfile, `compose.yml` (§34.3) and `compose.dev.yml` |
| `docs/decisions` | Decisions and change requests |
| `docs/later.md` | Ideas kept out of the current slice |
| `docs/evidence` | Gate screenshots |
| `tests/e2e` | Browser gate scripts against the running stack (360 px registration, document templates screen, 360 px group application) |
| `tests/security` | Personal-data scan of the database dump and container logs |

## Run it

Needs Docker with Compose v2.

```bash
pnpm dev:up
```

Then open http://127.0.0.1:8080. `dev-up.sh` makes development secrets and folders, builds the
images, runs migrations, seed and DUMMY demo data, loads the document templates as drafts, and
waits until every service is healthy.

Templates are loaded again (a new draft version only where a file changed) with:

```bash
pnpm --filter @newwin/database templates:load
```

```bash
pnpm dev:down
```

### Demo logins (DUMMY, development only)

Password for all three: `Dummy-Passw0rd-2026`.

| Phone | Who | Notes |
|---|---|---|
| 9000000001 | DUMMY Admin | Password only (decision 0010) |
| 9000000002 | DUMMY Agent A | Branch BR-01 |
| 9000000003 | DUMMY Agent B | Branch BR-02 |

## Tests

Needs PostgreSQL 16 for the database and API tests:

```bash
docker run -d --name nw-testpg -e POSTGRES_PASSWORD=testpass -p 55432:5432 postgres:16.6
```

```bash
TEST_PG_URL=postgres://postgres:testpass@127.0.0.1:55432/postgres pnpm build && pnpm lint && pnpm typecheck && pnpm test
```

## Slice 1 gate

| Item | How it is checked |
|---|---|
| Clean clone starts healthy | `pnpm dev:up`, then `docker compose ... ps` (CI job `stack`) |
| 71 tables, 22 §24.6 rule tests | `pnpm --filter @newwin/database test` |
| Every endpoint, both roles, out of scope is 404 | `apps/api/test/endpoints.test.ts` |
| Production refuses mocks | `apps/api/test/scope-startup.test.ts`, and CI starts the api image with `APP_ENV=production` and a mock provider and expects exit 1 |
| Shell at 360 px and 1280 px | `node apps/web/scripts/screenshots.mjs` → `docs/evidence/slice-1` |

## Slice 2 gate

| Item | How it is checked |
|---|---|
| T-01 to T-12 and T-16 to T-18, actual against expected | `pnpm --filter @newwin/finance-engine cases` |
| Both 10-week tables of §18.4 | `pnpm --filter @newwin/finance-engine examples`, and `test/examples.test.ts` line by line |
| 10,000 random loans add up exactly | T-08 in the cases output (`test/property.ts`, fast-check with a fixed seed and an independent oracle) |
| 100% branch coverage | `pnpm --filter @newwin/finance-engine test` (thresholds fail the run below 100%) |

## Slice 3 gate

| Item | How it is checked |
|---|---|
| Duplicate PAN refused, agent message has no personal data | `apps/api/test/customers.test.ts`, describe "gate: duplicate PAN …" |
| Unmasked Aadhaar image refused by the server | `customers.test.ts`, describe "gate: an unmasked Aadhaar image …" (fixtures in `apps/api/test/fixtures`); CI also runs OCR inside the API image |
| Expired or altered file link refused, each view audited | `customers.test.ts`, describe "gate: expired or altered links …" |
| Registration on a 360 px screen, draft closed and resumed | `node tests/e2e/registration-360.mjs http://127.0.0.1:8080 docs/evidence/slice-3` against `pnpm dev:up` |
| No 12-digit Aadhaar or plain PAN in database or logs | `bash tests/security/pii-scan.sh` against the running stack |
| Infected upload is caught | CI job `stack` scans EICAR with the real ClamAV image |

## Slice 4 gate

| Item | How it is checked | Evidence |
|---|---|---|
| Application PDF beside a checklist of every §13 field | `packages/documents/scripts/application-checklist.ts` reads the rendered DUMMY sample (values from the PDF text, tick boxes from the HTML) | `docs/evidence/slice-4/application.pdf`, `application-page-*.png`, `application-checklist.md` |
| Tamil rendering sample (§33.6) as an image | `TAMIL_RENDER_CHECK` (test only, never activated) rendered in the pdf container, then `pdftoppm` and `pdftotext` | `tamil-render-1.png`, `tamil-render.pdf`, `tamil-text-check.txt` |
| Undertaking activation refused while its text is pending | `apps/api/test/templates.test.ts`, describe "gate: undertaking activation …" (422 pending_text, then 422 confirmation_required, then the database check) | `template-tests.txt` |
| Same data and template version give the same text twice | Test "gate: same data and template version …"; CI renders every template twice in the stack | `determinism.txt` |
| Admin screen: list, sandboxed preview, PDF preview, undertaking blocked (360 px and desktop) | `node tests/e2e/templates-screen.mjs http://127.0.0.1:8080 docs/evidence/slice-4/screen` against a fresh `pnpm dev:up` | `screen/*.png` |
| PDF container has no internet | `pdf` sits only on the internal `data` network; fetch and DNS from inside fail | `pdf-no-internet.txt` |

Render the samples yourself against the running stack:

```bash
docker compose --env-file infra/docker/dev.env -f infra/docker/compose.yml -f infra/docker/compose.dev.yml exec api node dist/cli/render-samples.js /tmp/samples
```

Still needs people (docs/later.md): sign-off against the paper form (Q-56), a Tamil reader on the company printer, and the real undertaking text (Q-57).

## Slice 5 gate

| Item | How it is checked | Evidence (`docs/evidence/slice-5`) |
|---|---|---|
| Group of five with different amounts saved, resumed after the browser closed at step 3 of 5, submitted at 360 px: five borrower numbers under one application number | `node tests/e2e/group-application-360.mjs http://127.0.0.1:8080 docs/evidence/slice-5/screenshots` against a fresh `pnpm dev:up` | `e2e-group-application-360.txt`, `screenshots/` |
| Refused for allocation mismatch (difference shown) and missing leader; the database refuses two leaders | `apps/api/test/sales.test.ts` "gate 2" | `api-sales-test.txt` |
| A check without consent refused by the API (422 consent_required) and the database (missing, wrong purpose, withdrawn) | `sales.test.ts` "gate 3"; `database/tests/rules.test.ts` 16, S5-1 to S5-4 | `api-sales-test.txt`, `db-rules-test.txt` |
| Returned application: only flagged fields open, unflagged changes 409 not_editable, resubmit works | `sales.test.ts` "gate 4"; e2e screenshots 07 to 09 | `api-sales-test.txt`, `screenshots/` |
| Agent's verification response holds status only | `sales.test.ts` "gate 5" prints agent and admin JSON side by side | `api-sales-test.txt` |

DUMMY products `DUMMY-GROUP` and `DUMMY-IND` are active in demo data; the real GROUP, INDIVIDUAL and BUSINESS products stay inactive until their terms are confirmed. Verification providers are the labelled mock; the mock scenario is chosen by putting `mock:<scenario>` in a DUMMY customer's name.

## Slice 6 gate

| Item | How it is checked | Evidence (`docs/evidence/slice-6`) |
|---|---|---|
| Approval refused without an approved policy | `apps/api/test/loans.test.ts` "gate 1" (409 `policy_not_approved`); `database/tests/rules.test.ts` 18 and S6-1; e2e screenshot 01 | `api-loans-test.txt`, `db-rules-test.txt`, `e2e-approval-disbursement.txt` |
| Five borrowers, one rejected: four `sanctioned` loans, zero ledger rows, principal ₹0.00 | `loans.test.ts` "gate 2"; admin Playwright run `node tests/e2e/approval-disbursement.mjs http://127.0.0.1:8080 docs/evidence/slice-6/screenshots` on a fresh `pnpm dev:up`, which prints the psql counts | `api-loans-test.txt`, `e2e-approval-disbursement.txt`, `screenshots/04` |
| Success without evidence refused (422 `evidence_required`); a failed then successful transfer shows attempts #1 and #2 | `loans.test.ts` "gate 3"; rule tests S6-2, S6-3; e2e screenshots 08 and 09 | `api-loans-test.txt`, `screenshots/09-attempts-1-failed-2-successful.png` |
| Interest job run twice: one demand per instalment | `docker exec newwin-worker-1 node dist/cli.js interest-demand --as-of 2027-03-15` twice, then psql; `apps/worker/test/jobs.test.ts` "gate 4" | `interest-demand-twice.txt`, `worker-jobs-test.txt` |
| Reconciliation clean (0 findings); a broken copy shows findings | `docker exec newwin-worker-1 node dist/cli.js reconciliation` on the live database and on a pg_dump copy with one principal changed; `jobs.test.ts` "gate 5" | `reconciliation.txt`, `worker-jobs-test.txt` |

The policy used is DUMMY-FLAT v1 (flat, 12% a year, 52 periods, instalments to ₹1): demo data only, labelled DUMMY on every screen, and refused in production. The schedule for ₹10,000 over 10 weeks matches §18.4 Example 1 (interest ₹230.77). Change request: `docs/decisions/0004-reconciliation-and-reauth.md`.

## Slice 7 gate

| Item | How it is checked | Evidence (`docs/evidence/slice-7`) |
|---|---|---|
| T-13 to T-15, T-19 and T-20 | `apps/api/test/collections.test.ts` (T-13 reversal, T-14 older payment reversed after a newer one, T-15 interest job run twice through the worker's `runInterestDemand`, T-19 two payments at once, T-20 23:59 and 00:01 IST); rule tests S7-1 to S7-5 | `vitest-collections.txt`, `full-test.txt` |
| Five members paying 1,023 / 1,023 / 600 / nothing / 1,023: four payments, four receipts, one follow-up | Agent Playwright run at 360 px, `node tests/e2e/collection-360.mjs http://127.0.0.1:8080 docs/evidence/slice-7/screenshots` on a fresh `pnpm dev:up`, which prints the psql counts; `collections.test.ts` "group sheet" | `e2e-collection-360.txt`, `screenshots/03` and `04` |
| The same request twice makes one payment; 20 parallel payments leave a correct balance | e2e (posted = allocated = ledger = instalments); `collections.test.ts` "retries and parallel payments" | `e2e-collection-360.txt`, `vitest-collections.txt` |
| Reversal by the requester refused (403 `same_person`); approved by another admin restores the balance and voids the receipt | e2e and `collections.test.ts` T-13 | `e2e-collection-360.txt`, `screenshots/10` and `11` |
| A payment while the pdf service is stopped posts; its receipt is rendered once the service is back | e2e (`docker stop newwin-pdf-1`, then `docker start`); `collections.test.ts` "pdf service being down" | `e2e-collection-360.txt`, `screenshots/06` |

The receipt template is activated by the e2e as an admin would after checking it; every receipt layout is DUMMY. Settings for partial payments (Q-39), payment through the leader (Q-38) and the weekly contact limit (Q-41) are unconfirmed and refused in production. Change request: `docs/decisions/0005-collection.md`.

## Slice 8 gate

| Item | How it is checked | Evidence (`docs/evidence/slice-8`) |
|---|---|---|
| Every money KPI equals its report, difference 0.00 | `apps/api/test/reports.test.ts` "gate 1" for three filter sets (all loans, Agent B only, branch 1 group loans); the admin Playwright run reads the cards on screen and compares them with the reports, then the Agent B filter (kept in the URL) | `vitest-reports.txt`, `e2e-reports.txt`, `screenshots/01` and `02` |
| A broken total shows "Does not reconcile" and blocks the final export | One principal allocation changed by ₹0.01 as the database owner with the append-only trigger disabled (test database, and the throwaway dev stack in the e2e), then put back: banner, final buttons disabled, `POST /reports/daily_collection/export` answers 409 `does_not_reconcile`, a draft export works | `vitest-reports.txt`, `e2e-reports.txt`, `screenshots/06`, `exports/export-daily-collection-DRAFT.pdf` |
| Agent reports hold only the agent's data | Agent A and Agent B run their four reports; every loan in them is checked against the agent's scope (psql in the e2e); Disbursement and Financial Summary answer 403; the agent dashboard target equals the agent's Daily Collection | `vitest-reports.txt`, `e2e-reports.txt`, `screenshots/07` to `09` |
| Exports: PDF with letterhead, filters, page numbers, generated-by; Excel with numbers, dates, a filters sheet and escaped formulas; audited, `financial`, not for Drive | `reports.test.ts` "exports" and "exports while the pdf service is down" (queued, then built by the 30 s retry); rule tests S8-1 and S8-2 (append-only export tables) | `vitest-reports.txt`, `rules-s8.txt`, `exports/` |

Run the browser part on a fresh `pnpm dev:up` with `node tests/e2e/reports.mjs http://127.0.0.1:8080 docs/evidence/slice-8/screenshots`. The letterhead uses the lender name setting and says DUMMY when it is not set (Q-01). Statutory reports wait for the company's answer on the Tamil Nadu Act. Change request: `docs/decisions/0006-reports.md`. Full suite: `full-test.txt`.


## Slice 9 gate

The repository part is checked here. The parts that need Google, Cloudflare and the office computer are done by the company, following `infra/office-server/README.md`, and their output is added to `docs/evidence/slice-9` when it arrives.

| Item | How it is checked | Evidence (`docs/evidence/slice-9`) | State |
|---|---|---|---|
| Encrypted full backup, change log and files in the Shared Drive | Backup service (`infra/backup`): base backup, change log every minute, files and config hourly, all encrypted with age to two public keys; production refuses a non-Drive remote, a DUMMY Drive secret or fewer than two keys. Locally the target is a folder labelled DRIVE STAND-IN | `backup-alerts-local.txt`, `restore-rehearsal.txt` | Repo part done; Drive pending the company's step 1–2 and 5 |
| Full restore on a second computer from Drive only, reconciliation clean | `infra/office-server/restore.sh` rehearsed twice per run (key 2, then key 1 after the files disk was emptied): row counts identical, reconciliation findings 0. CI runs the same rehearsal (`rehearse-restore.sh`) | `restore-rehearsal.txt`, `rehearse-restore-script.txt` | Rehearsal passed on the stand-in, which does not count; real restore pending step 6 |
| Alerts: internet unplugged, backup stopped, second disk missing | Backup `check` fails on disk missing, change log behind or failing, base older than 26 h; Healthchecks.io heartbeats; UptimeRobot on `/api/v1/healthz` | `backup-alerts-local.txt`, `second-disk-removed.txt` | Local checks pass; real alerts pending steps 4–5 |
| Restart after a power cut, CRM back by itself | `newwin.service`, Compose `restart: unless-stopped`, NUT shutdown, BIOS power-on (README step 5) | — | Pending step 5 |
| Port scan of the office address shows nothing open | ufw deny incoming, Cloudflare tunnel only (README step 5) | — | Pending step 5 |
| Scenarios E1, E2, E3, E5–E9 | `apps/api/test/scenarios.test.ts`, one `[gate]` line each | `scenarios.txt`, `full-test.txt`, `screenshots/` | Passed |
| §30.7 launch checklist signed, or each item marked blocked | `docs/launch-checklist.md` | — | Pending step 7 |

Release, rollback and smoke test: `infra/office-server/release.sh`, `smoke-test.sh` (`smoke-test-dev.txt`). Runbooks: `docs/runbooks`. Change request: `docs/decisions/0007-ops-closure.md`. One `tests/e2e/collection-360.mjs` run in the sandbox timed out waiting for a follow-up label after every data step had completed; the run before it passed.

## UI refresh (decision 0008)

Type scale 13/15/17/22/32 px (body 15 desktop, 17 phone), 16 px cards with a soft shadow, pill buttons and badges, grouped sidebar, header search, and new admin and agent dashboards with a weekly collections chart. Colours unchanged (teal).

| Check | Evidence (`docs/evidence/ui-refresh`) |
|---|---|
| Weekly chart: each day's collected equals that day's Daily Collection report; today equals the KPIs (admin, three filter sets; both agents) | `weekly-chart-api.txt`, `full-test.txt` |
| Dashboard KPIs still equal their reports through the new cards; agent scope; exports; "does not reconcile" | `e2e-reports.txt`, `screenshots/` |
| Build, lint, typecheck; full suite | `build-lint-typecheck.txt`, `full-test.txt` |
| Restore fix found while testing: restored files owned by the CRM user, and a new upload probed | `docs/evidence/slice-9/rehearse-restore-script.txt` |

## Fix: field agent of an admin's application (decision 0009)

An admin can now start a loan for a borrower no agent serves: the loan step asks for the field agent
(filled in when one serves the borrower). New `GET /applications/responsible-agent`.

| Check | Evidence (`docs/evidence/fix-0009`) |
|---|---|
| Refused without an agent; created with the chosen agent; shown read-only after; PAN check started and found in the Verification queue; center's one agent filled in (1280 and 360 px) | `e2e-admin-application-agent.txt`, screenshots `01`–`04` |
| API: refusal, choice, inactive id refused, fill-in order, agent scope and bad query | `full-test.txt` |
| Build, lint, typecheck | `build-lint-typecheck.txt` |
