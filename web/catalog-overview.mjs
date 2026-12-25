// Compare all: every counted dataset in one table and charted together, and the coverage heatmap that counts their
// records by two fields. The heatmap's state is coverage, in catalog-state.mjs, since a count clears it.
import {COLORS, chartable, compact, esc, finite, nextSort, perConversation, readHistogram, sortRows, tenth, whole} from './catalog-model.mjs';
import {THIN, heatmapGrid, heatmapView} from './heatmap-model.mjs';
import {heatmapElement} from './heatmap.mjs';
import {$, DATASET_AXIS, coverage, datasetHref, post, render, state} from './catalog-state.mjs';
import {charts, drawChart, hideTip} from './catalog-charts.mjs';
import {count} from './catalog-actions.mjs';
// Every counted dataset charted together: a table that picks which ones, then one outline each per histogram.
// Colors follow the dataset's slot, so picking or dropping one never repaints the others.
const DEFAULT_PICKS = 6;
/** @type {[string, string, (value: number) => string][]} */
const MEASURES = [['Messages per conversation', 'messages', whole.format], ['Tokens per conversation', 'tokens', compact.format],
  ['Tool calls per conversation', 'tool_calls_per_conversation', whole.format]];
function overviewHref(picked) {
  const url = new URL(location.href);
  for (const key of ['dataset', 'compare', 'show', 'hrows', 'hcols', 'hset', 'hcells', 'hthin']) url.searchParams.delete(key);
  url.searchParams.set('overview', '');
  // Freed slots are kept as empty show= so the other datasets keep their colors, and a choice of none writes one.
  for (const name of picked?.length ? picked : picked ? [null] : []) url.searchParams.append('show', name ?? '');
  const heat = state.heat;
  if (heat.rows !== DATASET_AXIS) url.searchParams.set('hrows', heat.rows);
  if (heat.columns !== 'label') url.searchParams.set('hcols', heat.columns);
  if (heat.all) url.searchParams.set('hset', 'all');
  if (heat.share) url.searchParams.set('hcells', 'row');
  if (heat.thin !== THIN) url.searchParams.set('hthin', String(heat.thin));
  return url.pathname + url.search;
}
export function showOverview(picked = null, replace = false) {
  Object.assign(state, {detail: null, compare: null, overview: true, picked});
  history[replace ? 'replaceState' : 'pushState'](history.state, '', overviewHref(picked));
  hideTip();
  render();
  if (!replace) scrollTo(0, 0);
}
const overviewMean = key => entry => finite(entry.stats[key]?.mean);
// The Compare all table's columns, each with the value it sorts by.
const OVERVIEW_COLUMNS = [{id: 'name', label: 'Dataset', sort: entry => entry.name},
  {id: 'examples', label: 'Examples', sort: entry => finite(entry.stats.examples)},
  {id: 'messages', label: 'Messages per conversation', sort: overviewMean('messages')},
  {id: 'tokens', label: 'Tokens per conversation', sort: overviewMean('tokens')},
  {id: 'tool_calls', label: 'Tool calls per conversation', sort: entry => finite(perConversation(entry.stats))}];
