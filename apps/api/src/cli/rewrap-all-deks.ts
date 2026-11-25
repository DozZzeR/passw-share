import { pathToFileURL } from 'node:url';
import { createVaultCrypto, DomainError, VaultService } from '@passw-share/core';
import type { RotationReport } from '@passw-share/core';
import { Pool } from 'pg';
import { runMigrations } from '../db/migrate.js';
import { PostgresVaultStore } from '../db/postgres-vault-store.js';
import { parseServerEnv } from '../env.js';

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

export function formatRewrapSummary(activeKekVersion: number, report: RotationReport): RewrapSummary {
  return {
    activeKekVersion,
    rotatedCount: report.rotated.length,
    skippedCount: report.skipped.length,
    failureCount: report.failures.length,
    failures: report.failures,
    referencedKekVersions: report.referencedKekVersions,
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
    return formatRewrapSummary(settings.keyRing.activeVersion, report);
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
