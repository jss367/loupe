// The Breakdown page: counts of the open collection's records by one field,
// within a slice such as the judge's misses, and split by a second field or
// laid out along the judge's score.
import {setupSplitCoverage} from './split-coverage.mjs';
import {crossCounts, heatmapGrid, heatmapView, rowDifferences, THIN} from './heatmap-model.mjs';
import {heatmapElement, heatmapTips} from './heatmap.mjs';
import {renderMix} from './mix-comparison-view.mjs';
import {markedField} from './card-fields.mjs';
import {judgmentName as judgment, labelName, nameLabels, positiveLabel} from './model.mjs';
import {combineJudge, combineName, datasetJudges, DEFAULT_COMBINE, sampleShape, evaluationThreshold} from './judge-model.mjs';
import {defaultThreshold, scoreColumns, thresholdForFalseAlarmRate} from './score-axis.mjs';
import {breakdownCounts, breakdownSlices, fieldValue, groupingFields, missedFields, subsetComparison} from './record-groups.mjs';
import {findingFieldValue, parseLayers, layerStorageKey} from './annotations-model.mjs';

/** @import {Assessments, Judge, ListedRecord, Meta} from './server-data' */
// Elements are typed as any, because this code's bugs are rarely about which kind of element it has.
/** @type {(id: string) => any} */
const $ = id => document.getElementById(id);
const NO_VALUE = '(no value)', MAX_COLORS = 8, MAX_UNITS = 3000, MAX_COLUMN = 120, SCORE = '@score', SCORE_BINS = 20;
// A score column is two squares wide: two 9px squares, 2px between them, 3px between columns.
const COLUMN_PITCH = 23;
const REVIEW = {missed: 'judge-fn', flagged: 'judge-fp', disagree: 'judge-disagree'};
const state = {
  /** @type {Meta | null} */
  meta: null,
  /** @type {ListedRecord[]} */
  catalog: [],
  fields: [],
  /** @type {[string, string][]} */
  groups: [],
  /** @type {Judge[]} */
  judges: [],
  // The chosen judge's assessments.
  /** @type {Assessments} */
  assessments: {},
  names: [], range: null, defaults: {}, hover: new WeakMap(),
  // The long tables of the row differences that show every row, by the button that opens them.
  expanded: new Set(),
};

const el = (tag, className = '', text = '') => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== '') node.textContent = text;
  return node;
};
// Field names read as written inside a sentence; the two built-in ones are capitalized in a list, as in Trajectories.
const fieldTitle = name => name;
const optionTitle = name => ({split: 'Split', dataset: 'Dataset'})[name] ?? name;
// A field the open dataset's card describes shows the mark of where its values came from, and the card's details as a tooltip.
const fieldOption = name => {
  const {text, tip} = markedField(state.meta?.registry_card, name, optionTitle(name));
  return Object.assign(new Option(text, name), {title: tip});
};
// The Count by and Split by lists show the chosen field's details too.
const markChosen = () => { for (const id of ['by', 'split']) $(id).title = markedField(state.meta?.registry_card, $(id).value, '').tip; };
const shown = value => value || NO_VALUE;
const share = (count, total) => total ? Math.round(100 * count / total) + '%' : '';
const scoreText = score => String(Number(score.toPrecision(4)));
const scoreOf = record => state.assessments[record.id]?.score ?? null;

function notice(text) {
  $('notice').textContent = text;
  $('notice').classList.remove('hidden');
  $('page').classList.add('hidden');
}

// The records' own assessments with the page's threshold and positive label, or null without any.
function judgeOptions() {
  if (!Object.keys(state.assessments).length) return null;
  const positive = state.names.includes($('positive').value) ? $('positive').value : '';
  const threshold = $('threshold').value === '' ? ($('split').value === SCORE ? null : state.readerThreshold) : $('threshold').valueAsNumber;
  return {name: $('judge').value, assessments: state.assessments, threshold: Number.isFinite(threshold) ? threshold : null,
    positive, negative: state.names.find(name => name !== positive) || ''};
}

function sliceName(slice, judge) {
  if (slice.id === 'all') return 'All records';
  if (slice.label) return 'Labeled ' + judgment(slice.label);
  if (slice.id === 'missed') return 'Labeled ' + judgment(judge.positive) + ', missed by the judge';
  if (slice.id === 'flagged') return 'Labeled ' + (judge.negative ? judgment(judge.negative) : 'another label') + ', flagged by the judge';
  return 'Judge disagrees with the label';
}

function heroText(slice, judge) {
  const records = slice.records.length === 1 ? 'record' : 'records';
  if (slice.id === 'all') return records;
  if (slice.label) return records + ' labeled ' + judgment(slice.label);
  if (slice.id === 'missed') return 'records labeled ' + judgment(judge.positive) + ' that the judge missed';
  if (slice.id === 'flagged') return 'records labeled ' + (judge.negative ? judgment(judge.negative) : 'another label') + ' that the judge flagged';
  return 'labeled records where the judge disagrees with the label';
}

// The values checked under Only records with, and the records they keep: every record when none is checked.
const onlyValues = () => [...$('only-values').querySelectorAll('input:checked')].map(input => input.value);
function onlyWhere() {
  const field = $('only').value, values = onlyValues();
  const where = Object.fromEntries(state.groups.map(([key, value]) => [key, [value]]));
  if (field && values.length) where[field] = Object.hasOwn(where, field) ? where[field].filter(value => values.includes(value)) : values;
  return where;
}
function keptRecords() {
  const where = onlyWhere();
  return Object.keys(where).length ? state.catalog.filter(record => !missedFields(record, where).length) : state.catalog;
}
const valueList = values => values.map(shown).join(' or ');
const onlyText = () => Object.entries(onlyWhere()).map(([field, values]) => ' with ' + fieldTitle(field) + ' ' + valueList(values)).join('');
// Record field values a reader link keeps, as the reader's `where` filter: the Only records with choice and `extra`.
// A field named twice keeps the values in both lists.
function whereParams(params, extra = {}) {
  if (state.meta.scope) params.set('pin', state.meta.collection_id);
  const where = {...onlyWhere()};
  for (const [field, values] of Object.entries(extra)) where[field] = Object.hasOwn(where, field) ? where[field].filter(value => values.includes(value)) : values;
  if (Object.keys(where).length) params.set('where', JSON.stringify(where));
  return params;
}
// The two values of the Compare field a comparison keeps, as a `where` filter: none when not comparing.
function comparedWhere() {
  const field = $('compare').value;
  return field ? {[field]: [...new Set([$('compare-a').value, $('compare-b').value])]} : {};
}

// Drilldowns compare the same records using the effective cutoff, including
// an explicitly absent cutoff when the reader would otherwise apply one.
function judgeParams(judge, params = new URLSearchParams()) {
  if (!judge) return params;
  if (judge.name !== state.defaults.judge) params.set('judge', judge.name);
  if (judge.threshold !== state.readerThreshold) params.set('jt', judge.threshold ?? '');
  if (judge.positive !== state.defaults.positive) params.set('jp', judge.positive);
  if ($('samples').value && $('samples').value !== DEFAULT_COMBINE) params.set('jc', $('samples').value);
  return params;
}
// Reader filters that select a slice's records, or with `population` the set
// they are a share of. A judge slice is a share of the compared records, which
// are the labeled ones the judge gave a verdict other than uncertain, with one
// label unless the slice is every disagreement. `where` adds record field values.
function sliceParams(slice, judge, population = false, where = {}) {
  const params = new URLSearchParams();
  const value = name => String(state.meta.labels?.find(label => label.name === name)?.value ?? '');
  if (slice.label) params.set('label', value(slice.label));
  else if (REVIEW[slice.id]) {
    params.set('review', population ? 'judge-compared' : REVIEW[slice.id]);
    if (population && slice.id === 'missed') params.set('label', value(judge.positive));
    if (population && slice.id === 'flagged' && judge.negative) params.set('label', value(judge.negative));
  }
  return judgeParams(judge, whereParams(params, where));
}

