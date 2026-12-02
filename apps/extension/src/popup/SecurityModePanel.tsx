import { useState } from 'react';
import type { FormEvent } from 'react';
import type { SessionStatus, UnlockMode } from '../shared/types.js';
import { formatPopupError } from './messenger.js';
import type { PopupTransport } from './messenger.js';
import { PasswordInput } from './PasswordInput.js';

interface SecurityModePanelProps {
  transport: PopupTransport;
  currentMode: UnlockMode;
  currentIdleMinutes: number;
  onUpdated: (status: SessionStatus) => void;
  onClose: () => void;
}

export function SecurityModePanel({
  transport, currentMode, currentIdleMinutes, onUpdated, onClose,
}: SecurityModePanelProps) {
  const [mode, setMode] = useState<UnlockMode>(currentMode);
  const [idleMinutes, setIdleMinutes] = useState(String(currentIdleMinutes));
  const [masterPassword, setMasterPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setPending(true);
    try {
      const parsedMinutes = Number.parseInt(idleMinutes, 10);
      const status = await transport.send<SessionStatus>({
        type: 'SET_UNLOCK_MODE',
        mode,
        ...(mode === 'idle_lock' && Number.isFinite(parsedMinutes) ? { idleLockMinutes: parsedMinutes } : {}),
        ...(mode === 'master_password' ? { masterPassword } : {}),
      });
      setMasterPassword('');
      onUpdated(status);
      onClose();
    } catch (caught) {
      setError(formatPopupError(caught));
    } finally {
      setPending(false);
    }
  };

  return (
    <form aria-label="Security unlock mode" onSubmit={(e) => void save(e)} className="pws-form">
      <h3>Unlock mode</h3>
      {error ? <p role="alert" className="pws-alert">{error}</p> : null}
      <label className="pws-field">
        <span>Mode</span>
        <select value={mode} onChange={(e) => setMode(e.target.value as UnlockMode)}>
          <option value="session">Browser session (RAM only)</option>
          <option value="idle_lock">Idle auto-lock (RAM + timeout)</option>
          <option value="master_password">Master password (encrypted local tokens)</option>
        </select>
      </label>
      {mode === 'idle_lock' ? (
        <label className="pws-field">
          <span>Lock after (minutes)</span>
          <input
            type="number"
            min={1}
            max={240}
            required
            value={idleMinutes}
            onChange={(e) => setIdleMinutes(e.target.value)}
          />
        </label>
      ) : null}
      {mode === 'master_password' ? (
        <label className="pws-field">
          <span>New master password (min 8 chars)</span>
          <PasswordInput
            minLength={8}
            required
            autoComplete="new-password"
            value={masterPassword}
            onChange={(e) => setMasterPassword(e.target.value)}
          />
        </label>
      ) : null}
      <div className="pws-row">
        <button type="submit" disabled={pending} className="pws-btn pws-btn--primary">Save mode</button>
        <button type="button" onClick={onClose} className="pws-btn">Cancel</button>
      </div>
    </form>
  );
}
