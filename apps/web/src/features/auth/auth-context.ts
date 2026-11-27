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
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

export const AuthContext = createContext<AuthState | null>(null);
