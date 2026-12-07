import { useState } from 'react';
import type { FormEvent } from 'react';
import type { SessionStatus } from '../shared/types.js';
import { formatPopupError } from './messenger.js';
import type { PopupTransport } from './messenger.js';
import { PasswordInput } from './PasswordInput.js';

interface UnlockViewProps {
  transport: PopupTransport;
  serverCount: number;
  onUnlocked: (status: SessionStatus) => void;
  onReset: (status: SessionStatus) => void;
}

export function UnlockView({ transport, serverCount, onUnlocked, onReset }: UnlockViewProps) {
  const [masterPassword, setMasterPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const unlock = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setPending(true);
    try {
      const status = await transport.send<SessionStatus>({ type: 'UNLOCK_VAULT', masterPassword });
      setMasterPassword('');
      onUnlocked(status);
    } catch (caught) {
      setError(formatPopupError(caught));
    } finally {
      setPending(false);
    }
  };

  const reset = async () => {
    setError(null);
    setPending(true);
    try {
      const status = await transport.send<SessionStatus>({ type: 'RESET_ENCRYPTED_VAULT' });
      onReset(status);
    } catch (caught) {
      setError(formatPopupError(caught));
    } finally {
      setPending(false);
    }
  };

  return (
    <form aria-label="Unlock vault" onSubmit={(e) => void unlock(e)} className="pws-form">
      <p className="pws-hint">
        Enter your local master password to unlock {serverCount} connected {serverCount === 1 ? 'server' : 'servers'}.
      </p>
      {error ? <p role="alert" className="pws-alert">{error}</p> : null}
      <label className="pws-field">
        <span>Master password</span>
        <PasswordInput
          required
          autoComplete="current-password"
          value={masterPassword}
          onChange={(e) => setMasterPassword(e.target.value)}
        />
      </label>
      <div className="pws-row">
        <button type="submit" disabled={pending} className="pws-btn pws-btn--primary">
          {pending ? 'Unlocking…' : 'Unlock'}
        </button>
        <button type="button" disabled={pending} className="pws-btn" onClick={() => void reset()}>
          Reset &amp; sign in manually
        </button>
      </div>
    </form>
  );
}
