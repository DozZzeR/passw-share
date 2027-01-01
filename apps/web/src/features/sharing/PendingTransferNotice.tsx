import { useEffect, useState } from 'react';
import { projectApi } from '../../shared/api/endpoints';
import type { Id, ProjectTransferView } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';

/** Tells every member that a super admin is handing the project over; its admin may cancel that. */
export function PendingTransferNotice({ projectId, userId }: { projectId: Id; userId: Id }) {
  const [transfer, setTransfer] = useState<ProjectTransferView | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const { run, pending, error } = useAsyncAction();

  useEffect(() => {
    const controller = new AbortController();
    projectApi.pendingTransfer(projectId, controller.signal).then(
      (result) => { if (!controller.signal.aborted) setTransfer(result.transfer); },
      (caught: unknown) => { if (!controller.signal.aborted) setLoadError(caught); },
    );
    return () => controller.abort();
  }, [projectId]);

  if (!transfer) return loadError ? <ErrorBanner error={loadError} /> : null;
  const heir = transfer.toUserId === userId ? 'You become' : `${transfer.toName ?? transfer.toEmail ?? transfer.toUserId} becomes`;
  return (
    <div role="status" className="pws-banner pws-banner--conflict">
      <span>
        {heir} the admin of this project on {new Date(transfer.dueAt).toLocaleString()}. Requested by the server
        administrator {transfer.requestedByName ?? transfer.requestedBy}.
      </span>
      {transfer.canCancel ? (
        <Button disabled={pending} onClick={() => void run(async () => {
          await projectApi.cancelTransfer(projectId);
          setTransfer(null);
        })}>Cancel transfer</Button>
      ) : null}
      <ErrorBanner error={error} />
    </div>
  );
}
