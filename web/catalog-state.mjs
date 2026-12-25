// The catalog page's shared state and the helpers every part of the page uses: the server's catalog API, the status
// line, the addresses of a dataset's page, and the redraw that each part asks for.
import {THIN} from './heatmap-model.mjs';
// Elements are typed as any, because this code's bugs are rarely about which kind of element it has.
/** @type {(id: string) => any} */
export const $ = id => document.getElementById(id);
// view counts project switches; a reply to a request made before the latest switch is stale.
// changed is when the file shown last changed.
// editor counts openings of the editor, so a reply to an earlier opening leaves the form alone.
// detail names the dataset whose page is shown, as ?dataset= in the URL; null shows the list.
// compare names the dataset that page is charted against, as ?compare=; null means its parents and '' means nothing.
// overview is true while every counted dataset is charted together (?overview); picked lists the datasets
// charted there by color slot, as ?show= in the URL, with null for a freed slot, or is null before any choice.
// notes holds the text typed into each dataset's notes box until the file holds it.
// lost holds notes typed for a dataset that left the catalog before they were saved, until they are dismissed.
// overviewSort is the overview table's sort, {column, descending}, or null for the order the datasets came in.
// splits holds the named splits of the dataset whose page is shown, under the key of the file version they were read for.
// definitions holds the catalog file's field_definitions: what each value of a dataset field, such as role, means.
// The coverage heatmap names the catalog dataset as an axis with this, as field_values.py does.
export const DATASET_AXIS = '@dataset';
export const state = {project: null, path: null, view: 0, changed: -1, editor: 0, version: null, datasets: [], definitions: {}, checks: {}, counts: {}, splits: null,
  notes: {}, lost: [], running: {}, editing: null, title: 'Loupe · Datasets', detail: new URLSearchParams(location.search).get('dataset'),
  /** @type {{column: string, descending: boolean} | null} */ overviewSort: null,
  compare: new URLSearchParams(location.search).get('compare'), ...readOverview(new URLSearchParams(location.search))};
export function readOverview(params) {
  // An empty show= is a freed slot, so a lone one means every dataset was unchecked.
  const picked = params.getAll('show').map(name => name || null);
  return {overview: params.has('overview'), picked: picked.length ? picked : null, heat: readHeat(params)};
}
// The coverage heatmap's choices on the Compare all page, as h* in the URL: the field down the side and the one across,
// whether it sums every counted dataset or the checked ones, what its cells show, and its thin-cell threshold.
function readHeat(params) {
  const thin = Number(params.get('hthin'));
  return {rows: params.get('hrows') ?? DATASET_AXIS, columns: params.get('hcols') ?? 'label', all: params.get('hset') === 'all',
    share: params.get('hcells') === 'row', thin: Number.isInteger(thin) && thin > 0 ? thin : THIN};
}
export const request = () => ({view: state.view});
export const PROJECT_KEY = 'loupe-catalog-project';

export function notify(text, error = false) {
  $('status').textContent = text;
  $('status').classList.toggle('error', error);
  $('status').classList.toggle('hidden', !text);
}
// keepalive lets a request finish after the page is left.
export async function post(action, body, keepalive = false) {
  // The custom header needs a CORS preflight the server never grants, so other sites cannot post.
  const response = await fetch('/api/catalog/' + action, {method: 'POST', body: JSON.stringify({project: state.project, ...body}),
    headers: {'Content-Type': 'application/json', 'X-Loupe-Open': '1'}, keepalive});
  let result = {};
  try { result = await response.json(); } catch { /* Non-JSON error body. */ }
  if (!response.ok) throw Object.assign(Error(result.error || 'Request failed (' + response.status + ').'), {status: response.status});
  return result;
}
// render, in catalog.mjs, draws the page from state. It draws the other parts, so they cannot import it, and they
// ask for a redraw through this one instead; catalog.mjs sets hooks.render before anything draws.
export const hooks = {render: () => {}};
export const render = () => hooks.render();
// The address of a dataset's page, or of the list when name is null, with the dataset it is compared with.
export function datasetHref(name, compare = null) {
  const url = new URL(location.href);
  if (name == null) url.searchParams.delete('dataset');
  else url.searchParams.set('dataset', name);
  if (name == null || compare == null) url.searchParams.delete('compare');
  else url.searchParams.set('compare', compare);
  url.searchParams.delete('overview');
  url.searchParams.delete('show');
  return url.pathname + url.search;
}
// The coverage heatmap: records counted by two fields, summed over the checked datasets or every counted one.
// The server reads the field values each count recorded, so no dataset is loaded. Replies are kept by what they
// answer, so a new threshold or share redraws without asking again, and a finished count clears them. `result` is
// the last reply and `drawn` is the request it answered. The grid is drawn only from a reply to the fields now
// chosen, so a reply to earlier fields never shows under the new fields' names.
export const coverage = {names: /** @type {string[]} */ ([]), counted: 0, cache: new Map(), counting: false, result: null, drawn: ''};
