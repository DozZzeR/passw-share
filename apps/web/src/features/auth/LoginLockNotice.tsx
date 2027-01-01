import { useEffect, useState } from 'react';
import { authApi } from '../../shared/api/endpoints';
import type { Id, LoginLock } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';

/**
 * Tells admins, and the person concerned, that wrong passwords closed sign-in to an account. Loaded
 * with the page and when its window gets focus: a timer would keep an idle session alive for ever.
 */
export function LoginLockNotice({ userId }: { userId: Id }) {
  const [locks, setLocks] = useState<LoginLock[]>([]);
  const { run, pending, error } = useAsyncAction();

  useEffect(() => {
    let active = true;
    const load = () => {
      authApi.loginLocks().then((list) => { if (active) setLocks(list); }, () => undefined);
    };
    load();
    window.addEventListener('focus', load);
    return () => {
      active = false;
      window.removeEventListener('focus', load);
    };
  }, []);

  if (!locks.length) return null;

  const dismiss = () => void run(async () => {
    await authApi.dismissLoginLocks(locks.reduce((last, lock) => (lock.lockedAt > last ? lock.lockedAt : last), ''));
    setLocks([]);
  });

  return (
    <div role="status" aria-label="Sign-in warnings" className="pws-banner pws-banner--conflict">
      <div>
        {locks.map((lock) => (
          <p key={lock.userId}>
            Too many wrong passwords for {lock.userId === userId ? 'your account' : `${lock.name} (${lock.email})`} on{' '}
            {new Date(lock.lockedAt).toLocaleString()}. Further attempts are refused until{' '}
            {new Date(lock.lockedUntil).toLocaleString()}.
          </p>
        ))}
      </div>
      <Button disabled={pending} onClick={dismiss}>Got it</Button>
      <ErrorBanner error={error} />
    </div>
  );
}
