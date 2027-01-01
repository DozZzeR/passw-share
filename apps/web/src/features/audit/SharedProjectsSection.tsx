import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { adminApi, projectApi } from '../../shared/api/endpoints';
import type { Id, ManagedProject, PublicUser } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Badge } from '../../shared/ui/Badge';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { SelectField } from '../../shared/ui/Field';

/**
 * Server admins see who runs each shared project and may delete it, without reading it. A super admin
 * may also hand it to another of its members, who see it coming for three days and whose admin may
 * cancel it: people get into a project only through its own admin.
 */
export function SharedProjectsSection({ currentUser, users }: { currentUser: PublicUser; users: readonly PublicUser[] }) {
  const [projects, setProjects] = useState<ManagedProject[]>([]);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [targets, setTargets] = useState<Record<Id, Id>>({});
  const [confirming, setConfirming] = useState<Id | null>(null);
  const { run, pending, error } = useAsyncAction();

  useEffect(() => {
    const controller = new AbortController();
    adminApi.listProjects(controller.signal).then(
      (projectList) => {
        if (!controller.signal.aborted) setProjects(projectList);
      },
      (caught: unknown) => { if (!controller.signal.aborted) setLoadError(caught); },
    );
    return () => controller.abort();
  }, []);

  const nameOf = (id: Id) => users.find((user) => user.id === id)?.email ?? id;
  const mayTransfer = currentUser.systemRole === 'super_admin';
  const candidatesFor = (project: ManagedProject) => users.filter((user) =>
    user.status === 'active' && user.id !== currentUser.id &&
    project.members.some((member) => member.userId === user.id && member.role !== 'project_admin'));

  const transfer = (event: FormEvent, project: ManagedProject) => {
    event.preventDefault();
    const userId = targets[project.id];
    if (!userId) return;
    void run(async () => {
      const transfer = await adminApi.transferProject(project.id, userId);
      setProjects((list) => list.map((item) => (item.id === project.id ? { ...item, transfer } : item)));
      setTargets((current) => ({ ...current, [project.id]: '' }));
    });
  };

  const cancelTransfer = (project: ManagedProject) => {
    void run(async () => {
      await projectApi.cancelTransfer(project.id);
      setProjects((list) => list.map(({ transfer: pending, ...item }) =>
        (item.id === project.id || !pending ? item : { ...item, transfer: pending })));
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
    <section aria-label="Projects">
      <h3>Projects</h3>
      <p className="pws-hint">You manage ownership here; secrets stay visible only to project members.</p>
      <ErrorBanner error={loadError ?? error} />
      {projects.length === 0 ? <p className="pws-hint">No shared projects yet.</p> : null}
      <ul aria-label="Shared project list">
        {projects.map((project) => {
          const candidates = mayTransfer && !project.transfer ? candidatesFor(project) : [];
          const owners = project.members.filter((member) => member.role === 'project_admin');
          return (
            <li key={project.id} data-testid={`managed-project-${project.id}`}>
              <strong>{project.name}</strong>
              <Badge tone="info">{project.members.length} members</Badge>
              <span className="pws-hint">
                Admins: {owners.length > 0 ? owners.map((member) => nameOf(member.userId)).join(', ') : 'none'}
              </span>
              <form aria-label={`Manage ${project.name}`} onSubmit={(event) => transfer(event, project)}>
              {candidates.length > 0 ? (
                <SelectField
                  label={`New owner for ${project.name}`}
                  value={targets[project.id] ?? ''}
                  onValueChange={(value) => setTargets((current) => ({ ...current, [project.id]: value }))}
                  options={[
                    { value: '', label: 'Choose a member' },
                    ...candidates.map((user) => ({ value: user.id, label: user.email })),
                  ]}
                />
              ) : project.transfer ? (
                <p role="status">
                  {nameOf(project.transfer.toUserId)} becomes the project admin on {new Date(project.transfer.dueAt).toLocaleString()}.
                  Members see this, and the current admin may cancel it.
                </p>
              ) : mayTransfer ? (
                <p className="pws-hint">No other member to transfer this project to.</p>
              ) : null}
              <div className="pws-actions">
                {candidates.length > 0 ? (
                  <Button type="submit" disabled={pending || !targets[project.id]}>Transfer in 3 days</Button>
                ) : null}
                {project.transfer && mayTransfer ? (
                  <Button disabled={pending} onClick={() => cancelTransfer(project)}>Cancel transfer</Button>
                ) : null}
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
