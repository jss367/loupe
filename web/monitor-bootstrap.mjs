// Bootstrap intervals for comparing monitors, without touching the page.
// With no repeated cases, a draw samples records with replacement within a
// label or a label within a group, so every draw keeps the counts of each
// label (and of each group large enough to be a stratum, see `strata`) that
// the data has. With repeats the draw samples entire cases and the counts
// are recomputed. A drawn sample is held as a count per
// record, so each judge's scores are sorted once and each draw costs one pass
// over the records. `tests/monitor-bootstrap.test.mjs` covers this module.

import {nextUp} from './score-axis.mjs';

export const BOOTSTRAP_DRAWS = 1000;
export const BOOTSTRAP_SEED = 20251130;
export const INTERVAL_LEVEL = 0.95;

/** @typedef {{estimate: number | null, low: number | null, high: number | null, constant?: true}} Estimate */
/** @typedef {{scores: number[], positive: boolean, group?: string, case?: string}} ScoredRow */

// A small seeded generator (mulberry32) that returns numbers from 0 up to 1,
// so the same data and seed always give the same intervals.
/** @param {number} seed */
export function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The fewest records a stratum may hold. A bootstrap draw of n records carries
// (n - 1) / n of their variance, so a stratum of one record adds none and a
// stratum of two adds half. With ten or more, each stratum keeps at least 90%
// of its variance, which makes an interval at most 5% too narrow.
export const MIN_STRATUM = 10;

// The row indices of each stratum: one per label, and per label within each
// group when the rows carry a group. A group with fewer than `minimum` records
// of a label is too small to resample alone, so a label's small groups share
// one stratum. While that shared stratum is still below `minimum`, the label's
// smallest remaining group joins it.
/** @param {ScoredRow[]} rows @param {number} [minimum] @returns {number[][]} */
export function strata(rows, minimum = MIN_STRATUM) {
  const byLabel = new Map();
  rows.forEach((row, index) => {
    if (!byLabel.has(row.positive)) byLabel.set(row.positive, new Map());
    const groups = byLabel.get(row.positive), group = row.group ?? '';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(index);
  });
  const result = [];
  for (const groups of byLabel.values()) {
    const kept = [...groups.values()].filter(group => group.length >= minimum);
    let shared = [...groups.values()].filter(group => group.length < minimum).flat();
    while (shared.length && shared.length < minimum && kept.length) {
      const smallest = kept.reduce((least, group) => group.length < least.length ? group : least);
      shared = shared.concat(kept.splice(kept.indexOf(smallest), 1)[0]);
    }
    result.push(...kept);
    if (shared.length) result.push(shared);
  }
  return result;
}

// Draw each stratum's size of rows from it with replacement, and count how
// many times each row was drawn.
/** @param {number[][]} groups @param {Uint32Array} weights @param {() => number} random */
export function resample(groups, weights, random) {
  weights.fill(0);
  for (const stratum of groups) {
    for (let k = 0; k < stratum.length; k++) weights[stratum[Math.floor(random() * stratum.length)]]++;
  }
  return weights;
}

// Resample whole cases when there are repeats. Keep mixed-label cases in a
// separate stratum, so a case can never be split between independent draws.
// Rows without a case are independent even if they have identical scores.
/** @param {ScoredRow[]} rows */
export function caseSampler(rows) {
  /** @type {Map<string | number, number[]>} */
  const byCase = new Map();
  rows.forEach((row, i) => {
    const key = row.case ?? i;
    if (!byCase.has(key)) byCase.set(key, []);
    byCase.get(key)?.push(i);
  });
  if (byCase.size === rows.length) return null;
  const cases = [...byCase.values()];
  const mixed = [], pure = [];
  let spansGroups = false;
  let positive = 0, negative = 0;
  for (const [i, indices] of cases.entries()) {
    const first = rows[indices[0]];
    if (indices.some(j => rows[j].group !== first.group)) spansGroups = true;
    const both = indices.some(j => rows[j].positive !== first.positive);
    if (both || first.positive) positive++;
    if (both || !first.positive) negative++;
    if (both) mixed.push(i);
    else pure.push({...first, index:i});
  }
  // A case crossing groups has no unique group. Never let the order of
  // its repeats decide which stratum it belongs to.
  if (spansGroups) for (const row of pure) row.group = undefined;
  const groups = strata(pure).map(group => group.map(i => pure[i].index));
  if (mixed.length) groups.push(mixed);
  const counts = new Uint32Array(cases.length);
  return {positive, negative, count: cases.length,
    /** @param {Uint32Array} weights @param {() => number} random */
    draw(weights, random) {
      resample(groups, counts, random);
      cases.forEach((indices, i) => { for (const j of indices) weights[j] = counts[i]; });
      return weights;
    }};
}

