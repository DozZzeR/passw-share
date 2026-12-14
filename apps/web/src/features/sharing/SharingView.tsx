import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { SelectField } from '../../shared/ui/Field';
import { CategoryForm } from './CategoryForm';
import { GrantForm } from './GrantForm';
import { GrantList } from './GrantList';
import { MemberForm } from './MemberForm';
import { projectLabel } from '../../../../shared/projects.mjs';
import { useSharing } from './useSharing';

export function SharingView() {
  const sharing = useSharing();
  const projectOptions = sharing.projects.map((project) => ({ value: project.id, label: projectLabel(project) }));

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
          <CategoryForm
            key={`cat-${sharing.projectId}`}
            categories={sharing.categories}
            forbidden={sharing.categoriesForbidden}
            onCreate={sharing.createCategory}
          />
          <MemberForm
            key={`mem-${sharing.projectId}`}
            members={sharing.members}
            isPersonal={sharing.selectedProject?.isPersonal}
            forbidden={sharing.membersForbidden}
            onAdd={sharing.addMember}
            onRemove={sharing.removeMember}
          />
        </>
      ) : null}
      <GrantForm
        key={sharing.projectId}
        projectId={sharing.projectId}
        categories={sharing.categories}
        groups={sharing.groups}
        onGrant={sharing.createGrant}
      />
      <GrantList grants={sharing.grants} onRevoke={sharing.revokeGrant} />
    </section>
  );
}
