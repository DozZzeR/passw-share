/**
 * Turns whatever was typed into a "Domain" field (`https://www.GitHub.com/login`, `github.com:443`…)
 * into the bare hostname the browser extension compares against. A leading `www.` is dropped.
 * Kept in step with `normalizeDomain` in apps/extension/src/shared/url.ts.
 */
export function normalizeDomain(raw: string): string {
  let value = raw.trim().toLowerCase();
  if (!value) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//.test(value)) value = `https://${value}`;
  let host: string;
  try {
    host = new URL(value).hostname;
  } catch {
    return raw.trim().toLowerCase();
  }
  host = host.replace(/\.$/, '');
  return host.startsWith('www.') ? host.slice(4) : host;
}
