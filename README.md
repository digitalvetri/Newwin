# New Win Microfinance CRM

Source of truth: [docs/NEW_WIN_MICROFINANCE_CRM.md](docs/NEW_WIN_MICROFINANCE_CRM.md). Working rules: [CLAUDE.md](CLAUDE.md).
Current slice: **2, Finance engine** (Appendix C). Slice 1, Foundation, is merged.

## Layout

| Path | What |
|---|---|
| `apps/api` | NestJS API (`/api/v1`): auth, admin TOTP, sessions, access guard, scope, audit, organization, agents, settings |
| `apps/web` | React app shell for admin and agent |
| `apps/worker` | Background worker (heartbeat only in Slice 1) |
| `packages/contracts` | Zod request and response schemas shared by API and web |
| `packages/finance-engine` | Pure repayment engine (§18): schedules, rounding, holidays, allocation, overdue, closure quote, effective rate. No database, network or clock |
| `packages/integrations` | Provider interfaces; mocks are labelled and refused in production |
| `database` | SQL migrations (0001 is §24.3 verbatim), seed, DUMMY demo data, rule tests |
| `infra/docker` | Dockerfile, Caddyfile, `compose.yml` (§34.3) and `compose.dev.yml` |
| `docs/decisions` | Decisions and change requests |
| `docs/later.md` | Ideas kept out of the current slice |
| `docs/evidence` | Gate screenshots |

## Run it

Needs Docker with Compose v2.

```bash
pnpm dev:up
```

Then open http://127.0.0.1:8080. `dev-up.sh` makes development secrets and folders, builds the
images, runs migrations, seed and DUMMY demo data, and waits until every service is healthy.

```bash
pnpm dev:down
```

### Demo logins (DUMMY, development only)

Password for all three: `Dummy-Passw0rd-2026`.

| Phone | Who | Notes |
|---|---|---|
| 9000000001 | DUMMY Admin | Sets up TOTP on first sign-in |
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
