// Item-by-item comparison of two batches that ran on the same items, and the spread of
// attempts per item at each stage. Stage names, batch names and item IDs all come from
// the batch files; nothing here knows about one experiment.

// A row's total: its own field, or the sum over its attempts when every attempt records one and
// that sum is representable (a sum that overflows to Infinity counts as unrecorded).
function rowTotal(row, key) {
  if (row[key] != null) return row[key];
  const values = row.attempts.map(attempt => attempt[key]);
  if (!values.every(value => value != null)) return null;
  const total = values.reduce((a, b) => a + b, 0);
  return Number.isFinite(total) ? total : null;
}
export const rowCost = row => rowTotal(row, 'cost_usd');
export const rowDuration = row => rowTotal(row, 'duration_seconds');

/** @returns {Map<string, number>} attempts per stage, in the order the row first reached each stage. */
export function stageCounts(row) {
  const counts = new Map();
  for (const attempt of row.attempts) counts.set(attempt.stage, (counts.get(attempt.stage) ?? 0) + 1);
  return counts;
}

/** Every stage that any row of these batches reached, in order of first appearance. */
export function batchStages(batches) {
  const stages = new Set();
  for (const rows of batches) for (const row of rows) for (const attempt of row.attempts) stages.add(attempt.stage);
  return [...stages];
}

/** Rows of a and b joined by item ID: shared items in a's order, then the items only one side has. */
export function pairRows(a, b) {
  const byId = new Map(b.map(row => [row.id, row]));
  const shared = a.filter(row => byId.has(row.id)).map(row => ({id: row.id, a: row, b: byId.get(row.id)}));
  const inA = new Set(a.map(row => row.id));
  return {shared, onlyA: a.filter(row => !byId.has(row.id)), onlyB: b.filter(row => !inA.has(row.id))};
}

/** True when some two of the batches name a common item. */
export function batchesShareItems(batches) {
  const seen = new Set();
  for (const rows of batches) {
    const ids = new Set(rows.map(row => row.id));
    for (const id of ids) if (seen.has(id)) return true;
    for (const id of ids) seen.add(id);
  }
  return false;
}

/**
 * What an item can be compared on. Each measure reads one number from a row, or null when the row
 * does not record it, and says whether a lower or higher value is better.
 * @param {string[]} stages
 */
export function batchMeasures(stages) {
  return [
    {label: 'All attempts', kind: 'count', better: 'lower', value: row => row.attempts.length},
    ...stages.map(stage => ({label: 'Attempts at ' + stage, kind: 'count', better: 'lower', stage,
      value: row => stageCounts(row).get(stage) ?? 0})),
    {label: 'Cost', kind: 'usd', better: 'lower', value: rowCost},
    {label: 'Duration', kind: 'seconds', better: 'lower', value: rowDuration},
    // A pending item has no outcome yet, so it stays out of the comparison.
    {label: 'Kept', kind: 'kept', better: 'higher', value: row => row.outcome === 'pending' ? null : Number(row.outcome === 'kept')},
  ];
}

// A small seeded generator (mulberry32), so an interval is the same each time a file opens.
export function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const BOOTSTRAP_RESAMPLES = 2000;
export const BOOTSTRAP_SEED = 1;

// What to divide values by before summing them so a sum of n of them stays finite: 1 for ordinary
// values, or the largest magnitude when finite values are large enough for their sum to overflow.
function sumScale(values) {
  const largest = values.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  return largest > Number.MAX_VALUE / Math.max(1, values.length) ? largest : 1;
}

/** The mean of values without overflowing when they are finite, or null when there are none. */
function overflowSafeMean(values) {
  if (!values.length) return null;
  const scale = sumScale(values);
  return values.reduce((sum, v) => sum + v / scale, 0) / values.length * scale;
}

/** A 95% percentile bootstrap interval for the mean of values, or null with fewer than two values. */
export function bootstrapMeanInterval(values, resamples = BOOTSTRAP_RESAMPLES, seed = BOOTSTRAP_SEED) {
  const n = values.length;
  if (n < 2) return null;
  const scale = sumScale(values);
  const random = seededRandom(seed);
  const means = new Float64Array(resamples);
  for (let r = 0; r < resamples; r++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += values[Math.floor(random() * n)] / scale;
    means[r] = sum / n * scale;
  }
  means.sort();
  const at = q => means[Math.min(resamples - 1, Math.max(0, Math.round(q * (resamples - 1))))];
  return [at(0.025), at(0.975)];
}

/** Two-sided exact sign test: the chance of a split at least this uneven if each change were a coin flip. */
export function signTest(improved, worse) {
  const n = improved + worse;
  if (!n) return null;
  const k = Math.min(improved, worse);
  // Sum the binomial tail in log space so large counts do not overflow.
  let logChoose = 0, tail = 0;
  for (let i = 0; i <= k; i++) {
    if (i) logChoose += Math.log(n - i + 1) - Math.log(i);
    tail += Math.exp(logChoose - n * Math.LN2);
  }
  return Math.min(1, 2 * tail);
}

/**
 * Compares the shared items on one measure. The difference is b minus a. An item improved when
 * the difference goes the measure's better way.
 */
export function pairedSummary(shared, measure) {
  const diffs = [];
  let improved = 0, worse = 0, tied = 0, unmeasured = 0;
  for (const {a, b} of shared) {
    const before = measure.value(a), after = measure.value(b);
    if (before == null || after == null) { unmeasured++; continue; }
    const diff = after - before;
    diffs.push(diff);
    if (diff === 0) tied++;
    else if ((diff < 0) === (measure.better === 'lower')) improved++;
    else worse++;
  }
  return {n: diffs.length, improved, worse, tied, unmeasured, mean: overflowSafeMean(diffs),
    interval: bootstrapMeanInterval(diffs), p: signTest(improved, worse)};
}

/** How many items reached a stage 0, 1, 2, ... times. Index i holds the number of items with i attempts. */
export function attemptSpread(rows, stage) {
  const spread = [];
  for (const row of rows) {
    const count = stageCounts(row).get(stage) ?? 0;
    while (spread.length <= count) spread.push(0);
    spread[count]++;
  }
  return spread;
}
