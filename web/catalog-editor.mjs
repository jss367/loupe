// The dialog that adds a dataset or edits one, checks its location, and saves it to the catalog file.
import {esc, nameFrom, shortRevision, size} from './catalog-model.mjs';
import {$, notify, post, request, state} from './catalog-state.mjs';
import {load, saveNotes, show} from './catalog-listing.mjs';
import {check, countSaved} from './catalog-actions.mjs';
import {showDataset} from './catalog-detail.mjs';
const form = $('form');
export function edit(entry) {
  state.editor++;
  state.editing = entry?.name ?? null;
  $('editor-title').textContent = entry ? 'Edit ' + entry.name : 'Add dataset';
  for (const field of ['name', 'location', 'revision', 'split', 'description', 'transform', 'produced_by']) form.elements[field].value = entry?.[field] ?? '';
  form.elements.used_by.value = (entry?.used_by || []).join(', ');
  // Editing keeps the pin unless asked; a new dataset is checked and pinned by default.
  form.elements.pin.checked = !entry;
  // A new dataset is counted by default, and one counted before is counted again when its version or split changes.
  form.elements.count.checked = !entry || Boolean(entry.stats);
  const others = state.datasets.filter(other => other.name !== entry?.name);
  $('parents').innerHTML = others.map(other => '<label><input type="checkbox" value="' + esc(other.name) + '"' +
    ((entry?.parents || []).includes(other.name) ? ' checked' : '') + '>' + esc(other.name) + '</label>').join('');
  $('check-result').classList.add('hidden');
  $('form-error').classList.add('hidden');
  $('splits').innerHTML = '';
  // A save or check from an earlier opening may still be running; this opening starts fresh.
  $('check-location').disabled = $('save').disabled = false;
  $('save').textContent = 'Save';
  $('editor').showModal();
  form.elements[entry ? 'name' : 'location'].focus();
}
$('add').onclick = () => edit(null);
$('cancel').onclick = () => $('editor').close();
$('check-location').onclick = async () => {
  const location = form.elements.location.value.trim();
  if (!location) return form.elements.location.focus();
  const result = $('check-result');
  result.classList.remove('hidden', 'error');
  result.textContent = 'Checking…';
  $('check-location').disabled = true;
  const opening = state.editor;
  try {
    const found = await post('check', {location, revision: form.elements.revision.value.trim() || null});
    if (opening !== state.editor) return;
    if (found.kind === 'link') result.textContent = 'Loupe lists this as a link; it cannot check or open it.';
    else {
      result.textContent = [found.kind === 'hf' ? 'Hugging Face commit ' + shortRevision(found.pinned) + (found.pinned === found.latest ? ' (latest)' : ', main is at ' + shortRevision(found.latest))
        : found.kind === 'github' ? 'GitHub commit ' + shortRevision(found.pinned) + (found.pinned === found.latest ? ' (latest data)' : ', data files changed in ' + shortRevision(found.latest)) : 'Found',
        found.files + ' data file' + (found.files === 1 ? '' : 's'), size(found.bytes),
        found.splits?.length ? 'splits ' + found.splits.join(', ') : ''].filter(Boolean).join(' · ');
      $('splits').innerHTML = (found.splits || []).map(split => '<option value="' + esc(split) + '">').join('');
      if (found.location !== location) form.elements.location.value = found.location;
      if (!form.elements.name.value.trim()) form.elements.name.value = nameFrom(found.location);
    }
  } catch (error) {
    if (opening !== state.editor) return;
    result.classList.add('error');
    result.textContent = error.message;
  }
  $('check-location').disabled = false;
};
form.onsubmit = async event => {
  event.preventDefault();
  const entry = Object.fromEntries(['name', 'location', 'revision', 'split', 'description', 'transform', 'produced_by', 'used_by']
    .map(field => [field, form.elements[field].value.trim()]));
  if (!entry.name) entry.name = form.elements.name.value = nameFrom(entry.location);
  entry.parents = [...$('parents').querySelectorAll('input:checked')].map(box => box.value);
  const problem = !entry.location ? 'Give the dataset a location.' : !entry.name ? 'Give the dataset a name.' : '';
  const shown = $('form-error');
  if (problem) { shown.textContent = problem; shown.classList.remove('hidden'); return; }
  $('save').disabled = true;
  $('save').textContent = form.elements.pin.checked ? 'Checking…' : 'Saving…';
  const sent = request(), opening = state.editor, pin = form.elements.pin.checked, original = state.editing;
  const wanted = form.elements.count.checked, project = state.project;
  try {
    // Notes still on their way to the file are saved under the dataset's old name before a rename.
    await Promise.all(Object.keys(state.notes).map(saveNotes));
    // That wait can outlast a switch to another project, whose file this form was never meant for.
    if (sent.view !== state.view) throw Error('The page left the ' + project + ' project before this was saved.');
    const listing = await post('save', {project, version: state.version, original, entry, pin});
    // Notes the file refused stay in the dataset's box through a new name or location.
    const refused = original != null && state.notes[original];
    if (refused) {
      delete state.notes[original];
      state.notes[entry.name] = Object.assign(refused, {location: listing.datasets.find(item => item.name === entry.name)?.location});
    }
    const shown = show(listing, sent);
    // The saved dataset is checked and counted even after Cancel; a switch to another project drops both.
    const saved = shown ? state.datasets.find(item => item.name === entry.name) : null;
    if (saved && pin && saved.kind !== 'link') check(saved);
    if (saved && wanted) countSaved(saved, original);
    // After Cancel and another opening, the form belongs to that opening.
    if (opening !== state.editor) return;
    if (shown) {
      $('editor').close();
      if (original != null && state.detail === original && entry.name !== original) showDataset(entry.name, true, state.compare);
      notify('Saved ' + entry.name + '.');
    }
  } catch (error) {
    if (opening !== state.editor) return;
    shown.textContent = error.message + (error.status === 409 ? ' Your edits are still in this form.'
      : pin && error.status ? ' To save without checking, clear “Check the location”.' : '');
    shown.classList.remove('hidden');
    if (error.status === 409) await load();
  }
  $('save').disabled = false;
  $('save').textContent = 'Save';
};
