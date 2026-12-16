import { useState } from 'react';
import type { FormEvent } from 'react';
import { compact, describeError } from '../../shared/model/errors';
import type { Id, MoveSecretInput, Project, SecretSummary } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { projectLabel } from '../../../../shared/projects.mjs';
import { CheckboxField, Field, SelectField } from '../../shared/ui/Field';

interface MoveSecretFormProps {
  secret: SecretSummary;
  projects: readonly Project[];
  onMove: (id: Id, input: MoveSecretInput) => Promise<void>;
  onDone: () => void;
  onReload: () => void;
}

export function MoveSecretForm({ secret, projects, onMove, onDone, onReload }: MoveSecretFormProps) {
  const [targetProjectId, setTargetProjectId] = useState<Id>(secret.projectId);
  const [targetCategoryId, setTargetCategoryId] = useState('');
  const [preserveSecretGrants, setPreserve] = useState(false);
  const { run, pending, error } = useAsyncAction();
  const fields = describeError(error).fieldErrors;
  const crossProject = targetProjectId !== secret.projectId;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const input: MoveSecretInput = {
      expectedVersion: secret.version,
      targetProjectId,
      ...compact({ targetCategoryId: targetCategoryId.trim() }),
      ...(crossProject ? { preserveSecretGrants } : {}),
    };
    void run(async () => {
      await onMove(secret.id, input);
      onDone();
    });
  };

  return (
    <form aria-label="Move secret" onSubmit={submit}>
      <ErrorBanner error={error} onReload={onReload} />
      <SelectField
        label="Target project" value={targetProjectId} onValueChange={setTargetProjectId}
        options={projects.map((project) => ({ value: project.id, label: projectLabel(project) }))}
      />
      <Field
        label="Target category ID (optional)" value={targetCategoryId} onValueChange={setTargetCategoryId}
        error={fields.targetCategoryId}
      />
      {crossProject ? (
        <CheckboxField
          label="Keep personal secret grants (requires share on the target project)"
          checked={preserveSecretGrants} onChange={setPreserve}
        />
      ) : null}
      <div className="pws-actions">
        <Button type="submit" variant="primary" disabled={pending}>Move</Button>
        <Button onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}
