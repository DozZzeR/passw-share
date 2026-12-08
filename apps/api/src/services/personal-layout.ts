import type { PersonalLayout, SavedLayout } from '@passw-share/core';

export const emptyLayout: SavedLayout = { version: 0, sort: 'title-asc', folders: [] };

export interface LayoutStore {
  read(user: string): Promise<SavedLayout>;
  save(user: string, version: number, layout: PersonalLayout): Promise<SavedLayout | null>;
}

export class MemoryLayoutStore implements LayoutStore {
  private readonly layouts = new Map<string, SavedLayout>();
  async read(user: string) { return this.layouts.get(user) ?? emptyLayout; }
  async save(user: string, version: number, layout: PersonalLayout) {
    if ((this.layouts.get(user)?.version ?? 0) !== version) return null;
    const saved = { ...layout, version: version + 1 };
    this.layouts.set(user, saved);
    return saved;
  }
}
