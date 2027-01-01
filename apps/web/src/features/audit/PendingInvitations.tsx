import { useEffect, useState } from 'react';
import { adminApi } from '../../shared/api/endpoints';
import type { PendingInvitation } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';

/** Invitations nobody has used yet. `version` changes when a new one was made. */
export function PendingInvitations({ version }: { version: number }) {
  const [invitations, setInvitations] = useState<PendingInvitation[]>([]);
  const [loadError, setLoadError] = useState<unknown>(null);
  const { run, pending, error } = useAsyncAction();

  useEffect(() => {
    let active = true;
    adminApi.listInvitations().then(
      (list) => {
        if (!active) return;
        setInvitations(list);
        setLoadError(null);
      },
      (caught: unknown) => { if (active) setLoadError(caught); },
    );
    return () => {
      active = false;
    };
  }, [version]);

  if (!invitations.length) return loadError ? <ErrorBanner error={loadError} /> : null;
  return (
    <>
      <h4>Open invitations</h4>
      <ErrorBanner error={error ?? loadError} />
      <ul aria-label="Open invitations" className="pws-list">
        {invitations.map((invitation) => (
          <li key={invitation.id}>
            <span>
              {invitation.email}
              <small className="pws-hint">
                {' '}{invitation.invitedByName ? `Invited by ${invitation.invitedByName}, valid` : 'Valid'} until{' '}
                {new Date(invitation.expiresAt).toLocaleString()}
              </small>
            </span>
            <Button
              disabled={pending} aria-label={`Revoke invitation for ${invitation.email}`}
              onClick={() => void run(async () => {
                await adminApi.revokeInvitation(invitation.id);
                setInvitations((list) => list.filter((item) => item.id !== invitation.id));
              })}
            >
              Revoke
            </Button>
          </li>
        ))}
      </ul>
    </>
  );
}
