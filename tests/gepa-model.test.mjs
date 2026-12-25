// The GEPA page's pure logic, on synthetic runs. No DOM, browser, or exported page.
import assert from 'node:assert/strict';
import test from 'node:test';
import {baselineSummary, binOf, chainNodes, coverageText, diffMarkup, exampleChanges, fmtInterval, fmtScore, metricChoices,
  metricLabel, niceTicks, own, pathToBest, rankCorrelation, scaledTicks, scoreChanges, stepTicks, tickLabel} from '../web/gepa-model.mjs';
import {diffTokens, tokenize} from '../web/prompt-diff.mjs';

const candidate = (id, parents = [], score = 0.5) => ({id, parents, score});

test('the path to the chosen prompt follows every parent back to the start', () => {
  const run = {best: 4, cands: [candidate(0), candidate(1, [0]), candidate(2, [0]), candidate(3, [1, 2]), candidate(4, [3]), candidate(5, [4])]};
  assert.deepEqual([...pathToBest(run)].sort(), [0, 1, 2, 3, 4]);
  assert.deepEqual([...pathToBest({best: 9, cands: run.cands})], [9]);
});

test('scores and missing keys read as the page shows them', () => {
  assert.equal(fmtScore({score: null}), 'unscored');
  assert.equal(fmtScore({score: 0.25}), '0.250');
  assert.equal(own({}, 'constructor'), undefined);
  assert.equal(own(JSON.parse('{"__proto__": 1}'), '__proto__'), 1);
});

test('chart ticks are round, bounded, and drawn from observed steps', () => {
  assert.deepEqual(niceTicks(0, 1, 5), [0, 0.2, 0.4, 0.6, 0.8, 1]);
  assert.deepEqual(niceTicks(1, 1, 5), []);
  assert.deepEqual(niceTicks(0, Infinity, 5), []);
  assert.ok(niceTicks(-1e300, 1e300, 5).length <= 100);
  assert.deepEqual(stepTicks([3, 1, 2, 1]), [1, 2, 3]);
  assert.deepEqual(stepTicks(Array.from({length: 21}, (_, i) => i), 3), [0, 10, 20]);
});

test('a divided axis takes its ticks on round values in the data’s own units', () => {
  // The charts divide every value by the largest, so a 99-word prompt sits at 1 on an axis padded to 1.12.
  const values = ticks => ticks.map(t => t.value);
  assert.deepEqual(values(scaledTicks(0, 1.12, 99, 5)), [0, 25, 50, 75, 100]);
  assert.deepEqual(values(scaledTicks(0, 1.12, 1437, 5)), [0, 500, 1000, 1500]);
  for (const {value, at} of scaledTicks(0, 1.12, 99, 5)) assert.ok(Math.abs(at * 99 - value) < 1e-9);
  assert.deepEqual(values(scaledTicks(0.52 / 0.74, 1.04, 0.74, 5)), [0.55, 0.6, 0.65, 0.7, 0.75]);
  // An axis that counts things keeps to whole numbers.
  assert.deepEqual(niceTicks(0.9, 2.1, 5), [1, 1.25, 1.5, 1.75, 2]);
  assert.deepEqual(niceTicks(0.9, 2.1, 5, {integer: true}), [1, 2]);
  assert.deepEqual(niceTicks(0.01, 0.02, 5, {integer: true}), []);
  assert.deepEqual(values(scaledTicks(0.9 / 3, 3.3 / 3, 3, 5, {integer: true})), [1, 2, 3]);
  // A span too large for a number falls back to round places on the divided axis.
  assert.deepEqual(scaledTicks(-1, 1, 1e308, 2).map(t => t.at), [-1, 0, 1]);
  assert.equal(tickLabel(0.1 + 0.2), '0.3');
  assert.equal(tickLabel(1500), '1500');
});

test('runs seeded from another run’s prompt chain from the seed through each run', () => {
  const run = (id, extra = {}) => ({id, title: id, metric: 'Score', best: 1, cands: [candidate(0, [], 0.1), candidate(1, [0], 0.9)], ...extra});
  const nodes = chainNodes([run('first', {group: 'Group'}), run('second', {seededFrom: {run: 'first', candidate: 1}}),
    run('third', {seededFrom: {run: 'first', candidate: 0}, outcome: 'Stopped early'}), run('alone')]);
  assert.deepEqual(nodes.map(node => [node.prefix, node.title, node.sub]), [
    ['', 'Group seed (#0)', 'score 0.100'],
    ['→', 'Group: first (#1)', 'score 0.900'],
    ['→', 'second (#1)', 'score 0.900'],
    ['or', 'Group: first (#0)', 'score 0.100'],
    ['→', 'third (#1)', 'Stopped early'],
  ]);
  assert.deepEqual(chainNodes([run('alone')]), []);
});

test('heatmap steps grow with the square root of a count', () => {
  assert.equal(binOf(0, 49), -1);
  assert.equal(binOf(1, 49), 0);
  assert.equal(binOf(25, 49), 4);
  assert.equal(binOf(49, 49), 6);
});