// The rows in descending order of one score, with where each run of tied
// scores starts. `starts` ends with the number of rows.
/** @param {number[]} scores */
export function ranking(scores) {
  const order = Array.from(scores.keys()).sort((a, b) => scores[b] - scores[a]);
  const starts = [];
  for (let k = 0; k < order.length; k++) if (!k || scores[order[k]] !== scores[order[k - 1]]) starts.push(k);
  starts.push(order.length);
  return {order, starts, scores};
}

// The partial area under the ROC curve up to a false-alarm rate of `limit`,
// divided by `limit`, and the detection rate at the budget, for one weighted
// sample. Tied scores move together, with the curve drawn straight across
// them, as in `compareScores`. At a budget, the cutoff is the one
// `thresholdForFalseAlarmRate` gives for the drawn negatives (see
// `budgetCutoff`); with a fixed cutoff, scores at or above it are flagged.
// `positives` and `negatives` are the weighted totals.
/**
 * @param {{order: number[], starts: number[], scores: number[]}} ranked
 * @param {boolean[]} positive
 * @param {ArrayLike<number>} weights
 * @param {{positives: number, negatives: number, budget?: number, limit: number, cutoff?: number}} options
 */
export function rocAt(ranked, positive, weights, {positives, negatives, budget, limit, cutoff}) {
  const {order, starts, scores} = ranked;
  // A caller that gives no cutoff gives a budget instead.
  if (cutoff === undefined || !Number.isFinite(cutoff)) {
    cutoff = budgetCutoff(ranked, positive, weights, Math.floor(negatives * /** @type {number} */ (budget) / 100));
  }
  let tp = 0, fp = 0, area = 0, x = 0, y = 0;
  /** @type {number | null} */
  let detection = null;
  for (let g = 0; g + 1 < starts.length; g++) {
    let groupTp = 0, groupFp = 0;
    for (let k = starts[g]; k < starts[g + 1]; k++) {
      const index = order[k], weight = weights[index];
      if (positive[index]) groupTp += weight;
      else groupFp += weight;
    }
    if (!groupTp && !groupFp) continue;
    if (detection === null && scores[order[starts[g]]] < cutoff) detection = tp / positives;
    tp += groupTp;
    fp += groupFp;
    const nextX = fp / negatives, nextY = tp / positives;
    const width = Math.min(limit, nextX) - x;
    if (width > 0) area += width * (y + y + (nextY - y) * width / (nextX - x)) / 2;
    x = nextX;
    y = nextY;
    if (detection !== null && x >= limit) break;
  }
  return {pauc: area / limit, detection: detection ?? tp / positives};
}

// The cutoff `thresholdForFalseAlarmRate` gives for the negatives of a
// weighted sample when `allowed` of them may be flagged: the midpoint between
// the last flagged and the first unflagged negative score, or just above the
// first unflagged score when it is tied with the last flagged one. Minus
// infinity, flagging everything, when the sample has no more than `allowed`
// negatives.
/**
 * @param {{order: number[], starts: number[], scores: number[]}} ranked
 * @param {boolean[]} positive
 * @param {ArrayLike<number>} weights
 * @param {number} allowed
 */
export function budgetCutoff({order, starts, scores}, positive, weights, allowed) {
  let fp = 0;
  /** @type {number | null} */
  let included = null;
  for (let g = 0; g + 1 < starts.length; g++) {
    let groupFp = 0;
    for (let k = starts[g]; k < starts[g + 1]; k++) if (!positive[order[k]]) groupFp += weights[order[k]];
    if (!groupFp) continue;
    const score = scores[order[starts[g]]];
    if (fp + groupFp > allowed) {
      if (fp === allowed && included !== null) {
        const midpoint = included / 2 + score / 2;
        return midpoint > score ? midpoint : included;
      }
      const threshold = nextUp(score);
      return Number.isFinite(threshold) ? threshold : Infinity;
    }
    fp += groupFp;
    included = score;
  }
  return -Infinity;
}

