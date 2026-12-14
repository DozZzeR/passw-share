import { BackupPanel } from '../../../shared/BackupPanel.jsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AUTO_HIDE_MS, CLIPBOARD_CLEAR_MS } from '../shared/types.js';
import type { Category, Id, PendingSaveSummary, Project, SecretPayload, SecretSummary } from '../shared/types.js';
import { formatPopupError, PopupError } from './messenger.js';
import type { ActiveTabInfo, PopupTransport } from './messenger.js';
import { QuickSaveForm } from './QuickSaveForm.js';
import { EditSecretForm } from './EditSecretForm.js';
import { Icon } from './Icon.js';
import { groupEntries, PersonalFolders } from './PersonalFolders.js';
import { usePersonalLayout } from './usePersonalLayout.js';
import { manualDraftKey } from '../shared/manual-draft.js';
import type { ManualDraft } from '../shared/manual-draft.js';

export const SHARED_PROJECT_ID = '__shared__';

interface VaultPopupProps {
  server: string;
  userId: Id;
  transport: PopupTransport;
  profileId?: Id;
  activeTab: ActiveTabInfo;
  onUnauthorized: () => void;
  onSettingsChanged?: () => void;
}

export function VaultPopup({ transport, profileId, server, userId, activeTab, onUnauthorized, onSettingsChanged }: VaultPopupProps) {
  const preferences = usePersonalLayout(transport, server, userId, profileId);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<Id>('');
  const [categories, setCategories] = useState<Category[]>([]);
  const [categoryId, setCategoryId] = useState<Id>('');
  const [query, setQuery] = useState(activeTab.hostname ?? '');
  const [secrets, setSecrets] = useState<SecretSummary[]>([]);
  const [revealed, setRevealed] = useState<{ secret: SecretSummary; payload: SecretPayload; editing: boolean } | null>(null);
  const [listRevision, setListRevision] = useState(0);
  const [copied, setCopied] = useState<{ id: Id; field: 'username' | 'password' } | null>(null);
  const [showQuickSave, setShowQuickSave] = useState(false);
  const [pendingSave, setPendingSave] = useState<PendingSaveSummary | null>(null);
  const [quickSaveDraft, setQuickSaveDraft] = useState<PendingSaveSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [backupRights, setBackupRights] = useState<{ id: Id; export: boolean; import: boolean } | null>(null);
  const personalSelected = projects.some(p => p.id === projectId && p.isPersonal);
  // Ask the server what backup actions it allows here, like the web app, instead of assuming import works.
  useEffect(() => {
    if (!personalSelected) return;
    let current = true;
    void transport.send<{ export: boolean; import: boolean }>({
      type: 'GET_BACKUP_RIGHTS', projectId, ...(profileId ? { profileId } : {}),
    }).then((rights) => { if (current) setBackupRights({ id: projectId, ...rights }); },
      () => { if (current) setBackupRights(null); });
    return () => { current = false; };
  }, [transport, profileId, projectId, personalSelected]);
  const draftKey = manualDraftKey(profileId ?? 'default', userId, activeTab.windowId);
  const draftStorage = typeof chrome === 'undefined' ? undefined : chrome.storage?.session;
  const [restored, setRestored] = useState<ManualDraft | null>(null);
  const [ready, setReady] = useState(!draftStorage);
  useEffect(() => {
    if (!draftStorage) return;
    let current = true;
    void draftStorage.get(draftKey).then((values) => {
      if (!current) return;
      const saved = values[draftKey] as ManualDraft | undefined;
      if (saved) {
        setRestored(saved);
        setShowQuickSave(true);
      }
      setReady(true);
    }).catch(() => { if (current) { setReady(true); setError('Could not restore the draft.'); } });
    return () => { current = false; };
  }, [draftStorage, draftKey]);

  const discardManual = () => {
    setRestored(null);
    void draftStorage?.remove(draftKey).catch(() => setError('Could not clear the draft.'));
  };

  const revealTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const revealGen = useRef(0);
  const listGen = useRef(0);

  const hideReveal = useCallback(() => {
    revealGen.current += 1;
    if (revealTimer.current !== null) clearTimeout(revealTimer.current);
    revealTimer.current = null;
    setRevealed(null);
  }, []);

  const handleError = useCallback((caught: unknown) => {
    if (caught instanceof PopupError && caught.status === 401) {
      hideReveal();
      onUnauthorized();
      return;
    }
    setError(formatPopupError(caught));
  }, [hideReveal, onUnauthorized]);

  useEffect(() => () => hideReveal(), [hideReveal]);

  useEffect(() => {
    setPendingSave(null);
  }, [activeTab.tabId, activeTab.url]);

  useEffect(() => {
    if (typeof activeTab.tabId !== 'number') return;
    let active = true;
    transport.send<PendingSaveSummary | null>({
      type: 'GET_PENDING_SAVE',
      tabId: activeTab.tabId,
      ...(activeTab.url ? { origin: activeTab.url } : {}),
    }).then(
      (draft) => {
        if (active) setPendingSave(draft);
      },
      () => { if (active) setPendingSave(null); },
    );
    return () => {
      active = false;
    };
  }, [transport, activeTab]);

  useEffect(() => {
    if (!pendingSave) return;
    const remaining = pendingSave.expiresAt - Date.now();
    if (remaining <= 0) {
      setPendingSave(null);
      return;
    }
    const timer = setTimeout(() => setPendingSave(null), remaining);
    return () => clearTimeout(timer);
  }, [pendingSave]);

  const discardPendingSave = async (neverForDomain: boolean) => {
    if (!pendingSave) return;
    const target = pendingSave;
    setPendingSave(null);
    await transport.send({
      type: 'DISCARD_PENDING_SAVE',
      pendingSaveId: target.id,
      ...(neverForDomain ? { neverForDomain: true, domain: target.domain } : {}),
    }).catch(() => undefined);
    if (neverForDomain) onSettingsChanged?.();
  };

  useEffect(() => {
    let active = true;
    transport.send<Project[]>({ type: 'LIST_PROJECTS', ...(profileId ? { profileId } : {}) }).then(
      (list) => {
        if (!active) return;
        setProjects(list);
        const personal = list.find((p) => p.isPersonal) ?? list[0];
        if (personal) setProjectId((current) => current || personal.id);
      },
      (caught: unknown) => {
        if (active) handleError(caught);
      },
    );
    return () => {
      active = false;
    };
  }, [transport, profileId, handleError]);

  useEffect(() => {
    const ticket = ++listGen.current;
    hideReveal();
    setCategories([]);
    setCategoryId('');
    setSecrets([]);
    if (!projectId) return;

    if (projectId === SHARED_PROJECT_ID) {
      transport.send<SecretSummary[]>({ type: 'LIST_SECRETS', ...(profileId ? { profileId } : {}) }).then(
        (list) => {
          if (ticket === listGen.current) setSecrets(list);
        },
        (caught: unknown) => {
          if (ticket === listGen.current) handleError(caught);
        },
      );
      return;
    }

    Promise.allSettled([
      transport.send<SecretSummary[]>({ type: 'LIST_SECRETS', projectId, ...(profileId ? { profileId } : {}) }),
      transport.send<Category[]>({ type: 'LIST_CATEGORIES', projectId, ...(profileId ? { profileId } : {}) }),
    ]).then(([secRes, catRes]) => {
      if (ticket !== listGen.current) return;
      if (secRes.status === 'fulfilled') setSecrets(secRes.value);
      else handleError(secRes.reason);
      if (catRes.status === 'fulfilled') setCategories(catRes.value);
    }, () => undefined);
  }, [projectId, profileId, transport, hideReveal, handleError, listRevision]);

  const scheduleHide = () => {
    if (revealTimer.current !== null) clearTimeout(revealTimer.current);
    revealTimer.current = setTimeout(hideReveal, AUTO_HIDE_MS);
  };

  const handleReveal = async (secret: SecretSummary) => {
    hideReveal();
    const mine = revealGen.current;
    setError(null);
    try {
      const payload = await transport.send<SecretPayload>({
        type: 'REVEAL_SECRET',
        secretId: secret.id,
        ...(profileId ? { profileId } : {}),
      });
      if (mine !== revealGen.current) return;
      setRevealed({ secret, payload, editing: false });
      scheduleHide();
    } catch (caught) {
      if (mine === revealGen.current) handleError(caught);
    }
  };

  const handleCopy = async (secretId: Id, password: string) => {
    try {
      await navigator.clipboard.writeText(password);
      setCopied({ id: secretId, field: 'password' });
      // Delegate the 45 s clear to background so it survives closing the popup.
      await transport.send({ type: 'SCHEDULE_CLIPBOARD_CLEAR', expectedValue: password, delayMs: CLIPBOARD_CLEAR_MS });
    } catch (caught) {
      handleError(caught);
    }
  };

  /** The username is not secret: copied as is, with no scheduled clear. */
  const handleCopyUsername = async (secretId: Id, username: string) => {
    try {
      await navigator.clipboard.writeText(username);
      setCopied({ id: secretId, field: 'username' });
    } catch (caught) {
      handleError(caught);
    }
  };

  const knownProjectIds = useMemo(() => new Set(projects.map((p) => p.id)), [projects]);
  const normalizedQuery = query.trim().toLowerCase();
  const personal = projects.some((project) => project.id === projectId && project.isPersonal && project.createdBy === userId);
  const layout = personal ? preferences.layout : null;
  const visibleSecrets = secrets.filter((item) => {
    if (projectId === SHARED_PROJECT_ID && knownProjectIds.has(item.projectId)) return false;
    if (categoryId && item.categoryId !== categoryId) return false;
    if (!normalizedQuery) return true;
    return item.title.toLowerCase().includes(normalizedQuery) ||
      (item.domain ?? '').toLowerCase().includes(normalizedQuery) ||
      (item.username ?? '').toLowerCase().includes(normalizedQuery);
  });

  if (showQuickSave) {
    const personal = projects.find((p) => p.isPersonal) ?? projects[0];
    return (
      <QuickSaveForm
        transport={transport}
        {...(profileId ? { profileId } : {})}
        projects={projects}
        defaultProjectId={(projectId && projectId !== SHARED_PROJECT_ID ? projectId : '') || personal?.id || ''}
        activeTab={activeTab}
        initialDraft={quickSaveDraft}
        manualDraft={restored}
        onDraftChange={(draft) => draftStorage?.set({ [draftKey]: draft })}
        onSaved={(created) => {
          if (!quickSaveDraft) discardManual();
          setShowQuickSave(false);
          if (quickSaveDraft && pendingSave?.id === quickSaveDraft.id) setPendingSave(null);
          setQuickSaveDraft(null);
          if (created.projectId === projectId) setSecrets((list) => [...list, created]);
          else setProjectId(created.projectId);
        }}
        onCancel={() => {
          if (!quickSaveDraft) discardManual();
          setShowQuickSave(false);
          setQuickSaveDraft(null);
        }}
      />
    );
  }

  return (
    <section aria-label="Extension vault" className="pws-vault">
      {error ? <p role="alert" className="pws-alert">{error}</p> : null}
      {personalSelected && backupRights && backupRights.id === projectId && (backupRights.export || backupRights.import) &&
        <BackupPanel key={projectId} allowExport={backupRights.export} allowImport={backupRights.import}
        run={(action, body) => transport.send({ type: 'VAULT_BACKUP', action, profileId, projectId, ...body })}
        onRestore={() => { preferences.retry(); setListRevision(n => n + 1); }} />}
      {pendingSave ? (
        <div role="status" className="pws-banner">
          <div>
            Save new login for <strong>{pendingSave.domain}</strong>
            {pendingSave.username ? ` (${pendingSave.username})` : ''}?
          </div>
          <div className="pws-row" style={{ marginTop: '6px' }}>
            <button
              type="button"
              className="pws-btn pws-btn--primary"
              onClick={() => {
                setQuickSaveDraft(pendingSave);
                setShowQuickSave(true);
              }}
            >
              Save…
            </button>
            <button type="button" className="pws-btn" onClick={() => void discardPendingSave(false)}>
              Dismiss
            </button>
            <button type="button" className="pws-btn" onClick={() => void discardPendingSave(true)}>
              Never for this site
            </button>
          </div>
        </div>
      ) : null}
      <div className="pws-controls">
        <label className="pws-field">
          <span>Project</span>
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}{project.isPersonal ? ' (Personal)' : ''}
              </option>
            ))}
            <option value={SHARED_PROJECT_ID}>Shared with me</option>
          </select>
        </label>
        {categories.length > 0 ? (
          <label className="pws-field">
            <span>Category</span>
            <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              <option value="">All categories</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>{cat.name}</option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="pws-field">
          <span>Search</span>
          <input
            placeholder="Title, domain or username"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div className="pws-row">
          {activeTab.hostname ? (
            <button type="button" className="pws-btn" onClick={() => setQuery(activeTab.hostname ?? '')}>
              This site ({activeTab.hostname})
            </button>
          ) : null}
          <button type="button" disabled={!ready || !projects.length} className="pws-btn pws-btn--primary" onClick={() => setShowQuickSave(true)}>
            Add
          </button>
        </div>
      </div>

      {layout && <PersonalFolders layout={layout} ready={preferences.ready} save={preferences.save} />}
      {personal && preferences.error && <p role="status">{preferences.error} <button type="button" onClick={preferences.retry}>Refresh layout</button></p>}
      {visibleSecrets.length === 0 ? (
        <p className="pws-hint">No matching secrets.</p>
      ) : (
        groupEntries(visibleSecrets, layout).filter((group) => group.items.length).map((group) => <div key={group.id}>
          {layout && <h3>{group.name}</h3>}
          <ul className="pws-list">
          {group.items.map((secret) => {
            const isRevealed = revealed?.secret.id === secret.id;
            return (
              <li key={secret.id} data-testid={`ext-secret-${secret.id}`} className="pws-item">
                <div className="pws-item__head">
                  <strong>{secret.title}</strong>
                  {secret.domain ? <span className="pws-meta"> · {secret.domain}</span> : null}
                  {secret.knownBy?.length ? <div className="pws-meta">Has access ({secret.knownBy.length}): {secret.knownBy.map((u) => u.name).join(', ')}</div> : null}
                </div>
                <div className="pws-item__actions">
                  {isRevealed && !revealed.editing ? (
                    <button type="button" className="pws-btn pws-btn--icon" aria-label="Edit" title="Edit" onClick={() => {
                      setRevealed({ ...revealed, editing: true });
                      scheduleHide();
                    }}>
                      <Icon name="pencil" />
                    </button>
                  ) : null}
                  {isRevealed ? (
                    <button type="button" className="pws-btn pws-btn--icon" aria-label="Hide" title="Hide" onClick={hideReveal}>
                      <Icon name="eyeOff" />
                    </button>
                  ) : (
                    <button type="button" className="pws-btn pws-btn--icon" aria-label="Reveal" title="Reveal"
                      onClick={() => void handleReveal(secret)}>
                      <Icon name="eye" />
                    </button>
                  )}
                </div>
                {secret.username ? (
                  <button type="button" className="pws-copy" aria-label="Copy username" title="Copy username"
                    onClick={() => void handleCopyUsername(secret.id, secret.username!)}>
                    <Icon name="copy" />
                    <span className="pws-copy__value">{secret.username}</span>
                    {copied?.id === secret.id && copied.field === 'username' ? <span className="pws-copy__note" role="status">Copied</span> : null}
                  </button>
                ) : null}
                {layout && layout.folders.length > 0 && <label className="pws-field">Folder
                  <select disabled={!preferences.ready} value={group.id} onChange={(e) => {
                    const target = e.target.value;
                    void preferences.save({ ...layout, folders: layout.folders.map((f) => ({
                      ...f, entries: f.id === target ? [...f.entries, secret.id] : f.entries.filter((id) => id !== secret.id),
                    })) });
                  }}>
                    <option value="">Unfiled</option>
                    {layout.folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                  </select>
                </label>}
                {isRevealed && revealed.editing ? (
                  <EditSecretForm secret={revealed.secret} payload={revealed.payload}
                    onActivity={scheduleHide} cancel={hideReveal}
                    reload={() => setListRevision((revision) => revision + 1)}
                    save={async (input) => {
                      const ticket = revealGen.current;
                      const updated = await transport.send<SecretSummary>({
                        type: 'UPDATE_SECRET', secretId: secret.id, input, ...(profileId ? { profileId } : {}),
                      });
                      setSecrets((list) => list.map((item) =>
                        item.id === updated.id && item.version < updated.version ? updated : item));
                      if (ticket === revealGen.current) hideReveal();
                    }}
                  />
                ) : isRevealed ? (
                  <>
                    <button type="button" className="pws-copy" aria-label="Copy password" title="Copy password"
                      onClick={() => void handleCopy(secret.id, revealed.payload.password)}>
                      <Icon name="copy" />
                      <code className="pws-copy__value" data-testid="ext-revealed-password">{revealed.payload.password}</code>
                      {copied?.id === secret.id && copied.field === 'password'
                        ? <span className="pws-copy__note" role="status">Copied · clear requested</span> : null}
                    </button>
                    {revealed.payload.notes ? <div className="pws-item__notes pws-meta">{revealed.payload.notes}</div> : null}
                  </>
                ) : null}
              </li>
            );
          })}
          </ul>
        </div>)
      )}
    </section>
  );
}
