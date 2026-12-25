// Synthetic records; no browser, server, or live data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {cellTip, crossCounts, heatLevel, heatmapGrid, heatmapView, legendScale, rowDifferences, shown} from '../web/heatmap-model.mjs';
import {fieldValue} from '../web/record-groups.mjs';
import {filterAndSort} from '../web/record-filter.mjs';

const record = (id, fields) => ({id, message_count: 1, tool_call_count: 0, fields});
const records = [
  ...Array.from({length: 12}, (_, i) => record('a' + i, {agent: 'alpha', topic: 'files'})),
  ...Array.from({length: 3}, (_, i) => record('b' + i, {agent: 'alpha', topic: 'network'})),
  ...Array.from({length: 5}, (_, i) => record('c' + i, {agent: 'beta', topic: 'network'})),
  record('d0', {agent: 'beta'}),
  record('e0', {topic: 'files'}),
];

test('cross counts give one entry per pair of values, with no value as the empty text', () => {
  const cells = crossCounts(records, r => fieldValue(r, 'agent'), r => fieldValue(r, 'topic'));
  assert.deepEqual(cells.sort(), [['', 'files', 1], ['alpha', 'files', 12], ['alpha', 'network', 3], ['beta', '', 1], ['beta', 'network', 5]].sort());
});

test('the grid puts the most common values first and no value last, with totals for each line', () => {
  const grid = heatmapGrid(crossCounts(records, r => fieldValue(r, 'agent'), r => fieldValue(r, 'topic')));
  assert.deepEqual(grid.rows, [{value: 'alpha', total: 15}, {value: 'beta', total: 6}, {value: '', total: 1}]);
  assert.deepEqual(grid.columns, [{value: 'files', total: 13}, {value: 'network', total: 8}, {value: '', total: 1}]);
  assert.deepEqual(grid.counts, [[12, 3, 0], [0, 5, 1], [1, 0, 0]]);
  assert.equal(grid.total, 22);
});

test('cells are empty, on the scale, or gray for no value, and small ones are thin', () => {
  const view = heatmapView(heatmapGrid(crossCounts(records, r => fieldValue(r, 'agent'), r => fieldValue(r, 'topic'))));
  const kinds = view.cells.map(row => row.map(cell => cell.kind));
  assert.deepEqual(kinds, [['value', 'value', 'empty'], ['empty', 'value', 'none'], ['none', 'empty', 'empty']]);
  // The scale's top is the largest cell with both values; the gray cells are not on it.
  assert.equal(view.max, 12);
  assert.equal(view.cells[0][0].level, 5);
  assert.ok(view.cells[0][1].level < view.cells[1][1].level);
  assert.deepEqual(view.thinCells.map(cell => [cell.row, cell.column, cell.count]), [['alpha', 'network', 3], ['beta', 'network', 5]]);
  assert.deepEqual(heatmapView(heatmapGrid([['x', 'y', 4]]), {thin: 4}).thinCells, []);
  assert.equal(view.cells[0][1].text, '3');
  assert.equal(legendScale(view), '(log scale, max 12)');
  assert.deepEqual(cellTip(view.cells[0][1], {rowField: 'agent', columnField: 'topic'}),
    ['agent: alpha', 'topic: network', '3 records', '20% of the row · 38% of the column']);
  assert.deepEqual(cellTip(view.cells[2][0], {rowField: 'agent', columnField: 'topic'}).slice(0, 2), ['agent: No value', 'topic: files']);
});

test('row shares color each cell by its share of its row', () => {
  const view = heatmapView(heatmapGrid(crossCounts(records, r => fieldValue(r, 'agent'), r => fieldValue(r, 'topic'))), {share: true});
  assert.deepEqual(view.cells[0].map(cell => cell.text), ['80%', '20%', '']);
  // beta's records with a topic are all on network, but a sixth lacks one, so its share is 83%.
  assert.equal(view.cells[1][1].text, '83%');
  assert.equal(Math.round(view.max), 83);
  assert.equal(view.cells[1][1].level, 5);
  assert.equal(legendScale(view), '(max 83% of a row)');
  // Shares are on a linear scale, so 20% of a row is in the second of five steps when the most is 83%.
  assert.equal(view.cells[0][1].level, 2);
});

test('the color scale is logarithmic and never skips a nonzero cell', () => {
  assert.equal(heatLevel(0, 100), 0);
  assert.equal(heatLevel(1, 100000), 1);
  assert.equal(heatLevel(100000, 100000), 5);
  assert.equal(heatLevel(316, 100000), 3);
  assert.ok(heatLevel(10, 1000) > heatLevel(1, 1000));
  assert.equal(heatLevel(5, 0), 0);
});

