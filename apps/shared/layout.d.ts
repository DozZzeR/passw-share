/** Same shape as SavedLayout in @passw-share/core; kept here so the web app needs no core import. */
export interface LayoutFolder { id: string; name: string; entries: string[] }
export type LayoutSort = 'title-asc' | 'title-desc' | 'manual';
export interface SavedLayout { version: number; sort: LayoutSort; folders: LayoutFolder[] }
export interface EntryLike { id: string; title: string }
export interface Group<T extends EntryLike> { id: string; name: string; items: T[] }
export const UNFILED: '';
export function groupEntries<T extends EntryLike>(items: readonly T[], layout: SavedLayout | null): Group<T>[];
export function addFolder(layout: SavedLayout, name: string, id: string): SavedLayout;
export function renameFolder(layout: SavedLayout, folderId: string, name: string): SavedLayout;
export function removeFolder(layout: SavedLayout, folderId: string): SavedLayout;
export function moveFolder(layout: SavedLayout, folderId: string, index: number): SavedLayout;
export function moveEntry(layout: SavedLayout, entryId: string, folderId: string, beforeId?: string): SavedLayout;
export function stepEntry<T extends EntryLike>(layout: SavedLayout, shown: Group<T>[], entryId: string, delta: 1 | -1): SavedLayout | null;
export function freezeOrder<T extends EntryLike>(layout: SavedLayout, group: Group<T>): SavedLayout;
