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

const rule = (name: string) => {
  const found = forbiddenPatterns.find((p) => p.name === name);
  if (!found) throw new Error(`missing rule ${name}`);
  return found;
};
const applies = (name: string, file: string) =>
  rule(name).include.some((glob) => posix.matchesGlob(file, glob)) &&
  !rule(name).exclude.some((glob) => posix.matchesGlob(file, glob));

function listSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return listSources(full);
    return /\.(ts|tsx)$/.test(entry.name) ? [relative(repoRoot, full).split(sep).join('/')] : [];
  });
}

describe('Extension .critic.json security guardrails', () => {
  it('flags positives and passes negatives for all 4 extension rules', () => {
    const fetchRe = new RegExp(rule('ext-fetch-confinement').regex);
    expect(fetchRe.test('await fetch("/api")')).toBe(true);
    expect(fetchRe.test('refetchList()')).toBe(false);
    expect(applies('ext-fetch-confinement', 'apps/extension/src/background/api-client.ts')).toBe(false);
    expect(applies('ext-fetch-confinement', 'apps/extension/src/popup/PopupApp.tsx')).toBe(true);

    const webStorageRe = new RegExp(rule('ext-no-web-storage').regex);
    expect(webStorageRe.test('localStorage.setItem("k", "v")')).toBe(true);
    expect(webStorageRe.test('sessionStorage.getItem("k")')).toBe(true);
    expect(webStorageRe.test('chrome.storage.session.get("k")')).toBe(false);

    const shadowRe = new RegExp(rule('ext-closed-shadow-only').regex);
    expect(shadowRe.test("host.attachShadow({ mode: 'open' })")).toBe(true);
    expect(shadowRe.test("host.attachShadow({ mode: 'closed' })")).toBe(false);

    const localRe = new RegExp(rule('ext-no-local-secrets').regex);
    expect(localRe.test('chrome.storage.local.set({ token })')).toBe(true);
    expect(localRe.test('chrome.storage.session.set({ token })')).toBe(false);
    expect(applies('ext-no-local-secrets', 'apps/extension/src/background/settings-store.ts')).toBe(false);
    expect(applies('ext-no-local-secrets', 'apps/extension/src/background/session-store.ts')).toBe(true);
  });

  it('holds across all actual apps/extension/src sources', () => {
    const files = listSources(join(repoRoot, 'apps/extension/src'));
    expect(files).toContain('apps/extension/src/background/settings-store.ts');
    const violations = forbiddenPatterns.flatMap((pattern) => {
      const regex = new RegExp(pattern.regex, pattern.flags);
      return files
        .filter((file) => applies(pattern.name, file))
        .filter((file) => regex.test(readFileSync(join(repoRoot, file), 'utf8')))
        .map((file) => `${pattern.name}: ${file}`);
    });
    expect(violations).toEqual([]);
  });
});
