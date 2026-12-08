import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { CreateSecretInput, Id, PendingSaveSummary, Project, SecretSummary } from '../shared/types.js';
import { extractSafeTabOrigin, validateSecretUrl } from '../shared/url.js';
import type { ManualDraft } from '../shared/manual-draft.js';
import { formatPopupError, PopupError } from './messenger.js';
import type { ActiveTabInfo, PopupTransport } from './messenger.js';
import { PasswordInput } from './PasswordInput.js';

interface QuickSaveFormProps {
  manualDraft: ManualDraft | null;
  onDraftChange: (draft: ManualDraft) => Promise<void> | undefined;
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
  transport, profileId, projects, defaultProjectId, activeTab, initialDraft, manualDraft, onDraftChange, onSaved, onCancel,
}: QuickSaveFormProps) {
  const [sourceTabId] = useState(activeTab.tabId);
  const [fields, setFields] = useState<ManualDraft>(() => (!initialDraft && manualDraft) || {
    projectId: defaultProjectId, title: initialDraft?.domain ?? '', domain: initialDraft?.domain ?? '',
    url: initialDraft?.origin ?? '', username: initialDraft?.username ?? '', password: initialDraft?.password ?? '',
  });
  const latest = useRef(fields);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const { projectId, title, domain, url, username, password } = fields;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const update = (change: Partial<ManualDraft>) => {
    const next = { ...latest.current, ...change };
    latest.current = next;
    setFields(next);
    if (!initialDraft) void onDraftChange(next)?.catch(() => setError('Could not keep the draft.'));
  };
  const fillFromSite = async () => {
    try {
      const tab = await transport.getActiveTab();
      if (!mounted.current) return;
      const origin = extractSafeTabOrigin(tab.url);
      if (!origin) throw new Error('Site details are unavailable for this tab.');
      const host = new URL(origin).hostname;
      update({ domain: host, url: origin, title: tab.title?.trim() || host });
      setError(null);
    } catch (caught) {
      setError(formatPopupError(caught));
    }
  };

  useEffect(() => {
    if (!initialDraft) return;
    const remaining = initialDraft.expiresAt - Date.now();
    if (remaining <= 0) {
      onCancel();
      return;
    }
    const timer = setTimeout(() => {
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
            ...(typeof sourceTabId === 'number' ? { pendingSaveTabId: sourceTabId } : {}),
            pendingSaveOrigin: initialDraft.origin,
          }
          : {}),
      });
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
    <form aria-label="Add secret" onSubmit={(e) => void submit(e)} className="pws-form">
      <h3>Add</h3>
      {error ? <p role="alert" className="pws-alert">{error}</p> : null}
      <label className="pws-field">
        <span>Project</span>
        <select value={projectId} onChange={(e) => update({ projectId: e.target.value })}>
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}{project.isPersonal ? ' (Personal)' : ''}
            </option>
          ))}
        </select>
      </label>
      <label className="pws-field">
        <span>Title</span>
        <input required value={title} onChange={(e) => update({ title: e.target.value })} />
      </label>
      <label className="pws-field">
        <span>Username</span>
        <input autoComplete="off" value={username} onChange={(e) => update({ username: e.target.value })} />
      </label>
      <label className="pws-field">
        <span>Password</span>
        <PasswordInput required autoComplete="new-password" value={password} onChange={(e) => update({ password: e.target.value })} />
      </label>
      <fieldset className="pws-form">
        <legend>Website (optional)</legend>
        {!initialDraft && <button type="button" className="pws-btn" onClick={() => void fillFromSite()}>Fill from site</button>}
        <label className="pws-field">
          <span>Domain</span>
          <input value={domain} onChange={(e) => update({ domain: e.target.value })} />
        </label>
        <label className="pws-field">
          <span>URL</span>
          <input type="url" placeholder="https://example.com" value={url} onChange={(e) => update({ url: e.target.value })} />
        </label>
      </fieldset>
      <div className="pws-row">
        <button type="submit" disabled={pending || !projectId} className="pws-btn pws-btn--primary">Save secret</button>
        <button type="button" onClick={onCancel} className="pws-btn">Cancel</button>
      </div>
    </form>
  );
}
