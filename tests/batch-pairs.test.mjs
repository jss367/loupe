import assert from 'node:assert/strict';
import test from 'node:test';
import {attemptSpread, batchMeasures, batchStages, batchesShareItems, bootstrapMeanInterval, pairRows, pairedSummary,
  rowCost, rowDuration, signTest} from '../web/batch-pairs.mjs';

const attempt = (stage, extra = {}) => ({stage, verdict: 'Recorded', ...extra});
const row = (id, outcome, stages, extra = {}) => ({id, outcome, attempts: stages.map(s => attempt(s)), ...extra});

test('a row total comes from the row, or from attempts only when every attempt records it', () => {
  assert.equal(rowCost({cost_usd: 2, attempts: [attempt('A', {cost_usd: 5})]}), 2);
  assert.equal(rowCost({attempts: [attempt('A', {cost_usd: 1}), attempt('B', {cost_usd: 0.5})]}), 1.5);
  assert.equal(rowCost({attempts: [attempt('A', {cost_usd: 1}), attempt('B')]}), null);
  assert.equal(rowDuration({attempts: [attempt('A', {duration_seconds: 3}), attempt('A', {duration_seconds: 4})]}), 7);
  assert.equal(rowDuration({duration_seconds: 0, attempts: [attempt('A')]}), 0);
});

test('an attempt sum that overflows counts as unrecorded, not as a worse item', () => {
  const huge = id => ({id, outcome: 'kept', attempts: [attempt('A', {cost_usd: 1e308}), attempt('A', {cost_usd: 1e308})]});
  assert.equal(rowCost(huge('1')), null);
  const {shared} = pairRows([huge('1')], [huge('1')]);
  const summary = pairedSummary(shared, batchMeasures(['A']).find(m => m.label === 'Cost'));
  assert.equal(summary.unmeasured, 1);
  assert.equal(summary.worse, 0);
  assert.equal(summary.mean, null);
});

test('rows pair by ID, keeping the items only one batch has', () => {
  const a = [row('x', 'kept', ['A']), row('y', 'lost', ['A']), row('only-a', 'kept', ['A'])];
  const b = [row('only-b', 'kept', ['A']), row('y', 'kept', ['A']), row('x', 'kept', ['A'])];
  const {shared, onlyA, onlyB} = pairRows(a, b);
  assert.deepEqual(shared.map(p => p.id), ['x', 'y']);
  assert.equal(shared[1].b.outcome, 'kept');
  assert.deepEqual(onlyA.map(r => r.id), ['only-a']);
  assert.deepEqual(onlyB.map(r => r.id), ['only-b']);
  assert.equal(batchesShareItems([a, b]), true);
  assert.equal(batchesShareItems([[row('x', 'kept', ['A'])], [row('z', 'kept', ['A'])]]), false);
});

test('stages keep their order of first appearance across batches', () => {
  assert.deepEqual(batchStages([[row('x', 'kept', ['Draft', 'Judge', 'Judge'])], [row('x', 'kept', ['Plan', 'Judge'])]]),
    ['Draft', 'Judge', 'Plan']);
});

test('the sign test is exact and two-sided', () => {
  assert.equal(signTest(0, 0), null);
  assert.ok(Math.abs(signTest(8, 1) - 20 / 512) < 1e-12);
  assert.equal(signTest(1, 8), signTest(8, 1));
  assert.equal(signTest(5, 5), 1);
  assert.ok(Math.abs(signTest(600, 400) - 2.6e-10) < 1e-10);
});

test('the bootstrap interval is fixed for a seed and brackets the mean', () => {
  const values = [-3, -2, -2, -1, 0, -1, -2, 1, -1, -2];
  const first = bootstrapMeanInterval(values);
  assert.deepEqual(bootstrapMeanInterval(values), first);
  assert.ok(first[0] < -1.3 && -1.3 < first[1]);
  assert.equal(bootstrapMeanInterval([4]), null);
  assert.deepEqual(bootstrapMeanInterval([2, 2, 2]), [2, 2]);
});

test('a paired summary counts improvements by the measure’s better direction', () => {
  const judge = stages => stages.map(() => 'Judge');
  const a = [row('1', 'kept', judge([1, 2, 3])), row('2', 'lost', judge([1, 2])), row('3', 'kept', judge([1])),
    row('4', 'pending', judge([1, 2]))];
  const b = [row('1', 'kept', judge([1])), row('2', 'kept', judge([1, 2, 3])), row('3', 'kept', judge([1])),
    row('4', 'kept', judge([1]))];
  const {shared} = pairRows(a, b);
  const measures = batchMeasures(['Judge']);
  const judgeAttempts = measures.find(m => m.label === 'Attempts at Judge');
  const summary = pairedSummary(shared, judgeAttempts);
  assert.deepEqual({...summary, interval: undefined, p: undefined},
    {n: 4, improved: 2, worse: 1, tied: 1, unmeasured: 0, mean: -0.5, interval: undefined, p: undefined});
  assert.equal(summary.p, 1);
  const kept = pairedSummary(shared, measures.find(m => m.label === 'Kept'));
  assert.equal(kept.n, 3);
  assert.equal(kept.unmeasured, 1);
  assert.equal(kept.improved, 1);
  const cost = pairedSummary(shared, measures.find(m => m.label === 'Cost'));
  assert.equal(cost.n, 0);
  assert.equal(cost.mean, null);
});

test('a paired mean and its interval stay finite for large finite differences', () => {
  const costly = cost_usd => [row('1', 'kept', ['A'], {cost_usd}), row('2', 'kept', ['A'], {cost_usd})];
  const {shared} = pairRows(costly(0), costly(1e308));
  const summary = pairedSummary(shared, batchMeasures(['A']).find(m => m.label === 'Cost'));
  assert.equal(summary.mean, 1e308);
  assert.deepEqual(summary.interval, [1e308, 1e308]);
});

test('the attempt spread counts items that never reached a stage as zero', () => {
  const rows = [row('1', 'kept', ['Judge', 'Judge', 'Judge']), row('2', 'kept', ['Judge']), row('3', 'lost', ['Draft'])];
  assert.deepEqual(attemptSpread(rows, 'Judge'), [1, 1, 0, 1]);
  assert.deepEqual(attemptSpread(rows, 'Draft'), [2, 1]);
});
