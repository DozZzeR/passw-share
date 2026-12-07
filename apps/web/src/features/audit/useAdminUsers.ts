import { useCallback, useEffect, useState } from 'react';
import { adminApi } from '../../shared/api/endpoints';
import type { Id, PublicUser } from '../../shared/model/types';

/**
 * The admin panel's single copy of the user directory. Every section reads and updates this one list,
 * so a user deleted, disabled or granted a right in one place is current everywhere without a reload.
 */
export function useAdminUsers() {
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  useEffect(() => {
    const controller = new AbortController();
    adminApi.listUsers(controller.signal).then(
      (list) => {
        if (controller.signal.aborted) return;
        setUsers(list);
        setLoaded(true);
      },
      (caught: unknown) => {
        if (controller.signal.aborted) return;
        setLoadError(caught);
        setLoaded(true);
      },
    );
    return () => controller.abort();
  }, []);

  const upsert = useCallback((saved: PublicUser) => {
    setUsers((list) => list.map((item) => (item.id === saved.id ? saved : item)));
  }, []);

  const remove = useCallback((userId: Id) => {
    setUsers((list) => list.filter((item) => item.id !== userId));
  }, []);

  return { users, loaded, loadError, upsert, remove };
}

export type AdminUsers = ReturnType<typeof useAdminUsers>;
