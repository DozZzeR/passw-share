import { useState } from 'react';
import type { FormEvent } from 'react';
import { describeError } from '../../shared/model/errors';
import { grantLevels, principalTypes, targetTypes } from '../../shared/model/types';
import type { Category, GrantLevel, GrantRequest, Group, Id, PrincipalType, TargetType } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field, SelectField } from '../../shared/ui/Field';

interface GrantFormProps {
  projectId: Id;
  categories: readonly Category[];
  groups: readonly Group[];
  onGrant: (request: GrantRequest) => Promise<void>;
}

const principalHints: Record<PrincipalType, string> = {
  user: 'User ID',
  group: 'Group ID',
  project_role: 'Project role (<projectId>:<role>)',
};

const options = <T extends string>(values: readonly T[]) => values.map((value) => ({ value, label: value }));

export function GrantForm({ projectId, categories, groups, onGrant }: GrantFormProps) {
  const [targetType, setTargetType] = useState<TargetType>('project');
  const [targetInput, setTargetInput] = useState('');
  const [principalType, setPrincipalType] = useState<PrincipalType>('user');
  const [principalId, setPrincipalId] = useState('');
  const [level, setLevel] = useState<GrantLevel>('read');
  const { run, pending, error } = useAsyncAction();
  const fields = describeError(error).fieldErrors;
  // A project grant targets the selected project unless another ID is typed in.
  const targetId = targetType === 'project' ? targetInput.trim() || projectId : targetInput.trim();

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
        list={principalType === 'group' ? 'pws-groups-list' : undefined}
      />
      <datalist id="pws-groups-list">
        {groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
      </datalist>
      <SelectField label="Level" value={level} onValueChange={setLevel} options={options(grantLevels)} />
      <Button type="submit" variant="primary" disabled={pending || targetId === ''}>Grant</Button>
    </form>
  );
}
