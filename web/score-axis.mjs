// Judge scores along a number line, without touching the page: the starting and
// false-alarm thresholds, how a cutoff reads, histogram bins and dot columns, and
// the steps a threshold moves in.
/** @import {Assessments, RecordSummary} from './server-data' */
import {labelName} from './model.mjs';

// The starting threshold for a judge's scores: 0.5 when they lie within 0 to 1,
// and the middle of their range otherwise. Null when there are no scores. The
// ends are halved before adding only when their sum overflows, since halving
// first would round the smallest scores to zero.
/** @param {Assessments} assessments @returns {number | null} */
export function defaultThreshold(assessments) {
  let low = Infinity, high = -Infinity;
  for (const {score} of Object.values(assessments)) {
    if (score !== null) { low = Math.min(low, score); high = Math.max(high, score); }
  }
  if (low > high) return null;
  if (low >= 0 && high <= 1) return 0.5;
  return Number.isFinite(low + high) ? (low + high) / 2 : low / 2 + high / 2;
}

// Negative scores are in descending order. Choose the midpoint at the budget
// boundary, keeping tied scores together on the unflagged side of the cutoff.
export function thresholdForFalseAlarmRate(scores, percent) {
  if (!scores.length || !(percent >= 0 && percent < 100)) return null;
  const allowed = Math.floor(scores.length * percent / 100);
  const excluded = scores[allowed];
  if (allowed && scores[allowed - 1] > excluded) {
    const included = scores[allowed - 1];
    const midpoint = included / 2 + excluded / 2;
    return midpoint > excluded ? midpoint : included;
  }
  // The verdict rule is >=. Advance exactly one representable value to
  // exclude the boundary without skipping positive scores just above it.
  const threshold = nextUp(excluded);
  return Number.isFinite(threshold) ? threshold : null;
}

// The smallest number above a finite value.
/** @param {number} value */
export function nextUp(value) {
  if (value === 0) return Number.MIN_VALUE;
  const bits = new DataView(new ArrayBuffer(8));
  bits.setFloat64(0, value);
  bits.setBigUint64(0, bits.getBigUint64(0) + (value > 0 ? 1n : -1n));
  return bits.getFloat64(0);
}

// A score cutoff under the >= rule, written with the fewest digits that keep
// its meaning. A cutoff one representable number above a score flags exactly
// the scores above it, so 0.30000000000000004 reads as "> 0.3".
/** @param {number} cutoff */
export function formatCutoff(cutoff) {
  if (!Number.isFinite(cutoff)) return String(cutoff);
  if (cutoff === Number.MIN_VALUE) return '> 0';
  for (let digits = 1; digits < 17; digits++) {
    const short = Number(cutoff.toPrecision(digits));
    if (short === cutoff) return `≥ ${short}`;
    if (nextUp(short) === cutoff) return `> ${short}`;
  }
  return `≥ ${cutoff}`;
}

// Entries `{score, ...}` placed in columns along a score axis from `low` to
// `high`, for a dot histogram. Column edges are counted from the threshold, so
// no column holds scores on both sides of it. Entries are sorted by score
// within a column, and a score on the upper end joins the last column.
/**
 * @template {{score: number}} T
 * @param {T[]} entries
 * @param {{low: number, high: number, threshold?: number | null, bins?: number}} axis
 * @returns {{from: number, entries: T[]}[]}
 */
export function scoreColumns(entries, {low, high, threshold = null, bins = 20}) {
  const width = (high - low) / bins || 1, origin = threshold !== null && threshold > low && threshold < high ? threshold : low;
  const first = Math.floor((low - origin) / width + 1e-9), last = Math.max(first, Math.ceil((high - origin) / width - 1e-9) - 1);
  const columns = Array.from({length: last - first + 1}, (_, index) => ({from: origin + (first + index) * width, entries: /** @type {T[]} */ ([])}));
  for (const entry of entries) {
    // No rounding allowance here: a score just under the threshold must stay under it.
    const index = Math.floor((entry.score - origin) / width);
    columns[Math.min(last, Math.max(first, index)) - first].entries.push(entry);
  }
  for (const column of columns) column.entries.sort((a, b) => a.score - b.score);
  return columns;
}

// A number written with at most 12 significant digits, so a bin edge built
// from a decimal step reads 0.15 and not 0.15000000000000002.
/** @param {number} value */
const tidy = value => Number(value.toPrecision(12));

