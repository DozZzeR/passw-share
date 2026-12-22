import { useState } from 'react';
import type { FormEvent } from 'react';
import { SERVER_DESCRIPTION_MAX } from '../shared/types.js';
import type { Id, PublicUser } from '../shared/types.js';
import { parseConnectString, validateApiBaseUrl } from '../shared/url.js';
import { formatPopupError, PopupError } from './messenger.js';
import type { PopupTransport } from './messenger.js';
import { PasswordInput } from './PasswordInput.js';

interface LoginViewProps {
  transport: PopupTransport;
  initialApiBaseUrl: string | null;
  initialLabel?: string;
  profileId?: Id;
  /**
   * Adding a new server (first run or "Add server"): asks for the name, description and API URL, and
   * offers the one-time connect string next to password sign-in. Signing back in to a known server
   * (false) is email + password only; its name and URL are edited in the server details.
   */
  newServer?: boolean;
  onAuthenticated: (apiBaseUrl: string, user: PublicUser) => void;
  onCancel?: () => void;
}

export function LoginView({
  transport, initialApiBaseUrl, initialLabel, profileId, newServer = false, onAuthenticated, onCancel,
}: LoginViewProps) {
  const [selectedMode, setMode] = useState<'password' | 'code'>('password');
  const mode = newServer ? selectedMode : 'password';
  const [label, setLabel] = useState(initialLabel ?? '');
  const [description, setDescription] = useState('');
  const [serverUrl, setServerUrl] = useState(initialApiBaseUrl ?? '');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [connectString, setConnectString] = useState('');
  const [code, setCode] = useState('');
  const [needsCode, setNeedsCode] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const formatCaught = (caught: unknown) =>
    formatPopupError(caught instanceof Error && /^[A-Z_]+$/.test(caught.message) ? new PopupError(caught.message) : caught);

  const submitPassword = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setPending(true);
    try {
      const normalized = validateApiBaseUrl(newServer ? serverUrl : (initialApiBaseUrl ?? serverUrl));
      const granted = await transport.requestHostPermission(normalized);
      if (!granted) {
        setError('Host permission for the configured server was declined.');
        return;
      }
      const trimmedLabel = newServer ? label.trim() || undefined : undefined;
      // No SET_API_BASE_URL first: LOGIN saves the server (or the new URL of this profile) only after a
      // successful sign-in, so a typo or a wrong password never leaves an empty profile behind or drops
      // the current session.
      const res = await transport.send<{ apiBaseUrl: string; user: PublicUser }>({
        type: 'LOGIN',
        email: email.trim(),
        password,
        ...(needsCode ? { code: code.trim() } : {}),
        ...(newServer || !profileId ? { url: normalized } : {}),
        ...(trimmedLabel ? { label: trimmedLabel } : {}),
        ...(newServer && description.trim() ? { description: description.trim() } : {}),
        ...(profileId ? { profileId } : {}),
      });
      setPassword('');
      setCode('');
      onAuthenticated(res.apiBaseUrl, res.user);
    } catch (caught) {
      setCode('');
      // The password was accepted and the server now wants the second factor: ask, without an error.
      if (caught instanceof PopupError && caught.code === 'TOTP_REQUIRED') {
        setNeedsCode(true);
        return;
      }
      setError(formatCaught(caught));
    } finally {
      setPending(false);
    }
  };

  const submitConnectCode = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setPending(true);
    try {
      const { apiBaseUrl, code } = parseConnectString(connectString);
      const granted = await transport.requestHostPermission(apiBaseUrl);
      if (!granted) {
        setError('Host permission for the configured server was declined.');
        return;
      }
      const trimmedLabel = newServer ? label.trim() || undefined : undefined;
      const res = await transport.send<{ apiBaseUrl: string; user: PublicUser }>({
        type: 'CONNECT_WITH_CODE',
        url: apiBaseUrl,
        code,
        ...(trimmedLabel ? { label: trimmedLabel } : {}),
        ...(newServer && description.trim() ? { description: description.trim() } : {}),
        ...(profileId ? { profileId } : {}),
      });
      setConnectString('');
      onAuthenticated(res.apiBaseUrl, res.user);
    } catch (caught) {
      setError(formatCaught(caught));
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="pws-form">
      {newServer ? (
        <div className="pws-segmented" role="tablist" aria-label="Sign in mode">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'password'}
            className={mode === 'password' ? 'pws-btn pws-btn--primary' : 'pws-btn'}
            onClick={() => { setMode('password'); setError(null); }}
          >
            Password
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'code'}
            className={mode === 'code' ? 'pws-btn pws-btn--primary' : 'pws-btn'}
            onClick={() => { setMode('code'); setError(null); }}
          >
            Connect code
          </button>
          {onCancel ? (
            <button type="button" className="pws-btn" onClick={onCancel}>Cancel</button>
          ) : null}
        </div>
      ) : onCancel ? (
        <div className="pws-row">
          <button type="button" className="pws-btn" onClick={onCancel}>Cancel</button>
        </div>
      ) : null}

      {error ? <p role="alert" className="pws-alert">{error}</p> : null}

      {newServer ? (
        <>
          <label className="pws-field">
            <span>Server name (optional)</span>
            <input
              type="text"
              placeholder="Personal or Corp"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
          </label>
          <label className="pws-field">
            <span>Description (optional)</span>
            <textarea
              rows={2}
              maxLength={SERVER_DESCRIPTION_MAX}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
        </>
      ) : null}

      {mode === 'code' ? (
        <form aria-label="Extension connect with code" onSubmit={(e) => void submitConnectCode(e)} className="pws-form">
          <label className="pws-field">
            <span>Connect string</span>
            <input
              type="text"
              required
              autoComplete="off"
              placeholder="passwshare://connect?api=https://vault.example.com/api&code=..."
              value={connectString}
              onChange={(e) => setConnectString(e.target.value)}
            />
          </label>
          <button type="submit" disabled={pending} className="pws-btn pws-btn--primary">
            {pending ? 'Connecting…' : 'Connect'}
          </button>
        </form>
      ) : (
        <form aria-label="Extension sign in" onSubmit={(e) => void submitPassword(e)} className="pws-form">
          {newServer ? (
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
          ) : null}
          <label className="pws-field">
            <span>Email</span>
            <input type="email" required autoComplete="username" value={email} onChange={(e) => { setEmail(e.target.value); setNeedsCode(false); setCode(''); }} />
          </label>
          <label className="pws-field">
            <span>Password</span>
            <PasswordInput
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {needsCode ? (
            <label className="pws-field">
              <span>Two-factor code</span>
              <input
                type="text"
                required
                autoFocus
                autoComplete="one-time-code"
                spellCheck={false}
                maxLength={64}
                placeholder="6 digits or a recovery code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </label>
          ) : null}
          <button type="submit" disabled={pending} className="pws-btn pws-btn--primary">
            {pending ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      )}
    </div>
  );
}
