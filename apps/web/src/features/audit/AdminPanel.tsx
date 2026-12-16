import type { PublicUser } from '../../shared/model/types';
import { canAccount } from '../../shared/permissions/can';
import { AgentsSection } from './AgentsSection';
import { AuditLog } from './AuditLog';
import { GroupsSection } from './GroupsSection';
import { InviteForm } from './InviteForm';
import { SharedProjectsSection } from './SharedProjectsSection';
import { useAdminUsers } from './useAdminUsers';
import { UserStatusForm } from './UserStatusForm';
import { WorkspacesSection } from './WorkspacesSection';

export type AdminSection = 'users' | 'projects' | 'groups' | 'agents' | 'audit';

const pages: Record<AdminSection, { title: string; summary: string }> = {
  users: { title: 'Users', summary: 'Accounts, invitations and server roles.' },
  projects: { title: 'Projects', summary: 'Shared projects and workspaces on this server.' },
  groups: { title: 'Groups', summary: 'Server groups used in project access grants.' },
  agents: { title: 'Agents', summary: 'AI agent accounts and their read-only API keys.' },
  audit: { title: 'Audit log', summary: 'Who did what on this server.' },
};

/**
 * One server-administration page. `App` routes here only for accounts with server-admin capabilities;
 * the guard is defence in depth so a non-admin never even issues admin requests.
 */
export function AdminPanel({ user, section = 'users' }: { user: PublicUser; section?: AdminSection }) {
  if (!canAccount(user, 'serverUsersManage')) return null;
  return <AdminPage user={user} section={section} />;
}

function AdminPage({ user, section }: { user: PublicUser; section: AdminSection }) {
  const page = pages[section];
  return (
    <section aria-label="Administration" className="pws-page pws-admin">
      <header className="pws-project-head">
        <div className="pws-project-head__text">
          <h2>{page.title}</h2>
          <p className="pws-project-head__desc">{page.summary}</p>
        </div>
      </header>
      <p className="pws-note">Server admins manage people and project metadata. They do not gain access to project secrets.</p>
      {section === 'users' ? <UsersPage user={user} /> : null}
      {section === 'projects' ? <VaultsPage user={user} /> : null}
      {section === 'groups' ? <GroupsSection /> : null}
      {section === 'agents' ? <AgentsSection /> : null}
      {section === 'audit' ? <AuditLog /> : null}
    </section>
  );
}

function UsersPage({ user }: { user: PublicUser }) {
  const directory = useAdminUsers();
  return (
    <>
      <UserStatusForm currentUser={user} directory={directory} />
      <div className="pws-admin__cards"><InviteForm /></div>
    </>
  );
}

function VaultsPage({ user }: { user: PublicUser }) {
  const directory = useAdminUsers();
  return (
    <div className="pws-admin__cards">
      <SharedProjectsSection currentUser={user} users={directory.users} />
      <WorkspacesSection />
    </div>
  );
}
