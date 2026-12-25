import test from 'node:test';
import assert from 'node:assert/strict';
import {belowThreshold, coverageIndex, missInterval, precedents, supportBand, supportGrid, supportSummary} from '../web/split-coverage-model.mjs';

test('counts record-weighted coverage and four exclusive kinds of precedent', () => {
  const records = [];
  function add(split, kind, context, count) {
    for (let i = 0; i < count; i++) records.push({split, fields: {kind, context}});
  }
  add('a','one','room',2);
  add('a','two','room',1);
  add('b','one','room',3);
  add('b','three','room',1);
  for (const kind of ['one','two','three','four']) add('c',kind,'room',1);
  add('c','four','room',2);
  add('c','one','',1);
  for (const record of records.slice(3,6)) record.label = 'flagged';
  const index = coverageIndex(records,['split','kind','context'],['a','b','c'],{
    population: records.slice(3,5), records: [records[3]],
  });
  assert.deepEqual(index.total,[3,4,7]);
  assert.deepEqual(index.labeled,[3,4,6]);
  assert.deepEqual(precedents(index.cells).map(group => group.map(cell => cell.values[0])),[['one'],['two'],['three'],['four']]);
  assert.deepEqual(belowThreshold(index.cells,2,2).map(cell => cell.values[0]),['four','two','three']);
  assert.equal(index.cells[0].misses,1);
  assert.equal(index.cells[0].positives,2);
  assert.equal(index.cells[0].validationLabeled,3);
  assert.equal(missInterval(0,0),null);
  assert.deepEqual(missInterval(1,2).map(x => Math.round(100*x)),[9,91]);
});

test('support map counts exact pairs per split, orders lines, and sums target records below the threshold', () => {
  const records = [];
  function add(split, kind, room, count) {
    for (let i = 0; i < count; i++) records.push({split, fields: {kind, room}});
  }
  add('ref','one','east',12);
  add('ref','two','east',3);
  add('ref','two','west',4);
  add('ref','one','',2);
  add('target','one','east',5);
  add('target','two','east',7);
  add('target','three','west',2);
  add('target','','west',4);
  add('other','three','west',9);
  const grid = supportGrid(records, ['split','kind','room'], ['ref','target']);
  assert.deepEqual(grid.rows.map(line => [line.value, line.target, line.reference]),
    [['two',7,7],['one',5,14],['three',2,0],['',4,0]]);
  assert.deepEqual(grid.columns.map(line => line.value), ['east','west','']);
  assert.deepEqual(grid.totals, {reference: 21, target: 18});
  assert.deepEqual(grid.complete, {reference: 19, target: 14});
  assert.deepEqual(grid.cell('two','west'), {row:'two', column:'west', reference:4, target:0});
  assert.deepEqual(grid.cell('three','east'), {row:'three', column:'east', reference:0, target:0});
  const summary = supportSummary(grid, 10);
  assert.equal(summary.count, 9);
  assert.equal(summary.complete, 14);
  assert.deepEqual([summary.largest.row, summary.largest.column], ['two','east']);
  // A missing value never counts toward the headline, at any threshold.
  assert.equal(supportSummary(grid, 13).count, 14);
  assert.equal(supportSummary(grid, 1).count, 2);
  assert.deepEqual([0, 1, 9, 10, 49, 50, 900].map(supportBand), [0, 1, 1, 2, 2, 3, 3]);
});

test('support map reports no share when no target record has both fields', () => {
  const records = [{split:'ref', fields:{kind:'one', room:'east'}}, {split:'target', fields:{kind:'one'}}];
  const summary = supportSummary(supportGrid(records, ['split','kind','room'], ['ref','target']), 10);
  assert.equal(summary.share, null);
  assert.equal(summary.largest, null);
});
