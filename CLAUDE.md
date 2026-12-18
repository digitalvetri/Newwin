Source of truth: docs/NEW_WIN_MICROFINANCE_CRM.md. It is long: grep the heading and read only the
sections the task names.

1. Never invent a policy, rate, fee, legal text or API. TBD values become settings marked
   unconfirmed. Staging may use DUMMY policies. Production must refuse unconfirmed ones.
2. Money: NUMERIC(14,2) and decimal.js. No floating point.
3. Never update or delete rows in append-only tables.
4. Every endpoint declares a permission and applies agent scope. Outside scope returns 404.
5. Never store, log or display a full Aadhaar number.
6. Mocks and dummy data are labelled and cannot run in production.
7. Do not write or translate Tamil legal text.
8. No silent failures.
9. Everything runs in Docker Compose. PostgreSQL is the only database. Google Drive holds only
   encrypted backups and files with drive_allowed = true.
10. Build only the current slice. Put other ideas in docs/later.md.
11. Show a short plan, with an ASCII wireframe for screens, and wait for approval before code.
12. Finish by pasting real command output for every gate item. "Should work" is not evidence.
