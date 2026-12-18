# 0003 Correction items, and API steps brought forward (Slice 5)

Status: **approved** with the Slice 5 plan (change request; one table added, nothing removed)
Date: 2026-12-18
Slice: 5

## What the spec says

§15.4: an admin returns an application "with the items to correct"; the agent may change only
those items (and what depends on them) and resubmits. §24.3 has no table that records which
items were flagged, and `approval_history` (append-only) holds one free-text reason per action.

## Change

| Change | Why |
|---|---|
| Table `application_correction_items` (migration 0004): application, optional member, field, who asked, when, and when it was resolved | The API must know which fields are open on a returned application, field by field, to refuse the rest with 409 `not_editable` (gate item 4). A composite foreign key keeps a member item on a member of the same application. Rows are resolved at resubmission, never deleted. |
| `POST /applications/{id}/start-review` and `POST /applications/{id}/request-correction` from §27.18 | Needed to return an application in this slice. Both need `approval.decide`. Approve and reject stay in Slice 6. |
| `POST /applications` takes `customer_id` (individual loans) and `agent_id` (admin only) | §27.16 shows the group form only. An individual application needs its borrower; an admin creating one must say whose it is (defaults to the group's or customer's assigned agent). |
| `GET /products` (§27.15), read-only | The wizards list products and their amount and duration options. Agents see active products only. Creating and editing products is not built. |
| Setting `verification_consent_purposes` (unconfirmed) | §8.2 names consent purposes for Aadhaar, PAN and credit bureau only. Voter ID, bank and business document checks use `loan_processing` as a DUMMY choice; production refuses the setting while unconfirmed (docs/later.md). |
| Setting `group_size_limits` (unconfirmed, Q-33) | Unset outside production: submission warns that no limit was applied. Production refuses it while unconfirmed. |

## Effect

Clients written against §27 keep working. Every new route is in the endpoint test matrix
(`apps/api/test/endpoints.test.ts`); the database rules for the new table are tests S5-6.
