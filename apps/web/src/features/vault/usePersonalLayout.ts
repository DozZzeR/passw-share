import { useCallback, useEffect, useRef, useState } from 'react';
import type { SavedLayout } from '../../../../shared/layout.js';
import { ApiError } from '../../shared/api/client';
import { layoutApi } from '../../shared/api/endpoints';

/**
 * The user's personal groups. Loaded once while `enabled`; each save sends the version it was
 * based on, and a 409 (changed on another device) reloads the layout and says so.
 */
export function usePersonalLayout(enabled: boolean) {
  const [layout, setLayout] = useState<SavedLayout | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const writing = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    setReady(false);
    layoutApi.get().then((fresh) => {
      if (!active) return;
      setLayout(fresh);
      setReady(true);
    }, (caught: unknown) => { if (active) setError(caught); });
    return () => { active = false; };
  }, [enabled, attempt]);

  const save = useCallback(async (next: SavedLayout) => {
    if (!layout || writing.current) return;
    writing.current = true;
    const before = layout;
    setLayout(next);
    setReady(false);
    setError(null);
    try {
      setLayout(await layoutApi.save(next));
      setReady(true);
    } catch (caught) {
      setLayout(before);
      setError(caught instanceof ApiError && caught.status === 409
        ? new Error('Groups changed on another device. The list was refreshed; try again.') : caught);
      setAttempt((n) => n + 1);
    } finally {
      writing.current = false;
    }
  }, [layout]);

  return { layout: enabled ? layout : null, ready, save, error, clearError: () => setError(null) };
}
