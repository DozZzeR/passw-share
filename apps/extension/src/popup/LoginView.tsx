import { useState } from 'react';
import type { FormEvent } from 'react';
import type { PublicUser } from '../shared/types.js';
import { validateApiBaseUrl } from '../shared/url.js';
import { formatPopupError } from './messenger.js';
import type { PopupTransport } from './messenger.js';

interface LoginViewProps {
  transport: PopupTransport;
  initialApiBaseUrl: string | null;
  onAuthenticated: (apiBaseUrl: string, user: PublicUser) => void;
}

export function LoginView({ transport, initialApiBaseUrl, onAuthenticated }: LoginViewProps) {
  const [serverUrl, setServerUrl] = useState(initialApiBaseUrl ?? '');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setPending(true);
    try {
      const normalized = validateApiBaseUrl(serverUrl);
      const granted = await transport.requestHostPermission(normalized);
      if (!granted) {
        setError('Host permission for the configured server was declined.');
        return;
      }
      const saved = await transport.send<{ apiBaseUrl: string }>({ type: 'SET_API_BASE_URL', url: normalized });
      const res = await transport.send<{ user: PublicUser }>({ type: 'LOGIN', email: email.trim(), password });
      setPassword('');
      onAuthenticated(saved.apiBaseUrl, res.user);
    } catch (caught) {
      setError(formatPopupError(caught));
    } finally {
      setPending(false);
    }
  };

  return (
    <form aria-label="Extension sign in" onSubmit={(e) => void submit(e)} className="pws-form">
      {error ? <p role="alert" className="pws-alert">{error}</p> : null}
      <label className="pws-field">
        <span>Server API URL</span>
        <input
          type="url"
          required
          placeholder="https://vault.example.com/api"
          value={serverUrl}
          onChange={(e) => setServerUrl(e.target.value)}
        />
      </label>
      <label className="pws-field">
        <span>Email</span>
        <input type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <label className="pws-field">
        <span>Password</span>
        <input
          type="password"
          required
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      <button type="submit" disabled={pending} className="pws-btn pws-btn--primary">
        {pending ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  );
}
