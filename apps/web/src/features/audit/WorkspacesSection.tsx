import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { workspaceApi } from '../../shared/api/endpoints';
import { describeError } from '../../shared/model/errors';
import type { Workspace } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Badge } from '../../shared/ui/Badge';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field, SelectField } from '../../shared/ui/Field';

type TeamWorkspaceKind = 'company' | 'client';

export function WorkspacesSection() {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<TeamWorkspaceKind>('company');
  const { run, pending, error } = useAsyncAction();
  const fields = describeError(error).fieldErrors;

  useEffect(() => {
    const controller = new AbortController();
    workspaceApi.list(controller.signal).then(
      (list) => {
        if (!controller.signal.aborted) {
          setWorkspaces(list);
          setLoading(false);
        }
      },
      (caught: unknown) => {
        if (!controller.signal.aborted) {
          setLoadError(caught);
          setLoading(false);
        }
      },
    );
    return () => controller.abort();
  }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (loading) return;
    void run(async () => {
      const created = await workspaceApi.create(name.trim(), kind);
      setWorkspaces((list) => [...list, created]);
      setName('');
    });
  };

  return (
    <section aria-label="Workspaces">
      <h3>Workspaces</h3>
      <ErrorBanner error={loadError ?? error} />
      <form aria-label="New workspace" onSubmit={submit}>
        <Field label="Workspace name" required value={name} onValueChange={setName} error={fields.name} />
        <SelectField
          label="Workspace kind" value={kind} onValueChange={setKind}
          options={[{ value: 'company', label: 'company' }, { value: 'client', label: 'client' }]}
        />
        <Button type="submit" disabled={loading || pending || name.trim() === ''}>Create workspace</Button>
      </form>
      {workspaces.length > 0 ? (
        <ul aria-label="Workspace list">
          {workspaces.map((ws) => (
            <li key={ws.id} data-testid={`workspace-${ws.id}`}>
              {ws.name} <Badge tone="info">{ws.kind}</Badge> <code>{ws.id}</code>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
