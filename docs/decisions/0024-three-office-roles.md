# 0024 Three office roles

Date: 31 December 2026. Source: `docs/NEW_WIN_FIX_ALL.md`, A7. It replaces the two roles of §4.1 and
the second-admin payout approval (Q-64, decisions 0018 and 0020).

- Every office user has one role: Admin (all branches), Branch Manager or Branch Credit Manager (one branch each). Field agents are as before.
- The Branch Manager applies, the Admin approves, the Credit Manager pays. The Admin's approval is the permission to pay. One person never does two of these on one loan.
- While someone is on leave the Admin gives their role to another office user between two dates.
- The table of who may do what is `packages/contracts/src/permissions.ts`. The server checks it on every route.
- Records of another branch answer 404. A refused action (403) is written to the audit log.

Existing users keep their role. The Admin gives the new roles in Settings, Users & agents.
