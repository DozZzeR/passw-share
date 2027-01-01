import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ApiError, downloadExists, resolvePublicApiBaseUrl } from '../../shared/api/client';
import { authApi } from '../../shared/api/endpoints';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field } from '../../shared/ui/Field';
import { QrCode } from '../../shared/ui/QrCode';
import { useAuth } from './useAuth';
import { CodeField } from './CodeField';
import { isTotpError } from './totp-errors';

interface ActiveQrCode {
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
 * Self-service pairing panel. The extension gets a connect string without any secret
 * (`passwshare://connect?api=...&email=...`): it fills in the sign-in form and the password is typed
 * there. A phone scans a QR code with a single-use short-lived code (`...&code=...`), which signs it in,
 * so that one is shown only after the password.
 */
export function ConnectClientPanel() {
  const apiBaseUrl = resolvePublicApiBaseUrl();
  const { user } = useAuth();
  const connectString = `passwshare://connect?api=${encodeURIComponent(apiBaseUrl)}&email=${encodeURIComponent(user?.email ?? '')}`;
  const storeUrl = resolveExtensionStoreUrl();
  const [issued, setIssued] = useState<ActiveQrCode | null>(null);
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
      const value = `passwshare://connect?api=${encodeURIComponent(apiBaseUrl)}&code=${encodeURIComponent(res.code)}`;
      const remainingMs = Math.max(0, Date.parse(res.expiresAt) - Date.now());
      if (remainingMs === 0) {
        setError(new Error('The QR code expired before delivery. Show a new one.'));
        return;
      }
      setIssued({ value, expiresAt: res.expiresAt });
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

      <div className="pws-stack">
        <h3>Extension</h3>
        <p>Paste this string under <strong>Add server</strong> in the extension, then type your password there:</p>
        <code data-testid="connect-string">{connectString}</code>
        <div className="pws-actions">
          <Button onClick={() => void copyText('connect', connectString)}>
            {copiedTarget === 'connect' ? 'Copied connect string' : 'Copy connect string'}
          </Button>
        </div>
      </div>

      <h3>Phone</h3>
      <p className="pws-hint">The QR code signs the phone in, so it needs your password first.</p>
      <form aria-label="Connect a phone" onSubmit={(event) => void generate(event)}>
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
          <p>Tap “Scan QR code” in the phone app. Works once, until {new Date(issued.expiresAt).toLocaleTimeString()}:</p>
          <QrCode value={issued.value} label="QR code that signs the phone in" />
          <div className="pws-actions">
            <Button onClick={clearIssued}>Hide</Button>
          </div>
        </div>
      ) : null}

      {wrongPassword ? null : <ErrorBanner error={error} />}
    </section>
  );
}
