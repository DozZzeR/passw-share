import { useState } from 'react';
import type { FormEvent } from 'react';
import { normalizeDomain } from '../../shared/model/domain';
import { compact, describeError } from '../../shared/model/errors';
import type {
  CreateSecretInput, Id, SecretPayload, SecretSummary, UpdateSecretInput,
} from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { CheckboxField, Field } from '../../shared/ui/Field';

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
  const [url, setUrl] = useState('');
  const [clearUrl, setClearUrl] = useState(false);
  const [domain, setDomain] = useState(secret?.domain ?? '');
  const [username, setUsername] = useState(secret?.username ?? '');
  const [categoryId, setCategoryId] = useState('');
  const [password, setPassword] = useState(revealedPayload?.password ?? '');
  const [notes, setNotes] = useState(revealedPayload?.notes ?? '');
  // Custom fields have no editor: they are carried over unchanged so a save never drops them.
  const [keptFields, setKeptFields] = useState(revealedPayload?.fields);
  const [loaded, setLoaded] = useState(!secret || revealedPayload !== undefined);
  const { run, pending, error } = useAsyncAction();
  const fields = describeError(error).fieldErrors;

  const loadCurrent = () => {
    if (!secret || !onLoadPayload) return;
    void run(async () => {
      const current = await onLoadPayload(secret.id);
      setPassword(current.password);
      setNotes(current.notes ?? '');
      setKeptFields(current.fields);
      setLoaded(true);
    });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!loaded) return;
    const trimmedUrl = url.trim();
    // An empty Domain is filled from the URL; either way it is stored as the bare host the extension matches.
    const normalizedDomain = normalizeDomain(domain) || (trimmedUrl ? normalizeDomain(trimmedUrl) : '');
    const metadata = {
      ...compact({ title: title.trim(), url: trimmedUrl, domain: normalizedDomain, username }),
      // Edit: an empty URL keeps the stored one (the API never returns it); '' clears it explicitly.
      ...(secret && !trimmedUrl && clearUrl ? { url: '' } : {}),
    };
    const payload: SecretPayload = { password, ...compact({ notes }), ...(keptFields ? { fields: keptFields } : {}) };
    void run(async () => {
      if (secret) await onUpdate(secret.id, { ...metadata, expectedVersion: secret.version, payload });
      else await onCreate({ ...metadata, ...compact({ categoryId: categoryId.trim() }), projectId, payload });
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
        label="URL" type="url" value={url} onValueChange={setUrl} error={fields.url}
        placeholder={secret ? 'Leave empty to keep the stored URL' : undefined}
        disabled={secret !== undefined && clearUrl}
      />
      {secret ? (
        <CheckboxField label="Remove the stored URL" checked={clearUrl} onChange={(checked) => {
          setClearUrl(checked);
          if (checked) setUrl('');
        }} />
      ) : null}
      <Field label="Domain" value={domain} onValueChange={setDomain} error={fields.domain} />
      <Field
        label="Username" autoComplete="off" value={username} onValueChange={setUsername} error={fields.username}
      />
      {secret ? null : (
        <Field label="Category ID (optional)" value={categoryId} onValueChange={setCategoryId} error={fields.categoryId} />
      )}
      <Field
        label="Password" type="password" autoComplete="new-password" required disabled={!loaded}
        value={password} onValueChange={setPassword} error={fields['payload.password']}
      />
      <Field
        label="Notes" autoComplete="off" disabled={!loaded}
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
