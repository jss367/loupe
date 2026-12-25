import assert from 'node:assert/strict';
import test from 'node:test';
import {MIN_STRATUM, bootstrapAgreement, bootstrapRoc, budgetCutoff, includesZero, percentileInterval, quantile, ranking, resample, rocAt, seededRandom, strata} from '../web/monitor-bootstrap.mjs';
import {compareScores} from '../web/monitor-comparison.mjs';
import {thresholdForFalseAlarmRate} from '../web/score-axis.mjs';
import {scoreAgreement} from '../web/score-stats.mjs';

const close = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-12, message ?? actual + ' ≠ ' + expected);

test('quantiles interpolate between neighbors and intervals drop draws without a value', () => {
  assert.equal(quantile([1, 2, 3, 4], 0.5), 2.5);
  close(quantile([0, 10], 0.025), 0.25);
  // 41 values 0..40: the 2.5% and 97.5% quantiles sit at positions 1 and 39.
  const values = Array.from({length: 41}, (_, i) => i);
  assert.deepEqual(percentileInterval([...values, null], 20), {estimate: 20, low: 1, high: 39});
  assert.deepEqual(percentileInterval([null, 3], 3), {estimate: 3, low: null, high: null});
  // Draws that all give one value measure no uncertainty, so they give no interval.
  assert.deepEqual(percentileInterval([0.4, 0.4, 0.4], 0.4), {estimate: 0.4, low: null, high: null, constant: true});
  assert.deepEqual(percentileInterval([0.2 + 0.1, 0.3, 0.3], 0.3), {estimate: 0.3, low: null, high: null, constant: true});
  assert.equal(includesZero({estimate: 0.1, low: -0.01, high: 0.2}), true);
  assert.equal(includesZero({estimate: 0.1, low: 0.01, high: 0.2}), false);
  assert.equal(includesZero({estimate: 0, low: null, high: null}), false);
});

test('a seeded generator repeats, and resampling keeps every draw inside its stratum', () => {
  const a = seededRandom(7), b = seededRandom(7);
  const first = Array.from({length: 5}, a);
  assert.deepEqual(first, Array.from({length: 5}, b));
  assert.ok(first.every(value => value >= 0 && value < 1));
  const rows = ['x', 'x', 'y', 'y', 'y'].flatMap(group => [true, false].map(positive => ({scores: [0], positive, group})));
  const groups = strata(rows, 1);
  assert.equal(groups.length, 4);
  const weights = new Uint32Array(rows.length), random = seededRandom(1);
  for (let draw = 0; draw < 50; draw++) {
    resample(groups, weights, random);
    for (const stratum of groups) assert.equal(stratum.reduce((sum, index) => sum + weights[index], 0), stratum.length);
  }
  // Without groups, the strata are the two labels.
  assert.equal(strata(rows.map(({group, ...row}) => row)).length, 2);
});

test('groups too small to resample alone share a stratum within their label', () => {
  // Rows of one label in groups of the given sizes, then the same for the other label.
  const rowsOf = (...sizes) => [true, false].flatMap(positive => sizes.flatMap((size, group) =>
    Array.from({length: size}, () => ({scores: [0], positive, group: String(group)}))));
  const sizes = (rows, minimum) => strata(rows, minimum).map(stratum => stratum.length);
  // One record per group: every draw would repeat the data, so each label is one stratum.
  assert.deepEqual(sizes(rowsOf(1, 1, 1, 1)), [4, 4]);
  assert.deepEqual(strata(rowsOf(1, 1, 1, 1)), strata(rowsOf(1, 1, 1, 1).map(({group, ...row}) => row)));
  // A group at the minimum keeps its own stratum, and the smaller groups share one.
  assert.deepEqual(sizes(rowsOf(4, 2, 2, 5), 4), [4, 5, 4, 4, 5, 4]);
  // A shared stratum still below the minimum takes the label's smallest other group.
  assert.deepEqual(sizes(rowsOf(6, 1, 5, 2, 9), 5), [6, 9, 8, 6, 9, 8]);
  assert.deepEqual(sizes(rowsOf(12, 3, 30)), [30, 15, 30, 15]);
  // Each label folds on its own counts.
  const uneven = [...rowsOf(12, 12).filter(row => row.positive), ...rowsOf(3, 12).filter(row => !row.positive)];
  assert.deepEqual(sizes(uneven), [12, 12, 15]);
  // Every row sits in exactly one stratum.
  const rows = rowsOf(6, 1, 5, 2, 9);
  assert.deepEqual(strata(rows).flat().sort((a, b) => a - b), Array.from(rows.keys()));
  assert.equal(MIN_STRATUM, 10);
});

