// Annotation layers and the answer key: the key's panel and citations,
// layer storage and import, and the findings on the open record.
import {MAX_COLOR_TOKENS, locateQuote, quotableText} from './message-text.mjs';
import {LAYER_LIMITS, answerKey, citationTargets, findingFieldValue, layerStorageKey, mergeLayers, parseLayers, setReviewerValue} from './annotations-model.mjs';
import {$, activity, afterPress, download, state, storePreference} from './reader-state.mjs';
import {rich} from './search-marks.mjs';
import {linkedFinding} from './url-state.mjs';
import {applyFilters} from './record-list.mjs';
import {jumpToMessage, renderConversation, updateMinimap} from './conversation.mjs';
import {reopenWhenIdle, switchByHand} from './dataset-open.mjs';
// The answer key is the dataset's own account of the label, so it hides with
// the labels. Its marks on messages and the overview show only while the
// panel is open, so a reader can see the label and still look for themselves.
const keyShown = () => Boolean(state.key) && !state.hideLabels;
export const citedSet = () => new Set(keyShown() && state.keyOpen ? state.key.cited : []);
function citeChip(index, label) {
  return '<button type="button" class="cite" data-message="' + index + '" title="Jump to message ' + (index + 1) + '">' + label + '</button>';
}
export function renderAnswerKey() {
  state.key = answerKey(state.record.trajectory);
  const panel = $('answer-key'), body = $('answer-key-body');
  panel.classList.toggle('hidden', !keyShown());
  body.replaceChildren();
  if (!keyShown()) return;
  panel.open = state.keyOpen;
  const facts = document.createElement('dl');
  facts.className = 'key-facts';
  for (const [label, value] of state.key.facts) {
    const term = document.createElement('dt'), definition = document.createElement('dd');
    term.textContent = label;
    definition.textContent = value;
    facts.append(term, definition);
  }
  body.append(facts);
  if (state.key.cited.length) {
    const cited = document.createElement('div');
    cited.className = 'key-cited';
    cited.innerHTML = 'Messages the evidence cites: ' + state.key.cited.map(index => citeChip(index, '◆ ' + (index + 1))).join('');
    body.append(cited);
  }
  const targets = citationTargets(state.record.display_messages ?? state.record.trajectory.messages);
  // The panel colors its fenced code from its own budget, not the conversation's.
  const budget = state.colorBudget;
  state.colorBudget = MAX_COLOR_TOKENS;
  for (const section of state.key.sections) {
    const details = document.createElement('details'), summary = document.createElement('summary'), content = document.createElement('div');
    details.className = 'key-section';
    details.open = section.open;
    summary.textContent = section.title;
    content.className = 'content';
    // Citations are escaped by rich(), so they are matched in their escaped form.
    content.innerHTML = rich(section.text, []).replace(/&lt;&lt;([A-Z]+_\d+)&gt;&gt;/g, (whole, id) => {
      const index = targets.get('<<' + id + '>>');
      return index == null ? whole : citeChip(index, id + ' · ' + (index + 1));
    });
    details.append(summary, content);
    body.append(details);
  }
  state.colorBudget = budget;
}
export function updateCitations() {
  const cited = citedSet();
  for (const node of $('conversation').querySelectorAll('.message')) node.classList.toggle('cited', cited.has(Number(node.id.replace('message-', ''))));
  updateMinimap();
}
$('answer-key').addEventListener('toggle', () => {
  state.keyOpen = $('answer-key').open;
  storePreference('loupe-answer-key-open', String(state.keyOpen));
  updateCitations();
});
$('answer-key-body').addEventListener('click', event => {
  const chip = event.target.closest('.cite');
  if (chip) jumpToMessage(Number(chip.dataset.message));
});
function layerBundle(layers = state.layers) {
  return {format: 'loupe-annotation-layers', version: 1, revision: state.meta.revision, layers};
}

