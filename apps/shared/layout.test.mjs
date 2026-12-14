import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addFolder, groupEntries, moveEntry, moveFolder, removeFolder, renameFolder, stepEntry, UNFILED } from './layout.mjs';

const e = (id, title = id) => ({ id, title });
const base = { version: 3, sort: 'title-asc', folders: [{ id: 'w', name: 'Work', entries: ['b', 'a', 'hidden'] }, { id: 'h', name: 'Home', entries: [] }] };
const items = [e('a', 'Alpha'), e('b', 'Beta'), e('c', 'Gamma'), e('d', 'Delta')];
const ids = (groups) => groups.map((g) => [g.id, g.items.map((i) => i.id)]);

test('groups follow layout order with Unfiled last; manual keeps saved order', () => {
  assert.deepEqual(ids(groupEntries(items, base)), [['w', ['a', 'b']], ['h', []], [UNFILED, ['d', 'c']]]);
  assert.deepEqual(ids(groupEntries(items, { ...base, sort: 'manual' }))[0], ['w', ['b', 'a']]);
  assert.deepEqual(ids(groupEntries(items, null)), [[UNFILED, ['a', 'b', 'c', 'd']]]);
});

test('folder edits keep version and hidden entries', () => {
  let l = addFolder(base, '  Bank ', 'k');
  assert.equal(l.folders[2].name, 'Bank');
  l = renameFolder(moveFolder(l, 'k', 0), 'k', 'Banks');
  assert.deepEqual(l.folders.map((f) => f.name), ['Banks', 'Work', 'Home']);
  assert.deepEqual(removeFolder(l, 'w').folders.map((f) => f.id), ['k', 'h']);
  assert.equal(l.version, 3);
});

test('moving entries between and inside groups', () => {
  const moved = moveEntry(base, 'c', 'h');
  assert.deepEqual(moved.folders[1].entries, ['c']);
  assert.equal(moved.sort, 'title-asc');
  const reordered = moveEntry(base, 'a', 'w', 'b');
  assert.deepEqual(reordered.folders[0].entries, ['a', 'b', 'hidden']);
  assert.equal(reordered.sort, 'manual');
  assert.deepEqual(moveEntry(base, 'a', UNFILED).folders[0].entries, ['b', 'hidden']);
});

test('keyboard steps move one place, then across group edges', () => {
  const shown = groupEntries(items, base); // Work: a, b (A–Z)
  const down = stepEntry(base, shown, 'a', 1);
  assert.deepEqual(down.folders[0].entries, ['b', 'a', 'hidden']);
  assert.equal(down.sort, 'manual');
  const intoHome = stepEntry(base, shown, 'b', 1);
  assert.deepEqual(intoHome.folders[1].entries, ['b']);
  const fromUnfiled = stepEntry(base, shown, 'd', -1);
  assert.deepEqual(fromUnfiled.folders[1].entries, ['d']);
  assert.equal(stepEntry(base, shown, 'a', -1), null);
});