// Bin edges for a histogram of scores, from the scores' own range: a step of
// 1, 2, or 5 times a power of ten that gives at most `maxBins` bins, with
// every edge a multiple of it. A bin holds the scores from its edge up to the
// next one, and the last bin also holds a score on the top edge. Whole-number
// scores get whole-number steps. With a step of 1 each whole number has its
// own bin, the last one starting at the highest score, and `unit` is true.
// `whole` says whether every score is a whole number.
// Null when there are no scores, their range is too wide to divide, or an
// edge would fall past the end of the number range.
/** @param {number[]} scores @param {number} [maxBins] @returns {{edges: number[], step: number, unit: boolean, whole: boolean} | null} */
export function scoreBins(scores, maxBins = 20) {
  let low = Infinity, high = -Infinity, whole = true;
  for (const score of scores) {
    if (!Number.isFinite(score)) continue;
    low = Math.min(low, score);
    high = Math.max(high, score);
    whole &&= Number.isInteger(score);
  }
  const span = high - low;
  if (low > high || !Number.isFinite(span)) return null;
  // One value still needs a bin with some width: a tenth of the value, or 1 at zero.
  const rough = span ? span / maxBins : Math.abs(low) / 10 || 1;
  let power = Math.floor(Math.log10(rough)), factor = 0;
  const factors = [1, 2, 5];
  const next = () => { if (++factor === factors.length) { factor = 0; power++; } };
  const stepNow = () => tidy(factors[factor] * 10 ** power);
  while (stepNow() < rough || whole && stepNow() < 1) next();
  for (;;) {
    const step = stepNow();
    // Scores too close together for 12 digits to tell apart share one bin.
    if (Math.max(Math.abs(low), Math.abs(high)) / step > 1e10) return {edges: [low, high > low ? high : nextUp(low)], step: span || step, unit: false, whole};
    let first = Math.floor(low / step), last = Math.ceil(high / step);
    // Division can land a hair to either side of a whole number, so the ends are checked against the edges themselves.
    while (tidy((first + 1) * step) <= low) first++;
    while (tidy(first * step) > low) first--;
    while (tidy((last - 1) * step) >= high && last - 1 > first) last--;
    while (tidy(last * step) < high) last++;
    const unit = whole && step === 1;
    if (unit && tidy(last * step) === high || last === first) last++;
    if (last - first > maxBins && span) { next(); continue; }
    const edges = Array.from({length: last - first + 1}, (_, index) => tidy((first + index) * step));
    // Edges past the end of the number range cannot be drawn or dragged to.
    if (!edges.every(Number.isFinite)) return null;
    return {edges, step, unit, whole};
  }
}

// Whether a score lies in a range that includes its lower end and leaves out
// its upper one, which is how a histogram bin and the judge score filter both
// read a range. A missing end is open, and a missing score is in no range.
/** @param {number | null | undefined} score @param {{min?: number | null, max?: number | null}} range */
export function inScoreRange(score, {min = null, max = null}) {
  return score != null && (min === null || score >= min) && (max === null || score < max);
}

// A histogram of one judge's scores over the catalog. Each bin counts the
// records with the label `positive` and the rest apart; without a positive
// label every record counts under `rest`. A bin's `max` is the upper end that
// the judge score filter takes, null for the last bin, which has no upper end
// to leave out. `restLabels` lists the label names counted under `rest`, with
// '' for unlabeled records, so the caller can name the group.
/**
 * @param {RecordSummary[]} catalog @param {Assessments} assessments @param {string} [positive] @param {number} [maxBins]
 * @returns {{edges: number[], step: number, unit: boolean, whole: boolean, scored: number, peak: number, restLabels: string[],
 *   bins: {from: number, to: number, max: number | null, positive: number, rest: number}[]} | null}
 */
export function scoreHistogram(catalog, assessments, positive = '', maxBins = 20) {
  const scored = [];
  for (const record of catalog) {
    const score = assessments[record.id]?.score ?? null;
    if (score !== null && Number.isFinite(score)) scored.push({score, label: labelName(record.label)});
  }
  const layout = scoreBins(scored.map(entry => entry.score), maxBins);
  if (!layout) return null;
  const {edges} = layout, count = edges.length - 1, restLabels = new Set();
  const bins = Array.from({length: count}, (_, index) => ({from: edges[index], to: edges[index + 1], max: index < count - 1 ? edges[index + 1] : null, positive: 0, rest: 0}));
  for (const {score, label} of scored) {
    let index = count - 1;
    while (index > 0 && score < edges[index]) index--;
    if (positive && label === positive) bins[index].positive++;
    else { bins[index].rest++; restLabels.add(label); }
  }
  return {...layout, scored: scored.length, peak: Math.max(...bins.map(bin => Math.max(bin.positive, bin.rest))), restLabels: [...restLabels], bins};
}

// The grid line `line` steps of `grid` above `low`, kept within `low` to
// `high`. Lines are counted from `low` and not from zero, so scores far from
// zero and close together keep the digits that tell them apart; a line is
// tidied only when 12 digits still hold a step of the grid.
/** @param {number} line @param {number} grid @param {number} low @param {number} high */
function gridLine(line, grid, low, high) {
  const value = low + line * grid;
  return Math.min(high, Math.max(low, Math.abs(value) / grid > 1e10 ? value : tidy(value)));
}

// The next threshold a step away from `value` on a grid of lines `grid` apart
// from `low`, kept within `low` to `high`. A value between two grid lines moves
// to the nearer line in that direction, so a typed 0.437 steps to 0.44 or 0.43.
// Far from zero, lines closer together than the numbers there can tell apart
// round to the same value; those are passed over so a step always moves.
/** @param {number} value @param {number} direction 1 or -1 @param {number} grid @param {number} low @param {number} high */
export function stepThreshold(value, direction, grid, low, high) {
  // A threshold already past the end it moves toward stays put, so a step never moves it the other way.
  if (direction > 0 ? value >= high : value <= low) return value;
  const at = (value - low) / grid, end = direction > 0 ? high : low;
  let line = direction > 0 ? Math.floor(at + 1e-9) + 1 : Math.ceil(at - 1e-9) - 1;
  let next = gridLine(line, grid, low, high);
  while (next === value && next !== end) next = gridLine(line += direction > 0 ? 1 : -1, grid, low, high);
  return next;
}

// The grid line nearest `value` on the grid stepThreshold moves along.
/** @param {number} value @param {number} grid @param {number} low @param {number} high */
export function snapThreshold(value, grid, low, high) {
  return gridLine(Math.round((value - low) / grid), grid, low, high);
}
