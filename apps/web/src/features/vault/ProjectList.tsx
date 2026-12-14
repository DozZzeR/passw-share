import { useState } from 'react';
import type { FormEvent } from 'react';
import { projectLabel } from '../../../../shared/projects.mjs';
import { SharedIcon } from '../../../../shared/icons.jsx';
import { isAdmin } from '../../shared/model/types';
import type { Id, Project, PublicUser, Workspace } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field, SelectField, TextAreaField } from '../../shared/ui/Field';
import { Modal } from '../../shared/ui/Modal';
import { SHARED_PROJECT_ID } from './useVault';

export const PROJECT_DESCRIPTION_MAX = 500;

interface ProjectListProps {
  user?: PublicUser;
  workspaces?: readonly Workspace[];
  projects: readonly Project[];
  selectedId: Id | null;
  onSelect: (id: Id) => void;
  onCreate: (name: string, workspaceId?: Id, description?: string) => Promise<void>;
}

/** The project picker: the left column of the vault page. "New project" shows only with the right to create one. */
export function ProjectList({ user, workspaces = [], projects, selectedId, onSelect, onCreate }: ProjectListProps) {
  const [creating, setCreating] = useState(false);
  const workspaceById = new Map(workspaces.map((ws) => [ws.id, ws]));
  // Admins always may; everyone else needs the server-level right (absent on old servers = allowed).
  const canCreate = isAdmin(user) || user?.canCreateProjects !== false;

  const item = (id: Id, label: string, meta: string) => (
    <li key={id}>
      <button type="button" className="pws-projects__item" aria-pressed={id === selectedId} title={label}
        aria-label={label} aria-describedby={`pws-project-meta-${id}`} onClick={() => onSelect(id)}>
        <span className="pws-projects__name">{label}</span>
        <span className="pws-projects__meta" id={`pws-project-meta-${id}`}>{meta}</span>
      </button>
    </li>
  );

  return (
    <nav aria-label="Projects" className="pws-projects">
      <h2 className="pws-projects__title">Projects</h2>
      <ul>
        {projects.map((project) => {
          const workspace = workspaceById.get(project.workspaceId);
          return item(project.id, projectLabel(project),
            project.isPersonal ? 'Only you' : workspace ? `${workspace.name} · ${workspace.kind}` : 'Shared');
        })}
        {item(SHARED_PROJECT_ID, 'Shared with me', 'Entries shared with you directly')}
      </ul>
      {canCreate ? (
        <Button className="pws-btn--wide" onClick={() => setCreating(true)}><SharedIcon name="plus" />New project</Button>
      ) : null}
      {creating ? (
        <Modal title="New project" onClose={() => setCreating(false)}>
          <NewProjectForm user={user} workspaces={workspaces} projects={projects}
            onCreate={async (...args) => { await onCreate(...args); setCreating(false); }} />
        </Modal>
      ) : null}
    </nav>
  );
}

function NewProjectForm({ user, workspaces, projects, onCreate }: {
  user?: PublicUser;
  workspaces: readonly Workspace[];
  projects: readonly Project[];
  onCreate: (name: string, workspaceId?: Id, description?: string) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [workspaceId, setWorkspaceId] = useState('');
  const { run, pending, error } = useAsyncAction();
  // Offer only non-personal workspaces confirmed creatable (admins: all team workspaces;
  // regular users: team workspaces where they own/created a project). The shared workspace is the default.
  const ownedTeamWorkspaces = new Set(
    projects.filter((project) => !project.isPersonal && user && project.createdBy === user.id)
      .map((project) => project.workspaceId),
  );
  const teamWorkspaces = workspaces.filter((ws) =>
    ws.kind !== 'personal' && (isAdmin(user) || ownedTeamWorkspaces.has(ws.id)));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(() => onCreate(name.trim(), workspaceId || undefined, description.trim() || undefined));
  };

  return (
    <form aria-label="New project" className="pws-form-stack" onSubmit={submit}>
      <ErrorBanner error={error} />
      <Field label="Project name" required autoFocus maxLength={200} value={name} onValueChange={setName} />
      <TextAreaField label="Description (optional)" rows={3} maxLength={PROJECT_DESCRIPTION_MAX}
        value={description} onValueChange={setDescription} />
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
      <div className="pws-actions">
        <Button variant="primary" type="submit" disabled={pending || name.trim() === ''}>Create project</Button>
      </div>
    </form>
  );
}