// Two monitors that score independent noise, so neither is better: `groups`
// groups with `each` records of each label.
function noise(seed, groups, each) {
  const random = seededRandom(seed);
  return Array.from({length: 2 * groups * each}, (_, i) => ({scores: [random(), random()], positive: i % 2 === 0, group: 'group-' + Math.floor(i / (2 * each))}));
}

test('one record per label in each group gives the interval of the ungrouped records', () => {
  const rows = noise(1000, 20, 1), options = {budget: 20, limit: 0.2, draws: 300};
  const grouped = bootstrapRoc(rows, options), plain = bootstrapRoc(rows.map(({group, ...row}) => row), options);
  assert.deepEqual(grouped, plain);
  for (const key of ['pauc', 'detection']) {
    assert.ok(grouped.difference[key].high - grouped.difference[key].low > 0.05, key + ' interval has no width');
    assert.equal(includesZero(grouped.difference[key]), true);
  }
  // The Spearman interval within a label folds the same way.
  const own = rows.filter(row => row.positive);
  const agreement = bootstrapAgreement(own, {draws: 300});
  assert.deepEqual(agreement, bootstrapAgreement(own.map(({group, ...row}) => row), {draws: 300}));
  assert.ok(agreement.spearman.high - agreement.spearman.low > 0.05);
});

test('noise-only monitors are rarely called different, however small the groups', () => {
  // A 95% interval should exclude zero for about 5 of 100 datasets without a real difference.
  for (const [groups, each] of [[20, 1], [10, 2], [8, 5], [4, 10]]) {
    let claims = 0;
    for (let trial = 0; trial < 100; trial++) {
      const {pauc} = bootstrapRoc(noise(7000 + trial, groups, each), {budget: 20, limit: 0.2, draws: 200, seed: trial + 1}).difference;
      if (pauc.low !== null && !includesZero(pauc)) claims++;
    }
    assert.ok(claims <= 12, groups + ' groups of ' + each + ' per label: ' + claims + ' of 100 intervals exclude zero');
  }
});

test('a label with one record gives no interval', () => {
  const none = estimate => ({estimate, low: null, high: null});
  const pair = bootstrapRoc([{scores: [1, 0], positive: false}, {scores: [0, 1], positive: true}], {budget: 20, limit: 0.2, draws: 200});
  assert.deepEqual(pair.difference, {pauc: none(-1), detection: none(-1)});
  assert.deepEqual(pair.judges, [{pauc: none(0), detection: none(0)}, {pauc: none(1), detection: none(1)}]);
  // One positive among many negatives: the positive would be redrawn as itself every time.
  const random = seededRandom(5);
  const rows = Array.from({length: 41}, (_, i) => ({scores: [random(), random()], positive: i === 0}));
  const {judges, difference} = bootstrapRoc(rows, {budget: 20, limit: 0.2, draws: 200});
  for (const estimate of [judges[0].pauc, judges[1].detection, difference.pauc, difference.detection]) {
    assert.ok(Number.isFinite(estimate.estimate));
    assert.deepEqual([estimate.low, estimate.high, estimate.constant], [null, null, undefined]);
  }
});