function recordLink(record, judge) {
  const settings = judgeParams(judge, whereParams(new URLSearchParams()));
  return '/' + (settings.size ? '?' + settings : '') + '#' + encodeURIComponent(record.id);
}
// One square that opens its record and describes it on hover.
function unit(entry, color, judge) {
  const node = el('a', 'u');
  node.href = recordLink(entry.record, judge);
  node.setAttribute('aria-label', entry.record.title + (entry.value === null ? '' : ', ' + shown(entry.value)));
  if (entry.value !== null) node.style.background = color(entry.value);
  state.hover.set(node, entry);
  return node;
}

// The supporting text records carry for their value of a field, as `<field>_quote`.
// The quote in the middle of the group by judge score is shown, and the rest open on request.
function quotesFor(records, by, judge) {
  const quoted = records.filter(record => record.quotes?.[by]).sort((a, b) => (scoreOf(a) ?? 0) - (scoreOf(b) ?? 0));
  if (!quoted.length) return null;
  const scored = quoted.some(record => scoreOf(record) !== null);
  const block = record => {
    const title = record.title.length > 80 ? record.title.slice(0, 79).trimEnd() + '…' : record.title;
    const quote = el('blockquote', '', record.quotes[by]), source = el('small'), link = el('a', '', title);
    link.href = recordLink(record, judge);
    source.append(link, scoreOf(record) === null ? '' : ' · judge score ' + scoreText(scoreOf(record)));
    quote.append(source);
    return quote;
  };
  const box = el('div', 'quotes');
  box.append(block(quoted[Math.floor((quoted.length - 1) / 2)]));
  if (quoted.length > 1) {
    const more = el('details');
    more.append(el('summary', '', 'All ' + quoted.length.toLocaleString() + ' quotes' + (scored ? ', lowest judge score first' : '')));
    // Quotes are built when first opened, so a large slice does not slow the page.
    more.addEventListener('toggle', () => { if (more.open && more.children.length === 1) more.append(...quoted.map(block)); });
    box.append(more);
  }
  // The quotes sit under the bar, in the row's own columns.
  const row = el('div', 'value-quotes');
  row.append(el('div'), box);
  return row;
}

// A field with up to MAX_COLORS values keeps one color per value in every
// slice. A longer one colors the most common values in view, and the rest share
// the neutral color, as records without a value do.
function colorsFor(field, values) {
  const all = state.fields.find(entry => entry.name === field)?.values ?? [];
  const order = all.length <= MAX_COLORS ? all : values.slice(0, MAX_COLORS - 1).map(entry => entry.value);
  return value => order.includes(value) ? 'var(--series-' + (order.indexOf(value) + 1) + ')' : 'var(--series-other)';
}

// Calibrate against the full open collection, independently of the slice.
function configureBudget() {
  const judge = judgeOptions();
  const scores = [];
  if (judge?.negative && !state.names.includes('uncertain') && !Object.values(judge.assessments).some(a => a.verdict)) {
    for (const record of state.catalog) {
      const score = scoreOf(record);
      if (labelName(record.label) === judge.negative && score !== null) scores.push(score);
    }
  }
  scores.sort((a, b) => b - a);
  const budget = $('budget');
  $('budget-field').classList.toggle('hidden', !scores.length);
  for (const option of [...budget.options].slice(1)) {
    option.disabled = thresholdForFalseAlarmRate(scores, Number(option.value)) === null;
  }
  if (budget.selectedOptions[0]?.disabled) budget.value = '';
  if (budget.value) $('threshold').value = thresholdForFalseAlarmRate(scores, Number(budget.value));
}

function showErrorSummary(slices, judge, where = {}) {
  const summary = $('error-summary');
  const missed = slices.find(slice => slice.id === 'missed');
  const flagged = slices.find(slice => slice.id === 'flagged');
  // Only records with can keep no record the judge is compared on.
  const visible = Boolean($('budget').value && missed && flagged);
  summary.classList.toggle('hidden', !visible);
  if (!visible) return;
  const link = (slice, title, sort) => {
    const params = sliceParams(slice, judge, false, where);
    params.set('sort', sort);
    const node = el('a', '', slice.records.length + ' ' + title);
    node.href = '/?' + params;
    return node;
  };
  const count = flagged.records.length, total = flagged.population.length;
  summary.replaceChildren(link(missed, 'false negatives', 'judge-asc'), ' · ',
    link(flagged, 'false positives', 'judge-desc'), ' · ' + count + ' of ' + total +
    ' labeled ' + judgment(judge.negative) + ' flagged' + (total ? ' (' + Number((100 * count / total).toPrecision(4)) + '%)' : '') + '.');
}

// The finding breakdown lists the findings on these records alone.
function showFindingsOf(records) {
  state.sliceIds = new Set(records.map(record => record.id));
  state.showFindings();
}

// Nested groups live in the URL so links, reload, and browser Back preserve the analysis.
function groupLink(groups, by, slice) {
  const params = pageParams(groups);
  params.set('by', by);
  params.set('slice', slice);
  return '/breakdown?' + params;
}

function nextGrouping(records, by, groups = state.groups) {
  const candidates = new Set(['dataset', $('split').value, ...state.fields.map(field => field.name)]);
  const available = new Set(state.fields.map(field => field.name));
  for (const field of candidates) {
    if (!available.has(field) || field === by || groups.some(([key]) => key === field)) continue;
    const first = fieldValue(records[0], field);
    if (records.some(record => fieldValue(record, field) !== first)) return field;
  }
  return state.fields.find(field => field.name !== by && !groups.some(([key]) => key === field.name))?.name ?? by;
}

// A link to this page narrowed to `records`, the ones with every field value in `pairs`. A count leads to a
// breakdown of its records, and View trajectories on that page lists them. A field that becomes a group has one
// value left, so Count by moves on to the next field that varies and Split by goes back to Nothing.
function narrowLink(pairs, records, by, slice) {
  const groups = [...state.groups, ...pairs.filter(([field]) => !state.groups.some(([key]) => key === field))];
  const grouped = field => groups.some(([key]) => key === field);
  const params = pageParams(groups);
  params.set('by', grouped(by) && records.length ? nextGrouping(records, by, groups) : by);
  params.set('slice', slice);
  if (grouped($('split').value)) for (const key of ['split', 'view', 'cells', 'nv', 'thin']) params.delete(key);
  return '/breakdown?' + params;
}
// Links from one value of Count by and one of Split by to this page narrowed to the slice's records with both.
function cellLinks(slice, by, split) {
  const cells = new Map(), key = (row, column) => JSON.stringify([row, column]);
  for (const record of slice.records) {
    const cell = key(fieldValue(record, by), fieldValue(record, split));
    if (!cells.has(cell)) cells.set(cell, []);
    cells.get(cell).push(record);
  }
  return (row, column) => narrowLink([[by, row], [split, column]], cells.get(key(row, column)) ?? [], by, slice.id);
}

