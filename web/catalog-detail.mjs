// A dataset's page: its location, lineage, and counted stats, compared with its parents or another dataset.
import {combine, compact, countable, counted, countedRows, difference, esc, finite, readHistogram, readable, staleness, tenth,
  whole} from './catalog-model.mjs';
import {NO_SOURCE, SOURCES, axisDetails, cardAxes, sourceOf} from './card-fields.mjs';
import {checkProblems, splitCheck, splitParts} from './named-splits.mjs';
import {$, datasetHref, render, state} from './catalog-state.mjs';
import {dash, dropCell, locationCell, notesBox, status, statusCell, versionCell} from './catalog-columns.mjs';
import {rebuild} from './catalog-listing.mjs';
import {charts, drawChart, hideTip, histogramPanel, sharePanel} from './catalog-charts.mjs';
export function showDataset(name, replace = false, compare = null) {
  state.detail = name;
  state.compare = compare;
  state.overview = false;
  state.picked = null;
  history[replace ? 'replaceState' : 'pushState'](history.state, '', datasetHref(name, compare));
  hideTip();
  render();
  if (!replace) scrollTo(0, 0);
}

const tile = (label, value, lines) => '<div class="tile"><div class="label">' + esc(label) + '</div><div class="value">' + esc(value) + '</div>' +
  lines.filter(Boolean).map(line => '<div class="sub">' + esc(line) + '</div>').join('') + '</div>';
const node = (name, me = false) => me ? '<span class="node me">' + esc(name) + '</span>'
  : '<a class="node" href="' + esc(datasetHref(name)) + '" data-dataset="' + esc(name) + '">' + esc(name) + '</a>';
