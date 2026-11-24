import { useState } from 'react';
import type { FormEvent } from 'react';
import { describeError } from '../../shared/model/errors';
import { projectRoles } from '../../shared/model/types';
import type { Id, ProjectMember, ProjectRole } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field, SelectField } from '../../shared/ui/Field';

interface MemberFormProps {
  members: readonly ProjectMember[];
  onAdd: (userId: Id, role: ProjectRole) => Promise<void>;
}

export function MemberForm({ members, onAdd }: MemberFormProps) {
  const [userId, setUserId] = useState('');
  const [role, setRole] = useState<ProjectRole>('dev');
  const { run, pending, error } = useAsyncAction();
  const fields = describeError(error).fieldErrors;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      await onAdd(userId.trim(), role);
      setUserId('');
    });
  };

  return (
    <form aria-label="Add member" onSubmit={submit}>
      <h3>Members</h3>
      <ErrorBanner error={error} />
      <Field label="Member user ID" required value={userId} onValueChange={setUserId} error={fields.userId} />
      <SelectField
        label="Project role" value={role} onValueChange={setRole}
        options={projectRoles.map((value) => ({ value, label: value }))}
      />
      <Button type="submit" disabled={pending}>Add member</Button>
      {members.length > 0 ? (
        <ul aria-label="Added members">
          {members.map((member) => (
            <li key={`${member.projectId}:${member.userId}`}>{member.userId} — {member.role}</li>
          ))}
        </ul>
      ) : null}
    </form>
  );
}