function render(preferredSlice) {
  state.coverage?.refresh();
  // A field cannot split its own counts, and two compared subsets have no score axis, so Split by goes back to Nothing
  // when Count by takes its field or Compare is on. It does so before the judge is read, whose cutoff depends on Split by.
  const by = $('by').value, comparing = Boolean($('compare').value);
  if ($('split').value === by || comparing && $('split').value === SCORE) $('split').value = '';
  const judge = judgeOptions(), slices = breakdownSlices(keptRecords(), judge);
  // A comparison's error summary counts the records of its two subsets alone.
  const compared = comparedWhere();
  showErrorSummary(comparing ? breakdownSlices(keptRecords().filter(record => !missedFields(record, compared).length), judge) : slices, judge, compared);
  const wanted = preferredSlice ?? $('slice').value, fallback = $('split').value !== SCORE && slices.find(slice => slice.id === 'missed' && slice.records.length) ? 'missed' : 'all';
  $('slice').replaceChildren(...slices.map(slice => new Option(sliceName(slice, judge) + ' (' + slice.records.length.toLocaleString() + ')', slice.id)));
  state.defaults.slice = fallback;
  $('slice').value = slices.some(slice => slice.id === wanted) ? wanted : fallback;
  const slice = slices.find(entry => entry.id === $('slice').value);
  // A comparison shows the findings of its two subsets alone, once it has them.
  if (state.showFindings && !comparing) showFindingsOf(slice.records);
  // Split by does not offer the Count by field.
  for (const option of $('split').options) {
    const field = option.value;
    if (!field) continue;
    // Two subsets are compared in tables, which have no score axis.
    option.disabled = field === by || field === SCORE && comparing;
    // Field groups include the gray comparison records. The score plot uses only the slice.
    const hasValue = field === SCORE ? slice.records.some(record => scoreOf(record) !== null)
      : slice.population.some(record => fieldValue(record, field) !== '');
    const title = field === SCORE ? 'Judge score' : markedField(state.meta?.registry_card, field, optionTitle(field)).text;
    option.textContent = hasValue ? title : title + ' (no values)';
  }
  const split = $('split').value, along = split === SCORE;
  // Two fields can be drawn as squares or as a heatmap; the judge score only as squares.
  $('view-field').classList.toggle('hidden', !split || along || comparing);
  const heat = Boolean(split) && !along && $('view').value === 'heatmap';
  const mix = Boolean(split) && !along && !comparing && $('view').value === 'mix';
  $('mix-panel').classList.toggle('hidden', !mix);
  for (const option of $('hold').options) option.disabled = option.value === by || option.value === split && Boolean(split);
  if ($('hold').selectedOptions[0]?.disabled) $('hold').value = '';
  const cutoff = judge?.threshold;
  $('cutoff-controls').hidden = !along;
  const field = $('threshold-field');
  if (along && field.parentNode !== $('cutoff-controls')) $('cutoff-controls').append(field);
  if (!along && field.parentNode === $('cutoff-controls')) $('positive-field').before(field);
  $('toggle-cutoff').textContent = cutoff == null ? 'Add cutoff' : 'Remove cutoff';
  $('threshold-field').classList.toggle('hidden', along ? cutoff == null && document.activeElement !== $('threshold') : !state.names.length || !Object.values(state.assessments).some(a => !a.verdict));
  $('threshold').placeholder = along ? '' : String(state.readerThreshold ?? '');
  $('compare-panel').classList.toggle('hidden', !comparing);
  for (const id of ['values-panel', 'numbers-panel']) $(id).classList.toggle('hidden', comparing || mix);
  $('view-trajectories').hidden = comparing || !slice.records.length;
  $('view-trajectories').href = '/?' + sliceParams(slice, judge);
  const lastGroup = state.groups.at(-1);
  $('parent-group').hidden = !lastGroup;
  if (lastGroup) $('parent-group').href = groupLink(state.groups.slice(0, -1), lastGroup[0], slice.id);
  if (comparing || mix) {
    for (const id of ['groups-panel', 'heatmap-panel', 'spread-panel', 'fields-panel']) $(id).classList.add('hidden');
    if (mix) {
      $('hero').replaceChildren(el('b', '', slice.records.length.toLocaleString()), el('span', '', heroText(slice, judge) + onlyText()));
      $('judge-note').textContent = '';
      renderMix(slice.records, by, split, $('hold').value, record => recordLink(record, judge));
    } else renderComparison(slice, judge, by, split);
    syncUrl();
    return;
  }
  const counts = breakdownCounts(slice, by, along ? '' : split), color = colorsFor(by, counts.values);
  // Only a judge slice is a share of a larger set.
  const partial = Boolean(REVIEW[slice.id]);

  $('hero').replaceChildren(el('b', '', partial ? counts.total.toLocaleString() + ' of ' + counts.of.toLocaleString() : counts.total.toLocaleString()), el('span', '', heroText(slice, judge) + onlyText()));
  const scored = judge && judge.threshold !== null && Object.values(judge.assessments).some(assessment => !assessment.verdict);
  $('judge-note').textContent = !judge ? '' : Object.keys(judge.assessments).length.toLocaleString() + ' of ' +
    state.catalog.length.toLocaleString() + ' records assessed by ' + (judge.name || 'the judge in the dataset') + '.' +
    ((partial || along) && scored && judge.positive ? ' A score of ' + scoreText(judge.threshold) + ' or more counts as ' + judgment(judge.positive) + '.' : '');

  $('values-title').textContent = 'By ' + fieldTitle(by);
  const quoted = slice.records.some(record => record.quotes?.[by]);
  $('values-sub').textContent = !counts.total ? 'No records in this slice.' : 'Select a group to break it down further.' +
    (quoted ? ' Each quote is the text one record gives for its value.' : '');
  const grouped = state.groups.some(([field]) => field === by);
  const peak = counts.values[0]?.count || 1;
  const members = new Map();
  for (const record of slice.records) {
    const value = fieldValue(record, by);
    if (!members.has(value)) members.set(value, []);
    members.get(value).push(record);
  }
  $('values').replaceChildren(...counts.values.flatMap(entry => {
    const row = el(grouped ? 'div' : 'a', 'value'), name = el('div', 'name'), swatch = el('span', 'sw');
    swatch.style.background = color(entry.value);
    const groupRecords = members.get(entry.value);
    if (!grouped) row.href = groupLink([...state.groups, [by, entry.value]], nextGrouping(groupRecords, by), slice.id);
    name.append(swatch, el('span', 'label', shown(entry.value)));
    const track = el('div', 'track'), bar = el('span', 'bar');
    bar.style.width = 100 * entry.count / peak + '%';
    bar.style.background = color(entry.value);
    track.append(bar);
    const count = el('div', 'count', entry.count.toLocaleString());
    count.append(' ', el('small', '', share(entry.count, counts.total)));
    row.append(name, track, count);
    const quotes = quoted && quotesFor(groupRecords, by, judge);
    return quotes ? [row, quotes] : [row];
  }));

  $('groups-panel').classList.toggle('hidden', !split || heat);
  for (const id of ['heatmap-panel', 'spread-panel', 'fields-panel']) $(id).classList.toggle('hidden', !heat);
  $('axis').classList.toggle('hidden', !along);
  if (along) renderScores(counts, slice, judge, by, color);
  else if (heat) renderHeatmap(slice, by, split);
  else if (split) renderGroups(counts, slice, judge, by, split, color, partial);
  renderNumbers(counts, slice, judge, by, split, partial);
  syncUrl();
  // The field links below carry the page's other choices, so they are drawn once the address has them.
  if (heat) renderDifferences(slice, by, split);
}

