// Score statistics for judges and monitors that do not touch the page: the
// precision-recall curve, the calibration bins and Brier score, and the
// agreement between two judges' scores. `tests/score-stats.test.mjs` covers them.

/** @typedef {{score: number, positive: boolean}} LabeledScore */

// The precision-recall curve of scores where a higher score means the positive
// label, swept one distinct score at a time. Tied scores are flagged together,
// so each point is one cutoff: it flags every score at or above `threshold`.
// Average precision is the area under the curve drawn as steps, the sum over
// the points of the gain in recall times the precision there. `baseRate` is
// the share of positives, the precision of flagging at random. Without a
// positive, recall has no meaning, so there are no points and no average.
/**
 * @param {LabeledScore[]} entries
 * @returns {{points: {threshold: number, recall: number, precision: number}[], averagePrecision: number | null,
 *   baseRate: number | null, positives: number, negatives: number}}
 */
export function precisionRecall(entries) {
  const positives = entries.filter(entry => entry.positive).length, negatives = entries.length - positives;
  const baseRate = entries.length ? positives / entries.length : null;
  if (!positives) return {points: [], averagePrecision: null, baseRate, positives, negatives};
  const sorted = [...entries].sort((a, b) => b.score - a.score);
  const points = [];
  let hits = 0, flagged = 0, recall = 0, area = 0;
  for (let i = 0; i < sorted.length;) {
    const threshold = sorted[i].score;
    do {
      if (sorted[i].positive) hits++;
      flagged++;
      i++;
    } while (i < sorted.length && sorted[i].score === threshold);
    const precision = hits / flagged, next = hits / positives;
    area += (next - recall) * precision;
    recall = next;
    points.push({threshold, recall, precision});
  }
  return {points, averagePrecision: area, baseRate, positives, negatives};
}

// Calibration of scores between 0 and 1 in `count` bins of equal width. A bin
// holds the scores from its lower edge up to its upper edge, and the last bin
// also holds 1. Each bin reports its count, its mean score, and the share of
// its entries with the positive label; an empty bin reports null for both.
// The Brier score is the mean squared difference between a score and its
// outcome, 1 for the positive label and 0 otherwise. `reference` is the Brier
// score of answering the base rate every time. Null when there are no entries.
/**
 * @param {LabeledScore[]} entries scores between 0 and 1
 * @param {number} [count]
 * @returns {{bins: {from: number, to: number, count: number, positives: number, meanScore: number | null, observed: number | null}[],
 *   brier: number, reference: number, total: number, positives: number} | null}
 */
export function calibration(entries, count = 10) {
  if (!entries.length) return null;
  // Edges are k / count, so 0.3 reads as 0.3 and not as 3 times 0.1.
  const edge = index => index / count;
  const bins = Array.from({length: count}, (_, index) => ({from: edge(index), to: edge(index + 1), count: 0, positives: 0, sum: 0}));
  let squared = 0, positives = 0;
  for (const {score, positive} of entries) {
    let index = Math.min(count - 1, Math.max(0, Math.floor(score * count)));
    // Multiplying can round a score just under an edge up onto it, or one on an edge down below it.
    if (index > 0 && score < edge(index)) index--;
    else if (index < count - 1 && score >= edge(index + 1)) index++;
    const bin = bins[index];
    bin.count++;
    bin.sum += score;
    if (positive) { bin.positives++; positives++; }
    squared += (score - (positive ? 1 : 0)) ** 2;
  }
  const rate = positives / entries.length;
  return {
    bins: bins.map(({sum, ...bin}) => ({...bin, meanScore: bin.count ? sum / bin.count : null, observed: bin.count ? bin.positives / bin.count : null})),
    brier: squared / entries.length, reference: rate * (1 - rate), total: entries.length, positives,
  };
}

// Ranks from 1, with tied values sharing the mean of the ranks they span.
/** @param {number[]} values */
export function averageRanks(values) {
  const order = values.map((value, index) => index).sort((a, b) => values[a] - values[b]);
  const ranks = new Array(values.length);
  for (let start = 0; start < order.length;) {
    let end = start + 1;
    while (end < order.length && values[order[end]] === values[order[start]]) end++;
    for (let k = start; k < end; k++) ranks[order[k]] = (start + end + 1) / 2;
    start = end;
  }
  return ranks;
}

// The Pearson correlation of two equally long lists, from running means so
// large scores keep their precision. Null for fewer than two values, for a
// list whose values are all the same, or when the arithmetic overflows.
/** @param {number[]} xs @param {number[]} ys */
export function pearson(xs, ys) {
  if (xs.length < 2) return null;
  let meanX = 0, meanY = 0, sxx = 0, syy = 0, sxy = 0;
  for (let i = 0; i < xs.length; i++) {
    const dx = xs[i] - meanX, dy = ys[i] - meanY;
    meanX += dx / (i + 1);
    meanY += dy / (i + 1);
    sxx += dx * (xs[i] - meanX);
    syy += dy * (ys[i] - meanY);
    sxy += dx * (ys[i] - meanY);
  }
  const r = sxy / Math.sqrt(sxx * syy);
  return sxx > 0 && syy > 0 && Number.isFinite(r) ? Math.max(-1, Math.min(1, r)) : null;
}

// How closely two judges' scores of the same records agree: the Pearson
// correlation, the Spearman correlation (Pearson over average ranks, so ties
// share a rank), and the mean absolute difference, which is in the judges'
// own units and so means most when they share a scale. `count` is the number
// of pairs. The mean is null without pairs or when it overflows.
/**
 * @param {[number, number][]} pairs
 * @returns {{count: number, pearson: number | null, spearman: number | null, meanAbsoluteDifference: number | null}}
 */
export function scoreAgreement(pairs) {
  const xs = pairs.map(pair => pair[0]), ys = pairs.map(pair => pair[1]);
  let mean = 0;
  pairs.forEach(([x, y], index) => { mean += (Math.abs(x - y) - mean) / (index + 1); });
  return {count: pairs.length, pearson: pearson(xs, ys), spearman: pearson(averageRanks(xs), averageRanks(ys)),
    meanAbsoluteDifference: pairs.length && Number.isFinite(mean) ? mean : null};
}

// Whether every score lies between 0 and 1, which a calibration plot needs.
/** @param {number[]} scores */
export const onUnitInterval = scores => scores.length > 0 && scores.every(score => score >= 0 && score <= 1);
