# 0008. UI refresh: larger type, softer cards, dashboard layout

Status: accepted (UI refresh plan, approved by the company: "Keep teal, include the weekly chart").
Change request to §28.1, which was marked [C].

## What changes in §28.1
| Token | Was | Now |
|---|---|---|
| Text sizes | 12, 14, 16, 20, 28 px; body 14 desktop, 16 phone | **13, 15, 17, 22, 32 px**; body **15** desktop, **17** phone |
| Corners | 8 px | **16 px** cards, 12 px inputs and menu items, pill buttons and badges |
| Cards | border | border plus a soft shadow (`--shadow-card`) |

Colours are unchanged: one teal (`#0F6B66`), the same status colours. The navy of the reference
design was not taken, because blue already means Submitted / Pending / Processing in the badges
(§28.2). No gradients: the highlighted KPI card is a flat teal fill.

## Shell
- Sidebar grouped into MENU (daily work) and GENERAL (agents, settings, profile); the active item
  has a teal bar. The development-time slice numbers next to menu items are gone.
- Header: customer search (name, customer ID or mobile; opens the customer list with `?q=`), and a
  user chip with initials. Menu count badges were left out: the shell reloads on every page and
  would need its own counts endpoint (see later.md).

## Dashboards
- Admin: the four money KPIs first (the first one filled teal), then **Collections this week**,
  approvals and verifications waiting, agents today, today's progress ring, and the latest
  reconciliation run (for users who may open the runs). The smaller KPIs and all nine widget tables
  stay below. Nothing was removed.
- Agent: progress ring with the target, two large buttons (New sale, Collect), my collections this
  week, then the existing lists.

## Weekly chart data (new API field)
`GET /dashboard/summary` and `GET /dashboard/agent` gain `week`: Monday to Sunday of today's IST
week, `{ date, due, collected, future }`.
- `due`: instalments scheduled that day on the current schedules of active and closed loans.
- `collected`: admin, payments net of reversals by value date (the "Collected today" definition);
  agent, payments that agent posted (the agent's "Collected today" definition). `null` for future days.
- Test: each past day equals that day's Daily Collection report (`reports.test.ts`).

## Found while testing: restore left uploaded files owned by root
`restore.sh` copied the decrypted files as root, so the CRM (uid 1000) could not add new uploads
into restored folders (EACCES). The restore now gives the files to uid 1000, the same owner as
`setup.sh`, and proves an upload would work by writing and removing a probe in a restored folder.
The copy and the ownership change run as root inside the backup image, so an admin in the docker
group (and the CI runner) can restore over a files disk already owned by uid 1000.

## Found while testing: the rehearsal could pass with counts that differ
`diff … && echo IDENTICAL` printed nothing on a difference but did not stop the script, so it still
ended with REHEARSAL PASSED (rule 8). A difference now fails the rehearsal. The comparison counts
ledger rows posted up to the "before" snapshot: the restored CRM's worker posts today's interest
demand as soon as it starts (seen: 7 `interest_demand` rows), which is correct new work, not a
difference in the restored data. The rehearsal also clears old change-log files from the stand-in
second disk, which a `down -v` database would otherwise collide with.
