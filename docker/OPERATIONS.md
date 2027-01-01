# PasswShare Operations, Backups & KEK Rotation Runbook

## 1. Deployment (Production HTTPS)

1. Create `docker/.env` with fresh secrets (run on the server, from the repository root):
   ```bash
   sh docker/init-env.sh vault.yourdomain.com
   ```
   It copies `docker/.env.example`, sets `chmod 600`, and fills `POSTGRES_PASSWORD`, `API_DB_PASSWORD` and `KEK_V1` with `openssl rand -hex 32` values (hex avoids URI-reserved characters). It never replaces a value that is already set, so running it again is safe. With the domain it also sets `PASSWSHARE_SITE_ADDRESS` and `ALLOWED_ORIGINS`. Never commit `docker/.env`.

   To fill the file by hand instead: copy `docker/.env.example` to `docker/.env` and put a separate `openssl rand -hex 32` value into each of the three keys.
2. **Back up `KEK_V1` right away**, offline and apart from the database backups (a password manager or a printed sheet in a safe). The script prints the new key once. Every secret is encrypted with this key: if it is lost, the database cannot be decrypted by anyone, and if it leaks together with a dump, the dump can be read. `API_DB_PASSWORD` is also required when upgrading an existing volume. Run the normal Compose deployment below with the existing owner credentials. Its one-shot `migrate` service applies pending migrations and grants table-specific access to `passwshare_runtime` before the API starts. Keep the owner credentials for backups and the migration job. The runtime API and DEK rewrap CLI use the restricted role. Run future schema changes through the migration service.
3. Check `PASSWSHARE_SITE_ADDRESS=vault.yourdomain.com`, `ALLOWED_ORIGINS=https://vault.yourdomain.com`, `SECURE_COOKIES=true` (the script sets the first two when given the domain).
4. For the first boot on an empty database, set a unique `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_NAME`, and a unique 12+ character `BOOTSTRAP_ADMIN_PASSWORD` in `docker/.env`.
5. Start the stack:
   ```bash
   docker compose -f docker/docker-compose.yml --env-file docker/.env up -d --build
   ```
6. After verifying login with the bootstrapped `super_admin`, clear all `BOOTSTRAP_ADMIN_*` variables in `docker/.env` and recreate the `api` container.

### Behind an existing reverse proxy

When another proxy on the host already owns ports 80/443, add `-f docker/docker-compose.server.yml`. The `web` container then serves plain HTTP on `127.0.0.1:4130` (change with `SERVER_PORT`); point the host proxy at it and let that proxy terminate HTTPS. Set `PASSWSHARE_SITE_ADDRESS=:80` and `ALLOWED_ORIGINS=https://<public host>` in `docker/.env`.

### Local HTTP Preview (No TLS)
```bash
docker compose -f docker/docker-compose.yml -f docker/docker-compose.local.yml --env-file docker/.env up -d --build
```
Open `http://localhost:8080` (or `http://127.0.0.1:8080`; both are allowed origins). If you open the server under any other address, add it to `ALLOWED_ORIGINS`: otherwise sign-in works but every change (connect code, saving, sign-out) answers "You do not have permission to do this." and the API logs `csrf: request origin is not in ALLOWED_ORIGINS`.

---

## Sign-in lifetime

Sessions extend while they are used: the web interface signs out after 1 hour without requests, the extension after 7 days. Every session ends 90 days after sign-in regardless. An installed extension talks to the server while you browse sign-in pages, which counts as use. Changing the password, or disabling the account, ends sessions at once.

## Two-factor authentication (TOTP)

Each user turns it on for themselves under **Two-factor sign-in** in the web interface (scan the QR code, confirm with a code): a 6-digit code from an authenticator app (Google Authenticator and alike) is then required after the password at sign-in, when changing the password, when showing the QR code that signs a phone in, and when downloading or restoring an encrypted backup. Agent keys are not affected. The web sign-in and the extension ask for the code after the password; reload or reinstall an already installed extension after the server update, older builds cannot enter it. Turning it on does not end other sessions, change the password for that. Enabling returns 10 one-time recovery codes; store them away from the phone. Codes depend on time, so keep NTP running on the server.

If the phone and the recovery codes are both lost, turn it off from the server:

```bash
docker compose -f docker/docker-compose.yml --env-file docker/.env exec api node apps/api/dist/cli/disable-totp.js --email admin@example.com
```

The TOTP secrets are sealed with the KEK; `rewrap-all-deks` rewraps them too (`totpRotatedCount`).

## Forgotten password

Users change their own password under **Change password** in the web interface. If it is forgotten, someone with server access sets a new one (add `-f docker/docker-compose.server.yml` if you run behind another proxy):

```bash
docker compose -f docker/docker-compose.yml --env-file docker/.env exec api \
  node apps/api/dist/cli/reset-password.js --email admin@example.com
```

The command asks for the password twice without showing it, and signs that user out everywhere.

---

## Wrong passwords

