-- Migration 0003 (Slice 3): household lists are replaced as a set by PUT /customers/{id}/household
-- (§27.9). Family members and assets are configuration of the profile, not financial history, so the
-- app user may delete them when the set is replaced. The audit log keeps every earlier set (§29.2).
GRANT DELETE ON family_members, customer_assets TO newwin_app;

-- Customer codes such as NWC-000001 (§27.9 example). Row-locked counter: a rolled-back registration
-- leaves no gap.
INSERT INTO number_sequences (scope, prefix, last_value, pad_length)
VALUES ('customer', 'NWC-', 0, 6)
ON CONFLICT (scope) DO NOTHING;
