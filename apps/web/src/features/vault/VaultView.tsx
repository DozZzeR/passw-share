import { BackupForm } from '../../../../shared/BackupPanel.jsx';
import { GroupTools } from '../../../../shared/GroupTree.jsx';
import { SharedIcon } from '../../../../shared/icons.jsx';
import { apiRequest } from '../../shared/api/client';
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { Id, PublicUser, SecretSummary } from '../../shared/model/types';
import { canProject } from '../../shared/permissions/can';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field } from '../../shared/ui/Field';
import { Modal } from '../../shared/ui/Modal';
import { CopySecretForm } from './CopySecretForm';
import { MoveSecretForm } from './MoveSecretForm';
import { ProjectHeader } from './ProjectHeader';
import { ProjectList } from './ProjectList';
import { SecretForm } from './SecretForm';
import { SecretList } from './SecretList';
import { useReveal } from './useReveal';
import { SHARED_PROJECT_ID, useVault } from './useVault';
import { usePersonalLayout } from './usePersonalLayout';

type Dialog =
  | { kind: 'create' }
  | { kind: 'move'; secret: SecretSummary }
  | { kind: 'copy'; secret: SecretSummary }
  | { kind: 'backup' }
  | null;

interface VaultViewProps {
  user?: PublicUser;
  onManageProject?: (projectId: Id) => void;
}

export function VaultView({ user, onManageProject }: VaultViewProps = {}) {
  const vault = useVault();
  const reveal = useReveal(vault.projectId);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [domainInput, setDomainInput] = useState('');
  const [backup, setBackup] = useState<{ id: string; export: boolean; import: boolean } | null>(null);
  useEffect(() => {
    const id = vault.projectId;
    if (!id || id === SHARED_PROJECT_ID) return;
    let active = true;
    void apiRequest<{ export: boolean; import: boolean }>('/projects/' + encodeURIComponent(id) + '/backup')
      .then(rights => { if (active) setBackup({ id, ...rights }); }).catch(() => { if (active) setBackup(null); });
    return () => { active = false; };
  }, [vault.projectId]);
  const selectedProject = vault.projects.find((p) => p.id === vault.projectId) ?? null;
  const ownPersonal = Boolean(user && selectedProject?.isPersonal && selectedProject.createdBy === user.id);
  const personal = usePersonalLayout(ownPersonal);
  const [editingGroups, setEditingGroups] = useState(false);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const backupRights = backup && backup.id === vault.projectId && (backup.export || backup.import) ? backup : null;
  const canCreateSecret = Boolean(
    vault.projectId && vault.projectId !== SHARED_PROJECT_ID && canProject(selectedProject, 'secretsCreate'),
  );
  const canManageSelectedProject = Boolean(
    selectedProject && !selectedProject.isPersonal && onManageProject && (
      canProject(selectedProject, 'membersManage')
      || canProject(selectedProject, 'accessManage')
      || canProject(selectedProject, 'categoriesManage')
    ),
  );
  const close = () => setDialog(null);
  const reload = () => {
    close();
    reveal.hide();
    void vault.reload();
  };

  const applyFilter = (event: FormEvent) => {
    event.preventDefault();
    reveal.hide();
    vault.setDomain(domainInput);
  };

  const remove = (secret: SecretSummary) => {
    vault.deleteSecret(secret)
      .then(() => {
        reveal.hideIf(secret.id);
      })
      .catch((error: unknown) => vault.setError(error));
  };

  return (
    <div className="pws-vault">
      <ProjectList
        user={user}
        workspaces={vault.workspaces}
        projects={vault.projects} selectedId={vault.projectId}
        onSelect={(id) => {
          close();
          setEditingGroups(false);
          vault.selectProject(id);
        }}
        onCreate={vault.createProject}
      />
      <section aria-label="Vault" className="pws-vault__main">
        <ProjectHeader user={user} shared={vault.projectId === SHARED_PROJECT_ID}
          project={selectedProject}
          onSave={vault.updateProject}>
          {canManageSelectedProject && selectedProject ? (
            <Button onClick={() => onManageProject?.(selectedProject.id)}>Members &amp; access</Button>
          ) : null}
          {backupRights ? (
            <Button onClick={() => setDialog({ kind: 'backup' })}><SharedIcon name="lock" />Backup</Button>
          ) : null}
          {canCreateSecret ? (
            <Button variant="primary" onClick={() => setDialog({ kind: 'create' })}><SharedIcon name="plus" />New secret</Button>
          ) : null}
        </ProjectHeader>
        <ErrorBanner error={vault.error} onReload={reload} onDismiss={() => vault.setError(null)} />
        <div className="pws-vault__toolbar">
          <form aria-label="Filter by domain" onSubmit={applyFilter}>
            <Field
              label="Domain filter" type="search" placeholder="example.com" autoComplete="off"
              value={domainInput} onValueChange={setDomainInput}
              action={<Button type="submit">Apply</Button>}
            />
          </form>
          {personal.layout ? <div className="pws-vault__tools"><GroupTools layout={personal.layout} ready={personal.ready} save={personal.save}
            editing={editingGroups} onEditingChange={setEditingGroups} /></div> : null}
        </div>
        <ErrorBanner error={personal.error} onDismiss={personal.clearError} />
        <SecretList
          filtering={Boolean(vault.domain)}
          groups={personal.layout ? {
            layout: personal.layout, ready: personal.ready, save: personal.save,
            editing: editingGroups, onEditingChange: setEditingGroups, collapsed,
            onToggle: (id) => setCollapsed((list) => list.includes(id) ? list.filter((g) => g !== id) : [...list, id]),
          } : null}
          secrets={vault.secrets} loading={vault.loading} reveal={reveal}
          onUpdate={vault.updateSecret} onReload={reload}
          onMove={(secret) => setDialog({ kind: 'move', secret })}
          onCopy={(secret) => setDialog({ kind: 'copy', secret })}
          onDelete={remove}
        />
        {dialog?.kind === 'create' && vault.projectId ? (
          <Modal title="New secret" onClose={close}>
            <SecretForm
              key="new"
              projectId={vault.projectId}
              onCreate={vault.createSecret}
              onUpdate={async () => undefined}
              onDone={() => setDialog((active) => active === dialog ? null : active)} onReload={reload}
            />
          </Modal>
        ) : null}
        {dialog?.kind === 'backup' && backupRights ? (
          <Modal title="Encrypted backup" onClose={close}>
            <BackupForm key={backupRights.id} allowExport={backupRights.export} allowImport={backupRights.import}
              onRestore={() => void vault.reload()}
              run={(action, body) => apiRequest('/projects/' + encodeURIComponent(backupRights.id) + '/backup/' + action, { method: 'POST', body })} />
          </Modal>
        ) : null}
        {dialog?.kind === 'move' ? (
          <Modal title="Move secret" onClose={close}>
            <MoveSecretForm
              secret={dialog.secret} projects={vault.projects}
              onMove={async (id, input) => {
                await vault.moveSecret(id, input);
                reveal.hideIf(id);
              }}
              onDone={() => setDialog((active) => active === dialog ? null : active)} onReload={reload}
            />
          </Modal>
        ) : null}
        {dialog?.kind === 'copy' ? (
          <Modal title="Copy secret" onClose={close}>
            <CopySecretForm
              secret={dialog.secret} projects={vault.projects}
              onCopy={vault.copySecret}
              onDone={() => setDialog((active) => active === dialog ? null : active)} onReload={reload}
            />
          </Modal>
        ) : null}
      </section>
    </div>
  );
}
