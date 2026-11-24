// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

interface ForbiddenPattern {
  name: string;
  regex: string;
  flags?: string;
  include: string[];
  exclude: string[];
  message: string;
}

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const { forbiddenPatterns } = JSON.parse(readFileSync(join(repoRoot, '.critic.json'), 'utf8')) as {
  forbiddenPatterns: ForbiddenPattern[];
};
const rule = (name: string): ForbiddenPattern => {
  const found = forbiddenPatterns.find((pattern) => pattern.name === name);
  if (!found) throw new Error(`missing rule ${name}`);
  return found;
};
const regexOf = (name: string) => new RegExp(rule(name).regex, rule(name).flags);
const applies = (name: string, file: string) =>
  rule(name).include.some((glob) => posix.matchesGlob(file, glob)) &&
  !rule(name).exclude.some((glob) => posix.matchesGlob(file, glob));

// Samples are assembled at runtime so this file never contains a forbidden literal itself
// (crypto-confinement applies to every .ts file in the repo, tests included).
const q = (text: string, quote = "'") => `${quote}${text}${quote}`;
const join2 = (...parts: string[]) => parts.join('');

const samples: Record<string, { file: string; positive: string[]; negative: string[] }> = {
  'crypto-confinement': {
    file: 'apps/web/src/shared/model/hash.ts',
    positive: [`import x from ${q(join2('node:', 'cry', 'pto'))};`, `require(${q(join2('cry', 'pto'), '"')})`],
    negative: [`const label = ${q(join2('cry', 'ptocurrency'))};`, 'globalThis.crypto.randomUUID()'],
  },
  'api-route-boundary': {
    file: 'apps/api/src/routes/secrets.ts',
    positive: [join2('new In', 'MemoryVaultStore()'), `import { x } from ${q(join2('../in-memory-vault', '-store.js'))};`],
    negative: [`import { requireAuth } from ${q('../http/auth-plugin.js')};`],
  },
  'web-fetch-confinement': {
    file: 'apps/web/src/features/vault/useVault.ts',
    positive: [join2('await fet', 'ch(url)'), join2('window.fet', 'ch ("/x")')],
    negative: ['secretApi.list()', join2('re', 'fetch', 'Secrets()'), 'const fetchSecrets = 1;'],
  },
  'web-fdd-isolation': {
    file: 'apps/web/src/features/vault/VaultView.tsx',
    positive: [
      `import { useAuth } from ${q(join2('..', '/auth'))};`,
      `import { GrantForm } from ${q(join2('..', '/sharing/GrantForm'), '"')};`,
      `import { GrantForm } from ${q(join2('./..', '/sharing/GrantForm'))};`,
      `import { AdminPanel } from ${q(join2('../..', '/features/audit'))};`,
      `const lazy = import(${q(join2('..', '/vault/useVault'), '`')});`,
    ],
    negative: [
      `import { Button } from ${q('../../shared/ui/Button')};`,
      `import { useReveal } from ${q('./useReveal')};`,
      `apiRequest(${q('/auth/login')});`,
      `import x from ${q(join2('..', '/authority'))};`,
    ],
  },
  'web-no-storage-secrets': {
    file: 'apps/web/src/features/auth/AuthProvider.tsx',
    positive: [join2('window.local', 'Storage.setItem("t", token)'), join2('session', 'Storage.clear()')],
    negative: ['const storageKey = 1;', 'chromeLocalStorageX()', 'inMemorySession.user'],
  },
  'api-service-db-boundary': {
    file: 'apps/api/src/services/auth-service.ts',
    positive: [
      `import { Pool } from ${q('pg')};`,
      `import { PostgresVaultStore } from ${q(join2('..', '/db/postgres-vault-store.js'))};`,
      `const pg = require(${q('pg')});`,
    ],
    negative: [
      `// uses ${q('pg')} via store port`,
      `const label = ${q('pg')};`,
      `import type { SessionStore } from ${q('./auth-stores.js')};`,
    ],
  },
};

function listSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return listSources(full);
    return /\.(ts|tsx)$/.test(entry.name) ? [relative(repoRoot, full).split(sep).join('/')] : [];
  });
}

describe('.critic.json boundaries', () => {
  it('keeps the core, api and web boundary rules', () => {
    expect(forbiddenPatterns.map((pattern) => pattern.name)).toEqual(expect.arrayContaining([
      'crypto-confinement', 'api-route-boundary', 'web-fetch-confinement', 'web-fdd-isolation',
      'web-no-storage-secrets', 'api-service-db-boundary',
    ]));
  });

  for (const [name, sample] of Object.entries(samples)) {
    it(`${name}: flags positives, accepts negatives, and covers its sample file`, () => {
      const regex = regexOf(name);
      for (const text of sample.positive) expect(regex.test(text), text).toBe(true);
      for (const text of sample.negative) expect(regex.test(text), text).toBe(false);
      expect(applies(name, sample.file)).toBe(true);
    });
  }

  it('scopes the web rules to the right folders', () => {
    expect(applies('web-fetch-confinement', 'apps/web/src/shared/api/client.ts')).toBe(false);
    expect(applies('web-fetch-confinement', 'apps/web/src/app/App.tsx')).toBe(true);
    expect(applies('web-fdd-isolation', 'apps/web/src/app/App.tsx')).toBe(false);
    expect(applies('web-fdd-isolation', 'apps/web/src/features/sharing/GrantForm.tsx')).toBe(true);
    expect(applies('web-no-storage-secrets', 'apps/web/src/shared/api/client.ts')).toBe(true);
  });

  it('holds for the actual apps/web sources', () => {
    const files = listSources(join(repoRoot, 'apps/web/src'));
    expect(files.length).toBeGreaterThan(20);
    const violations = forbiddenPatterns.flatMap((pattern) => {
      const regex = new RegExp(pattern.regex, pattern.flags);
      return files
        .filter((file) => applies(pattern.name, file))
        .filter((file) => regex.test(readFileSync(join(repoRoot, file), 'utf8')))
        .map((file) => `${pattern.name}: ${file}`);
    });
    expect(violations).toEqual([]);
    // The exclusion is meaningful: the API client really is where network I/O lives.
    const client = readFileSync(join(repoRoot, 'apps/web/src/shared/api/client.ts'), 'utf8');
    expect(regexOf('web-fetch-confinement').test(client)).toBe(true);
  });
});
