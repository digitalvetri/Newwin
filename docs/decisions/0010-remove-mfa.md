# 0010. Remove two-factor sign-in (MFA)

Status: accepted (owner decision in chat, 19 Dec 2026: "the two-factor thing is not needed for even
the admin, so we can remove that concept entirely").
Change request to §4.4 "Admin MFA" (was [C]) and "Agent MFA" ([R]), and §4.5 "An admin without
MFA cannot reach any page except MFA setup".

## What changes
- Sign-in is mobile number or email plus password, for every role. There is no TOTP, no
  recovery codes and no MFA setup page.
- `POST /auth/mfa/verify` and `POST /auth/mfa/setup` are removed. `POST /auth/login` returns the
  user and CSRF token only (no `mfa_required` / `mfa_setup_required`).
- The re-check before releasing money, approving a policy or changing roles (§4.4 "Re-check") stays,
  with the password only.
- The `agent_mfa_enabled` setting is removed.
- Migration 0010 drops `users.mfa_enabled`, `users.mfa_secret_enc`, `users.mfa_recovery_hashes` and
  `user_sessions.mfa_passed_at`, so no unused secrets stay on disk.

## What stays
- Lockout after 5 failures, progressive delay, admin alert, HttpOnly SameSite=Strict cookies, idle
  and absolute session expiry, password strength and breached-password checks.

## Risk the owner accepts
A stolen or guessed admin password now gives full access, including approving and releasing
money, with nothing else to stop it. The password re-check before money actions does not help
against a stolen password. Keep admin passwords long and unique, and end sessions on a lost device
(`runbooks/stolen-computer.md`).