test('a hand-computed ROC point: pAUROC and detection at a budget and at a fixed cutoff', () => {
  // Descending: 3 positive, 2 negative, 1 positive, 0 negative.
  const ranked = ranking([3, 2, 1, 0]), positive = [true, false, true, false], ones = [1, 1, 1, 1];
  // Half the negatives may be flagged: the cutoff leaves out 0, so both positives are detected.
  // Up to a false-alarm rate of 0.5 the curve sits at 0.5, so the area is 0.25 and pAUROC 0.5.
  assert.deepEqual(rocAt(ranked, positive, ones, {positives: 2, negatives: 2, budget: 50, limit: 0.5}), {pauc: 0.5, detection: 1});
  // No false alarms allowed: the cutoff leaves out 2 and everything below it.
  assert.equal(rocAt(ranked, positive, ones, {positives: 2, negatives: 2, budget: 0, limit: 0.5}).detection, 0.5);
  assert.equal(rocAt(ranked, positive, ones, {positives: 2, negatives: 2, limit: 0.2, cutoff: 1}).detection, 1);
  assert.equal(rocAt(ranked, positive, ones, {positives: 2, negatives: 2, limit: 0.2, cutoff: 1.5}).detection, 0.5);
  // Drawing the top positive twice and the other never moves the curve to the top at once.
  assert.deepEqual(rocAt(ranked, positive, [2, 1, 0, 1], {positives: 2, negatives: 2, budget: 50, limit: 0.5}), {pauc: 1, detection: 1});
});

test('detection at a budget uses the midpoint cutoff that thresholdForFalseAlarmRate shows', () => {
  // Negatives 1 and 0, positives 2 and 0.25: at 50% the cutoff is 0.5, so 0.25 is not detected.
  const scores = [2, 1, 0.25, 0], positive = [true, false, true, false], ranked = ranking(scores), ones = [1, 1, 1, 1];
  assert.equal(thresholdForFalseAlarmRate([1, 0], 50), 0.5);
  assert.equal(budgetCutoff(ranked, positive, ones, 1), 0.5);
  assert.equal(rocAt(ranked, positive, ones, {positives: 2, negatives: 2, budget: 50, limit: 0.5}).detection, 0.5);
  // Drawing the negative at 0 twice moves the cutoff to just above 0, so 0.25 is detected.
  assert.equal(rocAt(ranked, positive, [1, 0, 1, 2], {positives: 2, negatives: 2, budget: 50, limit: 0.5}).detection, 1);
  const rows = scores.map((score, index) => ({scores: [score], positive: positive[index]}));
  assert.equal(bootstrapRoc(rows, {budget: 50, limit: 0.5, draws: 10}).judges[0].detection.estimate, 0.5);
});

test('unit weights reproduce compareScores at every budget, ties included', () => {
  const random = seededRandom(3);
  const records = Array.from({length: 60}, (_, id) => ({id, label: id % 3 ? 'negative' : 'positive'}));
  const judges = [0, 1].map(judge => ({assessments: Object.fromEntries(records.map(({id}) =>
    [id, {score: Math.round(random() * 8) + (id % 3 ? 0 : judge * 2)}]))}));
  for (const budget of [1, 5, 10, 20]) {
    const result = compareScores(records, judges, 'positive', 'negative', budget);
    const positive = result.rows.map(row => row.positive), ones = new Uint32Array(positive.length).fill(1);
    result.metrics.forEach((metric, judge) => {
      const ranked = ranking(result.rows.map(row => row.scores[judge]));
      const own = rocAt(ranked, positive, ones, {positives: result.positives, negatives: result.negatives, budget, limit: result.limit});
      close(own.pauc, metric.pauc);
      close(own.detection, metric.detection);
    });
    const bootstrap = bootstrapRoc(result.rows, {budget, limit: result.limit, draws: 50});
    close(bootstrap.judges[0].pauc.estimate, result.metrics[0].pauc);
    close(bootstrap.difference.detection.estimate, result.metrics[0].detection - result.metrics[1].detection);
  }
});

