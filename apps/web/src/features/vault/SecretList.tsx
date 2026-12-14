import { useState } from 'react';
import type { SecretSummary } from '../../shared/model/types';
import { Badge } from '../../shared/ui/Badge';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { openableUrl } from '../../shared/model/login-url';
import { useClipboard } from './useClipboard';
import type { RevealModel } from './useReveal';

export interface SecretActions {
  onEdit: (secret: SecretSummary) => void;
  onMove: (secret: SecretSummary) => void;
  onCopy: (secret: SecretSummary) => void;
  onDelete: (secret: SecretSummary) => void;
}

interface SecretListProps extends SecretActions {
  secrets: readonly SecretSummary[];
  loading: boolean;
  reveal: RevealModel;
}

/** Metadata only. Passwords appear solely after an explicit Reveal on one row. */
export function SecretList({ secrets, loading, reveal, ...actions }: SecretListProps) {
  const { copy, autoClear, setAutoClear } = useClipboard();
  return (
    <>
      <details>
        <summary>Clipboard settings</summary>
        <label>
          <input type="checkbox" checked={autoClear} onChange={e => setAutoClear(e.target.checked)} />
          Clear copied passwords after 45 seconds
        </label>
      </details>
      {loading ? <p role="status">Loading secrets…</p> : secrets.length === 0 ? <p>No secrets in this project yet.</p> : (
        <ul className="pws-secrets" aria-label="Secrets">
          {secrets.map((secret) => (
            <SecretRow key={secret.id} secret={secret} reveal={reveal} copy={copy} {...actions} />
          ))}
        </ul>
      )}
    </>
  );
}

interface SecretRowProps extends SecretActions {
  secret: SecretSummary;
  reveal: RevealModel;
  copy: (value: string) => Promise<void>;
}

function SecretRow({ secret, reveal, copy, onEdit, onMove, onCopy, onDelete }: SecretRowProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const shown = reveal.revealed?.secretId === secret.id ? reveal.revealed.payload : null;
  const failure = reveal.failure?.secretId === secret.id ? reveal.failure.error : null;
  // The login page comes with the reveal: summaries never carry the URL.
  const loginPage = openableUrl(shown?.url);

  const copyPassword = (password: string) => {
    copy(password).then(() => setCopyState('copied'), () => setCopyState('failed'));
  };

  return (
    <li data-testid={`secret-${secret.id}`} className="pws-secret">
      <div className="pws-secret__meta">
        <strong>{secret.title}</strong>
        <Badge>v{secret.version}</Badge>
      </div>
      {/* The username stays hidden until the entry is revealed, like the password. */}
      {secret.domain || (shown && secret.username) ? (
        <div className="pws-secret__details">
          {secret.domain ? <span className="pws-secret__domain">{secret.domain}</span> : null}
          {shown && secret.username ? <span className="pws-secret__username">{secret.username}</span> : null}
        </div>
      ) : null}
      {secret.knownBy?.length ? (
        <div className="pws-secret__known-by" data-testid={`known-by-${secret.id}`}>
          <Badge>Has access ({secret.knownBy.length}): {secret.knownBy.map((u) => u.name).join(', ')}</Badge>
        </div>
      ) : null}
      <div className="pws-secret__actions">
        {loginPage ? (
          <a className="pws-btn pws-btn--secondary" href={loginPage} target="_blank" rel="noopener noreferrer" title={loginPage}>Open login page</a>
        ) : null}
        {shown ? null : (
          <Button disabled={reveal.pendingId === secret.id} onClick={() => void reveal.reveal(secret.id)}>
            Reveal
          </Button>
        )}
        <Button onClick={() => onEdit(secret)}>Edit</Button>
        <Button onClick={() => onMove(secret)}>Move</Button>
        <Button onClick={() => onCopy(secret)}>Copy to…</Button>
        {confirmDelete ? (
          <>
            <Button variant="danger" onClick={() => onDelete(secret)}>Confirm delete</Button>
            <Button onClick={() => setConfirmDelete(false)}>Cancel</Button>
          </>
        ) : (
          <Button variant="danger" onClick={() => setConfirmDelete(true)}>Delete</Button>
        )}
      </div>
      {shown ? (
        <div className="pws-secret-value">
          <code data-testid="revealed-password">{shown.password}</code>
          <div className="pws-actions">
            <Button onClick={() => copyPassword(shown.password)}>Copy</Button>
            <Button onClick={reveal.hide}>Hide</Button>
          </div>
          {shown.notes ? <p className="pws-secret__notes">{shown.notes}</p> : null}
        </div>
      ) : null}
      {copyState === 'copied' ? <small role="status">Copied.</small> : null}
      {copyState === 'failed' ? <small role="status">Copy failed: clipboard unavailable.</small> : null}
      <ErrorBanner error={failure} />
    </li>
  );
}
