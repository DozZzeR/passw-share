import { useState } from 'react';
import type { FormEvent } from 'react';
import { adminApi } from '../../shared/api/endpoints';
import { describeError } from '../../shared/model/errors';
import type { PublicUser } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field, SelectField } from '../../shared/ui/Field';

type ManagedStatus = 'active' | 'disabled';

export function UserStatusForm() {
  const [userId, setUserId] = useState('');
  const [status, setStatus] = useState<ManagedStatus>('disabled');
  const [updated, setUpdated] = useState<PublicUser | null>(null);
  const { run, pending, error } = useAsyncAction();
  const fields = describeError(error).fieldErrors;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setUpdated(null);
    void run(async () => {
      setUpdated(await adminApi.setUserStatus(userId.trim(), status));
    });
  };

  return (
    <form aria-label="User status" onSubmit={submit}>
      <h3>User status</h3>
      <ErrorBanner error={error} />
      <Field label="User ID" required value={userId} onValueChange={setUserId} error={fields.id} />
      <SelectField
        label="Status" value={status} onValueChange={setStatus}
        options={[{ value: 'active', label: 'active' }, { value: 'disabled', label: 'disabled' }]}
      />
      <Button type="submit" disabled={pending}>Update status</Button>
      {updated ? <p role="status">{updated.email} is now {updated.status}.</p> : null}
    </form>
  );
}
