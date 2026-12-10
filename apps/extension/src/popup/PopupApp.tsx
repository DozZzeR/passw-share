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

  const handleUnauthorized = useCallback(() => {
    setStatus((prev) => ({ ...prev, user: null }));
    void refreshStatus().catch(() => undefined);
  }, [refreshStatus]);

  useEffect(() => {
    let revision = 0;
    const sync = () => {
      const ticket = ++revision;
      void Promise.all([client.send<Partial<SessionStatus>>({ type: 'GET_STATUS' }), client.getActiveTab()]).then(
        ([nextStatus, tab]) => {
          if (ticket !== revision) return;
          setStatus(normalizeStatus(nextStatus));
          setActiveTab(tab);
          setLoading(false);
        },
        (caught: unknown) => {
          if (ticket !== revision) return;
          setError(formatPopupError(caught));
          setLoading(false);
        },
      );
    };
    sync();
    const onStorageChange = (changes: Record<string, unknown>, area: string) => {
      if ((area === 'session' && 'passwshare_sessions_v2' in changes) ||
          (area === 'local' && 'passwshare_settings_v2' in changes)) sync();
    };
    const storageEvents = typeof chrome === 'undefined' ? undefined : chrome.storage?.onChanged;
    storageEvents?.addListener(onStorageChange);
    window.addEventListener('focus', sync);
    return () => {
      revision += 1;
      storageEvents?.removeListener(onStorageChange);
      window.removeEventListener('focus', sync);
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

  const activeProfile = status.profiles.find((p) => p.id === status.activeProfileId) ?? null;
  const profileId = status.locked ? undefined : activeProfile?.id;
  const profileBase = activeProfile?.apiBaseUrl;
  const [webLink, setWebLink] = useState<{ profileId: Id; base: string; url: string } | null>(null);
  useEffect(() => {
    let current = true;
    if (profileId && profileBase) {
      void client.send<string | null>({ type: 'GET_WEB_APP_URL', profileId }).then((url) => {
        if (current) setWebLink(url ? { profileId, base: profileBase, url } : null);
      }).catch(() => { if (current) setWebLink(null); });
    }
    return () => { current = false; };
  }, [client, profileId, profileBase]);

  if (loading) return <main className="pws-popup"><p role="status">Loading…</p></main>;

  return (
    <main className="pws-popup">
      <header className="pws-header">
        <h1>PasswShare</h1>
        <div className="pws-header__actions">
          {status.user ? <span className="pws-meta pws-header__email">{status.user.email}</span> : null}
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
        <div className="pws-profiles">
          <div className="pws-profile-row">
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
            <div className="pws-profile-row__actions">
              {webLink && webLink.profileId === profileId && webLink.base === profileBase ? (
                <a
                  className="pws-btn pws-btn--icon"
                  href={webLink.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Open web app"
                  title={webLink.url}
                >
                  <Icon name="external" />
                </a>
              ) : null}
              {activeProfile ? (
                <button
                  type="button"
                  className="pws-btn pws-btn--icon"
                  aria-label="Remove server"
                  title={`Remove ${activeProfile.label}`}
                  aria-pressed={confirmRemoveId === activeProfile.id}
                  onClick={() => setConfirmRemoveId((curr) => (curr === activeProfile.id ? null : activeProfile.id))}
                >
                  <Icon name="trash" />
                </button>
              ) : null}
              <button
                type="button"
                className="pws-btn pws-btn--icon"
                aria-label="Add server"
                title="Add server"
                aria-pressed={addingServer}
                onClick={() => { setAddingServer(true); setShowSecurity(false); setConfirmRemoveId(null); }}
              >
                <Icon name="plus" />
              </button>
            </div>
          </div>
          {confirmRemoveId && activeProfile && confirmRemoveId === activeProfile.id ? (
            <div className="pws-row" role="alert">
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
          allowConnectCode
          onAuthenticated={handleAuthenticated}
          onCancel={() => setAddingServer(false)}
        />
      ) : status.user ? (
        <VaultPopup
          key={JSON.stringify([status.apiBaseUrl, status.activeProfileId, status.user.id])}
          server={status.apiBaseUrl ?? ''}
          userId={status.user.id}
          transport={client}
          {...(status.activeProfileId ? { profileId: status.activeProfileId } : {})}
          activeTab={activeTab}
          onUnauthorized={handleUnauthorized}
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
          // A known server is signed back in to with a password; the one-time connect code only
          // pairs a new server (first run, or "Add server").
          allowConnectCode={!activeProfile}
          onAuthenticated={handleAuthenticated}
        />
      )}
    </main>
  );
}

const ICON_PATHS = {
  // Arrow leaving a box, up and to the right: opens the server's web app in a new tab.
  external: ['M14 4h6v6', 'M20 4l-9 9', 'M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5'],
  trash: ['M4 7h16', 'M10 11v6', 'M14 11v6', 'M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12', 'M9 7V4h6v3'],
  plus: ['M12 5v14', 'M5 12h14'],
} as const;

function Icon({ name }: { name: keyof typeof ICON_PATHS }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"
      fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {ICON_PATHS[name].map((d) => <path key={d} d={d} />)}
    </svg>
  );
}