function chain(entry) {
  const children = state.datasets.filter(other => (other.parents || []).includes(entry.name)).map(other => other.name);
  const parents = entry.parents || [];
  const parts = [];
  if (parents.length) parts.push(parents.map(name => node(name)).join(''), '<span class="arrow">→</span>');
  parts.push(node(entry.name, true));
  if (children.length) parts.push('<span class="arrow">→</span>', children.map(name => node(name)).join(''));
  const notes = [entry.transform && '<span><b>Made from parents by</b> ' + esc(entry.transform) + '</span>',
    entry.produced_by && '<span><b>Built in</b> ' + esc(entry.produced_by) + '</span>',
    entry.used_by?.length && '<span><b>Used by</b> ' + esc(entry.used_by.join(', ')) + '</span>'].filter(Boolean);
  if (!parents.length && !children.length && !notes.length) return '';
  return '<div class="chain">' + parts.join('') + '</div>' + (notes.length ? '<div class="chain-notes">' + notes.join('') + '</div>' : '');
}
function statsSection(entry) {
  if (entry.kind === 'link') return '<div class="note">Loupe lists this dataset as a link, so it cannot count it.</div>';
  const count = state.counts[entry.name];
  if (count?.counting) return '<div class="note">Counting… large datasets download first.</div>';
  const failed = count?.error ? '<div class="note error">' + esc(count.error) + '</div>' : '';
  const stats = entry.stats;
  if (!stats) return failed + '<div class="note">Not counted yet. <b>Count</b> loads the dataset at its pinned version and charts it here.</div>';
  if (!readable(stats)) return failed + '<div class="note error">The stats in the catalog file are unreadable; count again.</div>';
  const notes = [failed];
  if (!counted(entry)) notes.push('<div class="note drift">These stats describe ' + staleness(entry)[1] + '. Count again to update them.</div>');

  // The baseline is the parents unless ?compare= picks another dataset or nothing.
  // It is used only when every dataset in it is counted at its pinned version and split.
  // A parent listed as a link has nothing to count, so it stays a link in the lineage and is left out of the baseline.
  const parents = (entry.parents || []).map(name => state.datasets.find(item => item.name === name)).filter(item => item && item.kind !== 'link');
  const others = state.datasets.filter(other => other !== entry && other.kind !== 'link');
  const chosen = state.compare ? state.datasets.find(item => item.name === state.compare) : null;
  const against = state.compare == null ? parents : chosen && chosen !== entry && chosen.kind !== 'link' ? [chosen] : [];
  const uncounted = against.filter(other => !readable(other.stats) || !counted(other)).map(other => other.name);
  let base = null, before = null;
  if (state.compare && !against.length) notes.push('<div class="note">This catalog has no other countable dataset named ' + esc(state.compare) + ' to compare with.</div>');
  else if (uncounted.length) notes.push('<div class="note">Count ' + esc(uncounted.join(', ')) + ' to compare this dataset with ' +
    (state.compare ? 'it' : 'its ' + (parents.length === 1 ? 'parent' : 'parents')) + '.</div>');
  else if (against.length) {
    base = against.length === 1 ? against[0].name : against.length + ' parents';
    before = combine(against.map(other => other.stats));
  }
  const option = (value, label, selected) => '<option value="' + esc(value) + '"' + (selected ? ' selected' : '') + '>' + esc(label) + '</option>';
  const picker = others.length ? '<label class="compare">Compare with <select id="compare">' +
    (parents.length ? option('parents', parents.length === 1 ? 'Its parent, ' + parents[0].name : 'Its ' + parents.length + ' parents', state.compare == null) : '') +
    option('none', 'Nothing', state.compare === '' || state.compare == null && !parents.length) +
    others.map(other => option('dataset:' + other.name, other.name + (readable(other.stats) && counted(other) ? '' : ' (not counted)'), state.compare === other.name)).join('') +
    '</select></label>' : '';

  const perCall = stats.tool_calls_per_conversation;
  const tiles = [
    tile('Examples', whole.format(stats.examples), [difference(stats.examples, before?.examples, base)]),
    stats.messages ? tile('Messages per conversation', tenth.format(stats.messages.mean),
      ['range ' + whole.format(stats.messages.min) + '–' + whole.format(stats.messages.max), difference(stats.messages.mean, before?.messages?.mean, base, tenth.format)]) : '',
    stats.tokens ? tile('Tokens', compact.format(stats.tokens.total),
      [whole.format(Math.round(stats.tokens.mean)) + ' per conversation · ' + stats.tokens.tokenizer, difference(stats.tokens.total, before?.tokens?.total, base, compact.format)])
      : tile('Tokens', '—', [stats.note || 'Not counted']),
    Number.isFinite(stats.tool_calls) ? tile('Tool calls', whole.format(stats.tool_calls),
      [tenth.format(perCall?.mean ?? stats.tool_calls / stats.examples) + ' per conversation', difference(stats.tool_calls, before?.tool_calls, base)]) : '',
  ];
  const labels = stats.labels || {}, splits = stats.splits || {};
  const labelled = [labels, before?.labels || {}].some(counts => Object.keys(counts).some(name => name !== 'unlabeled'));
  const split = [splits, before?.splits || {}].some(counts => Object.keys(counts).length > 1) ||
    Boolean(before) && Object.keys(splits).sort().join() !== Object.keys(before.splits).sort().join();
  const shares = [labelled && sharePanel('Labels', labels, stats.examples, before?.labels, before?.examples, base),
    split && sharePanel('Splits', splits, stats.examples, before?.splits, before?.examples, base)].filter(Boolean);

  charts.length = 0;
  const histograms = /** @type {[string, string, string, (value: number) => string][]} */ ([
    ['Messages per conversation', 'messages', 'messages', whole.format], ['Tokens per conversation', 'tokens', 'tokens', compact.format],
    ['Tool calls per conversation', 'tool_calls_per_conversation', 'perCall', whole.format]])
    .map(([title, key, baseKey, format]) => {
      const histogram = readHistogram(stats[key]);
      // Tool calls are charted only when some conversation makes one.
      if (!histogram || key === 'tool_calls_per_conversation' && !stats.tool_calls && !before?.tool_calls) return '';
      return histogramPanel(title, histogram, before?.[baseKey]?.histogram ?? null, base, format);
    }).filter(Boolean);
  if (!histograms.length) notes.push('<div class="note">These stats were counted before Loupe recorded distributions. Count again to chart them.</div>');
  const row = panels => panels.length ? '<div class="panels ' + ['', 'one', '', 'three'][panels.length] + '">' + panels.join('') + '</div>' : '';
  return picker + notes.join('') + '<div class="tiles">' + tiles.join('') + '</div>' + row(shares) + row(histograms);
}
// The named splits in a dataset's card, read from the server for each version of the catalog file the page shows,
// so a count, which rewrites the file, reads them again. The server checks them against the data when the reader
// has the dataset open; otherwise the checks come from the dataset's last count.
function loadSplits(entry, key) {
  state.splits = {key, splits: null};
  fetch('/api/catalog/named-splits?' + new URLSearchParams({project: state.project, name: entry.name}))
    .then(response => response.json())
    .catch(error => ({splits: [], error: error.message}))
    .then(found => {
      if (state.splits.key !== key) return;
      state.splits = {key, ...found};
      if (state.detail === entry.name) render();
    });
}
const splitFact = (label, value) => value ? '<div><dt>' + label + '</dt><dd>' + esc(value) + '</dd></div>' : '';
function splitBlock(entry, split) {
  // A changed map says so itself; the other splits' checks still describe the rows when only the card's splits changed.
  const {check, from, stale} = splitCheck(split, entry.stats, countedRows(entry));
  const number = (value, amber, tip) => value == null ? dash
    : '<span' + (amber ? ' class="stale" data-tip="' + esc(tip) + '"' : '') + '>' + esc(whole.format(value)) + '</span>';
  const parts = splitParts(split, check);
  const opened = part => split.map && !split.error
    ? '<button type="button" data-action="open" data-named="' + esc(split.handle + ':' + part) + '" title="Open ' + esc(entry.name) +
      ' in Trajectories, showing only ' + esc(split.handle + ' · ' + part) + '">Open</button>' : '';
  const table = parts.length ? '<table class="parts"><thead><tr><th>Part</th><th class="num">Card</th><th class="num">Map file</th>' +
    '<th class="num">In the data</th><th></th></tr></thead><tbody>' + parts.map(row => '<tr data-part="' + esc(row.part) + '"><td>' + esc(row.part) + '</td>' +
      '<td class="num">' + number(row.expected, false, '') + '</td>' +
      '<td class="num">' + number(row.inMap, row.mapDiffers, 'The card expects ' + row.expected + ' rows in ' + row.part) + '</td>' +
      '<td class="num">' + number(row.matched, row.dataDiffers, 'Not every row of the map matches one record') + '</td>' +
      '<td>' + (row.inMap ? opened(row.part) : '') + '</td></tr>').join('') + '</tbody></table>' : '';
  const notes = [];
  if (split.error) notes.push('<div class="note error">' + esc(split.error) + '</div>');
  else if (!check) notes.push('<div class="note">Not checked against the data yet. Open the dataset in Trajectories, or count it, to check each part.</div>');
  else {
    const problems = [...checkProblems(check), ...parts.filter(row => row.mapDiffers).map(row =>
      'The card expects ' + whole.format(row.expected) + ' rows in ' + row.part + ', and the map file has ' + whole.format(row.inMap) + '.')];
    const when = from === 'open' ? 'Checked against the dataset open in Trajectories.' : 'Checked when the dataset was counted' +
      (readable(entry.stats) && entry.stats.counted ? ' on ' + entry.stats.counted : '') + '.';
    notes.push('<div class="note' + (problems.length || stale ? ' drift' : '') + '">' + esc([when, stale, ...problems].filter(Boolean).join(' ')) +
      (problems.length || stale ? '' : ' Every row of the map matches one record.') + '</div>');
  }
  return '<article class="split" data-handle="' + esc(split.handle) + '"><div class="split-head"><code class="handle">' + esc(split.handle) + '</code>' +
    (split.name ? '<b>' + esc(split.name) + '</b>' : '') + '</div>' +
    '<dl class="facts">' + splitFact('Made by', split.made_by) + splitFact('Unit', split.unit) + splitFact('Source', split.source) +
    splitFact('Map file', split.file) + '</dl>' +
    (split.purpose ? '<p><b>Purpose</b> ' + esc(split.purpose) + '</p>' : '') + (split.method ? '<p><b>Method</b> ' + esc(split.method) + '</p>' : '') +
    table + notes.join('') + '</article>';
}
function namedSplitsSection(entry) {
  if (!finite(entry.named_splits)) return '';
  const key = [state.project, entry.name, state.changed, state.version].join('\0');
  if (state.splits?.key !== key) loadSplits(entry, key);
  const found = state.splits;
  const body = found.error ? '<div class="note error">' + esc(found.error) + '</div>'
    : !found.splits ? '<div class="note">Reading the map files…</div>'
    : found.splits.map(split => splitBlock(entry, split)).join('');
  return '<section class="named-splits"><h3>Named splits</h3>' + body + '</section>';
}
// The fields the dataset's card describes, each with a mark for where its values came from and the card's details
// under it. A classifier's fields are marked as estimates, so no one reads them as dataset labels.
function cardSection(entry) {
  const info = entry.card_info;
  if (!info) return '';
  if (info.error) return '<div class="note error">' + esc(info.error) + '</div>';
  const axes = cardAxes(info);
  const head = '<h3>Fields its card describes</h3><div class="sub">Card ' + esc(info.file) + ' · ' + esc(info.id) + '</div>';
  if (!axes.length) return '<section class="panel">' + head + '<div class="sub">The card describes no fields under coverage_axes.</div></section>';
  const sources = [...Object.values(SOURCES), ...(axes.some(axis => sourceOf(axis) === NO_SOURCE) ? [NO_SOURCE] : [])];
  const key = '<div class="source-key" role="group" aria-label="Key to the marks">' + sources.map(source => '<span' + (source === SOURCES.classifier ? ' class="estimate"' : '') + '><span class="mark" aria-hidden="true">' + source.mark + '</span> ' +
    esc(source === SOURCES.classifier ? 'classifier estimate' : source.name) + '</span>').join('') + '</div>';
  const estimates = axes.some(axis => axis.source === 'classifier')
    ? '<div class="note drift">◐ fields hold a classifier’s estimates. They are not dataset labels.</div>' : '';
  const lines = axes.map(axis => {
    const source = sourceOf(axis), details = axisDetails(axis);
    return '<li class="axis' + (axis.source === 'classifier' ? ' estimate' : '') + '" data-axis="' + esc(axis.name) + '"><span class="mark" title="' + esc(source.about) + '" aria-hidden="true">' + source.mark + '</span>' +
      '<div><b>' + esc(axis.name) + '</b> <span class="about">' + esc(source.about) + '</span>' +
      (details.length ? '<dl>' + details.map(([heading, text]) => '<div><dt>' + esc(heading) + '</dt><dd>' + esc(text) + '</dd></div>').join('') + '</dl>' : '') +
      '</div></li>';
  }).join('');
  return '<section class="panel card-axes">' + head + key + estimates + '<ul class="axes">' + lines + '</ul></section>';
}
export function renderDetail() {
  const entry = state.datasets.find(item => item.name === state.detail);
  const crumb = '<div class="crumb"><a href="' + esc(datasetHref(null)) + '" data-dataset="">Datasets</a> › ' + esc(state.detail) + '</div>';
  if (!entry) {
    // Before the listing arrives the page cannot tell; afterwards the name was renamed or deleted.
    $('detail').innerHTML = crumb + '<div class="note">' + (state.changed < 0 ? 'Loading…' : 'This catalog has no dataset named ' + esc(state.detail) + '.') + '</div>';
    return;
  }
  const found = status(entry), checkable = entry.kind !== 'link';
  const actions = (checkable ? '<button type="button" class="primary" data-action="open">Open in Trajectories</button>' : '') +
    (checkable ? '<button type="button" data-action="check"' + (state.checks[entry.name]?.checking ? ' disabled' : '') + '>Check for updates</button>' : '') +
    (countable(entry) ? '<button type="button" data-action="count"' + (state.counts[entry.name]?.counting ? ' disabled' : '') + '>Count</button>' : '') +
    (found.pin ? '<button type="button" data-action="pin">Pin latest</button>' : '') +
    '<button type="button" data-action="edit">Edit</button>';
  const facts = [['Location', locationCell(entry)], ['Pinned version', versionCell(entry)],
    ['Upstream updates', statusCell(found)],
    ['Counted', readable(entry.stats) && entry.stats.counted ? esc(entry.stats.counted) : '<span class="sub">Not counted</span>'],
    ...(entry.drop ? [['Rows left out', dropCell(entry)]] : [])];
  rebuild($('detail'), '<div data-name="' + esc(entry.name) + '" style="display:contents">' + crumb +
    '<div class="dhead"><div><h2>' + esc(entry.name) + '</h2>' + (entry.description ? '<div class="description">' + esc(entry.description) + '</div>' : '') + '</div>' +
    '<div class="actions">' + actions + '</div></div>' +
    '<dl class="facts">' + facts.map(([label, value]) => '<div><dt>' + label + '</dt><dd>' + value + '</dd></div>').join('') + '</dl>' +
    '<label class="field"><span>Notes</span>' + notesBox(entry) + '</label>' +
    chain(entry) + cardSection(entry) + namedSplitsSection(entry) + statsSection(entry) + '</div>');
  $('detail').querySelectorAll('svg[data-chart]').forEach(drawChart);
  const picker = $('compare');
  if (picker) picker.onchange = () => {
    const value = picker.value;
    showDataset(entry.name, true, value === 'parents' ? null : value === 'none' ? '' : value.slice('dataset:'.length));
    $('compare')?.focus();
  };
}
