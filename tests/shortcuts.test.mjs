import test from 'node:test';
import assert from 'node:assert/strict';
import {findShortcut, shortcutConflicts, shortcutGroups, strokeMatches} from '../web/shortcuts.mjs';

const table = [
  {group: 'Trajectories', label: 'Next', keys: [{key: 'ArrowDown', shift: false, show: '↓'}]},
  {group: 'Trajectories', label: 'Next unjudged', keys: [{key: 'ArrowDown', shift: true, show: 'Shift+↓'}]},
  {group: 'Review', label: 'Uncertain', keys: [{key: '3'}, {key: 'u'}]},
  {group: 'Trajectories', label: 'Search', keys: [{key: '/'}]},
  {group: 'Layout', label: 'List the shortcuts', keys: [{key: '?'}]},
];

test('a stroke matches letters in either case and follows Shift only when it says so', () => {
  assert.equal(strokeMatches({key: 'u'}, {key: 'u'}), true);
  assert.equal(strokeMatches({key: 'u'}, {key: 'U', shiftKey: true}), true);
  assert.equal(strokeMatches({key: 'u'}, {key: 'j'}), false);
  // A question mark needs Shift on some layouts and not on others.
  assert.equal(strokeMatches({key: '?'}, {key: '?', shiftKey: true}), true);
  assert.equal(strokeMatches({key: '?'}, {key: '?', shiftKey: false}), true);
  assert.equal(strokeMatches({key: 'ArrowDown', shift: false}, {key: 'ArrowDown', shiftKey: true}), false);
  assert.equal(strokeMatches({key: 'ArrowDown', shift: true}, {key: 'ArrowDown', shiftKey: true}), true);
  // Named keys are compared exactly, so a letter never matches the start of a key name.
  assert.equal(strokeMatches({key: 'e'}, {key: 'Enter'}), false);
  assert.equal(strokeMatches({key: 'ArrowDown'}, {key: 'arrowdown'}), false);
});

test('the key handler finds the one shortcut a key press belongs to', () => {
  assert.equal(findShortcut(table, {key: 'ArrowDown', shiftKey: false}).label, 'Next');
  assert.equal(findShortcut(table, {key: 'ArrowDown', shiftKey: true}).label, 'Next unjudged');
  assert.equal(findShortcut(table, {key: '3'}).label, 'Uncertain');
  assert.equal(findShortcut(table, {key: 'U'}).label, 'Uncertain');
  assert.equal(findShortcut(table, {key: 'x'}), null);
  assert.equal(findShortcut([], {key: 'u'}), null);
});

test('the shortcut list groups the same table in its own order', () => {
  assert.deepEqual(shortcutGroups(table), [
    {group: 'Trajectories', rows: [{keys: ['↓'], label: 'Next'}, {keys: ['Shift+↓'], label: 'Next unjudged'}, {keys: ['/'], label: 'Search'}]},
    {group: 'Review', rows: [{keys: ['3', 'u'], label: 'Uncertain'}]},
    {group: 'Layout', rows: [{keys: ['?'], label: 'List the shortcuts'}]},
  ]);
});

test('a shortcut the layout cannot run is neither listed nor triggered', () => {
  let wide = false;
  const withSidebar = [...table, {group: 'Layout', label: 'Sidebar', keys: [{key: '['}], available: () => wide}];
  assert.equal(findShortcut(withSidebar, {key: '['}), null);
  assert.deepEqual(shortcutGroups(withSidebar).at(-1), {group: 'Layout', rows: [{keys: ['?'], label: 'List the shortcuts'}]});
  wide = true;
  assert.equal(findShortcut(withSidebar, {key: '['}).label, 'Sidebar');
  assert.deepEqual(shortcutGroups(withSidebar).at(-1).rows.at(-1), {keys: ['['], label: 'Sidebar'});
});

test('two shortcuts on one key press are reported as a conflict', () => {
  assert.deepEqual(shortcutConflicts(table), []);
  assert.deepEqual(shortcutConflicts([...table, {group: 'Review', label: 'Undo', keys: [{key: 'U'}]}]), [['Uncertain', 'Undo']]);
  // A stroke that ignores Shift overlaps with both of the strokes that name it.
  assert.deepEqual(shortcutConflicts([...table, {group: 'Trajectories', label: 'Scroll', keys: [{key: 'ArrowDown'}]}]),
    [['Next', 'Scroll'], ['Next unjudged', 'Scroll']]);
});