test('a hand-computed bootstrap: two positives around two tied negatives', () => {
  // The negatives score 2 and the positives 3 and 1. A draw of the positives is
  // {3,3}, {3,1}, {1,3} or {1,1}, so the full AUC is 1, 0.5, 0.5 or 0, a quarter
  // of the time each. The 95% interval runs from 0 to 1 around the observed 0.5.
  const rows = [{scores: [3], positive: true}, {scores: [1], positive: true}, {scores: [2], positive: false}, {scores: [2], positive: false}];
  const result = bootstrapRoc(rows, {budget: 0, limit: 1});
  assert.deepEqual(result.judges[0].pauc, {estimate: 0.5, low: 0, high: 1});
  assert.deepEqual(result.judges[0].detection, {estimate: 0.5, low: 0, high: 1});
  assert.equal(result.difference, null);
  // The same seed gives the same intervals.
  assert.deepEqual(bootstrapRoc(rows, {budget: 0, limit: 1}), result);
  assert.equal(bootstrapRoc(rows.slice(0, 2), {budget: 0, limit: 1}), null);
  // With one negative left, the estimate stays and the interval goes.
  assert.deepEqual(bootstrapRoc(rows.slice(0, 3), {budget: 0, limit: 1}).judges[0].pauc, {estimate: 0.5, low: null, high: null});
});

test('a statistic that every draw agrees on has no interval', () => {
  // The first judge ranks every positive above every negative and the second the reverse.
  const rows = Array.from({length: 20}, (_, i) => ({scores: [i < 10 ? 1 + i : -i, i < 10 ? -i : 1 + i], positive: i < 10, group: String(i % 2)}));
  const {judges, difference} = bootstrapRoc(rows, {budget: 10, limit: 0.1, draws: 200});
  const constant = estimate => ({estimate, low: null, high: null, constant: true});
  assert.deepEqual(judges.map(judge => judge.pauc), [constant(1), constant(0)]);
  assert.deepEqual(difference.pauc, constant(1));
  assert.deepEqual(difference.detection, constant(1));
  // Two copies of one judge differ by exactly zero on every draw.
  const same = bootstrapRoc(rows.map(row => ({...row, scores: [row.scores[0], row.scores[0]]})), {budget: 10, limit: 0.1, draws: 50});
  assert.deepEqual(same.difference.pauc, constant(0));
  // Two records of a label give a Spearman of 1 or -1 on every draw that has one.
  assert.deepEqual(bootstrapAgreement([[1, 2], [2, 3]].map(scores => ({scores})), {draws: 50}).spearman, constant(1));
});

test('agreement per label: a hand-computed Spearman, its interval, and the diagonal counts', () => {
  // Ranks (1,1), (2,3), (3,2): the squared rank differences sum to 2, so Spearman is 1 − 6·2 / (3·8) = 0.5.
  const pairs = [[1, 1], [2, 3], [3, 2]];
  const result = bootstrapAgreement(pairs.map(scores => ({scores})), {draws: 200});
  close(result.spearman.estimate, 0.5);
  close(result.spearman.estimate, scoreAgreement(pairs).spearman);
  assert.deepEqual([result.count, result.firstHigher, result.secondHigher, result.equal], [3, 1, 1, 1]);
  assert.ok(result.spearman.low <= 0.5 && result.spearman.high >= 0.5);
  // Ties share average ranks, as in scoreAgreement.
  const tied = [[1, 5], [1, 4], [2, 4], [3, 9], [3, 1]];
  close(bootstrapAgreement(tied.map(scores => ({scores})), {draws: 10}).spearman.estimate, scoreAgreement(tied).spearman);
  // A judge that gives one score everywhere has no correlation and no interval.
  assert.deepEqual(bootstrapAgreement([[1, 2], [1, 3]].map(scores => ({scores}))).spearman, {estimate: null, low: null, high: null});
});

test('a few thousand records and two judges take well under a second', () => {
  const random = seededRandom(11);
  const rows = Array.from({length: 4000}, (_, i) => {
    const positive = i % 4 === 0;
    return {scores: [random() + (positive ? 0.4 : 0), Math.round(10 * random())], positive, group: String(i % 5)};
  });
  const started = performance.now();
  const result = bootstrapRoc(rows, {budget: 5, limit: 0.05});
  bootstrapAgreement(rows.filter(row => row.positive));
  const elapsed = performance.now() - started;
  assert.ok(result.judges[0].pauc.low < result.judges[0].pauc.estimate);
  assert.ok(elapsed < 1500, 'took ' + elapsed.toFixed(0) + ' ms');
});
