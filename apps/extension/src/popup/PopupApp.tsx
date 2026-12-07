import { useCallback, useEffect, useState } from 'react';
import type { Id, PublicUser, SessionStatus } from '../shared/types.js';
import { LoginView } from './LoginView.js';
import { createChromeTransport, formatPopupError } from './messenger.js';
import type { ActiveTabInfo, PopupTransport } from './messenger.js';
import { SecurityModePanel } from './SecurityModePanel.js';
import { UnlockView } from './UnlockView.js';
import { VaultPopup } from './VaultPopup.js';

interface PopupAppProps {
  transport?: PopupTransport;
}

const emptyStatus: SessionStatus = {
  apiBaseUrl: null,
  user: null,
  profiles: [],
  activeProfileId: null,
  unlockMode: 'session',
  idleLockMinutes: 15,
  locked: false,
  hasEncryptedVault: false,
  savePromptEnabled: true,
  neverSaveDomains: [],
};

function normalizeStatus(raw: Partial<SessionStatus>): SessionStatus {
  const apiBaseUrl = raw.apiBaseUrl ?? null;
  const user = raw.user ?? null;
  const profiles = Array.isArray(raw.profiles)
    ? raw.profiles
    : (apiBaseUrl ? [{ id: 'default', label: apiBaseUrl, apiBaseUrl, user }] : []);
  const activeProfileId = raw.activeProfileId ?? profiles[0]?.id ?? null;
  return {
    apiBaseUrl,
    user,
    profiles,
    activeProfileId,
    unlockMode: raw.unlockMode ?? 'session',
    idleLockMinutes: raw.idleLockMinutes ?? 15,
    locked: raw.locked ?? false,
    hasEncryptedVault: raw.hasEncryptedVault ?? false,
    savePromptEnabled: raw.savePromptEnabled ?? true,
    neverSaveDomains: Array.isArray(raw.neverSaveDomains) ? raw.neverSaveDomains : [],
  };
}

