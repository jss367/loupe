// The counting behind the distributions under the table's headers: bins over a column's numbers and the
// cross-filter rule, under which a column's own filter does not narrow its counts.
import test from 'node:test';
import assert from 'node:assert/strict';
import {binIndex, columnBins, crossCounts, judgeScores} from '../web/column-counts.mjs';
import {scoreHistogram} from '../web/score-axis.mjs';

test('a column of numbers gets the bins the judge score histogram draws', () => {
  const scores = [0.1, 0.3, 0.8, 0.8];
  const assessments = Object.fromEntries(scores.map((score, index) => ['r' + index, {verdict: '', score, reasoning: ''}]));
  const records = scores.map((_, index) => ({id: 'r' + index, label: null}));
  const histogram = scoreHistogram(/** @type {any} */ (records), assessments);
  assert.deepEqual(columnBins(judgeScores(records, assessments))?.bins, histogram?.bins.map(({from, to, max}) => ({from, to, max})));
  // Whole numbers that span a few values get a bin each, the last starting at the highest value.
  assert.deepEqual(columnBins([2, 4, 2], 12)?.bins, [{from: 2, to: 3, max: 3}, {from: 3, to: 4, max: 4}, {from: 4, to: 5, max: null}]);
  assert.equal(columnBins([], 12), null);
});

test('a number falls in the bin that includes its lower edge, and the last bin has no upper end', () => {
  const edges = [0, 5, 10, 15];
  assert.deepEqual([0, 4.9, 5, 14, 15, 99].map(value => binIndex(edges, value)), [0, 0, 1, 2, 2, 2]);
  assert.deepEqual([-1, null, undefined, NaN].map(value => binIndex(edges, value)), [-1, -1, -1, -1]);
});

test('judge scores leave out records without a finite score', () => {
  const assessments = {a: {verdict: 'x', score: 1, reasoning: ''}, b: {verdict: 'x', score: null, reasoning: ''}};
  assert.deepEqual(judgeScores([{id: 'a'}, {id: 'b'}, {id: 'c'}], assessments), [1]);
});

test('each column counts the records that every filter but its own lets through', () => {
  const records = [
    {id: 'a', label: 'safe', split: 'train'},
    {id: 'b', label: 'safe', split: 'test'},
    {id: 'c', label: 'unsafe', split: 'train'},
    {id: 'd', label: 'unsafe', split: 'test'},
    {id: 'e', label: null, split: 'test'},
  ];
  // The label filter keeps "safe" and the split filter keeps "train"; a third filter leaves out "d" alone.
  const rejectedBy = record => [
    ...(record.label === 'safe' ? [] : ['label']),
    ...(record.split === 'train' ? [] : ['split']),
    ...(record.id === 'd' ? ['other'] : []),
  ];
  const [label, split, neither] = crossCounts(records, rejectedBy, [
    {own: ['label'], key: record => record.label},
    {own: ['split'], key: record => record.split},
    {own: [], key: () => 'all'},
  ]);
  // The label column drops the label filter but keeps the split filter, so it counts a and c.
  assert.deepEqual(Object.fromEntries(label), {safe: 1, unsafe: 1});
  // The split column counts a and b, the "safe" records.
  assert.deepEqual(Object.fromEntries(split), {train: 1, test: 1});
  // A column with no filter of its own counts only what the list shows.
  assert.deepEqual(Object.fromEntries(neither), {all: 1});
});

test('a record without a value counts toward no bar', () => {
  const [counts] = crossCounts([{label: null}, {label: 'a'}], () => [], [{own: [], key: record => record.label}]);
  assert.deepEqual(Object.fromEntries(counts), {a: 1});
});
