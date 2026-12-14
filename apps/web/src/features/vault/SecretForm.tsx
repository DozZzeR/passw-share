import { useState } from 'react';
import type { FormEvent } from 'react';
import { compact, describeError } from '../../shared/model/errors';
import type {
  CreateSecretInput, Id, SecretPayload, SecretSummary, UpdateSecretInput,
} from '../../shared/model/types';
import { loginDomainOf } from '../../shared/model/login-url';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { CheckboxField, Field, TextAreaField } from '../../shared/ui/Field';

interface SecretFormProps {
  projectId: Id;
  /**
   * Present in edit mode. `PATCH /secrets/:id` replaces the whole encrypted payload and the URL,
   * so the form only saves after the current payload was loaded (explicit click) and prefilled.
   */
  secret?: SecretSummary;
  /** Payload already revealed for this secret, reused instead of a second reveal. */
  revealedPayload?: SecretPayload;
  /** Explicit reveal of the current payload (edit mode only). */
  onLoadPayload?: (id: Id) => Promise<SecretPayload>;
  onCreate: (input: CreateSecretInput) => Promise<void>;
  onUpdate: (id: Id, input: UpdateSecretInput) => Promise<void>;
  onDone: () => void;
  /** 409 handler: refetch the list (and close the form) instead of silently overwriting. */
  onReload: () => void;
}

export function SecretForm({
  projectId, secret, revealedPayload, onLoadPayload, onCreate, onUpdate, onDone, onReload,
}: SecretFormProps) {
  const [title, setTitle] = useState(secret?.title ?? '');
  // Older entries may have a domain but no URL: offer it as the login page so saving keeps it.
  const [url, setUrl] = useState(revealedPayload?.url ?? (secret?.domain ? `https://${secret.domain}` : ''));
  const domain = loginDomainOf(url);
  const [username, setUsername] = useState(secret?.username ?? '');
  const [categoryId, setCategoryId] = useState('');
  const [initialPassword, setInitialPassword] = useState(revealedPayload?.password ?? '');
  const [password, setPassword] = useState(revealedPayload?.password ?? '');
  const [notes, setNotes] = useState(revealedPayload?.notes ?? '');
  const [revokeShares, setRevokeShares] = useState(false);
  const [revokeTouched, setRevokeTouched] = useState(false);
  // Custom fields have no editor: they are carried over unchanged so a save never drops them.
  const [keptFields, setKeptFields] = useState(revealedPayload?.fields);
  const [loaded, setLoaded] = useState(!secret || revealedPayload !== undefined);
  const { run, pending, error } = useAsyncAction();
  const fields = describeError(error).fieldErrors;
  const knownBy = secret?.knownBy ?? [];

  const handlePasswordChange = (next: string) => {
    setPassword(next);
    if (knownBy.length > 0 && !revokeTouched) {
      setRevokeShares(next !== initialPassword);
    }
  };

  const loadCurrent = () => {
    if (!secret || !onLoadPayload) return;
    void run(async () => {
      const current = await onLoadPayload(secret.id);
      setInitialPassword(current.password);
      setPassword(current.password);
      setNotes(current.notes ?? '');
      setUrl(current.url ?? (secret.domain ? `https://${secret.domain}` : ''));
      setKeptFields(current.fields);
      setLoaded(true);
    });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!loaded) return;
    // The domain is not a field of its own: it is the login page's hostname. An empty URL clears both.
    const metadata = compact({ title: title.trim(), url: url.trim(), domain, username });
    const payload: SecretPayload = { password, ...compact({ notes }), ...(keptFields ? { fields: keptFields } : {}) };
    void run(async () => {
      if (secret) {
        await onUpdate(secret.id, {
          ...metadata,
          ...(knownBy.length > 0 && revokeShares ? { revokeShares: true } : {}),
          // The server answers 409 if access changed since this list was shown, so a stale decision never applies.
          sharesSeen: knownBy.map((u) => u.id),
          expectedVersion: secret.version,
          payload,
        });
      } else {
        await onCreate({ ...metadata, ...compact({ categoryId: categoryId.trim() }), projectId, payload });
      }
      setPassword('');
      onDone();
    });
  };

  const fieldCount = keptFields ? Object.keys(keptFields).length : 0;

  return (
    <form aria-label={secret ? 'Edit secret' : 'New secret'} onSubmit={submit}>
      <ErrorBanner error={error} onReload={onReload} />
      {secret && !loaded ? (
        <p className="pws-hint">
          Saving replaces the stored password, notes and fields. Load the current values first.{' '}
          <Button onClick={loadCurrent} disabled={pending}>Load current values</Button>
        </p>
      ) : null}
      <Field label="Title" required value={title} onValueChange={setTitle} error={fields.title} />
      <Field
        label="Login page" type="url" placeholder="https://example.com/login" disabled={!loaded} value={url} onValueChange={setUrl}
        error={fields.url ?? fields.domain}
      />
      <p className="pws-hint">{domain ? `Autofill on ${domain}` : 'No login page: the extension will not offer this entry on sites.'}</p>
      <Field
        label="Username" autoComplete="off" value={username} onValueChange={setUsername} error={fields.username}
      />
      {secret ? null : (
        <Field label="Category ID (optional)" value={categoryId} onValueChange={setCategoryId} error={fields.categoryId} />
      )}
      <Field
        label="Password" type="password" autoComplete="new-password" required disabled={!loaded}
        value={password} onValueChange={handlePasswordChange} error={fields['payload.password']}
      />
      {knownBy.length > 0 ? (
        <CheckboxField
          label={`Revoke active shares (${knownBy.length}: ${knownBy.map((u) => u.name).join(', ')})`}
          checked={revokeShares}
          disabled={!loaded}
          onChange={(checked) => {
            setRevokeTouched(true);
            setRevokeShares(checked);
          }}
        />
      ) : null}
      <TextAreaField
        label="Notes" rows={3} autoComplete="off" disabled={!loaded}
        placeholder="Rotation steps, recovery email, 2FA/backup notes (encrypted)"
        value={notes} onValueChange={setNotes} error={fields['payload.notes']}
      />
      {fieldCount > 0 ? <p className="pws-hint">{fieldCount} custom field(s) are kept unchanged.</p> : null}
      <div className="pws-actions">
        <Button type="submit" variant="primary" disabled={pending || !loaded}>{secret ? 'Save changes' : 'Create secret'}</Button>
        <Button onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}
