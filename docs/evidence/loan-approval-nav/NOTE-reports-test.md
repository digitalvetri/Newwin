# One API test failure, not caused by this change

`full-test.txt` was run at 21:14 UTC, which is 02:44 IST the next day. One test failed:
`reports.test.ts > gate 3 … Agent B sees loans 4 and 5 only` (`collection_target_today` was 0).

The same test fails on unchanged `main` (6f58799) at the same hour:

    FAIL  test/reports.test.ts > gate 3: agent reports hold only the agent’s loans > …
    Tests  1 failed | 6 passed (7)

Cause: `apps/api/test/loan-fixtures.ts` dates the test loans with the UTC date
(`new Date().toISOString().slice(0, 10)`), while the reports use the India date. Between 00:00
and 05:30 IST the two differ, so "due today" is empty. This change touches no API code (only the
web sidebar, the approval page heading and `packages/contracts/src/navigation.ts`, which the API
does not use). The fixture fix is proposed separately.
