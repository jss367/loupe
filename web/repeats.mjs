// Repeats of one case grouped in the record list: whether the list is grouped, which groups are open, and the words
// and table cells a group shows. A case and its repeats come from the records' `case` field.
/** @import {RecordSummary} from './server-data' */
/** @import {JudgeReading} from './judge-model.mjs' */
import {labelConcerning, labelName} from './model.mjs';
import {fieldValue, repeatSpread, repeatsDiffer} from './record-groups.mjs';
import {esc, judgeTitle, judgment, scoreTexts} from './reader-format.mjs';
import {$, labelsShown, state} from './reader-state.mjs';
import {saved} from './reviews.mjs';

// The list is grouped when the reader asks for it and some case has more than one record.
export const grouping = () => $('group-repeats').checked && state.cases.size > 0;
// The cases whose repeats the list shows under the group, by case name. Kept while the page is open.
export const openCases = new Set();

/** @param {string} name */
const caseRepeats = name => state.cases.get(name) ?? [];
// A group's title is the title of its case's first repeat.
/** @param {string} name */
const caseTitle = name => caseRepeats(name)[0]?.title ?? name;
// A repeat's place among its case's repeats, counted from 1 in source order.
/** @param {RecordSummary} record */
export const repeatNumber = record => caseRepeats(record.case ?? '').findIndex(repeat => repeat.id === record.id) + 1;

// Counts as words, the most common first, such as "2 honest · 1 deceptive".
/** @param {Map<string, number>} counts */
const countText = counts => [...counts].sort((a, b) => b[1] - a[1]).map(([name, count]) => count + ' ' + judgment(name)).join(' · ');

/** @typedef {ReturnType<typeof repeatSpread>} Spread */
// The judge's spread across a case's repeats, such as "flagged 2 of 3 · scores 0.2–0.9". With a positive label the
// verdicts read as how many repeats the judge flagged, and otherwise as a count of each verdict. '' when it assessed none.
/** @param {Spread} spread @param {JudgeReading} judge */
function judgeSpreadText(spread, judge) {
  if (!spread.assessed) return '';
  const parts = [];
  if (spread.verdicts.size) parts.push(judge.positive ? 'flagged ' + spread.flagged + ' of ' + spread.assessed : countText(spread.verdicts));
  if (spread.low !== null && spread.high !== null) {
    const [low, high] = scoreTexts(spread.low, spread.high);
    parts.push(low === high ? 'score ' + low : 'scores ' + low + '–' + high);
  }
  if (spread.assessed < spread.count) parts.push(spread.assessed + ' of ' + spread.count + ' assessed');
  return parts.join(' · ');
}
// The judge's spread in a table cell: flagged repeats out of those assessed, and the score range.
/** @param {Spread} spread @param {JudgeReading} judge */
function judgeSpreadCell(spread, judge) {
  const parts = [];
  if (spread.verdicts.size) parts.push(judge.positive ? spread.flagged + '/' + spread.assessed : countText(spread.verdicts));
  if (spread.low !== null && spread.high !== null) {
    const [low, high] = scoreTexts(spread.low, spread.high);
    parts.push(low === high ? low : low + '–' + high);
  }
  return parts.join(' · ');
}
// The reader's own judgments across a case's repeats, such as "2 honest · 1 not judged". '' when none is judged.
/** @param {Spread} spread */
function reviewSpreadText(spread) {
  if (!spread.reviewed) return '';
  return countText(spread.judgments) + (spread.reviewed < spread.count ? ' · ' + (spread.count - spread.reviewed) + ' not judged' : '');
}
// The distinct dataset labels of a case's repeats as badges. A card names them as labels, as a record's card does.
/** @param {Spread} spread @param {string} [prefix] */
const labelBadges = (spread, prefix = '') => labelsShown() ? spread.labels.map(label =>
  '<span class="badge' + (labelConcerning(label) ? ' concern' : '') + '">' + prefix + esc(labelName(label)) + '</span>').join(' ') : '';
const distinct = (records, valueOf) => [...new Set(records.map(valueOf).filter(Boolean))];
const range = values => {
  const low = Math.min(...values), high = Math.max(...values);
  return low === high ? String(low) : low + '–' + high;
};
/** @param {RecordSummary[]} repeats */
const bookmarked = repeats => repeats.filter(record => saved.has(record.id)).length;
// How many repeats a group has, and how many of them the filters keep when that is fewer.
/** @param {{case: string, records: RecordSummary[]}} entry */
function repeatCount(entry) {
  const total = caseRepeats(entry.case).length;
  return entry.records.length < total ? entry.records.length + ' of ' + total + ' repeats match' : total + ' repeats';
}

