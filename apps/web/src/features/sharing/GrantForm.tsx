import { useState } from 'react';
import type { FormEvent } from 'react';
import { describeError } from '../../shared/model/errors';
import { grantLevels, principalTypes, targetTypes } from '../../shared/model/types';
import type {
  Category, EligiblePrincipals, GrantLevel, GrantRequest, Group, Id, PrincipalType, TargetType,
} from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field, SelectField } from '../../shared/ui/Field';

interface GrantFormProps {
  projectId: Id;
  isPersonal?: boolean;
  categories: readonly Category[];
  groups: readonly Group[];
  eligiblePrincipals?: EligiblePrincipals | null;
  onGrant: (request: GrantRequest) => Promise<void>;
}

const principalHints: Record<PrincipalType, string> = {
  user: 'User ID',
  group: 'Group ID',
  project_role: 'Project role (<projectId>:<role>)',
};

const options = <T extends string>(values: readonly T[]) => values.map((value) => ({ value, label: value }));

export function GrantForm({
  projectId, isPersonal = false, categories, groups, eligiblePrincipals, onGrant,
}: GrantFormProps) {
  const [targetType, setTargetType] = useState<TargetType>('project');
  const [targetInput, setTargetInput] = useState('');
  const [principalType, setPrincipalType] = useState<PrincipalType>('user');
  const [principalId, setPrincipalId] = useState('');
  const [level, setLevel] = useState<GrantLevel>('read');
  const { run, pending, error } = useAsyncAction();
  const fields = describeError(error).fieldErrors;
  // A project grant targets the selected project unless another ID is typed in.
  const targetId = targetType === 'project' ? targetInput.trim() || projectId : targetInput.trim();

  if (isPersonal) {
    return (
      <section aria-label="Grant access">
        <h3>Grant access</h3>
        <p className="pws-hint">Personal vault secrets cannot be shared directly. Move or copy a secret into a shared project to grant access.</p>
      </section>
    );
  }

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const request: GrantRequest = {
      targetType, targetId, principalType, principalId: principalId.trim(), level,
      // Category/secret targets assert their project; the API checks it against stored relations.
      ...(targetType !== 'project' && projectId ? { projectId } : {}),
    };
    void run(async () => {
      await onGrant(request);
      setPrincipalId('');
    });
  };

  const userOptions = [
    ...(eligiblePrincipals?.members.map((m) => ({ id: m.id, label: `${m.name} (${m.email}) — ${m.role}` })) ?? []),
    ...(eligiblePrincipals?.agents.map((a) => ({ id: a.id, label: `AI Agent: ${a.name}` })) ?? []),
  ];
  const groupOptions = eligiblePrincipals?.groups ?? groups;
  const roleOptions = eligiblePrincipals?.roles ?? [];
  const principalListId = principalType === 'user'
    ? 'pws-eligible-users'
    : principalType === 'group'
      ? 'pws-groups-list'
      : 'pws-project-roles';

  return (
    <form aria-label="Grant access" onSubmit={submit}>
      <h3>Grant access</h3>
      <ErrorBanner error={error} />
      <SelectField label="Target type" value={targetType} onValueChange={setTargetType} options={options(targetTypes)} />
      <Field
        label={targetType === 'project' ? 'Target ID (defaults to selected project)' : `Target ${targetType} ID`}
        value={targetInput} onValueChange={setTargetInput} error={fields.targetId}
        list={targetType === 'category' ? 'pws-project-categories' : undefined}
      />
      <datalist id="pws-project-categories">
        {categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
      </datalist>
      <SelectField
        label="Principal type" value={principalType} onValueChange={setPrincipalType} options={options(principalTypes)}
      />
      <Field
        label={principalHints[principalType]} required value={principalId} onValueChange={setPrincipalId}
        error={fields.principalId}
        list={principalListId}
      />
      <datalist id="pws-eligible-users">
        {userOptions.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
      </datalist>
      <datalist id="pws-groups-list">
        {groupOptions.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
      </datalist>
      <datalist id="pws-project-roles">
        {roleOptions.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
      </datalist>
      <SelectField label="Level" value={level} onValueChange={setLevel} options={options(grantLevels)} />
      <Button type="submit" variant="primary" disabled={pending || targetId === ''}>Grant</Button>
    </form>
  );
}
