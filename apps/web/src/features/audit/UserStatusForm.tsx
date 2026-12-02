import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { adminApi } from '../../shared/api/endpoints';
import { describeError } from '../../shared/model/errors';
import type { Id, PublicUser } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Badge } from '../../shared/ui/Badge';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field, SelectField } from '../../shared/ui/Field';

type ManagedStatus = 'active' | 'disabled';

interface UserStatusFormProps {
  currentUser: PublicUser;
}

function canManage(actor: PublicUser, target: PublicUser): boolean {
  if (actor.id === target.id) return false;
  return target.systemRole === 'user' || actor.systemRole === 'super_admin';
}

export function UserStatusForm({ currentUser }: UserStatusFormProps) {
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [guardError, setGuardError] = useState<string | null>(null);
  const [userId, setUserId] = useState('');
  const [status, setStatus] = useState<ManagedStatus>('disabled');
  const [updated, setUpdated] = useState<PublicUser | null>(null);
  const { run, pending, error } = useAsyncAction();
  const fields = describeError(error).fieldErrors;

  useEffect(() => {
    const controller = new AbortController();
    adminApi.listUsers(controller.signal).then(
      (list) => {
        if (!controller.signal.aborted) {
          setUsers(list);
          setLoaded(true);
        }
      },
      (caught: unknown) => {
        if (!controller.signal.aborted) {
          setLoadError(caught);
          setLoaded(true);
        }
      },
    );
    return () => controller.abort();
  }, []);

  const applyStatus = (targetId: Id, nextStatus: ManagedStatus) => {
    setUpdated(null);
    setGuardError(null);
    const target = users.find((item) => item.id === targetId);
    if (!target) {
      setGuardError('Select a known user from the directory before changing status.');
      return;
    }
    if (!canManage(currentUser, target)) {
      setGuardError('You cannot change this user’s status.');
      return;
    }
    void run(async () => {
      const saved = await adminApi.setUserStatus(targetId, nextStatus);
      setUpdated(saved);
      setUsers((list) => list.map((item) => (item.id === saved.id ? saved : item)));
    });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    applyStatus(userId.trim(), status);
  };

  return (
    <section aria-label="Users">
      <h3>Users &amp; status</h3>
      <ErrorBanner error={loadError ?? error} />
      {guardError ? <p role="alert">{guardError}</p> : null}
      {users.length > 0 ? (
        <ul aria-label="Directory users">
          {users.map((item) => {
            const allowed = canManage(currentUser, item);
            return (
              <li key={item.id} data-testid={`admin-user-${item.id}`}>
                <span>{item.email} (<code>{item.id}</code>)</span> <Badge tone="info">{item.systemRole}</Badge>{' '}
                <Badge tone={item.status === 'disabled' ? 'warn' : 'neutral'}>{item.status}</Badge>{' '}
                {item.status === 'invited' ? (
                  <>
                    <Button disabled={pending || !allowed} onClick={() => applyStatus(item.id, 'active')}>
                      Activate
                    </Button>{' '}
                    <Button variant="danger" disabled={pending || !allowed} onClick={() => applyStatus(item.id, 'disabled')}>
                      Disable
                    </Button>
                  </>
                ) : item.status === 'active' ? (
                  <Button variant="danger" disabled={pending || !allowed} onClick={() => applyStatus(item.id, 'disabled')}>
                    Disable
                  </Button>
                ) : (
                  <Button disabled={pending || !allowed} onClick={() => applyStatus(item.id, 'active')}>
                    Activate
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
      <form aria-label="User status" onSubmit={submit}>
        <Field label="User ID" required value={userId} onValueChange={setUserId} error={fields.id} list="pws-admin-users" />
        <datalist id="pws-admin-users">
          {users.filter((item) => canManage(currentUser, item)).map((item) => (
            <option key={item.id} value={item.id}>{item.email}</option>
          ))}
        </datalist>
        <SelectField
          label="Status" value={status} onValueChange={setStatus}
          options={[{ value: 'active', label: 'active' }, { value: 'disabled', label: 'disabled' }]}
        />
        <Button type="submit" disabled={!loaded || pending}>Update status</Button>
        {updated ? <p role="status">{updated.email} is now {updated.status}.</p> : null}
      </form>
    </section>
  );
}
