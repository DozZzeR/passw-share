import type { AccessGrant, Category, Id, ProjectAccessReport, ProjectMember } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Badge } from '../../shared/ui/Badge';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';

interface GrantListProps {
  grants: readonly AccessGrant[];
  onRevoke: (id: Id) => Promise<void>;
  /** Optional lookups that turn ids into names; unknown ids fall back to a short id. */
  projectName?: string;
  members?: readonly ProjectMember[];
  categories?: readonly Category[];
  accessReport?: ProjectAccessReport | null;
  agents?: readonly { id: Id; name: string }[];
}

const shortId = (id: Id) => (id.length > 12 ? `${id.slice(0, 8)}…` : id);

/** Grants loaded from GET /grants for the selected project (only visible when actor has share). */
export function GrantList({
  grants, onRevoke, projectName, members = [], categories = [], accessReport, agents = [],
}: GrantListProps) {
  const { run, pending, error } = useAsyncAction();
  // The access report already resolved secret titles for every grant it lists.
  const reportTargets = new Map<Id, string>();
  for (const member of accessReport?.members ?? []) {
    for (const source of member.sources) {
      if (source.grantId && source.targetName) reportTargets.set(source.grantId, source.targetName);
    }
  }
  const who = (grant: AccessGrant) => {
    switch (grant.principalType) {
      case 'user': {
        const member = members.find((m) => m.userId === grant.principalId);
        const agent = agents.find((a) => a.id === grant.principalId);
        if (agent) return `AI agent: ${agent.name}`;
        return member?.name ?? member?.email ?? `User ${shortId(grant.principalId)}`;
      }
      default:
        return `Role: ${grant.principalId.split(':')[1] ?? shortId(grant.principalId)}`;
    }
  };
  const what = (grant: AccessGrant) => {
    const name = grant.targetType === 'project'
      ? projectName
      : grant.targetType === 'category'
        ? categories.find((c) => c.id === grant.targetId)?.name
        : undefined;
    return `${grant.targetType}: ${name ?? reportTargets.get(grant.id) ?? shortId(grant.targetId)}`;
  };

  return (
    <section aria-label="Issued grants">
      <h3>Grants</h3>
      <ErrorBanner error={error} />
      {grants.length === 0 ? <p className="pws-hint">No grants in this project.</p> : (
        <ul className="pws-people">
          {grants.map((grant) => (
            <li key={grant.id} data-testid={`grant-${grant.id}`}>
              <span className="pws-people__who">
                <strong>{who(grant)}</strong>
                <small title={`${grant.targetType}:${grant.targetId}`}>{what(grant)}</small>
                <span className="pws-people__tags">
                  <Badge tone="info">{grant.level}</Badge>
                  {grant.revokedAt ? <Badge tone="warn">revoked</Badge> : null}
                </span>
              </span>
              {grant.revokedAt ? null : (
                <Button
                  variant="danger" className="pws-btn--sm" disabled={pending}
                  onClick={() => void run(() => onRevoke(grant.id))}
                >
                  Revoke
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
