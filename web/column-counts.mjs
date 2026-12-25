// Counting the values of the table's columns for the distributions under its headers. Each column counts the
// records that every filter but its own lets through, the usual cross-filter rule, so a filter set from a column
// still shows the column's other values. This module holds no page state, so tests can import it.
/** @import {Assessments} from './server-data' */
import {scoreBins} from './score-axis.mjs';

// Bins over a column's numbers, with the same edges as the judge score histogram: a bin includes its lower edge and
// leaves out its upper one, and the last bin, whose `max` is null, has no upper end. Null when there are no numbers.
/** @param {number[]} values @param {number} [maxBins] */
export function columnBins(values, maxBins = 20) {
  const layout = scoreBins(values, maxBins);
  if (!layout) return null;
  const {edges, unit} = layout, count = edges.length - 1;
  return {edges, unit, bins: Array.from({length: count}, (_, index) => ({from: edges[index], to: edges[index + 1], max: index < count - 1 ? edges[index + 1] : null}))};
}

// The bin a number falls in, or -1 for a missing number or one below the first edge. The last bin has no upper end.
/** @param {number[]} edges @param {number | null | undefined} value */
export function binIndex(edges, value) {
  if (value == null || !Number.isFinite(value) || value < edges[0]) return -1;
  let index = edges.length - 2;
  while (index > 0 && value < edges[index]) index--;
  return index;
}

// The finite scores a judge gave the records, which its column's bins cover.
/** @param {{id: string}[]} records @param {Assessments} assessments */
export const judgeScores = (records, assessments) => records.map(record => assessments[record.id]?.score ?? null)
  .filter(score => score !== null && Number.isFinite(score));

/**
 * Counts each column's values. A record counts toward a column when every filter that leaves it out is one of the
 * column's own, which includes a record no filter leaves out. `rejectedBy` names the filters that leave a record out,
 * and a column's `key` gives the value it counts a record under, or null for none.
 * @template T
 * @param {T[]} records
 * @param {(record: T) => string[]} rejectedBy
 * @param {{own: string[], key: (record: T) => string | null}[]} columns
 * @returns {Map<string, number>[]}
 */
export function crossCounts(records, rejectedBy, columns) {
  const counts = columns.map(() => new Map());
  for (const record of records) {
    const rejected = rejectedBy(record);
    columns.forEach((column, index) => {
      if (!rejected.every(name => column.own.includes(name))) return;
      const key = column.key(record);
      if (key !== null) counts[index].set(key, (counts[index].get(key) ?? 0) + 1);
    });
  }
  return counts;
}
