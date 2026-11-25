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

## Architecture Guardrails (`.critic.json`)

- `crypto-confinement`: `node:crypto` / `crypto` allowed only in `packages/core/src/crypto.ts` and `apps/api/src/security/auth-crypto.ts`.
- `api-route-boundary`: `apps/api/src/routes/**` cannot import stores or crypto directly.
- `web-fetch-confinement`: `fetch(...)` allowed only in `apps/web/src/shared/api/**`.
- `web-fdd-isolation`: no cross-feature imports between `apps/web/src/features/*`.
- `web-no-storage-secrets`: no `localStorage` or `sessionStorage` in `apps/web/src/**`.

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

## Roadmap (Remaining for v1 MVP)

1. `apps/extension`: Chrome Manifest V3 extension (Background Service Worker, closed Shadow DOM Content Script, Popup/Side Panel).