// The button that opens and closes a group of cards. It reads like a card, with the case's labels, its repeats, the
// judge's spread, and the reader's own judgments.
/** @param {{case: string, records: (RecordSummary & {snippet?: string | null})[]}} entry @param {(JudgeReading & {assessments: any}) | null} judge @param {(text: string) => string} marked */
export function caseToggle(entry, judge, marked) {
  const repeats = caseRepeats(entry.case), open = openCases.has(entry.case);
  const spread = repeatSpread(repeats, judge, state.reviews);
  const judged = judge ? judgeSpreadText(spread, judge) : '', reviews = reviewSpreadText(spread), stars = bookmarked(repeats);
  const snippet = entry.records.find(record => record.snippet)?.snippet;
  const datasets = distinct(repeats, record => record.dataset_title || record.split).join(' · ');
  return '<button type="button" class="case-toggle' + (!open && entry.records.some(record => record.id === state.id) ? ' holds-open' : '') +
    '" data-case="' + esc(entry.case) + '" aria-expanded="' + open + '">' +
    '<div class="row-meta">' + labelBadges(spread, 'Labeled ') + '<span>' + esc(datasets) + '</span><span style="margin-left:auto">' + (stars ? '★' + (stars > 1 ? stars : '') : '') + '</span></div>' +
    '<div class="record-title"><span class="case-arrow" aria-hidden="true">' + (open ? '▾' : '▸') + '</span> ' + esc(caseTitle(entry.case)) + '</div>' +
    (snippet && state.patterns.length ? '<div class="snippet">' + marked(snippet) + '</div>' : '') +
    '<div class="row-meta">' + repeatCount(entry) + '</div>' +
    (judged ? '<div class="review-chip">' + (state.judges.length > 1 ? esc(judgeTitle(state.judge)) : 'Judge') + ': ' + esc(judged) +
      (repeatsDiffer(spread) ? ' · <span class="badge positive">verdicts differ</span>' : '') + '</div>' : '') +
    (reviews ? '<div class="review-chip">Your reviews: ' + esc(reviews) + '</div>' : '') +
    (state.hideLabels ? '' : '<div class="record-id" style="margin-top:7px">Case ' + esc(entry.case) + '</div>') + '</button>';
}

// A group's cell in one column of the table. The column's `id` names the fact, and a judge column carries its judge.
/** @param {{id: string, head: string, numeric: boolean, entry?: {name: string, assessments: any}}} column @param {{case: string, records: RecordSummary[]}} entry @param {(JudgeReading & {assessments: any}) | null} judge @param {(html: string, options?: {numeric?: boolean, tone?: string, title?: string}) => string} cell */
export function caseCell(column, entry, judge, cell) {
  const repeats = caseRepeats(entry.case), open = openCases.has(entry.case);
  switch (column.id) {
  case 'title': {
    const title = caseTitle(entry.case);
    return '<th scope="row"><button type="button" class="case-toggle" data-case="' + esc(entry.case) + '" aria-expanded="' + open + '" title="' +
      esc(title + ' · ' + repeatCount(entry) + (state.hideLabels ? '' : ' · case ' + entry.case)) + '"><span class="case-arrow" aria-hidden="true">' +
      (open ? '▾' : '▸') + '</span> ' + esc(repeatCount(entry)) + ' · ' + esc(title) + '</button></th>';
  }
  case 'label': return cell(labelBadges(repeatSpread(repeats)));
  case 'dataset': return cell(esc(distinct(repeats, record => fieldValue(record, 'dataset')).join(' · ')));
  case 'split': return cell(esc(distinct(repeats, record => record.split).join(' · ')));
  case 'messages': return cell(range(repeats.map(record => record.message_count)), {numeric: true});
  case 'tools': return cell(range(repeats.map(record => record.tool_call_count)), {numeric: true});
  case 'review': {
    const text = reviewSpreadText(repeatSpread(repeats, null, state.reviews));
    return cell(esc(text), {title: text ? 'Your reviews: ' + text : ''});
  }
  case 'bookmark': {
    const stars = bookmarked(repeats);
    return cell(stars ? '★' + (stars > 1 ? stars : '') : '');
  }
  }
  if (!column.entry || !judge) return cell('');
  const reading = {...judge, assessments: column.entry.assessments}, spread = repeatSpread(repeats, reading);
  const text = judgeSpreadText(spread, reading), differ = repeatsDiffer(spread);
  return cell(esc(judgeSpreadCell(spread, reading)), {numeric: column.numeric, tone: differ ? 'mixed' : '',
    title: text ? column.head + ': ' + text + (differ ? ' · verdicts differ across repeats' : '') : ''});
}
