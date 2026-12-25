// The record list's filters and sort orders, without touching the page.
// record-list.mjs draws the list with them.
/** @import {Assessments, RecordSummary} from './server-data' */
/** @import {Review} from './model.mjs' */
/** @import {JudgeReading} from './judge-model.mjs' */
import {evidenceCount, judgmentName, labelAgreement, labelName} from './model.mjs';
import {judgeOutcome, judgeVerdict, judgesDiffer} from './judge-model.mjs';
import {fieldValue, missedFields, repeatSpread, repeatsDiffer} from './record-groups.mjs';
import {inScoreRange} from './score-axis.mjs';

/**
 * @template {RecordSummary} T
 * @param {T[]} records
 * @param {Record<string, Review>} reviews
 * @param {{review?: string, minMessages?: number, minTools?: number, sort?: string, comparison?: Record<string, Review> | null,
 *   judge?: (JudgeReading & {assessments: Assessments}) | null, judges?: Assessments[], named?: Map<string, Assessments>,
 *   bookmarks?: Set<string>, field?: string, fieldValue?: string, fields?: [string, string][], scoreRange?: {min?: number | null, max?: number | null} | null,
 *   tag?: string, cases?: Map<string, RecordSummary[]>, where?: Record<string, string[]>}} [options]
 *   `judge` is the judge the reader follows, `judges` every judge's assessments, and `named` the same assessments by
 *   judge name, for a sort that names its judge. `tag` keeps the records whose review has that tag. `where` keeps
 *   the records with one of the listed values of every field it names. `fields` adds exact field/value pairs.
 * @returns {T[]}
 */