// The slice within two values of the Compare field, side by side as tables of Count by within Split by, and their
// difference cell by cell. A count opens its records in the reader.
function renderComparison(slice, judge, by, split) {
  const field = $('compare').value, names = [$('compare-a').value, $('compare-b').value], kept = keptRecords();
  const sides = names.map(name => breakdownSlices(kept.filter(record => fieldValue(record, field) === name), judge)
    .find(entry => entry.id === slice.id) ?? {...slice, records: [], population: []});
  const table = subsetComparison(sides, by, split), sideName = index => fieldTitle(field) + ' ' + shown(names[index]);
  const both = {...slice, records: [...sides[0].records, ...sides[1].records]};
  if (state.showFindings) showFindingsOf(both.records);
  $('hero').replaceChildren(el('b', '', table.totals.map(total => total.toLocaleString()).join(' and ')),
    el('span', '', heroText(both, judge) + onlyText() + ' in ' + sideName(0) + ' and ' + sideName(1)));
  $('judge-note').textContent = !judge ? '' : Object.keys(judge.assessments).length.toLocaleString() + ' of ' +
    state.catalog.length.toLocaleString() + ' records assessed by ' + (judge.name || 'the judge in the dataset') + '.';
  // The records behind a cell: either subset or both, with a value of Count by and of Split by, or any value of either.
  const link = (subsets, row, column) => {
    const where = {[field]: subsets.map(index => names[index])}, narrow = (name, value) => {
      where[name] = Object.hasOwn(where, name) ? where[name].filter(item => item === value) : [value];
    };
    if (column !== null) narrow(by, column);
    if (split && row !== null) narrow(split, row);
    return '/?' + sliceParams(slice, judge, false, where);
  };
  const cell = (row, text, href, className = '') => {
    const td = el('td', className);
    if (href) {
      const anchor = el('a', '', text);
      anchor.href = href;
      td.append(anchor);
    } else td.textContent = text;
    row.append(td);
    return td;
  };
  const head = grid => grid.createTHead().insertRow()
    .append(el('th', '', split ? fieldTitle(split) : ''), ...table.columns.map(column => el('th', '', shown(column))), el('th', '', 'All'));
  const rowName = row => split ? shown(row) : 'Records';
  $('compare-title').textContent = 'By ' + fieldTitle(by) + (split ? ' within each ' + fieldTitle(split) : '') + ', side by side';
  $('compare-sub').textContent = 'Each cell gives its records and their share of the subset. A count opens its records in Trajectories.';
  $('subsets').replaceChildren(...[0, 1].map(index => {
    const box = el('div'), scroll = el('div', 'table-scroll'), grid = el('table'), total = table.totals[index];
    grid.setAttribute('aria-label', sideName(index));
    const counted = (row, count, href) => {
      const td = cell(row, count.toLocaleString(), count ? href : '', count ? '' : 'zero');
      if (count) td.append(' ', el('small', '', share(count, total)));
    };
    head(grid);
    const body = grid.createTBody();
    table.rows.forEach((row, r) => {
      const line = body.insertRow();
      line.append(Object.assign(el('th', '', rowName(row)), {scope: 'row'}));
      table.cells[r].forEach(entry => counted(line, entry.counts[index], link([index], row, entry.column)));
      counted(line, table.rowTotals[index][r], link([index], row, null));
    });
    if (split) {
      const line = body.insertRow();
      line.append(Object.assign(el('th', '', 'All'), {scope: 'row'}));
      table.columns.forEach((column, c) => counted(line, table.columnTotals[index][c], link([index], null, column)));
      counted(line, total, link([index], null, null));
    }
    scroll.append(grid);
    box.append(el('h3', '', sideName(index) + ' · ' + total.toLocaleString() + (total === 1 ? ' record' : ' records')), scroll);
    return box;
  }));

  $('difference-sub').textContent = 'Each cell gives the count in ' + sideName(0) + ', then in ' + sideName(1) +
    ', and how many percentage points the second share is above or below the first. A cell with records in one subset alone is shaded and says which.';
  const only = [0, 1].map(index => table.cells.flat().filter(entry => entry.only === index).length);
  $('only-note').textContent = !table.totals[0] && !table.totals[1] ? 'Neither subset has records in this slice.'
    : !table.totals[0] || !table.totals[1] ? sideName(table.totals[0] ? 1 : 0) + ' has no records in this slice.'
    : !only[0] && !only[1] ? 'Every cell with records has records in both subsets.'
      : [0, 1].filter(index => only[index]).map(index => only[index].toLocaleString() + (only[index] === 1 ? ' cell has' : ' cells have') + ' records only in ' + sideName(index)).join('; ') + '.';
  const grid = $('differences');
  grid.replaceChildren();
  head(grid);
  const body = grid.createTBody();
  const compared = (row, counts, shares, href, onlyIn = null) => {
    if (!counts[0] && !counts[1]) return cell(row, '–', '', 'zero');
    const td = cell(row, counts.map(count => count.toLocaleString()).join(' · '), href, onlyIn === null ? '' : 'only-' + onlyIn);
    if (shares) td.append(el('small', '', points(shares[1] - shares[0])));
    if (onlyIn !== null) td.append(el('em', '', 'Only in ' + sideName(onlyIn)));
    return td;
  };
  const shares = counts => counts.map((count, index) => table.totals[index] ? count / table.totals[index] : 0);
  table.rows.forEach((row, r) => {
    const line = body.insertRow();
    line.append(Object.assign(el('th', '', rowName(row)), {scope: 'row'}));
    for (const entry of table.cells[r]) compared(line, entry.counts, entry.shares, link([0, 1], row, entry.column), entry.only);
    const counts = [table.rowTotals[0][r], table.rowTotals[1][r]];
    compared(line, counts, split ? shares(counts) : null, link([0, 1], row, null));
  });
  if (split) {
    const line = body.insertRow();
    line.append(Object.assign(el('th', '', 'All'), {scope: 'row'}));
    table.columns.forEach((column, c) => {
      const counts = [table.columnTotals[0][c], table.columnTotals[1][c]];
      compared(line, counts, shares(counts), link([0, 1], null, column));
    });
    compared(line, table.totals, null, link([0, 1], null, null));
  }
}
// A change in share, in percentage points to one decimal place.
function points(change) {
  const value = Math.round(change * 1000) / 10;
  return (value > 0 ? '+' : value < 0 ? '−' : '') + Math.abs(value) + ' pts';
}

function renderGroups(counts, slice, judge, by, split, color, partial) {
  const units = counts.of <= MAX_UNITS, largest = Math.max(...counts.groups.map(group => group.records.length), 1);
  $('groups-title').textContent = 'Within each ' + fieldTitle(split);
  $('groups-sub').textContent = (units ? 'One square per record, colored by ' + fieldTitle(by) + '. A square opens its record.' : 'Bar length is the number of records, colored by ' + fieldTitle(by) + '.') +
    (partial ? ' Gray is outside the slice.' : '') + ' A name opens a breakdown of its records.';
  const rowFor = group => {
    const row = el('div', 'group'), name = el('div', 'name'), link = el('a', '', shown(group.value));
    link.href = narrowLink([[split, group.value]], group.records.map(entry => entry.record), by, slice.id);
    name.append(link);
    let marks;
    if (units) {
      marks = el('div', 'units');
      marks.append(...group.records.map(entry => unit(entry, color, judge)));
    } else {
      marks = el('div', 'stack');
      marks.style.width = 100 * group.records.length / largest + '%';
      const runs = [];
      for (const entry of group.records) {
        if (runs.at(-1)?.value === entry.value) runs.at(-1).count++;
        else runs.push({value: entry.value, count: 1});
      }
      for (const run of runs) {
        const segment = el('i');
        segment.style.flex = run.count + ' 0 0';
        if (run.value !== null) segment.style.background = color(run.value);
        segment.title = (run.value === null ? 'Outside the slice' : shown(run.value)) + ': ' + run.count.toLocaleString();
        marks.append(segment);
      }
    }
    const count = el('div', 'count', partial ? group.count.toLocaleString() + ' of ' + group.records.length.toLocaleString() : group.count.toLocaleString());
    if (partial) count.append(' ', el('small', '', share(group.count, group.records.length)));
    row.append(name, marks, count);
    return row;
  };
  const some = counts.groups.filter(group => group.count), none = counts.groups.filter(group => !group.count);
  $('groups').replaceChildren(...some.map(rowFor));
  $('rest').classList.toggle('hidden', !none.length);
  $('rest-summary').textContent = none.length + (none.length === 1 ? ' other value has' : ' other values have') + ' none in the slice (' +
    none.reduce((sum, group) => sum + group.records.length, 0).toLocaleString() + ' records)';
  $('rest-groups').replaceChildren(...none.map(rowFor));
}

// The slice's records counted by both fields: one row per value of Count by and one column per value of Split by.
// A cell opens this page narrowed to its records, the ones in the slice with both values.
function renderHeatmap(slice, by, split) {
  const share = $('cells').value === 'row';
  const all = crossCounts(slice.records, record => fieldValue(record, by), record => fieldValue(record, split));
  // Leaving out the records without a value makes a row's shares add up over the records that have both fields.
  const valued = all.filter(([row, column]) => row !== '' && column !== ''), out = $('missing').value === 'out';
  const left = out ? slice.records.length - valued.reduce((sum, cell) => sum + cell[2], 0) : 0;
  const view = heatmapView(heatmapGrid(out ? valued : all), {share, thin: thinBelow()}), cellLink = cellLinks(slice, by, split);
  $('heatmap-title').textContent = 'By ' + fieldTitle(by) + ' and ' + fieldTitle(split);
  $('heatmap-sub').textContent = (!view.total ? (left ? 'No records in this slice have both fields.' : 'No records in this slice.')
    : 'Each cell counts the records in the slice with one value of ' + fieldTitle(by) +
      ' and one of ' + fieldTitle(split) + (share ? ', as a share of its row' : '') + '. A cell opens a breakdown of its records.') +
    (left ? ' ' + left.toLocaleString() + (left === 1 ? ' record that lacks one of the two fields is' : ' records that lack one of the two fields are') + ' left out.' : '');
  $('heatmap').replaceChildren(...view.total ? [heatmapElement(view, {rowField: fieldTitle(by), columnField: fieldTitle(split),
    href: cell => cellLink(cell.row, cell.column)})] : []);
}
const thinBelow = () => Math.max(1, Math.round($('thin').valueAsNumber) || THIN);

