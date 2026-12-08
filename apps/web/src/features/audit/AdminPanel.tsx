import { isAdmin } from '../../shared/model/types';
import type { PublicUser } from '../../shared/model/types';
import { AgentsSection } from './AgentsSection';
import { AuditLog } from './AuditLog';
import { GroupsSection } from './GroupsSection';
import { InviteForm } from './InviteForm';
import { SharedProjectsSection } from './SharedProjectsSection';
import { useAdminUsers } from './useAdminUsers';
import { UserStatusForm } from './UserStatusForm';
import { WorkspacesSection } from './WorkspacesSection';

/**
 * Admin-only components. `App` mounts this only for admins; the guard here is defence in depth so
 * that a non-admin never even issues the admin requests. The server's 403 remains the real control.
 */
export function AdminPanel({ user }: { user: PublicUser }) {
  if (!isAdmin(user)) return null;
  return <AdminSections user={user} />;
}

function AdminSections({ user }: { user: PublicUser }) {
  const directory = useAdminUsers();
  return (
    <section aria-label="Administration" className="pws-admin">
      <UserStatusForm currentUser={user} directory={directory} />
      {/* Small cards of uneven height flow into balanced columns instead of leaving gaps in a grid row. */}
      <div className="pws-admin__cards">
        <InviteForm />
        <SharedProjectsSection currentUser={user} users={directory.users} />
        <WorkspacesSection />
        <GroupsSection />
      </div>
      <AgentsSection />
      <AuditLog />
    </section>
  );
}
