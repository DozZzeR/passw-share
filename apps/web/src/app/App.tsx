import { useEffect, useState } from 'react';
import { AdminPanel } from '../features/audit';
import { AuthProvider, AuthScreen, ConnectClientPanel, useAuth } from '../features/auth';
import { SharingView } from '../features/sharing';
import { VaultView } from '../features/vault';
import type { Id, PublicUser } from '../shared/model/types';
import { canAccount } from '../shared/permissions/can';
import { Badge } from '../shared/ui/Badge';
import { Button } from '../shared/ui/Button';
import { ErrorBoundary } from '../shared/ui/ErrorBoundary';

type Tab = 'vault' | 'sharing' | 'connect' | 'admin';

const pathToTab: Record<string, Tab> = {
  '/vault': 'vault',
  '/sharing': 'sharing',
  '/account': 'connect',
  '/admin': 'admin',
};

const tabToPath: Record<Tab, string> = {
  vault: '/vault',
  sharing: '/sharing',
  connect: '/account',
  admin: '/admin',
};

function initialTab(admin: boolean): Tab {
  if (typeof window === 'undefined') return 'vault';
  const matched = pathToTab[window.location.pathname];
  if (!matched) return 'vault';
  return matched === 'admin' && !admin ? 'vault' : matched;
}

function Workspace({ user, onLogout }: { user: PublicUser; onLogout: () => void }) {
  const admin = canAccount(user, 'serverUsersManage');
  const [tab, setTabState] = useState<Tab>(() => initialTab(admin));
  const [managedProjectId, setManagedProjectId] = useState<Id | undefined>(undefined);

  const navigate = (next: Tab) => {
    const resolved = next === 'admin' && !admin ? 'vault' : next;
    setTabState(resolved);
    if (typeof window !== 'undefined' && window.location.pathname !== tabToPath[resolved]) {
      window.history.pushState(null, '', tabToPath[resolved]);
    }
  };

  useEffect(() => {
    const onPopState = () => setTabState(initialTab(admin));
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [admin]);

  const tabs: { id: Tab; label: string }[] = [
    { id: 'vault', label: 'Vault' },
    { id: 'sharing', label: 'Sharing' },
    { id: 'connect', label: 'Connect client' },
    ...(admin ? [{ id: 'admin' as const, label: 'Admin' }] : []),
  ];
  const active = tab === 'admin' && !admin ? 'vault' : tab;

  return (
    <div className="pws-app">
      <header className="pws-app__header">
        <h1>PasswShare</h1>
        <span className="pws-app__user">{user.name}</span>
        <Badge tone="info">{user.systemRole}</Badge>
        <Button onClick={onLogout}>Sign out</Button>
      </header>
      <nav aria-label="Sections" role="tablist">
        {tabs.map((item) => (
          <Button key={item.id} role="tab" aria-selected={active === item.id} onClick={() => navigate(item.id)}>
            {item.label}
          </Button>
        ))}
      </nav>
      <main>
        {/* Keyed by tab: switching tabs also clears a crashed section. */}
        <ErrorBoundary key={active}>
          {active === 'vault' ? (
            <VaultView
              user={user}
              onManageProject={(projectId) => {
                setManagedProjectId(projectId);
                navigate('sharing');
              }}
            />
          ) : null}
          {active === 'sharing' ? <SharingView initialProjectId={managedProjectId} /> : null}
          {active === 'connect' ? <ConnectClientPanel /> : null}
          {active === 'admin' && admin ? <AdminPanel user={user} /> : null}
        </ErrorBoundary>
      </main>
    </div>
  );
}

/** Composition root: features only meet here, wired through props. */
function Shell() {
  const { status, user, logout } = useAuth();
  if (status === 'loading') return <p role="status">Loading…</p>;
  if (!user) return <AuthScreen />;
  // Keyed by user: a different account never inherits another session's component state.
  return <Workspace key={user.id} user={user} onLogout={() => void logout()} />;
}

export function App() {
  return (
    <AuthProvider>
      <Shell />
    </AuthProvider>
  );
}