// How many rows a sentence names before it counts the rest, how many rows a long table starts with, and how many
// pairs of rows the table of fields gives a column each.
const NAMED_ROWS = 6, TOP_ROWS = 10, PAIR_COLUMNS = 6;
const percentOf = fraction => Math.round(100 * fraction) + '%';
const shareOf = fraction => !fraction ? 'none' : fraction < 0.01 ? '<1%' : percentOf(fraction);
// The gap between two shares, in percentage points.
const pointsApart = gap => !gap ? '0 pts' : gap < 0.005 ? '<1 pt' : Math.round(100 * gap) + (Math.round(100 * gap) === 1 ? ' pt' : ' pts');
// The first rows as one sentence part each, and a count of the rest.
function named(rows, text) {
  const parts = rows.slice(0, NAMED_ROWS).map(text), rest = rows.length - parts.length;
  return parts.join(', ') + (rest ? ', and ' + rest.toLocaleString() + (rest === 1 ? ' more row' : ' more rows') : '');
}
// A long table shows its first rows, and the button under it shows the rest.
function capRows(table, button, more) {
  const rows = [...table.tBodies[0].rows], open = state.expanded.has(button.id);
  rows.forEach((row, index) => row.classList.toggle('hidden', !open && index >= TOP_ROWS));
  button.classList.toggle('hidden', rows.length <= TOP_ROWS);
  button.textContent = open ? 'Show the first ' + TOP_ROWS : more;
  button.setAttribute('aria-expanded', String(open));
  button.onclick = () => {
    if (open) state.expanded.delete(button.id);
    else state.expanded.add(button.id);
    capRows(table, button, more);
  };
}
function tableHead(table, titles) {
  table.replaceChildren();
  table.createTHead().insertRow().append(...titles.map(title => el('th', '', title)));
  return table.createTBody();
}
// A difference between two rows, marked when either has too few records for its shares to say much.
function differenceCell(table, pair, thin) {
  if (!pair) return el('td', 'zero', '–');
  const few = Math.min(table.rows[pair.a].total, table.rows[pair.b].total) < thin;
  return el('td', few ? 'few' : '', percentOf(pair.distance) + (few ? ' (few)' : ''));
}

// Under the heatmap: how far apart its rows are in their mix of Split by values, which values differ most, and the
// same difference for every other field. Rows are the Count by values, as in the heatmap.
function renderDifferences(slice, by, split) {
  const thin = thinBelow(), rowOf = record => fieldValue(record, by), cellLink = cellLinks(slice, by, split);
  const table = rowDifferences(crossCounts(slice.records, rowOf, record => fieldValue(record, split)));
  const name = index => shown(table.rows[index].value), pairName = pair => name(pair.a) + ' and ' + name(pair.b);
  const fewNote = ' (few) marks a difference where one of the two has fewer than ' + thin.toLocaleString() + ' such records, the number under Thin below.';
  $('spread-title').textContent = 'How the mix of ' + fieldTitle(split) + ' differs between ' + fieldTitle(by) + ' values';
  $('spread-body').classList.toggle('hidden', !table.pairs.length);
  $('spread-sub').textContent = !table.pairs.length ? 'Fewer than two ' + fieldTitle(by) + ' values have records with a ' + fieldTitle(split) + ' in this slice, so there is nothing to compare.'
    : 'A difference is the share of one row\'s records that would need another ' + fieldTitle(split) +
      ' for the two rows to have the same mix. 0% is the same mix, and 100% is no value in common. Only records with a value of both fields count.' + fewNote;
  renderFieldDifferences(slice, by, split, thin, fewNote);
  if (!table.pairs.length) return;

  const pairs = tableHead($('spread-pairs'), [fieldTitle(by) + ' values', 'Records with a ' + fieldTitle(split), 'Difference']);
  for (const pair of [...table.pairs].sort((a, b) => b.distance - a.distance)) {
    const line = pairs.insertRow();
    line.append(Object.assign(el('th', '', pairName(pair)), {scope: 'row'}),
      el('td', '', table.rows[pair.a].total.toLocaleString() + ' and ' + table.rows[pair.b].total.toLocaleString()), differenceCell(table, pair, thin));
  }
  capRows($('spread-pairs'), $('spread-pairs-more'), 'Show all ' + table.pairs.length.toLocaleString() + ' pairs');
  const lacking = table.rows.filter(row => row.without);
  $('spread-left').textContent = !lacking.length ? '' : 'Left out for having no ' + fieldTitle(split) + ': ' +
    named(lacking, row => row.without.toLocaleString() + ' of ' + (row.total + row.without).toLocaleString() + ' in ' + shown(row.value)) + '.';

  // One column per row while they fit, and otherwise the rows with the highest and the lowest share.
  const compared = table.rows.flatMap((row, index) => row.total ? [index] : []), wide = compared.length > NAMED_ROWS;
  $('spread-values-title').textContent = 'The ' + fieldTitle(split) + ' values that differ most';
  $('spread-values-sub').textContent = 'Each value\'s share of each row\'s records, with the largest gap between two rows first. A share opens a breakdown of its records.';
  const values = tableHead($('spread-values'), [fieldTitle(split), 'Largest gap', ...(wide ? ['Highest share', 'Lowest share'] : compared.map(name))]);
  const shareCell = (column, index, withName) => {
    const td = el('td', column.counts[index] ? '' : 'zero'), text = (withName ? name(index) + ' ' : '') + shareOf(column.shares[index]);
    if (!column.counts[index]) td.textContent = text;
    else td.append(Object.assign(el('a', '', text), {href: cellLink(table.rows[index].value, column.value)}));
    return td;
  };
  for (const column of table.columns) {
    const line = values.insertRow(), byShare = [...compared].sort((a, b) => column.shares[b] - column.shares[a]);
    line.append(Object.assign(el('th', '', shown(column.value)), {scope: 'row'}), el('td', '', pointsApart(column.gap)),
      ...(wide ? [shareCell(column, byShare[0], true), shareCell(column, byShare.at(-1), true)] : compared.map(index => shareCell(column, index, false))));
  }
  capRows($('spread-values'), $('spread-values-more'), 'Show all ' + table.columns.length.toLocaleString() + ' values');
  const gaps = table.rows.filter(row => row.missing);
  $('spread-missing').textContent = !gaps.length ? 'Every row has records with every ' + fieldTitle(split) + ' value.'
    : fieldTitle(split) + ' values with no records: ' + named(gaps, row => row.missing.toLocaleString() + ' of ' + table.columns.length.toLocaleString() + ' in ' + shown(row.value)) + '.';
}

// Every other field's difference between the same rows, the fields that differ most first. A field's name shows it
// in the heatmap and the tables above.
function renderFieldDifferences(slice, by, split, thin, fewNote) {
  const rowOf = record => fieldValue(record, by);
  const fields = state.fields.filter(field => field.name !== by)
    .map(field => ({name: field.name, table: rowDifferences(crossCounts(slice.records, rowOf, record => fieldValue(record, field.name)))}))
    .sort((a, b) => (b.table.largest?.distance ?? -1) - (a.table.largest?.distance ?? -1));
  // The rows are the Count by values with records in the slice, in the same order for every field.
  const rows = fields[0]?.table.rows ?? [], name = index => shown(rows[index].value);
  const all = rows.flatMap((_, a) => rows.slice(a + 1).map((_, offset) => ({a, b: a + 1 + offset}))), each = all.length <= PAIR_COLUMNS;
  $('fields-title').textContent = 'How every field differs between ' + fieldTitle(by) + ' values';
  $('fields-sub').textContent = 'The same difference for each field, with the fields that differ most first. A field\'s name shows it in the heatmap and the tables above.' + fewNote;
  const body = tableHead($('field-spread'), ['Field', 'Values', 'Records with a value',
    ...(each ? all.map(pair => name(pair.a) + ' and ' + name(pair.b)) : ['Rows that differ most', 'Difference'])]);
  for (const {name: field, table} of fields) {
    const line = body.insertRow(), head = Object.assign(el('th'), {scope: 'row'}), link = el('a', '', markedField(state.meta?.registry_card, field, optionTitle(field)).text);
    const params = new URLSearchParams(location.search);
    params.set('split', field);
    link.href = location.pathname + '?' + params;
    if (field === split) head.setAttribute('aria-current', 'true');
    link.addEventListener('click', event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      $('split').value = field;
      markChosen();
      render();
      $('heatmap-panel').scrollIntoView({block: 'start'});
      $('spread-title').focus({preventScroll: true});
    });
    head.append(link);
    const found = pair => table.pairs.find(entry => entry.a === pair.a && entry.b === pair.b);
    line.append(head, el('td', '', table.columns.length.toLocaleString()), el('td', '', table.rows.reduce((sum, row) => sum + row.total, 0).toLocaleString()),
      ...(each ? all.map(pair => differenceCell(table, found(pair), thin))
        : [el('td', table.largest ? '' : 'zero', table.largest ? name(table.largest.a) + ' and ' + name(table.largest.b) : '–'), differenceCell(table, table.largest, thin)]));
  }
}

