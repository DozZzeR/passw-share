import { useState } from 'react';
import type { FormEvent } from 'react';
import { MASTER_PASSWORD_MIN_LENGTH } from '../shared/types.js';
import type { SessionStatus, UnlockMode } from '../shared/types.js';
import { formatPopupError } from './messenger.js';
import type { PopupTransport } from './messenger.js';
import { PasswordInput } from './PasswordInput.js';

interface SecurityModePanelProps {
  transport: PopupTransport;
  currentMode: UnlockMode;
  currentIdleMinutes: number;
  savePromptEnabled?: boolean;
  neverSaveDomains?: readonly string[];
  onUpdated: (status: SessionStatus) => void;
  onClose: () => void;
}

export function SecurityModePanel({
  transport, currentMode, currentIdleMinutes, savePromptEnabled = true, neverSaveDomains = [], onUpdated, onClose,
}: SecurityModePanelProps) {
  const [mode, setMode] = useState<UnlockMode>(currentMode);
  const [idleMinutes, setIdleMinutes] = useState(String(currentIdleMinutes));
  const [masterPassword, setMasterPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleSavePrompt = async (enabled: boolean) => {
    setError(null);
    try {
      const status = await transport.send<SessionStatus>({
        type: 'SET_SAVE_PROMPT_SETTINGS',
        enabled,
      });
      onUpdated(status);
    } catch (caught) {
      setError(formatPopupError(caught));
    }
  };

  const removeNeverDomain = async (domain: string) => {
    setError(null);
    try {
      const status = await transport.send<SessionStatus>({
        type: 'SET_SAVE_PROMPT_SETTINGS',
        removeNeverDomain: domain,
      });
      onUpdated(status);
    } catch (caught) {
      setError(formatPopupError(caught));
    }
  };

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
          <span>New master password (min {MASTER_PASSWORD_MIN_LENGTH} chars)</span>
          <PasswordInput
            minLength={MASTER_PASSWORD_MIN_LENGTH}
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
      <hr style={{ margin: '10px 0', border: 0, borderTop: '1px solid #e2e8f0' }} />
      <h3>New passwords</h3>
      <label className="pws-row" style={{ alignItems: 'center', gap: '6px' }}>
        <input
          type="checkbox"
          checked={savePromptEnabled}
          onChange={(e) => void toggleSavePrompt(e.target.checked)}
        />
        <span>Show &ldquo;+&rdquo; badge on icon when saving new logins</span>
      </label>
      {neverSaveDomains.length > 0 ? (
        <div style={{ marginTop: '8px' }}>
          <div className="pws-meta">Never ask on these sites:</div>
          <ul className="pws-list" style={{ marginTop: '4px' }}>
            {neverSaveDomains.map((domain) => (
              <li key={domain} className="pws-row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <span>{domain}</span>
                <button type="button" className="pws-btn" onClick={() => void removeNeverDomain(domain)}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </form>
  );
}
