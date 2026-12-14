import { useState } from 'react';
import type { FormEvent } from 'react';
import type { SecretPayload, SecretSummary, UpdateSecretInput } from '../shared/types.js';
import { loginDomainOf, validateSecretUrl } from '../shared/url.js';
import { formatPopupError, PopupError } from './messenger.js';

interface Props {
  secret: SecretSummary;
  payload: SecretPayload;
  save(input: UpdateSecretInput): Promise<void>;
  cancel(): void;
  onActivity(): void;
  reload(): void;
}

export function EditSecretForm({ secret, payload, save, cancel, onActivity, reload }: Props) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const knownBy = secret.knownBy ?? [];
  // Older entries may have a domain but no URL: offer it as the login page so saving keeps it.
  const [url, setUrl] = useState(payload.url ?? (secret.domain ? `https://${secret.domain}` : ''));
  const domain = loginDomainOf(url);
  // Same rule as the web form: changing the password proposes revoking current shares until the user decides.
  const [revokeShares, setRevokeShares] = useState(false);
  const [revokeTouched, setRevokeTouched] = useState(false);
  const onPasswordInput = (next: string) => {
    if (knownBy.length > 0 && !revokeTouched) setRevokeShares(next !== (payload.password ?? ''));
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || conflict) return;
    const data = new FormData(event.currentTarget);
    const value = (name: string) => String(data.get(name) ?? '');
    setPending(true);
    setError('');
    try {
      const loginUrl = url.trim();
      const notes = value('notes');
      const nextPayload: SecretPayload = {
        ...(payload.fields ? { fields: payload.fields } : {}),
        password: value('password'),
        ...(notes.trim() ? { notes } : {}),
      };
      await save({
        expectedVersion: secret.version, title: value('title').trim(), username: value('username').trim(),
        // The server takes the domain from the URL; an empty URL clears both.
        ...(loginUrl ? { url: validateSecretUrl(loginUrl) } : {}),
        payload: nextPayload,
        ...(knownBy.length > 0 && revokeShares ? { revokeShares: true } : {}),
        sharesSeen: knownBy.map((u) => u.id),
      });
    } catch (caught) {
      const stale = caught instanceof PopupError && caught.status === 409;
      setConflict(stale);
      const formatted = formatPopupError(caught instanceof Error && /^[A-Z_]+$/.test(caught.message) ? new PopupError(caught.message) : caught);
      setError(stale ? 'This entry has changed. Reload it before editing again.' : formatted);
    } finally {
      setPending(false);
    }
  };
  return <form className="pws-form" aria-label="Edit secret" onInput={onActivity} onSubmit={(e) => void submit(e)}>
    <label className="pws-field">Title<input name="title" required defaultValue={secret.title} /></label>
    <label className="pws-field">Login page (optional)
      <input name="url" type="url" placeholder="https://example.com/login" value={url} onChange={(e) => setUrl(e.currentTarget.value)} />
    </label>
    <p className="pws-field__hint">{domain ? `Autofill on ${domain}` : 'No login page: no autofill on sites'}</p>
    <label className="pws-field">Username<input name="username" autoComplete="off" defaultValue={secret.username} /></label>
    <label className="pws-field">Password<input name="password" type="password" autoComplete="new-password" defaultValue={payload.password}
      onChange={(e) => onPasswordInput(e.currentTarget.value)} /></label>
    {knownBy.length > 0 && <label className="pws-row" style={{ alignItems: 'center', gap: '6px' }}>
      <input type="checkbox" name="revokeShares" checked={revokeShares}
        onChange={(e) => { setRevokeTouched(true); setRevokeShares(e.currentTarget.checked); }} />
      <span>Revoke access ({knownBy.length}: {knownBy.map((u) => u.name).join(', ')})</span>
    </label>}
    {knownBy.length > 0 && !revokeShares && <p className="pws-meta">They will still be able to read the new password.</p>}
    <label className="pws-field">Notes (encrypted, optional)<textarea name="notes" rows={3} defaultValue={payload.notes ?? ''} placeholder="Rotation steps, recovery email, 2FA notes (encrypted)" /></label>
    {error && <p role="alert">{error}</p>}
    <div className="pws-row">
      <button type="submit" className="pws-btn pws-btn--primary" disabled={pending || conflict}>Save changes</button>
      {conflict && <button type="button" className="pws-btn" onClick={reload}>Reload entry</button>}
      <button type="button" className="pws-btn" onClick={cancel}>Cancel</button>
    </div>
  </form>;
}
