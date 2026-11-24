import { useState } from 'react';
import type { FormEvent } from 'react';
import { authApi } from '../../shared/api/endpoints';
import { describeError } from '../../shared/model/errors';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field } from '../../shared/ui/Field';

const MIN_PASSWORD = 12;

export function RegisterForm({ onRegistered }: { onRegistered: () => void }) {
  const [inviteToken, setInviteToken] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const { run, pending, error } = useAsyncAction();
  const fields = describeError(error).fieldErrors;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (password.length < MIN_PASSWORD) {
      setLocalError(`Password must be at least ${MIN_PASSWORD} characters.`);
      return;
    }
    setLocalError(null);
    void run(async () => {
      try {
        await authApi.register(inviteToken.trim(), name.trim(), password);
      } finally {
        setPassword('');
      }
      setInviteToken('');
      onRegistered();
    });
  };

  return (
    <form aria-label="Register" onSubmit={submit}>
      <h2>Register with an invitation</h2>
      <ErrorBanner error={error} />
      <Field
        label="Invitation token" required autoComplete="off"
        value={inviteToken} onValueChange={setInviteToken} error={fields.inviteToken}
      />
      <Field label="Name" required autoComplete="name" value={name} onValueChange={setName} error={fields.name} />
      <Field
        label="New password" type="password" autoComplete="new-password" required
        value={password} onValueChange={setPassword} error={localError ?? fields.password}
      />
      <Button type="submit" variant="primary" disabled={pending}>Create account</Button>
    </form>
  );
}
