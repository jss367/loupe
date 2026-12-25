// The address: browsing filters in the query string, the open trajectory and
// message in the hash, and links to cited evidence or an annotation.
import {parseHash, recordHash} from './reader-format.mjs';
import {$, logEvent, state} from './reader-state.mjs';
import {browseOptions, fillFieldValues, selectRecord} from './record-list.mjs';
import {jumpToMessage} from './conversation.mjs';
const initialParams = new URLSearchParams(location.search);
export const linkedEvidence = {key: initialParams.get('evidence'), record: parseHash(location.hash).id};
export const linkedFinding = {layer: initialParams.get('layer'), id: initialParams.get('annotation'), record: parseHash(location.hash).id};
const URL_FIELDS = {layer: 'layer-filter', finding: 'finding-filter', q: 'search', regex: 'regex', label: 'label', split: 'split', named: 'named-split', dataset: 'dataset', examples: 'examples', saved: 'saved-only', review: 'review-filter', tag: 'tag-filter', field: 'field-filter', value: 'field-value', minm: 'min-messages', mint: 'min-tools', sort: 'sort', judge: 'judge-pick', jc: 'judge-samples', jt: 'judge-threshold', jp: 'judge-positive', by: 'judge-by', smin: 'score-min', smax: 'score-max', mmin: 'messages-min', mmax: 'messages-max', tmin: 'tools-min', tmax: 'tools-max', group: 'group-repeats', where: 'where-filter'};
export const URL_DEFAULTS = {sort: 'source', minm: '0', mint: '0', jc: 'mean'};
let loggedView = null;
// A control's value when it differs from its default, and '' otherwise.
function changedValue(key) {
  const control = $(URL_FIELDS[key]);
  const value = control.type === 'checkbox' ? (control.checked ? '1' : '') : control.value;
  return value !== (URL_DEFAULTS[key] ?? '') ? value : '';
}
// The chosen judge, how its samples combine, its threshold, positive label, and breakdown field are settings, and
// grouping repeats is a way to show the list, so Reset filters leaves them alone.
export const filtersChanged = () => Object.keys(URL_FIELDS).some(key => !['judge', 'jc', 'jt', 'jp', 'by', 'group'].includes(key) && changedValue(key));
export function syncUrl() {
  const params = new URLSearchParams();
  for (const key of Object.keys(URL_FIELDS)) {
    const value = changedValue(key);
    // An explicit empty value selects missing records; omitting it would restore
    // the field's first option on reload. Nonempty record text stays literal.
    if (value || key === 'value' && $('field-filter').value) params.set(key, value);
  }
  // A second field filter repeats field and value, as the server's record queries do.
  if (browseOptions().fields.length) {
    params.append('field', $('field-filter-2').value);
    params.append('value', $('field-value-2').value);
  }
  if (linkedFinding.id && linkedFinding.record === state.id && linkedFinding.layer === params.get('layer')) {
    params.set('annotation', linkedFinding.id);
  }
  if (linkedEvidence.key && linkedEvidence.record === state.id) params.set('evidence', linkedEvidence.key);
  if (initialParams.has('pin')) params.set('pin', initialParams.get('pin'));
  const query = params.size ? '?' + params : '';
  history.replaceState(null, '', location.pathname + query + (state.id ? recordHash(state.id, state.message) : ''));
  document.dispatchEvent(new CustomEvent('loupe-view'));
  // The address holds every browsing filter and the open trajectory and message, so it is the view.
  const view = location.search + location.hash;
  if (view !== loggedView) logEvent('view', {url: loggedView = view, results: state.records.length});
}
export function restoreUrl(keys = Object.keys(URL_FIELDS)) {
  const params = new URLSearchParams(location.search);
  let serverSide = false;
  for (const key of keys) {
    const id = URL_FIELDS[key];
    if (!params.has(key)) continue;
    const control = $(id);
    let value = params.get(key);
    if (control.type === 'checkbox') control.checked = value === '1';
    else if (control.tagName === 'SELECT') {
      // Older addresses name a judgment filter by the judgment alone.
      const offered = option => [...control.options].some(found => found.value === option);
      if (key === 'review' && !offered(value) && offered('verdict:' + value)) value = 'verdict:' + value;
      if (key === 'layer' && value && ![...control.options].some(option => option.value === value)) {
        control.add(new Option('Import layer to view: ' + value, value));
      }
      if (![...control.options].some(option => option.value === value && !option.hidden)) continue;
      control.value = value;
    } else if (['smin', 'smax', 'mmin', 'mmax', 'tmin', 'tmax'].includes(key)) {
      // The ends of a judge score, message, or tool-call range are numbers; anything else is left out.
      if (value.trim() === '' || !Number.isFinite(Number(value))) continue;
      control.value = value;
    } else control.value = value;
    // The value list depends on the field, which the address names first.
    if (key === 'field') fillFieldValues();
    if (['q', 'regex', 'label', 'split', 'named', 'dataset', 'examples', 'smin', 'smax', 'mmin', 'mmax', 'tmin', 'tmax'].includes(key)) serverSide = true;
    // The Named split filter sits under More filters, which opens so the filter that hides records is in sight.
    if (key === 'named' && value) $('advanced-filters').open = true;
  }
  const [, field] = params.getAll('field'), [, value = ''] = params.getAll('value');
  if (keys.includes('field') && field && $('field-filter').value && [...$('field-filter-2').options].some(option => option.value === field && !option.disabled)) {
    $('field-filter-2').value = field;
    fillFieldValues(value, '-2');
  }
  return serverSide;
}
// Follows links opened while Loupe is already showing, including message links.
async function openHash() {
  const {id, message} = parseHash(location.hash);
  if (!id || !state.catalog.some(record => record.id === id)) return;
  if (id !== state.record?.id) {
    await selectRecord(id);
    if (state.record?.id !== id) return;
  }
  if (message !== null) jumpToMessage(message);
  else if (state.message !== null) {
    // A plain record link, such as history back from a message link, clears
    // the message so later re-renders do not write it back into the URL.
    state.message = null;
    $('conversation').scrollTop = 0;
    syncUrl();
  }
}
window.addEventListener('hashchange', openHash);
