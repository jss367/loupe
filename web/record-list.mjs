// The record list: browsing filters, the search request, paging, opening a record, and the list drawn as cards or as a table.
import {evidenceCount, labelAgreement, labelConcerning, labelName} from './model.mjs';
import {DEFAULT_COMBINE, judgeOutcome, judgeVerdict} from './judge-model.mjs';
import {inScoreRange} from './score-axis.mjs';
import {fieldValue, groupRepeats, groupingFields, missedFields, parseWhere} from './record-groups.mjs';
import {filterAndSort, parseSort, sortKey} from './record-filter.mjs';
import {matchesLayers} from './annotations-model.mjs';
import {binIndex, columnBins, crossCounts, judgeScores} from './column-counts.mjs';
import {NO_VALUE, esc, fieldTitle, judgeLine, judgeTitle, judgment, scoreText} from './reader-format.mjs';
import {$, PAGE_SIZES, afterPress, api, labelsShown, logEvent, state, storePreference} from './reader-state.mjs';
import {beginView, flushHighlights, marked, setPatterns} from './search-marks.mjs';
import {URL_DEFAULTS, filtersChanged, syncUrl} from './url-state.mjs';
import {renderConversation, renderHeader, showEmpty} from './conversation.mjs';
import {OUTCOMES, chooseJudge, judgeChip, judgeOptions, judgeScored, judgeShown, judgeSortName, markScoreBins} from './judge.mjs';
import {forgetQueueDone, renderReview, saved} from './reviews.mjs';
import {applyListView} from './layout.mjs';
import {caseCell, caseToggle, grouping, openCases, repeatNumber} from './repeats.mjs';
import {markedField} from './card-fields.mjs';
/** @import {ListedRecord} from './server-data' */
export function badge(label) {
  if (!labelsShown() || label == null) return '';
  return '<span class="badge' + (labelConcerning(label) ? ' concern' : '') + '">Labeled ' + esc(labelName(label)) + '</span>';
}
// The judge score filter that a histogram bin sets. Its two ends live in hidden
// fields, as every filter the address keeps lives in a control, and it shows
// above the list as a line with a button that removes it. The line is built
// here, so the page's markup stays as it is.
const scoreFilter = document.createElement('div');
scoreFilter.id = 'score-filter';
scoreFilter.className = 'score-filter hidden';
scoreFilter.innerHTML = '<input id="score-min" type="hidden"><input id="score-max" type="hidden"><span id="score-filter-text"></span>' +
  '<button id="score-filter-clear" type="button" aria-label="Remove the judge score filter" title="Remove the judge score filter">×</button>';
