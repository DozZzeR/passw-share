import { describeError } from '../model/errors';
import { Button } from './Button';

export interface ErrorBannerProps {
  error: unknown;
  /** Shown for 409 conflicts: refetch fresh data instead of silently overwriting. */
  onReload?: () => void;
  onDismiss?: () => void;
}

export function ErrorBanner({ error, onReload, onDismiss }: ErrorBannerProps) {
  if (error === null || error === undefined) return null;
  const { kind, message } = describeError(error);
  return (
    <div role="alert" className={`pws-banner pws-banner--${kind}`} data-kind={kind}>
      <span>{message}</span>
      {kind === 'conflict' && onReload ? <Button onClick={onReload}>Reload</Button> : null}
      {onDismiss ? <Button aria-label="Dismiss" className="pws-btn--icon" onClick={onDismiss}>×</Button> : null}
    </div>
  );
}