// The slice's scored records with each value of `by`, and how many sit on each side of the threshold.
function scoreRows(counts, slice, judge, by) {
  const threshold = judge?.threshold ?? null;
  return counts.values.map(({value, count}) => {
    const entries = slice.records.filter(record => scoreOf(record) !== null && fieldValue(record, by) === value)
      .map(record => ({record, value, score: scoreOf(record)}));
    const below = threshold === null ? 0 : entries.filter(entry => entry.score < threshold).length;
    return {value, count, entries, below, above: entries.length - below};
  });
}

// One row per value: a dot histogram of its records along the judge's score, with a line at the threshold.
function renderScores(counts, slice, judge, by, color) {
  const {low, high} = state.range, threshold = judge?.threshold ?? null, rows = scoreRows(counts, slice, judge, by);
  const layout = {low, high, threshold, bins: SCORE_BINS}, columnsOf = entries => scoreColumns(entries, layout);
  const tallest = Math.max(1, ...rows.flatMap(row => columnsOf(row.entries).map(column => column.entries.length)));
  const units = tallest <= MAX_COLUMN, span = columnsOf([]), width = span.length * COLUMN_PITCH;
  const x = score => Math.max(0, Math.min(width, (score - span[0].from) / (high - low) * SCORE_BINS * COLUMN_PITCH));
  const marked = threshold !== null && threshold >= low && threshold <= high;
  $('groups-title').textContent = 'Along the judge score';
  $('groups-sub').textContent = (units ? 'One square per record at its judge score. A square opens its record.' : 'Bar height is the number of records at that judge score.') +
    (threshold === null ? '' : ' ' + ($('budget').value ? 'False-alarm rate cutoff' : threshold === state.evaluationCutoff ? 'Evaluation cutoff' : 'Custom cutoff') + ' at ' + scoreText(threshold) + (marked ? '. Drag the line to adjust it.' : ' (outside the score range).'));
  $('groups').replaceChildren(...rows.map(row => {
    const line = el('div', 'group score'), name = el('div', 'name'), plot = el('div', 'scores'), swatch = el('span', 'sw');
    swatch.style.background = color(row.value);
    name.append(swatch, shown(row.value));
    plot.style.width = width + 'px';
    plot.style.left = -x(low) + 'px';
    for (const column of columnsOf(row.entries)) {
      const stack = el('div', 'column');
      if (units) stack.append(...column.entries.map(entry => unit(entry, color, judge)));
      else if (column.entries.length) {
        const bar = el('i');
        bar.style.height = Math.max(2, 80 * column.entries.length / tallest) + 'px';
        bar.style.background = color(row.value);
        bar.title = column.entries.length.toLocaleString() + ' from ' + scoreText(column.from);
        stack.append(bar);
      }
      plot.append(stack);
    }
    if (marked) {
      const mark = el('span', 'threshold');
      mark.style.left = x(threshold) - 2 + 'px';
      mark.addEventListener('pointerdown', event => startDrag(event, threshold, high - low));
      plot.append(mark);
    }
    const count = el('div', 'count');
    if (threshold !== null) count.append(row.below.toLocaleString() + ' below', el('br'), row.above.toLocaleString() + ' at or above');
    else count.textContent = row.entries.length.toLocaleString();
    line.append(name, plot, count);
    return line;
  }));
  const ticks = el('div', 'ticks');
  ticks.style.left = -x(low) + 'px';
  ticks.style.width = width + 'px';
  for (const score of [low, ...(marked && threshold > low && threshold < high ? [threshold] : []), high]) {
    const tick = el('span', '', scoreText(score));
    tick.style.left = x(score) + 'px';
    ticks.append(tick);
  }
  $('axis').replaceChildren(el('div'), ticks, el('div'));
  $('rest').classList.add('hidden');
}

// Capture on the panel because rendering replaces the row under the pointer.
function startDrag(event, start, span) {
  if (event.button !== 0) return;
  event.preventDefault();
  const panel = $('groups-panel'), id = event.pointerId, origin = event.clientX;
  panel.setPointerCapture(id);
  function move(e) {
    if (e.pointerId !== id) return;
    const value = start + (e.clientX - origin) / (SCORE_BINS * COLUMN_PITCH) * span;
    $('budget').value = '';
    $('threshold').value = Math.min(state.range.high, Math.max(state.range.low, value));
    render();
  }
  function finish(e) {
    if (e.pointerId !== id) return;
    panel.removeEventListener('pointermove', move);
    panel.removeEventListener('lostpointercapture', finish);
  }
  panel.addEventListener('pointermove', move);
  panel.addEventListener('lostpointercapture', finish);
}

function renderNumbers(counts, slice, judge, by, split, partial) {
  const table = $('numbers'), cell = (row, tag, text) => row.appendChild(el(tag, '', String(text)));
  table.replaceChildren();
  const head = table.createTHead().insertRow(), body = table.createTBody();
  if (split === SCORE) {
    const threshold = judge?.threshold ?? null, marked = threshold !== null;
    for (const text of [fieldTitle(by), ...(marked ? ['Below ' + scoreText(threshold), scoreText(threshold) + ' or more'] : []), 'With a score', 'Records']) cell(head, 'th', text);
    for (const row of scoreRows(counts, slice, judge, by)) {
      const line = body.insertRow();
      cell(line, 'th', shown(row.value)).scope = 'row';
      if (marked) { cell(line, 'td', row.below); cell(line, 'td', row.above); }
      cell(line, 'td', row.entries.length);
      cell(line, 'td', row.count);
    }
    return;
  }
  cell(head, 'th', split ? fieldTitle(split) : '');
  for (const entry of counts.values) cell(head, 'th', shown(entry.value));
  cell(head, 'th', partial ? 'In the slice' : 'Records');
  if (partial) cell(head, 'th', 'Of');
  for (const group of split ? counts.groups : []) {
    const row = body.insertRow();
    cell(row, 'th', shown(group.value)).scope = 'row';
    for (const entry of counts.values) cell(row, 'td', group.records.filter(item => item.value === entry.value).length);
    cell(row, 'td', group.count);
    if (partial) cell(row, 'td', group.records.length);
  }
  const total = body.insertRow();
  cell(total, 'th', split ? 'All' : 'Records').scope = 'row';
  for (const entry of counts.values) cell(total, 'td', entry.count);
  cell(total, 'td', counts.total);
  if (partial) cell(total, 'td', counts.of);
}

