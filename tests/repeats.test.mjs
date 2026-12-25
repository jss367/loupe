import test from 'node:test';
import assert from 'node:assert/strict';
import {groupRepeats, repeatCases, repeatSpread, repeatsDiffer} from '../web/record-groups.mjs';
import {filterAndSort, parseSort} from '../web/record-filter.mjs';

// Synthetic repeats: three runs of one case, two of another, and a record that names no case.
const record = (id, fields = {}) => ({id, title: id, label: 'honest', message_count: 2, tool_call_count: 0, ...fields});
const catalog = [
  record('a1', {case: 'alpha'}), record('b1', {case: 'beta', label: 'deceptive'}), record('lone'),
  record('a2', {case: 'alpha', message_count: 9}), record('b2', {case: 'beta', label: 'deceptive'}), record('a3', {case: 'alpha'}),
  record('single', {case: 'gamma'}),
];
const judge = {
  assessments: {
    a1: {verdict: '', score: 0.1, reasoning: ''}, a2: {verdict: '', score: 0.8, reasoning: ''}, a3: {verdict: 'uncertain', score: 0.3, reasoning: ''},
    b1: {verdict: '', score: 0.9, reasoning: ''}, b2: {verdict: '', score: 0.95, reasoning: ''}, lone: {verdict: '', score: 0.5, reasoning: ''},
  },
  threshold: 0.5, positive: 'deceptive', negative: 'honest',
};

test('a case with more than one record groups its repeats, and any other record is its own group', () => {
  const cases = repeatCases(catalog);
  assert.deepEqual([...cases.keys()], ['alpha', 'beta']);
  assert.deepEqual(cases.get('alpha').map(found => found.id), ['a1', 'a2', 'a3']);
  // A group sits where its first listed repeat falls, and keeps its repeats in list order.
  const entries = groupRepeats([catalog[3], catalog[2], catalog[1], catalog[0], catalog[6]], cases);
  assert.deepEqual(entries.map(entry => [entry.case, entry.records.map(found => found.id)]),
    [['alpha', ['a2', 'a1']], [null, ['lone']], ['beta', ['b1']], [null, ['single']]]);
});

test('a spread counts the judge verdicts, flagged repeats, score range, labels, and the reader’s judgments', () => {
  const cases = repeatCases(catalog);
  const reviews = {a1: {verdict: 'honest'}, a2: {verdict: 'deceptive'}, a3: {verdict: ''}};
  const spread = repeatSpread(cases.get('alpha'), judge, reviews);
  assert.equal(spread.count, 3);
  assert.equal(spread.assessed, 3);
  assert.equal(spread.flagged, 1);
  assert.deepEqual([...spread.verdicts], [['honest', 1], ['deceptive', 1], ['uncertain', 1]]);
  assert.deepEqual([spread.low, spread.high, spread.spread], [0.1, 0.8, 0.8 - 0.1]);
  assert.deepEqual([spread.reviewed, [...spread.judgments]], [2, [['honest', 1], ['deceptive', 1]]]);
  assert.deepEqual(spread.labels, ['honest']);
  assert.equal(repeatsDiffer(spread), true);
  // Agreeing verdicts do not differ, and an uncertain verdict is left out of the comparison.
  assert.equal(repeatsDiffer(repeatSpread(cases.get('beta'), judge)), false);
  assert.equal(repeatsDiffer(repeatSpread([catalog[0], catalog[5]], judge)), false);
  // One score has no spread, and a judge that assessed nothing gives none.
  assert.equal(repeatSpread([catalog[0]], judge).spread, null);
  assert.deepEqual(repeatSpread(cases.get('alpha')).verdicts, new Map());
});

test('the repeats filter keeps every repeat of a case whose verdicts differ, and the spread sort orders cases', () => {
  const cases = repeatCases(catalog), ids = list => list.map(found => found.id);
  assert.deepEqual(ids(filterAndSort(catalog, {}, {review: 'judge-repeats', judge, cases})), ['a1', 'a2', 'a3']);
  // Without a judge, the filter keeps nothing, as the other judge filters do.
  assert.deepEqual(filterAndSort(catalog, {}, {review: 'judge-repeats', cases}), []);
  assert.deepEqual(parseSort('spread-desc'), {column: 'spread', descending: true, judge: null});
  // The widest spread comes first, and records without a spread come last in either direction.
  assert.deepEqual(ids(filterAndSort(catalog, {}, {sort: 'spread-desc', judge, cases})), ['a1', 'a2', 'a3', 'b1', 'b2', 'lone', 'single']);
  assert.deepEqual(ids(filterAndSort(catalog, {}, {sort: 'spread-asc', judge, cases})), ['b1', 'b2', 'a1', 'a2', 'a3', 'lone', 'single']);
});
