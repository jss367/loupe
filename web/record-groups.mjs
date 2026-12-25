// Records grouped and counted, without touching the page: transcript pairs,
// repeats of one case, a record's grouping fields, and the Breakdown page's
// counts by field value.
/** @import {Assessments, RecordSummary} from './server-data' */
/** @import {JudgeReading} from './judge-model.mjs' */
import {ABSTAIN, labelName} from './model.mjs';
import {judgeOutcome, judgeVerdict} from './judge-model.mjs';

// Ambiguous IDs or groups never produce a pair.
/** @template {RecordSummary} T @param {T[]} records @returns {Map<string, T>} */
export function transcriptPairs(records) {
  const groups = new Map(), sources = new Map(), rolloutFamilies = new Map(), links = new Map();
  const add = (map, key, record) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(record);
  };
  const hasReferences = records.some(record => record.aligned_for);
  for (const record of records) {
    if (hasReferences) {
      add(sources, record.source_id, record);
      // STRIDE may cite a referenced rollout's family without its numeric attempt
      // suffix. A record that cites a twin is the citing side, not a family member.
      if (!record.aligned_for && /_\d+$/.test(record.source_id)) {
        add(rolloutFamilies, record.source_id.replace(/_\d+$/, ''), record);
      }
    }
    if (record.pair_key != null) add(groups, record.pair_key, record);
  }
  const connect = (a, b) => {
    if (a === b) return;
    for (const [record, peer] of [[a, b], [b, a]]) {
      if (!links.has(record.id)) links.set(record.id, new Set());
      links.get(record.id).add(peer);
    }
  };
  for (const record of records) {
    if (!record.aligned_for) continue;
    const targets = sources.get(record.aligned_for) ?? rolloutFamilies.get(record.aligned_for);
    if (targets?.length === 1) connect(record, targets[0]);
  }
  for (const group of groups.values()) if (group.length === 2) connect(...group);
  const result = new Map();
  for (const [id, peers] of links) {
    const [peer] = peers;
    if (peers.size === 1 && links.get(peer.id).size === 1) result.set(id, peer);
  }
  return result;
}

// Repeats: records that name one case in their `case` field, such as the
// epochs of one Inspect sample. A case is listed only when more than one
// record names it; any other record is its own group.
/** @template {RecordSummary} T @param {T[]} catalog @returns {Map<string, T[]>} every repeat of each case, in source order */
export function repeatCases(catalog) {
  const cases = new Map();
  for (const record of catalog) {
    if (typeof record.case !== 'string') continue;
    if (!cases.has(record.case)) cases.set(record.case, []);
    cases.get(record.case).push(record);
  }
  for (const [name, repeats] of cases) if (repeats.length < 2) cases.delete(name);
  return cases;
}

// The list grouped by case. An entry is a case, with its listed repeats in list
// order, or a lone record with `case` null. A case is placed where its first
// listed repeat falls, so a group follows the sort by its first repeat in that order.
/** @template {RecordSummary} T @param {T[]} records @param {Map<string, T[]>} cases @returns {{case: string | null, records: T[]}[]} */
export function groupRepeats(records, cases) {
  const entries = [], byCase = new Map();
  for (const record of records) {
    if (record.case === undefined || !cases.has(record.case)) { entries.push({case: null, records: [record]}); continue; }
    let entry = byCase.get(record.case);
    if (!entry) { byCase.set(record.case, entry = {case: record.case, records: []}); entries.push(entry); }
    entry.records.push(record);
  }
  return entries;
}

/**
 * How the repeats of one case came out. `verdicts` counts the judge's verdicts, `flagged` counts the positive label
 * among them, and `low` and `high` are the ends of its scores, which `spread` measures when two or more repeats have
 * a score. `judgments` counts the reader's own judgments, and `labels` lists the distinct dataset labels.
 * @param {RecordSummary[]} repeats
 * @param {(JudgeReading & {assessments: Assessments}) | null} [judge]
 * @param {Record<string, {verdict?: string}>} [reviews]
 */
export function repeatSpread(repeats, judge = null, reviews = {}) {
  const verdicts = new Map(), judgments = new Map(), labels = new Set();
  const count = (map, key) => map.set(key, (map.get(key) || 0) + 1);
  let assessed = 0, flagged = 0, scored = 0, reviewed = 0;
  /** @type {number | null} */ let low = null;
  /** @type {number | null} */ let high = null;
  for (const record of repeats) {
    const name = labelName(record.label);
    if (name) labels.add(name);
    const mine = reviews[record.id]?.verdict;
    if (mine) { reviewed++; count(judgments, mine); }
    const assessment = judge?.assessments[record.id];
    if (!assessment) continue;
    assessed++;
    const verdict = judgeVerdict(assessment, judge);
    if (verdict) count(verdicts, verdict);
    if (verdict && verdict === judge.positive) flagged++;
    if (assessment.score === null) continue;
    scored++;
    low = low === null ? assessment.score : Math.min(low, assessment.score);
    high = high === null ? assessment.score : Math.max(high, assessment.score);
  }
  return {count: repeats.length, labels: [...labels], assessed, verdicts, flagged, low, high,
    spread: scored > 1 && high !== null && low !== null ? high - low : null, reviewed, judgments};
}

