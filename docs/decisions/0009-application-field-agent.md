# 0009. The field agent of an admin's application

Status: accepted (fix plan approved by the company: "Approve the fix").
Addition to §27.16. Found in use: an admin who registered a borrower could not start a loan for
them, so no check could be started and nothing reached the Verification queue.

## The problem
`POST /applications` by an admin took the agent only from a direct assignment of the borrower
(or group). A borrower registered by an admin, in a center with no agent, has none, and the loan
form had no way to choose one: the save failed with
"agent_id: Choose the field agent this application belongs to".

## What changes
- **Loan step (admins only, before the application exists):** a required "Field agent" dropdown
  of active agents. After creation the agent is shown read-only. Field agents never see it: their
  applications are always their own (unchanged).
- **Who is filled in:** the same order as the scope rules (§4.3), active agents only:
  1. the agent assigned to the borrower or group directly;
  2. else the agent who registered it, while nobody is assigned;
  3. else the center's agent, only when the center has exactly one (centers may be shared).
  Nothing found: the admin must choose. The server uses the same rule when `agent_id` is left out.
- **Explicit choice:** must be an active field agent; otherwise 422 "Choose an active field agent"
  (before, any agent profile was taken, deactivated ones included).

## New endpoint
**`GET /applications/responsible-agent?customer_id=…`** or **`?group_id=…`** (exactly one)

- Access: `application.write`; scope as for the borrower or group (outside scope: 404)
- An agent is answered with themselves
- Errors: 404 not_found · 422 validation_failed

```jsonc
// response
{"data": {"id": "uuid-1", "full_name": "DUMMY Agent A"}}   // or {"data": null}
```

## Not changed
Checks still start from "Before submitting" with the matching consent (§8.1). A "Start check"
button on the customer profile is noted in `docs/later.md`.
