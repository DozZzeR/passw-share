import { useState } from 'react';
import type { FormEvent } from 'react';
import { ApiError } from '../../shared/api/client';
import { adminApi } from '../../shared/api/endpoints';
import { describeError } from '../../shared/model/errors';
import type { Id, PublicUser } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Badge } from '../../shared/ui/Badge';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field, SelectField } from '../../shared/ui/Field';
import type { AdminUsers } from './useAdminUsers';
import { canManageUser, UserAccessControls } from './UserAccessControls';

type ManagedStatus = 'active' | 'disabled';

interface UserStatusFormProps {
  currentUser: PublicUser;
  directory: AdminUsers;
}

/** One row per user: status, the right to create vaults, server role and deletion, all in one place. */
export function UserStatusForm({ currentUser, directory }: UserStatusFormProps) {
  const { users, loaded, loadError, upsert, remove } = directory;
  const [guardError, setGuardError] = useState<string | null>(null);
  const [userId, setUserId] = useState('');
  const [status, setStatus] = useState<ManagedStatus>('disabled');
  const [notice, setNotice] = useState<string | null>(null);
  const { run, pending, error } = useAsyncAction();
  const fields = describeError(error).fieldErrors;
  const soleOwner = error instanceof ApiError && error.status === 409;

  const runAction = (task: () => Promise<void>) => {
    setNotice(null);
    setGuardError(null);
    void run(task);
  };

  const applyStatus = (targetId: Id, nextStatus: ManagedStatus) => {
    setNotice(null);
    setGuardError(null);
    const target = users.find((item) => item.id === targetId);
    if (!target) {
      setGuardError('Select a known user from the directory before changing status.');
      return;
    }
    if (!canManageUser(currentUser, target)) {
      setGuardError('You cannot change this user’s status.');
      return;
    }
    void run(async () => {
      const saved = await adminApi.setUserStatus(targetId, nextStatus);
      upsert(saved);
      setNotice(`${saved.email} is now ${saved.status}.`);
    });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    applyStatus(userId.trim(), status);
  };

  return (
    <section aria-label="Users" className="pws-card">
      <h3>Users</h3>
      <ErrorBanner error={loadError ?? (soleOwner ? null : error)} />
      {guardError ? <p role="alert">{guardError}</p> : null}
      {soleOwner ? (
        <p role="alert">
          This user is the only project admin of a shared project. A super admin can transfer it to another member under Projects, or it can be deleted there.
        </p>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
      {users.length > 0 ? (
        <ul aria-label="Directory users" className="pws-user-list pws-people">
          {users.map((item) => {
            const allowed = canManageUser(currentUser, item);
            return (
              <li key={item.id} data-testid={`admin-user-${item.id}`}>
                <span className="pws-people__who" title={item.id}>
                  <strong>{item.name || item.email}</strong>
                  <small>{item.email}</small>
                  <span className="pws-people__tags">
                    <Badge tone="info">{item.systemRole}</Badge>
                    <Badge tone={item.status === 'disabled' ? 'warn' : 'neutral'}>{item.status}</Badge>
                  </span>
                </span>
                {item.status === 'invited' ? (
                  <>
                    <Button className="pws-btn--sm" disabled={pending || !allowed} onClick={() => applyStatus(item.id, 'active')}>
                      Activate
                    </Button>
                    <Button variant="danger" className="pws-btn--sm" disabled={pending || !allowed} onClick={() => applyStatus(item.id, 'disabled')}>
                      Disable
                    </Button>
                  </>
                ) : item.status === 'active' ? (
                  <Button variant="danger" className="pws-btn--sm" disabled={pending || !allowed} onClick={() => applyStatus(item.id, 'disabled')}>
                    Disable
                  </Button>
                ) : (
                  <Button className="pws-btn--sm" disabled={pending || !allowed} onClick={() => applyStatus(item.id, 'active')}>
                    Activate
                  </Button>
                )}
                <UserAccessControls
                  currentUser={currentUser}
                  target={item}
                  pending={pending}
                  run={runAction}
                  onSaved={upsert}
                  onDeleted={(deleted) => {
                    remove(deleted.id);
                    setNotice(`${deleted.email} was deleted together with their personal vault.`);
                  }}
                />
              </li>
            );
          })}
        </ul>
      ) : null}
      <form aria-label="User status" onSubmit={submit}>
        <Field label="User ID" required value={userId} onValueChange={setUserId} error={fields.id} list="pws-admin-users" />
        <datalist id="pws-admin-users">
          {users.filter((item) => canManageUser(currentUser, item)).map((item) => (
            <option key={item.id} value={item.id}>{item.email}</option>
          ))}
        </datalist>
        <SelectField
          label="Status" value={status} onValueChange={setStatus}
          options={[{ value: 'active', label: 'active' }, { value: 'disabled', label: 'disabled' }]}
        />
        <Button type="submit" disabled={!loaded || pending}>Update status</Button>
      </form>
    </section>
  );
}
