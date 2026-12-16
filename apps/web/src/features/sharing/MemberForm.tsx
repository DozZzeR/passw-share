import { useState } from 'react';
import type { FormEvent } from 'react';
import { describeError } from '../../shared/model/errors';
import { projectRoles } from '../../shared/model/types';
import type { Id, ProjectMember, ProjectRole, RoleRequestList } from '../../shared/model/types';
import { roleLabel } from '../../shared/model/roles';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Badge } from '../../shared/ui/Badge';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field, SelectField } from '../../shared/ui/Field';

/** Roles only a project admin (or super admin) may hand out or take away; mirrors core canManageProjectRole. */
const privilegedRoles: readonly ProjectRole[] = ['project_admin', 'member_manager'];

interface MemberFormProps {
  members: readonly ProjectMember[];
  isPersonal?: boolean;
  forbidden?: boolean;
  canManage?: boolean;
  /** Project admin or super admin: may also assign and remove project_admin / member_manager. */
  canManagePrivileged?: boolean;
  onAdd: (userIdOrEmail: Id, role: ProjectRole) => Promise<void>;
  onRemove: (userId: Id) => Promise<void>;
  /** Pending role requests and which roles need one; null when the caller may not see them. */
  roleRequests?: RoleRequestList | null;
  onRequest?: (userIdOrEmail: Id, role: ProjectRole) => Promise<void>;
  onApprove?: (requestId: Id) => Promise<void>;
  onReject?: (requestId: Id) => Promise<void>;
}

export function MemberForm({
  members, isPersonal = false, forbidden = false, canManage = true, canManagePrivileged = true, onAdd, onRemove,
  roleRequests = null, onRequest, onApprove, onReject,
}: MemberFormProps) {
  const [userIdOrEmail, setUserIdOrEmail] = useState('');
  const [role, setRole] = useState<ProjectRole>('dev');
  const { run, pending, error } = useAsyncAction();
  const fields = describeError(error).fieldErrors;
  const assignable = projectRoles.filter((value) => canManagePrivileged || !privilegedRoles.includes(value));
  // A member manager gives data access only through a project admin: such roles go through a request.
  const needsApproval = Boolean(onRequest && roleRequests && !roleRequests.canApprove &&
    roleRequests.grantedRoles.includes(role));
  const pendingRequests = roleRequests?.requests ?? [];
  const mayRemove = (member: ProjectMember) => canManage && (canManagePrivileged || !privilegedRoles.includes(member.role));

  if (isPersonal) {
    return (
      <section aria-label="Members">
        <h3>Members</h3>
        <p className="pws-hint">Personal vaults are private to their owner. Move or copy a secret into a shared project to work on it together.</p>
      </section>
    );
  }

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      if (needsApproval && onRequest) await onRequest(userIdOrEmail.trim(), role);
      else await onAdd(userIdOrEmail.trim(), role);
      setUserIdOrEmail('');
    });
  };

  return (
    <form aria-label="Add member" onSubmit={submit}>
      <h3>Members</h3>
      <ErrorBanner error={error} />
      {canManage ? (
        <>
          <Field
            label="Member email or user ID" required value={userIdOrEmail}
            placeholder="alice@example.com"
            onValueChange={setUserIdOrEmail} error={fields.email ?? fields.userId}
          />
          <SelectField
            label="Project role" value={role} onValueChange={setRole}
            options={assignable.map((value) => ({ value, label: roleLabel(value) }))}
          />
          {needsApproval ? (
            <p className="pws-hint">This role gives access to secrets, so a project admin must approve it.</p>
          ) : null}
          <Button type="submit" disabled={pending}>{needsApproval ? 'Request role' : 'Add member'}</Button>
        </>
      ) : null}
      {pendingRequests.length > 0 ? (
        <section aria-label="Pending role requests" className="pws-role-requests">
          <h4>Pending role requests</h4>
          <ul className="pws-people">
            {pendingRequests.map((request) => (
              <li key={request.id} data-testid={`role-request-${request.id}`}>
                <span className="pws-people__who">
                  <strong>{request.name ?? request.userId}</strong>
                  {request.email ? <small>{request.email}</small> : null}
                  <span className="pws-people__tags">
                    <Badge>{roleLabel(request.role)}</Badge>
                    {request.requestedByName ? <small>requested by {request.requestedByName}</small> : null}
                  </span>
                </span>
                <span className="pws-actions">
                  {roleRequests?.canApprove && onApprove ? (
                    <Button variant="primary" className="pws-btn--sm" disabled={pending}
                      onClick={() => void run(() => onApprove(request.id))}>Approve</Button>
                  ) : null}
                  {onReject ? (
                    <Button variant="danger" className="pws-btn--sm" disabled={pending}
                      onClick={() => void run(() => onReject(request.id))}>
                      {roleRequests?.canApprove ? 'Reject' : 'Withdraw'}
                    </Button>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {forbidden ? (
        <p className="pws-hint">You do not have permission to view project members.</p>
      ) : members.length > 0 ? (
        <ul aria-label="Added members" className="pws-people">
          {members.map((member) => (
            <li key={`${member.projectId}:${member.userId}`} data-testid={`member-${member.userId}`}>
              <span className="pws-people__who">
                <strong>{member.name ?? member.userId}</strong>
                {member.email ? <small>{member.email}</small> : null}
                <span className="pws-people__tags"><Badge>{roleLabel(member.role)}</Badge></span>
              </span>
              {mayRemove(member) ? (
                <Button
                  variant="danger" className="pws-btn--sm" disabled={pending}
                  onClick={() => void run(() => onRemove(member.userId))}
                >
                  Remove
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </form>
  );
}
