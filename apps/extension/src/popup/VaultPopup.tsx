import { BackupPanel } from '../../../shared/BackupPanel.jsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AUTO_HIDE_MS, CLIPBOARD_CLEAR_MS } from '../shared/types.js';
import type { Category, Id, PendingSaveSummary, Project, SecretPayload, SecretSummary } from '../shared/types.js';
import { formatPopupError, PopupError } from './messenger.js';
import type { ActiveTabInfo, PopupTransport } from './messenger.js';
import { QuickSaveForm } from './QuickSaveForm.js';
import { EditSecretForm } from './EditSecretForm.js';
import { Icon } from './Icon.js';
import { GroupTools, GroupTree } from '../../../shared/GroupTree.jsx';
import { SharedIcon } from '../../../shared/icons.jsx';
import { projectLabel, projectSummary } from '../../../shared/projects.mjs';
import { useCollapsedGroups, usePersonalLayout } from './usePersonalLayout.js';
import { manualDraftKey } from '../shared/manual-draft.js';
import { openableUrl } from '../shared/url.js';
import type { ManualDraft } from '../shared/manual-draft.js';

export const SHARED_PROJECT_ID = '__shared__';

type CardView = 'secret' | 'details' | 'edit';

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
  const groups = useCollapsedGroups(server, userId, profileId);
  const [editingGroups, setEditingGroups] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<Id>('');
  const [categories, setCategories] = useState<Category[]>([]);
  const [categoryId, setCategoryId] = useState<Id>('');
  const [query, setQuery] = useState('');
  const [secrets, setSecrets] = useState<SecretSummary[]>([]);
  /** One card at a time is open: `secret` shows login and password, `details` every filled field, `edit` the form. */
  const [revealed, setRevealed] = useState<{ secret: SecretSummary; payload: SecretPayload; view: CardView } | null>(null);
  const [listRevision, setListRevision] = useState(0);
  const [copied, setCopied] = useState<{ id: Id; field: 'url' | 'username' | 'password' } | null>(null);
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
      setRevealed({ secret, payload, view: 'secret' });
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

  /** The username and login page are not secret: copied as is, with no scheduled clear. */
  const handleCopyPlain = async (secretId: Id, field: 'url' | 'username', value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied({ id: secretId, field });
      scheduleHide();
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

  const backupSlot = (
    <>
      {personalSelected && backupRights && backupRights.id === projectId && (backupRights.export || backupRights.import) &&
        <BackupPanel key={projectId} allowExport={backupRights.export} allowImport={backupRights.import}
        run={(action, body) => transport.send({ type: 'VAULT_BACKUP', action, profileId, projectId, ...body })}
        onRestore={() => { preferences.retry(); setListRevision(n => n + 1); }} />}
    </>
  );

  return (
    <section aria-label="Extension vault" className="pws-vault">
      {error ? <p role="alert" className="pws-alert">{error}</p> : null}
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
      {(() => {
        const current = projects.find((p) => p.id === projectId);
        const description = projectId === SHARED_PROJECT_ID ? 'Entries shared with you directly.'
          : current ? projectSummary(current) : '';
        const count = secrets.length;
        return (
          <section className="pws-vault-card" aria-label="Current project">
            <div className="pws-vault-card__switch">
              <span>Project</span>
              <select aria-label="Project" className="pws-input pws-input--ghost" value={projectId} onChange={(e) => { setEditingGroups(false); setProjectId(e.target.value); }}>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {projectLabel(project)}
                  </option>
                ))}
                <option value={SHARED_PROJECT_ID}>Shared with me</option>
              </select>
            </div>
            <div className="pws-vault-card__info">
              <h2>{projectId === SHARED_PROJECT_ID ? 'Shared with me' : current ? projectLabel(current) : 'Project'}</h2>
              <p>{description}</p>
              <p className="pws-vault-card__count">{count} {count === 1 ? 'entry' : 'entries'}</p>
            </div>
            <button type="button" disabled={!ready || !projects.length} className="pws-btn pws-btn--primary pws-btn--wide pws-vault-card__add"
              onClick={() => setShowQuickSave(true)}>
              <SharedIcon name="plus" />Add password
            </button>
          </section>
        );
      })()}

      <div className="pws-filter">
        <div className="pws-filter__row">
          <div className="pws-control">
            <input
              aria-label="Search"
              type="search"
              placeholder="Title, domain or username"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query ? (
              <button type="button" className="pws-control__chip" onClick={() => setQuery('')} title="Clear search">Clear</button>
            ) : activeTab.hostname ? (
              <button type="button" className="pws-control__chip" onClick={() => setQuery(activeTab.hostname ?? '')}
                title={`Show entries for ${activeTab.hostname}`}>Fill site</button>
            ) : null}
          </div>
          {layout ? <GroupTools layout={layout} ready={preferences.ready} save={preferences.save}
            editing={editingGroups} onEditingChange={setEditingGroups} /> : null}
        </div>
        {categories.length > 0 ? (
          <select aria-label="Category" className="pws-input" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">All categories</option>
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>{cat.name}</option>
            ))}
          </select>
        ) : null}
      </div>

      {personal && preferences.error && <p role="status" className="pws-alert">{preferences.error} <button type="button" className="pws-btn" onClick={preferences.retry}>Refresh layout</button></p>}
      {visibleSecrets.length === 0 && !(layout && (editingGroups || layout.folders.length)) ? (
        <p className="pws-hint">No matching secrets.</p>
      ) : layout ? (
        <GroupTree items={visibleSecrets} layout={layout} ready={preferences.ready} save={preferences.save}
          editing={editingGroups} onEditingChange={setEditingGroups}
          collapsed={groups.collapsed} onToggle={groups.toggle} filtering={Boolean(normalizedQuery)}
          newId={() => crypto.randomUUID()} renderEntry={(secret) => renderCard(secret)} />
      ) : (
        <ul className="pws-list">{visibleSecrets.map((secret) => renderCard(secret))}</ul>
      )}
      {backupSlot}
    </section>
  );

  function renderCard(secret: SecretSummary) {
            const open = revealed?.secret.id === secret.id ? revealed : null;
            // While a card is open its freshest summary is the one saved from the edit form.
            const shown = open?.secret ?? secret;
            const loginUrl = open?.payload.url;
            const loginPage = openableUrl(loginUrl);
            const copyRow = (field: 'url' | 'username', label: string, value: string) => (
              <button type="button" className="pws-copy" aria-label={`Copy ${label.toLowerCase()}`} title={`Copy ${label.toLowerCase()}`}
                onClick={() => void handleCopyPlain(secret.id, field, value)}>
                <Icon name="copy" />
                <span className="pws-copy__value">{value}</span>
                {copied?.id === secret.id && copied.field === field ? <span className="pws-copy__note" role="status">Copied</span> : null}
              </button>
            );
            const passwordRow = open ? (
              <button type="button" className="pws-copy" aria-label="Copy password" title="Copy password"
                onClick={() => void handleCopy(secret.id, open.payload.password)}>
                <Icon name="copy" />
                <code className="pws-copy__value" data-testid="ext-revealed-password">{open.payload.password}</code>
                {copied?.id === secret.id && copied.field === 'password'
                  ? <span className="pws-copy__note" role="status">Copied · clear requested</span> : null}
              </button>
            ) : null;
            const customFields = open ? Object.entries(open.payload.fields ?? {}).filter(([, value]) => value) : [];
            return (
              <li key={secret.id} data-testid={`ext-secret-${secret.id}`} className="pws-item">
                <div className="pws-item__head">
                  <span className="pws-fav" aria-hidden="true">{(shown.title.trim()[0] ?? '?').toUpperCase()}</span>
                  <strong>{shown.title}</strong>
                  {shown.domain ? <div className="pws-meta">{shown.domain}</div> : null}
                  {shown.knownBy?.length ? <div className="pws-meta">Has access ({shown.knownBy.length}): {shown.knownBy.map((u) => u.name).join(', ')}</div> : null}
                </div>
                <div className="pws-item__actions">
                  {loginPage ? (
                    <a className="pws-btn pws-btn--icon" href={loginPage} target="_blank" rel="noopener noreferrer"
                      aria-label="Open login page" title={loginPage}>
                      <Icon name="external" />
                    </a>
                  ) : null}
                  {open?.view === 'secret' ? (
                    <button type="button" className="pws-btn pws-btn--icon" aria-label="Details" title="Details" onClick={() => {
                      setRevealed({ ...open, view: 'details' });
                      scheduleHide();
                    }}>
                      <Icon name="info" />
                    </button>
                  ) : null}
                  {open?.view === 'details' ? (
                    <button type="button" className="pws-btn pws-btn--icon" aria-label="Edit" title="Edit" onClick={() => {
                      setRevealed({ ...open, view: 'edit' });
                      scheduleHide();
                    }}>
                      <Icon name="pencil" />
                    </button>
                  ) : null}
                  {open ? (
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
                {open?.view === 'secret' ? (
                  <>
                    {shown.username ? copyRow('username', 'Username', shown.username) : null}
                    {passwordRow}
                  </>
                ) : null}
                {open?.view === 'details' ? (
                  <dl className="pws-details" aria-label="Details">
                    {loginUrl ? <div><dt>Login page</dt><dd>{copyRow('url', 'Login page', loginUrl)}</dd></div> : null}
                    {shown.username ? <div><dt>Username</dt><dd>{copyRow('username', 'Username', shown.username)}</dd></div> : null}
                    <div><dt>Password</dt><dd>{passwordRow}</dd></div>
                    {open.payload.notes ? <div><dt>Notes</dt><dd className="pws-item__notes">{open.payload.notes}</dd></div> : null}
                    {customFields.map(([name, value]) => <div key={name}><dt>{name}</dt><dd className="pws-item__notes">{value}</dd></div>)}
                  </dl>
                ) : null}
                {open?.view === 'edit' ? (
                  <EditSecretForm secret={open.secret} payload={open.payload}
                    onActivity={scheduleHide} cancel={() => setRevealed({ ...open, view: 'details' })}
                    reload={() => setListRevision((revision) => revision + 1)}
                    save={async (input) => {
                      const ticket = revealGen.current;
                      const updated = await transport.send<SecretSummary>({
                        type: 'UPDATE_SECRET', secretId: secret.id, input, ...(profileId ? { profileId } : {}),
                      });
                      setSecrets((list) => list.map((item) =>
                        item.id === updated.id && item.version < updated.version ? updated : item));
                      // Back to the details of what was just saved, not to the closed card.
                      if (ticket === revealGen.current) {
                        setRevealed({ secret: updated, payload: { ...input.payload, ...(input.url ? { url: input.url } : {}) }, view: 'details' });
                        scheduleHide();
                      }
                    }}
                  />
                ) : null}
              </li>
            );
  }
}
