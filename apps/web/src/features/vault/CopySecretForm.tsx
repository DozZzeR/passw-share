import { useState } from 'react';
import type { FormEvent } from 'react';
import { compact, describeError } from '../../shared/model/errors';
import type { CopySecretInput, Id, Project, SecretSummary } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { projectLabel } from '../../../../shared/projects.mjs';
import { Field, SelectField } from '../../shared/ui/Field';

interface CopySecretFormProps {
  secret: SecretSummary;
  projects: readonly Project[];
  onCopy: (id: Id, input: CopySecretInput) => Promise<void>;
  onDone: () => void;
  onReload: () => void;
}

export function CopySecretForm({ secret, projects, onCopy, onDone, onReload }: CopySecretFormProps) {
  const defaultProject = projects.find((p) => p.isPersonal)?.id ?? projects[0]?.id ?? '';
  const [targetProjectId, setTargetProjectId] = useState<Id>(defaultProject);
  const [targetCategoryId, setTargetCategoryId] = useState('');
  const { run, pending, error } = useAsyncAction();
  const fields = describeError(error).fieldErrors;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!targetProjectId) return;
    const input: CopySecretInput = {
      targetProjectId,
      ...compact({ targetCategoryId: targetCategoryId.trim() }),
    };
    void run(async () => {
      await onCopy(secret.id, input);
      onDone();
    });
  };

  return (
    <form aria-label="Copy secret" onSubmit={submit}>
      <ErrorBanner error={error} onReload={onReload} />
      <p className="pws-hint">
        Creates an independent copy with its own permissions. Future changes to the original will not sync.
      </p>
      <SelectField
        label="Target project" value={targetProjectId} onValueChange={setTargetProjectId}
        options={projects.map((project) => ({ value: project.id, label: projectLabel(project) }))}
      />
      <Field
        label="Target category ID (optional)" value={targetCategoryId} onValueChange={setTargetCategoryId}
        error={fields.targetCategoryId}
      />
      <div className="pws-actions">
        <Button type="submit" variant="primary" disabled={pending || !targetProjectId}>Copy</Button>
        <Button onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}