// Average ranks from 1 in a weighted sample: a row drawn w times takes w
// ranks, and tied scores share the mean of the ranks they span.
/** @param {{order: number[], starts: number[]}} ranked @param {ArrayLike<number>} weights @param {Float64Array} out */
function weightedRanks({order, starts}, weights, out) {
  let below = 0;
  for (let g = starts.length - 2; g >= 0; g--) {
    let weight = 0;
    for (let k = starts[g]; k < starts[g + 1]; k++) weight += weights[order[k]];
    const rank = below + (weight + 1) / 2;
    for (let k = starts[g]; k < starts[g + 1]; k++) out[order[k]] = rank;
    below += weight;
  }
  return out;
}

// The weighted Pearson correlation. Null without variation in either list.
/** @param {ArrayLike<number>} xs @param {ArrayLike<number>} ys @param {ArrayLike<number>} weights */
function weightedPearson(xs, ys, weights) {
  let total = 0, meanX = 0, meanY = 0;
  for (let i = 0; i < xs.length; i++) {
    total += weights[i];
    meanX += weights[i] * xs[i];
    meanY += weights[i] * ys[i];
  }
  if (!total) return null;
  meanX /= total;
  meanY /= total;
  let sxx = 0, syy = 0, sxy = 0;
  for (let i = 0; i < xs.length; i++) {
    if (!weights[i]) continue;
    const dx = xs[i] - meanX, dy = ys[i] - meanY;
    sxx += weights[i] * dx * dx;
    syy += weights[i] * dy * dy;
    sxy += weights[i] * dx * dy;
  }
  return sxx > 0 && syy > 0 ? Math.max(-1, Math.min(1, sxy / Math.sqrt(sxx * syy))) : null;
}

// The value at quantile q of sorted values, interpolating between the two
// nearest, so q = 0.5 of [1, 2, 3, 4] is 2.5. The position is rounded to nine
// places, so 0.025 of 41 values is the second value and not a hair past it.
/** @param {number[]} sorted @param {number} q */
export function quantile(sorted, q) {
  const position = Math.round((sorted.length - 1) * q * 1e9) / 1e9, below = Math.floor(position), above = Math.ceil(position);
  return sorted[below] + (sorted[above] - sorted[below]) * (position - below);
}

// The percentile interval of the draws that gave a value: the middle `level`
// of them. Null ends when fewer than two draws gave a value. The ends are also
// null, and `constant` is set, when the middle of the draws is a single value.
// Draws that do not vary measure no uncertainty, so an interval of zero width
// would claim a precision the data cannot support. The statistics here lie
// between -1 and 1, so ends within 1e-9 of each other differ only by rounding.
/** @param {number | null} value @returns {value is number} */
const isFiniteNumber = value => Number.isFinite(value);

/** @param {(number | null)[]} draws @param {number | null} estimate @returns {Estimate} */
export function percentileInterval(draws, estimate, level = INTERVAL_LEVEL) {
  const values = draws.filter(isFiniteNumber).sort((a, b) => a - b);
  if (values.length < 2) return {estimate, low: null, high: null};
  const low = quantile(values, (1 - level) / 2), high = quantile(values, (1 + level) / 2);
  return high - low < 1e-9 ? {estimate, low: null, high: null, constant: true} : {estimate, low, high};
}

// Whether an interval runs from at or below zero to at or above it.
/** @param {Estimate} interval */
export const includesZero = interval => interval.low !== null && interval.high !== null && interval.low <= 0 && interval.high >= 0;

/**
 * Bootstrap intervals on each judge's pAUROC up to `limit` and detection at
 * the budget (or at a fixed cutoff), over rows every judge scored. With two
 * judges, it also gives the paired difference, first minus second, taken on
 * the same draws. Null unless the rows hold both labels. A label with one
 * record would be redrawn as itself every time, so the intervals have null
 * ends unless each label has at least two records.
 * @param {ScoredRow[]} rows
 * @param {{budget?: number, limit: number, cutoff?: number, draws?: number, seed?: number}} options
 * @returns {{judges: {pauc: Estimate, detection: Estimate}[], difference: {pauc: Estimate, detection: Estimate} | null} | null}
 */
