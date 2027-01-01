export interface RateLimit {
  max: number;
  windowMs: number;
}

/** `attempts` wrong passwords close sign-in for `firstMs`, each next `attempts` for `nextMs`. */
export interface LoginLockPolicy {
  attempts: number;
  firstMs: number;
  nextMs: number;
}

export interface ApiConfig {
  webAppUrl?: string;
  /** Origins allowed to send cookie-authenticated mutations (CSRF defence). */
  allowedOrigins: readonly string[];
  cookieName: string;
  secureCookies: boolean;
  /** Web idle timeout: the cookie stays valid while requests keep coming at least this often. */
  sessionTtlMs: number;
  accessTokenTtlMs: number;
  /** Extension and mobile idle timeout: every refresh issues a token valid for this long. */
  refreshTokenTtlMs: number;
  /** Absolute session lifetime for every client, however active; then the password is needed again. */
  sessionMaxMs: number;
  inviteTtlMs: number;
  connectCodeTtlMs: number;
  loginLimit: RateLimit;
  loginIpLimit: RateLimit;
  loginLock: LoginLockPolicy;
  /** Second-factor attempts per user, counted only after the password was right. */
  totpLimit: RateLimit;
  revealLimit: RateLimit;
  agentRevealLimit: RateLimit;
  /** Whether users who accept an invite may create shared projects; admins can change it per user. */
  newUsersCanCreateProjects: boolean;
  /** Whether users may create/edit secrets in their Personal Vault; when false, existing personal vaults are read/export-only. */
  allowPersonalVaults: boolean;
}

export const defaultConfig: ApiConfig = Object.freeze({
  allowedOrigins: ['http://localhost:5173'],
  cookieName: 'pws_session',
  secureCookies: true,
  sessionTtlMs: 60 * 60 * 1000,
  accessTokenTtlMs: 15 * 60 * 1000,
  refreshTokenTtlMs: 7 * 24 * 60 * 60 * 1000,
  sessionMaxMs: 90 * 24 * 60 * 60 * 1000,
  inviteTtlMs: 72 * 60 * 60 * 1000,
  connectCodeTtlMs: 60 * 1000,
  loginLimit: { max: 10, windowMs: 15 * 60 * 1000 },
  loginIpLimit: { max: 30, windowMs: 15 * 60 * 1000 },
  loginLock: { attempts: 5, firstMs: 60 * 60 * 1000, nextMs: 24 * 60 * 60 * 1000 },
  totpLimit: { max: 5, windowMs: 5 * 60 * 1000 },
  revealLimit: { max: 60, windowMs: 60 * 1000 },
  agentRevealLimit: { max: 30, windowMs: 60 * 1000 },
  newUsersCanCreateProjects: false,
  allowPersonalVaults: true,
});

export function resolveConfig(overrides: Partial<ApiConfig> = {}): ApiConfig {
  const merged = { ...defaultConfig, ...overrides };
  // `__Host-` makes the browser refuse the cookie unless it is Secure, Path=/ and host-only,
  // so a sibling subdomain cannot plant or overwrite the session. Plain HTTP previews keep the bare name.
  if (overrides.cookieName === undefined) {
    merged.cookieName = merged.secureCookies ? `__Host-${defaultConfig.cookieName}` : defaultConfig.cookieName;
  }
  return merged;
}
