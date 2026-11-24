import type { AccessGrant, Id } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Badge } from '../../shared/ui/Badge';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';

interface GrantListProps {
  grants: readonly AccessGrant[];
  onRevoke: (id: Id) => Promise<void>;
}

/** Grants loaded from GET /grants for the selected project (only visible when actor has share). */
export function GrantList({ grants, onRevoke }: GrantListProps) {
  const { run, pending, error } = useAsyncAction();
  if (grants.length === 0) return <p>No grants for this project.</p>;
  return (
    <section aria-label="Issued grants">
      <ErrorBanner error={error} />
      <ul>
        {grants.map((grant) => (
          <li key={grant.id} data-testid={`grant-${grant.id}`}>
            {grant.targetType}:{grant.targetId} → {grant.principalType}:{grant.principalId}{' '}
            <Badge>{grant.level}</Badge>
            {grant.revokedAt ? (
              <Badge tone="warn">revoked</Badge>
            ) : (
              <Button variant="danger" disabled={pending} onClick={() => void run(() => onRevoke(grant.id))}>
                Revoke
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
