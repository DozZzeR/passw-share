import { useState } from 'react';
import type { FormEvent } from 'react';
import { isAdmin } from '../../shared/model/types';
import type { Id, Project, PublicUser, Workspace } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field, SelectField, TextAreaField } from '../../shared/ui/Field';
import { Modal } from '../../shared/ui/Modal';

export const PROJECT_DESCRIPTION_MAX = 500;

interface NewVaultDialogProps {
  user?: PublicUser;
  workspaces?: readonly Workspace[];
  projects: readonly Project[];
  onCreate: (name: string, workspaceId?: Id, description?: string) => Promise<void>;
  onClose: () => void;
}

/** "New project": a shared vault in one of the user's team workspaces (default: the server's shared one). */
export function NewVaultDialog({ user, workspaces = [], projects, onCreate, onClose }: NewVaultDialogProps) {
  return (
    <Modal title="New project" onClose={onClose}>
      <NewProjectForm user={user} workspaces={workspaces} projects={projects}
        onCreate={async (...args) => { await onCreate(...args); onClose(); }} />
    </Modal>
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
            { value: '', label: 'Projects (default)' },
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
