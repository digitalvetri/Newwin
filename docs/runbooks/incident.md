# Runbook: incident response (§29.5)

Named roles before launch (Q-04): incident lead, technical lead, and the lawyer to call.

1. **Detect.** Outside monitor alert, staff report, provider notice, or an odd entry in the audit log.
2. **Contain.** End logins (deactivate the user, or all sessions as in `stolen-computer.md` step 2), block access (Cloudflare
   Access: remove users; or stop the tunnel), revoke keys (`key-rotation.md`). Keep evidence:
   `docker compose logs > incident-<date>.log`, copies of the audit log. Do not wipe anything.
3. **Assess.** Whose data, what kind (the data classes of §29.1), how many people, since when.
4. **Notify.** The incident lead decides with the lawyer. CERT-In: certain incidents within six
   hours. DPDP Rules (once in force): affected people and the Data Protection Board without delay,
   details to the Board within 72 hours. Check RBI, bureau and UIDAI terms.
5. **Recover.** Fix the cause, restore if needed (`restore.md`), reset credentials.
6. **Learn.** Write-up within two weeks: timeline, cause, what changes.

Start a log at the first minute: time, who, what was seen, what was done.
