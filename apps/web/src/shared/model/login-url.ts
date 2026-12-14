/**
 * An entry's URL is the page where sign-in starts; autofill matches the hostname of it.
 * Accepts a bare host ("example.com/login") as typed by a person. Undefined when there is none.
 */
export function loginDomainOf(rawUrl: string | undefined): string | undefined {
  const raw = rawUrl?.trim();
  if (!raw) return undefined;
  for (const candidate of [raw, `https://${raw}`]) {
    try {
      const host = new URL(candidate).hostname.toLowerCase().replace(/\.+$/, '');
      if (host && (host.includes('.') || host === 'localhost')) return host;
    } catch {
      // try the next form
    }
  }
  return undefined;
}

/** A link the page may open: only http(s) URLs, never javascript: or other schemes. */
export function openableUrl(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}
