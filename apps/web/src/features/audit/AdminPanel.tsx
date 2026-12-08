import { isAdmin } from '../../shared/model/types';
import type { PublicUser } from '../../shared/model/types';
import { AgentsSection } from './AgentsSection';
import { AuditLog } from './AuditLog';
import { GroupsSection } from './GroupsSection';
import { InviteForm } from './InviteForm';
import { SharedProjectsSection } from './SharedProjectsSection';
import { UserAccessSection } from './UserAccessSection';
import { UserStatusForm } from './UserStatusForm';
import { WorkspacesSection } from './WorkspacesSection';

/**
 * Admin-only components. `App` mounts this only for admins; the guard here is defence in depth so
 * that a non-admin never even issues the admin requests. The server's 403 remains the real control.
 */
export function AdminPanel({ user }: { user: PublicUser }) {
  if (!isAdmin(user)) return null;
  return (
    <section aria-label="Administration" className="pws-admin">
      <InviteForm />
      <UserStatusForm currentUser={user} />
      <UserAccessSection currentUser={user} />
      <SharedProjectsSection currentUser={user} />
      <WorkspacesSection />
      <GroupsSection />
      <AgentsSection />
      <AuditLog />
    </section>
  );
}
