import { projectLabel } from '../../../../shared/projects.mjs';
import type { Id } from '../../shared/model/types';
import { canProject } from '../../shared/permissions/can';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { SelectField } from '../../shared/ui/Field';
import { AccessExplain } from './AccessExplain';
import { CategoryForm } from './CategoryForm';
import { GrantForm } from './GrantForm';
import { GrantList } from './GrantList';
import { MemberForm } from './MemberForm';
import { useSharing } from './useSharing';

export function SharingView({ initialProjectId }: { initialProjectId?: Id } = {}) {
  const sharing = useSharing(initialProjectId);
  const projectOptions = sharing.projects.map((project) => ({ value: project.id, label: projectLabel(project) }));
  const project = sharing.selectedProject;
  const isPersonal = project?.isPersonal === true;
  const canCategories = !project || canProject(project, 'categoriesManage');
  const canMembers = !project || canProject(project, 'membersManage');
  const canAccess = !project || canProject(project, 'accessManage');
  // `update` is project_admin or super_admin: the same actors that may hand out privileged project roles.
  const canPrivileged = !project || canProject(project, 'update');

  return (
    <section aria-label="Sharing" className="pws-sharing">
      <ErrorBanner error={sharing.error} onDismiss={() => sharing.setError(null)} />
      {projectOptions.length > 0 ? (
        <SelectField label="Project" value={sharing.projectId} onValueChange={sharing.setProjectId} options={projectOptions} />
      ) : (
        <p>No projects available.</p>
      )}
      {sharing.loading ? <p role="status">Loading project access…</p> : null}
      {sharing.projectId ? (
        <>
          {canCategories ? (
            <CategoryForm
              key={`cat-${sharing.projectId}`}
              categories={sharing.categories}
              forbidden={sharing.categoriesForbidden}
              onCreate={sharing.createCategory}
            />
          ) : null}
          <MemberForm
            key={`mem-${sharing.projectId}`}
            members={sharing.members}
            isPersonal={isPersonal}
            forbidden={sharing.membersForbidden}
            canManage={canMembers}
            canManagePrivileged={canPrivileged}
            onAdd={sharing.addMember}
            onRemove={sharing.removeMember}
          />
        </>
      ) : null}
      {(isPersonal || canAccess) ? (
        <GrantForm
          key={sharing.projectId}
          projectId={sharing.projectId}
          isPersonal={isPersonal}
          categories={sharing.categories}
          groups={sharing.groups}
          eligiblePrincipals={sharing.eligiblePrincipals}
          onGrant={sharing.createGrant}
        />
      ) : null}
      {(canAccess || sharing.grants.length > 0) ? (
        <GrantList
          grants={sharing.grants}
          onRevoke={sharing.revokeGrant}
          projectName={project ? projectLabel(project) : undefined}
          members={sharing.members}
          groups={sharing.groups}
          categories={sharing.categories}
          accessReport={sharing.accessReport}
        />
      ) : null}
      {canAccess && !isPersonal ? <AccessExplain report={sharing.accessReport} /> : null}
    </section>
  );
}
