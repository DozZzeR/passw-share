import { useCallback, useEffect, useState } from 'react';
import type { Id, PublicUser, SessionStatus } from '../shared/types.js';
import { LoginView } from './LoginView.js';
import { createChromeTransport, formatPopupError } from './messenger.js';
import type { ActiveTabInfo, PopupTransport } from './messenger.js';
import { SecurityModePanel } from './SecurityModePanel.js';
import { SharedIcon } from '../../../shared/icons.jsx';
import { Icon } from './Icon.js';
import { ServerPanel } from './ServerPanel.js';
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
          {!status.locked && status.profiles.length > 0 ? (
            <button type="button" className="pws-btn pws-btn--icon" aria-label="Security" title="Security" aria-pressed={showSecurity}
              onClick={() => { setShowSecurity((v) => !v); setAddingServer(false); }}>
              <SharedIcon name="shield" />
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
          {(() => {
            const switcher = (
              <div className="pws-srv__switch">
                <span>Server</span>
                <select
                  className="pws-input pws-input--ghost"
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
                  className="pws-btn pws-btn--icon pws-btn--ghost"
                  aria-label="Add server"
                  title="Add server"
                  aria-pressed={addingServer}
                  onClick={() => { setAddingServer((v) => !v); setShowSecurity(false); setConfirmRemoveId(null); }}
                >
                  <Icon name="plus" />
                </button>
              </div>
            );
            return activeProfile ? (
              <ServerPanel
                key={activeProfile.id}
                transport={client}
                profile={activeProfile}
                webAppUrl={webLink && webLink.profileId === profileId && webLink.base === profileBase ? webLink.url : null}
                onSaved={() => void refreshStatus().catch(() => undefined)}
                onRemove={() => setConfirmRemoveId((curr) => (curr === activeProfile.id ? null : activeProfile.id))}
              >
                {switcher}
              </ServerPanel>
            ) : <section className="pws-srv" aria-label="Server">{switcher}</section>;
          })()}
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
          newServer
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
          key={`${status.activeProfileId ?? 'initial'}:${activeProfile?.apiBaseUrl ?? ''}`}
          transport={client}
          initialApiBaseUrl={activeProfile?.apiBaseUrl ?? status.apiBaseUrl}
          {...(activeProfile?.id ? { profileId: activeProfile.id } : {})}
          // A known server is signed back in to with email + password only; the one-time connect
          // code, name and API URL belong to a new server (first run, or "Add server").
          newServer={!activeProfile}
          onAuthenticated={handleAuthenticated}
        />
      )}
    </main>
  );
}

