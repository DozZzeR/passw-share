import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ApiError, downloadExists, resolvePublicApiBaseUrl } from '../../shared/api/client';
import { authApi } from '../../shared/api/endpoints';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field } from '../../shared/ui/Field';
import { QrCode } from '../../shared/ui/QrCode';
import { CodeField } from './CodeField';
import { isTotpError } from './totp-errors';

interface ActiveConnectString {
  value: string;
  expiresAt: string;
}

const EXTENSION_DOWNLOAD_PATH = '/downloads/passwshare-extension.zip';
const APK_DOWNLOAD_PATH = '/downloads/passwshare.apk';
const APK_TYPE = 'application/vnd.android.package-archive';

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

  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [needsCode, setNeedsCode] = useState(false);
  const wrongPassword = error instanceof ApiError && error.code === 'FORBIDDEN';
  const [apkOffered, setApkOffered] = useState(false);

  useEffect(() => {
    let active = true;
    void downloadExists(APK_DOWNLOAD_PATH, APK_TYPE).then((found) => {
      if (active) setApkOffered(found);
    });
    return () => {
      active = false;
    };
  }, []);

  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gen = useRef(0);

  const clearIssued = useCallback(() => {
    gen.current += 1;
    if (hideTimer.current !== null) clearTimeout(hideTimer.current);
    hideTimer.current = null;
    setIssued(null);
  }, []);

  useEffect(() => () => clearIssued(), [clearIssued]);

  const generate = async (event: FormEvent) => {
    event.preventDefault();
    clearIssued();
    const mine = gen.current;
    setError(null);
    setCopiedTarget(null);
    setPending(true);
    try {
      const res = await authApi.createConnectCode(password, needsCode ? code.trim() : undefined);
      if (mine !== gen.current) return;
      setPassword('');
      setNeedsCode(false);
      const connectString = `passwshare://connect?api=${encodeURIComponent(apiBaseUrl)}&code=${encodeURIComponent(res.code)}`;
      const remainingMs = Math.max(0, Date.parse(res.expiresAt) - Date.now());
      if (remainingMs === 0) {
        setError(new Error('Connect code expired before delivery. Generate a new one.'));
        return;
      }
      setIssued({ value: connectString, expiresAt: res.expiresAt });
      hideTimer.current = setTimeout(clearIssued, remainingMs);
    } catch (caught) {
      if (mine !== gen.current) return;
      if (isTotpError(caught, 'TOTP_REQUIRED')) setNeedsCode(true);
      else setError(caught);
    } finally {
      setCode('');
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
      <h2>Connect the Chrome extension or the Android app</h2>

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

      {apkOffered ? (
        <div className="pws-stack">
          <p>Android app (Android 11 or newer). Open this page on the phone, or download and copy the file over:</p>
          <a href={APK_DOWNLOAD_PATH} download="passwshare.apk" className="pws-btn pws-btn--primary">
            Download Android app (.apk)
          </a>
        </div>
      ) : null}

      <div className="pws-connect__row">
        <strong>Server API URL:</strong>
        <code data-testid="connect-api-url">{apiBaseUrl}</code>
        <Button onClick={() => void copyText('url', apiBaseUrl)}>
          {copiedTarget === 'url' ? 'Copied URL' : 'Copy API URL'}
        </Button>
      </div>

      <form aria-label="Connect a client" onSubmit={(event) => void generate(event)}>
        <Field
          label="Current password" type="password" autoComplete="current-password" required
          value={password} onValueChange={setPassword} error={wrongPassword ? 'Current password is incorrect.' : undefined}
        />
        {needsCode ? <CodeField value={code} onValueChange={setCode} /> : null}
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? 'Generating…' : 'Show QR code to connect (60 s)'}
        </Button>
      </form>

      {issued ? (
        <div role="status" className="pws-issued">
          <p>Single-use QR code and connect string (expire at {issued.expiresAt}):</p>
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

      {wrongPassword ? null : <ErrorBanner error={error} />}
    </section>
  );
}
