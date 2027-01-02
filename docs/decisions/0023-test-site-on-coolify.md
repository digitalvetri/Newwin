# 0023. Test site on the owner's Coolify

Status: accepted (owner, chat 20 Dec 2026: "Test site first", then "i have my coolify i need to
deploy it in"; the domain is attached later). Decision 0025 adds a live site in the same app.

- `infra/coolify/docker-compose.yml` runs New Win as `APP_ENV=staging` with DUMMY data only (§34.1).
  It is not production: real loans need the office computer and the signed launch checklist (§30.7).
- Coolify builds from GitHub and provides HTTPS. Only the web proxy gets a domain; no port is
  published, so the database, the API and the PDF service are not reachable from outside.
- The sample password is public in the repository. Staging refuses it: Coolify makes a password
  (`SERVICE_PASSWORD_LOGIN`) and the DUMMY users get that one when the data is first loaded (since decision 0033 only two DUMMY Admins). Changing
  the variable later does not change the users; they change it on their Profile.
- Database passwords and encryption keys are made once on the server in a private volume and are
  never printed. Deleting the volumes deletes the site's data and keys together.
- Providers and the virus scan are labelled mocks. There are no backups: the data is DUMMY.
- Nobody may enter a real person's details or upload a real Aadhaar here.
- The server is shared with other live apps, so each service has a memory and CPU limit (3 GB in all)
  and automatic deploys are off: an update happens only when someone presses Deploy.