export function PopupApp({ transport }: PopupAppProps = {}) {
  const [client] = useState<PopupTransport>(() => transport ?? createChromeTransport());
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<SessionStatus>(emptyStatus);
  const [activeTab, setActiveTab] = useState<ActiveTabInfo>({});
  const [addingServer, setAddingServer] = useState(false);
  const [confirmRemoveId, setConfirmRemoveId] = useState<Id | null>(null);
  const [showSecurity, setShowSecurity] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refreshStatus = useCallback(async () => {
    const next = await client.send<Partial<SessionStatus>>({ type: 'GET_STATUS' });
    setStatus(normalizeStatus(next));
  }, [client]);

  useEffect(() => {
    let mounted = true;
    Promise.all([client.send<Partial<SessionStatus>>({ type: 'GET_STATUS' }), client.getActiveTab()]).then(
      ([nextStatus, tab]) => {
        if (!mounted) return;
        setStatus(normalizeStatus(nextStatus));
        setActiveTab(tab);
        setLoading(false);
      },
      (caught: unknown) => {
        if (!mounted) return;
        setError(formatPopupError(caught));
        setLoading(false);
      },
    );
    return () => {
      mounted = false;
    };
  }, [client]);

  const logout = async () => {
    setError(null);
    await client.send({
      type: 'LOGOUT',
      ...(status.activeProfileId ? { profileId: status.activeProfileId } : {}),
    }).catch(() => undefined);
    await refreshStatus().catch(() => {
      setStatus((prev) => ({ ...prev, user: null }));
    });
  };

  const switchProfile = async (profileId: Id) => {
    setError(null);
    setAddingServer(false);
    setConfirmRemoveId(null);
    try {
      const next = await client.send<Partial<SessionStatus>>({ type: 'SWITCH_PROFILE', profileId });
      setStatus(normalizeStatus(next));
    } catch (caught) {
      setError(formatPopupError(caught));
    }
  };

  const removeProfile = async (profileId: Id) => {
    setError(null);
    setAddingServer(false);
    setShowSecurity(false);
    setConfirmRemoveId(null);
    try {
      const next = await client.send<Partial<SessionStatus>>({ type: 'REMOVE_PROFILE', profileId });
      setStatus(normalizeStatus(next));
    } catch (caught) {
      setError(formatPopupError(caught));
    }
  };

  const lockNow = async () => {
    setError(null);
    setAddingServer(false);
    setShowSecurity(false);
    try {
      const next = await client.send<Partial<SessionStatus>>({ type: 'LOCK_NOW' });
      setStatus(normalizeStatus(next));
    } catch (caught) {
      setError(formatPopupError(caught));
    }
  };

  const handleAuthenticated = (url: string, signedIn: PublicUser) => {
    setAddingServer(false);
    setStatus((prev) => ({
      ...prev,
      apiBaseUrl: url,
      user: signedIn,
      locked: false,
    }));
    void refreshStatus().catch(() => undefined);
  };

  if (loading) return <main className="pws-popup"><p role="status">Loading…</p></main>;

  const activeProfile = status.profiles.find((p) => p.id === status.activeProfileId) ?? null;

  return (
    <main className="pws-popup">
      <header className="pws-header">
        <h1>PasswShare</h1>
        <div className="pws-row">
          {status.user ? <span className="pws-meta">{status.user.email}</span> : null}
          {!status.locked && status.profiles.length > 0 ? (
            <button type="button" className="pws-btn" onClick={() => { setShowSecurity((v) => !v); setAddingServer(false); }}>
              Security
            </button>
          ) : null}
          {!status.locked && status.unlockMode !== 'session' && status.user ? (
            <button type="button" className="pws-btn" onClick={() => void lockNow()}>Lock</button>
          ) : null}
          {status.user ? (
            <button type="button" className="pws-btn" onClick={() => void logout()}>Sign out</button>
          ) : null}
        </div>
      </header>

      {!status.locked && status.profiles.length > 0 ? (
        <div style={{ marginBottom: '8px' }}>
          <div className="pws-row">
            <select
              aria-label="Server profile"
              value={status.activeProfileId ?? ''}
              onChange={(e) => void switchProfile(e.target.value)}
            >
              {status.profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}{p.user ? '' : ' (signed out)'}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="pws-btn"
              onClick={() => { setAddingServer(true); setShowSecurity(false); setConfirmRemoveId(null); }}
            >
              + Server
            </button>
            {activeProfile ? (
              <button
                type="button"
                className="pws-btn"
                aria-label="Remove server"
                title={`Remove ${activeProfile.label}`}
                onClick={() => setConfirmRemoveId((curr) => (curr === activeProfile.id ? null : activeProfile.id))}
              >
                🗑
              </button>
            ) : null}
          </div>
          {confirmRemoveId && activeProfile && confirmRemoveId === activeProfile.id ? (
            <div className="pws-row" role="alert" style={{ marginTop: '6px' }}>
              <span className="pws-meta">Remove &ldquo;{activeProfile.label}&rdquo;?</span>
              <button
                type="button"
                className="pws-btn pws-btn--primary"
                onClick={() => void removeProfile(activeProfile.id)}
              >
                Remove
              </button>
              <button type="button" className="pws-btn" onClick={() => setConfirmRemoveId(null)}>
                Cancel
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {error ? <p role="alert" className="pws-alert">{error}</p> : null}

      {status.locked && status.hasEncryptedVault ? (
        <UnlockView
          transport={client}
          serverCount={status.profiles.length}
          onUnlocked={(next) => setStatus(normalizeStatus(next))}
          onReset={(next) => setStatus(normalizeStatus(next))}
        />
      ) : showSecurity ? (
        <SecurityModePanel
          transport={client}
          currentMode={status.unlockMode}
          currentIdleMinutes={status.idleLockMinutes}
          savePromptEnabled={status.savePromptEnabled ?? true}
          neverSaveDomains={status.neverSaveDomains ?? []}
          onUpdated={(next) => setStatus(normalizeStatus(next))}
          onClose={() => setShowSecurity(false)}
        />
      ) : addingServer ? (
        <LoginView
          key="add-server"
          transport={client}
          initialApiBaseUrl={null}
          onAuthenticated={handleAuthenticated}
          onCancel={() => setAddingServer(false)}
        />
      ) : status.user ? (
        <VaultPopup
          key={`${status.activeProfileId ?? 'default'}:${status.user.id}`}
          transport={client}
          {...(status.activeProfileId ? { profileId: status.activeProfileId } : {})}
          activeTab={activeTab}
          onUnauthorized={() => {
            setStatus((prev) => ({ ...prev, user: null }));
            void refreshStatus().catch(() => undefined);
          }}
          onSettingsChanged={() => {
            void refreshStatus().catch(() => undefined);
          }}
        />
      ) : (
        <LoginView
          key={status.activeProfileId ?? 'initial'}
          transport={client}
          initialApiBaseUrl={activeProfile?.apiBaseUrl ?? status.apiBaseUrl}
          {...(activeProfile?.label ? { initialLabel: activeProfile.label } : {})}
          {...(activeProfile?.id ? { profileId: activeProfile.id } : {})}
          onAuthenticated={handleAuthenticated}
        />
      )}
    </main>
  );
}