Five wrong passwords in a row close sign-in to the account for an hour; each next five close it for a day. A successful sign-in, or a day without attempts, starts the count again. Addresses the person has signed in from during the last 90 days have their own count, so a stranger who knows an email cannot lock its owner out of their usual places. The web interface shows a notice to server admins, to the admins of the person's projects and to the person, and the audit log records `auth.login_locked`. `auth.password_accepted` without a later `auth.login` means that someone gave the right password but no two-factor code: change that password.

To let a locked-out person in before the time is up, set a new password with the `reset-password` command; it also clears the lock.

## Portable vault backups

Open **Encrypted backup** in Personal in the extension or the web vault. Enter your current account password and a separate backup passphrase of at least 12 characters. The account password only authorizes the operation on the server. The browser encrypts the file with the passphrase (AES-256-GCM, key from PBKDF2-SHA256 with 600,000 iterations), and the passphrase is never sent to the server. Store the passphrase apart from the file. Files made before this change were encrypted with the account password of that time: enter that password as the backup passphrase to open them. To transfer accounts or servers, sign into the destination, select its Personal vault and restore the file. The source account email is not required.

Restore never overwrites or deletes anything. It adds the entries that are missing and skips the ones already present: entries whose original ID is still in the vault (restoring into the vault the file came from), and entries a previous restore of the same file created, even if they were moved since. The result reports how many entries were added and skipped. Personal folders are matched to the folder they came from or to the one an earlier restore created; restored entries that are already filed elsewhere stay where they are. Folders that would exceed the limit of 100 are left out and reported. Categories are matched by slug.

A project can be exported and restored from the web vault only by its current project administrator. The right moves with the project: after a transfer the new administrator has it and the previous one does not. Server admin roles grant nothing here. Existing shares and memberships belong to the target server. The limit per file is 5,000 entries and 15 MiB of unencrypted JSON.

On a trusted Compose host, use the operator console for a full PostgreSQL backup or an isolated recovery drill:

```sh
python3 docker/server-backup.py backup /secure/backups
python3 docker/server-backup.py restore /secure/backups/passwshare-example.dump
```

The console requires local Compose access and prompts for an application account. Superadmins may run both operations. Delegate them independently to active server admins using comma-separated user IDs in `SERVER_BACKUP_ADMINS` and `SERVER_RESTORE_ADMINS`. The console authenticates against the running API. Operators with host-level Docker access already control the database and can use the offline recovery procedure below. Restore trusted server dumps only. Restore creates a new database and prints its name. Verify it with the matching KEKs, rerun runtime-role provisioning for that database, and invalidate recovered sessions and agent keys before promoting it. PostgreSQL dumps also contain account and session metadata and require protected backup storage.

## Upgrading to one admin per project

This upgrade leaves every project with exactly one admin, replaces server groups with personal access, and moves AI agents into projects. The changes cannot be undone except from a database backup.

1. Build the new images, but do not start them yet. See what will change, without changing anything:
   ```bash
   docker compose -f docker/docker-compose.yml --env-file docker/.env run --rm --no-deps api node apps/api/dist/cli/check-upgrade.js
   ```
   It lists projects with several admins (the owner stays, the others become lead), projects with a single member, server admins inside projects, groups with access, and agents.
2. Ask the project admins to remove people who do not belong there and to grant access to those who will become lead.
3. Back up the database, then start the new version.
4. Every agent key is revoked. Project admins issue new ones on the project's **Agents** tab and pick the secrets each agent may read, one by one.

The old groups and their grants stay in the `groups`, `group_members` and `group_grants_archive` tables for reference; nothing reads them.

## 2. Backup Strategy (Strict Separation of DB and KEK)

**Rule:** Never store PostgreSQL dumps and Master KEKs in the same backup bucket or location.
- **Database backup (atomic dump, automated daily):**
  ```bash
  sh docker/backup.sh /path/to/database-backups
  ```
- **KEK backup (offline / KMS / hardware vault):**
  Store every `KEK_V<n>` (both active and historical versions needed for retained DB dumps) in an offline encrypted vault or secret manager separate from the DB host and backup storage.
- **Restore test:** Periodically restore into an isolated schema/container with the matching `KEK_V<n>` and confirm `POST /secrets/:id/reveal` succeeds.

---

## 3. KEK Rotation (`rewrap-all-deks`)

API instances load `KEK_V*` at startup. Caddy discovers every `api` replica through Docker DNS (`dynamic a`), skips a replica that stops answering for 10 s and retries the request on another one (`lb_try_duration 5s`), so you can roll out either with a brief single-instance restart or with **zero downtime** via overlapping replicas.

### Zero-Downtime Rolling Procedure (Overlapping Replicas)

> **Warning:** Never use `docker compose up -d --scale api=1` to drain an old replica. Docker Compose may terminate the **newly started** container (with the new KEK) and keep the old replica running. Always capture the old container ID explicitly and stop/remove it by ID after verifying the new replica.

