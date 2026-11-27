const localHosts = new Set(['localhost', '127.0.0.1']);

/**
 * Validates and normalizes the self-hosted PasswShare API base URL.
 * Production requires HTTPS; plain HTTP is allowed strictly for localhost / 127.0.0.1.
 */
export function validateApiBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('INVALID_API_URL');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('INVALID_API_URL');
  }
  if (parsed.username || parsed.password) throw new Error('INVALID_API_URL');
  const isHttps = parsed.protocol === 'https:';
  const isLocalHttp = parsed.protocol === 'http:' && localHosts.has(parsed.hostname.toLowerCase());
  if (!isHttps && !isLocalHttp) throw new Error('HTTPS_REQUIRED');
  const pathname = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${pathname}`;
}

/**
 * Extracts the Chrome match pattern (`https://host/*`) needed for `chrome.permissions.request`.
 * Chrome match patterns forbid explicit port numbers and match all ports on the host automatically.
 */
export function originPermissionPattern(apiBaseUrl: string): string {
  const parsed = new URL(apiBaseUrl);
  return `${parsed.protocol}//${parsed.hostname}/*`;
}

/**
 * Extracts a fillable hostname from a tab/frame URL.
 * Returns null for non-HTTPS origins (except localhost / 127.0.0.1) or chrome:// pages.
 */
export function extractFillableHostname(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (!host) return null;
  if (parsed.protocol === 'https:') return host;
  if (parsed.protocol === 'http:' && localHosts.has(host)) return host;
  return null;
}

/**
 * Extracts only the scheme+host+port origin for safe Quick Save prefilling,
 * stripping path, query parameters, fragments, and any userinfo.
 */
export function extractSafeTabOrigin(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (!parsed.hostname) return null;
  return parsed.origin;
}

/**
 * Validates a user-entered secret metadata URL: requires HTTP(S) and forbids embedded userinfo.
 */
export function validateSecretUrl(raw: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('INVALID_SECRET_URL');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('INVALID_SECRET_URL');
  }
  if (parsed.username || parsed.password) {
    throw new Error('INVALID_SECRET_URL');
  }
  return trimmed;
}
