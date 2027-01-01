import { useState } from 'react';
import type { FormEvent } from 'react';
import { describeError } from '../../shared/model/errors';
import { projectRoles } from '../../shared/model/types';
import type { Id, MemberCandidate, ProjectMember, ProjectRole, RoleRequestList } from '../../shared/model/types';
import { roleLabel } from '../../shared/model/roles';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Badge } from '../../shared/ui/Badge';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field, SelectField } from '../../shared/ui/Field';

/** A project has one admin: the role moves only by transfer. Member managers are the project admin's to appoint. */
const mayHandle = (role: ProjectRole, isProjectAdmin: boolean) =>
  role !== 'project_admin' && (isProjectAdmin || role !== 'member_manager');

/** Lets the project admin tell a real colleague from an account somebody invited for themselves. */
const invitedLine = ({ invitedByName, invitedAt }: Pick<MemberCandidate, 'invitedByName' | 'invitedAt'>) =>
  invitedByName && invitedAt
    ? `Invited to this server by ${invitedByName} on ${new Date(invitedAt).toLocaleDateString()}`
    : 'No record of who invited them to this server';

interface MemberFormProps {
  members: readonly ProjectMember[];
  isPersonal?: boolean;
  forbidden?: boolean;
  canManage?: boolean;
  /** Adds members directly, appoints member managers and may transfer the project; a member manager only proposes members. */
  isProjectAdmin?: boolean;
  /** Looks up whom the project admin is about to add. */
  onCheck: (userIdOrEmail: Id) => Promise<MemberCandidate>;
  onAdd: (userIdOrEmail: Id, role: ProjectRole) => Promise<void>;
  onRemove: (userId: Id) => Promise<void>;
  onTransfer: (userId: Id) => Promise<void>;
  /** Pending requests to add members; null when the caller may not see them. */
  roleRequests?: RoleRequestList | null;
  onRequest: (userIdOrEmail: Id, role: ProjectRole) => Promise<void>;
  onApprove?: (requestId: Id) => Promise<void>;
  onReject?: (requestId: Id) => Promise<void>;
}

export function MemberForm({
  members, isPersonal = false, forbidden = false, canManage = true, isProjectAdmin = true, onCheck, onAdd, onRemove, onTransfer,
  roleRequests = null, onRequest, onApprove, onReject,
}: MemberFormProps) {
  const [userIdOrEmail, setUserIdOrEmail] = useState('');
  const [role, setRole] = useState<ProjectRole>('dev');
  const [candidate, setCandidate] = useState<MemberCandidate | null>(null);
  const [transferTo, setTransferTo] = useState<Id | null>(null);
  const { run, pending, error } = useAsyncAction();
  const fields = describeError(error).fieldErrors;
  const assignable = projectRoles.filter((value) => mayHandle(value, isProjectAdmin));
  const pendingRequests = roleRequests?.requests ?? [];
  const mayRemove = (member: ProjectMember) => canManage && mayHandle(member.role, isProjectAdmin);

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
      if (isProjectAdmin) {
        setCandidate(await onCheck(userIdOrEmail.trim()));
        return;
      }
      await onRequest(userIdOrEmail.trim(), role);
      setUserIdOrEmail('');
    });
  };
  const confirmAdd = (userId: Id) => run(async () => {
    await onAdd(userId, role);
    setCandidate(null);
    setUserIdOrEmail('');
  });

  return (
    <form aria-label="Add member" onSubmit={submit}>
      <h3>Members</h3>
      <ErrorBanner error={error} />
      {canManage ? (
        <>
          <Field
            label="Member email or user ID" required value={userIdOrEmail}
            placeholder="alice@example.com"
            onValueChange={(value) => { setUserIdOrEmail(value); setCandidate(null); }} error={fields.email ?? fields.userId}
          />
          <SelectField
            label="Project role" value={role} onValueChange={setRole}
            options={assignable.map((value) => ({ value, label: roleLabel(value) }))}
          />
          {isProjectAdmin ? null : <p className="pws-hint">A project admin must approve every new member.</p>}
          {candidate ? (
            <div role="group" aria-label="Confirm new member" className="pws-note">
              <p><strong>{candidate.name}</strong> ({candidate.email})</p>
              <p>{invitedLine(candidate)}. Make sure this account really belongs to them.</p>
              <span className="pws-actions">
                <Button variant="primary" disabled={pending} onClick={() => void confirmAdd(candidate.userId)}>
                  Add as {roleLabel(role)}
                </Button>
                <Button disabled={pending} onClick={() => setCandidate(null)}>Cancel</Button>
              </span>
            </div>
          ) : (
            <Button type="submit" disabled={pending}>{isProjectAdmin ? 'Add member' : 'Request approval'}</Button>
          )}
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
                  {roleRequests?.canApprove ? <small>{invitedLine(request)}</small> : null}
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
      {isProjectAdmin && !forbidden && members.length === 1 ? (
        <p className="pws-hint">You are the only member. Add a second one: without them nobody can take the project over if you lose access.</p>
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
              {transferTo === member.userId ? (
                <span className="pws-actions">
                  <small>They become project admin, you become lead and lose access that is not granted to you.</small>
                  <Button variant="danger" className="pws-btn--sm" disabled={pending}
                    onClick={() => void run(() => onTransfer(member.userId))}>Confirm transfer</Button>
                  <Button className="pws-btn--sm" disabled={pending} onClick={() => setTransferTo(null)}>Cancel</Button>
                </span>
              ) : mayRemove(member) ? (
                <span className="pws-actions">
                  {isProjectAdmin ? (
                    <Button className="pws-btn--sm" disabled={pending}
                      onClick={() => setTransferTo(member.userId)}>Make project admin</Button>
                  ) : null}
                  <Button
                    variant="danger" className="pws-btn--sm" disabled={pending}
                    onClick={() => void run(() => onRemove(member.userId))}
                  >
                    Remove
                  </Button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </form>
  );
}
