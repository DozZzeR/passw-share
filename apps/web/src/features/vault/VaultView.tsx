import { BackupForm } from '../../../../shared/BackupPanel.jsx';
import { GroupTools } from '../../../../shared/GroupTree.jsx';
import { SharedIcon } from '../../../../shared/icons.jsx';
import { projectLabel } from '../../../../shared/projects.mjs';
import { apiRequest } from '../../shared/api/client';
import { useEffect, useMemo, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type { Id, PublicUser, SecretSummary } from '../../shared/model/types';
import { canProject } from '../../shared/permissions/can';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field } from '../../shared/ui/Field';
import { Modal } from '../../shared/ui/Modal';
import { CopySecretForm } from './CopySecretForm';
import { MoveSecretForm } from './MoveSecretForm';
import { ProjectHeader } from './ProjectHeader';
import { SecretForm } from './SecretForm';
import { ClipboardSetting, SecretCard, SecretList } from './SecretList';
import { useClipboard } from './useClipboard';
import { useReveal } from './useReveal';
import { ALL_SECRETS_ID, useVault } from './useVault';
import { usePersonalLayout } from './usePersonalLayout';

type Dialog =
  | { kind: 'create' }
  | { kind: 'move'; secret: SecretSummary }
  | { kind: 'copy'; secret: SecretSummary }
  | { kind: 'backup' }
  | null;

interface VaultViewProps {
  user?: PublicUser;
  /** A vault id, or ALL_SECRETS_ID for every secret the user can see. */
  projectId: Id;
  /** Tabs under the title (a shared vault's Secrets / Members / Access / Settings). */
  tabs?: ReactNode;
  /** Another tab's content in place of the secret list. */
  children?: ReactNode;
  /** Name or description changed: the navigation shows vault names too. */
  onProjectsChanged?: () => void;
}

