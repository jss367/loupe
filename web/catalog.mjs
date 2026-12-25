// The dataset catalog page. render draws the list of datasets, a dataset's page, or Compare all, and the handlers
// here act on what is clicked. Each part of the page is a catalog-*.mjs module, and catalog-model.mjs holds the logic
// that does not touch the page.
import {countable, datasetFilter, definitionKey, esc, sortRows, stat, whole} from './catalog-model.mjs';
import {$, PROJECT_KEY, hooks, notify, readOverview, state} from './catalog-state.mjs';
import {NAME_COLUMN, allColumns, forgetRows, readFilter, status, tags, toggleFilter} from './catalog-columns.mjs';
import {applyColumnWidths, groupable, layout, meaningHtml, renderFacets, renderGroupMenu, renderMenu, renderSummary} from './catalog-table.mjs';
import {load, rebuild} from './catalog-listing.mjs';
import {hideTip} from './catalog-charts.mjs';
import {renderDetail, showDataset} from './catalog-detail.mjs';
import {renderOverview, showOverview} from './catalog-overview.mjs';
import {change, check, count, open} from './catalog-actions.mjs';
import {edit} from './catalog-editor.mjs';
hooks.render = render;

// Editing and deleting are drawn as icons, which keeps a row's buttons on one line beside its columns.
const PENCIL = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M11.3 2.6l2.1 2.1L5.3 12.8l-2.8.7.7-2.8z"/></svg>';
const BIN = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.8 4.5h10.4M6.3 4.5V2.8h3.4v1.7M4.3 4.5l.6 8.7h6.2l.6-8.7"/></svg>';
function render() {
  const page = state.detail != null || state.overview;
  $('list').classList.toggle('hidden', page);
  $('detail').classList.toggle('hidden', !page);
  document.title = state.detail != null ? 'Loupe · ' + state.detail : state.overview ? 'Loupe · Compare all' : state.title;
  if (state.detail != null) return renderDetail();
  if (state.overview) return renderOverview();
  forgetRows();
  const {fields, terms} = readFilter(), passes = datasetFilter(readFilter());
  const available = allColumns(), columns = layout.columns.map(id => available.find(column => column.id === id)).filter(Boolean);
  const order = [NAME_COLUMN, ...columns].find(column => column.sort && column.id === layout.sort?.column);
  const found = state.datasets.filter(entry => passes(entry));
  renderFacets(fields, terms, passes);
  renderSummary(found);
  const shown = order ? sortRows(found, order, layout.sort.descending) : found;
  renderMenu(available, columns);
  renderGroupMenu(available);
  // Each column asks for room, and a table too wide for the page scrolls sideways rather than crushing them.
  const resizeHandle = label => '<span class="column-resize" role="separator" aria-orientation="vertical" tabindex="0" aria-label="Resize ' + esc(label) + '" title="Drag to resize; use arrow keys when focused"></span>';
  $('head').innerHTML = [NAME_COLUMN, ...columns].map(column => {
    const direction = column !== order ? '' : layout.sort.descending ? 'descending' : 'ascending';
    // A header may be shorter than its column's name; the full name is its label, and stays in the Columns menu.
    const named = column.head ? ' aria-label="' + esc(column.label) + '"' : '', hint = column.hint ? '. ' + column.hint : '';
    const draggable = column === NAME_COLUMN ? '' : ' data-drag="' + esc(column.id) + '" title="Drag to move this column"';
    return '<th data-column="' + esc(column.id) + '"' + draggable + ' data-width="' + (column.min || 100) + '"' + (column.numeric ? ' class="num"' : '') + (direction ? ' aria-sort="' + direction + '"' : '') + '>' + (column.sort
      ? '<button type="button" class="sort" data-sort="' + esc(column.id) + '"' + named + ' title="Sort by ' + esc(column.label.toLowerCase() + hint) + (column === NAME_COLUMN ? '' : '; drag to move') + '">' + esc(column.head || column.label) +
        (direction ? '<span aria-hidden="true"> ' + (layout.sort.descending ? '↓' : '↑') + '</span>' : '') + '</button>'
      : esc(column.label)) + resizeHandle(column.label) + '</th>';
  }).join('') + '<th data-column="actions" data-width="170"><span class="hidden">Actions</span>' + resizeHandle('Actions') + '</th>';
  $('empty').classList.toggle('hidden', state.datasets.length > 0);
  $('table').classList.toggle('hidden', !state.datasets.length);
  $('count').textContent = state.datasets.length ? (shown.length === state.datasets.length ? '' : shown.length + ' of ') + state.datasets.length + ' dataset' + (state.datasets.length === 1 ? '' : 's') : '';
  // Keep a defined field beside the name unless its column or group heading already shows it.
  const inlineFields = fields.filter(field => Object.hasOwn(state.definitions, field) &&
    layout.group !== 'field:' + field && !layout.columns.includes('field:' + field));
  const datasetCell = entry => NAME_COLUMN.cell(entry) + inlineFields.map(field => {
    const values = tags(field, entry[field]);
    return values ? '<div class="dataset-field">' + esc(field) + ' ' + values + '</div>' : '';
  }).join('');
  const row = entry => {
    const found = status(entry), checkable = entry.kind !== 'link', checking = state.checks[entry.name]?.checking;
    return '<tr data-name="' + esc(entry.name) + '" id="dataset-' + esc(entry.name) + '">' +
      [NAME_COLUMN, ...columns].map(column => '<td data-label="' + esc(column.label) + '"' + (column.numeric ? ' class="num"' : '') + '>' + (column === NAME_COLUMN ? datasetCell(entry) : column.cell(entry)) + '</td>').join('') +
      '<td><div class="actions">' +
        (checkable ? '<button type="button" class="small" data-action="open">Open</button>' : '') +
        (checkable ? '<button type="button" class="small" data-action="check" aria-label="Check for updates" title="Check for updates"' + (checking ? ' disabled' : '') + '>Check</button>' : '') +
        (countable(entry) ? '<button type="button" class="small" data-action="count"' + (state.counts[entry.name]?.counting ? ' disabled' : '') + '>Count</button>' : '') +
        (found.pin ? '<button type="button" class="small" data-action="pin" aria-label="Pin latest" title="Pin to the latest version">Pin</button>' : '') +
        '<button type="button" class="small icon" data-action="edit" aria-label="Edit" title="Edit">' + PENCIL + '</button>' +
        '<button type="button" class="small icon" data-action="delete" aria-label="Delete" title="Delete">' + BIN + '</button>' +
      '</div></td></tr>';
  };
  // Grouped rows keep their order under a heading for each value, with the datasets that have none last.
  const by = available.find(column => column.id === layout.group && groupable(column)), groups = new Map();
  for (const entry of by ? shown : []) {
    const value = by.sort(entry), key = value == null || value === '' ? null : String(value);
    groups.set(key, [...(groups.get(key) || []), entry]);
  }
  // Follow the order in the guide, then list any other values alphabetically, with missing ones last.
  const definition = by?.id.startsWith('field:') ? state.definitions[by.label] : null;
  const ranks = new Map(Object.keys(definition?.values || {}).map((value, i) => [value, i]));
  const matches = new Map([...groups.keys()].map(key => [key, definitionKey(definition, key)]));
  const rank = key => ranks.get(matches.get(key)) ?? ranks.size;
  const keys = [...groups.keys()].sort((a, b) => a == null || b == null ? Number(a == null) - Number(b == null) :
    rank(a) - rank(b) || a.localeCompare(b, undefined, {numeric: true, sensitivity: 'base'}));
  const heading = (key, members) => {
    const counts = members.map(entry => stat(entry, stats => stats.examples)).filter(n => n != null);
    const waiting = members.filter(entry => entry.kind !== 'link').length - counts.length;
    const match = matches.get(key), meaning = match === undefined ? '' : meaningHtml(definition.values[match]);
    const span = columns.length + 2;
    // Only the short heading sticks. Long explanations scroll away with the datasets.
    return '<tr class="group"><th colspan="' + span + '" scope="rowgroup"><div class="group-content"><b>' + esc(key ?? 'No ' + by.label.toLowerCase()) + '</b> ' +
      esc([members.length + ' dataset' + (members.length === 1 ? '' : 's'), counts.length ? whole.format(counts.reduce((sum, n) => sum + n, 0)) + ' examples' : '',
        waiting ? waiting + ' not counted' : ''].filter(Boolean).join(' · ')) + '</div></th></tr>' +
      (meaning ? '<tr class="group-guide"><td colspan="' + span + '"><div class="group-content meaning">' + meaning + '</div></td></tr>' : '');
  };
  rebuild($('rows'), by ? keys.map(key => heading(key, groups.get(key)) + groups.get(key).map(row).join('')).join('') : shown.map(row).join(''));
  applyColumnWidths();
}

