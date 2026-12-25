// The dataset table's columns: what each cell shows, the axes that a column's marks share, and the filter that a
// click on a field's value writes.
import {checkStatus, compact, countPrint, counted, dropText, esc, fieldsOf, finite, hfRepo, labelShares, leftOut, logAxis, parseFilter,
  percent, range, readable, sameTerm, shortRevision, size, stat, staleness, tally, tenth, toggleTerm, twinIndex, valuesOf, whole} from './catalog-model.mjs';
import {SOURCES, cardAxes, sourceCounts, sourceOf} from './card-fields.mjs';
import {$, datasetHref, render, state} from './catalog-state.mjs';
export function locationCell(entry) {
  const kind = '<span class="kind ' + esc(entry.kind) + '">' + esc(entry.kind === 'hf' ? 'HF' : entry.kind) + '</span>';
  if (entry.kind === 'hf') {
    const url = 'https://huggingface.co/datasets/' + hfRepo(entry.location) + (entry.revision ? '/tree/' + encodeURIComponent(entry.revision) : '');
    return kind + '<a href="' + esc(url) + '" target="_blank" rel="noreferrer">' + esc(hfRepo(entry.location)) + '</a>' +
      (entry.split ? '<div class="sub">split ' + esc(entry.split) + '</div>' : '');
  }
  if (entry.kind === 'github') {
    return kind + '<a href="' + esc(entry.location) + '" target="_blank" rel="noreferrer">' + esc(entry.location.replace(/^https?:\/\/(www\.)?github\.com\//i, '')) + '</a>';
  }
  if (entry.kind === 'link') {
    return kind + (/^https?:\/\//i.test(entry.location) ? '<a href="' + esc(entry.location) + '" target="_blank" rel="noreferrer">' + esc(entry.location) + '</a>' : '<span class="mono">' + esc(entry.location) + '</span>');
  }
  return kind + '<span class="mono">' + esc(entry.location) + '</span>';
}
export function versionCell(entry) {
  if (entry.kind === 'link') return '<span class="sub">Not tracked</span>';
  if (!entry.revision) return '<span class="sub">Not pinned</span>';
  const facts = [entry.files != null ? entry.files + ' file' + (entry.files === 1 ? '' : 's') : '', size(entry.bytes), entry.pinned ? 'pinned ' + entry.pinned : ''].filter(Boolean);
  return '<span class="mono" title="' + esc(entry.revision) + '">' + esc(shortRevision(entry.revision)) + '</span>' +
    (facts.length ? '<div class="sub">' + facts.map(fact => '<span class="fact">' + esc(fact) + '</span>').join(' · ') + '</div>' : '');
}
// Where an entry's added fields come from: the table, the column that matches records, and the columns it adds.
const fieldsText = fields => fields.file + ' by ' + ([fields.key ?? []].flat().join(' and ') || 'id') + (fields.columns ? ': ' + fields.columns.join(', ') : '');
export function dropCell(entry) {
  if (!entry.drop) return dash;
  const dropped = counted(entry) ? finite(entry.stats.dropped) : null;
  return '<div title="' + esc(dropText(entry.drop)) + '">' + (dropped == null ? '' : '<b>' + esc(whole.format(dropped)) + '</b> ') +
    '<span class="sub">' + esc(dropText(entry.drop)) + '</span></div>';
}
export function statsCell(entry) {
  if (entry.kind === 'link') return '<span class="sub">Not tracked</span>';
  const count = state.counts[entry.name];
  if (count?.counting) return '<span class="status idle">Counting… large datasets download first</span>';
  if (count?.error) return '<span class="status error">' + esc(count.error) + '</span>';
  const stats = entry.stats;
  if (!stats) return '<span class="sub">Not counted</span>';
  if (typeof stats !== 'object' || typeof stats.examples !== 'number') return '<span class="status error">Unreadable stats; count again</span>';
  const rows = [];
  if (Object.keys(stats.splits || {}).length > 1) rows.push(esc(tally(stats.splits)));
  if (Object.keys(stats.labels || {}).some(label => label !== 'unlabeled')) rows.push('Labels: ' + esc(tally(stats.labels)));
  if (stats.messages) rows.push(esc(range(stats.messages)) + ' messages');
  if (stats.tokens) rows.push('<span title="' + esc(whole.format(stats.tokens.total) + ' ' + stats.tokens.tokenizer + ' tokens in all') + '">' +
    esc(range(stats.tokens, compact.format)) + ' tokens · ' + esc(compact.format(stats.tokens.total)) + ' total</span>');
  else if (stats.note) rows.push(esc(stats.note));
  if (leftOut(stats)) rows.push(esc(leftOut(stats)));
  if (!counted(entry)) rows.push('<span class="status drift">Counted ' + staleness(entry)[0] + '</span>');
  return '<div class="stats"><b>' + esc(whole.format(stats.examples)) + ' example' + (stats.examples === 1 ? '' : 's') + '</b>' +
    rows.map(row => '<span class="sub">' + row + '</span>').join('') + '</div>';
}
const chips = names => names.map(name => '<button type="button" class="chip" data-goto="' + esc(name) + '">' + esc(name) + '</button>').join(', ');
function lineageCell(entry) {
  const children = state.datasets.filter(other => (other.parents || []).includes(entry.name)).map(other => other.name);
  const rows = [];
  if (entry.parents?.length) rows.push('<div><b>From</b> ' + chips(entry.parents) + (entry.transform ? ' <span class="sub">· ' + esc(entry.transform) + '</span>' : '') + '</div>');
  else if (entry.transform) rows.push('<div class="sub">' + esc(entry.transform) + '</div>');
  if (children.length) rows.push('<div><b>Feeds</b> ' + chips(children) + '</div>');
  if (entry.produced_by) rows.push('<div><b>Built in</b> ' + esc(entry.produced_by) + '</div>');
  if (entry.used_by?.length) rows.push('<div><b>Used by</b> ' + esc(entry.used_by.join(', ')) + '</div>');
  return '<div class="lineage">' + (rows.join('') || '<span class="sub">Original source</span>') + '</div>';
}
// Update checks are browser-local observations, scoped to the exact catalog and pin.
export function checkKey(entry, path = state.path) {
  return 'loupe-catalog-check-v1:' + JSON.stringify([path, entry.name, entry.location, entry.revision ?? null]);
}
function savedCheck(entry) {
  try {
    const check = JSON.parse(localStorage.getItem(checkKey(entry)));
    if (check && typeof check.checked === 'string' && Number.isFinite(Date.parse(check.checked)) &&
        typeof check.latest === 'string' && check.location === entry.location &&
        (check.revision ?? null) === (entry.revision ?? null)) return check;
  } catch { /* Storage may be unavailable or contain an unreadable value. */ }
  return null;
}
export const status = entry => checkStatus(entry, state.checks[entry.name], entry.kind === 'link' ? null : savedCheck(entry));
// A table row gives only the day of a check, and leaves out the note of a dataset that needs nothing done, which every unchecked row would repeat.
export function statusCell(found, row = false) {
  const when = found.checked && new Date(found.checked);
  const timestamp = when ? '<div class="sub">Checked <time datetime="' + esc(found.checked) + '"' + (row ? ' title="' + esc(when.toLocaleString()) + '"' : '') + '>' +
    esc(row ? when.toLocaleDateString([], {dateStyle: 'short'}) : when.toLocaleString()) + '</time></div>' : '';
  return '<span class="status ' + found.kind + (row ? ' line' : '') + '">' + esc(found.text) + '</span>' +
    (found.note && !(row && found.kind === 'idle') ? '<div class="sub">' + esc(found.note) + '</div>' : '') + timestamp;
}

// The table's columns. Dataset and the row's buttons always show; the Columns menu shows, hides, and orders the rest.
// sort gives the value a column orders rows by; a column without one cannot be sorted.
export const dash = '<span class="sub">—</span>';
const plain = value => value == null || value === '' ? dash : esc(value);
const childrenOf = entry => state.datasets.filter(other => (other.parents || []).includes(entry.name)).map(other => other.name);
// A stats column. Stats counted at another version or split are marked, as the Examples column says in words.
function statColumn(id, label, read, format, more = {}) {
  return {id, label, sort: entry => stat(entry, read), ...more, cell: entry => {
    const value = stat(entry, read);
    if (value == null) return dash;
    return counted(entry) ? esc(format(value)) : '<span class="stale" title="' + STALE + '">' + esc(format(value)) + '</span>';
  }};
}
// Notes a catalog kept as a list or mapping before Loupe had this column are shown as they are; the file is where to edit them.
export const notesBox = entry => entry.notes != null && typeof entry.notes !== 'string'
  ? '<span class="mono" title="These notes are not text, so edit them in the catalog file">' + esc(JSON.stringify(entry.notes)) + '</span>'
  : '<textarea class="notes" rows="1" data-notes="' + esc(entry.name) + '" aria-label="Notes for ' + esc(entry.name) +
  // The parser drops a newline that starts a textarea, so one is added for it to drop.
  '" placeholder="Add notes…">\n' + esc(state.notes[entry.name]?.text ?? entry.notes ?? '') + '</textarea>';
// The marks under a column's numbers share one axis, so the rows compare at a glance. render() clears what is kept here.
let axes = new Map(), twins = null;
// Where a value falls on a column's axis, as a percentage. read gives a dataset's values on it, and a bar's axis starts at zero.
function axis(id, read, fromZero = false) {
  if (!axes.has(id)) axes.set(id, logAxis(state.datasets.flatMap(entry => read(entry) ?? []).filter(Number.isFinite), fromZero));
  return axes.get(id);
}
const STALE = 'Counted at another version, split, or column mapping, or with other drop rules';
const figure = (entry, text) => '<span' + (counted(entry) ? '' : ' class="stale"') + '>' + esc(text) + '</span>';
// The example count over a bar. A count that is running or has failed reports here.
export function examplesCell(entry) {
  if (entry.kind === 'link') return '<span class="sub">Not tracked</span>';
  const count = state.counts[entry.name];
  if (count?.counting) return '<span class="status idle" data-tip="Large datasets download first">Counting…</span>';
  if (count?.error) return '<span class="status error">' + esc(count.error) + '</span>';
  if (!entry.stats) return '<span class="sub">Not counted</span>';
  if (!readable(entry.stats)) return '<span class="status error">Unreadable stats; count again</span>';
  const stats = entry.stats, at = axis('examples', other => stat(other, found => found.examples), true);
  const tip = [whole.format(stats.examples) + ' example' + (stats.examples === 1 ? '' : 's'),
    Object.keys(stats.splits || {}).length > 1 ? tally(stats.splits) : '', leftOut(stats), stats.note, counted(entry) ? '' : STALE].filter(Boolean).join('\n');
  return '<div class="measure short" data-tip="' + esc(tip) + '">' + figure(entry, whole.format(stats.examples)) +
    '<span class="track"><i class="fill" style="width:' + at(stats.examples) + '%"></i></span></div>';
}
// A measure taken of each conversation: its mean, marked on the range from the least to the most.
const SPREADS = {messages: stats => stats.messages, tokens: stats => stats.tokens,
  // Stats counted before Loupe recorded each conversation's tool calls give only the mean.
  per_call: stats => stats.tool_calls_per_conversation ?? (Number.isFinite(stats.tool_calls / stats.examples) ? {mean: stats.tool_calls / stats.examples} : null)};
function spreadColumn(id, label, head, show, wide = whole.format) {
  const read = SPREADS[id], ends = entry => { const found = stat(entry, read); return found && [found.min, found.max, found.mean]; };
  return {id, label, head, numeric: true, min: 110, hint: 'The mark is the mean and the band runs from the least to the most, on a logarithmic axis the column shares',
    sort: entry => stat(entry, stats => finite(read(stats)?.mean)), cell: entry => {
      const found = stat(entry, read), mean = finite(found?.mean);
      if (mean == null) return dash;
      const at = axis(id, ends), ranged = Number.isFinite(found.min) && Number.isFinite(found.max);
      const tip = (ranged ? range(found, wide) : 'avg ' + wide(mean)) + ' ' + label.toLowerCase() + (counted(entry) ? '' : '\n' + STALE);
      return '<div class="measure" data-tip="' + esc(tip) + '">' + figure(entry, show(mean)) + '<span class="track"' +
        (ranged ? ' role="img" aria-label="Range ' + esc(wide(found.min) + '–' + wide(found.max)) + '"' : '') + '>' +
        (ranged ? '<i class="span" style="left:' + at(found.min) + '%;width:' + (at(found.max) - at(found.min)).toFixed(1) + '%"></i>' : '') +
        '<i class="mean" style="left:' + at(mean) + '%"></i></span></div>';
    }};
}
function labelsCell(entry) {
  const parts = stat(entry, labelShares);
  if (!parts) return dash;
  const named = parts.filter(part => part.name !== 'unlabeled'), most = named.reduce((a, b) => b.n > a.n ? b : a);
  const end = part => '<span>' + esc(part.name) + ' <b>' + percent(part.share) + '</b></span>';
  // Two labels sit at the two ends of their bar. More than two name the largest and count the rest.
  const ends = named.length <= 2 ? named.map(end).join('') : end(most) + '<span>' + (named.length - 1) + ' more</span>';
  const tip = parts.map(part => part.name + ': ' + whole.format(part.n) + ' (' + tenth.format(part.share) + '%)').join('\n') + (counted(entry) ? '' : '\n' + STALE);
  return '<div class="measure labels" data-tip="' + esc(tip) + '"><span class="ends' + (counted(entry) ? '' : ' stale') + '">' + ends + '</span>' +
    '<span class="track split">' + parts.map(part => '<i style="flex:' + part.n + ' 0 0;background:' + part.color + '"></i>').join('') + '</span></div>';
}
// The fields a dataset's card describes, counted by where their values came from, such as "● 4 Σ 3 ◐ 6".
// A classifier's count is marked, since its fields hold estimates rather than dataset labels.
const ESTIMATES = 'Estimates from a classifier, not dataset labels';
export function sourceMarks(counts) {
  const marks = Object.entries(counts).filter(([, n]) => n).map(([source, n]) => '<span class="src ' + esc(source) + '"' +
    (source === 'classifier' ? ' title="' + ESTIMATES + '"' : '') + '><span aria-hidden="true">' + SOURCES[source].mark + '</span> ' + whole.format(n) +
    '<span class="visually-hidden"> ' + esc(SOURCES[source].name) + '</span></span>');
  return marks.length ? '<span class="source-counts">' + marks.join(' ') + '</span>' : '';
}
function cardFieldsCell(entry) {
  const info = entry.card_info;
  if (!info) return dash;
  if (info.error) return '<span class="status error" data-tip="' + esc(info.error) + '">Card unreadable</span>';
  const axes = cardAxes(info);
  const tip = axes.map(axis => sourceOf(axis).mark + ' ' + axis.name + (axis.source === 'classifier' ? ' (a classifier’s estimate)' : '')).join('\n');
  return '<div data-tip="' + esc(tip) + '">' + (sourceMarks(sourceCounts(axes)) || '<span class="sub">' + axes.length + ' field' + (axes.length === 1 ? '' : 's') + ', no sources</span>') + '</div>';
}
// Datasets whose counts all match are most likely the same conversations under two names.
export function twinsOf(entry) {
  if (!twins) twins = twinIndex(state.datasets);
  return (twins.get(countPrint(entry)) || []).filter(name => name !== entry.name);
}
/**
 * A column of the dataset table. head is a shorter header than label, hint adds to the sort button's title,
 * min is the narrowest width in pixels, and a column without sort cannot be sorted.
 * @typedef {{id: string, label: string, cell: (entry: any) => string, sort?: ((entry: any) => any) | null,
 *   head?: string, hint?: string, min?: number, numeric?: boolean}} Column
 */
/** @type {Column} */
export const NAME_COLUMN = {id: 'name', label: 'Dataset', min: 215, sort: entry => entry.name, cell: entry => {
  const same = twinsOf(entry);
  return '<div class="name"><a href="' + esc(datasetHref(entry.name)) + '" data-dataset="' + esc(entry.name) + '">' + esc(entry.name).replace(/_/g, '_<wbr>') + '</a>' +
    (same.length ? '<span class="twin" data-tip="Every count matches, so these are most likely the same conversations.">same counts as ' + chips(same) + '</span>' : '') + '</div>' +
    (entry.description ? '<div class="description" title="' + esc(entry.description) + '">' + esc(entry.description) + '</div>' : '');
}};
/** @type {Column[]} */
const COLUMNS = [
  {id: 'location', label: 'Location', min: 150, cell: locationCell, sort: entry => entry.location},
  {id: 'version', label: 'Pinned version', min: 130, cell: versionCell},
  {id: 'stats', label: 'Summary', min: 160, cell: statsCell, sort: entry => stat(entry, stats => stats.examples)},
  {id: 'lineage', label: 'Lineage', min: 120, cell: lineageCell},
  {id: 'status', label: 'Upstream updates', min: 190, sort: entry => ['error', 'drift', 'idle', 'ok'].indexOf(status(entry).kind),
    cell: entry => statusCell(status(entry), true)},
  {id: 'notes', label: 'Notes', min: 140, cell: notesBox},
  {id: 'kind', label: 'Source', sort: entry => entry.kind,
    cell: entry => '<span class="kind ' + esc(entry.kind) + '">' + esc(entry.kind === 'hf' ? 'HF' : entry.kind) + '</span>'},
  {id: 'revision', label: 'Revision', sort: entry => entry.revision,
    cell: entry => entry.revision ? '<span class="mono" title="' + esc(entry.revision) + '">' + esc(shortRevision(entry.revision)) + '</span>' : dash},
  {id: 'split', label: 'Split', sort: entry => entry.split, cell: entry => plain(entry.split)},
  {id: 'drop', label: 'Rows left out', min: 150, cell: dropCell, sort: entry => entry.drop ? stat(entry, stats => finite(stats.dropped)) : null},
  {id: 'fields', label: 'Added fields', min: 150, sort: entry => entry.fields?.file,
    cell: entry => entry.fields ? '<span class="sub" title="' + esc(fieldsText(entry.fields)) + '">' + esc(fieldsText(entry.fields)) + '</span>' : dash},
  {id: 'named_splits', label: 'Named splits', numeric: true, hint: 'The named splits the dataset card lists',
    sort: entry => finite(entry.named_splits) || null, cell: entry => finite(entry.named_splits) ? esc(whole.format(entry.named_splits)) : dash},
  {id: 'files', label: 'Files', numeric: true, sort: entry => finite(entry.files), cell: entry => finite(entry.files) == null ? dash : esc(whole.format(entry.files))},
  {id: 'bytes', label: 'Size', numeric: true, sort: entry => finite(entry.bytes), cell: entry => finite(entry.bytes) == null ? dash : esc(size(entry.bytes))},
  {id: 'pinned', label: 'Pinned on', sort: entry => entry.pinned, cell: entry => plain(entry.pinned)},
  {id: 'examples', label: 'Examples', numeric: true, min: 100, hint: 'The bars share a logarithmic axis down the column',
    cell: examplesCell, sort: entry => stat(entry, stats => stats.examples)},
  statColumn('splits', 'Splits', stats => tally(stats.splits) || null, String, {min: 130, sort: null}),
  // Sorted by the largest label's share, which puts the most lopsided datasets at one end.
  {id: 'labels', label: 'Labels', min: 165, cell: labelsCell,
    sort: entry => stat(entry, stats => { const parts = labelShares(stats)?.filter(part => part.name !== 'unlabeled'); return parts ? Math.max(...parts.map(part => part.share)) : null; })},
  spreadColumn('messages', 'Messages per conversation', 'Messages', value => tenth.format(value)),
  spreadColumn('tokens', 'Tokens per conversation', 'Tokens', value => whole.format(Math.round(value)), compact.format),
  statColumn('total_tokens', 'Total tokens', stats => finite(stats.tokens?.total), compact.format, {numeric: true}),
  statColumn('tool_calls', 'Total tool calls', stats => finite(stats.tool_calls), whole.format, {numeric: true}),
  spreadColumn('per_call', 'Tool calls per conversation', 'Tool calls', value => tenth.format(value)),
  statColumn('counted', 'Counted on', stats => stats.counted, String),
  {id: 'parents', label: 'Parents', sort: entry => entry.parents?.join(', '), cell: entry => entry.parents?.length ? chips(entry.parents) : dash},
  {id: 'children', label: 'Feeds', sort: entry => childrenOf(entry).join(', '), cell: entry => chips(childrenOf(entry)) || dash},
  {id: 'transform', label: 'Transform', min: 130, sort: entry => entry.transform, cell: entry => plain(entry.transform)},
  {id: 'produced_by', label: 'Built in', sort: entry => entry.produced_by, cell: entry => plain(entry.produced_by)},
  {id: 'used_by', label: 'Used by', sort: entry => entry.used_by?.join(', '), cell: entry => plain(entry.used_by?.join(', '))},
  {id: 'card_fields', label: 'Card fields', min: 130, cell: cardFieldsCell, sort: entry => entry.card_info?.axes ? cardAxes(entry.card_info).length : null},
];
// The columns shown at first compare the datasets, one short row each. Where a dataset lives, its pin, its lineage, and its notes
// are on its own page, and each has a column to show here.
export const DEFAULT_COLUMNS = ['examples', 'labels', 'messages', 'tokens', 'per_call', 'status'];
// Every column this catalog can show: Loupe's own, then one for each field of the file that Loupe keeps but does not know.
/** @returns {Column[]} */
export function allColumns() {
  // A list of plain values reads as its items joined, as the lineage columns read, so it groups and sorts as one value.
  const shown = value => Array.isArray(value) && valuesOf(value).length === value.length ? value.map(String).join(', ')
    : value != null && typeof value === 'object' ? JSON.stringify(value) : value;
  return [...COLUMNS, ...ownFields().map(key => ({id: 'field:' + key, label: key, sort: entry => shown(entry[key]),
    cell: entry => tags(key, entry[key]) ?? plain(shown(entry[key]))}))];
}
const ownFields = () => fieldsOf(state.datasets);
// The filter box takes field:value terms for those fields, which a click on a value writes; the rest of it is text to find.
// What the box holds is read once for each drawing of the rows; render() and a click on a tag clear it.
let filter = null;
export function readFilter() {
  if (filter) return filter;
  return filter = parseFilter($('filter').value, ownFields());
}
// A field's values as tags. A click on one shows only the datasets that share it, and a second click shows them all again.
export function tags(key, value) {
  const values = valuesOf(value);
  if (!values.length || values.length !== (Array.isArray(value) ? value.length : 1)) return null;
  const {terms} = readFilter();
  return '<span class="tags">' + values.map(item => {
    const on = terms.some(term => sameTerm(term, [key, String(item)]));
    return '<button type="button" class="tag' + (on ? ' on' : '') + '" data-filter="' + esc(key) + '" data-value="' + esc(item) +
      '" data-term="' + esc(JSON.stringify([key, String(item)])) + '" aria-pressed="' + on +
      '" title="' + (on ? 'Show every dataset again' : 'Show only datasets with this ' + esc(key)) + '">' + esc(item) + '</button>';
  }).join('') + '</span>';
}
export function toggleFilter(key, value) {
  $('filter').value = toggleTerm(readFilter(), [key, value]);
  render();
}
// render() clears the axes, the twins, and the filter kept here before each drawing of the rows.
export function forgetRows() {
  axes = new Map();
  twins = filter = null;
}