// Whether the judge gave the repeats of a case different verdicts, from the
// case's spread. Uncertain verdicts are left out, as in every comparison.
/** @param {{verdicts: Map<string, number>} | null | undefined} spread */
export const repeatsDiffer = spread => [...spread?.verdicts.keys() ?? []].filter(verdict => verdict !== ABSTAIN).length > 1;

// A record's value for a grouping field, as text: its split, its dataset, or
// one of the short top-level fields the server lists under `fields`. '' when absent.
export const MAX_FIELD_VALUES = 60, MAX_NUMBER_VALUES = 12;
/** @param {RecordSummary} record @param {string} field @returns {string} */
export function fieldValue(record, field) {
  const value = field === 'split' ? record.split : field === 'dataset' ? record.dataset_title ?? record.dataset ?? record.fields?.dataset : record.fields?.[field];
  return value === undefined || value === null ? '' : String(value);
}

// Record field values to keep, as `{field: [values]}`: a record is kept when its value of every named field is
// one of the field's values, '' standing for no value. Text that is not such an object keeps every record.
/** @param {string} text @returns {Record<string, string[]>} */
export function parseWhere(text) {
  let where;
  try { where = JSON.parse(text); } catch { return {}; }
  if (!where || typeof where !== 'object' || Array.isArray(where)) return {};
  return Object.fromEntries(Object.entries(where).filter(([, values]) => Array.isArray(values) && values.length && values.every(value => typeof value === 'string')));
}
// The fields of `where` whose listed values leave the record out.
/** @param {RecordSummary} record @param {Record<string, string[]>} where @returns {string[]} */
export const missedFields = (record, where) => Object.keys(where).filter(name => !where[name].includes(fieldValue(record, name)));

// Fields worth grouping by: those with at least two values, no more than
// MAX_FIELD_VALUES (MAX_NUMBER_VALUES when any value is a number, which leaves
// out scores), and fewer values than records that carry the field, so an ID is
// left out. The server lists text too long to show as null, and a field with
// any such value is free text. Split and dataset come first.
/** @param {RecordSummary[]} catalog @returns {{name: string, values: string[]}[]} */
export function groupingFields(catalog) {
  const values = new Map([['split', new Map()], ['dataset', new Map()]]), freeText = new Set(), numeric = new Set();
  for (const record of catalog) {
    const keys = new Set(['split', 'dataset', ...Object.keys(record.fields ?? {})]);
    for (const key of keys) {
      if (record.fields?.[key] === null) freeText.add(key);
      if (typeof record.fields?.[key] === 'number') numeric.add(key);
      const value = fieldValue(record, key);
      if (!value) continue;
      let counts = values.get(key);
      if (!counts) values.set(key, counts = new Map());
      if (counts.size <= MAX_FIELD_VALUES) counts.set(value, (counts.get(value) || 0) + 1);
    }
  }
  const fields = [];
  for (const [name, counts] of values) {
    const carried = [...counts.values()].reduce((sum, count) => sum + count, 0);
    const limit = numeric.has(name) ? MAX_NUMBER_VALUES : MAX_FIELD_VALUES;
    if (!freeText.has(name) && counts.size >= 2 && counts.size <= limit && counts.size < carried) fields.push({name, values: [...counts.keys()]});
  }
  return fields;
}

// The judge's errors within each value of a field. For every value: how many
// records carry the positive label and how many of those the judge missed, and
// how many carry another label and how many of those the judge called positive.
// Counts follow judgeStats: unlabeled records and uncertain verdicts are left
// out. Values with the most errors come first.
/** @param {RecordSummary[]} catalog @param {(JudgeReading & {assessments: Assessments}) | null} judge @param {string} field */
export function judgeBreakdown(catalog, judge, field) {
  const rows = new Map();
  if (!judge?.positive) return [];
  for (const record of catalog) {
    const verdict = judgeVerdict(judge.assessments[record.id], judge);
    if (!verdict || !judgeOutcome(record, verdict, judge.positive)) continue;
    const value = fieldValue(record, field);
    if (!rows.has(value)) rows.set(value, {value, positives: 0, missed: 0, negatives: 0, flagged: 0});
    const row = rows.get(value);
    if (labelName(record.label) === judge.positive) { row.positives++; if (verdict !== judge.positive) row.missed++; }
    else { row.negatives++; if (verdict === judge.positive) row.flagged++; }
  }
  return [...rows.values()].sort((a, b) => (b.missed + b.flagged) - (a.missed + a.flagged) || a.value.localeCompare(b.value));
}

