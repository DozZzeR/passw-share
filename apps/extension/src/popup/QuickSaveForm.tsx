import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { CreateSecretInput, Id, PendingSaveSummary, Project, SecretSummary } from '../shared/types.js';
import { extractLoginPageUrl, loginDomainOf, validateSecretUrl } from '../shared/url.js';
import type { ManualDraft } from '../shared/manual-draft.js';
import { formatPopupError, PopupError } from './messenger.js';
import type { ActiveTabInfo, PopupTransport } from './messenger.js';
import { projectLabel } from '../../../shared/projects.mjs';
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
  const hasPersonal = projects.some((p) => p.isPersonal);
  const safeDefaultProjectId = projects.some((p) => p.id === defaultProjectId && p.isPersonal)
    ? defaultProjectId
    : (projects.find((p) => p.isPersonal)?.id ?? (hasPersonal ? defaultProjectId : ''));
  const [fields, setFields] = useState<ManualDraft>(() => (!initialDraft && manualDraft) || {
    projectId: safeDefaultProjectId,
    title: initialDraft?.domain ?? '', domain: initialDraft?.domain ?? '',
    url: initialDraft?.origin ?? '', username: initialDraft?.username ?? '', password: initialDraft?.password ?? '',
    notes: '',
  });
  const latest = useRef(fields);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const { projectId, title, url, username, password, notes = '' } = fields;
  // Not a field of its own: autofill matches the hostname of the login page.
  const domain = loginDomainOf(url);
  const selectedProject = projects.find((p) => p.id === projectId);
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
      const loginPage = extractLoginPageUrl(tab.url);
      if (!loginPage) throw new Error('Site details are unavailable for this tab.');
      const host = new URL(loginPage).hostname;
      update({ domain: host, url: loginPage, title: tab.title?.trim() || host });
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
        ...(domain ? { domain } : {}),
        ...(username.trim() ? { username: username.trim() } : {}),
        payload: { password, ...(notes.trim() ? { notes } : {}) },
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
          {!hasPersonal && <option value="">Choose a team project…</option>}
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {projectLabel(project)}
            </option>
          ))}
        </select>
      </label>
      {selectedProject && !selectedProject.isPersonal ? (
        <p role="status" className="pws-hint">Shared team project — visible to members with access.</p>
      ) : null}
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
      <label className="pws-field">
        <span>Notes (encrypted, optional)</span>
        <textarea rows={3} value={notes} placeholder="Rotation steps, recovery email, 2FA notes (encrypted)" onChange={(e) => update({ notes: e.target.value })} />
      </label>
      <fieldset className="pws-form">
        <legend>Website (optional)</legend>
        {!initialDraft && <button type="button" className="pws-btn" onClick={() => void fillFromSite()}>Fill from site</button>}
        <label className="pws-field">
          <span>Login page</span>
          <input type="url" placeholder="https://example.com/login" value={url}
            onChange={(e) => update({ url: e.target.value, domain: loginDomainOf(e.target.value) ?? '' })} />
        </label>
        <p className="pws-field__hint">{domain ? `Autofill on ${domain}` : 'No login page: no autofill on sites'}</p>
      </fieldset>
      <div className="pws-row">
        <button type="submit" disabled={pending || !projectId} className="pws-btn pws-btn--primary">Save secret</button>
        <button type="button" onClick={onCancel} className="pws-btn">Cancel</button>
      </div>
    </form>
  );
}
