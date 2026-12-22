import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ApiError, setOnUnauthorized } from '../../shared/api/client';
import { authApi } from '../../shared/api/endpoints';
import type { PublicUser } from '../../shared/model/types';
import { AuthContext } from './auth-context';
import type { AuthState } from './auth-context';

/**
 * Owns the in-memory session (`PublicUser`) backed by the HttpOnly cookie.
 * Nothing is written to Web Storage; a 401 anywhere drops the user immediately.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [status, setStatus] = useState<AuthState['status']>('loading');
  const [sessionExpired, setSessionExpired] = useState(false);
  const [logoutFailed, setLogoutFailed] = useState(false);
  const userRef = useRef<PublicUser | null>(null);
  /** Bumped on every login/logout/401 so a late `GET /me` cannot resurrect a dropped session. */
  const epoch = useRef(0);

  const applyUser = useCallback((next: PublicUser | null) => {
    userRef.current = next;
    setUser(next);
  }, []);

  useEffect(() => setOnUnauthorized(() => {
    epoch.current += 1;
    if (userRef.current) setSessionExpired(true);
    applyUser(null);
  }), [applyUser]);

  useEffect(() => {
    const started = epoch.current;
    let active = true;
    void authApi.me()
      .then((me) => {
        if (active && epoch.current === started) applyUser(me);
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setStatus('ready');
      });
    return () => {
      active = false;
    };
  }, [applyUser]);

  // Rights such as `canCreateProjects` can change while the tab is open: re-read `/me` whenever the
  // user comes back to the tab, so a right granted by an admin shows up without a reload.
  useEffect(() => {
    const doc = globalThis.document;
    if (!doc) return undefined;
    const onVisible = () => {
      if (doc.visibilityState !== 'visible' || !userRef.current) return;
      const started = epoch.current;
      const currentId = userRef.current.id;
      void authApi.me()
        .then((me) => {
          if (epoch.current === started && userRef.current?.id === currentId && me.id === currentId) applyUser(me);
        })
        .catch(() => undefined);
    };
    doc.addEventListener('visibilitychange', onVisible);
    return () => doc.removeEventListener('visibilitychange', onVisible);
  }, [applyUser]);

  const login = useCallback(async (email: string, password: string, code?: string) => {
    const result = await authApi.login(email, password, code);
    epoch.current += 1;
    setSessionExpired(false);
    setLogoutFailed(false);
    applyUser(result.user);
  }, [applyUser]);

  const logout = useCallback(async () => {
    // Drop local state first so revealed secrets unmount immediately even if the network call fails.
    epoch.current += 1;
    applyUser(null);
    setSessionExpired(false);
    setLogoutFailed(false);
    try {
      await authApi.logout();
    } catch (caught) {
      // A 401 confirms the server session is already gone; any other failure leaves the cookie uncertain.
      if (!(caught instanceof ApiError && caught.status === 401)) {
        setLogoutFailed(true);
      }
    }
    setSessionExpired(false);
  }, [applyUser]);

  const value = useMemo<AuthState>(
    () => ({ status, user, sessionExpired, logoutFailed, login, logout }),
    [status, user, sessionExpired, logoutFailed, login, logout],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
