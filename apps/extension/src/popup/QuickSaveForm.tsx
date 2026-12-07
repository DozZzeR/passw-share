import { useState } from 'react';
import type { FormEvent } from 'react';
import type { CreateSecretInput, Id, Project, SecretSummary } from '../shared/types.js';
import { extractSafeTabOrigin, normalizeDomain, validateSecretUrl } from '../shared/url.js';
import { formatPopupError, PopupError } from './messenger.js';
import type { ActiveTabInfo, PopupTransport } from './messenger.js';
import { PasswordInput } from './PasswordInput.js';

interface QuickSaveFormProps {
  transport: PopupTransport;
  profileId?: Id;
  projects: readonly Project[];
  defaultProjectId: Id;
  activeTab: ActiveTabInfo;
  onSaved: (secret: SecretSummary) => void;
  onCancel: () => void;
}

/**
 * Quick-save form for storing a new credential into the personal vault or any writable project.
 * Preserves all typed values on error (e.g., 403 on a read-only project) so the user can switch
 * projects and retry without re-entering the credential.
 */
export function QuickSaveForm({
  transport, profileId, projects, defaultProjectId, activeTab, onSaved, onCancel,
}: QuickSaveFormProps) {
  const [projectId, setProjectId] = useState<Id>(defaultProjectId);
  const [title, setTitle] = useState(activeTab.hostname ?? '');
  const [domain, setDomain] = useState(activeTab.hostname ? normalizeDomain(activeTab.hostname) : '');
  const [url, setUrl] = useState(extractSafeTabOrigin(activeTab.url) ?? '');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
        ...(normalizeDomain(domain) ? { domain: normalizeDomain(domain) } : {}),
        ...(username.trim() ? { username: username.trim() } : {}),
        payload: { password },
      };
      const created = await transport.send<SecretSummary>({
        type: 'CREATE_SECRET',
        input,
        ...(profileId ? { profileId } : {}),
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
        <PasswordInput required autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <div className="pws-row">
        <button type="submit" disabled={pending || !projectId} className="pws-btn pws-btn--primary">Save secret</button>
        <button type="button" onClick={onCancel} className="pws-btn">Cancel</button>
      </div>
    </form>
  );
}
