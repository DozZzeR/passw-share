import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { createVaultCrypto, DomainError, VaultService } from '@passw-share/core';
import { Pool } from 'pg';
import { PostgresLoginGuardStore } from '../db/postgres-login-guard-store.js';
import { PostgresVaultStore } from '../db/postgres-vault-store.js';
import { parseServerEnv } from '../env.js';
import { hashPassword } from '../security/auth-crypto.js';
import { AGENT_EMAIL_DOMAIN } from '../services/agent-service.js';
import { forgetLoginFailures } from '../services/login-guard.js';

const MIN_PASSWORD = 12;
const MAX_PASSWORD = 1024;

/** Operator recovery: sets a new password and ends the user's sessions. Needs server access. */
export async function resetPassword(vault: VaultService, email: string, password: string): Promise<void> {
  if (password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) throw new DomainError('INVALID_INPUT');
  const user = await vault.getUserByEmail(email);
  if (!user || user.email.toLowerCase().endsWith(AGENT_EMAIL_DOMAIN)) throw new DomainError('NOT_FOUND');
  await vault.changePasswordHash(user.id, await hashPassword(password), { via: 'server' });
}

export function parseResetArgs(argv: readonly string[]): { email: string } {
  const [flag, email, ...rest] = argv;
  // The password is never an argument: it would stay in shell history and the process list.
  if (flag !== '--email' || !email?.trim() || rest.length) throw new Error('Usage: reset-password --email <email>');
  return { email: email.trim() };
}

/** Reads one line per prompt without echoing it. Piped input works too. */
async function readSecrets(prompts: readonly string[]): Promise<string[]> {
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  const lines = createInterface({ input: process.stdin, output: silent, terminal: process.stdin.isTTY === true });
  const iterator = lines[Symbol.asyncIterator]();
  const answers: string[] = [];
  try {
    for (const prompt of prompts) {
      process.stderr.write(prompt);
      const next = await iterator.next();
      process.stderr.write('\n');
      answers.push(next.done ? '' : next.value);
    }
  } finally {
    lines.close();
  }
  return answers;
}

const isEntrypoint = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  let pool: Pool | undefined;
  try {
    const { email } = parseResetArgs(process.argv.slice(2));
    const [password = '', repeat = ''] = await readSecrets(['New password: ', 'Repeat: ']);
    if (password !== repeat) throw new Error('Passwords do not match');
    const settings = parseServerEnv(process.env);
    pool = new Pool({ connectionString: settings.databaseUrl });
    await resetPassword(new VaultService(new PostgresVaultStore(pool), createVaultCrypto(settings.keyRing)), email, password);
    await forgetLoginFailures(new PostgresLoginGuardStore(pool), email);
    process.stdout.write('Password changed. All sessions of this user are signed out.\n');
  } catch (error) {
    const message = error instanceof DomainError ? error.code : (error instanceof Error ? error.message : 'RESET_FAILED');
    process.stderr.write(`reset-password failed: ${message}\n`);
    process.exitCode = 1;
  } finally {
    await pool?.end();
  }
}