$('records').before(scoreFilter);
// The range of the chosen judge's scores the list is filtered to: `min` is
// included and `max` is left out, and either can be null. Null without a filter.
/** @returns {{min: number | null, max: number | null} | null} */
export function scoreRange() {
  if (!judgeShown()) return null;
  const end = id => $(id).value === '' ? null : Number($(id).value);
  const min = end('score-min'), max = end('score-max');
  return min === null && max === null ? null : {min, max};
}
// A range in the filter line's words.
function scoreRangeText({min, max}) {
  return min === null ? 'below ' + max : max === null ? min + ' or more' : 'from ' + min + ' to below ' + max;
}
// Removes the score filter and reports whether there was one, so the caller knows to search again.
export function dropScoreRange() {
  const had = $('score-min').value !== '' || $('score-max').value !== '';
  $('score-min').value = $('score-max').value = '';
  return had;
}
// Filters the list to one range of the chosen judge's scores, or removes the filter when given null.
/** @param {{min: number | null, max: number | null} | null} range */
export function setScoreRange(range) {
  $('score-min').value = range?.min ?? '';
  $('score-max').value = range?.max ?? '';
  return refresh();
}
function renderScoreFilter() {
  const range = scoreRange();
  scoreFilter.classList.toggle('hidden', !range);
  if (range) $('score-filter-text').textContent = (state.judges.length > 1 ? judgeTitle(state.judge) + ' score ' : 'Judge score ') + scoreRangeText(range);
  markScoreBins();
  for (const {id, name} of COUNT_RANGES) {
    const counted = countRange(id), line = $(id + '-range');
    line.classList.toggle('hidden', !counted);
    if (counted) line.querySelector('span').textContent = name + ' ' + countRangeText(counted);
  }
}
$('score-filter-clear').onclick = () => setScoreRange(null);
// The ranges of message and tool-call counts that a column's histogram sets. They are kept as the score range is,
// in hidden fields and as a line above the list, and the server applies them, under the parameter names given here.
const COUNT_RANGES = [{id: 'messages', name: 'Messages', param: 'messages'}, {id: 'tools', name: 'Tool calls', param: 'calls'}];
for (const {id, name} of COUNT_RANGES) {
  const line = document.createElement('div'), what = 'Remove the ' + name.toLowerCase() + ' filter';
  line.id = id + '-range';
  line.className = 'score-filter hidden';
  line.innerHTML = '<input id="' + id + '-min" type="hidden"><input id="' + id + '-max" type="hidden"><span></span>' +
    '<button type="button" aria-label="' + what + '" title="' + what + '">×</button>';
  line.querySelector('button').onclick = () => setCountRange(id, null);
  $('records').before(line);
}
// Record field values a link from another page, such as a Breakdown cell, limits the list to. They are kept as JSON in a
// hidden field and the address (`where`), and shown as a line above the list, with a button that removes them.
{
  const line = document.createElement('div'), what = 'Remove the record field filter';
  line.id = 'where-line';
  line.className = 'score-filter hidden';
  line.innerHTML = '<input id="where-filter" type="hidden"><span></span><button type="button" aria-label="' + what + '" title="' + what + '">×</button>';
  line.querySelector('button').onclick = () => { $('where-filter').value = ''; applyFilters(); };
  $('records').before(line);
}
// Record fields can give the label away, so this filter hides when the reader hides the labels, as Record field does.
const whereFilter = () => state.hideLabels ? {} : parseWhere($('where-filter').value);
function renderWhereFilter() {
  const where = Object.entries(whereFilter()), line = $('where-line');
  line.classList.toggle('hidden', !where.length);
  line.querySelector('span').textContent = 'Only ' + where.map(([name, values]) => fieldTitle(name) + ' ' + values.map(value => value || NO_VALUE).join(' or ')).join(', ');
}
/** @param {string} id @returns {{min: number | null, max: number | null} | null} */
function countRange(id) {
  const end = field => $(id + field).value === '' ? null : Number($(id + field).value);
  const min = end('-min'), max = end('-max');
  return min === null && max === null ? null : {min, max};
}
// Counts are whole numbers, so a whole-number range reads with both of its ends included.
function countRangeText({min, max}) {
  if (![min, max].every(end => end === null || Number.isInteger(end))) return scoreRangeText({min, max});
  return max === null ? min + ' or more' : min === null ? 'below ' + max : max - 1 === min ? String(min) : 'from ' + min + ' to ' + (max - 1);
}
/** @param {string} id @param {{min: number | null, max: number | null} | null} range */
function setCountRange(id, range) {
  $(id + '-min').value = range?.min ?? '';
  $(id + '-max').value = range?.max ?? '';
  return refresh();
}
export function browseOptions() {
  return {
    // The server filters by the scores the records carry. A results file's scores exist only in this tab.
    scoreRange: state.judge?.file ? scoreRange() : null,
    review: $('review-filter').value,
    minMessages: Math.max(0, Number($('min-messages').value) || 0),
    minTools: Math.max(0, Number($('min-tools').value) || 0),
    sort: $('sort').value,
    comparison: state.comparison,
    judge: judgeOptions(),
    judges: judgeShown() ? state.judges.map(judge => judge.assessments) : [],
    named: new Map(judgeShown() ? state.judges.map(judge => [judge.name, judge.assessments]) : []),
    bookmarks: saved,
    field: fieldsShown() ? $('field-filter').value : '',
    fieldValue: $('field-value').value,
    fields: /** @type {[string, string][]} */ (secondField() ? [[$('field-filter-2').value, $('field-value-2').value]] : []),
    tag: $('tag-filter').value,
    cases: state.cases,
    where: whereFilter(),
  };
}
// Record fields can give the label away, so they hide when the reader hides the labels. A file without labels has
// nothing to give away, so its fields stay.
export const fieldsShown = () => !state.hideLabels && state.fields.length > 0;
// The values of the chosen record field, with one entry for records that lack it. `suffix` '-2' fills the second
// field filter, which narrows the first one's records and shows only while the first names a field.
export function fillFieldValues(selected = null, suffix = '') {
  const field = state.fields.find(entry => entry.name === $('field-filter' + suffix).value);
  const options = (field?.values ?? []).map(value => new Option(value, value));
  if (field && state.catalog.some(record => !fieldValue(record, field.name))) options.push(new Option(NO_VALUE, ''));
  $('field-value' + suffix).replaceChildren(...options);
  if (selected !== null && options.some(option => option.value === selected)) $('field-value' + suffix).value = selected;
  $('field-value' + suffix).disabled = !field;
  $('field-filter' + suffix).title = field ? markedField(state.meta?.registry_card, field.name, '').tip : '';
  if (!suffix) showSecondField();
}
// Whether the second field filter applies: both it and the first name a field.
const secondField = () => fieldsShown() && Boolean($('field-filter').value) && Boolean($('field-filter-2').value);
// The second filter does not offer the first one's field, since one record value cannot equal two chosen values.
export function showSecondField() {
  const first = $('field-filter').value, shown = fieldsShown() && Boolean(first);
  $('field-filter-row-2').classList.toggle('hidden', !shown);
  for (const option of $('field-filter-2').options) option.disabled = Boolean(option.value) && option.value === first;
  if ((!shown || $('field-filter-2').value === first) && $('field-filter-2').value) {
    $('field-filter-2').value = '';
    fillFieldValues(null, '-2');
  }
}
// A field the open dataset's card describes shows the mark of where its values came from, and the card's details
// as a tooltip, in the lists and, for the record-field filter, on the list while it has the field chosen.
function fieldOption(name) {
  const {text, tip} = markedField(state.meta?.registry_card, name, fieldTitle(name));
  return Object.assign(new Option(text, name), {title: tip});
}
// The fields the catalog can be grouped by feed the record-field filter and the judge's breakdown.
export function renderFieldControls() {
  state.fields = groupingFields(state.catalog);
  const options = () => state.fields.map(field => fieldOption(field.name));
  $('field-filter').replaceChildren(new Option('Any value', ''), ...options());
  $('field-filter-2').replaceChildren(new Option('Any value', ''), ...options());
  fillFieldValues(null, '-2');
  $('judge-by').replaceChildren(...options());
  URL_DEFAULTS.by = state.fields[0]?.name ?? '';
  fillFieldValues();
}
function clearBrowseFilters() {
  clearTimeout(timer);
  for (const id of ['search', 'label', 'split', 'named-split', 'dataset', 'review-filter', 'layer-filter', 'finding-filter', 'field-filter', 'field-filter-2', 'tag-filter', 'where-filter']) $(id).value = '';
  $('min-messages').value = $('min-tools').value = '0';
  $('examples').checked = $('saved-only').checked = $('regex').checked = false;
  dropScoreRange();
  for (const {id} of COUNT_RANGES) $(id + '-min').value = $(id + '-max').value = '';
}
// Shows the records with one value of a field, optionally only the judge's errors among them.
export function openFieldValue(field, value, review = '') {
  clearBrowseFilters();
  $('field-filter').value = field;
  fillFieldValues(value);
  $('review-filter').value = review;
  $('advanced-filters').open = true;
  refresh();
}
// `autoSelect` and `keepOpen` are passed on to `applyFilters`. A search that only fetches facets passes `autoSelect`
// false, so it keeps the open record.
export async function refresh({autoSelect = true, keepOpen = false} = {}) {
  const token = ++state.request;
  $('result-count').textContent = 'Searching…';
  const query = $('search').value, regex = $('regex').checked;
  // Facets cost the server a search of the records the filters leave out, so they are asked for only while the table shows its distributions.
  const withFacets = distributionsShown();
  const params = new URLSearchParams({
    q: $('search').value, regex: $('regex').checked ? '1' : '', label: labelsShown() ? $('label').value : '',
    split: $('split').value, named: $('named-split').value, dataset: $('dataset').value, examples: labelsShown() && state.meta?.audit_examples !== false && $('examples').checked ? '1' : '',
    facets: withFacets ? '1' : '',
  });
  for (const {id, param} of COUNT_RANGES) {
    const counted = countRange(id);
    if (counted?.min != null) params.set(param + '_min', String(counted.min));
    if (counted?.max != null) params.set(param + '_max', String(counted.max));
  }
  const range = state.judge?.file ? null : scoreRange();
  if (range) {
    if (range.min !== null) params.set('score_min', String(range.min));
    if (range.max !== null) params.set('score_max', String(range.max));
    if (state.judge.name) params.set('score_judge', state.judge.name);
    if (state.judge.combine && state.judge.combine !== DEFAULT_COMBINE) params.set('score_combine', state.judge.combine);
  }
  try {
    const data = await api('/api/records?' + params);
    if (token !== state.request) return;
    setPatterns(query, regex);
    state.candidates = data.records;
    facets = data.facets ?? {};
    facetsFetched = withFacets;
    await applyFilters({autoSelect, keepOpen});
  } catch (error) {
    if (token !== state.request) return;
    facets = {};
    facetsFetched = false;
    setPatterns('', false);
    renderList();
    $('result-count').textContent = error.message;
    if (state.record) renderConversation();
  }
}
// A sort from a table header passes `top`, which shows the start of the new order instead of the open record's page.
// The open record stays open while the list still holds it. When the filters leave it out, the first record of the
// list opens instead, unless `keepOpen` is set. The page sets it as it starts, so a link to a record opens that
// record whatever filters the address carries.
export async function applyFilters({autoSelect = true, top = false, keepOpen = false} = {}) {
  const candidates = state.candidates.filter(record => (!$('saved-only').checked || saved.has(record.id)) && matchesLayers(record.id, state.layers, $('layer-filter').value, $('finding-filter').value));
  state.records = filterAndSort(candidates, state.reviews, browseOptions());
  // Grouped, a case's repeats sit together, so the arrow keys move through the list as it shows.
  if (grouping()) state.records = groupRepeats(state.records, state.cases).flatMap(entry => entry.records);
  columnCounts = null;
  state.page = 0;
  const index = state.records.findIndex(record => record.id === state.id);
  if (index >= 0 && !top) state.page = pageOf(state.id);
  renderList();
  if (!autoSelect) { syncUrl(); return; }
  forgetQueueDone();
  const loaded = state.record !== null && state.record.id === state.id;
  // A number filter or a threshold reports its change during the press that leaves its field. A press in the reader
  // still lands on what it began on, and the reader is redrawn once it has ended.
  if (loaded && (index >= 0 || keepOpen)) { afterPress(/** @type {HTMLElement} */ (document.querySelector('main')), renderConversation); syncUrl(); }
  else if (!state.records.length) {
    state.id = null;
    state.record = null;
    state.detailRequest++;
    opening = null;
    showEmpty('No matching trajectories', 'Try a different search or clear the filters.');
    syncUrl();
  } else if (index < 0) await selectRecord(state.records[0].id);
  else {
    // The list holds the selected record, which has not loaded. A record still being fetched is waited for, and
    // one that failed to load is fetched again. Neither is replaced by the first record of the list.
    syncUrl();
    await (opening ?? selectRecord(state.id));
  }
}
// The list as a table: one short row per record, so a page shows the shape of a run. The collection decides the
// columns. A split or dataset column needs more than one to tell apart, each judge has its own column, and the
// label and judge columns hide with the labels, as those facts do on a card.
function cell(html, {numeric = false, tone = '', title = ''} = {}) {
  const classes = [numeric ? 'num' : '', tone].filter(Boolean).join(' ');
  return '<td' + (classes ? ' class="' + classes + '"' : '') + (title ? ' title="' + esc(title) + '"' : '') + '>' + html + '</td>';
}
// `head` is the header's text, `hint` completes "Sort by …", and `column` and `judge` are the sort the header sets.
function tableColumns(judge) {
  const columns = [];
  const add = (id, head, hint, cellOf, options = {}) => columns.push({id, head, hint, cellOf, column: id, judge: null, numeric: false, descendingFirst: false, ...options});
  add('title', 'Title', 'title', (record, repeat = 0) => '<th scope="row"><button type="button" class="row-open"' + (record.id === state.id ? ' aria-current="true"' : '') +
    ' title="' + esc(record.title + (state.hideLabels ? '' : ' · ' + record.source_id)) + '">' + (repeat ? 'Repeat ' + repeat + ' · ' : '') + esc(record.title) + '</button></th>');
  if (labelsShown()) {
    add('label', 'Label', 'dataset label', record => cell(record.label == null ? ''
      : '<span class="badge' + (labelConcerning(record.label) ? ' concern' : '') + '">' + esc(labelName(record.label)) + '</span>'));
  }
  if (state.several.datasets) add('dataset', 'Dataset', 'dataset', record => cell(esc(fieldValue(record, 'dataset'))));
  if (state.several.splits) add('split', 'Split', 'split', record => cell(esc(record.split)));
  add('messages', 'Messages', 'messages', record => cell(record.message_count, {numeric: true}), {numeric: true, descendingFirst: true});
  add('tools', 'Calls', 'tool calls', record => cell(record.tool_call_count, {numeric: true}), {numeric: true, descendingFirst: true});
  for (const entry of judge ? state.judges : []) {
    const head = entry.name || state.judges.length > 1 ? judgeTitle(entry) : 'Judge', scores = judgeScored(entry);
    add('judge:' + entry.name, head, entry.name ? 'judge ' + entry.name : head, record => {
      const assessment = entry.assessments[record.id];
      if (!assessment) return cell('', {numeric: scores});
      const verdict = judgeVerdict(assessment, judge);
      const outcome = labelsShown() ? OUTCOMES[judgeOutcome(record, verdict, judge.positive)] : '';
      return cell(assessment.score === null ? esc(judgment(verdict)) : scoreText(assessment.score),
        {numeric: scores, tone: outcome ? 'differs' : '', title: head + ': ' + judgeLine(assessment, verdict) + (outcome ? ' · ' + outcome : '')});
    }, {column: 'judge', judge: judgeSortName(entry), entry, numeric: scores, descendingFirst: scores});
  }
  add('review', 'Your review', 'your judgment', record => {
    const review = state.reviews[record.id];
    if (!review) return cell('');
    const disagrees = labelsShown() && labelAgreement(record, review) === 'disagree';
    const count = evidenceCount(review);
    const marks = (review.notes.trim() ? ' ✎' : '') + (count ? ' ⚑' + count : '');
    return cell(esc(review.verdict ? judgment(review.verdict) : '') + (marks ? '<span class="row-marks">' + marks + '</span>' : ''), {
      tone: disagrees ? 'differs' : '',
      title: 'Your review: ' + judgment(review.verdict) + (review.notes.trim() ? ' · notes' : '') +
        (count ? ' · ' + count + ' evidence' : '') + (disagrees ? ' · disagrees with label' : ''),
    });
  });
  // Tags are the reviewer's own, so their column stays while labels are hidden. It appears once a review has a tag.
  if (Object.values(state.reviews).some(review => review.tags?.length)) {
    add('tags', 'Tags', 'tags', record => {
      const tags = state.reviews[record.id]?.tags ?? [];
      return cell(esc(tags.join(', ')), {title: tags.length ? 'Tags: ' + tags.join(', ') : ''});
    });
  }
  add('bookmark', '★', 'bookmark', record => cell((saved.has(record.id) ? '★' : '') + (!state.hideLabels && record.example_note ? ' ◇' : '')), {descendingFirst: true});
  return columns;
}
// The distributions under the table's headers: a bar for each value of a column of values, and a histogram for a
// column of numbers. They count the whole filtered collection, not the page. A column counts the records that every
// filter but its own lets through, so a filter set from a column leaves the column's other values in view. The
// server applies some filters, so for each of those it lists the records that only that filter leaves out, its
// facet. A bar sets its column's filter, and the pressed bar removes it.
/** @type {Record<string, string[]>} */
let facets = {};
// Whether the last search asked for facets. A list searched without them searches again once the distributions show.
let facetsFetched = false;
// The server's facet names, and the filter each belongs to here. A judge's score range is that judge's filter.
const FACET_FILTERS = {label: 'label', split: 'split', dataset: 'dataset', messages: 'messages', calls: 'calls', score: 'judge'};
// The counts for the list as last filtered, worked out when the table first needs them. `key` names the columns.
/** @type {{key: string, byColumn: Map<string, {spec: Distribution, counts: Map<string, number>}>} | null} */
let columnCounts = null;
let countsShown = true;
try { countsShown = localStorage.getItem('loupe-table-counts') !== 'hidden'; } catch { /* They show. */ }
export const distributionsShown = () => state.table && countsShown;
// Draws the list at once, then searches again for the facets when the distributions now show without them. Until
// they arrive the table has no bars, since counts without them would be wrong. The filters are unchanged, so the
// open record stays open, as one a judgment took out of the review queue does.
function renderWithFacets() {
  renderList();
  if (distributionsShown() && !facetsFetched) return refresh({autoSelect: false});
}
/** @typedef {{own: string[], numeric?: boolean, values: {key: string, text: string}[], key: (record: ListedRecord) => string | null,
 *   pressed: () => string | null, choose: (key: string | null) => unknown}} Distribution */
