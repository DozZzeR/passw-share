import type { ChromeStorageArea } from './chrome.d.ts';

export interface ManualDraft {
  projectId: string;
  title: string;
  domain: string;
  url: string;
  username: string;
  password: string;
  notes?: string;
}

const prefix = 'passwshare_add_draft:';

export function manualDraftKey(profile: string, user: string, windowId?: number) {
  return prefix + JSON.stringify([profile, user, windowId ?? null]);
}

export async function clearManualDrafts(storage: ChromeStorageArea) {
  const keys = Object.keys(await storage.get(null)).filter((key) => key.startsWith(prefix));
  if (keys.length) await storage.remove(keys);
}
