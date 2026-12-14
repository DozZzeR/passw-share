import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { projectLabel, projectSummary } from '../../../../shared/projects.mjs';
import { projectApi } from '../../shared/api/endpoints';
import type { Id, Project, PublicUser } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field, TextAreaField } from '../../shared/ui/Field';
import { PencilIcon } from '../../shared/ui/icons';
import { PROJECT_DESCRIPTION_MAX } from './ProjectList';

interface ProjectHeaderProps {
  user?: PublicUser;
  project: Project | null;
  /** "Shared with me" is no real project: a fixed title, nothing to edit. */
  shared: boolean;
  onSave: (id: Id, changes: { name?: string; description?: string }) => Promise<void>;
  children?: ReactNode;
}

/**
 * The selected project's title and description over its entries. The owner of a personal vault edits
 * its description; a shared project's project_admin (or a super admin) edits name and description.
 */
export function ProjectHeader({ user, project, shared, onSave, children }: ProjectHeaderProps) {
  const [editing, setEditing] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  const projectId = project?.id;
  const personalOwner = project?.isPersonal ? project.createdBy : null;
  useEffect(() => {
    setEditing(false);
    setCanEdit(false);
    if (!projectId || !user) return;
    if (personalOwner !== null) { setCanEdit(personalOwner === user.id); return; }
    if (user.systemRole === 'super_admin') { setCanEdit(true); return; }
    const controller = new AbortController();
    projectApi.listMembers(projectId, controller.signal).then(
      (members) => setCanEdit(members.some((m) => m.userId === user.id && m.role === 'project_admin')),
      () => undefined,
    );
    return () => controller.abort();
  }, [projectId, personalOwner, user]);

  const title = shared ? 'Shared with me' : project ? projectLabel(project) : '';
  const summary = shared ? 'Entries shared with you directly.' : project ? projectSummary(project) : '';
  return (
    <header className="pws-project-head">
      <div className="pws-project-head__text">
        <h2>{title}</h2>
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
