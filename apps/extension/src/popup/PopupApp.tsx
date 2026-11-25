import { useEffect, useState } from 'react';
import type { PublicUser, SessionStatus } from '../shared/types.js';
import { LoginView } from './LoginView.js';
import { createChromeTransport, formatPopupError } from './messenger.js';
import type { ActiveTabInfo, PopupTransport } from './messenger.js';
import { VaultPopup } from './VaultPopup.js';

interface PopupAppProps {
  transport?: PopupTransport;
}

export function PopupApp({ transport }: PopupAppProps = {}) {
  const [client] = useState<PopupTransport>(() => transport ?? createChromeTransport());
  const [loading, setLoading] = useState(true);
  const [apiBaseUrl, setApiBaseUrl] = useState<string | null>(null);
  const [user, setUser] = useState<PublicUser | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTabInfo>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    Promise.all([client.send<SessionStatus>({ type: 'GET_STATUS' }), client.getActiveTab()]).then(
      ([status, tab]) => {
        if (!mounted) return;
        setApiBaseUrl(status.apiBaseUrl);
        setUser(status.user);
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
    await client.send({ type: 'LOGOUT' }).catch(() => undefined);
    setUser(null);
  };

  if (loading) return <main className="pws-popup"><p role="status">Loading…</p></main>;

  return (
    <main className="pws-popup">
      <header className="pws-header">
        <h1>PasswShare</h1>
        {user ? (
          <div className="pws-row">
            <span className="pws-meta">{user.email}</span>
            <button type="button" className="pws-btn" onClick={() => void logout()}>Sign out</button>
          </div>
        ) : null}
      </header>
      {error ? <p role="alert" className="pws-alert">{error}</p> : null}
      {user ? (
        <VaultPopup
          key={user.id}
          transport={client}
          activeTab={activeTab}
          onUnauthorized={() => setUser(null)}
        />
      ) : (
        <LoginView
          transport={client}
          initialApiBaseUrl={apiBaseUrl}
          onAuthenticated={(url, signedIn) => {
            setApiBaseUrl(url);
            setUser(signedIn);
          }}
        />
      )}
    </main>
  );
}
