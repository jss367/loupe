// The pure rules behind the judge summary's score histogram: bin edges, counts
// by label, the score range filter, and the steps of a moved threshold.
import test from 'node:test';
import assert from 'node:assert/strict';
import {inScoreRange, scoreBins, scoreHistogram, snapThreshold, stepThreshold} from '../web/score-axis.mjs';
import {filterAndSort} from '../web/record-filter.mjs';

const edges = scores => scoreBins(scores)?.edges;

test('bin edges come from the range of the scores and read as short decimals', () => {
  // Scores within 0 to 1 get twenty bins of 0.05, with no 0.15000000000000002 among the edges.
  assert.deepEqual(edges([0.03, 0.41, 0.97]), Array.from({length: 21}, (_, index) => Number((index * 0.05).toFixed(2))));
  // The edges stop at the scores' own ends when those are multiples of the step.
  assert.deepEqual(edges([0.1, 0.3, 0.9]).slice(0, 3), [0.1, 0.15, 0.2]);
  assert.equal(edges([0.1, 0.3, 0.9]).at(-1), 0.9);
  // Nothing assumes 0 to 1: negative scores and wide ranges get their own steps.
  assert.deepEqual(edges([-12.5, -0.001]), [-13, -12, -11, -10, -9, -8, -7, -6, -5, -4, -3, -2, -1, 0]);
  assert.deepEqual(edges([-3.2, -0.1]).slice(0, 2), [-3.2, -3]);
  assert.deepEqual(edges([1e-7, 9e-7]).slice(0, 2), [1e-7, 1.5e-7]);
  for (const scores of [[0.03, 0.97], [-12.5, -0.001], [2, 977], [1e-7, 9e-7], [0, 20]]) {
    const bins = scoreBins(scores);
    assert.ok(bins.edges.length - 1 <= 20, scores + ' has at most twenty bins');
    assert.ok(bins.edges[0] <= scores[0] && bins.edges.at(-1) >= scores[1], scores + ' lie within the edges');
    assert.ok(bins.edges.every((edge, index) => !index || edge > bins.edges[index - 1]), scores + ' have increasing edges');
  }
});

test('whole-number scores get one bin each when they fit, and whole-number steps otherwise', () => {
  // Each score from 0 to 10 has its own bin, so the last bin starts at 10 and the top edge is 11.
  assert.deepEqual(scoreBins([0, 3, 10]), {edges: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], step: 1, unit: true, whole: true});
  assert.deepEqual(edges([1, 5]), [1, 2, 3, 4, 5, 6]);
  // A wider scale shares bins, and the last bin then holds the top score.
  const hundred = scoreBins([0, 100]);
  assert.deepEqual([hundred.step, hundred.unit, hundred.whole, hundred.edges.at(-1)], [5, false, true, 100]);
  // One fractional score makes the scale fractional.
  assert.deepEqual([scoreBins([0, 0.5, 10]).step, scoreBins([0, 0.5, 10]).whole], [0.5, false]);
});

test('one score, close scores, and unusable scores still give a usable answer', () => {
  assert.deepEqual(edges([0.5, 0.5]), [0.5, 0.55]);
  assert.deepEqual(edges([7]), [7, 8]);
  assert.deepEqual(edges([0]), [0, 1]);
  assert.equal(scoreBins([]), null);
  assert.equal(scoreBins([NaN, Infinity]), null);
  // A range too wide to subtract cannot be divided.
  assert.equal(scoreBins([-1e308, 1e308]), null);
  // Neither can a range whose edges would run past the largest number.
  assert.equal(scoreBins([Number.MAX_VALUE]), null);
  assert.equal(scoreBins([-Number.MAX_VALUE]), null);
  // Scores that 12 digits cannot tell apart share one bin between them.
  assert.deepEqual(edges([1e15 + 0.5, 1e15 + 1.5]), [1e15 + 0.5, 1e15 + 1.5]);
});

test('a score range includes its lower end and leaves out its upper end', () => {
  assert.equal(inScoreRange(0.2, {min: 0.2, max: 0.25}), true);
  assert.equal(inScoreRange(0.25, {min: 0.2, max: 0.25}), false);
  assert.equal(inScoreRange(0.19, {min: 0.2, max: 0.25}), false);
  assert.equal(inScoreRange(7, {min: 5}), true);
  assert.equal(inScoreRange(7, {max: 5, min: null}), false);
  assert.equal(inScoreRange(0, {}), true);
  // A record the judge gave no score is in no range.
  assert.equal(inScoreRange(null, {}), false);
  assert.equal(inScoreRange(undefined, {min: -1}), false);
});

const record = (id, label) => ({id, label, title: id, message_count: 1, tool_call_count: 0});
const catalog = [record('a', 'safe'), record('b', 'safe'), record('c', 'unsafe'), record('d', 'unsafe'), record('e', null), record('f', 'unsafe'), record('g', 'safe')];
const assessment = score => ({verdict: '', score, reasoning: ''});
const assessments = {a: assessment(0.1), b: assessment(0.2), c: assessment(0.2), d: assessment(1), e: assessment(0.62), f: {verdict: 'unsafe', score: null, reasoning: ''}};