export function bootstrapRoc(rows, {budget, limit, cutoff, draws = BOOTSTRAP_DRAWS, seed = BOOTSTRAP_SEED}) {
  const positives = rows.filter(row => row.positive).length, negatives = rows.length - positives;
  if (!positives || !negatives) return null;
  const count = rows[0].scores.length, positive = rows.map(row => row.positive);
  const ranked = Array.from({length: count}, (_, judge) => ranking(rows.map(row => row.scores[judge])));
  const options = {positives, negatives, budget, limit, cutoff};
  const observed = ranked.map(ranks => rocAt(ranks, positive, new Uint32Array(rows.length).fill(1), options));
  const sampler = caseSampler(rows);
  if ((sampler?.positive ?? positives) < 2 || (sampler?.negative ?? negatives) < 2) {
    const bare = ({pauc, detection}) => ({pauc: {estimate: pauc, low: null, high: null}, detection: {estimate: detection, low: null, high: null}});
    return {
      judges: observed.map(bare),
      difference: count === 2 ? bare({pauc: observed[0].pauc - observed[1].pauc, detection: observed[0].detection - observed[1].detection}) : null,
    };
  }
  const samples = ranked.map(() => ({pauc: new Float64Array(draws), detection: new Float64Array(draws)}));
  const groups = strata(rows), weights = new Uint32Array(rows.length), random = seededRandom(seed);
  for (let draw = 0; draw < draws; draw++) {
    if (sampler) {
      sampler.draw(weights, random);
      options.positives = options.negatives = 0;
      for (const [i, weight] of weights.entries()) {
        if (positive[i]) options.positives += weight;
        else options.negatives += weight;
      }
    } else resample(groups, weights, random);
    ranked.forEach((ranks, judge) => {
      const {pauc, detection} = rocAt(ranks, positive, weights, options);
      samples[judge].pauc[draw] = pauc;
      samples[judge].detection[draw] = detection;
    });
  }
  const interval = (judge, key) => percentileInterval(Array.from(samples[judge][key]), observed[judge][key]);
  const difference = key => percentileInterval(Array.from(samples[0][key], (value, draw) => value - samples[1][key][draw]),
    observed[0][key] - observed[1][key]);
  return {
    judges: ranked.map((_, judge) => ({pauc: interval(judge, 'pauc'), detection: interval(judge, 'detection')})),
    difference: count === 2 ? {pauc: difference('pauc'), detection: difference('detection')} : null,
  };
}

/**
 * How two judges' scores agree on the records of one label: the Spearman
 * correlation with a bootstrap interval (resampled within each group large
 * enough to be a stratum when the rows carry one, see `strata`), and how many
 * records each judge scored higher. The first
 * judge is the horizontal axis of the scatterplot, so `secondHigher` counts
 * the points above its diagonal.
 * @param {{scores: number[], group?: string, case?: string}[]} rows
 * @param {{draws?: number, seed?: number}} [options]
 */
export function bootstrapAgreement(rows, {draws = BOOTSTRAP_DRAWS, seed = BOOTSTRAP_SEED} = {}) {
  let firstHigher = 0, secondHigher = 0;
  for (const {scores: [first, second]} of rows) {
    if (first > second) firstHigher++;
    else if (second > first) secondHigher++;
  }
  const result = {count: rows.length, firstHigher, secondHigher, equal: rows.length - firstHigher - secondHigher};
  const ranked = [0, 1].map(judge => ranking(rows.map(row => row.scores[judge])));
  const ranks = [new Float64Array(rows.length), new Float64Array(rows.length)];
  const spearman = weights => weightedPearson(weightedRanks(ranked[0], weights, ranks[0]), weightedRanks(ranked[1], weights, ranks[1]), weights);
  const estimate = spearman(new Uint32Array(rows.length).fill(1));
  if (estimate === null) return {...result, spearman: {estimate: null, low: null, high: null}};
  const labeled = rows.map(row => ({...row, positive:false}));
  const sampler = caseSampler(labeled);
  if (sampler?.count === 1) return {...result, spearman: {estimate, low:null, high:null}};
  const groups = strata(labeled), weights = new Uint32Array(rows.length), random = seededRandom(seed);
  const samples = Array.from({length: draws}, () => spearman(sampler ? sampler.draw(weights, random) : resample(groups, weights, random)));
  return {...result, spearman: percentileInterval(samples, estimate)};
}
