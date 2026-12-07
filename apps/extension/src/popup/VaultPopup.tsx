import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AUTO_HIDE_MS, CLIPBOARD_CLEAR_MS } from '../shared/types.js';
import type { Category, Id, PendingSaveSummary, Project, SecretPayload, SecretSummary } from '../shared/types.js';
import { formatPopupError, PopupError } from './messenger.js';
import type { ActiveTabInfo, PopupTransport } from './messenger.js';
import { QuickSaveForm } from './QuickSaveForm.js';

export const SHARED_PROJECT_ID = '__shared__';

interface VaultPopupProps {
  transport: PopupTransport;
  profileId?: Id;
  activeTab: ActiveTabInfo;
  onUnauthorized: () => void;
  onSettingsChanged?: () => void;
}

export function VaultPopup({ transport, profileId, activeTab, onUnauthorized, onSettingsChanged }: VaultPopupProps) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<Id>('');
  const [categories, setCategories] = useState<Category[]>([]);
  const [categoryId, setCategoryId] = useState<Id>('');
  const [query, setQuery] = useState(activeTab.hostname ?? '');
  const [secrets, setSecrets] = useState<SecretSummary[]>([]);
  const [revealed, setRevealed] = useState<{ secretId: Id; password: string } | null>(null);
  const [copiedId, setCopiedId] = useState<Id | null>(null);
  const [showQuickSave, setShowQuickSave] = useState(false);
  const [pendingSave, setPendingSave] = useState<PendingSaveSummary | null>(null);
  const [quickSaveDraft, setQuickSaveDraft] = useState<PendingSaveSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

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
    if (typeof activeTab.tabId !== 'number') return;
    let active = true;
    transport.send<PendingSaveSummary | null>({
      type: 'GET_PENDING_SAVE',
      tabId: activeTab.tabId,
      ...(activeTab.url ? { origin: activeTab.url } : {}),
    }).then(
      (draft) => {
        if (active && draft) setPendingSave(draft);
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [transport, activeTab.tabId, activeTab.url]);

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
  }, [projectId, profileId, transport, hideReveal, handleError]);

  const handleReveal = async (secretId: Id) => {
    hideReveal();
    const mine = revealGen.current;
    setError(null);
    try {
      const payload = await transport.send<SecretPayload>({
        type: 'REVEAL_SECRET',
        secretId,
        ...(profileId ? { profileId } : {}),
      });
      if (mine !== revealGen.current) return;
      setRevealed({ secretId, password: payload.password });
      revealTimer.current = setTimeout(hideReveal, AUTO_HIDE_MS);
    } catch (caught) {
      if (mine === revealGen.current) handleError(caught);
    }
  };

  const handleCopy = async (secretId: Id, password: string) => {
    try {
      await navigator.clipboard.writeText(password);
      setCopiedId(secretId);
      // Delegate the 45 s clear to background so it survives closing the popup.
      await transport.send({ type: 'SCHEDULE_CLIPBOARD_CLEAR', expectedValue: password, delayMs: CLIPBOARD_CLEAR_MS });
    } catch (caught) {
      handleError(caught);
    }
  };

  const knownProjectIds = useMemo(() => new Set(projects.map((p) => p.id)), [projects]);
  const normalizedQuery = query.trim().toLowerCase();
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
        onSaved={(created) => {
          setShowQuickSave(false);
          if (quickSaveDraft && pendingSave?.id === quickSaveDraft.id) setPendingSave(null);
          setQuickSaveDraft(null);
          if (created.projectId === projectId) setSecrets((list) => [...list, created]);
          else setProjectId(created.projectId);
        }}
        onCancel={() => {
          setShowQuickSave(false);
          setQuickSaveDraft(null);
        }}
      />
    );
  }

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
          <button type="button" className="pws-btn pws-btn--primary" onClick={() => setShowQuickSave(true)}>
            Quick save
          </button>
        </div>
      </div>

      {visibleSecrets.length === 0 ? (
        <p className="pws-hint">No matching secrets.</p>
      ) : (
        <ul className="pws-list">
          {visibleSecrets.map((secret) => {
            const isRevealed = revealed?.secretId === secret.id;
            return (
              <li key={secret.id} data-testid={`ext-secret-${secret.id}`} className="pws-item">
                <div>
                  <strong>{secret.title}</strong>
                  {secret.domain ? <span className="pws-meta"> · {secret.domain}</span> : null}
                  {secret.username ? <div className="pws-meta">{secret.username}</div> : null}
                </div>
                {isRevealed ? (
                  <div className="pws-revealed">
                    <code data-testid="ext-revealed-password">{revealed.password}</code>
                    <button
                      type="button"
                      className="pws-btn"
                      onClick={() => void handleCopy(secret.id, revealed.password)}
                    >
                      {copiedId === secret.id ? 'Copied · clear requested' : 'Copy'}
                    </button>
                    <button type="button" className="pws-btn" onClick={hideReveal}>Hide</button>
                  </div>
                ) : (
                  <button type="button" className="pws-btn" onClick={() => void handleReveal(secret.id)}>
                    Reveal
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
