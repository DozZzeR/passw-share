import { useState } from 'react';
import type { FormEvent } from 'react';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field } from '../../shared/ui/Field';
import { CodeField } from './CodeField';
import { isTotpError } from './totp-errors';
import { useAuth } from './useAuth';

export function LoginForm() {
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [needsCode, setNeedsCode] = useState(false);
  const { run, pending, error, clearError } = useAsyncAction();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      try {
        await login(email.trim(), password, needsCode ? code.trim() : undefined);
      } catch (caught) {
        setCode('');
        // The password was accepted and only the second factor is missing or wrong: keep it.
        if (isTotpError(caught, 'TOTP_REQUIRED')) {
          setNeedsCode(true);
          return;
        }
        if (!isTotpError(caught, 'TOTP_INVALID')) setPassword('');
        throw caught;
      }
      setPassword('');
      setCode('');
    });
  };

  // A code belongs to one account: another email starts over.
  const changeEmail = (value: string) => {
    setEmail(value);
    setNeedsCode(false);
    setCode('');
    clearError();
  };

  return (
    <form aria-label="Sign in" onSubmit={submit}>
      <h2>Sign in</h2>
      <ErrorBanner error={error} />
      <Field label="Email" type="email" autoComplete="username" required value={email} onValueChange={changeEmail} />
      <Field
        label="Password" type="password" autoComplete="current-password" required
        value={password} onValueChange={setPassword}
      />
      {needsCode ? <CodeField value={code} onValueChange={setCode} /> : null}
      <Button type="submit" variant="primary" disabled={pending}>Sign in</Button>
    </form>
  );
}