test('an axis with too many values folds the least common into one Other line', () => {
  const cells = Array.from({length: 8}, (_, i) => /** @type {[string, string, number]} */ (['v' + i, 'c', 8 - i]));
  const grid = heatmapGrid([...cells, ['', 'c', 2]], {maxAxis: 4});
  assert.deepEqual(grid.rows.map(row => row.value), ['v0', 'v1', 'v2', null, '']);
  assert.deepEqual(grid.rows[3], {value: null, total: 5 + 4 + 3 + 2 + 1, folded: 5});
  assert.deepEqual(grid.counts.map(row => row[0]), [8, 7, 6, 15, 2]);
  const view = heatmapView(grid, {thin: 100});
  // Cells in the Other line are not thin: they add up several values.
  assert.deepEqual(view.thinCells.map(cell => cell.row), ['v0', 'v1', 'v2']);
  assert.equal(shown(null), 'Other');
});

test('values the server already folded join the Other line with the count it gives', () => {
  const grid = heatmapGrid([['v0', 'c', 8], ['v1', 'c', 7], [null, 'c', 9], [null, 'd', 1], ['', 'd', 2]], {maxAxis: 3, folded: {rows: 4}});
  assert.deepEqual(grid.rows.map(row => row.value), ['v0', 'v1', null, '']);
  assert.deepEqual(grid.rows[2], {value: null, total: 10, folded: 4});
  assert.deepEqual(grid.columns.map(column => column.value), ['c', 'd']);
  assert.deepEqual(grid.counts.map(row => row[0]), [8, 7, 9, 0]);
});

test('the reader keeps the records that match both of a heatmap cell’s values', () => {
  const ids = rows => rows.map(row => row.id);
  assert.deepEqual(ids(filterAndSort(records, {}, {field: 'agent', fieldValue: 'beta', fields: [['topic', 'network']]})), ['c0', 'c1', 'c2', 'c3', 'c4']);
  assert.deepEqual(ids(filterAndSort(records, {}, {field: 'agent', fieldValue: 'beta', fields: [['topic', '']]})), ['d0']);
});

test('row differences compare the mix of column values among the records that have both fields', () => {
  // Three rows: two with the same mix at different sizes, and one that leans the other way and has a value of its own.
  /** @type {[string, string, number][]} */
  const cells = [['train', 'files', 9], ['train', 'network', 3], ['holdout', 'files', 3], ['holdout', 'network', 1],
    ['test', 'files', 2], ['test', 'network', 6], ['test', 'mail', 2], ['test', '', 3], ['', 'files', 40]];
  const table = rowDifferences(cells);
  // Rows hold the most records first, counting the ones without a column value, and a record without a row value is in no row.
  assert.deepEqual(table.rows, [{value: 'test', total: 10, without: 3, missing: 0}, {value: 'train', total: 12, without: 0, missing: 1},
    {value: 'holdout', total: 4, without: 0, missing: 1}]);
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, actual + ' is not ' + expected);
  // Half the summed differences in share: (|0.2 - 0.75| + |0.6 - 0.25| + |0.2 - 0|) / 2.
  assert.deepEqual(table.pairs.map(pair => [pair.a, pair.b]), [[0, 1], [0, 2], [1, 2]]);
  near(table.pairs[0].distance, 0.55);
  near(table.pairs[1].distance, 0.55);
  near(table.pairs[2].distance, 0);
  assert.deepEqual([table.largest?.a, table.largest?.b], [0, 1]);
  // The values with the largest gap between two rows come first, and the records without a value are in no share.
  assert.deepEqual(table.columns.map(column => column.value), ['files', 'network', 'mail']);
  assert.deepEqual(table.columns[0].counts, [2, 9, 3]);
  assert.deepEqual(table.columns[2].shares, [0.2, 0, 0]);
  near(table.columns[0].gap, 0.55);
  near(table.columns[1].gap, 0.35);
});

test('rows with no value in common differ by everything, and a row without values is compared with none', () => {
  const table = rowDifferences([['a', 'x', 5], ['b', 'y', 2], ['c', '', 7]]);
  assert.deepEqual(table.rows, [{value: 'c', total: 0, without: 7, missing: 0}, {value: 'a', total: 5, without: 0, missing: 1},
    {value: 'b', total: 2, without: 0, missing: 1}]);
  assert.deepEqual(table.pairs, [{a: 1, b: 2, distance: 1}]);
  assert.deepEqual(table.columns.map(column => column.shares), [[null, 1, 0], [null, 0, 1]]);
  // One row alone has nothing to differ from.
  const alone = rowDifferences([['a', 'x', 5], ['a', 'y', 1]]);
  assert.deepEqual(alone.pairs, []);
  assert.equal(alone.largest, null);
  assert.deepEqual(alone.columns.map(column => column.gap), [0, 0]);
});
