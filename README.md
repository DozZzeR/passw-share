# PasswShare

Self-hosted team password and secrets sharing service (TypeScript monorepo).

## Architecture & Packages

- `packages/core` (`@passw-share/core`) — pure domain core:
  - `src/crypto.ts`: AES-256-GCM envelope encryption (per-secret DEK, versioned KEK ring, AAD bound to `secretId`/`kekVersion`, `rewrapDek`).
  - `src/access.ts`: monotonic access policy (`none < see < read < write < share`), personal vault isolation, anti-escalation, union rules.
  - `src/vault.ts`: `VaultService` + `InMemoryVaultStore`, optimistic concurrency, atomic secret moves, `rotateAllDeks`.
  - `src/audit.ts`: append-only audit event sanitizer (strict secret/key exclusion).
- `apps/api` (`@passw-share/api`) — layered Fastify 5 + Zod REST API:
  - `src/security/auth-crypto.ts`: `scrypt`, `timingSafeEqual`, SHA-256 token hashing.
  - `src/services/`: `AuthService`, `SessionService` (web HttpOnly cookies + extension access/refresh rotation with replay detection), `RateLimiter`, `AuditService`.
  - `src/http/`: auth plugin, CSRF (`Origin`/`Referer`) check, `Cache-Control: no-store`, centralized error mapping.
  - `src/routes/`: thin validated route handlers.
- `apps/web` (`@passwshare/web`) — React 19 + Vite Feature-Driven Design (FDD) Web Admin:
  - `src/shared/`: single `fetch` client (`credentials: 'include'`, global `401` reset), DTO types, UI primitives.
  - `src/features/{auth,vault,sharing,audit}/`: isolated feature slices (no cross-feature imports, no `localStorage`/`sessionStorage`, explicit Reveal with auto-hide).
- `apps/extension` (`@passwshare/extension`) — Chrome Manifest V3 extension (load unpacked from `apps/extension/dist`):
  - `src/background/`: sole `fetch` boundary, multi-server profiles, `chrome.storage.session` token storage, optional master-password encrypted refresh vault, idle lock, single-flight refresh mutex, strict sender/domain verification, offscreen clipboard cleanup after 45s with bounded retries and a session-only digest.
  - `src/content/`: closed Shadow DOM overlay, zero autofill on page load, form target re-verification before fill.
  - `src/popup/`: Chrome side panel (116+) with a server switcher, a connect string that fills in the address and email, vault search, Reveal, and Add. Manual drafts survive closing the panel during the browser session. **Fill from site** copies the page title, domain, and site origin. The selected server advertises its web interface through `GET /server-info`; set `WEB_APP_URL` for a separate web host or path.
- `packages/mcp` (`@passw-share/mcp`) — zero-dependency stdio MCP server for AI agents (IDE, Playwright, Telegram bots) authenticated with scoped read-only `pws_ag_...` API keys (`PASSWSHARE_API_URL`, `PASSWSHARE_AGENT_KEY`).
- **`apps/android`**: native Android client (Kotlin, Compose), built with Gradle and not part of the npm workspaces. See `apps/android/README.md`.

Personal vault folders and title sorting are presentation preferences. The extension caches them per server and account and refreshes them at sign-in. Authenticated human clients can read or replace their own layout at `GET /me/personal-layout` and `PUT /me/personal-layout`. A write includes the last read `version`, a `sort` value (`title-asc` or `title-desc`), and an ordered array of `folders` with `id`, `name` and secret IDs in `entries`. A stale write returns 409. Removing a folder leaves its secrets in the vault. Deploy the `008_personal_layouts` migration and runtime grants before enabling this API.

## Architecture Guardrails (`.critic.json`)

- `crypto-confinement`: `node:crypto` / `crypto` allowed only in `packages/core/src/crypto.ts` and `apps/api/src/security/auth-crypto.ts`.
- `api-route-boundary`: `apps/api/src/routes/**` cannot import stores or crypto directly.
- `web-fetch-confinement`: `fetch(...)` allowed only in `apps/web/src/shared/api/**`.
- `web-fdd-isolation`: no cross-feature imports between `apps/web/src/features/*`.
- `web-no-storage-secrets`: no `localStorage` or `sessionStorage` in `apps/web/src/**`.
- `ext-fetch-confinement`: `fetch(...)` allowed only in `apps/extension/src/background/api-client.ts`.
- `ext-no-web-storage`: no `localStorage` or `sessionStorage` in `apps/extension/src/**`.
- `ext-closed-shadow-only`: no `attachShadow({ mode: 'open' })` in `apps/extension/src/**`.
- `ext-no-local-secrets`: `chrome.storage.local` wired in the background entry point and accessed by the settings store for profiles, unlock preferences, and the encrypted refresh-token bundle.

## Commands

```bash
npm run build
npm test
npm run lint
npm run start:api
npm run rewrap-deks -- --actor-email admin@example.com
```

## Docker & Operations

See [docker/OPERATIONS.md](./docker/OPERATIONS.md) for production HTTPS deployment (`docker/docker-compose.yml`), local HTTP preview (`docker/docker-compose.local.yml`), separate DB/KEK backups, and zero-downtime KEK rotation.

## Chrome Extension (Manifest V3)

Run `npm run build`, then load `apps/extension/dist` via `chrome://extensions` → **Load unpacked**.