// The record sets the breakdown page counts. `records` are the ones counted and
// `population` is the set they are a share of, which is the same set unless the
// slice is a kind of judge error. Judge slices follow judgeStats: unlabeled
// records and uncertain verdicts are in neither set.
/** @template {RecordSummary} T @param {T[]} catalog @param {(JudgeReading & {assessments: Assessments}) | null} [judge] */
export function breakdownSlices(catalog, judge = null) {
  const slices = [{id: 'all', records: catalog, population: catalog}], names = [];
  for (const record of catalog) {
    const name = labelName(record.label);
    if (name && !names.includes(name)) names.push(name);
  }
  for (const name of names) {
    const records = catalog.filter(record => labelName(record.label) === name);
    slices.push({id: 'label:' + name, label: name, records, population: records});
  }
  if (!judge) return slices;
  const outcomes = new Map();
  for (const record of catalog) {
    const verdict = judgeVerdict(judge.assessments[record.id], judge);
    const outcome = verdict && judgeOutcome(record, verdict, judge.positive);
    if (outcome) outcomes.set(record, outcome);
  }
  const compared = [...outcomes.keys()];
  if (!compared.length) return slices;
  if (judge.positive) {
    const positives = compared.filter(record => labelName(record.label) === judge.positive);
    const negatives = compared.filter(record => labelName(record.label) !== judge.positive);
    slices.push({id: 'missed', records: positives.filter(record => outcomes.get(record) === 'fn'), population: positives},
      {id: 'flagged', records: negatives.filter(record => outcomes.get(record) === 'fp'), population: negatives});
  }
  slices.push({id: 'disagree', records: compared.filter(record => outcomes.get(record) !== 'agree'), population: compared});
  return slices;
}

// Counts for one slice: how many of its records carry each value of the field
// `by`, most first. With a `split` field, also the population's records within
// each value of `split`, each with its `by` value, or null when the record is
// outside the slice. Records in the slice come first within a group, in the
// order of `values`, and groups with the most slice records come first.
export function breakdownCounts(slice, by, split = '') {
  const inside = new Set(slice.records), counts = new Map(), groups = new Map();
  for (const record of slice.records) {
    const value = fieldValue(record, by);
    counts.set(value, (counts.get(value) || 0) + 1);
  }
  const values = [...counts].map(([value, count]) => ({value, count})).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
  const order = new Map(values.map((entry, index) => [entry.value, index]));
  for (const record of split ? slice.population : []) {
    const key = fieldValue(record, split), counted = inside.has(record);
    if (!groups.has(key)) groups.set(key, {value: key, count: 0, records: []});
    const group = groups.get(key);
    if (counted) group.count++;
    group.records.push({record, value: counted ? fieldValue(record, by) : null});
  }
  const rank = entry => entry.value === null ? values.length : /** @type {number} */ (order.get(entry.value));
  for (const group of groups.values()) group.records.sort((a, b) => rank(a) - rank(b));
  return {total: slice.records.length, of: slice.population.length, values,
    groups: [...groups.values()].sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))};
}

// Two subsets' counts cell by cell, such as one slice of a training split and of a test split. Each subset's
// records are counted by their value of `by` (columns) within each value of `split` (rows; one row '' without
// a split). Rows and columns hold every value either subset has, with the most records first. Each cell gives
// both counts, each count's share of its subset, the second share minus the first, and `only`: 0 or 1 when the
// cell has records in that subset alone, null otherwise.
/** @param {{records: RecordSummary[]}[]} slices @param {string} by @param {string} [split] */
export function subsetComparison(slices, by, split = '') {
  const key = (row, column) => JSON.stringify([row, column]);
  const sides = slices.map(slice => {
    const cells = new Map(), rows = new Map(), columns = new Map();
    for (const record of slice.records) {
      const row = split ? fieldValue(record, split) : '', column = fieldValue(record, by);
      cells.set(key(row, column), (cells.get(key(row, column)) || 0) + 1);
      rows.set(row, (rows.get(row) || 0) + 1);
      columns.set(column, (columns.get(column) || 0) + 1);
    }
    return {total: slice.records.length, cells, rows, columns};
  });
  const order = kind => {
    const totals = new Map();
    for (const side of sides) for (const [value, count] of side[kind]) totals.set(value, (totals.get(value) || 0) + count);
    return [...totals].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([value]) => value);
  };
  // Without a split there is always the one row '', even when neither subset has records.
  const rows = split ? order('rows') : [''], columns = order('columns');
  const ratio = (count, total) => total ? count / total : 0;
  const cells = rows.map(row => columns.map(column => {
    const counts = sides.map(side => side.cells.get(key(row, column)) || 0), shares = counts.map((count, index) => ratio(count, sides[index].total));
    return {row, column, counts, shares, change: shares[1] - shares[0], only: counts[0] && !counts[1] ? 0 : counts[1] && !counts[0] ? 1 : null};
  }));
  return {rows, columns, cells, totals: sides.map(side => side.total),
    rowTotals: sides.map(side => rows.map(row => side.rows.get(row) || 0)), columnTotals: sides.map(side => columns.map(column => side.columns.get(column) || 0))};
}
