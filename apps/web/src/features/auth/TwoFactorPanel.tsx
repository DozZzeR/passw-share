import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { ApiError } from '../../shared/api/client';
import { authApi } from '../../shared/api/endpoints';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field } from '../../shared/ui/Field';
import { QrCode } from '../../shared/ui/QrCode';

type View =
  | { step: 'loading' }
  | { step: 'off' }
  | { step: 'scan'; secret: string; otpauthUri: string }
  | { step: 'recovery'; codes: string[] }
  | { step: 'on'; recoveryCodesLeft: number };

/** Turns two-factor sign-in on and off. Secret and recovery codes live only in this component's state. */
export function TwoFactorPanel() {
  const [view, setView] = useState<View>({ step: 'loading' });
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState(false);
  const { run, pending, error, clearError } = useAsyncAction();
  const wrongPassword = error instanceof ApiError && error.code === 'FORBIDDEN';

  const load = useCallback(() => run(async () => {
    const status = await authApi.totpStatus();
    setView(status.enabled ? { step: 'on', recoveryCodesLeft: status.recoveryCodesLeft } : { step: 'off' });
  }), [run]);

  useEffect(() => {
    void load();
  }, [load]);

  const submit = (action: () => Promise<void>) => (event: FormEvent) => {
    event.preventDefault();
    void run(action);
  };

  const setup = submit(async () => {
    const issued = await authApi.totpSetup(password);
    setPassword('');
    setView({ step: 'scan', ...issued });
  });

  const enable = submit(async () => {
    try {
      const { recoveryCodes } = await authApi.totpEnable(code.trim());
      setView({ step: 'recovery', codes: recoveryCodes });
    } finally {
      setCode('');
    }
  });

  const disable = submit(async () => {
    try {
      await authApi.totpDisable(password, code.trim());
      setPassword('');
      setView({ step: 'off' });
    } finally {
      setCode('');
    }
  });

  const cancel = () => {
    clearError();
    setCode('');
    setView({ step: 'off' });
  };

  const copy = async (codes: string[]) => {
    try {
      await navigator.clipboard.writeText(codes.join('\n'));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const banner = wrongPassword ? null : <ErrorBanner error={error} />;
  const passwordField = (
    <Field
      label="Current password" type="password" autoComplete="current-password" required
      value={password} onValueChange={setPassword} error={wrongPassword ? 'Current password is incorrect.' : undefined}
    />
  );

  return (
    <section aria-label="Two-factor sign-in" className="pws-card pws-connect">
      <h2>Two-factor sign-in</h2>
      {view.step === 'loading' ? (
        <>
          {banner}
          {error ? <Button onClick={() => void load()}>Retry</Button> : <p role="status">Loading…</p>}
        </>
      ) : null}

      {view.step === 'off' ? (
        <form aria-label="Set up two-factor sign-in" className="pws-stack" onSubmit={setup}>
          <p>
            Off. Turn it on to require a code from an authenticator app (Google Authenticator and others) on every
            password sign-in.
          </p>
          {banner}
          {passwordField}
          <Button type="submit" variant="primary" disabled={pending}>Set up</Button>
        </form>
      ) : null}

      {view.step === 'scan' ? (
        <form aria-label="Confirm authenticator app" className="pws-stack" onSubmit={enable}>
          <p>1. In the authenticator app tap “+” and scan this code.</p>
          <QrCode value={view.otpauthUri} label="QR code for the authenticator app" />
          <p>Cannot scan? Enter this key by hand (type: time-based):</p>
          <code data-testid="totp-secret">{view.secret.match(/.{1,4}/g)?.join(' ')}</code>
          <p>2. Enter the 6-digit code the app shows now.</p>
          {banner}
          <Field
            label="Code from the app" type="text" inputMode="numeric" autoComplete="one-time-code" required
            maxLength={6} value={code} onValueChange={setCode}
          />
          <div className="pws-actions">
            <Button type="submit" variant="primary" disabled={pending}>Turn on</Button>
            <Button onClick={cancel}>Cancel</Button>
          </div>
        </form>
      ) : null}

      {view.step === 'recovery' ? (
        <div className="pws-stack">
          <p role="status">Two-factor sign-in is on.</p>
          <p>
            <strong>Save these recovery codes now, they are shown only once.</strong> Each one replaces an app code
            a single time if you lose your phone. Keep them outside this password manager.
          </p>
          <ul aria-label="Recovery codes" className="pws-codes">
            {view.codes.map((value) => <li key={value}><code>{value}</code></li>)}
          </ul>
          <div className="pws-actions">
            <Button onClick={() => void copy(view.codes)}>{copied ? 'Copied' : 'Copy codes'}</Button>
            <Button variant="primary" onClick={() => void load()}>I have saved them</Button>
          </div>
        </div>
      ) : null}

      {view.step === 'on' ? (
        <form aria-label="Turn off two-factor sign-in" className="pws-stack" onSubmit={disable}>
          <p role="status">On. Recovery codes left: {view.recoveryCodesLeft}.</p>
          <p className="pws-hint">
            To move to a new phone or get new recovery codes, turn it off and set it up again.
          </p>
          {banner}
          {passwordField}
          <Field
            label="Two-factor code" type="text" autoComplete="one-time-code" spellCheck={false} required
            maxLength={64} value={code} onValueChange={setCode}
          />
          <Button type="submit" variant="danger" disabled={pending}>Turn off</Button>
        </form>
      ) : null}
    </section>
  );
}