export function renderOverview() {
  const crumb = '<div class="crumb"><a href="' + esc(datasetHref(null)) + '" data-dataset="">Datasets</a> › Compare all</div>';
  if (state.changed < 0) return void ($('detail').innerHTML = crumb + '<div class="note">Loading…</div>');
  const ready = state.datasets.filter(chartable);
  // Before any choice, the first datasets in the catalog are charted; names no longer charted keep their slot empty.
  const slots = (state.picked ?? ready.slice(0, DEFAULT_PICKS).map(entry => entry.name))
    .slice(0, COLORS.length).map(name => ready.some(entry => entry.name === name) ? name : null);
  const color = name => COLORS[slots.indexOf(name)];
  const shown = slots.filter(name => name != null).map(name => ready.find(entry => entry.name === name));
  const waiting = state.datasets.filter(entry => entry.kind !== 'link' && !chartable(entry)).map(entry => entry.name);
  const notes = [];
  if (waiting.length) notes.push('<div class="note">Count ' + esc(waiting.join(', ')) + ' to chart ' + (waiting.length === 1 ? 'it' : 'them') + ' here.</div>');
  if (!ready.length) {
    $('detail').innerHTML = crumb + '<div class="dhead"><h2>Compare all</h2></div>' + (notes.join('') || '<div class="note">No dataset is counted yet.</div>');
    return;
  }
  const full = shown.length >= COLORS.length;
  const mean = (stats, key, format) => Number.isFinite(stats[key]?.mean) ? format(stats[key].mean) : '—';
  const order = OVERVIEW_COLUMNS.find(column => column.id === state.overviewSort?.column);
  const sorted = order ? sortRows(ready, order, state.overviewSort.descending) : ready;
  const rows = sorted.map(entry => {
    const on = slots.includes(entry.name), stats = entry.stats, perCall = perConversation(stats);
    return '<tr><td data-label="Dataset"><label class="pick"><input type="checkbox" data-show="' + esc(entry.name) + '"' + (on ? ' checked' : full ? ' disabled' : '') +
      ' aria-label="Chart ' + esc(entry.name) + '"><span class="swatch" style="background:' + (on ? color(entry.name) : 'var(--line)') + '"></span>' +
      '<a href="' + esc(datasetHref(entry.name)) + '" data-dataset="' + esc(entry.name) + '">' + esc(entry.name) + '</a></label></td>' +
      '<td class="num" data-label="Examples">' + whole.format(stats.examples) + '</td>' +
      '<td class="num" data-label="Messages per conversation">' + mean(stats, 'messages', tenth.format) + '</td>' +
      '<td class="num" data-label="Tokens per conversation">' + mean(stats, 'tokens', value => whole.format(Math.round(value))) + '</td>' +
      '<td class="num" data-label="Tool calls per conversation">' + (perCall == null ? '—' : tenth.format(perCall)) + '</td></tr>';
  }).join('');
  const head = OVERVIEW_COLUMNS.map(column => {
    const direction = column !== order ? '' : state.overviewSort.descending ? 'descending' : 'ascending';
    return '<th' + (column.id === 'name' ? '' : ' class="num"') + (direction ? ' aria-sort="' + direction + '"' : '') + '>' +
      '<button type="button" class="sort" data-overview-sort="' + column.id + '" title="Sort by ' + esc(column.label.toLowerCase()) + '">' + esc(column.label) +
      (direction ? '<span aria-hidden="true"> ' + (state.overviewSort.descending ? '↓' : '↑') + '</span>' : '') + '</button></th>';
  }).join('');
  const table = '<table class="overview"><thead><tr>' + head + '</tr></thead><tbody>' + rows + '</tbody></table>';
  if (full && ready.length > shown.length) notes.push('<div class="note">Up to ' + COLORS.length + ' datasets are charted at once. Uncheck one to chart another.</div>');

  charts.length = 0;
  const panels = shown.length ? MEASURES.map(([title, key, format]) => {
    const series = shown.map(entry => ({name: entry.name, color: color(entry.name), histogram: readHistogram(entry.stats[key])})).filter(item => item.histogram);
    // Tool calls are charted only when some conversation makes one.
    if (!series.length || key === 'tool_calls_per_conversation' && !shown.some(entry => entry.stats.tool_calls)) return '';
    charts.push({series, format});
    const missing = shown.filter(entry => !series.some(item => item.name === entry.name)).map(entry => entry.name);
    return '<section class="panel hist"><h3>' + esc(title) + '</h3><div class="sub">Share of each dataset\'s conversations in each bucket' +
      (missing.length ? '; ' + esc(missing.join(', ')) + ' counted without this histogram' : '') + '</div>' +
      '<div class="legend">' + series.map(item => '<span><span class="swatch" style="background:' + item.color + '"></span>' + esc(item.name) + '</span>').join('') + '</div>' +
      '<svg data-chart="' + (charts.length - 1) + '" role="img" aria-label="' + esc(title + ' histograms') + '"></svg></section>';
  }).filter(Boolean) : [];
  if (!shown.length) notes.push('<div class="note">Check a dataset to chart it.</div>');
  const row = panels.length ? '<div class="panels ' + ['', 'one', '', 'three'][panels.length] + '">' + panels.join('') + '</div>' : '';
  $('detail').innerHTML = crumb + '<div class="dhead"><div><h2>Compare all</h2><div class="description">Every counted dataset, charted as a share of its own conversations so sizes do not matter.</div></div></div>' +
    table + notes.join('') + row + coverageSection(shown.length, ready.length);
  coverage.names = (state.heat.all ? ready : shown).map(entry => entry.name);
  coverage.counted = ready.length;
  wireCoverage();
  loadCoverage();
  $('detail').querySelectorAll('svg[data-chart]').forEach(drawChart);
  // A header sorts ascending, then descending, then returns the rows to the catalog's order.
  $('detail').querySelectorAll('button[data-overview-sort]').forEach(button => button.onclick = () => {
    const id = button.dataset.overviewSort;
    state.overviewSort = nextSort(state.overviewSort, id);
    render();
    $('detail').querySelector('button[data-overview-sort="' + id + '"]')?.focus();
  });
  $('detail').querySelectorAll('input[data-show]').forEach(box => box.onchange = () => {
    const name = box.dataset.show, next = [...slots];
    if (box.checked) {
      const free = next.indexOf(null);
      if (free < 0) next.push(name);
      else next[free] = name;
    } else next[next.indexOf(name)] = null;
    while (next.length && next.at(-1) == null) next.pop();
    showOverview(next, true);
    $('detail').querySelector('input[data-show="' + CSS.escape(name) + '"]')?.focus();
  });
}
// A record field can have any name, so one that starts with @ is named as an axis with one more @, as field_values.py does.
const fieldAxis = field => field.startsWith('@') ? '@' + field : field;
const axisName = axis => axis === DATASET_AXIS ? 'Catalog dataset' : axis.startsWith('@@') ? axis.slice(1) : axis;
function coverageSection(checked, ready) {
  const heat = state.heat;
  return '<section class="panel coverage" id="coverage"><h3>Records by two fields</h3>' +
    '<div class="sub">Each cell counts the records with one value of the field down the side and one of the field across, summed over the datasets in this view.</div>' +
    '<div class="controls"><label>Rows<select id="heat-rows"></select></label><label>Columns<select id="heat-columns"></select></label>' +
    '<label>Datasets<select id="heat-set"><option value="">Checked above (' + checked + ')</option><option value="all"' + (heat.all ? ' selected' : '') + '>Every counted dataset (' + ready + ')</option></select></label>' +
    '<label>Cells show<select id="heat-cells"><option value="">Counts</option><option value="row"' + (heat.share ? ' selected' : '') + '>Share of row</option></select></label>' +
    '<label>Thin below<input id="heat-thin" type="number" min="1" step="1" value="' + heat.thin + '" title="A cell with fewer records than this is marked thin"></label></div>' +
    '<div id="coverage-body"><div class="note">Loading…</div></div></section>';
}
const coverageKey = () => JSON.stringify([state.project, state.version, coverage.names, state.heat.rows, state.heat.columns]);
function wireCoverage() {
  const keep = () => history.replaceState(history.state, '', overviewHref(state.picked));
  $('heat-rows').onchange = () => { state.heat.rows = $('heat-rows').value; keep(); loadCoverage(); };
  $('heat-columns').onchange = () => { state.heat.columns = $('heat-columns').value; keep(); loadCoverage(); };
  $('heat-set').onchange = () => { state.heat.all = $('heat-set').value === 'all'; keep(); render(); $('heat-set')?.focus(); };
  $('heat-cells').onchange = () => { state.heat.share = $('heat-cells').value === 'row'; keep(); drawCoverage(); };
  $('heat-thin').oninput = () => {
    const thin = $('heat-thin').valueAsNumber;
    if (!Number.isInteger(thin) || thin < 1) return;
    state.heat.thin = thin;
    keep();
    drawCoverage();
  };
}
async function loadCoverage() {
  const key = coverageKey();
  if (!coverage.cache.has(key)) {
    // The names go in the body, since a large catalog's would not fit in a request line.
    coverage.cache.set(key, post('heatmap', {names: coverage.names, rows: state.heat.rows, columns: state.heat.columns}));
  }
  let result;
  try { result = await coverage.cache.get(key); } catch (error) {
    coverage.cache.delete(key);
    // The note stays until a request for the fields now chosen succeeds, so an earlier reply to them is not redrawn.
    if (coverage.drawn === key) coverage.drawn = '';
    if (key === coverageKey() && $('coverage-body')) $('coverage-body').innerHTML = '<div class="note error">' + esc(error.message) + '</div>';
    return;
  }
  // A later choice or render asked for another view.
  if (key !== coverageKey() || !$('coverage-body')) return;
  coverage.result = result;
  coverage.drawn = key;
  // The dataset axis and every field a dataset in the view holds, with how many hold it when some do not.
  const fields = [{axis: DATASET_AXIS, datasets: result.datasets.length},
    ...result.fields.map(field => ({axis: fieldAxis(field.name), datasets: field.datasets}))];
  const options = chosen => [...fields, ...fields.some(field => field.axis === chosen) ? [] : [{axis: chosen, datasets: 0}]].map(field =>
    '<option value="' + esc(field.axis) + '"' + (field.axis === chosen ? ' selected' : '') + '>' + esc(axisName(field.axis)) +
    (field.axis !== DATASET_AXIS && field.datasets < result.datasets.length ? ' (' + field.datasets + ' of ' + result.datasets.length + ' datasets)' : '') + '</option>').join('');
  $('heat-rows').innerHTML = options(state.heat.rows);
  $('heat-columns').innerHTML = options(state.heat.columns);
  drawCoverage();
}
function drawCoverage() {
  const result = coverage.result, body = $('coverage-body');
  // A reply to other fields is not drawn: the request for the chosen fields is still out, or it failed.
  if (!result || !body || coverage.drawn !== coverageKey()) return;
  const notes = [], left = [...result.missing, ...result.uncounted];
  if (left.length) {
    const busy = coverage.counting || left.some(name => state.counts[name]?.counting);
    const failed = left.filter(name => state.counts[name]?.error);
    notes.push('<div class="note drift">' + esc(left.join(', ')) + (left.length === 1 ? ' was' : ' were') + ' counted before Loupe recorded field values, so ' +
      (left.length === 1 ? 'it is' : 'they are') + ' left out.<button type="button" class="small" id="heat-count"' + (busy ? ' disabled' : '') + '>' +
      (busy ? 'Counting…' : left.length === 1 ? 'Count it again' : 'Count them again') + '</button>' +
      failed.map(name => '<br>' + esc(name + ': ' + state.counts[name].error)).join('') + '</div>');
  }
  const included = result.datasets;
  notes.push('<details class="heat-datasets"><summary>Datasets in this view: ' + included.length + ' of ' + coverage.counted + ' with counts selected</summary>' +
    (included.length ? '<ul>' + included.map(entry => '<li>' + esc(entry.name) + ' <span>· ' + whole.format(entry.examples) + ' records</span></li>').join('') + '</ul>' : '') + '</details>');
  if (!coverage.names.length) notes.push('<div class="note">Check a dataset to count its records here.</div>');
  else if (!result.cells?.length) notes.push('<div class="note">No records to count.</div>');
  body.innerHTML = notes.join('');
  if (result.cells?.length) {
    const view = heatmapView(heatmapGrid(result.cells, {folded: result.folded}), {share: state.heat.share, thin: state.heat.thin});
    body.append(heatmapElement(view, {rowField: axisName(state.heat.rows), columnField: axisName(state.heat.columns)}));
  }
  const button = $('heat-count');
  if (button) button.onclick = async () => {
    coverage.counting = true;
    drawCoverage();
    for (const name of left) {
      const entry = state.datasets.find(item => item.name === name);
      if (entry) await count(entry);
    }
    coverage.counting = false;
    coverage.cache.clear();
    render();
  };
}
