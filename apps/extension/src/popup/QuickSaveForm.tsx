import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { CreateSecretInput, Id, PendingSaveSummary, Project, SecretSummary } from '../shared/types.js';
import { extractSafeTabOrigin, validateSecretUrl } from '../shared/url.js';
import { formatPopupError, PopupError } from './messenger.js';
import type { ActiveTabInfo, PopupTransport } from './messenger.js';

interface QuickSaveFormProps {
  transport: PopupTransport;
  profileId?: Id;
  projects: readonly Project[];
  defaultProjectId: Id;
  activeTab: ActiveTabInfo;
  initialDraft?: PendingSaveSummary | null;
  onSaved: (secret: SecretSummary) => void;
  onCancel: () => void;
}

/**
 * Quick-save form for storing a new credential into the personal vault or any writable project.
 * Preserves all typed values on error (e.g., 403 on a read-only project) so the user can switch
 * projects and retry without re-entering the credential.
 */
export function QuickSaveForm({
  transport, profileId, projects, defaultProjectId, activeTab, initialDraft, onSaved, onCancel,
}: QuickSaveFormProps) {
  const [projectId, setProjectId] = useState<Id>(defaultProjectId);
  const [title, setTitle] = useState(initialDraft?.domain ?? activeTab.hostname ?? '');
  const [domain, setDomain] = useState(initialDraft?.domain ?? activeTab.hostname ?? '');
  const [url, setUrl] = useState(initialDraft?.origin ?? extractSafeTabOrigin(activeTab.url) ?? '');
  const [username, setUsername] = useState(initialDraft?.username ?? '');
  const [password, setPassword] = useState(initialDraft?.password ?? '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!initialDraft) return;
    const remaining = initialDraft.expiresAt - Date.now();
    if (remaining <= 0) {
      setPassword('');
      onCancel();
      return;
    }
    const timer = setTimeout(() => {
      setPassword('');
      onCancel();
    }, remaining);
    return () => clearTimeout(timer);
  }, [initialDraft, onCancel]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setPending(true);
    try {
      const normalizedUrl = url.trim() ? validateSecretUrl(url) : undefined;
      const input: CreateSecretInput = {
        projectId,
        title: title.trim(),
        ...(normalizedUrl ? { url: normalizedUrl } : {}),
        ...(domain.trim() ? { domain: domain.trim().toLowerCase() } : {}),
        ...(username.trim() ? { username: username.trim() } : {}),
        payload: { password },
      };
      const created = await transport.send<SecretSummary>({
        type: 'CREATE_SECRET',
        input,
        ...(profileId ? { profileId } : {}),
        ...(initialDraft
          ? {
            pendingSaveId: initialDraft.id,
            ...(typeof activeTab.tabId === 'number' ? { pendingSaveTabId: activeTab.tabId } : {}),
            pendingSaveOrigin: initialDraft.origin,
          }
          : {}),
      });
      setPassword('');
      onSaved(created);
    } catch (caught) {
      if (caught instanceof Error && caught.message === 'INVALID_SECRET_URL') {
        setError(formatPopupError(new PopupError('INVALID_SECRET_URL')));
      } else {
        setError(formatPopupError(caught));
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <form aria-label="Quick save secret" onSubmit={(e) => void submit(e)} className="pws-form">
      <h3>Quick save</h3>
      {error ? <p role="alert" className="pws-alert">{error}</p> : null}
      <label className="pws-field">
        <span>Project</span>
        <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}{project.isPersonal ? ' (Personal)' : ''}
            </option>
          ))}
        </select>
      </label>
      <label className="pws-field">
        <span>Title</span>
        <input required value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label className="pws-field">
        <span>Domain</span>
        <input value={domain} onChange={(e) => setDomain(e.target.value)} />
      </label>
      <label className="pws-field">
        <span>URL</span>
        <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} />
      </label>
      <label className="pws-field">
        <span>Username</span>
        <input autoComplete="off" value={username} onChange={(e) => setUsername(e.target.value)} />
      </label>
      <label className="pws-field">
        <span>Password</span>
        <input type="password" required autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <div className="pws-row">
        <button type="submit" disabled={pending || !projectId} className="pws-btn pws-btn--primary">Save secret</button>
        <button type="button" onClick={onCancel} className="pws-btn">Cancel</button>
      </div>
    </form>
  );
}
