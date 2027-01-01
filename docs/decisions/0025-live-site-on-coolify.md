# 0025. Live site on the owner's Coolify

Status: accepted by the owner (chat, 1 Jan 2027: make the same Coolify app the main product, and
"Approve, build it" for the plan that runs the live system on the Coolify server instead of New Win's
office computer). **New Win's own agreement is still needed**, in writing, before real data goes in:
customers' data will be on a rented server (§36 item 13 allows the move).

- `infra/coolify/docker-compose.live.yml` runs New Win as `APP_ENV=production`, in the same Coolify app
  as the test site (0023). Changing the app's compose file location is the switch, and the way back.
- Every production refusal stays: unconfirmed settings, DUMMY users, mock providers, sample papers.
  Aadhaar provider, PAN, credit check and messaging are off, because New Win has no contract for them.
- The live site has its own empty storage (`live-*`). The test site's data is not converted and not
  deleted by the switch. Deleting it is a separate step that the owner approves.
- The deploy finishes before the API is ready: the API waits until the company's settings are
  confirmed in the `console` service, then starts by itself.
- The API and worker cannot read the database owner's password, the backup password or the Google
  account. Only the backup role may copy the whole database.
- The site does not start without two age public keys, a Google Shared Drive, its service account and
  an outside monitor.

Different from §34.4, because the server has one disk, shared with other sites:

| | Office computer | Coolify server |
|---|---|---|
| Second place for backups | Second disk and Google Drive | Google Drive only |
| Change log kept locally | 14 days, plain and encrypted | 1 to 2 days, encrypted and compressed only |
| Nightly copies kept locally | 35 days and 12 months | 3 days and the first of the month |
| Disk encryption | LUKS | The provider's disk, not encrypted by us |

Google Drive keeps everything: nothing is deleted there by the system. If Google Drive cannot be
reached, encrypted copies wait on the server and the outside monitor gives an alarm.

The app keeps ID pictures, bank statements and credit reports encrypted on the server. Other uploads,
such as customer photos and signed papers, and the database itself are not encrypted there. Whoever
controls the server controls its keys too: the Coolify login needs a strong password and two-step
sign-in.