// The address keeps every choice that differs from its default, so a view can be shared as a link.
const URL_FIELDS = {judge: 'judge', jc: 'samples', slice: 'slice', by: 'by', split: 'split', view: 'view', hold: 'hold', cells: 'cells', nv: 'missing', thin: 'thin', jt: 'threshold', jp: 'positive', fpr: 'budget'};
function pageParams(groups = state.groups) {
  const params = new URLSearchParams();
  if (state.meta.scope) params.set('pin', state.meta.collection_id);
  for (const [key, id] of Object.entries(URL_FIELDS)) {
    if ($(id).value !== (state.defaults[id] ?? '')) params.set(key, $(id).value);
  }
  // The Only records with values repeat as `in`, and a comparison names its field and both values.
  if ($('only').value) {
    params.set('only', $('only').value);
    for (const value of onlyValues()) params.append('in', value);
  }
  if ($('compare').value) {
    params.set('compare', $('compare').value);
    params.set('ca', $('compare-a').value);
    params.set('cb', $('compare-b').value);
  }
  for (const [field, value] of groups) {
    params.append('group', field);
    params.append('member', value);
  }
  state.writeFindingParams?.(params);
  state.coverage?.writeParams(params);
  return params;
}
function syncUrl() {
  const params = pageParams();
  history.replaceState(null, '', location.pathname + (params.size ? '?' + params : ''));
}
function restoreUrl() {
  const params = new URLSearchParams(location.search);
  for (const [key, id] of Object.entries(URL_FIELDS)) {
    if (!params.has(key)) continue;
    const control = $(id), value = params.get(key);
    // The slice list is filled on render, so a requested slice waits there as an option.
    if (id === 'slice') control.replaceChildren(new Option(value, value));
    if (control.tagName !== 'SELECT' || [...control.options].some(option => option.value === value)) control.value = value;
  }
}

function restoreSubsets() {
  const params = new URLSearchParams(location.search), offered = (id, value) => [...$(id).options].some(option => option.value === value);
  if (offered('only', params.get('only'))) $('only').value = params.get('only');
  fillOnlyValues(params.getAll('in'));
  if (offered('compare', params.get('compare'))) $('compare').value = params.get('compare');
  fillCompareValues(params.get('ca'), params.get('cb'));
}

// Every value of a field in the open collection, with how many records have it; '' when some records lack it.
function valueCounts(field) {
  const counts = new Map();
  for (const record of state.catalog) {
    const value = fieldValue(record, field);
    counts.set(value, (counts.get(value) || 0) + 1);
  }
  const values = state.fields.find(entry => entry.name === field)?.values ?? [];
  return [...values, ...(counts.has('') ? [''] : [])].map(value => ({value, count: counts.get(value) || 0}));
}
function fillOnlyValues(selected = []) {
  const field = $('only').value;
  $('only-field').classList.toggle('hidden', !field);
  $('only-values').replaceChildren(...(field ? valueCounts(field) : []).map(({value, count}) => {
    const label = el('label'), box = el('input');
    box.type = 'checkbox';
    box.value = value;
    box.checked = selected.includes(value);
    label.append(box, shown(value) + ' (' + count.toLocaleString() + ')');
    return label;
  }));
  summarizeOnly();
}
function summarizeOnly() {
  const values = onlyValues();
  $('only-summary').textContent = !values.length ? 'Any value' : values.length <= 2 ? values.map(shown).join(', ') : values.length + ' values';
}
// The two values of the Compare field: the first two the field has, unless chosen.
function fillCompareValues(first = null, second = null) {
  const field = $('compare').value;
  for (const id of ['compare-a-field', 'compare-b-field']) $(id).classList.toggle('hidden', !field);
  if (!field) return;
  const values = valueCounts(field), names = values.map(entry => entry.value);
  for (const id of ['compare-a', 'compare-b']) $(id).replaceChildren(...values.map(({value, count}) => new Option(shown(value) + ' (' + count.toLocaleString() + ')', value)));
  $('compare-a').value = names.includes(first) ? first : names[0];
  $('compare-b').value = names.includes(second) ? second : names.find(name => name !== $('compare-a').value) ?? names[0];
}

function showTip(event) {
  const entry = state.hover.get(event.target), tip = $('tip');
  if (!entry) return;
  const record = entry.record, assessment = state.assessments[record.id], label = labelName(record.label);
  const judge = assessment && [assessment.verdict && judgment(assessment.verdict), assessment.score !== null && 'score ' + scoreText(assessment.score)].filter(Boolean).join(' · ');
  tip.replaceChildren(el('b', '', record.title), el('span', '', entry.value === null ? 'Outside the slice' : fieldTitle($('by').value) + ': ' + shown(entry.value)),
    ...(label ? [el('span', '', 'Labeled ' + judgment(label))] : []), ...(judge ? [el('span', '', 'Judge: ' + judge)] : []));
  tip.classList.remove('hidden');
  const box = event.target.getBoundingClientRect();
  tip.style.left = Math.max(8, Math.min(box.left, innerWidth - tip.offsetWidth - 8)) + 'px';
  tip.style.top = (box.bottom + 8 + tip.offsetHeight > innerHeight ? box.top - tip.offsetHeight - 8 : box.bottom + 8) + 'px';
}
const hideTip = () => $('tip').classList.add('hidden');

function selectJudge() {
  const chosen = state.judges.find(judge => judge.name === $('judge').value);
  // The judge's sampled scores combine into one score per record, as the reader combines them.
  state.assessments = (chosen && $('samples').value ? combineJudge(chosen, $('samples').value) : chosen)?.assessments ?? {};
  const threshold = !$('budget').value && $('threshold').value !== (state.defaults.threshold ?? '') ? $('threshold').value : null;
  const positive = $('positive').value;
  const names = (state.meta.labels ?? []).map(label => label.name), some = Object.values(state.assessments);
  // The score axis spans every scored record, so it stays put when the slice changes.
  const scores = some.map(assessment => assessment.score).filter(score => score !== null);
  const low = scores.reduce((least, score) => Math.min(least, score), Infinity), high = scores.reduce((most, score) => Math.max(most, score), -Infinity);
  state.range = low < high ? {low, high} : null;
  state.names = names.length === 2 && some.length ? names : [];
  $('positive').replaceChildren(...state.names.map(name => new Option(judgment(name), name)));
  $('positive').value = state.defaults.positive = positiveLabel(state.names, state.meta);
  state.evaluationCutoff = evaluationThreshold(state.assessments);
  state.readerThreshold = state.evaluationCutoff ?? defaultThreshold(state.assessments);
  $('threshold').value = state.defaults.threshold = String(state.evaluationCutoff ?? '');
  $('positive-field').classList.toggle('hidden', !state.names.length);
  $('threshold-field').classList.toggle('hidden', !state.names.length || !some.some(assessment => !assessment.verdict));
  const options = () => state.fields.map(field => fieldOption(field.name));
  const split = $('split').value;
  $('split').replaceChildren(new Option('Nothing', ''), ...(state.range ? [new Option('Judge score', SCORE)] : []), ...options());
  if ([...$('split').options].some(option => option.value === split)) $('split').value = split;
  if (threshold !== null) $('threshold').value = threshold;
  if (state.names.includes(positive)) $('positive').value = positive;
}

