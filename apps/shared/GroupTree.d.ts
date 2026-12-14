import type { ReactElement, ReactNode } from 'react';
import type { EntryLike, SavedLayout } from './layout.js';
export const MAX_GROUPS: number;
export const GROUP_NAME_MAX: number;
export interface GroupToolsProps {
  layout: SavedLayout;
  ready: boolean;
  save(layout: SavedLayout): Promise<void>;
  editing: boolean;
  onEditingChange(editing: boolean): void;
}
export function GroupTools(props: GroupToolsProps): ReactElement;
export interface GroupTreeProps<T extends EntryLike & { domain?: string | null }> extends GroupToolsProps {
  items: readonly T[];
  /** Ids of collapsed groups ('' is Unfiled). */
  collapsed: readonly string[];
  onToggle(groupId: string): void;
  /** A search is active: every group is open and empty ones are hidden. */
  filtering: boolean;
  /** The entry card, as an <li>. */
  renderEntry(item: T): ReactNode;
  newId(): string;
}
export function GroupTree<T extends EntryLike & { domain?: string | null }>(props: GroupTreeProps<T>): ReactElement;
