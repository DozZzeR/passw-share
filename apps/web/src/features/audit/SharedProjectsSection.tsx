import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { adminApi } from '../../shared/api/endpoints';
import type { Id, ManagedProject, PublicUser } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Badge } from '../../shared/ui/Badge';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { SelectField } from '../../shared/ui/Field';

/**
 * Server admins manage shared projects without reading them: who owns a project, handing it to
 * someone else, and deleting it. A plain admin cannot hand a project to themselves.
 */
export function SharedProjectsSection({ currentUser }: { currentUser: PublicUser }) {
  const [projects, setProjects] = useState<ManagedProject[]>([]);
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [targets, setTargets] = useState<Record<Id, Id>>({});
  const [confirming, setConfirming] = useState<Id | null>(null);
  const { run, pending, error } = useAsyncAction();

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([adminApi.listProjects(controller.signal), adminApi.listUsers(controller.signal)]).then(
      ([projectList, userList]) => {
        if (controller.signal.aborted) return;
        setProjects(projectList);
        setUsers(userList);
      },
      (caught: unknown) => { if (!controller.signal.aborted) setLoadError(caught); },
    );
    return () => controller.abort();
  }, []);

  const nameOf = (id: Id) => users.find((user) => user.id === id)?.email ?? id;
  const candidates = users.filter((user) => user.status === 'active' &&
    (user.id !== currentUser.id || currentUser.systemRole === 'super_admin'));

  const transfer = (event: FormEvent, project: ManagedProject) => {
    event.preventDefault();
    const userId = targets[project.id];
    if (!userId) return;
    void run(async () => {
      const saved = await adminApi.transferProject(project.id, userId);
      setProjects((list) => list.map((item) => (item.id === saved.id ? saved : item)));
    });
  };

  const remove = (project: ManagedProject) => {
    void run(async () => {
      await adminApi.deleteProject(project.id);
      setProjects((list) => list.filter((item) => item.id !== project.id));
      setConfirming(null);
    });
  };

  return (
    <section aria-label="Shared projects">
      <h3>Shared projects</h3>
      <p className="pws-hint">You manage ownership here; secrets stay visible only to project members.</p>
      <ErrorBanner error={loadError ?? error} />
      {projects.length === 0 ? <p className="pws-hint">No shared projects yet.</p> : null}
      <ul aria-label="Shared project list">
        {projects.map((project) => {
          const owners = project.members.filter((member) => member.role === 'project_admin');
          return (
            <li key={project.id} data-testid={`managed-project-${project.id}`}>
              <strong>{project.name}</strong>
              <Badge tone="info">{project.members.length} members</Badge>
              <span className="pws-hint">
                Admins: {owners.length > 0 ? owners.map((member) => nameOf(member.userId)).join(', ') : 'none'}
              </span>
              <form aria-label={`Manage ${project.name}`} onSubmit={(event) => transfer(event, project)}>
              <SelectField
                label={`New owner for ${project.name}`}
                value={targets[project.id] ?? ''}
                onValueChange={(value) => setTargets((current) => ({ ...current, [project.id]: value }))}
                options={[
                  { value: '', label: 'Choose a user' },
                  ...candidates.map((user) => ({ value: user.id, label: user.email })),
                ]}
              />
              <div className="pws-actions">
                <Button type="submit" disabled={pending || !targets[project.id]}>Transfer</Button>
                {confirming === project.id ? (
                  <>
                    <Button variant="danger" disabled={pending} onClick={() => remove(project)}>
                      Confirm delete {project.name} and all its secrets
                    </Button>
                    <Button disabled={pending} onClick={() => setConfirming(null)}>Cancel</Button>
                  </>
                ) : (
                  <Button variant="danger" disabled={pending} onClick={() => setConfirming(project.id)}>
                    Delete project
                  </Button>
                )}
              </div>
              </form>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
