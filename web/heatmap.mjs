// Draws a coverage heatmap from heatmapView in heatmap-model.mjs: a legend,
// then a table with one row per value of the row field and one column per
// value of the column field. Styles are in heatmap.css. Each cell carries its
// hover text in data-tip, one line per line of text, for the page's tooltip.
import {LEVELS, NO_VALUE, cellTip, legendScale, shown} from './heatmap-model.mjs';
/** @import {heatmapView} from './heatmap-model.mjs' */

const el = (tag, className = '', text = '') => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== '') node.textContent = text;
  return node;
};
const lineName = line => line.value === null ? 'Other (' + line.folded + ' values)' : shown(line.value);

/**
 * @param {ReturnType<typeof heatmapView>} view
 * @param {{rowField: string, columnField: string, noun?: string, href?: (cell: any) => string | null}} options
 *   `href` gives the link a cell opens, or null for a cell that opens nothing.
 */
export function heatmapElement(view, {rowField, columnField, noun = 'records', href = () => null}) {
  const box = el('div', 'heatmap-box');
  box.append(legend(view));
  const scroll = el('div', 'heat-scroll'), table = el('table', 'heatmap');
  scroll.tabIndex = 0;
  scroll.setAttribute('role', 'region');
  scroll.setAttribute('aria-label', rowField + ' by ' + columnField);
  const head = table.createTHead().insertRow();
  const corner = el('th', 'corner');
  corner.append(el('span', 'corner-rows', rowField), el('span', 'corner-columns', columnField + ' →'));
  head.append(corner);
  for (const column of view.columns) {
    const th = el('th', 'col' + (column.value === NO_VALUE ? ' no-value' : ''));
    th.scope = 'col';
    th.title = lineName(column) + ': ' + column.total.toLocaleString('en') + ' ' + noun;
    th.append(el('span', '', lineName(column)));
    head.append(th);
  }
  const all = el('th', 'col total');
  all.scope = 'col';
  all.append(el('span', '', 'All'));
  head.append(all);
  const body = table.createTBody();
  view.rows.forEach((row, i) => {
    const tr = body.insertRow(), th = el('th', 'row' + (row.value === NO_VALUE ? ' no-value' : ''), lineName(row));
    th.scope = 'row';
    th.title = lineName(row) + ': ' + row.total.toLocaleString('en') + ' ' + noun;
    tr.append(th);
    for (const [j, cell] of view.cells[i].entries()) {
      const td = el('td', 'cell kind-' + cell.kind + (cell.level ? ' heat-' + cell.level : '') + (cell.thin ? ' thin' : ''));
      const tip = cellTip(cell, {rowField, columnField, noun});
      const link = cell.count && cell.row !== null && cell.column !== null ? href(cell) : null;
      const mark = el(link ? 'a' : 'span', 'mark', cell.text);
      if (link) mark.href = link;
      else mark.setAttribute('role', 'img');
      // The grid is one tab stop: the first mark holds it, and the arrow keys move it between marks.
      mark.tabIndex = i === 0 && j === 0 ? 0 : -1;
      mark.setAttribute('aria-label', tip.join(', ') + (cell.thin ? ', thin' : ''));
      td.dataset.tip = tip.join('\n') + (cell.thin ? '\nFewer than ' + view.thin.toLocaleString('en') + ' ' + noun : '');
      td.append(mark);
      tr.append(td);
    }
    tr.append(el('td', 'total', row.total.toLocaleString('en')));
  });
  table.addEventListener('keydown', event => moveFocus(table, event));
  // A mark focused by any means, such as a click, takes the grid's tab stop.
  table.addEventListener('focusin', event => {
    const mark = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (event.target).closest?.('.mark'));
    if (!mark) return;
    for (const held of table.querySelectorAll('.mark[tabindex="0"]')) /** @type {HTMLElement} */ (held).tabIndex = -1;
    mark.tabIndex = 0;
  });
  scroll.append(table);
  box.append(scroll);
  return box;
}

const STEPS = {ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0]};
// Moves the grid's tab stop to the next mark in the arrow's direction, or to the start or end of the row on Home and End.
function moveFocus(table, event) {
  const mark = /** @type {HTMLElement} */ (event.target).closest?.('.mark');
  if (!mark || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const rows = [...table.tBodies[0].rows].map(tr => [...tr.querySelectorAll('.mark')]);
  const r = rows.findIndex(row => row.includes(mark)), c = rows[r].indexOf(mark);
  const width = rows[r].length;
  const [nr, nc] = event.key === 'Home' ? [r, 0] : event.key === 'End' ? [r, width - 1]
    : STEPS[event.key] ? [r + STEPS[event.key][0], c + STEPS[event.key][1]] : [];
  if (nr === undefined) return;
  event.preventDefault();
  const next = rows[nr]?.[nc];
  next?.focus();
}

// Fewer ▢▢▢▢▢ More (log scale, max N), or the highest share of a row, then the thin cells, listed on request.
function legend(view) {
  const box = el('div', 'heat-legend');
  const scale = el('span', 'heat-scale');
  scale.append('Fewer ');
  for (let level = 1; level <= LEVELS; level++) scale.append(el('i', 'heat-' + level));
  scale.append(' More', el('span', 'heat-note', ' ' + legendScale(view)));
  const keys = el('span', 'heat-keys');
  keys.append(el('i', 'heat-key hatched'), 'None', el('i', 'heat-key gray'), 'No value');
  box.append(scale, keys);
  const thin = el('details', 'heat-thin');
  const count = view.thinCells.length;
  const summary = el('summary');
  summary.append(el('i', 'heat-key ring'), count.toLocaleString('en') + (count === 1 ? ' thin cell' : ' thin cells') +
    ', with fewer than ' + view.thin.toLocaleString('en') + ' ' + (view.thin === 1 ? 'record' : 'records'));
  thin.append(summary);
  if (count) {
    const list = el('ul');
    for (const cell of view.thinCells) list.append(el('li', '', shown(cell.row) + ' × ' + shown(cell.column) + ': ' + cell.count.toLocaleString('en')));
    thin.append(list);
  } else thin.classList.add('none');
  box.append(thin);
  return box;
}

/** Shows a cell's data-tip in `tip` while the pointer or the keyboard is on it, for a page without its own handler. */
export function heatmapTips(container, tip) {
  const place = (target, x, y) => {
    tip.replaceChildren(...target.dataset.tip.split('\n').map((line, i) => el(i ? 'span' : 'b', '', line)));
    tip.classList.remove('hidden');
    tip.style.left = Math.max(8, Math.min(x + 14, innerWidth - tip.offsetWidth - 8)) + 'px';
    tip.style.top = (y + 14 + tip.offsetHeight > innerHeight ? y - tip.offsetHeight - 10 : y + 14) + 'px';
  };
  container.addEventListener('mousemove', event => {
    const target = event.target.closest?.('[data-tip]');
    if (target) place(target, event.clientX, event.clientY);
    else tip.classList.add('hidden');
  });
  container.addEventListener('mouseleave', () => tip.classList.add('hidden'));
  container.addEventListener('focusin', event => {
    const target = event.target.closest?.('[data-tip]');
    if (!target) return;
    const box = target.getBoundingClientRect();
    place(target, box.left, box.bottom - 6);
  });
  container.addEventListener('focusout', () => tip.classList.add('hidden'));
}
