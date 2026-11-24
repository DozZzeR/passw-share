import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { SelectField } from '../../shared/ui/Field';
import { CategoryForm } from './CategoryForm';
import { GrantForm } from './GrantForm';
import { GrantList } from './GrantList';
import { MemberForm } from './MemberForm';
import { useSharing } from './useSharing';

export function SharingView() {
  const sharing = useSharing();
  const projectOptions = sharing.projects.map((project) => ({ value: project.id, label: project.name }));

  return (
    <section aria-label="Sharing" className="pws-sharing">
      <ErrorBanner error={sharing.error} onDismiss={() => sharing.setError(null)} />
      {projectOptions.length > 0 ? (
        <SelectField label="Project" value={sharing.projectId} onValueChange={sharing.setProjectId} options={projectOptions} />
      ) : (
        <p>No projects available.</p>
      )}
      {sharing.projectId ? (
        <>
          <CategoryForm categories={sharing.categories} onCreate={sharing.createCategory} />
          <MemberForm members={sharing.members} onAdd={sharing.addMember} />
        </>
      ) : null}
      <GrantForm projectId={sharing.projectId} categories={sharing.categories} onGrant={sharing.createGrant} />
      <GrantList grants={sharing.grants} onRevoke={sharing.revokeGrant} />
    </section>
  );
}
