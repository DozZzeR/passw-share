import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { groupApi } from '../../shared/api/endpoints';
import { describeError } from '../../shared/model/errors';
import type { Group, Id } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field } from '../../shared/ui/Field';

export function GroupsSection() {
  const [groups, setGroups] = useState<Group[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [name, setName] = useState('');
  const [memberInputs, setMemberInputs] = useState<Record<Id, string>>({});
  const { run, pending, error } = useAsyncAction();
  const fields = describeError(error).fieldErrors;

  useEffect(() => {
    const controller = new AbortController();
    groupApi.list(controller.signal).then(
      (list) => {
        if (!controller.signal.aborted) {
          setGroups(list);
          setLoading(false);
        }
      },
      (caught: unknown) => {
        if (!controller.signal.aborted) {
          setLoadError(caught);
          setLoading(false);
        }
      },
    );
    return () => controller.abort();
  }, []);

  const replaceGroup = (updated: Group) => {
    setGroups((list) => list.map((item) => (item.id === updated.id ? updated : item)));
  };

  const createGroup = (event: FormEvent) => {
    event.preventDefault();
    if (loading) return;
    void run(async () => {
      const created = await groupApi.create(name.trim());
      setGroups((list) => [...list, created]);
      setName('');
    });
  };

  const addMember = (groupId: Id, event: FormEvent) => {
    event.preventDefault();
    const userId = (memberInputs[groupId] ?? '').trim();
    if (!userId) return;
    void run(async () => {
      replaceGroup(await groupApi.addMember(groupId, userId));
      setMemberInputs((prev) => ({ ...prev, [groupId]: '' }));
    });
  };

  const removeMember = (groupId: Id, userId: Id) => {
    void run(async () => {
      replaceGroup(await groupApi.removeMember(groupId, userId));
    });
  };

  return (
    <section aria-label="Groups">
      <h3>Groups</h3>
      <ErrorBanner error={loadError ?? error} />
      <form aria-label="New group" onSubmit={createGroup}>
        <Field label="Group name" required value={name} onValueChange={setName} error={fields.name} />
        <Button type="submit" disabled={loading || pending || name.trim() === ''}>Create group</Button>
      </form>
      {groups.length > 0 ? (
        <ul aria-label="Group list">
          {groups.map((group) => (
            <li key={group.id} data-testid={`group-${group.id}`}>
              <strong>{group.name}</strong> <code>{group.id}</code>
              <ul>
                {group.memberUserIds.map((userId) => (
                  <li key={userId}>
                    {userId}{' '}
                    <Button variant="danger" disabled={pending} onClick={() => removeMember(group.id, userId)}>
                      Remove
                    </Button>
                  </li>
                ))}
              </ul>
              <form aria-label={`Add member to ${group.name}`} onSubmit={(event) => addMember(group.id, event)}>
                <Field
                  label={`Add user ID to ${group.name}`}
                  value={memberInputs[group.id] ?? ''}
                  onValueChange={(value) => setMemberInputs((prev) => ({ ...prev, [group.id]: value }))}
                />
                <Button type="submit" disabled={pending || !(memberInputs[group.id] ?? '').trim()}>
                  Add to group
                </Button>
              </form>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
