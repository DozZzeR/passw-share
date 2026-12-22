import { useState } from 'react';
import type { FormEvent } from 'react';
import { ApiError } from '../../shared/api/client';
import { authApi } from '../../shared/api/endpoints';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field } from '../../shared/ui/Field';
import { CodeField } from './CodeField';
import { isTotpError } from './totp-errors';

const MIN_PASSWORD = 12;

export function ChangePasswordForm() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [code, setCode] = useState('');
  const [needsCode, setNeedsCode] = useState(false);
  const { run, pending, error } = useAsyncAction();
  const wrongCurrent = error instanceof ApiError && error.code === 'FORBIDDEN';

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setDone(false);
    const problem = next.length < MIN_PASSWORD ? `Password must be at least ${MIN_PASSWORD} characters.`
      : next !== repeat ? 'The new passwords do not match.'
      : next === current ? 'The new password must differ from the current one.'
      : null;
    setLocalError(problem);
    if (problem) return;
    void run(async () => {
      try {
        await authApi.changePassword(current, next, needsCode ? code.trim() : undefined);
      } catch (caught) {
        setCode('');
        if (!isTotpError(caught, 'TOTP_REQUIRED')) throw caught;
        setNeedsCode(true);
        return;
      }
      setCode('');
      setNeedsCode(false);
      setCurrent('');
      setNext('');
      setRepeat('');
      setDone(true);
    });
  };

  return (
    <form aria-label="Change password" className="pws-card" onSubmit={submit}>
      <h2>Change password</h2>
      <p className="pws-hint">
        Other browsers and connected extensions will be signed out. AI agent keys keep working: revoke them
        separately if the old password may have leaked.
      </p>
      {wrongCurrent ? null : <ErrorBanner error={error} />}
      <Field
        label="Current password" type="password" autoComplete="current-password" required
        value={current} onValueChange={setCurrent} error={wrongCurrent ? 'Current password is incorrect.' : undefined}
      />
      <Field
        label="New password" type="password" autoComplete="new-password" required
        value={next} onValueChange={setNext} error={localError ?? undefined}
      />
      <Field
        label="Repeat new password" type="password" autoComplete="new-password" required
        value={repeat} onValueChange={setRepeat}
      />
      {needsCode ? <CodeField value={code} onValueChange={setCode} /> : null}
      <Button type="submit" variant="primary" disabled={pending}>Change password</Button>
      {done ? <p role="status">Password changed.</p> : null}
    </form>
  );
}
