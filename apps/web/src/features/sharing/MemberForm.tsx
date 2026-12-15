import { useState } from 'react';
import type { FormEvent } from 'react';
import { describeError } from '../../shared/model/errors';
import { projectRoles } from '../../shared/model/types';
import type { Id, ProjectMember, ProjectRole } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Badge } from '../../shared/ui/Badge';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field, SelectField } from '../../shared/ui/Field';

interface MemberFormProps {
  members: readonly ProjectMember[];
  isPersonal?: boolean;
  forbidden?: boolean;
  canManage?: boolean;
  onAdd: (userIdOrEmail: Id, role: ProjectRole) => Promise<void>;
  onRemove: (userId: Id) => Promise<void>;
}

export function MemberForm({
  members, isPersonal = false, forbidden = false, canManage = true, onAdd, onRemove,
}: MemberFormProps) {
  const [userIdOrEmail, setUserIdOrEmail] = useState('');
  const [role, setRole] = useState<ProjectRole>('dev');
  const { run, pending, error } = useAsyncAction();
  const fields = describeError(error).fieldErrors;

  if (isPersonal) {
    return (
      <section aria-label="Members">
        <h3>Members</h3>
        <p className="pws-hint">Personal vaults are private to their owner. Publish a secret to a Shared Vault to collaborate.</p>
      </section>
    );
  }

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      await onAdd(userIdOrEmail.trim(), role);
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
            options={projectRoles.map((value) => ({ value, label: value }))}
          />
          <Button type="submit" disabled={pending}>Add member</Button>
        </>
      ) : null}
      {forbidden ? (
        <p className="pws-hint">You do not have permission to view project members.</p>
      ) : members.length > 0 ? (
        <ul aria-label="Added members">
          {members.map((member) => (
            <li key={`${member.projectId}:${member.userId}`} data-testid={`member-${member.userId}`}>
              <span>
                {member.name ? <strong>{member.name}</strong> : member.userId}
                {member.email ? <span className="pws-hint"> ({member.email})</span> : null}
              </span>
              <Badge>{member.role}</Badge>
              {canManage ? (
                <Button variant="danger" disabled={pending} onClick={() => void run(() => onRemove(member.userId))}>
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
