import { useEffect, useRef, useState } from 'react';
import type { SavedLayout } from '@passw-share/core';
import { layoutCacheStorage } from '../background/settings-store.js';
import { formatPopupError, PopupError } from './messenger.js';
import type { PopupTransport } from './messenger.js';

function parseLayout(value: unknown): SavedLayout | null {
  if (!value || typeof value !== 'object' || !('version' in value) || typeof value.version !== 'number' ||
      !Number.isSafeInteger(value.version) || value.version < 0 || !('sort' in value) ||
      (value.sort !== 'title-asc' && value.sort !== 'title-desc' && value.sort !== 'manual') || !('folders' in value) ||
      !Array.isArray(value.folders)) return null;
  const folders: SavedLayout['folders'] = [];
  for (const folder of value.folders) {
    if (!folder || typeof folder.id !== 'string' || typeof folder.name !== 'string' ||
        !Array.isArray(folder.entries) || !folder.entries.every((id: unknown) => typeof id === 'string')) return null;
    folders.push({ id: folder.id, name: folder.name, entries: folder.entries });
  }
  return { version: value.version, sort: value.sort, folders };
}

export function usePersonalLayout(transport: PopupTransport, server: string, userId: string, profileId?: string) {
  const key = 'vault_layout:' + JSON.stringify([server, userId, profileId]);
  const [layout, setLayout] = useState<SavedLayout | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const generation = useRef(0);
  const writing = useRef(false);
  useEffect(() => {
    const ticket = ++generation.current;
    const storage = layoutCacheStorage();
    setReady(false);
    writing.current = false;
    const load = async () => {
      const cache = await storage?.get(key).catch(() => undefined);
      if (generation.current !== ticket) return;
      const cached = parseLayout(cache?.[key]);
      if (cached) setLayout(cached);
      const fresh = parseLayout(await transport.send({ type: 'GET_PERSONAL_LAYOUT', ...(profileId ? { profileId } : {}) }));
      if (generation.current !== ticket) return;
      if (!fresh) throw new Error('Personal folders are unavailable.');
      setLayout(fresh);
      setReady(true);
      void storage?.set({ [key]: fresh }).catch(() => undefined);
    };
    void load().catch((e: unknown) => { if (ticket === generation.current) setError(formatPopupError(e)); });
    return () => { generation.current = ticket + 1; };
  }, [key, profileId, transport, attempt]);

  const save = async (next: SavedLayout) => {
    if (!layout || !ready || writing.current) return;
    const ticket = generation.current;
    writing.current = true;
    setReady(false);
    setError('');
    setLayout(next);
    try {
      const saved = parseLayout(await transport.send({ type: 'SAVE_PERSONAL_LAYOUT', layout: next, ...(profileId ? { profileId } : {}) }));
      if (ticket !== generation.current) return;
      if (!saved) throw new Error('Could not confirm the saved layout.');
      setLayout(saved);
      void layoutCacheStorage()?.set({ [key]: saved }).catch(() => undefined);
      setReady(true);
    } catch (e) {
      if (ticket !== generation.current) return;
      setLayout(layout);
      setError(e instanceof PopupError && e.status === 409
        ? 'Layout changed on another device. Review the refreshed layout and try again.' : formatPopupError(e));
      setAttempt((n) => n + 1);
    } finally {
      if (ticket === generation.current) writing.current = false;
    }
  };
  return { layout, ready, save, error, retry: () => { setError(''); setAttempt((n) => n + 1); } };
}

/** Which groups are folded, per server and account; kept on this device only (the layout cache storage). */
export function useCollapsedGroups(server: string, userId: string, profileId?: string) {
  const key = 'vault_groups_collapsed:' + JSON.stringify([server, userId, profileId]);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  useEffect(() => {
    let current = true;
    setCollapsed([]);
    void layoutCacheStorage()?.get(key).then((values) => {
      const saved: unknown = values?.[key];
      if (current && Array.isArray(saved)) setCollapsed(saved.filter((id): id is string => typeof id === 'string'));
    }).catch(() => undefined);
    return () => { current = false; };
  }, [key]);
  const toggle = (groupId: string) => setCollapsed((list) => {
    const next = list.includes(groupId) ? list.filter((id) => id !== groupId) : [...list, groupId];
    void layoutCacheStorage()?.set({ [key]: next }).catch(() => undefined);
    return next;
  });
  return { collapsed, toggle };
}