export function filterAndSort(records, reviews, options = {}) {
  const {review = '', minMessages = 0, minTools = 0, sort = 'source', comparison = null, judge = null, judges = [], named = new Map(),
    bookmarks = new Set(), field = '', fieldValue: wanted = '', fields = [], scoreRange = null, tag = '', cases = new Map(), where = {}} = options;
  // Each case's judge spread, worked out once for every repeat that asks.
  const spreads = new Map();
  const spreadOf = record => {
    const repeats = cases.get(record.case);
    if (!repeats) return null;
    if (!spreads.has(record.case)) spreads.set(record.case, repeatSpread(repeats, judge));
    return spreads.get(record.case);
  };
  const filtered = records.filter(record => {
    if (field && fieldValue(record, field) !== wanted) return false;
    if (fields.some(([name, value]) => fieldValue(record, name) !== value)) return false;
    if (missedFields(record, where).length) return false;
    if (tag && !reviews[record.id]?.tags?.includes(tag)) return false;
    // The server applies the score range for a judge in the records; this covers a judge the browser alone holds.
    if (scoreRange && !inScoreRange(judge?.assessments[record.id]?.score, scoreRange)) return false;
    const entry = reviews[record.id];
    const verdict = entry?.verdict || '';
    const other = comparison?.[record.id]?.verdict || '';
    const said = judge ? judgeVerdict(judge.assessments[record.id], judge) : '';
    const outcome = said ? judgeOutcome(record, said, judge?.positive) : '';
    const matchesReview = !review ||
      (review === 'judge-agree' && outcome === 'agree') ||
      (review === 'judge-compared' && !!outcome) ||
      (review === 'judge-disagree' && ['disagree', 'fp', 'fn'].includes(outcome)) ||
      (review === 'judge-fp' && outcome === 'fp') ||
      (review === 'judge-fn' && outcome === 'fn') ||
      (review === 'judge-review' && !!said && !!verdict && said !== verdict && said !== 'uncertain' && verdict !== 'uncertain') ||
      (review.startsWith('judge:') && said === review.slice(6)) ||
      (review === 'judges-differ' && !!judge && judgesDiffer(record.id, judges, judge)) ||
      (review === 'judge-repeats' && !!judge && repeatsDiffer(spreadOf(record))) ||
      (review === 'unreviewed' && !verdict) ||
      (review === 'reviewed' && !!verdict) ||
      (review === 'notes' && !!entry?.notes?.trim()) ||
      (review === 'evidence' && evidenceCount(entry) > 0) ||
      (review === 'agree' && labelAgreement(record, entry) === 'agree') ||
      (review === 'disagree' && labelAgreement(record, entry) === 'disagree') ||
      (review === 'compare-disagree' && !!verdict && !!other && verdict !== other) ||
      (review.startsWith('verdict:') && verdict === review.slice(8));
    return matchesReview && record.message_count >= minMessages && record.tool_call_count >= minTools;
  });
  const order = parseSort(sort);
  if (!order) return filtered;
  const direction = order.descending ? -1 : 1;
  // Records without the value sort last in either direction.
  const byText = textOf => (a, b) => {
    const left = textOf(a), right = textOf(b);
    return !left ? (right ? 1 : 0) : !right ? -1 : direction * left.localeCompare(right, undefined, {numeric: true});
  };
  // A judge's order is by score. Assessments without a score follow in the order of their verdicts, and
  // trajectories the judge did not assess come last, all in either direction.
  const byJudge = assessments => (a, b) => {
    const left = assessments?.[a.id], right = assessments?.[b.id];
    if (!left || !right) return left ? -1 : right ? 1 : 0;
    if (left.score === null || right.score === null) {
      return left.score !== null ? -1 : right.score !== null ? 1 : direction * left.verdict.localeCompare(right.verdict);
    }
    return direction * (left.score - right.score);
  };
  const comparators = {
    title: (a, b) => direction * a.title.localeCompare(b.title, undefined, {numeric: true}),
    messages: (a, b) => direction * (a.message_count - b.message_count),
    tools: (a, b) => direction * (a.tool_call_count - b.tool_call_count),
    label: byText(record => labelName(record.label)),
    split: byText(record => record.split),
    dataset: byText(record => fieldValue(record, 'dataset')),
    review: byText(record => judgmentName(reviews[record.id]?.verdict || '')),
    tags: byText(record => (reviews[record.id]?.tags ?? []).join(', ')),
    bookmark: (a, b) => direction * (Number(bookmarks.has(a.id)) - Number(bookmarks.has(b.id))),
    judge: byJudge(order.judge === null ? judge?.assessments : named.get(order.judge)),
    // A case's score spread. Records without one come last, and ties keep a case's repeats together.
    spread: (a, b) => {
      const left = spreadOf(a)?.spread ?? null, right = spreadOf(b)?.spread ?? null;
      if (left === null || right === null) return left !== null ? -1 : right !== null ? 1 : 0;
      return direction * (left - right) || (a.case < b.case ? -1 : a.case > b.case ? 1 : 0);
    },
  };
  return filtered.sort(comparators[order.column]);
}

// The record list's sort keys, as the "Sort by" menu and the address hold them: a column and a direction, such as
// `messages-desc`. `title` alone is the title from A to Z. A judge sort follows the judge the reader chose, or names
// its judge after a colon, as in `judge-desc:prompt-4`; the records' own `judge` field has the empty name.
const SORT_COLUMNS = ['title', 'messages', 'tools', 'label', 'split', 'dataset', 'review', 'tags', 'bookmark', 'judge', 'spread'];

/** @param {string} sort @returns {{column: string, descending: boolean, judge: string | null} | null} null for source order or an unknown key */
export function parseSort(sort) {
  if (sort === 'title') return {column: 'title', descending: false, judge: null};
  const match = /^([a-z]+)-(asc|desc)(?::(.*))?$/s.exec(sort);
  if (!match || !SORT_COLUMNS.includes(match[1]) || (match[3] !== undefined && match[1] !== 'judge')) return null;
  return {column: match[1], descending: match[2] === 'desc', judge: match[3] ?? null};
}

/** @param {string} column @param {boolean} descending @param {string | null} [judge] a judge's name, or null for the chosen judge */
export function sortKey(column, descending, judge = null) {
  if (column === 'title' && !descending) return 'title';
  return column + (descending ? '-desc' : '-asc') + (judge === null ? '' : ':' + judge);
}
