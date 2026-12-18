# Runbook: office offline (§34.3)

**Signs:** the outside monitor alerts (`system` heartbeat down, UptimeRobot down); agents cannot open the CRM.

1. The named person checks the alert and calls the office: is there power, is the internet up?
2. Tell agents to collect with the numbered, company-approved **paper receipt books** (Q-43):
   one receipt per payment, amount in figures and words, borrower's signature or thumb, agent's name.
3. Internet only: the mobile-data line takes over by itself within a minute (`newwin-netwatch`);
   if both lines are down, ask the provider. Power: see `power-and-disks.md`.
4. When the CRM is back, enter each paper receipt **the same day**, with the book and receipt
   number in the remarks. An admin checks the day's list against the books and signs the book.
5. If the computer is dead: `restore.md` on the spare computer.
6. Record the outage (start, end, cause, receipts entered from paper).

Offline mode in the app (§19.7, Q-44) would shorten this; it is not built.
