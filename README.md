# New Win Microfinance CRM

Source of truth: [docs/NEW_WIN_MICROFINANCE_CRM.md](docs/NEW_WIN_MICROFINANCE_CRM.md). Working rules: [CLAUDE.md](CLAUDE.md).
Current slice: **1, Foundation** (Appendix C).

## Layout

| Path | What |
|---|---|
| `apps/api` | NestJS API (`/api/v1`): auth, admin TOTP, sessions, access guard, scope, audit, organization, agents, settings |
| `apps/web` | React app shell for admin and agent |
| `apps/worker` | Background worker (heartbeat only in Slice 1) |
| `packages/contracts` | Zod request and response schemas shared by API and web |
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