async function setupFindingBreakdown() {
  const panel = $('finding-breakdown');
  let layers;
  try {
    const saved = localStorage.getItem(layerStorageKey(state.meta.revision));
    if (!saved) return;
    const whole = state.meta.scope?.investigation ? (await (await fetch(window.loupePath('/api/records?whole=1'))).json()).records : state.catalog;
    const selected = new Set(state.catalog.map(record => record.id));
    layers = parseLayers(JSON.parse(saved), state.meta.revision, whole).filter(layer => layer.review_fields?.length)
      .map(layer => ({...layer, annotations: layer.annotations.filter(item => selected.has(item.trajectory_id))}));
  } catch {
    panel.hidden = false;
    panel.textContent = 'Saved finding layers could not be read. Open Trajectories to recover them.';
    return;
  }
  if (!layers.length) return;
  panel.hidden = false;
  const titles = new Map(state.catalog.map(record => [record.id, record.title]));
  const layerSelect = $('finding-layer'), filter = $('finding-field'), value = $('finding-value'), group = $('finding-group');
  layerSelect.replaceChildren(...layers.map(layer => new Option(layer.name, layer.id)));
  let layer, dimensions;
  function configureLayer() {
    layer = layers.find(item => item.id === layerSelect.value);
    const reviewers = new Set(layer.annotations.flatMap(item => Object.keys(item.reviewer_values || {})));
    dimensions = [null, ...reviewers].flatMap(name => layer.review_fields.map(field => ({
      field, name, label: (name === null ? 'Supplied' : 'Reviewer ' + name) + ' · ' + field.label
    })));
    const options = () => dimensions.map((dim, index) => new Option(dim.label, String(index)));
    filter.replaceChildren(new Option('All findings', ''), ...options());
    group.replaceChildren(...options());
    configureValues();
  }
  function configureValues() {
    value.disabled = filter.value === '';
    const options = value.disabled ? [] : dimensions[filter.value].field.options;
    value.replaceChildren(...options.map(option => new Option(option, option)), new Option('Unanswered', ''));
  }
  function read(item, {name, field}) {
    return findingFieldValue(item, field.id, name);
  }
  function show() {
    const groups = new Map();
    for (const item of layer.annotations) {
      if (state.sliceIds && !state.sliceIds.has(item.trajectory_id)) continue;
      if (filter.value && read(item, dimensions[filter.value]) !== value.value) continue;
      const key = read(item, dimensions[group.value]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    const list = $('finding-groups');
    list.replaceChildren();
    if (!groups.size) list.textContent = 'No matching findings.';
    for (const [key, items] of groups) {
      const details = el('details');
      details.append(el('summary', '', (key || 'Unanswered') + ' (' + items.length + ')'));
      const links = el('ul');
      for (const item of items) {
        const link = el('a', '', titles.get(item.trajectory_id) + ' · ' + item.id);
        // The link keeps the Only records with values and a comparison's two subsets, so the reader's list stays within them.
        link.href = '/?' + whereParams(new URLSearchParams({layer: layer.id, annotation: item.id}), comparedWhere()) + '#' + encodeURIComponent(item.trajectory_id);
        const row = el('li');
        row.append(link);
        links.append(row);
      }
      details.append(links);
      list.append(details);
    }
  }
  const params = new URLSearchParams(location.search);
  const dimensionKey = dim => JSON.stringify([dim.name, dim.field.id]);
  if (layers.some(layer => layer.id === params.get('layer'))) layerSelect.value = params.get('layer');
  configureLayer();
  function restoreDimension(select, key) {
    const index = dimensions.findIndex(dim => dimensionKey(dim) === params.get(key));
    if (index >= 0) select.value = String(index);
  }
  restoreDimension(filter, 'filterFinding');
  configureValues();
  if ([...value.options].some(option => option.value === params.get('answer'))) value.value = params.get('answer');
  restoreDimension(group, 'groupFinding');
  state.writeFindingParams = params => {
    if (layer !== layers[0] || filter.value || group.selectedIndex > 0) params.set('layer', layer.id);
    if (filter.value) {
      params.set('filterFinding', dimensionKey(dimensions[filter.value]));
      params.set('answer', value.value);
    }
    if (group.selectedIndex > 0) params.set('groupFinding', dimensionKey(dimensions[group.value]));
  };
  function update() { show(); syncUrl(); }
  layerSelect.onchange = () => { configureLayer(); update(); };
  filter.onchange = () => { configureValues(); update(); };
  group.onchange = value.onchange = update;
  state.showFindings = show;
  show();
}

async function start() {
  let hidden = false;
  try { hidden = localStorage.getItem('loupe-hide-labels') === 'true'; } catch { /* Labels are shown without storage. */ }
  if (hidden) return notice('Dataset labels are hidden in Trajectories, and this page would show them. Turn off Hide dataset labels in Trajectories to see the breakdown.');
  let meta, data;
  try {
    // Only this page shows supporting quotes, so it asks for them and the reader's requests stay small.
    [meta, data] = await Promise.all(['/api/meta', '/api/records?quotes=1'].map(async path => {
      const response = await fetch(window.loupePath(path));
      if (!response.ok) throw Error(path);
      return response.json();
    }));
  } catch { return notice('Loupe could not load the open collection.'); }
  state.meta = meta;
  nameLabels(meta.labels);
  state.catalog = data.records;
  state.fields = groupingFields(state.catalog);
  const address = new URLSearchParams(location.search), members = address.getAll('member');
  address.getAll('group').forEach((field, index) => {
    if (members[index] !== undefined && state.fields.some(item => item.name === field) && !state.groups.some(([key]) => key === field)) {
      state.groups.push([field, members[index]]);
    }
  });
  if (!state.catalog.length) return notice('No dataset is open. Open one in Trajectories first.');
  $('dataset-source').textContent = `Breakdown of dataset · ${data.title} · ${data.total.toLocaleString()} records`;
  $('dataset-source').hidden = false;
  await setupFindingBreakdown();
  if (!state.fields.length) return notice('These records have no field to count by. Any short top-level field on a record becomes a choice here once at least two records share a value.');

  $('error-summary').before($('finding-breakdown'));
  state.judges = datasetJudges(state.catalog);
  $('judge').replaceChildren(...state.judges.map(judge => new Option(judge.name || 'Judge field', judge.name)));
  $('judge-field').classList.toggle('hidden', state.judges.length < 2);
  state.defaults.judge = $('judge').value;
  const requested = new URLSearchParams(location.search).get('judge');
  if (state.judges.some(judge => judge.name === requested)) $('judge').value = requested;
  const {most, recorded} = sampleShape(state.judges);
  const combines = most ? [DEFAULT_COMBINE, 'median', ...Array.from({length: most}, (_, i) => String(i + 1)), ...(recorded ? ['score'] : [])] : [];
  $('samples').replaceChildren(...combines.map(combine => new Option(combineName(combine), combine)));
  $('samples-field').classList.toggle('hidden', !most);
  state.defaults.samples = $('samples').value;
  const combine = new URLSearchParams(location.search).get('jc');
  if (combines.includes(combine)) $('samples').value = combine;
  $('by').replaceChildren(...state.fields.map(field => fieldOption(field.name)));
  $('only').replaceChildren(new Option('Any field', ''), ...state.fields.map(field => fieldOption(field.name)));
  $('compare').replaceChildren(new Option('Nothing', ''), ...state.fields.map(field => fieldOption(field.name)));
  state.defaults.by = state.fields[0].name;
  state.defaults.thin = String(THIN);
  $('hold').replaceChildren(new Option('Nothing', ''), ...state.fields.map(field => fieldOption(field.name)));
  selectJudge();
  state.coverage = setupSplitCoverage(state.fields, state.catalog, judgeOptions,
    (record, judge) => '/?' + judgeParams(judge) + '#' + encodeURIComponent(record.id), syncUrl);
  restoreUrl();
  restoreSubsets();
  markChosen();
  // A change to any control can change the chosen fields, as a new judge can reset Split by.
  document.addEventListener('change', markChosen);
  configureBudget();
  for (const id of Object.values(URL_FIELDS)) {
    $(id).addEventListener(['threshold', 'thin'].includes(id) ? 'input' : 'change', () => {
      if (id === 'judge' || id === 'samples') selectJudge();
      if (id === 'threshold') $('budget').value = '';
      if (['judge', 'samples', 'positive', 'budget'].includes(id)) configureBudget();
      const selectedBudget = id === 'budget' && $('budget').value;
      render(selectedBudget ? 'missed' : undefined);
    });
  }
  $('only').addEventListener('change', () => { fillOnlyValues(); render(); });
  $('only-values').addEventListener('change', () => { summarizeOnly(); render(); });
  // The list of values closes on a click elsewhere or on Escape, as a menu does.
  document.addEventListener('click', event => { if (!$('only-pick').contains(event.target)) $('only-pick').open = false; });
  $('only-pick').addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !$('only-pick').open) return;
    $('only-pick').open = false;
    $('only-summary').focus();
  });
  $('compare').addEventListener('change', () => { fillCompareValues(); render(); });
  for (const id of ['compare-a', 'compare-b']) $(id).addEventListener('change', () => render());
  $('toggle-cutoff').addEventListener('click', () => {
    $('budget').value = '';
    const adding = $('threshold').value === '';
    $('threshold').value = adding ? state.range.low / 2 + state.range.high / 2 : '';
    render();
    if (adding) $('threshold').focus();
  });
  for (const type of ['mouseover', 'focusin']) $('groups-panel').addEventListener(type, showTip);
  for (const type of ['mouseout', 'focusout']) $('groups-panel').addEventListener(type, hideTip);
  heatmapTips($('heatmap'), $('tip'));
  $('notice').classList.add('hidden');
  $('page').classList.remove('hidden');
  render();
}

start();
