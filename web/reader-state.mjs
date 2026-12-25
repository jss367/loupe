// The reader page's shared state and the small helpers every reader module uses.
/** @import {Judge, ListedRecord, Meta, RecordDetail} from './server-data' */
import {MAX_MARKS} from './record-search.mjs';
import {MAX_COLOR_TOKENS} from './message-text.mjs';
// logEvent comes from events.js, which index.html loads first.
export const {logEvent} = window;
// Elements are typed as any, because this code's bugs are rarely about which kind of element it has.
/** @type {(id: string) => any} */
export const $ = id => document.getElementById(id);
// A table row is a fifth as tall as a card, so a page of the table holds more records.
export const PAGE_SIZES = {cards: 50, table: 200};
export const state = {
  // Every record in the collection, those the server's search returned, and those the list shows.
  /** @type {ListedRecord[]} */
  catalog: [],
  /** @type {ListedRecord[]} */
  whole: [],
  /** @type {ListedRecord[]} */
  candidates: [],
  /** @type {ListedRecord[]} */
  records: [],
  // Every repeat of each case that more than one record names, by case name.
  /** @type {Map<string, ListedRecord[]>} */
  cases: new Map(),
  // The open record's ID, the message picked in it, and the record itself once it loads.
  /** @type {string | null} */
  id: null,
  /** @type {number | null} */
  message: null,
  /** @type {RecordDetail | null} */
  record: null,
  /** @type {Meta | null} */
  meta: null,
  // Each record's paired trajectory, by record ID.
  /** @type {Map<string, ListedRecord> | null} */
  pairs: null,
  // The judges the records or a results file supply, and the one the reader follows.
  /** @type {Judge[]} */
  judges: [],
  /** @type {Judge | null} */
  judge: null,
  page: 0, pageSize: PAGE_SIZES.cards, tab: 'conversation', expanded: false, request: 0,
  detailRequest: 0, match: -1, marks: [], reviews: Object.create(null), hideLabels: false, keepOutline: true, outlined: null,
  patterns: [], scope: {roles: [], tools: [], regex: false}, query: null, comparison: null, comparisonName: '', fileMode: 'import',
  segments: new Map(), segmentId: 0, highlightJobs: {list: null, conversation: null},
  layers: [], key: null, keyOpen: false, fields: [],
  view: 'conversation', markBudget: MAX_MARKS, colorBudget: MAX_COLOR_TOKENS, truncated: {list: false, conversation: false},
  // Whether the list is a table instead of cards, and whether the collection has more than one split or dataset.
  table: false, several: {splits: false, datasets: false},
};
try {
  state.hideLabels = localStorage.getItem('loupe-hide-labels') === 'true';
  state.keepOutline = localStorage.getItem('loupe-keep-outline') !== 'false';
  state.keyOpen = localStorage.getItem('loupe-answer-key-open') === 'true';
  $('judge-summary').open = localStorage.getItem('loupe-judge-open') === 'true';
  state.table = localStorage.getItem('loupe-list-view') === 'table';
} catch { notify('Browser storage is unavailable. Export your reviews before leaving.', true); }
if (state.table) state.pageSize = PAGE_SIZES.table;
// Dataset labels are shown unless the reader hides them or the file has none.
export const labelsShown = () => !state.hideLabels && state.meta?.has_labels !== false;
// Work in flight that a reload or a dataset switch would lose, and the
// collection this tab shows. The review, layer, notebook, and dataset modules
// all update these, so they share one object.
export const activity = {
  // A reload would lose reviews waiting to be stored and abort this tab's own
  // open, so this tab switches only once both are done. Until then it keeps
  // saving reviews for the collection it shows, under that collection's key.
  reopenRequested: false, writeFailed: false, importing: 0,
  // Review writes queued or running, including imports, which add nothing to pendingReviews.
  reviewWrites: 0,
  layersUnsaved: false, layerWrites: 0, layerImports: 0,
  // The ID of the server collection this tab loaded; every open gets a new one.
  shownCollection: null,
};
export function notify(message, error = false) {
  $('app-status').textContent = message;
  $('app-status').classList.remove('hidden');
  $('app-status').classList.toggle('error', error);
  logEvent('notice', {message, error});
}
export async function api(path, options) {
  const pinned = /^\/api\/(meta|records|pairs|views|brief|catalog\/named-splits)(?:[/?]|$)/.test(path);
  const response = await fetch(pinned && window.loupePath ? window.loupePath(path) : path, options);
  if (response.status === 410 && path === '/api/meta') await window.recoverInvestigation();
  if (!response.ok) {
    let detail = '';
    try { detail = (await response.json()).error || ''; } catch { /* Non-JSON error body. */ }
    throw Error(detail || 'Unable to load data (' + response.status + ').');
  }
  return response.json();
}
export function download(content, filename, type) {
  const url = URL.createObjectURL(new Blob([content], {type}));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function storePreference(key, value) {
  try { value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value); } catch { /* Session preference still works. */ }
}
// A mouse press on one control can end the edit in another: the field being typed in loses the focus, and its blur
// or change handler runs during the mousedown, before the click. If that handler redraws what is under the pointer,
// the element the press began on is gone and the browser sends no click. `afterPress` draws at once unless a press
// that began inside `container` is still down. It then draws once the press has ended and its click has been handled.
/** @type {Node | null} */
let pressed = null;
/** @type {Map<Element, () => void>} */
const delayed = new Map();
function endPress() {
  pressed = null;
  if (!delayed.size) return;
  // The click follows the mouseup in the same task, so a timer runs after its handlers.
  setTimeout(() => {
    for (const [container, draw] of [...delayed]) {
      if (delayed.get(container) !== draw) continue;
      delayed.delete(container);
      draw();
    }
  });
}
document.addEventListener('mousedown', event => { if (event.button === 0) pressed = /** @type {Node} */ (event.target); }, true);
// A press can also end without a mouseup here: as a drag, in a menu, or with the pointer in another window.
for (const type of ['mouseup', 'dragend', 'contextmenu']) document.addEventListener(type, endPress, true);
window.addEventListener('blur', event => { if (event.target === window) endPress(); });
/** @param {Element} container @param {() => void} draw */
export function afterPress(container, draw) {
  if (pressed?.isConnected && container.contains(pressed)) { delayed.set(container, draw); return; }
  delayed.delete(container);
  draw();
}
