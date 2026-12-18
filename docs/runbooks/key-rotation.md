# Runbook: key rotation (§34.6 yearly, and after an incident)

| Key | Where | How |
|---|---|---|
| Backup age keys (two people) | each holder | New pair with `age-keygen`; put both new **public** keys in `AGE_PUBLIC_KEYS`; restart the backup service; take a full backup. Keep the old private keys until every backup made with the old public keys has aged out (12 months for monthly copies). |
| Drive service account key | Google Cloud | Create a new JSON key, replace `secrets/drive_service_account`, restart backup, then delete the old key in the console. |
| Tunnel token | Cloudflare | Refresh the token on the tunnel page, replace `secrets/tunnel_token`, restart `tunnel`. |
| Registry read token | GitHub | New token with `read:packages`, `docker login ghcr.io`, revoke the old one. |
| `session_key` | `secrets/` | New random value; restart api. Signed upload/view links and form tokens issued before stop working (logins are ended separately, `stolen-computer.md`). |
| Database passwords | `secrets/` | New value in `secrets/app_db_password` or `backup_db_password`; run the migrate one-shot (it sets the role passwords), restart api, worker, backup. |
| `field_key`, `index_key` | `secrets/` | Not rotated by hand: they encrypt stored fields. Needs a re-encryption job (later.md). |

Record each rotation (date, who) in the maintenance log. Never send a key by email or chat.
