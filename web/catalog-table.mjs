// The dataset table's surroundings: the filter tags and summary tiles above it, the field definitions, the Columns
// and Group by menus, and the widths and order of its columns, which this browser remembers.
import {catalogSummary, compact, esc, facetValues, headingOf, nextSort, percent, readLayout, sameTerm, share, tenth,
  whole} from './catalog-model.mjs';
import {SOURCES, sourceCounts} from './card-fields.mjs';
import {$, render, state} from './catalog-state.mjs';
import {DEFAULT_COLUMNS, allColumns, sourceMarks} from './catalog-columns.mjs';
// A field with more values than this is left out of the rows of values above the table; its column and typed terms still filter.
const FACET_VALUES = 20;
function facetTag(field, label, count, terms) {
  const on = terms.some(term => sameTerm(term, [field, label]));
  return '<button type="button" class="tag' + (on ? ' on' : '') + (count ? '' : ' none') + '" data-term="' + esc(JSON.stringify([field, label])) +
    '" aria-pressed="' + on + '" title="' + (on ? 'Stop filtering by this ' + esc(field) : 'Show datasets with this ' + esc(field)) + '">' +
    esc(label) + '<span class="n">' + count + '</span></button>';
}
// In the Filters menu, one group for each field you added to the file, listing its values as tags. A click filters by a value
// without the field's column being shown. A value's count is of the datasets the rest of the filter keeps: the text
// and the other fields' terms. Values that differ only in case are one tag, as they are one term.
let facets = '';
export function renderFacets(fields, terms, passes) {
  // The guide and Filters use the same counts, even for fields too large for the menu.
  const defined = new Map();
  const html = fields.map(field => {
    const sorted = facetValues(state.datasets, field, passes);
    if (Object.hasOwn(state.definitions, field)) defined.set(field, new Map(sorted.map(({label, count}) => [label.toLowerCase(), count])));
    if (!sorted.length || sorted.length > FACET_VALUES) return '';
    return '<div class="facet" role="group" aria-label="' + esc(field) + '"><span class="facet-name">' + esc(field) + '</span><span class="tags">' +
      sorted.map(({label, count}) => facetTag(field, label, count, terms)).join('') + '</span></div>';
  }).join('');
  renderDefinitions(defined, terms);
  // Rebuilt only when it changes, so typing in the filter box leaves a focused tag alone.
  const menu = $('filter-menu');
  menu.classList.toggle('hidden', !html);
  if (!html) menu.open = false;
  $('filter-summary').textContent = terms.length ? 'Filters (' + terms.length + ')' : 'Filters';
  if (html !== facets) $('facets').innerHTML = facets = html;
}
// The columns that can group the rows: each names a kind of dataset, not a measure of one.
export const groupable = column => ['kind', 'split', 'produced_by'].includes(column.id) || column.id.startsWith('field:');
// The columns shown, in order, and the column that sorts the rows; both are remembered in this browser.
// A column this catalog lacks, such as another project's field, keeps its place for when it returns.
const COLUMNS_KEY = 'loupe-catalog-columns';
export const layout = {columns: [...DEFAULT_COLUMNS], sort: null, widths: {}, group: null};
try { Object.assign(layout, readLayout(JSON.parse(localStorage.getItem(COLUMNS_KEY)))); } catch { /* Storage is a convenience. */ }
function saveLayout() {
  try { localStorage.setItem(COLUMNS_KEY, JSON.stringify(layout)); } catch { /* Storage is a convenience. */ }
  render();
}
// The Group by menu lists the columns this catalog can group by. A choice this catalog lacks, such as another
// project's field, groups nothing here and keeps its place for when it returns.
let groupMenu = '';
export function renderGroupMenu(available) {
  const options = available.filter(groupable), signature = JSON.stringify(options.map(column => column.id));
  if (signature !== groupMenu) {
    groupMenu = signature;
    $('group').replaceChildren(new Option('Nothing', ''), ...options.map(column => new Option(column.label, column.id)));
  }
  $('group').value = options.some(column => column.id === layout.group) ? layout.group : '';
}
$('group').onchange = () => {
  layout.group = $('group').value || null;
  saveLayout();
};
let menu = '';
export function renderMenu(available, shown) {
  // The menu is rebuilt only when it changes, so a check or count that finishes leaves it alone while it is in use.
  const signature = JSON.stringify([available.map(column => column.id), layout.columns]);
  if (signature === menu) return;
  menu = signature;
  const hidden = available.filter(column => !shown.includes(column));
  const move = (column, by, label, off) => '<button type="button" class="small" data-column="' + esc(column.id) + '" data-move="' + by +
    '" aria-label="Move ' + esc(column.label) + ' ' + label + '"' + (off ? ' disabled' : '') + '>' + (by < 0 ? '↑' : '↓') + '</button>';
  const row = (column, i) => '<div class="column"' + (i == null ? '' : ' data-drag="' + esc(column.id) + '" title="Drag to move"') + '><label><input type="checkbox" data-column="' + esc(column.id) + '"' + (i == null ? '' : ' checked') + '>' +
    esc(column.label) + '</label>' + (i == null ? '' : move(column, -1, 'up', i === 0) + move(column, 1, 'down', i === shown.length - 1)) + '</div>';
  $('column-list').innerHTML = '<h3>Shown</h3>' + (shown.map(row).join('') || '<div class="sub">Only the dataset names</div>') +
    (hidden.length ? '<h3>Hidden</h3>' + hidden.map(column => row(column)).join('') : '') +
    '<div class="menu-foot"><button type="button" class="small" id="reset-columns">Reset to default</button></div>';
}
$('column-list').onchange = event => {
  const id = event.target.dataset.column;
  layout.columns = event.target.checked ? [...layout.columns, id] : layout.columns.filter(other => other !== id);
  saveLayout();
  $('column-list').querySelector('input[data-column="' + CSS.escape(id) + '"]')?.focus();
};
$('column-list').onclick = event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.id === 'reset-columns') {
    Object.assign(layout, {columns: [...DEFAULT_COLUMNS], sort: null, widths: {}, group: null});
    saveLayout();
    return $('reset-columns').focus();
  }
  // A column trades places with the shown column beside it, past any this catalog lacks.
  const ids = allColumns().map(column => column.id), by = Number(button.dataset.move), id = button.dataset.column;
  const shown = layout.columns.filter(other => ids.includes(other));
  const from = layout.columns.indexOf(id), to = layout.columns.indexOf(shown[shown.indexOf(id) + by]);
  if (from < 0 || to < 0) return;
  [layout.columns[from], layout.columns[to]] = [layout.columns[to], layout.columns[from]];
  saveLayout();
  const moved = [...$('column-list').querySelectorAll('button[data-column="' + CSS.escape(id) + '"]')];
  (moved.find(other => Number(other.dataset.move) === by && !other.disabled) || moved.find(other => !other.disabled))?.focus();
};
// The path is read rather than the target, which a rebuilt menu no longer holds.
for (const menu of [$('filter-menu'), $('columns')]) {
  addEventListener('click', event => { if (!event.composedPath().includes(menu)) menu.open = false; });
  menu.onkeydown = event => {
    if (event.key !== 'Escape' || !menu.open) return;
    menu.open = false;
    menu.querySelector('summary').focus();
  };
}
// Reuse the same column editor from either the toolbar or a header's context menu.
$('columns').querySelector('summary').addEventListener('click', () => $('column-list').removeAttribute('style'));
$('head').oncontextmenu = event => {
  event.preventDefault();
  const panel = $('column-list');
  $('filter-menu').open = false;
  $('columns').open = true;
  Object.assign(panel.style, {position: 'fixed', right: 'auto', left: '8px', top: '8px'});
  const bounds = panel.getBoundingClientRect();
  panel.style.left = Math.max(8, Math.min(event.clientX, innerWidth - bounds.width - 8)) + 'px';
  panel.style.top = Math.max(8, Math.min(event.clientY, innerHeight - bounds.height - 8)) + 'px';
  panel.querySelector('input, button')?.focus();
};
function captureColumnWidths() {
  for (const th of $('head').children) layout.widths[th.dataset.column] = th.getBoundingClientRect().width;
}
export function applyColumnWidths() {
  const heads = [...$('head').children];
  const sized = Object.keys(layout.widths).length > 0;
  $('table').classList.toggle('sized', sized);
  const widths = heads.map(th => layout.widths[th.dataset.column] || Number(th.dataset.width));
  $('column-widths').innerHTML = sized ? widths.map(width => '<col style="width:' + width + 'px">').join('') : '';
  $('table').style.width = sized ? widths.reduce((sum, width) => sum + width, 0) + 'px' : '';
  $('table').style.minWidth = sized ? '0' : widths.reduce((sum, width) => sum + width, 0) + 'px';
  updateColumnValues();
}
function updateColumnValues() {
  for (const th of $('head').children) {
    const handle = th.querySelector('.column-resize');
    handle.setAttribute('aria-valuemin', '64');
    handle.setAttribute('aria-valuemax', '2000');
    // Mobile cards hide the headers, so use the configured width when unmeasurable.
    const width = th.getBoundingClientRect().width || layout.widths[th.dataset.column] || Number(th.dataset.width);
    handle.setAttribute('aria-valuenow', Math.max(64, Math.min(2000, Math.round(width))));
  }
}
// Read the current handles after responsive layout changes. Only ARIA attributes
// change here: no table rebuild, saved layout write, or resize feedback loop.
const columnSizeObserver = new ResizeObserver(updateColumnValues);
columnSizeObserver.observe($('table'));

