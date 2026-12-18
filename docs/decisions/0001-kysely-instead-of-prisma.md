# 0001 Change request: Kysely instead of Prisma for queries

Status: **proposed, needs approval** (the spec's §26 row "Queries" is a [T] decision; this is the change request it asks for)
Date: 2026-12-18
Slice: 1

## What the spec says

§26, "Queries": *Prisma for normal queries, SQL migrations, raw SQL for ledger and reports.*
Reason given: type safety without giving up triggers and partial indexes.

## What happened

Migration 0001 is §24.3 verbatim. Introspecting it with Prisma 7 (`prisma db pull`) gives a
schema that Prisma itself rejects: it reads the 17 partial unique indexes in §24.3 (for example
"one open assignment per center") as one-to-one relations and fails validation. Making it pass
means editing the generated schema by hand and keeping those edits in step with every
migration, or dropping the partial indexes, which §24.3 needs.

## What was built instead

- **Kysely 0.28** query builder, with types generated from the live database by
  `kysely-codegen` (`pnpm --filter @newwin/api codegen:db`). The types come from the SQL
  migrations, so the database stays the single source of truth.
- SQL migrations are unchanged from the plan.
- Parameterised `sql` templates for the scope rules, as §26 allows for raw SQL.
- The architecture lint refuses `sql.raw`, `sql.lit` and string-built queries.

## Effect

| | Prisma (spec) | Kysely (built) |
|---|---|---|
| Type safety | Generated client | Generated table types; every query is type-checked |
| Partial indexes and triggers | Fail introspection | No conflict: the builder does not model them |
| Money | `Decimal` | `NUMERIC` returned as string, handled with decimal.js (rule 2) |
| Styles in the code | Two (Prisma and raw SQL) | One builder; raw SQL only through parameterised templates |

## Asked of the company / reviewer

Approve Kysely, or say which alternative to use. Until then Slice 1 stands as built; moving to
Prisma later would touch only the service files under `apps/api/src/modules`.
