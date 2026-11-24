import { useCallback, useEffect, useRef, useState } from 'react';
import { secretApi } from '../../shared/api/endpoints';
import type { Id, SecretPayload } from '../../shared/model/types';

export const AUTO_HIDE_MS = 30_000;

export interface RevealedSecret {
  secretId: Id;
  payload: SecretPayload;
}

/**
 * Holds at most one decrypted payload, only after an explicit click.
 * Wiped on Hide, after AUTO_HIDE_MS, when `scope` (the project) changes, and on unmount (logout / 401).
 * A ticket guards against late responses: a reveal that resolves after any wipe is discarded.
 */
export function useReveal(scope: string | null) {
  const [revealed, setRevealed] = useState<RevealedSecret | null>(null);
  const [pendingId, setPendingId] = useState<Id | null>(null);
  const [failure, setFailure] = useState<{ secretId: Id; error: unknown } | null>(null);
  const ticket = useRef(0);
  const activeId = useRef<Id | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  const hide = useCallback(() => {
    ticket.current += 1;
    activeId.current = null;
    clearTimer();
    setRevealed(null);
    setPendingId(null);
  }, [clearTimer]);

  /** Invalidates both an already-revealed payload and any in-flight reveal for `secretId`. */
  const hideIf = useCallback((secretId: Id) => {
    if (activeId.current === secretId) hide();
  }, [hide]);

  useEffect(() => () => {
    hide();
    setFailure(null);
  }, [scope, hide]);

  const reveal = useCallback(async (secretId: Id) => {
    hide();
    const mine = ticket.current;
    activeId.current = secretId;
    setFailure(null);
    setPendingId(secretId);
    try {
      const payload = await secretApi.reveal(secretId);
      if (mine !== ticket.current) return;
      setRevealed({ secretId, payload });
      timer.current = setTimeout(hide, AUTO_HIDE_MS);
    } catch (error) {
      if (mine === ticket.current) {
        activeId.current = null;
        setFailure({ secretId, error });
      }
    } finally {
      if (mine === ticket.current) setPendingId(null);
    }
  }, [hide]);

  return { revealed, pendingId, failure, reveal, hide, hideIf };
}

export type RevealModel = ReturnType<typeof useReveal>;