addEventListener('popstate', () => {
  const params = new URLSearchParams(location.search);
  state.detail = params.get('dataset');
  state.compare = params.get('compare');
  Object.assign(state, readOverview(params));
  hideTip();
  if (params.get('project') && params.get('project') !== state.project) switchProject(params.get('project'), true);
  else render();
});
function switchProject(project, keepDetail = false) {
  if (project === state.project) return;
  if (!keepDetail && state.detail != null) showDataset(null, true);
  if (!keepDetail && state.overview) showOverview(null, true);
  state.project = project;
  state.view++;
  // Counts and batch runs belong to the project they started in; their late replies are dropped.
  state.checks = {};
  state.counts = {};
  state.running = {};
  for (const draft of Object.values(state.notes)) clearTimeout(draft.timer);
  state.notes = {};
  state.datasets = [];
  state.version = null;
  state.changed = -1;
  // Nothing changes the new project until its listing arrives; show() enables these again.
  for (const button of ['add', 'check-all', 'count-all']) $(button).disabled = true;
  notify('');
  render();
  const view = state.view;
  load(project).catch(error => view === state.view && notify(error.message, true));
}
$('project').onchange = () => switchProject($('project').value);
async function act(event) {
  const link = event.target.closest('a[data-dataset]');
  if (link) {
    // Modified clicks open the page in another tab or window, as for any link.
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    return showDataset(link.dataset.dataset || null);
  }
  const target = event.target.closest('button');
  if (!target) return;
  if (target.dataset.term !== undefined) {
    const term = target.dataset.term, [filter, value] = JSON.parse(term), name = target.closest('tr')?.dataset.name;
    toggleFilter(filter, value);
    // The rows were rebuilt, so the tag that was clicked is found again to keep the keyboard's place.
    const row = /** @type {HTMLTableRowElement[]} */ ([...document.querySelectorAll('#rows tr')]).find(found => found.dataset.name === name);
    return /** @type {HTMLButtonElement[]} */ ([...(row?.querySelectorAll('button[data-term]') || [])]).find(button => button.dataset.term === term)?.focus();
  }
  if (target.dataset.goto && state.detail != null) return showDataset(target.dataset.goto);
  if (target.dataset.goto) {
    $('filter').value = '';
    render();
    const row = document.querySelector('tr[data-name="' + CSS.escape(target.dataset.goto) + '"]');
    row?.scrollIntoView({block: 'center', behavior: 'smooth'});
    document.querySelectorAll('tr.focus').forEach(other => other.classList.remove('focus'));
    row?.classList.add('focus');
    return;
  }
  const entry = state.datasets.find(item => item.name === target.closest('[data-name]')?.dataset.name);
  if (!entry) return;
  const action = target.dataset.action;
  if (action === 'open') return open(entry, target, target.dataset.named || '');
  if (action === 'check') return check(entry);
  if (action === 'count') return count(entry);
  if (action === 'edit') return edit(entry);
  if (action === 'pin') {
    target.disabled = true;
    if (await change('pin', {name: entry.name}, 'Pinned ' + entry.name + ' to its latest version.')) {
      const updated = state.datasets.find(item => item.name === entry.name);
      if (updated) check(updated);
    } else target.disabled = false;
    return;
  }
  if (action === 'delete' && confirm('Delete ' + entry.name + ' from the catalog? The data itself is not touched.')) {
    await change('delete', {name: entry.name}, 'Deleted ' + entry.name + '.');
  }
}
$('rows').onclick = $('detail').onclick = act;
$('filter').oninput = render;
$('facets').onclick = $('guide-content').onclick = event => {
  const root = event.currentTarget;
  const term = event.target.closest('button[data-term]')?.dataset.term;
  if (term === undefined) return;
  toggleFilter(...JSON.parse(term));
  $('table-scroll').scrollTop = 0;
  // In the single-column layout, reveal the results instead of leaving them below a long guide.
  if (root === $('guide-content') && matchMedia('(max-width: 760px)').matches) {
    $('close-guide').click();
    $('toggle-guide').scrollIntoView({block: 'start'});
    return;
  }
  // The tags were rebuilt, so the one that was clicked is found again to keep the keyboard's place.
  [...root.querySelectorAll('button[data-term]')].find(button => button.dataset.term === term)?.focus();
};
$('overview').onclick = () => showOverview();
$('open-coverage').onclick = () => location.assign('/coverage' + (state.project ? '?' + new URLSearchParams({project: state.project}) : ''));
$('check-all').onclick = async () => {
  $('check-all').disabled = state.running['check-all'] = true;
  const queue = state.datasets.filter(entry => entry.kind !== 'link'), view = state.view, results = [];
  // A few at a time keeps the Hub and S3 requests from piling up; switching projects stops the run.
  await Promise.all(Array.from({length: 4}, async () => { while (queue.length && view === state.view) results.push(await check(queue.shift())); }));
  if (view !== state.view) return;
  $('check-all').disabled = state.running['check-all'] = false;
  // Summarize this run, including failures for entries renamed or removed during a check.
  const counts = results.reduce((total, found) => ({...total, [found.kind]: (total[found.kind] || 0) + 1}), {});
  notify('Checked. ' + [counts.ok && counts.ok + ' up to date', counts.drift && counts.drift + ' changed or unpinned', counts.error && counts.error + ' failed'].filter(Boolean).join(', ') + '.' + (counts.error ? ' Run Check all again to retry failed checks.' : ''), Boolean(counts.error));
};