1. **Generate `KEK_V2`** (`openssl rand -hex 32`) and save it in your offline KEK vault first.
2. **Stage readers (`KEK_V1` + `KEK_V2`, `KEK_ACTIVE_VERSION=1`):**
   - Record the existing `api` container ID:
     ```bash
     OLD_API=$(docker compose -f docker/docker-compose.yml --env-file docker/.env ps -q api)
     ```
   - Add `KEK_V2` to `docker/.env` keeping `KEK_ACTIVE_VERSION=1`.
   - Start a second `api` replica alongside the current one:
     ```bash
     docker compose -f docker/docker-compose.yml --env-file docker/.env up -d --no-deps --scale api=2 --no-recreate api
     ```
   - Identify the new replica ID and verify it has both `KEK_V1` and `KEK_V2` loaded (printing **names only**, never key values) and passes `/health`:
     ```bash
     NEW_API=$(docker compose -f docker/docker-compose.yml --env-file docker/.env ps -q api | grep -v "^${OLD_API}$")
     docker exec "$NEW_API" node -e "console.log(Object.keys(process.env).filter(k => k.startsWith('KEK_')).sort())"
     docker exec "$NEW_API" node -e "fetch('http://127.0.0.1:3000/health').then(r => process.exit(r.ok ? 0 : 1))"
     ```
   - Drain and remove the **old** V1-only replica by explicit container ID:
     ```bash
     docker stop "$OLD_API" && docker rm "$OLD_API"
     ```
   - Verify `docker compose -f docker/docker-compose.yml --env-file docker/.env ps -q api` lists **only** `$NEW_API`. Now every running reader can decrypt both V1 and V2.
3. **Switch writers (`KEK_ACTIVE_VERSION=2`):**
   Set `KEK_ACTIVE_VERSION=2` in `docker/.env` (keeping both `KEK_V1` and `KEK_V2`). Repeat the exact explicit-ID overlap procedure from Step 2 (`OLD_API=...` → `--scale api=2 --no-recreate` → verify `KEK_ACTIVE_VERSION=2` and `/health` on `$NEW_API` → `docker stop "$OLD_API" && docker rm "$OLD_API"`) so **every** writer now encrypts new/updated secrets under V2.
4. **Rewrap all existing DEKs:**
   ```bash
   docker compose -f docker/docker-compose.yml --env-file docker/.env exec -T api \
     node apps/api/dist/cli/rewrap-all-deks.js --actor-email admin@example.com
   ```
   - Run schema upgrades with the Compose migration service. The restricted runtime role can rewrap DEKs after migrations have completed.
   - Inspect the JSON output:
     - `failureCount` MUST be `0`. (If partial failures occurred, fix the cause and re-run with both `KEK_V1` and `KEK_V2`; already-rotated secrets are cleanly skipped.)
     - `referencedKekVersions` MUST NOT contain `1` (`[2]` on a populated DB, or `[]` on an empty DB).
5. **Retire `KEK_V1` from live runtime:**
   Clear `KEK_V1=` in `docker/.env` and roll the `api` container (single-node: `up -d --no-deps api`; zero-downtime: repeat the explicit `OLD_API` → `--scale api=2 --no-recreate` → verify `$NEW_API` → `docker stop "$OLD_API" && docker rm "$OLD_API"` procedure).
   **Important:** Keep `KEK_V1` in your offline backup vault for as long as you retain older PostgreSQL dumps that still reference `kekVersion=1`.

### Running Several API Replicas

All shared state lives in PostgreSQL, so `docker compose ... up -d --scale api=3` is safe:

- Sessions, refresh rotation, invites and connect codes are row-locked in the database.
- Wrong sign-in attempts are counted in `login_guards` and other rate limits (login, reveal, connect codes) are counted in the `rate_limits` table with one atomic upsert per attempt, so the limits hold across all replicas, not per process. Keys are stored as SHA-256 digests.
- Vault writes take PostgreSQL advisory locks; `DB_LOCK_TIMEOUT_MS` (default 5000) and `DB_STATEMENT_TIMEOUT_MS` (default 15000) make a stuck lock or query fail fast with `503 BUSY` + `Retry-After: 1` instead of pinning pool connections. Migrations ignore these limits, so replicas starting together simply wait for the first one.
- Every replica prunes expired sessions, tokens, invitations, connect codes and rate-limit windows every 10 minutes; a try-lock lets only one replica do it per round.

---

## 4. Security Hardening Checklist

- [ ] `docker/.env` is chmod `600`, owned by the deploy user, and excluded from git.
- [ ] `postgres` and `api` expose **zero** ports to the host; only Caddy binds `80`/`443`.
- [ ] `SECURE_COOKIES=true` and `ALLOWED_ORIGINS` matches the exact HTTPS origin (`https://...`).
- [ ] `TRUST_PROXY=1` is used only behind Caddy on the isolated `proxy` network (never with directly exposed API ports).
- [ ] `api` runs as non-root `node` with `read_only: true` filesystem and `no-new-privileges:true`.
- [ ] `audit_logs` has PostgreSQL triggers blocking `UPDATE`, `DELETE`, and `TRUNCATE`.
- [ ] All `BOOTSTRAP_ADMIN_*` variables cleared from `docker/.env` after initial admin onboarding.
