import React, { useRef, useState } from 'react';
import { SharedIcon as Icon } from './icons.jsx';
import { addFolder, groupEntries, moveEntry, moveFolder, removeFolder, renameFolder, stepEntry, UNFILED } from './layout.mjs';

export const MAX_GROUPS = 100;
export const GROUP_NAME_MAX = 80;

/** Sort choice and the "Edit groups" switch; they sit next to the project picker. */
export function GroupTools({ layout, ready, save, editing, onEditingChange }) {
  return <div className="pws-group-tools">
    <select className="pws-input pws-group-tools__sort" aria-label="Sort entries" title="Sort entries" disabled={!ready} value={layout.sort}
      onChange={(e) => void save({ ...layout, sort: e.target.value })}>
      <option value="title-asc">A–Z</option>
      <option value="title-desc">Z–A</option>
      <option value="manual">Manual</option>
    </select>
    <button type="button" className="pws-btn pws-btn--icon" aria-pressed={editing} aria-label="Edit groups" title="Edit groups"
      onClick={() => onEditingChange(!editing)}><Icon name="pencil" /></button>
  </div>;
}

/**
 * Personal entries as a one-level tree: a tinted header per group (▸/▾, name, count, ⋯ menu),
 * entries under it, Unfiled last. In edit mode groups and entries are dragged by their handle,
 * or moved with ↑/↓ while the handle has focus; groups are renamed in place.
 */