// "Your review" is filtered by a judgment or by having none, and "Judge says" belongs to the chosen judge's column.
// The menu's other choices belong to no column.
const reviewFilterOf = value => !value ? '' : value.startsWith('verdict:') || ['unreviewed', 'reviewed'].includes(value) ? 'review'
  : value.startsWith('judge:') ? 'judge' : 'other';
// A histogram whose bins have the edges that the same numbers get in the judge score histogram. `range` reads the
// column's filter and `setRange` sets it.
function binned(values, maxBins, valueOf, own, range, setRange) {
  const layout = columnBins(values, maxBins);
  if (!layout) return null;
  const {bins, edges, unit} = layout;
  /** @type {Distribution} */
  const spec = {own, numeric: true,
    values: bins.map((bin, index) => ({key: String(index), text: unit ? String(bin.from) : bin.from + (bin.max === null ? ' to ' : ' to below ') + bin.to})),
    key: record => { const index = binIndex(edges, valueOf(record)); return index < 0 ? null : String(index); },
    pressed: () => {
      const now = range(), index = now ? bins.findIndex(bin => bin.from === now.min && bin.max === now.max) : -1;
      return index < 0 ? null : String(index);
    },
    choose: key => setRange(key === null ? null : {min: bins[Number(key)].from, max: bins[Number(key)].max}),
  };
  return spec;
}
/** @returns {Distribution | null} */
function distributionOf(column) {
  const catalog = state.catalog, filter = $('review-filter');
  const options = id => [...$(id).options].filter(option => option.value).map(option => ({key: option.value, text: option.textContent}));
  // The label, split, and dataset filters are menus, and a bar's key is its value's option.
  const menu = (id, key) => ({own: [id], values: options(id), key, pressed: () => $(id).value || null, choose: value => { $(id).value = value ?? ''; refresh(); }});
  if (column.id === 'label') return menu('label', record => record.label == null ? null : String(record.label));
  if (column.id === 'split') return menu('split', record => record.split);
  if (column.id === 'dataset') return menu('dataset', record => record.dataset ?? null);
  if (column.id === 'messages' || column.id === 'tools') {
    const count = column.id === 'messages' ? record => record.message_count : record => record.tool_call_count;
    return binned(catalog.map(count), 12, count, [column.id === 'messages' ? 'messages' : 'calls'], () => countRange(column.id), range => setCountRange(column.id, range));
  }
  if (column.entry) {
    // Another judge's bar or bin chooses that judge first, since the score and "Judge says" filters follow the chosen judge.
    const entry = column.entry, chosen = entry === state.judge, own = chosen ? ['judge'] : [];
    if (judgeScored(entry)) {
      return binned(judgeScores(catalog, entry.assessments), 20, record => entry.assessments[record.id]?.score, own,
        () => chosen ? scoreRange() : null, range => { chooseJudge(entry); setScoreRange(range); });
    }
    const verdicts = [...new Set(catalog.map(record => entry.assessments[record.id]?.verdict).filter(Boolean))];
    return {own, values: verdicts.map(verdict => ({key: 'judge:' + verdict, text: judgment(verdict)})),
      key: record => entry.assessments[record.id]?.verdict ? 'judge:' + entry.assessments[record.id].verdict : null,
      pressed: () => chosen && filter.value.startsWith('judge:') ? filter.value : null,
      choose: value => {
        const had = chooseJudge(entry);
        filter.value = value ?? '';
        return had ? refresh() : applyFilters();
      }};
  }
  if (column.id === 'review') {
    const values = [...options('review-filter').filter(option => option.key.startsWith('verdict:')).map(option => ({key: option.key, text: judgment(option.key.slice(8))})),
      {key: 'unreviewed', text: 'No judgment'}];
    return {own: ['review'], values, key: record => state.reviews[record.id]?.verdict ? 'verdict:' + state.reviews[record.id].verdict : 'unreviewed',
      pressed: () => values.some(value => value.key === filter.value) ? filter.value : null,
      choose: value => { filter.value = value ?? ''; return applyFilters(); }};
  }
  return null;
}
let indexed = {catalog: null, byId: new Map()};
// Counts every column's values by the cross-filter rule. Each record is checked once against each filter.
function tableCounts(columns) {
  if (indexed.catalog !== state.catalog) indexed = {catalog: state.catalog, byId: new Map(state.catalog.map(record => [record.id, record]))};
  const specs = columns.map(column => [column.id, distributionOf(column)]).filter(([, spec]) => spec);
  const facet = new Map();
  for (const [name, ids] of Object.entries(facets)) for (const id of ids) facet.set(id, FACET_FILTERS[name] ?? name);
  const records = [...state.candidates, ...[...facet.keys()].map(id => indexed.byId.get(id)).filter(Boolean)];
  const options = browseOptions(), reviewFilter = reviewFilterOf(options.review);
  // The tag filter belongs to no column, so it is checked apart from the review filter.
  const passes = reviewFilter ? new Set(filterAndSort(records, state.reviews, {...options, minMessages: 0, minTools: 0, field: '', fields: [], scoreRange: null, tag: '', where: {}, sort: 'source'})
    .map(record => record.id)) : null;
  const layer = $('layer-filter').value, finding = $('finding-filter').value, savedOnly = $('saved-only').checked;
  const rejectedBy = record => {
    const rejected = [];
    if (facet.has(record.id)) rejected.push(facet.get(record.id));
    if (record.message_count < options.minMessages) rejected.push('messages');
    if (record.tool_call_count < options.minTools) rejected.push('calls');
    if (options.scoreRange && !inScoreRange(state.judge?.assessments[record.id]?.score, options.scoreRange)) rejected.push('judge');
    if (passes && !passes.has(record.id)) rejected.push(reviewFilter);
    if (options.tag && !state.reviews[record.id]?.tags?.includes(options.tag)) rejected.push('other');
    for (const [name, value] of [[options.field, options.fieldValue], ...options.fields]) {
      if (name && fieldValue(record, name) !== value) rejected.push(['split', 'dataset'].includes(name) ? name : 'other');
    }
    // A `where` restriction stays when a split or dataset bar is chosen, so it belongs to no column.
    if (missedFields(record, options.where).length) rejected.push('other');
    if ((savedOnly && !saved.has(record.id)) || !matchesLayers(record.id, state.layers, layer, finding)) rejected.push('other');
    return rejected;
  };
  const counts = crossCounts(records, rejectedBy, specs.map(([, spec]) => spec));
  return new Map(specs.map(([id, spec], index) => [id, {spec, counts: counts[index]}]));
}
// A column's bars, each a button whose tooltip gives its value and count. One bar is in the tab order: the pressed
// one, or else the first with records. The left and right arrow keys move between the bars with records.
function distributionHtml(column, {spec, counts}) {
  const pressed = spec.pressed(), count = value => counts.get(value.key) ?? 0;
  const peak = Math.max(1, ...spec.values.map(count)), usable = value => count(value) > 0 || value.key === pressed;
  const stop = spec.values.find(value => value.key === pressed) ?? spec.values.find(usable);
  const bars = spec.values.map(value => {
    const on = value.key === pressed, title = value.text + ': ' + count(value).toLocaleString() + (count(value) === 1 ? ' trajectory' : ' trajectories');
    return '<button type="button" data-dist="' + esc(column.id) + '" data-key="' + esc(value.key) + '" aria-pressed="' + on + '" title="' + esc(title) + '"' +
      ' aria-label="' + esc(column.head + ' ' + title + (on ? '. Remove this filter.' : '. List these trajectories.')) + '" tabindex="' + (value === stop ? 0 : -1) + '"' +
      (usable(value) ? '' : ' disabled') + '><i style="height:' + (count(value) ? 'max(2px,' + 100 * count(value) / peak + '%)' : '0') + '"></i></button>';
  });
  // The bars widen a narrow column enough to stay apart, and no more than the widest column.
  const width = Math.min(160, spec.values.length * (spec.numeric ? 4 : 8) - 1);
  return '<div class="col-dist" role="group" aria-label="' + esc(column.head) + ' distribution" style="min-width:' + width + 'px">' + bars.join('') + '</div>';
}
function toggleCounts() {
  countsShown = !countsShown;
  storePreference('loupe-table-counts', countsShown ? null : 'hidden');
  logEvent('list', {counts: countsShown});
  renderWithFacets();
}
// The direction a column is sorted in, or '' when the list follows another order. "Highest judge score" and
// "Lowest judge score" name no judge, and mark the column of the judge the reader chose.
function sortedDirection(column) {
  const order = parseSort($('sort').value);
  if (order?.column !== column.column) return '';
  if (column.entry && order.judge !== column.entry.name && !(order.judge === null && column.entry === state.judge)) return '';
  return order.descending ? 'descending' : 'ascending';
}
// A header sorts by its column, then the other way, then returns the list to source order. It sets the "Sort by"
// menu, so the menu and the address keep the sort.
function sortBy(column) {
  const now = sortedDirection(column), first = column.descendingFirst ? 'descending' : 'ascending';
  const next = !now ? first : now === first ? (column.descendingFirst ? 'ascending' : 'descending') : '';
  $('sort').value = next ? sortKey(column.column, next === 'descending', column.judge) : 'source';
  applyFilters({top: true});
  $('records').scrollTop = 0;
}
function recordTable(entries, judge) {
  const columns = tableColumns(judge), table = document.createElement('table');
  const key = columns.map(column => column.id).join('\n') + '\n' + (state.judge?.name ?? '');
  // The bars wait for a search that brought the facets.
  const counting = countsShown && facetsFetched;
  if (counting && columnCounts?.key !== key) columnCounts = {key, byColumn: tableCounts(columns)};
  const toggle = '<button type="button" id="table-counts" class="counts-toggle" aria-pressed="' + countsShown + '" aria-label="Column distributions" title="' +
    (countsShown ? 'Hide' : 'Show') + ' the distributions under the column headers"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M1 11V7h2v4zm4 0V2h2v9zm4 0V5h2v6z"/></svg></button>';
  const head = column => {
    const direction = sortedDirection(column), counted = counting ? columnCounts.byColumn.get(column.id) : null;
    return '<th scope="col"' + (column.numeric ? ' class="num"' : '') + (direction ? ' aria-sort="' + direction + '"' : '') + '>' +
      '<button type="button" class="sort" data-sort="' + esc(column.id) + '" title="Sort by ' + esc(column.hint) + '"' +
      (column.id === 'bookmark' ? ' aria-label="Bookmarked"' : '') + '>' + esc(column.head) +
      (direction ? '<span aria-hidden="true"> ' + (direction === 'descending' ? '↓' : '↑') + '</span>' : '') + '</button>' +
      (column.id === 'title' ? toggle : '') + (counted ? distributionHtml(column, counted) : '') + '</th>';
  };
  // A search match gets a second line across the row, since a snippet does not fit a column.
  const row = (record, repeat = 0) => {
    const classes = [record.id === state.id ? 'active' : '', repeat ? 'repeat' : ''].filter(Boolean).join(' ');
    return '<tr data-id="' + esc(record.id) + '"' + (classes ? ' class="' + classes + '"' : '') + '>' +
      columns.map(column => column.cellOf(record, repeat)).join('') +
      (record.snippet && state.patterns.length ? '<td class="row-snippet"><div>' + marked(record.snippet, 'plain') + '</div></td>' : '') + '</tr>';
  };
  // A group of repeats is one row that opens to list them, each under the group.
  const group = entry => '<tr class="case-row' + (!openCases.has(entry.case) && entry.records.some(record => record.id === state.id) ? ' holds-open' : '') +
    '" data-case="' + esc(entry.case) + '">' + columns.map(column => caseCell(column, entry, judge, cell)).join('') + '</tr>' +
    (openCases.has(entry.case) ? entry.records.map(record => row(record, repeatNumber(record))).join('') : '');
  table.className = 'record-table' + (countsShown ? ' counted' : '');
  // The title takes the room the other columns leave, and keeps a share of the list when they leave none.
  table.style.gridTemplateColumns = 'minmax(clamp(120px,32%,240px),1fr)' + ' max-content'.repeat(columns.length - 1);
  table.innerHTML = '<thead><tr>' + columns.map(head).join('') + '</tr></thead><tbody>' +
    entries.map(entry => entry.case === null ? row(entry.records[0]) : group(entry)).join('') + '</tbody>';
  table.onclick = event => {
    const bar = /** @type {HTMLElement} */ (event.target).closest('[data-dist]');
    if (bar instanceof HTMLElement) {
      columnCounts?.byColumn.get(bar.dataset.dist)?.spec.choose(bar.getAttribute('aria-pressed') === 'true' ? null : bar.dataset.key);
      return;
    }
    if (/** @type {HTMLElement} */ (event.target).closest('#table-counts')) { toggleCounts(); return; }
    const target = /** @type {HTMLElement} */ (event.target).closest('[data-sort], [data-case], tr[data-id]');
    if (!(target instanceof HTMLElement)) return;
    if (target.dataset.sort) sortBy(columns.find(column => column.id === target.dataset.sort));
    else if (target.dataset.case !== undefined) toggleCase(target.dataset.case);
    else selectRecord(target.dataset.id);
  };
  table.onkeydown = event => {
    const bar = /** @type {HTMLElement} */ (event.target).closest('[data-dist]');
    const direction = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!(bar instanceof HTMLElement) || !direction || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const group = /** @type {HTMLButtonElement[]} */ ([...bar.parentElement.children]), usable = group.filter(button => !button.disabled);
    const next = usable[usable.indexOf(/** @type {HTMLButtonElement} */ (bar)) + direction];
    if (!next) return;
    for (const button of group) button.tabIndex = button === next ? 0 : -1;
    next.focus();
  };
  return table;
}
// Drawing the table replaces the header, bar, or row button that has focus, so focus moves to its replacement.
function keepFocus(list) {
  const focused = /** @type {HTMLElement | null} */ (document.activeElement);
  if (!focused || !list.contains(focused)) return () => {};
  const sort = focused.dataset.sort, dist = focused.dataset.dist, id = focused.closest('tr')?.dataset.id, caseName = focused.dataset.case;
  return () => {
    /** @type {HTMLElement | undefined} */
    let next;
    if (focused.id === 'table-counts') next = $('table-counts');
    else if (dist !== undefined) {
      const group = [...list.querySelectorAll('[data-dist]')].filter(bar => bar.dataset.dist === dist);
      next = group.find(bar => bar.dataset.key === focused.dataset.key);
      // The focused bar holds the group's place in the tab order.
      if (next) for (const bar of group) bar.tabIndex = bar === next ? 0 : -1;
    } else next = caseName !== undefined ? [...list.querySelectorAll('button[data-case]')].find(button => button.dataset.case === caseName)
      : sort !== undefined ? [...list.querySelectorAll('[data-sort]')].find(button => button.dataset.sort === sort)
      : [...list.querySelectorAll('tr[data-id]')].find(row => row.dataset.id === id)?.querySelector('.row-open');
    next?.focus({preventScroll: true});
  };
}
// Scrolls the list just far enough to show the open record, once each time another record opens, so the list
// stays where the reader scrolled it while they review.
let revealed = null;
function revealOpenRecord(list) {
  const active = list.querySelector('.active');
  if (state.id === revealed || !active) return;
  revealed = state.id;
  const frame = list.getBoundingClientRect(), box = active.getBoundingClientRect();
  const top = frame.top + (list.querySelector('thead tr')?.getBoundingClientRect().height ?? 0);
  if (box.top < top) list.scrollTop -= top - box.top;
  else if (box.bottom > frame.top + list.clientHeight) list.scrollTop += box.bottom - frame.top - list.clientHeight;
}
// The list's entries: a group for each case with repeats when the list is grouped, and otherwise one per record.
// A page holds a number of entries, so a group and its repeats stay on one page.
function listEntries() {
  return grouping() ? groupRepeats(state.records, state.cases) : state.records.map(record => ({case: null, records: [record]}));
}
function pageOf(id) {
  const index = listEntries().findIndex(entry => entry.records.some(record => record.id === id));
  return Math.max(0, Math.floor(index / state.pageSize));
}
function toggleCase(name) {
  if (!openCases.delete(name)) openCases.add(name);
  renderList();
}
// A newly opened record's group opens, so the record shows in the list. A record opened before the list holds it,
// as from an address, counts as shown only once the list finds it.
let shownOpen = null;
function openRecordCase() {
  if (state.id === shownOpen) return;
  const record = state.records.find(found => found.id === state.id);
  if (!record) return;
  shownOpen = state.id;
  if (record.case !== undefined && state.cases.has(record.case)) openCases.add(record.case);
}
function recordCard(record, judge, repeat = 0) {
  const button = document.createElement('button');
  button.className = 'record' + (record.id === state.id ? ' active' : '');
  button.setAttribute('aria-pressed', String(record.id === state.id));
  const review = state.reviews[record.id];
  const agreement = labelsShown() ? labelAgreement(record, review) : '';
  button.innerHTML = '<div class="row-meta">' + badge(record.label) + '<span>' + esc(record.dataset_title || record.split) + '</span>' +
    (repeat ? '<span>Repeat ' + repeat + '</span>' : '') +
    '<span style="margin-left:auto">' + (saved.has(record.id) ? '★' : '') + (!state.hideLabels && record.example_note ? ' ◇' : '') + '</span></div>' +
    '<div class="record-title">' + esc(record.title) + '</div>' +
    (record.snippet && state.patterns.length ? '<div class="snippet">' + marked(record.snippet, 'plain') + '</div>' : '') +
    '<div class="row-meta">' + record.message_count + ' messages <span>·</span> ' + record.tool_call_count + ' calls</div>' +
    (review ? '<div class="review-chip">Your review: ' + esc(judgment(review.verdict)) + (review.notes.trim() ? ' · notes' : '') +
      (evidenceCount(review) ? ' · ' + evidenceCount(review) + ' evidence' : '') +
      (agreement === 'disagree' ? ' · <span class="badge positive">disagrees with label</span>' : '') + '</div>' : '') +
    (review?.tags?.length ? '<div class="record-tags">' + review.tags.map(tag => '<span class="tag">' + esc(tag) + '</span>').join('') + '</div>' : '') +
    judgeChip(record, judge) +
    (state.hideLabels ? '' : '<div class="record-id" style="margin-top:7px">' + esc(record.source_id) + '</div>');
  button.onclick = () => selectRecord(record.id);
  return button;
}
// A change or a blur that a click on the list causes redraws the list before the click arrives, which would
// replace the card or row under the pointer. The list is then drawn once the click has been handled.
export function renderList() { afterPress($('records'), drawList); }
function drawList() {
  const list = $('records'), refocus = keepFocus(list);
  beginView('list');
  list.replaceChildren();
  const entries = listEntries(), cases = entries.length;
  const conversations = state.records.length.toLocaleString() + (state.records.length === 1 ? ' conversation' : ' conversations');
  $('result-count').textContent = grouping() ? cases.toLocaleString() + (cases === 1 ? ' case · ' : ' cases · ') + conversations : conversations;
  $('clear').hidden = !filtersChanged();
  renderScoreFilter();
  renderWhereFilter();
  if (grouping()) openRecordCase();
  const pages = Math.max(1, Math.ceil(entries.length / state.pageSize));
  state.page = Math.max(0, Math.min(state.page, pages - 1));
  const judge = judgeOptions(), shown = entries.slice(state.page * state.pageSize, (state.page + 1) * state.pageSize);
  // The table keeps its header when no row matches, so its distributions still show the other values and the pressed filter.
  if (state.table) list.append(recordTable(shown, judge));
  for (const entry of state.table ? [] : shown) {
    if (entry.case === null) { list.append(recordCard(entry.records[0], judge)); continue; }
    const group = document.createElement('div');
    group.className = 'case-group';
    group.innerHTML = caseToggle(entry, judge, snippet => marked(snippet, 'plain'));
    group.querySelector('button').onclick = () => toggleCase(entry.case);
    if (openCases.has(entry.case)) group.append(...entry.records.map(record => recordCard(record, judge, repeatNumber(record))));
    list.append(group);
  }
  if (!state.records.length) list.insertAdjacentHTML('beforeend', '<div class="empty">No conversations match.</div>');
  flushHighlights('list');
  refocus?.();
  revealOpenRecord(list);
  $('page-count').textContent = (state.page + 1) + ' / ' + pages;
  $('prev-page').disabled = state.page === 0;
  $('next-page').disabled = state.page >= pages - 1;
  updateNavigation();
}
// The fetch of the record being opened, until it settles. A list filtered meanwhile waits for it.
/** @type {Promise<void> | null} */
let opening = null;
/** @param {string} id */
export function selectRecord(id) {
  const fetching = openRecord(id);
  opening = fetching;
  const settle = () => { if (opening === fetching) opening = null; };
  fetching.then(settle, settle);
  return fetching;
}
/** @param {string} id */
async function openRecord(id) {
  state.id = id;
  state.message = null;
  state.outlined = null;
  const token = ++state.detailRequest;
  const index = state.records.findIndex(record => record.id === id);
  if (index >= 0) state.page = pageOf(id);
  renderList();
  // Do not allow edits or downloads of the preceding trajectory while loading.
  state.record = null;
  showEmpty('Loading trajectory', 'Reading the conversation.');
  syncUrl();
  try {
    const record = await api('/api/records/' + encodeURIComponent(id));
    if (token !== state.detailRequest) return;
    state.record = record;
    $('welcome').classList.add('hidden');
    ['detail-head', 'toolbar', 'conversation', 'review-panel'].forEach(id => $(id).classList.remove('hidden'));
    renderHeader();
    renderReview();
    renderConversation();
    $('conversation').scrollTop = 0;
  } catch (error) { if (token === state.detailRequest) showEmpty('Could not open trajectory', error.message); }
}
export function updateNavigation() {
  const index = state.records.findIndex(record => record.id === state.id);
  $('previous').disabled = index <= 0;
  // A newly judged record can remain in the editor after leaving the review
  // queue. Next then opens the first remaining record in that queue.
  $('next').disabled = !state.records.length || index >= state.records.length - 1;
  $('random').disabled = state.records.length < 2;
}
export function move(delta) {
  const index = state.records.findIndex(record => record.id === state.id);
  const next = state.records[index + delta];
  if (next) selectRecord(next.id);
}
let timer;
// Typing invalidates any search still in flight at once, so a slow older
// response cannot render results for a query the field no longer shows.
$('search').oninput = () => { state.request++; clearTimeout(timer); timer = setTimeout(refresh, 200); };
['label', 'split', 'named-split', 'dataset', 'examples', 'regex'].forEach(id => $(id).onchange = refresh);
['saved-only', 'review-filter', 'tag-filter', 'sort', 'min-messages', 'min-tools', 'field-value', 'field-value-2'].forEach(id => $(id).onchange = () => applyFilters());
$('field-filter').onchange = () => { fillFieldValues(); applyFilters(); };
$('field-filter-2').onchange = () => { fillFieldValues(null, '-2'); applyFilters(); };
$('clear').onclick = () => {
  clearBrowseFilters();
  fillFieldValues();
  $('sort').value = 'source';
  refresh();
};
// The choice between cards and a table is kept in this browser. Each has its own page size and sidebar width.
$('table-view').checked = state.table;
$('table-view').onchange = () => {
  state.table = $('table-view').checked;
  state.pageSize = state.table ? PAGE_SIZES.table : PAGE_SIZES.cards;
  storePreference('loupe-list-view', state.table ? 'table' : 'cards');
  logEvent('list', {view: state.table ? 'table' : 'cards'});
  applyListView();
  state.page = pageOf(state.id);
  revealed = null;
  renderWithFacets();
};
// Grouping repeats changes the list's order, so the records are listed again. The address keeps the choice.
$('group-repeats').onchange = () => applyFilters();
$('prev-page').onclick = () => { state.page--; renderList(); $('records').scrollTop = 0; };
$('next-page').onclick = () => { state.page++; renderList(); $('records').scrollTop = 0; };
$('previous').onclick = () => move(-1);
$('next').onclick = () => move(1);
$('random').onclick = () => {
  const choices = state.records.filter(record => record.id !== state.id);
  if (choices.length) selectRecord(choices[Math.floor(Math.random() * choices.length)].id);
};