/** One vault (or all secrets): title and actions, then the list beside the selected secret's card. */
export function VaultView({ user, projectId, tabs, children, onProjectsChanged }: VaultViewProps) {
  const vault = useVault(projectId);
  const reveal = useReveal(projectId);
  const clipboard = useClipboard();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<Id | null>(null);
  const [backup, setBackup] = useState<{ id: string; export: boolean; import: boolean } | null>(null);
  const allScope = projectId === ALL_SECRETS_ID;
  useEffect(() => {
    setSelectedId(null);
    setDialog(null);
    setSearch('');
  }, [projectId]);
  useEffect(() => {
    if (allScope) return;
    let active = true;
    void apiRequest<{ export: boolean; import: boolean }>('/projects/' + encodeURIComponent(projectId) + '/backup')
      .then(rights => { if (active) setBackup({ id: projectId, ...rights }); }).catch(() => { if (active) setBackup(null); });
    return () => { active = false; };
  }, [projectId, allScope]);
  const selectedProject = allScope ? null : vault.projects.find((p) => p.id === projectId) ?? null;
  const ownPersonal = Boolean(user && selectedProject?.isPersonal && selectedProject.createdBy === user.id);
  const personal = usePersonalLayout(ownPersonal);
  const [editingGroups, setEditingGroups] = useState(false);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const backupRights = backup && backup.id === projectId && (backup.export || backup.import) ? backup : null;
  const canCreateSecret = Boolean(selectedProject && canProject(selectedProject, 'secretsCreate'));
  const vaultNames = useMemo(() => new Map(vault.projects.map((p) => [p.id, projectLabel(p)])), [vault.projects]);
  const query = search.trim().toLowerCase();
  const shown = useMemo(() => (query
    ? vault.secrets.filter((secret) => [secret.title, secret.domain, secret.username, vaultNames.get(secret.projectId)]
      .some((value) => value?.toLowerCase().includes(query)))
    : vault.secrets), [vault.secrets, query, vaultNames]);
  const personalIds = useMemo(() => new Set(vault.projects.filter((p) => p.isPersonal).map((p) => p.id)), [vault.projects]);
  const selected = vault.secrets.find((secret) => secret.id === selectedId) ?? null;
  const close = () => setDialog(null);
  const reload = () => {
    close();
    reveal.hide();
    void vault.reload();
  };

  const select = (secret: SecretSummary) => {
    if (secret.id !== selectedId) reveal.hide();
    setSelectedId(secret.id);
  };

  const remove = (secret: SecretSummary) => {
    vault.deleteSecret(secret)
      .then(() => {
        reveal.hideIf(secret.id);
        setSelectedId(null);
      })
      .catch((error: unknown) => vault.setError(error));
  };

  return (
    <section aria-label="Project" className="pws-page">
      <ProjectHeader user={user} project={selectedProject}
        onSave={async (id, changes) => { await vault.updateProject(id, changes); onProjectsChanged?.(); }}>
        {!children && backupRights ? (
          <Button onClick={() => setDialog({ kind: 'backup' })}><SharedIcon name="lock" />Backup</Button>
        ) : null}
        {!children && canCreateSecret ? (
          <Button variant="primary" onClick={() => setDialog({ kind: 'create' })}><SharedIcon name="plus" />New secret</Button>
        ) : null}
      </ProjectHeader>
      {tabs}
      {children ?? (
        <>
          <ErrorBanner error={vault.error} onReload={reload} onDismiss={() => vault.setError(null)} />
          <div className="pws-vault__toolbar">
            <form aria-label="Search secrets" role="search" onSubmit={(event: FormEvent) => event.preventDefault()}>
              <Field
                label="Search" type="search" placeholder="Name, site or login" autoComplete="off"
                value={search} onValueChange={setSearch}
              />
            </form>
            {personal.layout ? <div className="pws-vault__tools"><GroupTools layout={personal.layout} ready={personal.ready} save={personal.save}
              editing={editingGroups} onEditingChange={setEditingGroups} /></div> : null}
          </div>
          <ErrorBanner error={personal.error} onDismiss={personal.clearError} />
          <div className="pws-master" data-detail={selected ? 'open' : 'closed'}>
            <div className="pws-master__list">
              <SecretList
                filtering={Boolean(query)}
                groups={personal.layout ? {
                  layout: personal.layout, ready: personal.ready, save: personal.save,
                  editing: editingGroups, onEditingChange: setEditingGroups, collapsed,
                  onToggle: (id) => setCollapsed((list) => list.includes(id) ? list.filter((g) => g !== id) : [...list, id]),
                } : null}
                secrets={shown} loading={vault.loading}
                selectedId={selectedId} onSelect={select}
                isPersonal={(id) => personalIds.has(id)}
                vaultName={allScope ? (id) => vaultNames.get(id) : undefined}
                emptyText={query ? 'Nothing matches the search.' : allScope ? 'No secrets you can open yet.' : 'No secrets in this project yet.'}
              />
            </div>
            <div className="pws-master__detail">
              {selected ? (
                <SecretCard
                  key={selected.id}
                  secret={selected} reveal={reveal} copy={clipboard.copy}
                  vault={vaultNames.get(selected.projectId)}
                  personal={personalIds.has(selected.projectId)}
                  shareable={canProject(vault.projects.find((p) => p.id === selected.projectId) ?? null, 'accessManage')}
                  onClose={() => { reveal.hide(); setSelectedId(null); }}
                  onUpdate={vault.updateSecret} onReload={reload}
                  onMove={(secret) => setDialog({ kind: 'move', secret })}
                  onCopy={(secret) => setDialog({ kind: 'copy', secret })}
                  onDelete={remove}
                />
              ) : vault.secrets.length > 0 ? (
                <p className="pws-hint pws-master__empty">Select a secret to see its details.</p>
              ) : null}
              <ClipboardSetting clipboard={clipboard} />
            </div>
          </div>
        </>
      )}
      {dialog?.kind === 'create' && selectedProject ? (
        <Modal title="New secret" onClose={close}>
          <SecretForm
            key="new"
            projectId={selectedProject.id}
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
  );
}
