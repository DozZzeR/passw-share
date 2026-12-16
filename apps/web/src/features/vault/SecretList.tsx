import { useState } from 'react';
import type { Id, SecretPayload, SecretSummary, UpdateSecretInput } from '../../shared/model/types';
import { openableUrl } from '../../shared/model/login-url';
import { Link } from '../../shared/navigation/router';
import { Can, canSecret } from '../../shared/permissions/can';
import { Badge } from '../../shared/ui/Badge';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { CopyIcon, EyeIcon, GoIcon, InfoIcon, PencilIcon } from '../../shared/ui/icons';
import { SecretForm } from './SecretForm';
import { useClipboard } from './useClipboard';
import type { RevealModel } from './useReveal';
import { GroupTree } from '../../../../shared/GroupTree.jsx';
import type { SavedLayout } from '../../../../shared/layout.js';

export interface SecretActions {
  onMove: (secret: SecretSummary) => void;
  onCopy: (secret: SecretSummary) => void;
  onDelete: (secret: SecretSummary) => void;
  onUpdate: (id: Id, input: UpdateSecretInput) => Promise<void>;
  /** 409 from the editor: refetch the list instead of silently overwriting. */
  onReload: () => void;
}

/** Personal groups: present only for the user's own personal project. */
export interface SecretGroups {
  layout: SavedLayout;
  ready: boolean;
  save(layout: SavedLayout): Promise<void>;
  editing: boolean;
  onEditingChange(editing: boolean): void;
  collapsed: readonly string[];
  onToggle(groupId: string): void;
}

interface SecretListProps {
  secrets: readonly SecretSummary[];
  loading: boolean;
  selectedId: Id | null;
  onSelect: (secret: SecretSummary) => void;
  /** Project names, shown per row only in the all-secrets view. */
  vaultName?: (projectId: Id) => string | undefined;
  /** Entries of a personal vault read "Owner" rather than an access level. */
  isPersonal?: (projectId: Id) => boolean;
  groups?: SecretGroups | null;
  filtering?: boolean;
  emptyText?: string;
}

const accessLabels: Record<string, string> = { see: 'See only', read: 'Read', write: 'Write', share: 'Full' };

export function accessLabel(secret: SecretSummary, personal: boolean): string | undefined {
  if (personal) return 'Owner';
  return secret.effectiveAccess ? accessLabels[secret.effectiveAccess] : undefined;
}

/** Metadata only: one compact row per secret. Opening a row shows it in the detail panel. */
export function SecretList({
  secrets, loading, selectedId, onSelect, vaultName, isPersonal, groups, filtering = false, emptyText = 'No secrets here yet.',
}: SecretListProps) {
  const row = (secret: SecretSummary) => {
    const vault = vaultName?.(secret.projectId);
    const access = accessLabel(secret, isPersonal?.(secret.projectId) ?? false);
    return (
      <li key={secret.id} data-testid={`secret-${secret.id}`} className="pws-row" aria-current={secret.id === selectedId ? 'true' : undefined}>
        <button type="button" className="pws-row__open" aria-label={`Open ${secret.title}`} onClick={() => onSelect(secret)}>
          <span className="pws-fav" aria-hidden="true">{(secret.title.trim()[0] ?? '?').toUpperCase()}</span>
          <span className="pws-row__text">
            <strong>{secret.title}</strong>
            {secret.domain ? <small>{secret.domain}</small> : null}
          </span>
          {vault ? <span className="pws-row__vault">{vault}</span> : null}
          {access ? <Badge tone={secret.effectiveAccess === 'see' ? 'neutral' : 'info'}>{access}</Badge> : null}
        </button>
      </li>
    );
  };
  if (loading) return <p role="status">Loading secrets…</p>;
  if (groups && (secrets.length || groups.layout.folders.length || groups.editing)) {
    return <GroupTree items={secrets} {...groups} filtering={filtering} newId={() => crypto.randomUUID()} renderEntry={row} />;
  }
  if (secrets.length === 0) return <p className="pws-hint">{emptyText}</p>;
  return <ul className="pws-rows" aria-label="Secrets">{secrets.map(row)}</ul>;
}

/** The clipboard preference, shared by every card on the page. */
export function ClipboardSetting({ clipboard }: { clipboard: ReturnType<typeof useClipboard> }) {
  return (
    <label className="pws-clipboard-setting">
      <input type="checkbox" checked={clipboard.autoClear} onChange={(e) => clipboard.setAutoClear(e.target.checked)} />
      Clear copied passwords after 45 seconds
    </label>
  );
}

