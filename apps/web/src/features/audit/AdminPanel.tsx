import { isAdmin } from '../../shared/model/types';
import type { PublicUser } from '../../shared/model/types';
import { AuditLog } from './AuditLog';
import { InviteForm } from './InviteForm';
import { UserStatusForm } from './UserStatusForm';

/**
 * Admin-only components. `App` mounts this only for admins; the guard here is defence in depth so
 * that a non-admin never even issues the admin requests. The server's 403 remains the real control.
 */
export function AdminPanel({ user }: { user: PublicUser }) {
  if (!isAdmin(user)) return null;
  return (
    <section aria-label="Administration" className="pws-admin">
      <InviteForm />
      <UserStatusForm />
      <AuditLog />
    </section>
  );
}
