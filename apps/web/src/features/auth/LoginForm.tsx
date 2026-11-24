import { useState } from 'react';
import type { FormEvent } from 'react';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field } from '../../shared/ui/Field';
import { useAuth } from './useAuth';

export function LoginForm() {
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { run, pending, error } = useAsyncAction();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      try {
        await login(email.trim(), password);
      } finally {
        setPassword('');
      }
    });
  };

  return (
    <form aria-label="Sign in" onSubmit={submit}>
      <h2>Sign in</h2>
      <ErrorBanner error={error} />
      <Field label="Email" type="email" autoComplete="username" required value={email} onValueChange={setEmail} />
      <Field
        label="Password" type="password" autoComplete="current-password" required
        value={password} onValueChange={setPassword}
      />
      <Button type="submit" variant="primary" disabled={pending}>Sign in</Button>
    </form>
  );
}
