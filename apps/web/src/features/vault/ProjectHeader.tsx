import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { projectLabel, projectSummary } from '../../../../shared/projects.mjs';
import { canProject } from '../../shared/permissions/can';
import { Badge } from '../../shared/ui/Badge';
import type { Id, Project, PublicUser } from '../../shared/model/types';
import { roleLabel } from '../../shared/model/roles';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field, TextAreaField } from '../../shared/ui/Field';
import { PencilIcon } from '../../shared/ui/icons';
import { PROJECT_DESCRIPTION_MAX } from './NewVaultDialog';

interface ProjectHeaderProps {
  user?: PublicUser;
  /** null: the all-secrets view, a fixed title and nothing to edit. */
  project: Project | null;
  onSave: (id: Id, changes: { name?: string; description?: string }) => Promise<void>;
  children?: ReactNode;
}

/**
 * The page title over a vault: name, description, the viewer's role, and the page actions. The owner of
 * a personal vault edits its description; a vault admin (or a super admin) edits name and description.
 */
export function ProjectHeader({ user, project, onSave, children }: ProjectHeaderProps) {
  const [editing, setEditing] = useState(false);
  const projectId = project?.id;
  useEffect(() => setEditing(false), [projectId]);
  const canEdit = Boolean(project && user && (project.isPersonal ? project.createdBy === user.id : canProject(project, 'update')));
  const title = project ? projectLabel(project) : 'All secrets';
  const summary = project ? projectSummary(project) : 'Everything you can open, across all your projects.';
  const role = project?.membershipRole;
  return (
    <header className="pws-project-head">
      <div className="pws-project-head__text">
        <div className="pws-project-head__title">
          <h2>{title}</h2>
          {role ? <Badge>{roleLabel(role)}</Badge> : null}
          {project && !project.isPersonal && canProject(project, 'secretsCreate') ? <Badge tone="info">Write access</Badge> : null}
        </div>
        {!editing && summary ? <p className="pws-project-head__desc">{summary}</p> : null}
      </div>
      {project && canEdit && !editing ? (
        <Button className="pws-btn--icon pws-btn--ghost" aria-label="Edit project" title="Edit project" onClick={() => setEditing(true)}>
          <PencilIcon />
        </Button>
      ) : null}
      <div className="pws-project-head__tools">{children}</div>
      {project && editing ? <EditProject project={project} onCancel={() => setEditing(false)}
        onSave={async (changes) => { await onSave(project.id, changes); setEditing(false); }} /> : null}
    </header>
  );
}

function EditProject({ project, onSave, onCancel }: {
  project: Project;
  onSave: (changes: { name?: string; description?: string }) => Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description ?? '');
  const { run, pending, error } = useAsyncAction();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(() => onSave({
      ...(!project.isPersonal && name.trim() !== project.name ? { name: name.trim() } : {}),
      description: description.trim(),
    }));
  };
  return (
    <form aria-label="Edit project" className="pws-project-head__edit pws-form-stack" onSubmit={submit}>
      <ErrorBanner error={error} />
      {!project.isPersonal ? <Field label="Project name" required maxLength={200} value={name} onValueChange={setName} /> : null}
      <TextAreaField label="Description" rows={2} autoFocus maxLength={PROJECT_DESCRIPTION_MAX} value={description} onValueChange={setDescription} />
      <div className="pws-actions">
        <Button variant="primary" type="submit" disabled={pending || (!project.isPersonal && !name.trim())}>Save</Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
