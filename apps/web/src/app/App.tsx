import { useEffect, useState } from 'react';
import { SharedIcon } from '../../../shared/icons.jsx';
import { AdminPanel } from '../features/audit';
import { AuthProvider, AuthScreen, ChangePasswordForm, ConnectClientPanel, LoginLockNotice, TwoFactorPanel, useAuth } from '../features/auth';
import { PendingTransferNotice, ProjectAgents, VaultAccessPanel } from '../features/sharing';
import { ALL_SECRETS_ID, NewVaultDialog, VaultView } from '../features/vault';
import type { Project, PublicUser } from '../shared/model/types';
import { Link, navigate, usePath } from '../shared/navigation/router';
import { canAccount, canProject } from '../shared/permissions/can';
import { ErrorBoundary } from '../shared/ui/ErrorBoundary';
import { useNavVaults } from './useNavVaults';
import { paths, parseRoute } from './routes';
import type { Route, VaultTab } from './routes';
import { Sidebar } from './Sidebar';

const tabLabels: Record<VaultTab, string> = {
  secrets: 'Secrets', members: 'Members', access: 'Access', agents: 'Agents', settings: 'Settings',
};

/** Tabs a shared vault shows to this viewer: each one only with the capability behind it. */
function vaultTabs(project: Project): VaultTab[] {
  const tabs: VaultTab[] = ['secrets'];
  if (canProject(project, 'membersRead') || canProject(project, 'membersManage')) tabs.push('members');
  if (canProject(project, 'accessManage')) tabs.push('access');
  if (canProject(project, 'update')) tabs.push('agents');
  if (canProject(project, 'categoriesManage')) tabs.push('settings');
  return tabs;
}

function VaultTabs({ project, active }: { project: Project; active: VaultTab }) {
  const tabs = vaultTabs(project);
  if (tabs.length < 2) return null;
  return (
    <nav aria-label="Project sections" className="pws-tabs">
      {tabs.map((tab) => (
        <Link key={tab} to={paths.vault(project.id, tab)} className="pws-tabs__tab" aria-current={tab === active ? 'page' : undefined}>
          {tabLabels[tab]}
        </Link>
      ))}
    </nav>
  );
}

function Workspace({ user, onLogout }: { user: PublicUser; onLogout: () => void }) {
  const path = usePath();
  const route = parseRoute(path);
  const nav = useNavVaults();
  const [menuOpen, setMenuOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  // Remounts the open project after a transfer, so that it loads with the viewer's new rights.
  const [transfers, setTransfers] = useState(0);
  const admin = canAccount(user, 'serverUsersManage');
  const personal = nav.projects.find((p) => p.isPersonal && p.createdBy === user.id);
  const shared = nav.projects.filter((p) => !p.isPersonal);
  const canCreateVault = canAccount(user, 'vaultCreate');

  // `/` and unknown paths (and an admin route without the right) land on My Vault, else on all secrets.
  const redirect = route.page === 'home' || (route.page === 'admin' && !admin);
  const landing = personal ? paths.myVault : paths.all;
  useEffect(() => {
    if (redirect && nav.loaded) navigate(landing, { replace: true });
  }, [redirect, nav.loaded, landing]);

  const page = (current: Route) => {
    switch (current.page) {
      case 'all':
        return <VaultView key="all" user={user} projectId={ALL_SECRETS_ID} onProjectsChanged={() => void nav.reload()} />;
      case 'my-vault':
        if (!personal) return nav.loaded ? <p className="pws-hint">You have no personal vault on this server.</p> : <p role="status">Loading…</p>;
        return <VaultView key={personal.id} user={user} projectId={personal.id} onProjectsChanged={() => void nav.reload()} />;
      case 'vault': {
        const project = nav.projects.find((p) => p.id === current.id);
        if (!project) return nav.loaded ? <p className="pws-hint">This project does not exist, or you are not a member.</p> : <p role="status">Loading…</p>;
        const tab = vaultTabs(project).includes(current.tab) ? current.tab : 'secrets';
        return (
          <VaultView key={`${project.id}:${transfers}`} user={user} projectId={project.id}
            tabs={<><PendingTransferNotice projectId={project.id} userId={user.id} /><VaultTabs project={project} active={tab} /></>}
            onProjectsChanged={() => void nav.reload()}>
            {tab === 'secrets' ? undefined : tab === 'agents' ? <ProjectAgents projectId={project.id} />
              : <VaultAccessPanel key={`${project.id}:${tab}`} projectId={project.id} section={tab}
                onTransferred={() => void nav.reload().then(() => setTransfers((count) => count + 1))} />}
          </VaultView>
        );
      }
      case 'password':
        return <ChangePasswordForm />;
      case 'two-factor':
        return <TwoFactorPanel />;
      case 'clients':
        return <ConnectClientPanel />;
      case 'admin':
        return admin ? <AdminPanel user={user} section={current.section} /> : null;
      default:
        return null;
    }
  };

  return (
    <div className="pws-shell" data-menu={menuOpen ? 'open' : 'closed'}>
      <header className="pws-shell__brand">
        <h1><SharedIcon name="lock" /> PasswShare</h1>
        <button type="button" className="pws-btn pws-btn--icon pws-btn--ghost pws-shell__menu" aria-label="Menu"
          aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>
          <SharedIcon name="menu" />
        </button>
      </header>
      <Sidebar
        user={user} route={route} personal={personal} shared={shared}
        onNewVault={canCreateVault ? () => setCreating(true) : undefined}
        onNavigate={() => setMenuOpen(false)}
        onLogout={onLogout}
      />
      <main className="pws-shell__main">
        <LoginLockNotice userId={user.id} />
        {/* Keyed by path: moving elsewhere also clears a crashed page. */}
        <ErrorBoundary key={route.page === 'vault' ? `vault:${route.id}` : path}>{page(route)}</ErrorBoundary>
      </main>
      {creating ? (
        <NewVaultDialog user={user} workspaces={nav.workspaces} projects={nav.projects}
          onClose={() => setCreating(false)}
          onCreate={async (...args) => { const project = await nav.create(...args); navigate(paths.vault(project.id)); }} />
      ) : null}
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
