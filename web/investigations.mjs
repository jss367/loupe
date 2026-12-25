// Investigations keep record IDs, provenance and a draft locally. The server
// holds only a temporary read view. The dataset notebook owns judgments.
import {$, activity, api, download, notify, state} from './reader-state.mjs';
import {importedSelection, investigationKey, savedInvestigations, overlap, progress, sampleIds} from './investigation-model.mjs';
import {busy, reopenWhenIdle} from './dataset-open.mjs';
import {loadStoredReviews, makeNotebook, mergeNotebook, missingQuote, nextUnjudged, validateNotebook} from './model.mjs';
import {applyFilters, selectRecord} from './record-list.mjs';
import {knownRecords, preserveSavedJudgments, renderReview, reviewKey, selectedQuote, updateProgress, writeReviews} from './reviews.mjs';
import {compareMonitors} from './judge.mjs';

const initial = new URLSearchParams(location.search);
const returning = initial.get('comparison');
const current = () => state.meta.scope?.investigation;
const draftKey = (id = current()) => 'loupe.draft.' + (id || 'dataset.' + state.meta.revision);
const positionKey = id => 'loupe.position.' + id;
const idsOf = rows => rows.map(row => row.id);
const count = n => n.toLocaleString();
const post = body => ({method:'POST', headers:{'Content-Type':'application/json', 'X-Loupe-Open':'1'}, body:JSON.stringify(body)});
function element(tag, text, className = '') {
  return Object.assign(document.createElement(tag), {textContent:text, className});
}
function button(text, run) {
  return Object.assign(element('button', text), {type:'button', onclick:run});
}
function status(id, text, error = false) {
  $(id).textContent = text;
  $(id).classList.toggle('error', error);
  if (id === 'draft-status') $('draft-raw').hidden = !error;
}
function read(id) {
  const item = JSON.parse(localStorage.getItem(investigationKey + id) || 'null');
  return item?.id === id && item.revision === state.meta.revision && item.source === state.meta.source && Array.isArray(item.ids) ? item : null;
}
function settings() {
  const params = new URLSearchParams(location.search);
  params.delete('pin');
  return params;
}
function describeSettings(query) {
  const titles = {q:'Search', regex:'Regular expression', saved:'Bookmarks only', named:'Named split',
    minm:'Minimum messages', mint:'Minimum tool calls', jt:'Score cutoff', jp:'Positive label',
    jc:'Combine samples', by:'Group by', smin:'Minimum score', smax:'Score below', mmin:'Minimum messages',
    mmax:'Messages below', tmin:'Minimum tool calls', tmax:'Tool calls below', group:'Group repeats'};
  return [...new URLSearchParams(query)].map(([key,value]) => {
    const title = titles[key] || key.slice(0,1).toUpperCase() + key.slice(1);
    if (['saved','regex','group','examples'].includes(key)) return title;
    return title + ' ' + (value || '(no value)');
  }).join(' · ');
}
function scopeText() {
  const scope = state.meta.scope;
  return (scope?.name && !state.hideLabels ? scope.name : state.meta.title) + ' · ' +
    count(state.catalog.length) + ' of ' + count(state.whole.length) + ' records';
}
function renderBar() {
  $('scope-title').textContent = current() ? (state.hideLabels ? 'Investigation' : state.meta.scope.name) : state.meta.scope ? 'Pinned dataset' : '';
  $('scope-title').hidden = !state.meta.scope;
  $('scope-details').textContent = count(state.records.length) + ' of ' + count(state.catalog.length) +
    (current() ? ' in queue · ' + count(state.whole.length) + ' total' : ' records');
  $('draft-open').hidden = state.hideLabels;
  $('save-selection').disabled = !state.records.length;
  if (current() && state.id && state.records.length) {
    try { localStorage.setItem(positionKey(current()), location.hash); } catch { /* The saved set is still available. */ }
  }
}
const identify = (scope = false) => api('/api/views', post({action:'identify', collection:state.meta.collection_id, scope}));
async function activate(item = null, keep = false, compare = '') {
  if (busy()) throw Error('Finish saving reviews and layers before changing the selection.');
  const body = {collection:state.meta.collection_id, revision:state.meta.revision,
    investigation:item?.id, name:item?.name, ids:item?.ids};
  if (item && !item.binding) {
    item.binding = await identify();
    localStorage.setItem(investigationKey + item.id, JSON.stringify(item));
  }
  const {view, recent} = await api('/api/views', post({...body,binding:item?.binding}));
  if (busy()) throw Error('Finish saving before changing the selection.');
  const params = keep ? settings() : new URLSearchParams();
  if (item) {
    localStorage.setItem('loupe.pin.' + view, JSON.stringify({id:item.id, recent}));
    const original = new URLSearchParams(item.filters);
    for (const key of ['judge','jp','jt','jc','by']) if (original.has(key)) params.set(key, original.get(key));
  }
  if (compare) params.set('comparison', compare);
  params.set('pin', view);
  const hash = keep ? location.hash : item ? localStorage.getItem(positionKey(item.id)) || '' : '';
  location.assign('/?' + params + (hash.startsWith('#') ? hash : ''));
}
function reviewSummary(ids) {
  const {judged, evidence, tags} = progress(ids, state.reviews);
  return count(judged) + ' of ' + count(ids.length) + ' judged · ' + count(evidence) + ' with evidence' +
    tags.map(([tag, n]) => ' · ' + tag + ' (' + count(n) + ')').join('');
}
async function exportInvestigation(item) {
  if (busy()) throw Error('Finish saving before exporting.');
  const binding = await identify();
  if (item.binding && binding.loupe_sha256 !== item.binding.loupe_sha256) throw Error('The original dataset has changed.');
  const stored = localStorage.getItem(reviewKey());
  const latest = stored ? loadStoredReviews(JSON.parse(stored), state.meta, knownRecords()) : {};
  const selected = item.ids.filter(id => Object.hasOwn(latest,id)).map(id => latest[id]);
  const {name, ids, population, seed, context, comparison, filters} = item;
  const investigation = {name, ids, population, seed, context, comparison, filters, binding,
    position:localStorage.getItem(positionKey(item.id)) || '', draft:localStorage.getItem(draftKey(item.id)) || ''};
  download(JSON.stringify({...makeNotebook(selected,state.meta), investigation}), 'investigation.json','application/json');
}
async function importInvestigation(file) {
  if (!file) return;
  activity.importing++;
  try {
    if (file.size > 16 * 1024 * 1024) throw Error('Investigation must be smaller than 16 MB.');
    const notebook = JSON.parse(await file.text()), known = knownRecords();
    const entries = validateNotebook(notebook,state.meta,known);
    const selection = importedSelection(notebook.investigation,known,await identify());
    const selected = new Set(selection.ids);
    if (entries.some(entry => !selected.has(entry.id))) throw Error('A review is outside the investigation.');
    const missing = await missingQuote(entries.filter(entry => entry.evidence_quotes), async id => {
      const record = await api('/api/records/' + encodeURIComponent(id) + (state.meta.scope ? '?whole=1' : ''));
      return record.display_messages ?? record.trajectory.messages;
    });
    if (missing) throw Error('An evidence quote does not match its message. No reviews were imported.');
    const id = crypto.randomUUID();
    const item = {...selection, id, created:Date.now(), source:state.meta.source, revision:state.meta.revision};
    const keys = [positionKey(id),draftKey(id),investigationKey + id];
    let result;
    try {
      localStorage.setItem(keys[0],notebook.investigation.position);
      localStorage.setItem(keys[1],notebook.investigation.draft);
      localStorage.setItem(keys[2],JSON.stringify(item));
      if (entries.length) result = await writeReviews(latest => mergeNotebook(notebook,latest,state.meta,known));
    } catch (error) {
      for (const key of keys) localStorage.removeItem(key);
      throw error;
    }
    if (result) {
      preserveSavedJudgments();
      updateProgress();
      if (state.record) renderReview();
      await applyFilters();
    }
    showList();
    status('research-notice','Imported a new investigation. ' + (result ? 'Reviews imported: ' + result.imported + '. Local reviews kept: ' + result.kept + '.' : ''));
  } catch (error) { status('research-notice',error.message,true); }
  finally {
    $('research-file').value = '';
    activity.importing--;
    reopenWhenIdle();
  }
}
function showList() {
  const list = $('research-list');
  list.replaceChildren();
  const items = savedInvestigations(state.meta);
  const selection = idsOf(state.records);
  if (!items.length) list.append(element('p', 'No saved investigations yet.'));
  for (const item of items) {
    const row = element('section', '', 'research-item');
    row.append(element('strong', state.hideLabels ? 'Saved investigation · ' + new Date(item.created).toLocaleString() : item.name),
      element('p', reviewSummary(item.ids)));
    if (!state.hideLabels) {
      if (item.context) row.append(element('p', item.context));
      if (item.filters) row.append(element('p', 'Reader settings · ' + describeSettings(item.filters)));
    }
    if (item.seed != null) row.append(element('p', 'Sample of ' + item.ids.length + ' from ' + item.population + ' · seed ' + item.seed));
    const actions = element('div', '', 'research-actions');
    const attempt = run => async () => {
      try { await run(); } catch (error) { status('research-notice', error.message, true); }
    };
    actions.append(button('Resume', attempt(() => activate(item))));
    if (!state.hideLabels) actions.append(button('Export investigation', attempt(() => exportInvestigation(item))));
    if (item.comparison && !state.hideLabels) actions.append(button('Return to comparison', attempt(async () => {
      if (current()) return activate(null, false, item.id);
      $('investigations').close();
      await compareMonitors(item.comparison);
    })));
    const match = element('p', '');
    actions.append(button('Compare membership', () => {
      const result = overlap(selection, item.ids);
      match.textContent = count(result.shared) + ' shared · ' + count(result.first) + ' only in the current results · ' + count(result.second) + ' only in this investigation';
    }));
    if (item.id !== current()) actions.append(button('Delete', attempt(() => {
      if (!confirm('Delete this investigation and its brief draft? Dataset reviews will stay.')) return;
      for (const key of [investigationKey + item.id, draftKey(item.id), positionKey(item.id)]) localStorage.removeItem(key);
      showList();
    })));
    row.append(actions, match);
    list.append(row);
  }
}
function investigate(rows = state.records, context = '', comparison = null, sample = false) {
  const ids = idsOf(rows), params = settings();
  // The default threshold can change when the observed range narrows.
  if (!state.hideLabels && state.judge) {
    for (const [key, id] of [['jt','judge-threshold'],['jp','judge-positive'],['jc','judge-samples'],['judge','judge-pick']]) {
      if ($(id).value) params.set(key,$(id).value);
    }
  }
  const filters = params.toString();
  $('research-transfer').hidden = state.hideLabels;
  $('research-source').textContent = (context || scopeText()) + ' · ' + count(ids.length) + ' selected';
  $('research-save').reset();
  $('research-name').value = context.slice(0,120);
  $('research-size').max = ids.length;
  if (sample) $('research-size').value = Math.min(20, ids.length);
  $('research-save').hidden = !ids.length;
  status('research-notice', state.judge?.file ? 'Imported scores stay in this tab. Reload the scores on the full dataset to revisit this comparison.' : '');
  try { showList(); } catch { status('research-notice','Browser storage is unavailable.',true); }
  $('research-save').onsubmit = async event => {
    event.preventDefault();
    $('research-submit').disabled = true;
    try {
      const name = $('research-name').value.trim();
      if (!name) throw Error('Enter an investigation name.');
      const size = $('research-size').valueAsNumber, seed = Number.isNaN(size) ? null : $('research-seed').valueAsNumber;
      const item = {binding:await identify(), id:crypto.randomUUID(), name, created:Date.now(), revision:state.meta.revision, source:state.meta.source,
        ids:seed === null ? ids : sampleIds(ids, size, seed), population:ids.length, seed, filters, context, comparison};
      localStorage.setItem(investigationKey + item.id, JSON.stringify(item));
      await activate(item);
    } catch (error) {
      status('research-notice', error.message, true);
    } finally { $('research-submit').disabled = false; }
  };
  $('investigations').showModal();
  $('research-name').focus();
}
let lastDraft = '';
function writeDraft() {
  try {
    if ((localStorage.getItem(draftKey()) || '') !== lastDraft) {
      status('draft-status','Another tab edited this draft. Download your version before reopening the saved one.', true);
      return;
    }
    localStorage.setItem(draftKey(), $('draft-text').value);
    lastDraft = $('draft-text').value;
    status('draft-status','Draft saved in this browser.');
  } catch { status('draft-status','Draft could not be saved. Download a copy before closing.',true); }
}
function append(text) {
  const editor = $('draft-text');
  editor.value += (editor.value.trim() ? '\n\n' : '') + text;
  editor.scrollTop = editor.scrollHeight;
  writeDraft();
}
function draft(text = '') {
  if (state.hideLabels) return;
  $('draft-context').textContent = scopeText();
  $('draft-cite').disabled = !state.record;
  status('draft-status','');
  try { lastDraft = $('draft-text').value = localStorage.getItem(draftKey()) || ''; }
  catch { status('draft-status','Browser storage unavailable. Download before leaving.',true); }
  $('draft-dialog').showModal();
  if (text) append(text);
  $('draft-text').focus();
}
function quotation(id, item) {
  return '“' + item.quote.replace(/\s+/g,' ') + '” [[' + id + '/m' + (item.message + 1) + ']]';
}
async function checkDraft(action) {
  const text = $('draft-text').value;
  try {
    const result = await api('/api/brief', post({text, name:'findings.md', bind:true, preview:action !== 'open'}));
    if (text !== $('draft-text').value) return;
    const problems = result.problems.map(problem => problem.message);
    status('draft-status', result.resolved + ' of ' + result.citations + ' citations resolved · ' +
      result.found + ' of ' + result.quotations + ' quotations found. ' +
      (result.comparisons ? 'Monitor comparisons verified: ' + result.comparisons + '. ' : '') + 'Other counts and conclusions need human review.' +
      (problems.length ? '\n' + problems.join('\n') : ''), Boolean(problems.length));
    if (problems.length) return;
    if (action === 'download') download(result.bound_text, 'findings.md','text/markdown');
    if (action === 'open') location.assign(window.loupePath('/brief'));
  } catch (error) { status('draft-status',error.message,true); }
}
function commands() {
  const dialog = $('command-dialog'), input = $('command-query'), list = $('command-list');
  const next = nextUnjudged(state.records, state.reviews, state.id, {direction:1,wrap:true});
  const choices = [
    ['Save or resume an investigation', () => investigate()],
    ['Review a random sample', () => investigate(state.records,'',null,true), state.records.length > 0],
    ['Next record needing a judgment', () => selectRecord(next), Boolean(next)],
    ['Compare monitors', () => $('compare-monitors').click(), !state.hideLabels && !$('compare-monitors').classList.contains('hidden')],
    ['Find judge disagreements', () => { $('review-filter').value = 'judges-differ'; $('review-filter').dispatchEvent(new Event('change')); }, !state.hideLabels && state.judges.length > 1],
    ['Write a findings brief', () => draft(), !state.hideLabels],
    ['Break down records by field', () => $('breakdown-link').click(), !state.hideLabels],
    ['Show or hide dataset labels', () => $('hide-labels').click()],
    ['Open another dataset', () => $('open-dataset').click()],
    ['Show keyboard shortcuts', () => $('open-shortcuts').click()],
  ];
  function render() {
    const words = input.value.toLowerCase().trim().split(/\s+/);
    list.replaceChildren();
    for (const [label, run, enabled] of choices) {
      if (enabled === false || !words.every(word => String(label).toLowerCase().includes(word))) continue;
      list.append(button(label, () => { dialog.close(); if (typeof run === 'function') run(); }));
    }
    if (!list.childElementCount) list.textContent = 'No matching command.';
  }
  input.value = '';
  input.oninput = render;
  input.form.onsubmit = event => { event.preventDefault(); list.firstElementChild?.click(); };
  dialog.onkeydown = event => {
    if (!['ArrowDown','ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const items = [input, ...list.children], index = items.indexOf(document.activeElement);
    items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
  };
  $('command-close').onclick = () => dialog.close();
  render();
  dialog.showModal();
  input.focus();
}

export function setupInvestigations() {
  $('research-import').onclick = () => $('research-file').click();
  $('research-file').onchange = () => importInvestigation($('research-file').files[0]);
  $('investigation-bar').hidden = false;
  $('investigate').onclick = $('save-selection').onclick = () => investigate();
  $('pin-dataset').textContent = state.meta.scope ? 'Unpin tab' : 'Pin tab';
  $('pin-dataset').onclick = () => state.meta.scope ? location.assign('/?reader=1') : activate(null,true).catch(error => notify(error.message,true));
  $('full-dataset').hidden = !current();
  $('full-dataset').onclick = () => activate().catch(error => notify(error.message,true));
  $('draft-open').onclick = () => draft();
  $('draft-text').oninput = writeDraft;
  $('draft-raw').onclick = () => download($('draft-text').value,'findings-draft.md','text/markdown');
  $('draft-cite').onclick = () => append('[[' + state.id + (state.message === null ? '' : '/m' + (state.message + 1)) + ']]');
  $('draft-summary').onclick = () => {
    const ids = idsOf(state.records), query = settings().toString();
    append([scopeText(), query && describeSettings(query), reviewSummary(ids)].filter(Boolean).join('\n\n'));
  };
  $('draft-evidence').onclick = () => {
    const quotes = state.records.flatMap(({id}) => (state.reviews[id]?.evidence_quotes ?? []).map(item => quotation(id,item)));
    if (quotes.length) append(quotes.join('\n\n'));
    else status('draft-status','Select text in a message and mark it as evidence first.');
  };
  for (const [id, action] of [['draft-check','check'], ['draft-export','download'], ['draft-preview','open']]) $(id).onclick = () => checkDraft(action);
  $('add-quote').onmousedown = event => event.preventDefault();
  $('add-quote').onclick = () => {
    const selected = selectedQuote();
    if (!selected?.quote) return;
    getSelection().removeAllRanges();
    draft(quotation(state.id,selected));
  };
  $('commands').onclick = commands;
  document.addEventListener('keydown', event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !document.querySelector('dialog[open]')) {
      event.preventDefault();
      commands();
    }
  });
  document.addEventListener('loupe-view', renderBar);
  document.addEventListener('investigate-records', (/** @type {CustomEvent} */ event) => {
    const {records, description, comparison} = event.detail;
    if (comparison?.filtered) comparison.filters ??= settings().toString();
    investigate(records,description,comparison);
  });
  document.addEventListener('draft-comparison', async (/** @type {CustomEvent} */ event) => {
    const {text,spec} = event.detail;
    try {
      const filters = spec.filters ?? (spec.filtered ? settings().toString() : '');
      // The fingerprint already covers every record in the current scope.
      if (spec.ids.length === state.catalog.length) spec.ids = 'all';
      const binding = await identify(true);
      // Keep data inside one Markdown comment, even when a name contains HTML.
      const metadata = JSON.stringify({...spec,filters,binding}).replaceAll('--', '\\u002d\\u002d').replaceAll('<','\\u003c').replaceAll('>','\\u003e');
      draft('<!-- loupe-comparison-v1 -->\n\n' + text + '\n\n<!-- /loupe-comparison ' + metadata + ' -->');
    } catch (error) { notify(error.message,true); }
  });
  renderBar();
}

export function restoreInvestigation() {
  if (initial.has('resume')) {
    try {
      const item = read(initial.get('resume'));
      if (item) activate(item).catch(error => notify(error.message,true));
      else notify('Reopen the dataset revision used by this investigation to resume it.', true);
    } catch { notify('This investigation could not be read from browser storage.',true); }
  } else if (initial.has('recent')) {
    document.querySelector('.reader-collection').setAttribute('open','');
  } else if (initial.has('write')) draft();
  if (returning && !state.hideLabels) {
    try {
      const comparison = read(returning)?.comparison;
      if (comparison) compareMonitors(comparison);
    } catch { notify('Could not restore the comparison from browser storage.',true); }
  }
}
