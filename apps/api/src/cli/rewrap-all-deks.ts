import { pathToFileURL } from 'node:url';
import { createVaultCrypto, DomainError, VaultService } from '@passw-share/core';
import type { RotationReport, VaultCrypto } from '@passw-share/core';
import { Pool } from 'pg';
import { runMigrations } from '../db/migrate.js';
import { PostgresTotpStore } from '../db/postgres-totp-store.js';
import { PostgresVaultStore } from '../db/postgres-vault-store.js';
import { parseServerEnv } from '../env.js';
import { totpEnvelopeId } from '../services/totp-service.js';
import type { TotpStore } from '../services/totp-store.js';

export interface RewrapCliArgs {
  actorId?: string;
  actorEmail?: string;
  runMigrations: boolean;
}

export interface RewrapSummary {
  activeKekVersion: number;
  rotatedCount: number;
  skippedCount: number;
  failureCount: number;
  failures: RotationReport['failures'];
  referencedKekVersions: number[];
  /** Two-factor secrets are sealed with the same KEK as vault secrets. */
  totpRotatedCount: number;
}

export interface RunRewrapOptions {
  env?: Readonly<Record<string, string | undefined>>;
  actorId?: string;
  actorEmail?: string;
  /** Migrations are OFF by default during KEK rotation unless explicitly requested. */
  runMigrations?: boolean;
}

export function parseRewrapArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = {},
): RewrapCliArgs {
  let actorId = env.ROTATE_ACTOR_ID?.trim() || undefined;
  let actorEmail = env.ROTATE_ACTOR_EMAIL?.trim() || undefined;
  let migrate = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--actor-id') {
      actorId = argv[++i]?.trim();
    } else if (arg === '--actor-email') {
      actorEmail = argv[++i]?.trim();
    } else if (arg === '--migrate') {
      migrate = true;
    } else if (arg === '--help' || arg === '-h') {
      throw new Error('Usage: rewrap-all-deks (--actor-email <email> | --actor-id <id>) [--migrate]');
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!actorId && !actorEmail) {
    throw new Error('Provide --actor-email <super_admin_email> or --actor-id <super_admin_id> (or ROTATE_ACTOR_EMAIL)');
  }
  if (actorId && actorEmail) {
    throw new Error('Specify only one of --actor-email or --actor-id');
  }
  return { actorId, actorEmail, runMigrations: migrate };
}

export interface TotpRotation {
  rotated: number;
  failures: RotationReport['failures'];
  referencedKekVersions: number[];
}

export async function rewrapTotpSecrets(store: TotpStore, crypto: VaultCrypto): Promise<TotpRotation> {
  const result: TotpRotation = { rotated: 0, failures: [], referencedKekVersions: [] };
  for (const { userId, envelope } of await store.list()) {
    const secretId = totpEnvelopeId(userId);
    try {
      const next = crypto.rewrapDek(secretId, envelope);
      if (next.kekVersion !== envelope.kekVersion && await store.replaceEnvelope(userId, envelope, next)) {
        result.rotated += 1;
      }
    } catch (error) {
      result.failures.push({ secretId, code: error instanceof DomainError ? error.code : 'STORAGE_FAILURE' });
    }
  }
  // Read back: a secret changed or left behind must still keep its KEK in the list.
  result.referencedKekVersions = [...new Set((await store.list()).map((record) => record.envelope.kekVersion))];
  return result;
}

export function formatRewrapSummary(
  activeKekVersion: number, report: RotationReport,
  totp: TotpRotation = { rotated: 0, failures: [], referencedKekVersions: [] },
): RewrapSummary {
  const failures = [...report.failures, ...totp.failures];
  return {
    activeKekVersion,
    rotatedCount: report.rotated.length,
    skippedCount: report.skipped.length,
    failureCount: failures.length,
    failures,
    referencedKekVersions: [...new Set([...report.referencedKekVersions, ...totp.referencedKekVersions])]
      .sort((left, right) => left - right),
    totpRotatedCount: totp.rotated,
  };
}

/** Rewraps all secret DEKs to KEK_ACTIVE_VERSION using VaultService.rotateAllDeks. */
export async function runRewrapAllDeks(options: RunRewrapOptions): Promise<RewrapSummary> {
  const env = options.env ?? process.env;
  const settings = parseServerEnv(env);
  const pool = new Pool({ connectionString: settings.databaseUrl });
  try {
    if (options.runMigrations) await runMigrations(pool);

    const store = new PostgresVaultStore(pool);
    const crypto = createVaultCrypto(settings.keyRing);
    const vault = new VaultService(store, crypto);

    const actor = options.actorId
      ? await vault.getUser(options.actorId)
      : options.actorEmail
        ? await vault.getUserByEmail(options.actorEmail)
        : undefined;
    if (!actor) throw new DomainError('NOT_FOUND');

    const report = await vault.rotateAllDeks(actor.id);
    const totp = await rewrapTotpSecrets(new PostgresTotpStore(pool), crypto);
    return formatRewrapSummary(settings.keyRing.activeVersion, report, totp);
  } finally {
    await pool.end();
  }
}

const isEntrypoint = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  try {
    const args = parseRewrapArgs(process.argv.slice(2), process.env);
    const summary = await runRewrapAllDeks({ ...args, env: process.env });
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    if (summary.failureCount > 0) process.exitCode = 1;
  } catch (error) {
    const message = error instanceof DomainError ? error.code : (error instanceof Error ? error.message : 'ROTATION_FAILED');
    process.stderr.write(`rewrap-all-deks failed: ${message}\n`);
    process.exitCode = 1;
  }
}
