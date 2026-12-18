# common-passwords.txt

Entries of 12 characters or more from the UK NCSC "100k most used passwords" list, lower-cased and
de-duplicated. Source: SecLists, `Passwords/Common-Credentials/100k-most-used-passwords-NCSC.txt`
(MIT licence, Copyright (c) 2018 Daniel Miessler). Shorter entries are omitted because the API
already refuses passwords under 12 characters (§27.4).

This is the offline breached-password check of §29.2. A live lookup against a breach database
would send password hash prefixes to an outside service; it is listed in docs/later.md for a decision.