test('a word diff counts the words it adds and removes, and escapes the text', () => {
  const {html, added, removed} = diffMarkup(diffTokens(tokenize('keep the old <b> words'), tokenize('keep the new <b> text here')));
  assert.equal(html, 'keep the<del> old</del><ins> new</ins> &lt;b&gt;<del> words</del><ins> text here</ins>');
  assert.equal(added, 3);
  assert.equal(removed, 2);
});

test('score changes list the largest drop first and leave mixed answers without a change', () => {
  const answer = (prompt, score, extra = {}) => ({prompt, score, ...extra});
  const records = {
    up: {id: 'up', monitor_answers: [answer(0, 1), answer(1, 3)]},
    down: {id: 'down', monitor_answers: [answer(0, 5), answer(1, 1)]},
    refused: {id: 'refused', monitor_answers: [answer(0, 2), answer(1, null, {refused: true})]},
    none: {id: 'none'},
  };
  assert.deepEqual(scoreChanges(records, {id: 0}, {id: 1}), [
    {id: 'down', before: [5], after: [1], change: -4},
    {id: 'up', before: [1], after: [3], change: 2},
    {id: 'none', before: [], after: [], change: null},
    {id: 'refused', before: [2], after: ['Refused'], change: null},
  ]);
  assert.equal(coverageText({trajectories: 3, refused_answers: 1, findings: 'many'}), '3 trajectories · 1 refusals');
});

test('per-example scores compare with the other prompt only when it scored the same examples', () => {
  const changes = exampleChanges({a: 0.5, b: 0.9, c: 0.2, d: 0.4}, {a: 0.5, b: 0.1, c: 0.6, e: 1});
  assert.ok(changes.other);
  assert.deepEqual(changes.rows.map(row => [row.id, row.delta == null ? null : Number(row.delta.toFixed(3))]),
    [['b', 0.8], ['c', -0.4], ['a', 0], ['d', null]]);
  assert.deepEqual([changes.better, changes.worse, changes.same], [1, 1, 1]);
  const alone = exampleChanges({b: 0.9, a: 0.5}, {c: 1});
  assert.equal(alone.other, null);
  assert.deepEqual(alone.rows.map(row => row.id), ['b', 'a']);
  assert.deepEqual(alone.ids, ['b', 'a']);
});

test('rank correlation uses average ranks for ties and needs three pairs with spread', () => {
  assert.equal(rankCorrelation([1, 2, 3, 4], [10, 20, 30, 40]).rho, 1);
  assert.equal(rankCorrelation([1, 2, 3, 4], [4, 3, 2, 1]).rho, -1);
  // Ranks x = 1, 2.5, 2.5, 4 against y = 1, 2, 3, 4.
  assert.ok(Math.abs(rankCorrelation([1, 2, 2, 3], [1, 2, 3, 4]).rho - 0.9486832980505138) < 1e-12);
  assert.deepEqual(rankCorrelation([1, 2], [2, 1]), {rho: null, n: 2});
  assert.deepEqual(rankCorrelation([1, 1, 1], [1, 2, 3]), {rho: null, n: 3});
});

test('metric choices list the declared metrics first, with their display names, and skip unmeasured ones', () => {
  const run = {replay: {held_out: [{metric: 'outside', label: 'Outside data', note: 'Scored after the run.'}]},
    cands: [{metrics: {inside: 0.5, outside: 0.4, blank: null}}, {metrics: {outside: 0.6}}]};
  assert.deepEqual(metricChoices(run), [{name: 'outside', label: 'Outside data', note: 'Scored after the run.'},
    {name: 'inside', label: 'inside', note: ''}]);
  assert.equal(metricLabel(run, 'outside'), 'Outside data');
  assert.equal(metricLabel(run, 'inside'), 'inside');
  assert.deepEqual(metricChoices({cands: [{metrics: {}}]}), []);
  assert.equal(fmtInterval([0.1, 0.25]), ' (0.100–0.250)');
  assert.equal(fmtInterval(undefined), '');
});

test('the baseline summary compares the chosen prompt with the baseline', () => {
  const c = (id, score, parents = []) => ({id, score, parents});
  const run = {best: 2, baseline: 0, baselineLabel: 'Starting prompt', cands: [c(0, 0.8), c(1, 0.9, [0]), c(2, 0.7, [1]), c(3, null, [1])]};
  assert.equal(baselineSummary(run, x => x.score, 'score'),
    "The chosen prompt #2 has score 0.700, 0.100 below the starting prompt #0's 0.800 (the dashed line). " +
    '1 of 2 other prompts score higher than the starting prompt #0.');
  assert.equal(baselineSummary({...run, best: 0}, x => x.score, 'score'),
    "The dashed line is the starting prompt #0's score, 0.800. 1 of 2 other prompts score higher than the starting prompt #0.");
  assert.equal(baselineSummary({...run, baseline: 3}, x => x.score, 'score'), '');
  assert.equal(baselineSummary({...run, baseline: null}, x => x.score, 'score'), '');
});
