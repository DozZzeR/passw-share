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

/** Normalizes a hostname for domain matching and exclusion lists (lowercase, no trailing dots). */
export function canonicalizeDomain(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toLowerCase().replace(/\.+$/, '');
  if (!cleaned || cleaned.length > 253 || !/^[a-z0-9.-]+$/.test(cleaned)) return null;
  return cleaned;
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
  const host = canonicalizeDomain(parsed.hostname);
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

/**
 * Parses the connect string Web Admin shows for the extension (`passwshare://connect?api=...&email=...`).
 * It only fills in the sign-in form: anything else in it, such as a phone's one-time code, is ignored.
 */
export function parseConnectString(raw: string): { apiBaseUrl: string; email: string } {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error('INVALID_CONNECT_STRING');
  }
  const rawApi = parsed.searchParams.get('api');
  if (
    parsed.protocol !== 'passwshare:' || !rawApi ||
    (parsed.hostname.toLowerCase() !== 'connect' && parsed.pathname !== '//connect')
  ) {
    throw new Error('INVALID_CONNECT_STRING');
  }
  return { apiBaseUrl: validateApiBaseUrl(rawApi), email: parsed.searchParams.get('email')?.trim() ?? '' };
}

/**
 * The domain an entry is matched on for autofill: the hostname of its login page URL.
 * Accepts a bare host ("example.com/login") as typed by a person. Null when there is none.
 */
export function loginDomainOf(rawUrl: string | undefined): string | null {
  const raw = rawUrl?.trim();
  if (!raw) return null;
  for (const candidate of [raw, `https://${raw}`]) {
    try {
      const host = canonicalizeDomain(new URL(candidate).hostname);
      if (host && (host.includes('.') || host === 'localhost')) return host;
    } catch {
      // try the next form
    }
  }
  return null;
}

/** A link the popup may open: only http(s) URLs, never javascript: or other schemes. */
export function openableUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
}

/**
 * Login page of the active tab for "Fill from site": scheme, host, port and path, without
 * query string, fragment or userinfo (those may carry tokens).
 */
export function extractLoginPageUrl(rawUrl: string | undefined): string | null {
  const origin = extractSafeTabOrigin(rawUrl);
  if (!origin || !rawUrl) return null;
  const path = new URL(rawUrl).pathname;
  return path && path !== '/' ? `${origin}${path}` : origin;
}
