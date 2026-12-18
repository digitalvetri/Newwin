# Launch checklist (§30.7 launch gate, §33.5 release gate)

**No real loan may be entered in production until a named company officer has signed every item
below, or marked it BLOCKED with the reason.** Answers and opinions are filed in
`docs/company-answers/`. Status today: every item is open; none can be ticked by the developer.

Officer's name and role: ______________________  Date: ____________

## §30.7 Legal and policy (company officer and lawyer)

| # | Item | Question | Signed / BLOCKED (reason) | Initials |
|---|---|---|---|---|
| 1 | Legal name and type of the lender | Q-01, Q-02, Q-03 | | |
| 2 | RBI registration, or a legal opinion that none is needed | Q-11 to Q-15 | | |
| 3 | Tamil Nadu registration number, or a legal opinion that none is needed | Q-16, §30.3 | | |
| 4 | Interest policy reviewed by a lawyer (the DUMMY policies are replaced by approved ones) | Q-23, Q-24, Q-25 | | |
| 5 | Undertaking, agreement, terms statement and loan card reviewed (templates activated by an admin; Tamil text approved, rule 7) | §13, §23 | | |
| 6 | Privacy notice and consent wording approved | §30.5 | | |
| 7 | Aadhaar and credit bureau route confirmed, or those checks switched off (`PROVIDER_*=off`) | Q-17, Q-18, Q-48, Q-50 | | |
| 8 | Lawyer has approved Cloudflare access and keeping encrypted backups, and later receipts and reports, in Google Drive, possibly outside India | Q-79 | | |
| 9 | A full restore on a second computer has succeeded (`docs/runbooks/restore.md`, quarterly test; output attached) | §34.4 | | |

## Slice 9 operations (filled from the outputs sent back; office-server README steps 1 to 7)

| # | Item | Evidence | Done / BLOCKED | Initials |
|---|---|---|---|---|
| 10 | Encrypted full backup, change log and files visible in the Shared Drive | Step 6.1 screenshots | | |
| 11 | Two named people hold the backup private keys (names) | Step 2 | | |
| 12 | Alerts received: internet unplugged, backup stopped, second disk missing | Steps 6.2, 6.4, 6.5 | | |
| 13 | Computer restarted after a power cut and the CRM came back by itself | Step 6.6 | | |
| 14 | Port scan of the office address shows nothing open | Step 6.7 | | |
| 15 | Named people for incident response: incident lead, technical lead (Q-04) | §29.5 | | |
| 16 | Paper receipt books numbered and approved for offline days (Q-43) | `runbooks/office-offline.md` | | |
| 17 | Collection hours set for releases (`RELEASE_BLOCKED_HOURS`) | `runbooks/release.md` | | |

## §33.5 Quality gate for this release

| # | Item | Evidence | Done |
|---|---|---|---|
| 18 | All tests pass | CI run of the release tag | |
| 19 | Finance engine coverage 100% of branches | CI, `pnpm test` | |
| 20 | No high-severity security findings | review notes | |
| 21 | Migrations tested on a copy | staging, or `rehearse-restore.sh` then `release.sh` on staging | |
| 22 | Reconciliation clean on staging | `smoke-test.sh` output on staging | |
| 23 | Evidence attached to the release | GitHub release page | |

Signature: ______________________
