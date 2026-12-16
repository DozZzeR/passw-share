import { useState } from 'react';
import type { FormEvent } from 'react';
import { describeError } from '../../shared/model/errors';
import { grantLevels, principalTypes, targetTypes } from '../../shared/model/types';
import type {
  Category, EligiblePrincipals, GrantLevel, GrantRequest, Group, Id, PrincipalType, SecretSummary, TargetType,
} from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field, SelectField } from '../../shared/ui/Field';
import { roleLabel } from '../../shared/model/roles';

interface GrantFormProps {
  projectId: Id;
  isPersonal?: boolean;
  categories: readonly Category[];
  groups: readonly Group[];
  /** Entries of this project, offered as secret targets by title. */
  secrets?: readonly SecretSummary[];
  eligiblePrincipals?: EligiblePrincipals | null;
  /** Preselects a secret target, e.g. when opened from a secret card's Share action. */
  initialSecretId?: Id;
  onGrant: (request: GrantRequest) => Promise<void>;
}

interface PickOption { value: string; label: string }

const principalLabels: Record<PrincipalType, { pick: string; manual: string }> = {
  user: { pick: 'User', manual: 'User ID' },
  group: { pick: 'Group', manual: 'Group ID' },
  project_role: { pick: 'Project role', manual: 'Project role (<projectId>:<role>)' },
};

const targetLabels: Record<Exclude<TargetType, 'project'>, { pick: string; manual: string }> = {
  category: { pick: 'Category', manual: 'Target category ID' },
  secret: { pick: 'Secret', manual: 'Target secret ID' },
};

const options = <T extends string>(values: readonly T[]) => values.map((value) => ({ value, label: value }));

/**
 * A picker by name when the project offers choices; a plain ID field only when the list is empty
 * (for example while it loads or when the caller may not list principals).
 */
function Picker({ labels, value, onChange, choices, error }: {
  labels: { pick: string; manual: string };
  value: string;
  onChange: (value: string) => void;
  choices: readonly PickOption[];
  error?: string;
}) {
  if (choices.length === 0) {
    return <Field label={labels.manual} required value={value} onValueChange={onChange} error={error} />;
  }
  return (
    <SelectField
      label={labels.pick} value={value} onValueChange={onChange}
      options={[{ value: '', label: 'Choose…' }, ...choices]}
    />
  );
}

export function GrantForm({
  projectId, isPersonal = false, categories, groups, secrets = [], eligiblePrincipals, initialSecretId, onGrant,
}: GrantFormProps) {
  const [targetType, setTargetType] = useState<TargetType>(initialSecretId ? 'secret' : 'project');
  const [targetInput, setTargetInput] = useState(initialSecretId ?? '');
  const [principalType, setPrincipalType] = useState<PrincipalType>('user');
  const [principalId, setPrincipalId] = useState('');
  const [level, setLevel] = useState<GrantLevel>('read');
  const { run, pending, error } = useAsyncAction();
  const fields = describeError(error).fieldErrors;
  // A project grant always targets the project whose Access tab is open.
  const targetId = targetType === 'project' ? projectId : targetInput.trim();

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

  const changeTargetType = (next: TargetType) => {
    setTargetType(next);
    setTargetInput('');
  };
  const changePrincipalType = (next: PrincipalType) => {
    setPrincipalType(next);
    setPrincipalId('');
  };

  const userChoices: PickOption[] = [
    ...(eligiblePrincipals?.members.map((m) => ({ value: m.id, label: `${m.name} (${m.email}) — ${roleLabel(m.role)}` })) ?? []),
    ...(eligiblePrincipals?.agents.map((a) => ({ value: a.id, label: `AI Agent: ${a.name}` })) ?? []),
  ];
  const groupChoices: PickOption[] = (eligiblePrincipals?.groups ?? groups).map((g) => ({ value: g.id, label: g.name }));
  const roleChoices: PickOption[] = (eligiblePrincipals?.roles ?? []).map((r) => ({ value: r.id, label: roleLabel(r.role) }));
  const principalChoices = principalType === 'user' ? userChoices : principalType === 'group' ? groupChoices : roleChoices;
  const targetChoices: PickOption[] = targetType === 'category'
    ? categories.map((c) => ({ value: c.id, label: c.name }))
    : targetType === 'secret'
      ? secrets.map((item) => ({ value: item.id, label: item.domain ? `${item.title} (${item.domain})` : item.title }))
      : [];
  // Keep a preselected secret visible even before the project's secret list arrives.
  if (targetType === 'secret' && targetInput && targetChoices.length > 0 && !targetChoices.some((c) => c.value === targetInput)) {
    targetChoices.push({ value: targetInput, label: targetInput });
  }

  return (
    <form aria-label="Grant access" onSubmit={submit}>
      <h3>Grant access</h3>
      <ErrorBanner error={error} />
      <SelectField label="Target type" value={targetType} onValueChange={changeTargetType} options={options(targetTypes)} />
      {targetType === 'project' ? (
        <p className="pws-hint">Applies to every secret in this project.</p>
      ) : (
        <Picker
          labels={targetLabels[targetType]} value={targetInput} onChange={setTargetInput}
          choices={targetChoices} error={fields.targetId}
        />
      )}
      <SelectField
        label="Principal type" value={principalType} onValueChange={changePrincipalType} options={options(principalTypes)}
      />
      <Picker
        labels={principalLabels[principalType]} value={principalId} onChange={setPrincipalId}
        choices={principalChoices} error={fields.principalId}
      />
      <SelectField label="Level" value={level} onValueChange={setLevel} options={options(grantLevels)} />
      <Button type="submit" variant="primary" disabled={pending || targetId === '' || principalId.trim() === ''}>Grant</Button>
    </form>
  );
}
