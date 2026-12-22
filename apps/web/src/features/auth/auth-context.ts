import { createContext } from 'react';
import type { PublicUser } from '../../shared/model/types';

export interface AuthState {
  /** `loading` until the initial `GET /me` settles. */
  status: 'loading' | 'ready';
  /** The only session state on the client: in memory, never persisted. */
  user: PublicUser | null;
  /** True when a 401 dropped a previously authenticated session. */
  sessionExpired: boolean;
  /** True when `POST /auth/logout` failed so the server cookie may still be active. */
  logoutFailed: boolean;
  /** `code` is the second factor; the server asks for it with `TOTP_REQUIRED`. */
  login: (email: string, password: string, code?: string) => Promise<void>;
  logout: () => Promise<void>;
}

export const AuthContext = createContext<AuthState | null>(null);