let layerSaveQueue = Promise.resolve(), layerRecoveryPending = false;
const pendingLayerEdits = [];
async function saveLayers(edit, {recoverInvalid = false} = {}) {
  activity.layerWrites++;
  layerRecoveryPending ||= recoverInvalid;
  if (edit) pendingLayerEdits.push(edit);
  activity.layersUnsaved = true;
  $('layer-status').textContent = 'Saving layers and decisions…';
  const operation = layerSaveQueue.then(async () => {
    if (!navigator.locks) throw Error('Cross-tab storage coordination is unavailable.');
    await navigator.locks.request(layerStorageKey(state.meta.revision), () => {
      const stored = localStorage.getItem(layerStorageKey(state.meta.revision));
      let latest = [];
      if (stored !== null) {
        try { latest = parseLayers(JSON.parse(stored), state.meta.revision, state.whole); }
        catch (error) {
          // Only a validated import authorizes replacing invalid stored data.
          // Storage access failures above still fail instead of overwriting unseen data.
          if (!layerRecoveryPending) throw error;
        }
      }
      let merged = mergeLayers(latest, state.layers, {importReviews: false});
      for (const change of pendingLayerEdits) {
        if (change.imported) {
          merged = mergeLayers(merged, change.imported);
          continue;
        }
        const layer = merged.find(item => item.id === change.layerId);
        if (change.field !== undefined) {
          const item = layer.annotations.find(item => item.id === change.findingId);
          setReviewerValue(item, change);
        } else if (change.findingId !== undefined) layer.annotations.find(item => item.id === change.findingId).status = change.status;
        else layer.visible = change.visible;
      }
      // Limits apply to the resulting collection as well as each imported file.
      const checked = parseLayers(layerBundle(merged), state.meta.revision, state.whole);
      localStorage.setItem(layerStorageKey(state.meta.revision), JSON.stringify(layerBundle(checked)));
      state.layers = checked;
      pendingLayerEdits.length = 0;
      activity.layersUnsaved = false;
      layerRecoveryPending = false;
    });
    $('layer-status').textContent = 'Layers and decisions saved in this browser.';
  });
  layerSaveQueue = operation.catch(() => {});
  try { await operation; }
  catch { $('layer-status').textContent = 'Browser storage failed. Export layers before leaving to keep your findings and decisions.'; }
  finally {
    activity.layerWrites--;
    reopenWhenIdle();
    if (activity.reopenRequested && activity.layersUnsaved && !activity.layerWrites) switchByHand();
  }
}
export function loadLayers() {
  try {
    const stored = localStorage.getItem(layerStorageKey(state.meta.revision));
    if (stored) state.layers = parseLayers(JSON.parse(stored), state.meta.revision, state.whole);
    $('layer-status').textContent = state.layers.length ? 'Saved layers loaded.' : 'No layers imported.';
  } catch { $('layer-status').textContent = 'Saved layers could not be loaded. Import a saved export to recover them.'; }
  $('import-layers').disabled = $('export-layers').disabled = false;
  renderLayerControls();
}
function renderLayerControls() {
  const reviewers = new Set(state.layers.flatMap(layer => layer.annotations.flatMap(item => Object.keys(item.reviewer_values || {}))));
  $('finding-reviewers').replaceChildren(...[...reviewers].map(name => new Option(name)));
  const selected = $('layer-filter').value;
  $('layer-filter').replaceChildren(new Option('All layers', ''));
  $('layer-toggles').replaceChildren();
  for (const layer of state.layers) {
    $('layer-filter').add(new Option(layer.name, layer.id));
    const label = document.createElement('label');
    label.className = 'checkrow';
    const input = document.createElement('input');
    input.type = 'checkbox'; input.checked = layer.visible;
    input.onchange = async () => {
      if (linkedFinding.layer === layer.id) linkedFinding.id = null;
      layer.visible = input.checked;
      const saving = saveLayers({layerId: layer.id, visible: input.checked});
      if (state.record) renderConversation();
      await saving;
      renderLayerControls();
      await applyFilters();
    };
    label.append(input, document.createTextNode(layer.name + ' (' + layer.annotations.length + ')'));
    $('layer-toggles').append(label);
  }
  if (selected && ![...$('layer-filter').options].some(option => option.value === selected)) {
    $('layer-filter').add(new Option('Import layer to view: ' + selected, selected));
  }
  $('layer-filter').value = selected;
}
// Where a finding sits in the open trajectory. A range is used as given. A
// quote is looked up in the messages: `hits` lists every message that holds
// it, and the finding is placed only when exactly one does. Null for a finding
// about the whole trajectory.
const MAX_QUOTE_HITS = 20;
// The text a quote can sit in, per message of the open trajectory, read once per trajectory.
// Layer findings and the reviewer's own evidence quotes are both looked up in it.
function quotable() {
  if (state.quotable?.record !== state.record) {
    state.quotable = {record: state.record, texts: quotableText(state.record.display_messages ?? state.record.trajectory.messages), hits: new Map()};
  }
  return state.quotable;
}
export const messageTexts = () => quotable().texts;
function findingPlace(finding) {
  if (finding.range) return finding.range;
  if (finding.quote === undefined) return null;
  const {texts, hits} = quotable();
  if (!hits.has(finding.quote)) hits.set(finding.quote, locateQuote(finding.quote, texts));
  const found = hits.get(finding.quote);
  return {hits: found, ...(found.length === 1 ? {start: found[0], end: found[0]} : {})};
}
// The names of the visible layers with a finding placed on each message.
export function markedByLayers() {
  const marks = new Map();
  for (const layer of state.layers.filter(layer => layer.visible)) {
    for (const finding of layer.annotations.filter(item => item.trajectory_id === state.record.id)) {
      const place = findingPlace(finding);
      for (let index = place?.start ?? 0; index <= (place?.end ?? -1); index++) {
        if (!marks.has(index)) marks.set(index, []);
        if (!marks.get(index).includes(layer.name)) marks.get(index).push(layer.name);
      }
    }
  }
  return marks;
}
function renderReviewFields(card, layer, finding) {
  const name = $('finding-reviewer').value;
  const reviewer = name.trim() ? name : '';
  for (const field of layer.review_fields || []) {
    const supplied = findingFieldValue(finding, field.id);
    if (supplied) {
      const p = document.createElement('p');
      p.textContent = 'Supplied ' + field.label + ': ' + supplied;
      card.append(p);
    }
    const label = document.createElement('label');
    label.className = 'field';
    label.textContent = field.label + (reviewer ? ' · ' + reviewer : '');
    const select = document.createElement('select');
    select.disabled = !reviewer;
    select.add(new Option(reviewer ? 'Unanswered' : 'Enter reviewer name above', ''));
    for (const value of field.options) select.add(new Option(value, value));
    select.value = findingFieldValue(finding, field.id, reviewer);
    select.onchange = async () => {
      const edit = {layerId: layer.id, findingId: finding.id, field: field.id, reviewer, value: select.value};
      setReviewerValue(finding, edit);
      await saveLayers(edit);
      renderLayerControls();
      renderFindings();
    };
    label.append(select);
    card.append(label);
  }
}
try { $('finding-reviewer').value = sessionStorage.getItem('loupe-finding-reviewer') || ''; } catch { /* Storage is optional. */ }
$('finding-reviewer').onchange = () => {
  try { sessionStorage.setItem('loupe-finding-reviewer', $('finding-reviewer').value); } catch { /* Keep the in-page name. */ }
  // The name field reports its change when it loses the focus, during the press that took it. The findings are
  // redrawn once that press has ended, so a press on a finding's button still lands.
  afterPress($('findings-list'), () => { if (state.record) renderFindings(); });
};
export function renderFindings() {
  const list = $('findings-list');
  list.replaceChildren();
  $('finding-reviewer-label').hidden = true;
  for (const layer of state.layers) {
    for (const finding of layer.annotations.filter(item => item.trajectory_id === state.record.id)) {
      if (!layer.visible && !(linkedFinding.layer === layer.id && linkedFinding.id === finding.id && linkedFinding.record === state.record.id)) continue;
      const card = document.createElement('section');
      card.className = 'finding-card';
      card.dataset.layer = layer.id;
      card.dataset.finding = finding.id;
      if (layer.review_fields?.length) $('finding-reviewer-label').hidden = false;
      const heading = document.createElement('b'); heading.textContent = layer.name;
      card.append(heading);
      const range = document.createElement('p'), place = findingPlace(finding);
      range.className = 'finding-place';
      const jumps = (indexes, between) => {
        for (const [i, index] of indexes.entries()) {
          if (i) range.append(document.createTextNode(between));
          const button = document.createElement('button'); button.textContent = String(index + 1);
          button.onclick = () => jumpToMessage(index); range.append(button);
        }
      };
      if (finding.range) {
        range.append(document.createTextNode('Messages '));
        jumps([...new Set([finding.range.start, finding.range.end])], '–');
      } else if (!place) range.textContent = 'About the whole trajectory';
      else if (!place.hits.length) range.textContent = 'Quote not found in this trajectory';
      else {
        // A quote that several messages hold is placed on none of them.
        const count = place.hits.length;
        range.append(document.createTextNode(count === 1 ? 'Quote found in message ' : 'Quote found in ' + count + ' messages, so it is placed on none: '));
        jumps(place.hits.slice(0, MAX_QUOTE_HITS), ', ');
        if (count > MAX_QUOTE_HITS) range.append(document.createTextNode(' and ' + (count - MAX_QUOTE_HITS) + ' more'));
      }
      card.append(range);
      for (const [key, name] of [['explanation', 'Explanation'], ['source', 'Source'], ['quote', 'Quote'], ['evidence', 'Evidence']]) {
        if (!finding[key]) continue;
        const p = document.createElement('p'); p.textContent = name + ': ' + finding[key]; card.append(p);
      }
      const label = document.createElement('label'); label.className = 'field'; label.textContent = 'Your decision';
      const select = document.createElement('select');
      for (const [value, name] of [['pending', 'Pending review'], ['accepted', 'Accept finding'], ['challenged', 'Challenge finding']]) select.add(new Option(name, value));
      select.value = finding.status;
      select.onchange = async () => {
        finding.status = select.value;
        await saveLayers({layerId: layer.id, findingId: finding.id, status: select.value});
        renderLayerControls();
        await applyFilters();
      };
      label.append(select); card.append(label); renderReviewFields(card, layer, finding); list.append(card);
    }
  }
  $('findings-panel').classList.toggle('hidden', !list.children.length);
  $('findings-summary').textContent = 'Layer findings · ' + list.children.length;
}
$('import-layers').onclick = () => $('layers-file').click();
$('export-layers').onclick = () => download(JSON.stringify(layerBundle(), null, 2), 'annotation-layers.json', 'application/json');
$('layers-file').onchange = async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  activity.layerImports++;
  try {
    if (file.size > LAYER_LIMITS.bytes) throw Error('Annotation layers must be smaller than 5 MB.');
    const incoming = parseLayers(JSON.parse(await file.text()), state.meta.revision, state.whole);
    state.layers = parseLayers(layerBundle(mergeLayers(state.layers, incoming)), state.meta.revision, state.whole);
    await saveLayers({imported: incoming}, {recoverInvalid: true}); renderLayerControls(); await applyFilters();
  } catch (error) { $('layer-status').textContent = 'Import failed: ' + error.message; }
  finally { activity.layerImports--; reopenWhenIdle(); }
};
for (const id of ['layer-filter', 'finding-filter']) $(id).onchange = () => applyFilters();