export function GroupTree({ items, layout, ready, save, editing, onEditingChange, collapsed, onToggle, filtering, renderEntry, newId }) {
  const shown = groupEntries(items, layout);
  const [menu, setMenu] = useState(null);
  const [renaming, setRenaming] = useState(null);
  const [newName, setNewName] = useState('');
  const [drag, setDrag] = useState(null);
  const [dropAt, setDropAt] = useState(null);
  const focusAfter = useRef(null);

  const run = (next, focusId) => {
    if (!next || !ready) return;
    focusAfter.current = focusId ?? null;
    void save(next).then(() => {
      const id = focusAfter.current;
      if (id) globalThis.requestAnimationFrame(() => globalThis.document.querySelector(`[data-grip="${globalThis.CSS?.escape ? globalThis.CSS.escape(id) : id}"]`)?.focus());
    });
  };

  const folderIndex = (id) => layout.folders.findIndex((f) => f.id === id);
  const visible = shown.filter((g) => editing || (filtering ? g.items.length : g.items.length || g.id !== UNFILED));

  const dropProps = (target) => (!editing ? {} : {
    onDragOver: (e) => {
      if (!drag) return;
      if (drag.kind === 'folder' && target.kind !== 'folder') return;
      e.preventDefault();
      setDropAt(target.key);
    },
    onDragLeave: () => setDropAt((k) => (k === target.key ? null : k)),
    onDrop: (e) => {
      e.preventDefault();
      setDropAt(null);
      if (!drag) return;
      if (drag.kind === 'folder' && target.kind === 'folder') run(moveFolder(layout, drag.id, folderIndex(target.group) - (folderIndex(drag.id) < folderIndex(target.group) ? 1 : 0)));
      else if (drag.kind === 'entry' && target.kind === 'entry' && target.id !== drag.id) run(moveEntry(layout, drag.id, target.group, target.id));
      else if (drag.kind === 'entry' && target.kind !== 'entry') run(moveEntry(layout, drag.id, target.group));
      setDrag(null);
    },
  });
  const dragProps = (source) => ({
    draggable: ready,
    onDragStart: (e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', source.id); setDrag(source); },
    onDragEnd: () => { setDrag(null); setDropAt(null); },
  });

  const renameDone = useRef(false);
  const startRename = (id) => { renameDone.current = false; setRenaming(id); };
  const commitRename = (folder, value) => {
    // Enter commits and unmounts the input, which then blurs: commit once.
    if (renameDone.current) return;
    renameDone.current = true;
    setRenaming(null);
    const name = value.trim();
    if (name && name !== folder.name) run(renameFolder(layout, folder.id, name));
  };

  return <div className={'pws-tree' + (editing ? ' pws-tree--editing' : '')}>
    {editing && <div className="pws-tree__banner" role="status">
      <Icon name="pencil" />
      <span>Drag groups and entries by <span aria-hidden="true">⠿</span> or focus it and press ↑ / ↓.</span>
      <button type="button" className="pws-btn pws-btn--sm" onClick={() => onEditingChange(false)}>Done</button>
    </div>}
    {visible.map((group) => {
      const folder = group.id === UNFILED ? null : layout.folders.find((f) => f.id === group.id);
      const open = editing || filtering || !collapsed.includes(group.id);
      const headKey = 'head:' + group.id;
      const at = folder ? folderIndex(folder.id) : -1;
      return <section key={group.id || 'unfiled'} className="pws-group" aria-label={folder ? folder.name : 'Unfiled'}>
        <div className={'pws-group__head' + (folder ? '' : ' pws-group__head--unfiled') + (dropAt === headKey ? ' is-drop' : '')}
          {...dropProps({ kind: folder ? 'folder' : 'unfiled', key: headKey, group: group.id })}
          {...(editing && folder ? dragProps({ kind: 'folder', id: folder.id }) : {})}>
          {editing && folder
            ? <button type="button" className="pws-grip" data-grip={folder.id} disabled={!ready} aria-label={`Move group ${folder.name}`}
                title="Drag, or press ↑ / ↓"
                onKeyDown={(e) => {
                  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
                  e.preventDefault();
                  run(moveFolder(layout, folder.id, at + (e.key === 'ArrowUp' ? -1 : 1)), folder.id);
                }}><Icon name="grip" /></button>
            : null}
          {renaming === group.id && folder
            ? <input className="pws-input pws-group__rename" aria-label="Group name" autoFocus defaultValue={folder.name} maxLength={GROUP_NAME_MAX}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') { e.preventDefault(); commitRename(folder, e.currentTarget.value); }
                  if (e.key === 'Escape') { renameDone.current = true; setRenaming(null); }
                }}
                onBlur={(e) => commitRename(folder, e.currentTarget.value)} />
            : <button type="button" className="pws-group__toggle" aria-expanded={open} disabled={editing || filtering}
                onClick={() => onToggle(group.id)}>
                {!editing && <span className="pws-group__tri"><Icon name="tri" filled /></span>}
                {folder && <Icon name="folder" />}
                <span className="pws-group__name">{folder ? folder.name : 'Unfiled'}</span>
                <span className="pws-group__count" aria-label={`${group.items.length} entries`}>{group.items.length}</span>
              </button>}
          {folder && renaming !== group.id && <div className="pws-menu" onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setMenu(null);
          }} onKeyDown={(e) => { if (e.key === 'Escape') setMenu(null); }}>
            <button type="button" className="pws-btn pws-btn--icon pws-btn--ghost" aria-label={`Group ${folder.name} actions`}
              aria-expanded={menu === folder.id} onClick={() => setMenu(menu === folder.id ? null : folder.id)}><Icon name="more" /></button>
            {menu === folder.id && <div className="pws-menu__pop" role="group" aria-label={`Group ${folder.name} actions`}>
              <button type="button" disabled={!ready} onClick={() => { setMenu(null); startRename(folder.id); }}><Icon name="pencil" />Rename</button>
              <button type="button" disabled={!ready || at === 0} onClick={() => { setMenu(null); run(moveFolder(layout, folder.id, at - 1)); }}><Icon name="up" />Move up</button>
              <button type="button" disabled={!ready || at === layout.folders.length - 1} onClick={() => { setMenu(null); run(moveFolder(layout, folder.id, at + 1)); }}><Icon name="down" />Move down</button>
              <hr />
              <button type="button" className="pws-menu__danger" disabled={!ready} title="Its entries move to Unfiled"
                onClick={() => { setMenu(null); run(removeFolder(layout, folder.id)); }}><Icon name="trash" />Delete group</button>
            </div>}
          </div>}
        </div>
        {open && (group.items.length || editing) ? <ul className="pws-group__items">
          {group.items.map((item) => editing
            ? <li key={item.id} className={'pws-entry-row' + (dropAt === 'entry:' + item.id ? ' is-drop' : '') + (drag?.id === item.id ? ' is-dragging' : '')}
                {...dragProps({ kind: 'entry', id: item.id })}
                {...dropProps({ kind: 'entry', key: 'entry:' + item.id, group: group.id, id: item.id })}>
                <button type="button" className="pws-grip" data-grip={item.id} disabled={!ready} aria-label={`Move ${item.title}`}
                  title="Drag, or press ↑ / ↓"
                  onKeyDown={(e) => {
                    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
                    e.preventDefault();
                    run(stepEntry(layout, shown, item.id, e.key === 'ArrowUp' ? -1 : 1), item.id);
                  }}><Icon name="grip" /></button>
                <span className="pws-fav" aria-hidden="true">{(item.title.trim()[0] ?? '?').toUpperCase()}</span>
                <span className="pws-entry-row__text"><strong>{item.title}</strong>{item.domain ? <small>{item.domain}</small> : null}</span>
                <select className="pws-input pws-entry-row__move" aria-label={`Group of ${item.title}`} disabled={!ready} value={group.id}
                  onChange={(e) => run(moveEntry(layout, item.id, e.target.value))}>
                  {layout.folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                  <option value={UNFILED}>Unfiled</option>
                </select>
              </li>
            : renderEntry(item))}
          {editing && !group.items.length ? <li className="pws-group__empty">Drop entries here</li> : null}
        </ul> : null}
      </section>;
    })}
    {editing && <form className="pws-tree__new" onSubmit={(e) => {
      e.preventDefault();
      if (!newName.trim()) return;
      run(addFolder(layout, newName, newId()));
      setNewName('');
    }}>
      <Icon name="plus" />
      <input aria-label="New group name" placeholder="New group" maxLength={GROUP_NAME_MAX} value={newName} onChange={(e) => setNewName(e.target.value)} />
      <button type="submit" className="pws-btn pws-btn--sm" disabled={!ready || !newName.trim() || layout.folders.length >= MAX_GROUPS}>Add group</button>
    </form>}
  </div>;
}
