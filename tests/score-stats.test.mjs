import assert from 'node:assert/strict';
import test from 'node:test';
import {averageRanks, calibration, onUnitInterval, pearson, precisionRecall, scoreAgreement} from '../web/score-stats.mjs';

const close = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-12, message ?? actual + ' ≠ ' + expected);
const entries = list => list.map(([score, positive]) => ({score, positive: Boolean(positive)}));

test('precision and recall follow each distinct score, and average precision sums the steps', () => {
  const result = precisionRecall(entries([[0.9, 1], [0.8, 0], [0.7, 1], [0.1, 0]]));
  assert.deepEqual(result.points.map(point => point.threshold), [0.9, 0.8, 0.7, 0.1]);
  assert.deepEqual(result.points.map(point => point.recall), [0.5, 0.5, 1, 1]);
  assert.deepEqual(result.points.map(point => point.precision), [1, 0.5, 2 / 3, 0.5]);
  // 0.5 × 1 + 0.5 × 2/3, as scikit-learn's average_precision_score gives.
  close(result.averagePrecision, 0.5 + 1 / 3);
  assert.equal(result.baseRate, 0.5);
  assert.deepEqual([result.positives, result.negatives], [2, 2]);
});

test('tied scores are flagged together, so a tie is one point of the curve', () => {
  const result = precisionRecall(entries([[0.5, 1], [0.5, 0], [0.5, 0], [0.2, 1]]));
  assert.equal(result.points.length, 2);
  assert.deepEqual(result.points[0], {threshold: 0.5, recall: 0.5, precision: 1 / 3});
  close(result.averagePrecision, 0.5 / 3 + 0.5 * 0.5);
});

test('a perfect ranking has average precision 1, and one class or none has no curve', () => {
  assert.equal(precisionRecall(entries([[3, 1], [2, 1], [1, 0]])).averagePrecision, 1);
  // Only positives: every cutoff is right, and chance is 1 too.
  const positives = precisionRecall(entries([[0.4, 1], [0.6, 1]]));
  assert.equal(positives.averagePrecision, 1);
  assert.equal(positives.baseRate, 1);
  // Only negatives: recall is undefined.
  assert.deepEqual(precisionRecall(entries([[0.4, 0], [0.6, 0]])), {points: [], averagePrecision: null, baseRate: 0, positives: 0, negatives: 2});
  assert.deepEqual(precisionRecall([]), {points: [], averagePrecision: null, baseRate: null, positives: 0, negatives: 0});
});

test('calibration bins have equal width, the last holds 1, and empty bins report no mean', () => {
  const result = calibration(entries([[0, 0], [0.05, 0], [0.3, 1], [0.35, 0], [1, 1], [0.95, 1]]));
  assert.equal(result.bins.length, 10);
  assert.deepEqual(result.bins.map(bin => bin.count), [2, 0, 0, 2, 0, 0, 0, 0, 0, 2]);
  assert.deepEqual(result.bins.map(bin => bin.from).slice(0, 4), [0, 0.1, 0.2, 0.3]);
  close(result.bins[3].meanScore, 0.325);
  assert.equal(result.bins[3].observed, 0.5);
  assert.equal(result.bins[1].meanScore, null);
  assert.equal(result.bins[1].observed, null);
  assert.deepEqual([result.bins[9].positives, result.bins[9].observed], [2, 1]);
  // (0 + 0.0025 + 0.49 + 0.1225 + 0 + 0.0025) / 6
  close(result.brier, 0.6175 / 6);
  close(result.reference, 0.25);
  assert.deepEqual([result.total, result.positives], [6, 3]);
});

test('a score on an edge starts the next bin, even when multiplying would round it below', () => {
  // 0.3 × 3 is 0.8999999999999999, which times 10 rounds up to 9.
  const result = calibration(entries([[0.7, 0], [0.3 * 3, 0], [0.6, 0]]));
  assert.equal(result.bins[7].count, 1);
  assert.equal(result.bins[8].count, 1, '0.8999999999999999 is below the 0.9 edge');
  assert.equal(result.bins[6].count, 1);
  // 0.29 × 100 is 28.999999999999996, below the edge it sits on.
  assert.equal(calibration(entries([[0.29, 1]]), 100).bins[29].count, 1);
  assert.equal(calibration(entries([[0.5, 1]]), 4).bins[2].count, 1);
});

test('calibration of one class and of nothing', () => {
  const negatives = calibration(entries([[0.2, 0], [0.4, 0]]));
  assert.equal(negatives.bins[2].observed, 0);
  close(negatives.brier, (0.04 + 0.16) / 2);
  assert.equal(negatives.reference, 0);
  assert.equal(calibration([]), null);
});

test('ties share the mean of the ranks they span', () => {
  assert.deepEqual(averageRanks([10, 20, 20, 5]), [2, 3.5, 3.5, 1]);
  assert.deepEqual(averageRanks([]), []);
});

test('agreement reports Pearson, Spearman with ties, and the mean absolute difference', () => {
  const result = scoreAgreement([[1, 2], [2, 4], [3, 6], [4, 8]]);
  close(result.pearson, 1);
  close(result.spearman, 1);
  assert.equal(result.meanAbsoluteDifference, 2.5);
  assert.equal(result.count, 4);
  // A monotone but curved relation is perfect by rank only.
  const curved = scoreAgreement([[1, 1], [2, 4], [3, 9], [4, 100]]);
  assert.ok(curved.pearson < 0.9);
  close(curved.spearman, 1);
  // Ties: ranks [1.5, 1.5, 3] against [1, 2, 3].
  close(scoreAgreement([[0, 1], [0, 2], [1, 3]]).spearman, Math.sqrt(3) / 2);
  close(scoreAgreement([[1, 3], [2, 2], [3, 1]]).pearson, -1);
});

test('agreement without variation, with one pair, or with none has no correlation', () => {
  assert.deepEqual(scoreAgreement([[0.5, 0.1], [0.5, 0.9]]), {count: 2, pearson: null, spearman: null, meanAbsoluteDifference: 0.4});
  assert.deepEqual(scoreAgreement([[1, 2]]), {count: 1, pearson: null, spearman: null, meanAbsoluteDifference: 1});
  assert.deepEqual(scoreAgreement([]), {count: 0, pearson: null, spearman: null, meanAbsoluteDifference: null});
});

test('Pearson keeps its precision for large scores close together', () => {
  close(pearson([1e9 + 1, 1e9 + 2, 1e9 + 3], [5, 6, 7]), 1);
  assert.equal(pearson([Number.MAX_VALUE, -Number.MAX_VALUE], [0, 1]), null);
});

test('only scores from 0 to 1 have a calibration plot', () => {
  assert.equal(onUnitInterval([0, 0.5, 1]), true);
  assert.equal(onUnitInterval([0, 1.5]), false);
  assert.equal(onUnitInterval([-0.1]), false);
  assert.equal(onUnitInterval([]), false);
});
