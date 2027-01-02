# 0033 The test site without sample data

Date: 2 January 2027. The owner asked to remove all dummy data and to keep only the Admin.

- The test site starts with **two DUMMY Admins** (an Admin and a second one, because another person must
  approve some steps) and nothing else: no branch, staff, customer, loan or sample loan product. The three
  products of New Win are there, off and without a rate, as on the live site.
- A deploy adds the Admins only to a database without any user (`demo-admins`). What the Admin removes stays away.
- Money records are never deleted row by row (rule 3). The old sample database was replaced by a new empty one,
  after a backup.
- It is still the test site (`APP_ENV=staging`): no real customer, Aadhaar or loan goes in. That waits for the live
  site (0025).
- The development copy and the tests keep their sample data.
