import { useState } from 'react';
import type { FormEvent } from 'react';
import { isAdmin } from '../../shared/model/types';
import type { Id, Project, PublicUser, Workspace } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Badge } from '../../shared/ui/Badge';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field, SelectField } from '../../shared/ui/Field';
import { SHARED_PROJECT_ID } from './useVault';

interface ProjectListProps {
  user?: PublicUser;
  workspaces?: readonly Workspace[];
  projects: readonly Project[];
  selectedId: Id | null;
  onSelect: (id: Id) => void;
  onCreate: (name: string, workspaceId?: Id) => Promise<void>;
}

export function ProjectList({ user, workspaces = [], projects, selectedId, onSelect, onCreate }: ProjectListProps) {
  const [name, setName] = useState('');
  const [workspaceId, setWorkspaceId] = useState('');
  const { run, pending, error } = useAsyncAction();
  const workspaceById = new Map(workspaces.map((ws) => [ws.id, ws]));
  // Offer only non-personal workspaces confirmed creatable (admins: all team workspaces;
  // regular users: team workspaces where they own/created a project). The shared workspace is the default.
  const ownedTeamWorkspaces = new Set(
    projects.filter((project) => !project.isPersonal && user && project.createdBy === user.id)
      .map((project) => project.workspaceId),
  );
  const teamWorkspaces = workspaces.filter((ws) =>
    ws.kind !== 'personal' && (isAdmin(user) || ownedTeamWorkspaces.has(ws.id)));

  // Admins always may; everyone else needs the server-level right (absent on old servers = allowed).
  const canCreate = isAdmin(user) || user?.canCreateProjects !== false;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      await onCreate(name.trim(), workspaceId || undefined);
      setName('');
      setWorkspaceId('');
    });
  };

  return (
    <nav aria-label="Projects" className="pws-projects">
      <ul>
        {projects.map((project) => {
          const workspace = workspaceById.get(project.workspaceId);
          return (
            <li key={project.id}>
              <Button aria-pressed={project.id === selectedId} title={project.name} onClick={() => onSelect(project.id)}>
                {project.name}
              </Button>
              {project.isPersonal ? (
                <Badge tone="info">personal</Badge>
              ) : workspace ? (
                <Badge>{workspace.kind}: {workspace.name}</Badge>
              ) : null}
            </li>
          );
        })}
        <li>
          <Button aria-pressed={selectedId === SHARED_PROJECT_ID} onClick={() => onSelect(SHARED_PROJECT_ID)}>
            Shared with me
          </Button>
          <Badge>direct</Badge>
        </li>
      </ul>
      {canCreate ? <form aria-label="New project" onSubmit={submit}>
        <ErrorBanner error={error} />
        <Field label="New project name" required value={name} onValueChange={setName} />
        {teamWorkspaces.length > 0 ? (
          <SelectField
            label="Workspace"
            value={workspaceId}
            onValueChange={setWorkspaceId}
            options={[
              { value: '', label: 'Shared projects (default)' },
              ...teamWorkspaces.map((ws) => ({ value: ws.id, label: `${ws.name} (${ws.kind})` })),
            ]}
          />
        ) : null}
        <Button type="submit" disabled={pending || name.trim() === ''}>Create project</Button>
      </form> : <p className="pws-hint">Ask a server admin for the right to create shared projects.</p>}
    </nav>
  );
}