interface SecretCardProps extends SecretActions {
  secret: SecretSummary;
  reveal: RevealModel;
  copy: (value: string) => Promise<void>;
  vault?: string;
  personal?: boolean;
  /** The secret's vault lets this viewer manage grants (its Access tab is open to them). */
  shareable?: boolean;
  /** Narrow screens show the card instead of the list; this returns to it. */
  onClose: () => void;
}

type CopyField = 'url' | 'username' | 'password';

/** The selected secret: metadata, then explicit reveal / details / edit, like the extension card. */
export function SecretCard({
  secret, reveal, copy, vault, personal = false, shareable = false, onClose, onMove, onCopy, onDelete, onUpdate, onReload,
}: SecretCardProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [copyState, setCopyState] = useState<{ field: CopyField; ok: boolean } | null>(null);
  const open = reveal.revealed?.secretId === secret.id ? reveal.revealed : null;
  const failure = reveal.failure?.secretId === secret.id ? reveal.failure.error : null;
  const loginUrl = open?.payload.url;
  const loginPage = openableUrl(loginUrl);

  /** Passwords follow the clipboard auto-clear setting; the login page and username are copied as is. */
  const copyValue = (field: CopyField, value: string) => {
    const write = field === 'password'
      ? copy(value)
      : navigator.clipboard ? navigator.clipboard.writeText(value) : Promise.reject(new Error('Clipboard unavailable'));
    write.then(() => setCopyState({ field, ok: true }), () => setCopyState({ field, ok: false }));
    reveal.extend();
  };

  const copyRow = (field: CopyField, label: string, value: string, secretValue = false) => (
    <button type="button" className="pws-copy" aria-label={`Copy ${label.toLowerCase()}`} title={`Copy ${label.toLowerCase()}`}
      onClick={() => copyValue(field, value)}>
      <CopyIcon />
      {secretValue
        ? <code className="pws-copy__value" data-testid="revealed-password">{value}</code>
        : <span className="pws-copy__value">{value}</span>}
      {copyState?.field === field
        ? <small className="pws-copy__note" role="status">{copyState.ok ? 'Copied.' : 'Copy failed: clipboard unavailable.'}</small>
        : null}
    </button>
  );

  const saved = (input: UpdateSecretInput) => {
    // Back to the details of what was just saved, not to the closed card.
    const payload: SecretPayload = { ...input.payload, ...(input.url ? { url: input.url } : {}) };
    reveal.replace(secret.id, payload, 'details');
  };

  const customFields = open ? Object.entries(open.payload.fields ?? {}).filter(([, value]) => value) : [];
  const allowReveal = canSecret(secret, 'reveal');
  const allowUpdate = canSecret(secret, 'update');
  const allowMove = canSecret(secret, 'move');
  const allowCopy = canSecret(secret, 'copy');
  const allowDelete = canSecret(secret, 'delete');
  // Grants live on the vault's Access tab; this opens it with the secret preselected.
  const allowShare = shareable && !personal && canSecret(secret, 'manageAccess');
  const shareLink = allowShare ? (
    <Link className="pws-btn" to={`/projects/${encodeURIComponent(secret.projectId)}/access?secret=${encodeURIComponent(secret.id)}`}>
      Share…
    </Link>
  ) : null;

  return (
    <section aria-label="Secret details" data-testid={`secret-card-${secret.id}`} className="pws-secret pws-detail" data-view={open?.view ?? 'closed'}>
      <div className="pws-secret__head">
        <button type="button" className="pws-btn pws-btn--ghost pws-btn--sm pws-detail__back" aria-label="Back to list" onClick={onClose}>← Back</button>
        <span className="pws-fav" aria-hidden="true">{(secret.title.trim()[0] ?? '?').toUpperCase()}</span>
        <strong>{secret.title}</strong>
        {secret.domain ? <span className="pws-secret__domain">{secret.domain}</span> : null}

        {secret.effectiveAccess === 'see' ? <Badge>see only</Badge> : null}
        {secret.knownBy?.length ? (
          <span className="pws-secret__known-by" data-testid={`known-by-${secret.id}`}>
            <Badge>Has access ({secret.knownBy.length}): {secret.knownBy.map((u) => u.name).join(', ')}</Badge>
          </span>
        ) : null}
      </div>
      <div className="pws-secret__actions">
        {loginPage ? (
          <a className="pws-btn pws-btn--icon" href={loginPage} target="_blank" rel="noopener noreferrer"
            aria-label="Open login page" title={loginPage}>
            <GoIcon />
          </a>
        ) : null}
        {open?.view === 'secret' ? (
          <Button className="pws-btn--icon" aria-label="Details" title="Details" onClick={() => reveal.setView(secret.id, 'details')}>
            <InfoIcon />
          </Button>
        ) : null}
        {open?.view === 'details' && allowUpdate ? (
          <Button className="pws-btn--icon" aria-label="Edit" title="Edit" onClick={() => reveal.setView(secret.id, 'edit')}>
            <PencilIcon />
          </Button>
        ) : null}
        {open ? (
          <Button className="pws-btn--icon" aria-label="Hide" title="Hide" onClick={reveal.hide}>
            <EyeIcon crossed />
          </Button>
        ) : (
          <Can allowed={allowReveal}>
            <Button className="pws-btn--icon" aria-label="Reveal" title="Reveal"
              disabled={reveal.pendingId === secret.id} onClick={() => void reveal.reveal(secret.id)}>
              <EyeIcon />
            </Button>
          </Can>
        )}
      </div>

      {open?.view === 'secret' ? (
        <div className="pws-secret__body">
          {secret.username ? copyRow('username', 'Username', secret.username) : null}
          {copyRow('password', 'Password', open.payload.password, true)}
        </div>
      ) : null}

      {open?.view === 'details' ? (
        <div className="pws-secret__body">
          <dl className="pws-secret__fields" aria-label="Details">
            {loginUrl ? <div><dt>Login page</dt><dd>{copyRow('url', 'Login page', loginUrl)}</dd></div> : null}
            {secret.username ? <div><dt>Username</dt><dd>{copyRow('username', 'Username', secret.username)}</dd></div> : null}
            <div><dt>Password</dt><dd>{copyRow('password', 'Password', open.payload.password, true)}</dd></div>
            {open.payload.notes ? <div><dt>Notes</dt><dd className="pws-secret__notes">{open.payload.notes}</dd></div> : null}
            {customFields.map(([name, value]) => (
              <div key={name}><dt>{name}</dt><dd className="pws-secret__notes">{value}</dd></div>
            ))}
            <div><dt>Version</dt><dd>v{secret.version}</dd></div>
          </dl>
          {(allowMove || allowCopy || allowDelete || allowShare) ? (
            <div className="pws-actions">
              {shareLink}
              <Can allowed={allowMove}>
                <Button onClick={() => onMove(secret)}>Move</Button>
              </Can>
              <Can allowed={allowCopy}>
                <Button onClick={() => onCopy(secret)}>Copy to…</Button>
              </Can>
              <Can allowed={allowDelete}>
                {confirmDelete ? (
                  <>
                    <Button variant="danger" onClick={() => onDelete(secret)}>Confirm delete</Button>
                    <Button onClick={() => setConfirmDelete(false)}>Cancel</Button>
                  </>
                ) : (
                  <Button variant="danger" onClick={() => setConfirmDelete(true)}>Delete</Button>
                )}
              </Can>
            </div>
          ) : null}
        </div>
      ) : null}

      {open?.view === 'edit' && allowUpdate ? (
        <div className="pws-secret__body" onInput={reveal.extend}>
          <SecretForm
            projectId={secret.projectId} secret={secret} revealedPayload={open.payload}
            onCreate={async () => undefined}
            onUpdate={async (id, input) => {
              await onUpdate(id, input);
              saved(input);
            }}
            onDone={() => reveal.setView(secret.id, 'details')}
            onReload={onReload}
          />
        </div>
      ) : null}
      {!open ? (
        <div className="pws-secret__body">
          <dl className="pws-facts" aria-label="Overview">
            {vault ? <div><dt>Project</dt><dd>{vault}</dd></div> : null}
            {accessLabel(secret, personal) ? <div><dt>Access</dt><dd><Badge tone="info">{accessLabel(secret, personal)}</Badge></dd></div> : null}
            <div><dt>Version</dt><dd>v{secret.version}</dd></div>
          </dl>
          <p className="pws-hint">
            {allowReveal ? 'Login and password stay hidden until you reveal them.' : 'You can see that this entry exists, but not open it.'}
          </p>
          {shareLink ? <div className="pws-actions">{shareLink}</div> : null}
        </div>
      ) : null}
      <ErrorBanner error={failure} />
    </section>
  );
}
