import { useState } from 'react';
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

type AdminSection = 'all' | 'users' | 'projects' | 'groups' | 'agents' | 'audit';

/**
 * Admin-only components. `App` mounts this only for accounts with server-admin capabilities;
 * the guard here is defence in depth so a non-admin never even issues admin requests.
 */
export function AdminPanel({ user }: { user: PublicUser }) {
  if (!canAccount(user, 'serverUsersManage')) return null;
  return <AdminSections user={user} />;
}

function AdminSections({ user }: { user: PublicUser }) {
  const directory = useAdminUsers();
  const [section, setSection] = useState<AdminSection>('all');
  const sections: { id: AdminSection; label: string; allowed: boolean }[] = [
    { id: 'all', label: 'Overview', allowed: true },
    { id: 'users', label: 'Users', allowed: canAccount(user, 'serverUsersManage') },
    { id: 'projects', label: 'Projects', allowed: canAccount(user, 'serverVaultsManage') },
    { id: 'groups', label: 'Groups', allowed: canAccount(user, 'serverGroupsManage') },
    { id: 'agents', label: 'Agents', allowed: canAccount(user, 'serverAgentsManage') },
    { id: 'audit', label: 'Audit log', allowed: canAccount(user, 'serverAuditRead') },
  ];
  const show = (id: Exclude<AdminSection, 'all'>) => section === 'all' || section === id;

  return (
    <section aria-label="Administration" className="pws-admin">
      {/* Same segmented switch as the backup panel: a section filter, not a second row of actions. */}
      <div className="pws-segmented" role="tablist" aria-label="Admin sections">
        {sections.filter((s) => s.allowed).map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={section === item.id}
            onClick={() => setSection(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      {show('users') ? <UserStatusForm currentUser={user} directory={directory} /> : null}
      {show('users') || show('projects') || show('groups') ? (
        <div className="pws-admin__cards">
          {show('users') ? <InviteForm /> : null}
          {show('projects') ? <SharedProjectsSection currentUser={user} users={directory.users} /> : null}
          {show('projects') ? <WorkspacesSection /> : null}
          {show('groups') ? <GroupsSection /> : null}
        </div>
      ) : null}
      {show('agents') ? <AgentsSection /> : null}
      {show('audit') ? <AuditLog /> : null}
    </section>
  );
}
