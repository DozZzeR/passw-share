import { useCallback, useEffect, useRef, useState } from 'react';
import { resolvePublicApiBaseUrl } from '../../shared/api/client';
import { authApi } from '../../shared/api/endpoints';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';

interface ActiveConnectString {
  value: string;
  expiresAt: string;
}

/**
 * Self-service pairing panel: shows the exact Server API URL for manual setup and
 * generates a single-use short-lived connect string (`passwshare://connect?api=...&code=...`)
 * for one-step pairing in the Chrome extension or desktop client.
 */
export function ConnectClientPanel() {
  const apiBaseUrl = resolvePublicApiBaseUrl();
  const [issued, setIssued] = useState<ActiveConnectString | null>(null);
  const [pending, setPending] = useState(false);
  const [copiedTarget, setCopiedTarget] = useState<'url' | 'connect' | null>(null);
  const [error, setError] = useState<unknown>(null);

  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gen = useRef(0);

  const clearIssued = useCallback(() => {
    gen.current += 1;
    if (hideTimer.current !== null) clearTimeout(hideTimer.current);
    hideTimer.current = null;
    setIssued(null);
  }, []);

  useEffect(() => () => clearIssued(), [clearIssued]);

  const generate = async () => {
    clearIssued();
    const mine = gen.current;
    setError(null);
    setCopiedTarget(null);
    setPending(true);
    try {
      const res = await authApi.createConnectCode();
      if (mine !== gen.current) return;
      const connectString = `passwshare://connect?api=${encodeURIComponent(apiBaseUrl)}&code=${encodeURIComponent(res.code)}`;
      const remainingMs = Math.max(0, Date.parse(res.expiresAt) - Date.now());
      if (remainingMs === 0) {
        setError(new Error('Connect code expired before delivery. Generate a new one.'));
        return;
      }
      setIssued({ value: connectString, expiresAt: res.expiresAt });
      hideTimer.current = setTimeout(clearIssued, remainingMs);
    } catch (caught) {
      if (mine === gen.current) setError(caught);
    } finally {
      if (mine === gen.current) setPending(false);
    }
  };

  const copyText = async (target: 'url' | 'connect', text: string) => {
    const clipboard = globalThis.navigator?.clipboard;
    if (!clipboard?.writeText) {
      setError(new Error('Clipboard unavailable. Select and copy manually.'));
      return;
    }
    try {
      await clipboard.writeText(text);
      setCopiedTarget(target);
    } catch {
      setError(new Error('Clipboard unavailable. Select and copy manually.'));
    }
  };

  return (
    <section aria-label="Connect client" className="pws-card">
      <h2>Connect Chrome extension or desktop client</h2>
      <p>
        Load the PasswShare Chrome extension (<code>apps/extension/dist</code> via <code>chrome://extensions</code>)
        and either paste the one-time connect string below or configure the server URL manually.
      </p>

      <div>
        <strong>Server API URL:</strong>{' '}
        <code data-testid="connect-api-url">{apiBaseUrl}</code>{' '}
        <Button onClick={() => void copyText('url', apiBaseUrl)}>
          {copiedTarget === 'url' ? 'Copied URL' : 'Copy API URL'}
        </Button>
      </div>

      <div style={{ marginTop: '12px' }}>
        <Button variant="primary" disabled={pending} onClick={() => void generate()}>
          {pending ? 'Generating…' : 'Generate 60s connect string'}
        </Button>
      </div>

      {issued ? (
        <div role="status" style={{ marginTop: '12px' }}>
          <p>Single-use connect string (expires at {issued.expiresAt}):</p>
          <code data-testid="connect-string" style={{ wordBreak: 'break-all' }}>{issued.value}</code>
          <div style={{ marginTop: '8px' }}>
            <Button onClick={() => void copyText('connect', issued.value)}>
              {copiedTarget === 'connect' ? 'Copied connect string' : 'Copy connect string'}
            </Button>{' '}
            <Button onClick={clearIssued}>Hide</Button>
          </div>
        </div>
      ) : null}

      <ErrorBanner error={error} />
    </section>
  );
}
