import type { Id, ProjectCapabilities } from '../../shared/model/types';
import { canProject } from '../../shared/permissions/can';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { AccessExplain } from './AccessExplain';
import { CategoryForm } from './CategoryForm';
import { GrantForm } from './GrantForm';
import { GrantList } from './GrantList';
import { MemberForm } from './MemberForm';
import { projectLabel } from '../../../../shared/projects.mjs';
import { useSharing } from './useSharing';

export type SharingSection = 'members' | 'access' | 'settings';

const permissionRows: { key: keyof ProjectCapabilities; label: string; hint: string }[] = [
  { key: 'secretsBrowse', label: 'Browse secrets', hint: 'See entries in this project' },
  { key: 'secretsCreate', label: 'Create secrets', hint: 'Add entries to this project' },
  { key: 'membersManage', label: 'Manage members', hint: 'Add and remove people' },
  { key: 'categoriesManage', label: 'Manage categories', hint: 'Shape the project structure' },
  { key: 'accessManage', label: 'Manage access', hint: 'Grant and revoke data access' },
  { key: 'update', label: 'Edit project', hint: 'Name, description, privileged roles' },
];

/** `?secret=<id>` on the Access tab preselects that secret as the grant target (the card's Share action). */
function secretFromQuery(): Id | undefined {
  return new URLSearchParams(window.location.search).get('secret') ?? undefined;
}

/** One section of a shared vault's administration; the vault page shows it under its tab. */
export function VaultAccessPanel({ projectId, section, onTransferred }: {
  projectId: Id; section: SharingSection;
  /** The viewer handed the project over: their own rights in it changed. */
  onTransferred?: () => void;
}) {
  const sharing = useSharing(projectId);
  const project = sharing.selectedProject;
  const isPersonal = project?.isPersonal === true;

  return (
    <div className="pws-panels">
      <ErrorBanner error={sharing.error} onDismiss={() => sharing.setError(null)} />
      {sharing.loading ? <p role="status">Loading project access…</p> : null}
      {section === 'members' ? (
        <>
          <MemberForm
            key={`mem-${projectId}`}
            members={sharing.members}
            isPersonal={isPersonal}
            forbidden={sharing.membersForbidden}
            canManage={!project || canProject(project, 'membersManage')}
            // `update` is the project admin: the only one who adds members and hands out privileged roles.
            isProjectAdmin={!project || canProject(project, 'update')}
            onCheck={sharing.checkMember}
            onAdd={sharing.addMember}
            onRemove={sharing.removeMember}
            onTransfer={async (userId) => {
              await sharing.transferProject(userId);
              onTransferred?.();
            }}
            roleRequests={sharing.roleRequests}
            onRequest={sharing.requestRole}
            onApprove={sharing.approveRoleRequest}
            onReject={sharing.rejectRoleRequest}
          />
          {project?.capabilities ? (
            <section aria-label="Your permissions">
              <h3>Your permissions</h3>
              <ul className="pws-people">
                {permissionRows.map((row) => {
                  const allowed = project.capabilities?.[row.key] === true;
                  return (
                    <li key={row.key} className={allowed ? 'pws-perm' : 'pws-perm pws-perm--no'}>
                      <span aria-hidden="true" className="pws-perm__mark">{allowed ? '✓' : '✕'}</span>
                      <span className="pws-people__who"><strong>{row.label}</strong><small>{row.hint}</small></span>
                    </li>
                  );
                })}
              </ul>
              <p className="pws-hint">Managing a project never shows its secrets: reading them takes a data grant.</p>
            </section>
          ) : null}
        </>
      ) : null}
      {section === 'access' ? (
        <>
          <GrantForm
            key={`${projectId}:${secretFromQuery() ?? ''}`}
            projectId={projectId}
            isPersonal={isPersonal}
            categories={sharing.categories}
            secrets={sharing.secrets}
            eligiblePrincipals={sharing.eligiblePrincipals}
            initialSecretId={secretFromQuery()}
            onGrant={sharing.createGrant}
          />
          <GrantList
            grants={sharing.grants}
            onRevoke={sharing.revokeGrant}
            projectName={project ? projectLabel(project) : undefined}
            members={sharing.members}
            categories={sharing.categories}
            accessReport={sharing.accessReport}
            agents={sharing.eligiblePrincipals?.agents}
          />
          {!isPersonal ? <AccessExplain report={sharing.accessReport} /> : null}
        </>
      ) : null}
      {section === 'settings' ? (
        <CategoryForm
          key={`cat-${projectId}`}
          categories={sharing.categories}
          forbidden={sharing.categoriesForbidden}
          onCreate={sharing.createCategory}
        />
      ) : null}
    </div>
  );
}
