import type { ReactNode } from 'react';
import { SharedIcon } from '../../../shared/icons.jsx';
import type { SharedIconName } from '../../../shared/icons.jsx';
import type { Project, PublicUser } from '../shared/model/types';
import { Link } from '../shared/navigation/router';
import { canAccount } from '../shared/permissions/can';
import { Badge } from '../shared/ui/Badge';
import { Button } from '../shared/ui/Button';
import { paths } from './routes';
import type { Route } from './routes';

interface SidebarProps {
  user: PublicUser;
  route: Route;
  personal: Project | undefined;
  shared: readonly Project[];
  onNewVault?: () => void;
  onNavigate: () => void;
  onLogout: () => void;
}

function NavLink({ to, icon, current, children, onNavigate }: {
  to: string; icon?: SharedIconName; current: boolean; children: ReactNode; onNavigate: () => void;
}) {
  return (
    <li>
      <Link to={to} className="pws-nav__link" aria-current={current ? 'page' : undefined} onClick={onNavigate}>
        {icon ? <SharedIcon name={icon} /> : null}
        <span>{children}</span>
      </Link>
    </li>
  );
}

const initials = (user: PublicUser) =>
  (user.name || user.email).split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('');

/** The app's navigation: secrets first, then the shared vaults, the account, and server administration. */
export function Sidebar({ user, route, personal, shared, onNewVault, onNavigate, onLogout }: SidebarProps) {
  const admin = canAccount(user, 'serverUsersManage');
  const vaultId = route.page === 'vault' ? route.id : null;
  const adminAt = route.page === 'admin' ? route.section : null;
  return (
    <nav aria-label="Main" className="pws-nav">
      <div className="pws-nav__group">
        <h2 className="pws-nav__title">Secrets</h2>
        <ul>
          <NavLink to={paths.all} icon="layers" current={route.page === 'all'} onNavigate={onNavigate}>All secrets</NavLink>
          {personal ? (
            <NavLink to={paths.myVault} icon="lock" current={route.page === 'my-vault'} onNavigate={onNavigate}>My Vault</NavLink>
          ) : null}
        </ul>
      </div>
      <div className="pws-nav__group">
        <h2 className="pws-nav__title">
          Projects
          {onNewVault ? (
            <button type="button" className="pws-btn pws-btn--icon pws-btn--ghost pws-btn--sm" aria-label="New project" title="New project" onClick={onNewVault}>
              <SharedIcon name="plus" />
            </button>
          ) : null}
        </h2>
        {shared.length ? (
          <ul aria-label="Projects">
            {shared.map((project) => (
              <NavLink key={project.id} to={paths.vault(project.id)} icon="folder" current={vaultId === project.id} onNavigate={onNavigate}>
                {project.name}
              </NavLink>
            ))}
          </ul>
        ) : <p className="pws-nav__empty">No shared projects yet.</p>}
      </div>
      <div className="pws-nav__group">
        <h2 className="pws-nav__title">Account</h2>
        <ul>
          <NavLink to={paths.clients} icon="monitor" current={route.page === 'clients'} onNavigate={onNavigate}>Connected clients</NavLink>
          <NavLink to={paths.password} icon="lock" current={route.page === 'password'} onNavigate={onNavigate}>Change password</NavLink>
          <NavLink to={paths.twoFactor} icon="lock" current={route.page === 'two-factor'} onNavigate={onNavigate}>Two-factor sign-in</NavLink>
        </ul>
      </div>
      {admin ? (
        <div className="pws-nav__group">
          <h2 className="pws-nav__title">Server administration</h2>
          <ul aria-label="Server administration">
            <NavLink to={paths.admin('users')} icon="user" current={adminAt === 'users'} onNavigate={onNavigate}>Users</NavLink>
            <NavLink to={paths.admin('projects')} icon="folder" current={adminAt === 'projects'} onNavigate={onNavigate}>Projects</NavLink>
            <NavLink to={paths.admin('groups')} icon="users" current={adminAt === 'groups'} onNavigate={onNavigate}>Groups</NavLink>
            <NavLink to={paths.admin('agents')} icon="bot" current={adminAt === 'agents'} onNavigate={onNavigate}>Agents</NavLink>
            <NavLink to={paths.admin('audit')} icon="list" current={adminAt === 'audit'} onNavigate={onNavigate}>Audit log</NavLink>
          </ul>
        </div>
      ) : null}
      <div className="pws-nav__user">
        <span className="pws-avatar" aria-hidden="true">{initials(user)}</span>
        <span className="pws-nav__who">
          <strong>{user.name}</strong>
          <small>{user.email}</small>
          <Badge tone="info">{user.systemRole}</Badge>
        </span>
        <Button className="pws-btn--icon pws-btn--ghost" aria-label="Sign out" title="Sign out" onClick={onLogout}>
          <SharedIcon name="logout" />
        </Button>
      </div>
    </nav>
  );
}
