import { readFileSync } from 'node:fs';
import { ESLint } from 'eslint';
import { expect, it } from 'vitest';

const bare = ['cry', 'pto'].join('');
const prefixed = ['node', bare].join(':');
const confinementId = 'critic/crypto-confinement';
const routeId = 'critic/api-route-boundary';
// These text-based boundary rules use the real file globs and need no TypeScript project.
const eslint = new ESLint({
  ruleFilter: ({ ruleId }) => ruleId === confinementId || ruleId === routeId,
  overrideConfig: { languageOptions: { parserOptions: { projectService: false } } },
});

function fixturesFor(specifier: string): string[] {
  return [
    "import '" + specifier + "';",
    "import { randomBytes } from \"" + specifier + "\";",
    "export { randomBytes } from '" + specifier + "';",
    "void import('" + specifier + "');",
    "require(`" + specifier + "`);",
  ];
}

async function ruleIds(text: string, filePath: string) {
  const [result] = await eslint.lintText(text, { filePath });
  expect(result?.fatalErrorCount).toBe(0);
  return result?.messages.map(({ ruleId }) => ruleId) ?? [];
}

it('declares both boundary rules in the scope checker format', () => {
  const config: unknown = JSON.parse(
    readFileSync(new URL('../../../.critic.json', import.meta.url), 'utf8'),
  );
  const extensions = ['js', 'mjs', 'cjs', 'ts', 'mts', 'cts', 'jsx', 'tsx'];

  // apps/web appends its own rules; the two core/api rules must stay first and unchanged.
  const { forbiddenPatterns, ...rest } = config as { forbiddenPatterns: unknown[] };
  expect({ ...rest, forbiddenPatterns: forbiddenPatterns.slice(0, 2) }).toStrictEqual({
    forbiddenPatterns: [{
      name: 'crypto-confinement',
      regex: expect.any(String),
      include: extensions.map((extension) => `**/*.${extension}`),
      exclude: ['packages/core/src/crypto.ts', 'apps/api/src/security/auth-crypto.ts'],
      message: expect.any(String),
    }, {
      name: 'api-route-boundary',
      regex: expect.any(String),
      include: ['apps/api/src/routes/**'],
      exclude: [],
      message: expect.any(String),
    }],
  });
});

it('confines both crypto specifiers to the two allowed modules', async () => {
  for (const fixture of [...fixturesFor(prefixed), ...fixturesFor(bare)]) {
    for (const outside of ['packages/core/src/fixture.js', 'apps/api/src/services/fixture.js', 'apps/api/test/fixture.js']) {
      expect(await ruleIds(fixture, outside)).toContain(confinementId);
    }
    for (const allowed of ['packages/core/src/crypto.ts', 'apps/api/src/security/auth-crypto.ts']) {
      expect(await ruleIds(fixture, allowed)).not.toContain(confinementId);
    }
  }

  for (const safe of ["import './crypto.js';", "import '../security/auth-crypto.js';", "const cryptography = 1;"]) {
    expect(await ruleIds(safe, 'packages/core/src/fixture.js')).not.toContain(confinementId);
  }
}, 30_000);

it('keeps routes away from the store and every crypto module', async () => {
  const route = 'apps/api/src/routes/fixture.js';
  const forbidden = [
    ...fixturesFor(prefixed),
    "import { InMemoryVaultStore } from '@passw-share/core';",
    "import '../../../../packages/core/src/in-memory-vault-store.js';",
    "import { hashToken } from '../security/auth-" + bare + ".js';",
  ];
  for (const fixture of forbidden) {
    expect(await ruleIds(fixture, route)).toContain(routeId);
  }
  expect(await ruleIds("import { z } from 'zod';", route)).not.toContain(routeId);
  expect(await ruleIds("import { InMemoryVaultStore } from '@passw-share/core';",
    'apps/api/src/app-fixture.js')).not.toContain(routeId);
}, 30_000);
