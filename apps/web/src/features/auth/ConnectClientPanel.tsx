import { useCallback, useEffect, useRef, useState } from 'react';
import { resolvePublicApiBaseUrl } from '../../shared/api/client';
import { authApi } from '../../shared/api/endpoints';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { QrCode } from '../../shared/ui/QrCode';

interface ActiveConnectString {
  value: string;
  expiresAt: string;
}

const EXTENSION_DOWNLOAD_PATH = '/downloads/passwshare-extension.zip';

function resolveExtensionStoreUrl(): string | null {
  const raw = (import.meta.env?.VITE_EXTENSION_STORE_URL as string | undefined)?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

/**
 * Self-service pairing panel: shows the exact Server API URL for manual setup and
 * generates a single-use short-lived connect string (`passwshare://connect?api=...&code=...`)
 * for one-step pairing in the Chrome extension or desktop client.
 */
export function ConnectClientPanel() {
  const apiBaseUrl = resolvePublicApiBaseUrl();
  const storeUrl = resolveExtensionStoreUrl();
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
    <section aria-label="Connect client" className="pws-card pws-connect">
      <h2>Connect Chrome extension or desktop client</h2>

      <div className="pws-stack">
        {storeUrl ? (
          <>
            <p>Install the PasswShare Chrome extension in one click from the Chrome Web Store:</p>
            <a
              href={storeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="pws-btn pws-btn--primary"
            >
              Install from Chrome Web Store
            </a>
          </>
        ) : (
          <>
            <p>
              Download the extension bundle from this server, unzip it, open <code>chrome://extensions</code>{' '}
              with <strong>Developer mode</strong> enabled, and click <strong>Load unpacked</strong>:
            </p>
            <a
              href={EXTENSION_DOWNLOAD_PATH}
              download="passwshare-extension.zip"
              className="pws-btn pws-btn--primary"
            >
              Download Chrome extension (.zip)
            </a>
          </>
        )}
      </div>

      <div className="pws-connect__row">
        <strong>Server API URL:</strong>
        <code data-testid="connect-api-url">{apiBaseUrl}</code>
        <Button onClick={() => void copyText('url', apiBaseUrl)}>
          {copiedTarget === 'url' ? 'Copied URL' : 'Copy API URL'}
        </Button>
      </div>

      <div className="pws-actions">
        <Button variant="primary" disabled={pending} onClick={() => void generate()}>
          {pending ? 'Generating…' : 'Generate 60s connect string'}
        </Button>
      </div>

      {issued ? (
        <div role="status" className="pws-issued">
          <p>Single-use connect string (expires at {issued.expiresAt}):</p>
          <QrCode value={issued.value} label="QR code with the connect string" />
          <p className="pws-hint">Phone app: tap “Scan QR code”. Extension: copy the string below.</p>
          <code data-testid="connect-string">{issued.value}</code>
          <div className="pws-actions">
            <Button onClick={() => void copyText('connect', issued.value)}>
              {copiedTarget === 'connect' ? 'Copied connect string' : 'Copy connect string'}
            </Button>
            <Button onClick={clearIssued}>Hide</Button>
          </div>
        </div>
      ) : null}

      <ErrorBanner error={error} />
    </section>
  );
}