const tableScroll = $('table-scroll');
function updateTableOverflow() {
  const remaining = tableScroll.scrollWidth - tableScroll.clientWidth - tableScroll.scrollLeft;
  tableScroll.parentElement.classList.toggle('more-columns', remaining > 1);
}
const tableOverflowObserver = new ResizeObserver(updateTableOverflow);
tableOverflowObserver.observe(tableScroll);
tableOverflowObserver.observe($('table'));
tableScroll.addEventListener('scroll', updateTableOverflow, {passive: true});
// A group's heading sticks under the header row, so the stylesheet needs that row's height.
const headRow = $('head');
const headHeightObserver = new ResizeObserver(() => $('table').style.setProperty('--head-height', headRow.getBoundingClientRect().height + 'px'));
headHeightObserver.observe(headRow);
function resizeColumn(id, width) {
  layout.widths[id] = Math.max(64, Math.min(2000, Math.round(width)));
  applyColumnWidths();
}
$('head').addEventListener('pointerdown', event => {
  const handle = event.target.closest('.column-resize');
  if (!handle || event.button !== 0 || document.body.classList.contains('resizing-columns')) return;
  event.preventDefault();
  handle.setPointerCapture(event.pointerId);
  const id = handle.parentElement.dataset.column, start = event.clientX;
  captureColumnWidths();
  const width = layout.widths[id];
  document.body.classList.add('resizing-columns');
  const move = next => { if (next.pointerId === event.pointerId) resizeColumn(id, width + next.clientX - start); };
  const finish = next => {
    if (next.pointerId !== event.pointerId) return;
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', finish);
    document.removeEventListener('pointercancel', finish);
    document.removeEventListener('lostpointercapture', finish);
    document.body.classList.remove('resizing-columns');
    if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
    saveLayout();
  };
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', finish);
  document.addEventListener('pointercancel', finish);
  document.addEventListener('lostpointercapture', finish);
});
$('head').addEventListener('keydown', event => {
  const handle = event.target.closest('.column-resize');
  if (!handle || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  const id = handle.parentElement.dataset.column;
  captureColumnWidths();
  resizeColumn(id, layout.widths[id] + (event.key === 'ArrowRight' ? 16 : -16));
  saveLayout();
  $('head').querySelector('th[data-column="' + CSS.escape(id) + '"] .column-resize')?.focus();
});
$('head').onclick = event => {
  const id = event.target.closest('button[data-sort]')?.dataset.sort;
  if (!id) return;
  // A header sorts ascending, then descending, then returns the rows to the catalog's order.
  layout.sort = nextSort(layout.sort, id);
  saveLayout();
  $('head').querySelector('button[data-sort="' + CSS.escape(id) + '"]')?.focus();
};
// Dragging a column's header, or its row in the Columns menu, moves the column to where it is dropped.
// A press that moves only a few pixels stays a click, which sorts or toggles as before.
function moveColumn(id, target, after) {
  const from = layout.columns.indexOf(id);
  if (from < 0 || id === target) return;
  layout.columns.splice(from, 1);
  const at = layout.columns.indexOf(target);
  if (at < 0) return layout.columns.splice(from, 0, id);
  layout.columns.splice(at + (after ? 1 : 0), 0, id);
  saveLayout();
}
// Items are looked up on every frame, since a count that finishes mid-drag rebuilds the header row.
function dragToReorder(root, axis, scroller) {
  const position = event => axis === 'x' ? event.clientX : event.clientY;
  root.addEventListener('pointerdown', event => {
    const item = event.target.closest('[data-drag]');
    if (!item || event.button !== 0 || event.target.closest('.column-resize, input, button[data-move]') ||
        document.body.classList.contains('resizing-columns') || document.body.classList.contains('dragging-columns')) return;
    const id = item.dataset.drag, start = position(event);
    let dragging = false, point = event, target = null, frame = 0;
    const items = () => [...root.querySelectorAll('[data-drag]')];
    // The column lands before the first item whose middle is past the pointer, or after the last.
    const mark = () => {
      const shown = items(), at = position(point);
      const next = shown.find(other => {
        const box = other.getBoundingClientRect();
        return at < (axis === 'x' ? box.left + box.width / 2 : box.top + box.height / 2);
      });
      target = next ? {id: next.dataset.drag, after: false} : shown.length ? {id: shown.at(-1).dataset.drag, after: true} : null;
      for (const other of shown) {
        const here = other.dataset.drag === target?.id;
        other.classList.toggle('dragging', other.dataset.drag === id);
        other.classList.toggle('drop-before', here && !target.after);
        other.classList.toggle('drop-after', here && target.after);
      }
    };
    // Near an edge of a scrolling box, the box scrolls so a column far off screen can be reached.
    const step = () => {
      if (scroller) {
        const box = scroller.getBoundingClientRect(), at = position(point), edge = 48;
        const low = axis === 'x' ? box.left : box.top, high = axis === 'x' ? box.right : box.bottom;
        const by = at < low + edge ? at - low - edge : at > high - edge ? at - high + edge : 0;
        if (by) scroller[axis === 'x' ? 'scrollLeft' : 'scrollTop'] += Math.max(-edge, Math.min(edge, by)) / 3;
      }
      mark();
      frame = requestAnimationFrame(step);
    };
    const move = next => {
      if (next.pointerId !== event.pointerId) return;
      point = next;
      if (dragging || Math.abs(position(next) - start) < 5) return;
      dragging = true;
      root.setPointerCapture(event.pointerId);
      getSelection()?.removeAllRanges();
      document.body.classList.add('dragging-columns');
      step();
    };
    const swallow = click => { click.preventDefault(); click.stopPropagation(); };
    const finish = next => {
      if (next.pointerId !== event.pointerId) return;
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', finish);
      document.removeEventListener('pointercancel', finish);
      document.removeEventListener('lostpointercapture', finish);
      if (!dragging) return;
      cancelAnimationFrame(frame);
      document.body.classList.remove('dragging-columns');
      for (const other of items()) other.classList.remove('dragging', 'drop-before', 'drop-after');
      if (root.hasPointerCapture(event.pointerId)) root.releasePointerCapture(event.pointerId);
      if (next.type !== 'pointerup') return;
      // The click that ends a drag neither sorts nor toggles a checkbox.
      addEventListener('click', swallow, {capture: true, once: true});
      setTimeout(() => removeEventListener('click', swallow, {capture: true}));
      if (target) moveColumn(id, target.id, target.after);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', finish);
    document.addEventListener('pointercancel', finish);
    document.addEventListener('lostpointercapture', finish);
  });
}
dragToReorder($('head'), 'x', tableScroll);
dragToReorder($('column-list'), 'y', $('column-list'));

// A row of tiles above the table that sums up the datasets the filter keeps. html is a value already escaped.
const plural = (n, word) => whole.format(n) + ' ' + word + (n === 1 ? '' : 's');
const summaryTile = (label, value, line = '', tip = '', html = false) => '<div class="sum-tile' + (html ? ' sources' : '') + '"' + (tip ? ' data-tip="' + esc(tip) + '"' : '') + '><div class="label">' + esc(label) + '</div>' +
  '<div class="value">' + (html ? value : esc(value)) + '</div>' + (line ? '<div class="sub">' + esc(line) + '</div>' : '') + '</div>';
export function renderSummary(found) {
  const summary = catalogSummary(found), links = found.length - summary.countable, positive = summary.positive;
  const tiles = [
    summaryTile('Datasets', whole.format(summary.datasets), found.length === state.datasets.length ? '' : 'of ' + whole.format(state.datasets.length) + ' in the catalog'),
    summaryTile('Examples', summary.withStats ? compact.format(summary.examples) : '—', summary.withStats ? 'in ' + plural(summary.withStats, 'counted dataset') : 'None counted yet',
      summary.withStats ? whole.format(summary.examples) + ' examples' : ''),
    positive ? summaryTile('Positive label', percent(share(positive.n, positive.of)), positive.labels.join(', ') + ' in ' + plural(positive.datasets, 'dataset') + ' that declare' + (positive.datasets === 1 ? 's' : '') + ' one',
      whole.format(positive.n) + ' of ' + whole.format(positive.of) + ' examples (' + tenth.format(share(positive.n, positive.of)) + '%)') : '',
    summaryTile('Counted', whole.format(summary.counted) + ' of ' + whole.format(found.length),
      links ? plural(links, 'link') + ', which Loupe cannot count' : 'at their pinned version'),
    summary.cards ? summaryTile('Card fields', sourceMarks(sourceCounts(summary.axes)) || '—',
      'in ' + plural(summary.cards, 'card') + (summary.axes.some(axis => axis.source === 'classifier') ? '; ◐ are estimates' : ''),
      Object.values(SOURCES).map(source => source.mark + ' ' + source.about).join('\n'), true) : '',
  ];
  $('summary').innerHTML = tiles.join('');
  $('summary').classList.toggle('hidden', !state.datasets.length);
}
// Use the same labeled text in the guide and under the corresponding group heading.
export function meaningHtml(meaning) {
  if (!meaning) return '';
  if (typeof meaning === 'string') return '<p>' + esc(meaning) + '</p>';
  return Object.entries(meaning).filter(([, text]) => text).map(([key, text]) =>
    '<p><strong>' + esc(headingOf(key)) + '</strong> ' + esc(text) + '</p>').join('');
}

const guide = $('definitions'), toggle = $('toggle-guide');
function showGuide(open) {
  guide.classList.toggle('hidden', !open);
  toggle.setAttribute('aria-expanded', String(open));
}
toggle.onclick = () => {
  const open = guide.classList.contains('hidden');
  showGuide(open);
  if (open) $('close-guide').focus();
};
$('close-guide').onclick = () => {
  showGuide(false);
  toggle.focus();
};
guide.onkeydown = event => { if (event.key === 'Escape') $('close-guide').click(); };

// Keep every definition available, including values absent from the filtered list. Only fields
// that exist in this catalog can be used as filter terms.
let definitionsShown = '';
function renderDefinitions(defined, terms) {
  const definitions = Object.entries(state.definitions);
  const hidden = !definitions.length || !state.datasets.length;
  toggle.classList.toggle('hidden', hidden);
  if (hidden) return showGuide(false);
  const title = definitions.length === 1 ? definitions[0][1].title || definitions[0][0] : 'Field guide';
  $('guide-label').textContent = title;
  const html = definitions.map(([field, definition]) => {
    const entries = Object.entries(definition.values || {}).map(([value, meaning]) => {
      const count = defined.get(field)?.get(value.toLowerCase());
      const label = count != null && facetTag(field, value, count, terms);
      return '<div class="guide-value">' + (label || '<b>' + esc(value) + '</b>') + meaningHtml(meaning) + '</div>';
    }).join('');
    return '<section class="definition"><h3>' + esc(definition.title || field) +
      (definition.title ? ' <code>' + esc(field) + '</code>' : '') + '</h3>' +
      (definition.description ? '<p>' + esc(definition.description) + '</p>' : '') + entries + '</section>';
  }).join('');
  if (html !== definitionsShown) $('guide-content').innerHTML = definitionsShown = html;
}
