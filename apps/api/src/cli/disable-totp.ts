import { pathToFileURL } from 'node:url';
import { createVaultCrypto, DomainError, VaultService } from '@passw-share/core';
import { Pool } from 'pg';
import { resolveConfig } from '../config.js';
import { PostgresTotpStore } from '../db/postgres-totp-store.js';
import { PostgresVaultStore } from '../db/postgres-vault-store.js';
import { parseServerEnv } from '../env.js';
import { RateLimiter } from '../services/rate-limiter.js';
import { TotpService } from '../services/totp-service.js';

/** Operator recovery for a lost authenticator: turns two-factor off. Needs server access. */
export async function disableTotp(vault: VaultService, totp: TotpService, email: string): Promise<void> {
  const user = await vault.getUserByEmail(email);
  if (!user) throw new DomainError('NOT_FOUND');
  await totp.disableByServer(user.id);
}

export function parseDisableArgs(argv: readonly string[]): { email: string } {
  const [flag, email, ...rest] = argv;
  if (flag !== '--email' || !email?.trim() || rest.length) throw new Error('Usage: disable-totp --email <email>');
  return { email: email.trim() };
}

const isEntrypoint = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  let pool: Pool | undefined;
  try {
    const { email } = parseDisableArgs(process.argv.slice(2));
    const settings = parseServerEnv(process.env);
    pool = new Pool({ connectionString: settings.databaseUrl });
    const crypto = createVaultCrypto(settings.keyRing);
    const vault = new VaultService(new PostgresVaultStore(pool), crypto);
    const totp = new TotpService(vault, new PostgresTotpStore(pool), crypto, new RateLimiter(), resolveConfig(settings.apiConfig));
    await disableTotp(vault, totp, email);
    process.stdout.write('Two-factor authentication is off. The user can sign in with the password alone.\n');
  } catch (error) {
    const message = error instanceof DomainError ? error.code : (error instanceof Error ? error.message : 'DISABLE_FAILED');
    process.stderr.write(`disable-totp failed: ${message}\n`);
    process.exitCode = 1;
  } finally {
    await pool?.end();
  }
}
