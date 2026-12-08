import { useEffect, useState } from 'react';
import { ApiError } from '../../shared/api/client';
import { adminApi } from '../../shared/api/endpoints';
import type { Id, PublicUser } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Badge } from '../../shared/ui/Badge';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { CheckboxField } from '../../shared/ui/Field';

function canManage(actor: PublicUser, target: PublicUser): boolean {
  return actor.id !== target.id && (target.systemRole === 'user' || actor.systemRole === 'super_admin');
}

/**
 * Per-user server rights: who may create shared projects, and deleting a user (their personal vault
 * goes with them). Deletion asks for a second click instead of a browser dialog.
 */
export function UserAccessSection({ currentUser }: { currentUser: PublicUser }) {
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [confirming, setConfirming] = useState<Id | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { run, pending, error } = useAsyncAction();

  useEffect(() => {
    const controller = new AbortController();
    adminApi.listUsers(controller.signal).then(
      (list) => { if (!controller.signal.aborted) setUsers(list); },
      (caught: unknown) => { if (!controller.signal.aborted) setLoadError(caught); },
    );
    return () => controller.abort();
  }, []);

  const toggle = (target: PublicUser, canCreateProjects: boolean) => {
    setNotice(null);
    void run(async () => {
      const saved = await adminApi.setUserPermissions(target.id, canCreateProjects);
      setUsers((list) => list.map((item) => (item.id === saved.id ? saved : item)));
    });
  };

  const remove = (target: PublicUser) => {
    setNotice(null);
    void run(async () => {
      await adminApi.deleteUser(target.id);
      setUsers((list) => list.filter((item) => item.id !== target.id));
      setConfirming(null);
      setNotice(`${target.email} was deleted together with their personal vault.`);
    });
  };

  const soleOwner = error instanceof ApiError && error.status === 409;

  return (
    <section aria-label="User access">
      <h3>Project rights &amp; deletion</h3>
      <ErrorBanner error={loadError ?? (soleOwner ? null : error)} />
      {soleOwner ? (
        <p role="alert">
          This user is the only project admin of a shared project. Transfer it in “Shared projects” first.
        </p>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
      <ul aria-label="User rights">
        {users.map((item) => {
          const allowed = canManage(currentUser, item);
          const alwaysAllowed = item.systemRole !== 'user';
          return (
            <li key={item.id} data-testid={`user-access-${item.id}`}>
              <span>{item.email}</span> <Badge tone="info">{item.systemRole}</Badge>
              <div className="pws-actions pws-row-end">
                <CheckboxField
                  label="Can create projects"
                  checked={alwaysAllowed || item.canCreateProjects === true}
                  disabled={pending || alwaysAllowed || !allowed}
                  onChange={(checked) => toggle(item, checked)}
                />
                {confirming === item.id ? (
                  <>
                    <Button variant="danger" disabled={pending} onClick={() => remove(item)}>
                      Confirm delete {item.email}
                    </Button>
                    <Button disabled={pending} onClick={() => setConfirming(null)}>Cancel</Button>
                  </>
                ) : (
                  <Button variant="danger" disabled={pending || !allowed} onClick={() => setConfirming(item.id)}>
                    Delete user
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
