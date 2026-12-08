import { useState } from 'react';
import type { PersonalFolder, SavedLayout } from '@passw-share/core';
import type { SecretSummary } from '../shared/types.js';

export function groupEntries(items: SecretSummary[], layout: SavedLayout | null) {
  if (!layout) return [{ id: '', name: '', items }];
  const unfiled = { id: '', name: 'Unfiled', items: [] as SecretSummary[] };
  const groups = layout.folders.map(({ id, name }) => ({ id, name, items: [] as SecretSummary[] }));
  const byEntry = new Map(layout.folders.flatMap((folder, i) => folder.entries.map((id) => [id, groups[i]!] as const)));
  for (const item of items) (byEntry.get(item.id) ?? unfiled).items.push(item);
  for (const group of [...groups, unfiled]) group.items.sort((a, b) =>
    (layout.sort === 'title-desc' ? -1 : 1) * a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  return [...groups, unfiled];
}

interface Props {
  layout: SavedLayout;
  ready: boolean;
  save(layout: SavedLayout): Promise<void>;
}

export function PersonalFolders({ layout, ready, save }: Props) {
  const [name, setName] = useState('');
  const [manage, setManage] = useState(false);
  const changeFolders = (folders: PersonalFolder[]) => save({ ...layout, folders });
  return <fieldset disabled={!ready} className="pws-form">
    <legend>Personal layout</legend>
    <label className="pws-field">Sort entries
      <select value={layout.sort} onChange={(e) => void save({ ...layout, sort: e.target.value === 'title-desc' ? 'title-desc' : 'title-asc' })}>
        <option value="title-asc">Title A–Z</option><option value="title-desc">Title Z–A</option>
      </select>
    </label>
    <button type="button" className="pws-btn" aria-expanded={manage} onClick={() => setManage(!manage)}>Manage folders</button>
    {manage && <>
      <form className="pws-row" onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim()) return;
        void changeFolders([...layout.folders, { id: crypto.randomUUID(), name: name.trim(), entries: [] }]);
        setName('');
      }}>
        <label className="pws-field">Folder name<input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></label>
        <button type="submit" disabled={!name.trim() || layout.folders.length >= 100}>Add folder</button>
      </form>
      {layout.folders.map((folder, index) => <div key={folder.id} className="pws-row">
        <span>{folder.name}</span>
        <button type="button" disabled={!index} aria-label={`Move ${folder.name} up`} onClick={() => {
          const folders = [...layout.folders];
          folders.splice(index, 1);
          folders.splice(index - 1, 0, folder);
          void changeFolders(folders);
        }}>↑</button>
        <button type="button" aria-label={`Remove folder ${folder.name}`} onClick={() =>
          void changeFolders(layout.folders.filter((f) => f.id !== folder.id))}>Remove folder</button>
      </div>)}
    </>}
  </fieldset>;
}