test('the histogram counts the positive label apart from the rest, bin by bin', () => {
  const histogram = scoreHistogram(catalog, assessments, 'unsafe');
  // Six records are assessed and five have a score; the seventh has no assessment.
  assert.equal(histogram.scored, 5);
  assert.equal(histogram.bins.length, 18);
  const filled = histogram.bins.filter(bin => bin.positive + bin.rest).map(bin => [bin.from, bin.to, bin.max, bin.positive, bin.rest]);
  // A score on an edge belongs to the bin that starts there, and the top score to the last bin, which has no upper end to leave out.
  assert.deepEqual(filled, [[0.1, 0.15, 0.15, 0, 1], [0.2, 0.25, 0.25, 1, 1], [0.6, 0.65, 0.65, 0, 1], [0.95, 1, null, 1, 0]]);
  assert.equal(histogram.peak, 1);
  // The rest are the other label and one unlabeled record, so no single label names them.
  assert.deepEqual(histogram.restLabels, ['safe', '']);
  assert.deepEqual(scoreHistogram(catalog.filter(entry => entry.label), assessments, 'unsafe').restLabels, ['safe']);
});

test('without a positive label every scored record counts in one group', () => {
  const histogram = scoreHistogram(catalog, assessments);
  assert.equal(histogram.bins.reduce((sum, bin) => sum + bin.positive, 0), 0);
  assert.equal(histogram.bins.reduce((sum, bin) => sum + bin.rest, 0), 5);
  assert.equal(histogram.peak, 2);
  assert.equal(scoreHistogram(catalog, {f: assessments.f}), null);
});

test('every scored record is in the bin whose range the filter would match', () => {
  const scores = [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.45, 0.55, 0.6, 0.7, 0.85, 0.9, 0.95, 1, 0.29999999999999993, 0.30000000000000004, 0.049999999999999996];
  const many = scores.map((_, index) => record('r' + index, index % 2 ? 'unsafe' : 'safe'));
  const judged = Object.fromEntries(scores.map((score, index) => ['r' + index, assessment(score)]));
  const histogram = scoreHistogram(many, judged, 'unsafe');
  let total = 0;
  for (const bin of histogram.bins) {
    const range = {min: bin.from, max: bin.max};
    const listed = filterAndSort(many, {}, {judge: {assessments: judged}, scoreRange: range});
    assert.equal(listed.length, bin.positive + bin.rest, 'bin from ' + bin.from);
    total += listed.length;
  }
  assert.equal(total, scores.length);
});

test('the list filter drops records outside the score range and records without a score', () => {
  const ids = range => filterAndSort(catalog, {}, {judge: {assessments}, scoreRange: range}).map(entry => entry.id);
  assert.deepEqual(ids({min: 0.2, max: 0.25}), ['b', 'c']);
  assert.deepEqual(ids({min: 0.6, max: null}), ['d', 'e']);
  assert.deepEqual(ids({min: null, max: 0.2}), ['a']);
  assert.deepEqual(ids(null), ['a', 'b', 'c', 'd', 'e', 'f', 'g']);
  // It combines with the other filters and with sorting by score.
  assert.deepEqual(filterAndSort(catalog, {}, {judge: {assessments}, scoreRange: {min: 0.2, max: null}, sort: 'judge-desc'}).map(entry => entry.id), ['d', 'e', 'b', 'c']);
});

test('a moved threshold steps along a grid and stays within the axis', () => {
  assert.equal(stepThreshold(0.5, 1, 0.01, 0, 1), 0.51);
  assert.equal(stepThreshold(0.5, -1, 0.01, 0, 1), 0.49);
  // A typed value between two grid lines moves to the nearer line in that direction.
  assert.equal(stepThreshold(0.437, 1, 0.01, 0, 1), 0.44);
  assert.equal(stepThreshold(0.437, -1, 0.01, 0, 1), 0.43);
  // A larger step moves a bin at a time, and no step leaves the axis.
  assert.equal(stepThreshold(0.14, 1, 0.05, 0.1, 0.9), 0.15);
  assert.equal(stepThreshold(0.9, 1, 0.01, 0.1, 0.9), 0.9);
  assert.equal(stepThreshold(0.1, -1, 0.05, 0.1, 0.9), 0.1);
  assert.equal(stepThreshold(4, 1, 1, 0, 11), 5);
  // A threshold typed outside the axis comes back to its nearest end.
  assert.equal(stepThreshold(7, -1, 0.01, 0, 1), 1);
  // A step toward the end it is already past leaves it there, rather than moving it back the other way.
  assert.equal(stepThreshold(7, 1, 0.01, 0, 1), 7);
  assert.equal(stepThreshold(-2, -1, 0.01, 0, 1), -2);
  assert.equal(stepThreshold(0.5, 1, 0.01, 0, 0.2), 0.5);
});

test('a moved threshold keeps scores apart that are close together far from zero', () => {
  const low = 1000000000000000.5, high = 1000000000000001.5, middle = (low + high) / 2;
  const up = stepThreshold(middle, 1, 0.1, low, high), down = stepThreshold(middle, -1, 0.1, low, high);
  assert.ok(up > middle && up <= high);
  assert.ok(down < middle && down >= low);
  // Grid lines that round to the value they start from are passed over, so stepping reaches each end.
  for (const [direction, start, end] of [[1, low, high], [-1, high, low]]) {
    let value = start;
    for (let count = 0; value !== end && count < 20; count++) {
      const next = stepThreshold(value, direction, 0.1, low, high);
      assert.ok(direction > 0 ? next > value : next < value);
      value = next;
    }
    assert.equal(value, end);
  }
  // Dragging lands on the same grid, and a point inside the axis stays inside it.
  const dragged = snapThreshold(middle, 0.1, low, high);
  assert.ok(dragged > low && dragged < high);
  assert.equal(snapThreshold(0.437, 0.01, 0, 1), 0.44);
  assert.equal(snapThreshold(0.13, 0.05, 0.1, 0.9), 0.15);
});