$('count-all').onclick = async () => {
  // The run's queue is kept where a save can add the dataset it wants counted.
  const queue = state.running['count-all'] = state.datasets.filter(countable).map(entry => entry.name), view = state.view;
  $('count-all').disabled = true;
  // One at a time: each count loads a whole dataset into memory. Switching projects stops the run.
  const ran = [], separate = [];
  for (const name of queue) {
    if (view !== state.view) return;
    const entry = state.datasets.find(item => item.name === name);
    // Skip a dataset counted, or being counted, since the run began; a second load would double its memory.
    if (state.counts[name]?.counting || entry && !countable(entry)) separate.push(name);
    else if (entry) ran.push(await count(entry));
  }
  if (view !== state.view) return;
  $('count-all').disabled = state.running['count-all'] = false;
  const failed = ran.filter(name => state.counts[name]?.error).length;
  const plural = n => n + ' dataset' + (n === 1 ? '' : 's');
  // A Count started on its own row reports there.
  notify([ran.length ? 'Counted ' + (ran.length - failed) + ' of ' + plural(ran.length) + '.' : separate.length ? '' : 'Every dataset is already counted.',
    separate.length ? plural(separate.length) + ' counted separately.' : ''].filter(Boolean).join(' '), Boolean(failed));
};

let remembered = null;
try { remembered = localStorage.getItem(PROJECT_KEY); } catch { /* Storage is a convenience. */ }
// The server lists its first project when the named one is not in this catalog set.
load(new URLSearchParams(location.search).get('project') || remembered).catch(error => notify(error.message, true));
