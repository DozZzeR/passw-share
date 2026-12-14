/**
 * Pure helpers for the personal layout (groups of entries), shared by the web app and the popup.
 * Every helper returns a new layout and never touches the version; the caller saves it.
 * Entry ids that are not visible right now (filtered out, or in another project) are kept as they are.
 */

export const UNFILED = '';

const byTitle = (a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id);

/** Groups in layout order, then Unfiled. With `manual` sort a group keeps its saved order; Unfiled is always A–Z. */
export function groupEntries(items, layout) {
  if (!layout) return [{ id: UNFILED, name: '', items: [...items] }];
  const unfiled = { id: UNFILED, name: 'Unfiled', items: [] };
  const groups = layout.folders.map(({ id, name }) => ({ id, name, items: [] }));
  const where = new Map();
  layout.folders.forEach((folder, i) => folder.entries.forEach((id, at) => where.set(id, { group: groups[i], at })));
  for (const item of items) (where.get(item.id)?.group ?? unfiled).items.push(item);
  const desc = layout.sort === 'title-desc' ? -1 : 1;
  for (const group of groups) {
    group.items.sort(layout.sort === 'manual'
      ? (a, b) => where.get(a.id).at - where.get(b.id).at
      : (a, b) => desc * byTitle(a, b));
  }
  unfiled.items.sort((a, b) => (layout.sort === 'title-desc' ? -1 : 1) * byTitle(a, b));
  return [...groups, unfiled];
}

export function addFolder(layout, name, id) {
  return { ...layout, folders: [...layout.folders, { id, name: name.trim(), entries: [] }] };
}

export function renameFolder(layout, folderId, name) {
  return { ...layout, folders: layout.folders.map((f) => (f.id === folderId ? { ...f, name: name.trim() } : f)) };
}

/** The group goes away; its entries fall back to Unfiled. No entry is deleted. */
export function removeFolder(layout, folderId) {
  return { ...layout, folders: layout.folders.filter((f) => f.id !== folderId) };
}

/** Puts the group at `index` (clamped) among the groups. */
export function moveFolder(layout, folderId, index) {
  const from = layout.folders.findIndex((f) => f.id === folderId);
  if (from < 0) return layout;
  const folders = [...layout.folders];
  const [folder] = folders.splice(from, 1);
  folders.splice(Math.max(0, Math.min(index, folders.length)), 0, folder);
  return { ...layout, folders };
}

/**
 * Moves an entry into a group (UNFILED takes it out of every group), before `beforeId` when that
 * entry is in the target group, otherwise at the end. Reordering inside a group switches to manual sort.
 */
export function moveEntry(layout, entryId, folderId, beforeId) {
  const source = layout.folders.find((f) => f.entries.includes(entryId));
  const folders = layout.folders.map((f) => {
    const entries = f.entries.filter((id) => id !== entryId);
    if (f.id !== folderId) return entries.length === f.entries.length ? f : { ...f, entries };
    const at = beforeId ? entries.indexOf(beforeId) : -1;
    entries.splice(at < 0 ? entries.length : at, 0, entryId);
    return { ...f, entries };
  });
  const reordered = folderId !== UNFILED && source?.id === folderId;
  return { ...layout, folders, ...(reordered ? { sort: 'manual' } : {}) };
}

/**
 * One keyboard step for an entry, over the groups as shown: inside a group it swaps with its
 * neighbour; past a group's edge it goes to the end (moving down: the start) of the next group.
 * `shown` is the output of groupEntries. Returns null when there is nowhere to go.
 */
export function stepEntry(layout, shown, entryId, delta) {
  const g = shown.findIndex((group) => group.items.some((item) => item.id === entryId));
  if (g < 0) return null;
  const items = shown[g].items;
  const i = items.findIndex((item) => item.id === entryId);
  const group = shown[g];
  if (group.id !== UNFILED && i + delta >= 0 && i + delta < items.length) {
    // Freeze the shown order first, so a step from A–Z order moves exactly one place.
    const frozen = freezeOrder(layout, group);
    const neighbour = items[i + delta].id;
    if (delta < 0) return moveEntry(frozen, entryId, group.id, neighbour);
    const rest = frozen.folders.find((f) => f.id === group.id).entries.filter((id) => id !== entryId);
    return moveEntry(frozen, entryId, group.id, rest[rest.indexOf(neighbour) + 1]);
  }
  const next = shown[g + delta];
  if (!next) return null;
  if (next.id === UNFILED) return moveEntry(layout, entryId, UNFILED);
  return moveEntry(layout, entryId, next.id, delta > 0 ? next.items[0]?.id : undefined);
}

/** Saves the shown order of a group as its manual order (hidden ids stay after the shown ones). */
export function freezeOrder(layout, group) {
  if (layout.sort === 'manual' || group.id === UNFILED) return layout;
  const shownIds = group.items.map((item) => item.id);
  const shownSet = new Set(shownIds);
  return {
    ...layout,
    folders: layout.folders.map((f) => f.id === group.id
      ? { ...f, entries: [...shownIds, ...f.entries.filter((id) => !shownSet.has(id))] } : f),
  };
}
