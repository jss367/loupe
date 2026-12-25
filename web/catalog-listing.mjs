// Reading the catalog file's listing into the page, and the notes typed into the page, which are saved back to the
// file.
import {esc} from './catalog-model.mjs';
import {$, PROJECT_KEY, notify, post, render, request, state} from './catalog-state.mjs';
// Shows a listing and returns whether it belongs to the project on the page.
export function show(listing, sent) {
  // A reply to a request made before switching projects is stale, even after switching back.
  if (sent.view !== state.view) return false;
  // Replies can arrive in any order, so an older version of the file never replaces a newer one.
  // Two versions with one change time cannot be ordered, so only a read made after both decides.
  const tie = listing.changed === state.changed && listing.version !== state.version;
  if (listing.changed < state.changed || tie && !sent.reread) {
    if (tie) load(state.project, true).catch(error => notify(error.message, true));
    // The caller may have changed a row's state, such as a finished count, so the rows still render.
    render();
    return true;
  }
  state.changed = listing.changed;
  state.project = listing.project;
  state.path = listing.path;
  state.version = listing.version;
  const before = state.datasets;
  state.datasets = listing.datasets;
  state.definitions = listing.field_definitions || {};
  adoptNotes(before);
  $('path').textContent = 'Catalog file · ' + listing.path;
  state.title = 'Loupe · ' + (listing.projects.length > 1 ? listing.project + ' datasets' : 'Datasets');
  $('project').replaceChildren(...listing.projects.map(item => Object.assign(new Option(item.project, item.project), {title: item.path})));
  $('project').value = listing.project;
  $('project').classList.toggle('hidden', listing.projects.length < 2);
  if (listing.projects.length > 1) {
    const url = new URL(location.href);
    url.searchParams.set('project', listing.project);
    history.replaceState(history.state, '', url);
  }
  try { localStorage.setItem(PROJECT_KEY, listing.project); } catch { /* Storage is a convenience. */ }
  if (listing.error) notify(listing.error + '. Fix the file, then reload this page.', true);
  $('add').disabled = Boolean(listing.error);
  // A count or pin during Check all or Count all rerenders the page; the running batch keeps its button.
  for (const button of ['check-all', 'count-all']) $(button).disabled = Boolean(listing.error) || Boolean(state.running[button]);
  render();
  return true;
}
export async function load(project = state.project, reread = false) {
  const sent = {...request(), reread};
  const response = await fetch('/api/catalog' + (project ? '?project=' + encodeURIComponent(project) : ''));
  if (!response.ok) return notify('This Loupe has no catalog. Start it with --catalog datasets.yaml.', true);
  show(await response.json(), sent);
}

// Notes are typed straight into the page and saved to the catalog file a moment after the typing stops.
// A browser without field-sizing grows each box to its text here.
function fit(box) {
  if (CSS.supports('field-sizing', 'content')) return;
  box.style.height = 'auto';
  box.style.height = box.scrollHeight + 2 + 'px';
}
// Rebuilding part of the page replaces the notes box being typed in, so the caret is put back in the new one.
let rebuilding = false;
export function rebuild(root, html) {
  // Only a notes box, which is a textarea, has data-notes, and the caret is read only from one.
  const active = root.contains(document.activeElement) ? /** @type {HTMLTextAreaElement} */ (document.activeElement) : null, name = active?.dataset.notes;
  const caret = name == null ? null : [active.selectionStart, active.selectionEnd, active.selectionDirection];
  rebuilding = true;
  root.innerHTML = html;
  rebuilding = false;
  root.querySelectorAll('textarea.notes').forEach(fit);
  if (name == null) return;
  const box = root.querySelector('textarea[data-notes="' + CSS.escape(name) + '"]');
  if (box) {
    box.focus({preventScroll: true});
    box.setSelectionRange(...caret);
  } else saveNotes(name);
}
// Saves the notes typed for a dataset, and answers when the file holds them or has refused them.
// One save runs at a time for each dataset; it sends the text typed while it runs before it ends.
export function saveNotes(name) {
  const drafts = state.notes, draft = drafts[name];
  if (!draft) return Promise.resolve();
  clearTimeout(draft.timer);
  return draft.saving ??= writeNotes(name, drafts, draft).finally(() => { draft.saving = null; });
}
async function writeNotes(name, drafts, draft) {
  // Only text typed since the last save is sent. Notes the file refused wait in their box for another edit,
  // so leaving the box or saving a form never sends them over the notes that were kept.
  while (draft.dirty) {
    const entry = state.datasets.find(item => item.name === name), notes = draft.text.trim(), previous = entry?.notes ?? '';
    draft.dirty = false;
    if (!entry || notes === previous) break;
    const sent = request();
    try {
      // The file takes the notes as it is now, so a count or check that finished meanwhile is no conflict.
      show(await post('note', {name, notes, previous, location: draft.location}, true), sent);
    } catch (error) {
      if (drafts === state.notes) {
        notify((error.status === 409 ? error.message + '. Your text is still in its box; edit it again to save it over the file\'s notes.'
          : 'Cannot save the notes for ' + name + ': ' + error.message + '. Your text is still in its box.'), true);
        // The file may hold other notes, or the dataset under another name; the page reads what it holds now.
        await load().catch(() => {});
      }
    }
    // Switching projects drops the notes typed in the old one.
    if (drafts !== state.notes) return;
  }
  // Once the file holds the text and its box is left, the box shows the file's notes again.
  const saved = state.datasets.find(item => item.name === name);
  if (drafts[name] === draft && /** @type {HTMLElement} */ (document.activeElement)?.dataset?.notes !== name && (!saved || draft.text.trim() === (saved.notes ?? ''))) delete drafts[name];
}
// Finds a place for unsaved notes that lost their box: another tab renamed or deleted their dataset, or
// replaced its notes with a value that is not text. A rename keeps the location and the notes the file held.
// When one dataset with both left the listing and one with both joined it, the typed notes follow it and are
// saved there. Otherwise nothing says where they belong, so they stay at the top of the page until dismissed.
function adoptNotes(before) {
  for (const [name, draft] of Object.entries(state.notes)) {
    // The dataset is still here only while its name is at the location the notes were typed for.
    const same = (a, b) => a.name === b.name && a.location === b.location, typed = {name, location: draft.location};
    const now = state.datasets.find(entry => same(entry, typed));
    if (now && typeof (now.notes ?? '') === 'string') continue;
    clearTimeout(draft.timer);
    delete state.notes[name];
    const held = before.find(entry => same(entry, typed))?.notes ?? '';
    if (draft.text.trim() === held) continue;
    const like = entry => entry.location === draft.location && (entry.notes ?? '') === held;
    const left = now ? [] : before.filter(entry => like(entry) && !state.datasets.some(other => same(other, entry)));
    const joined = state.datasets.filter(entry => like(entry) && !before.some(other => same(other, entry)) && !state.notes[entry.name]);
    if (left.length === 1 && joined.length === 1) {
      state.notes[joined[0].name] = {text: draft.text, dirty: true, location: draft.location};
      notify(name + ' is now named ' + joined[0].name + '; the notes typed for it moved with it.');
      // The save reads the new listing, so it starts once this one is shown.
      queueMicrotask(() => saveNotes(joined[0].name));
    } else {
      state.lost.push({name, text: draft.text.trim(), reason: now ? 'Its notes in the ' + state.project + ' catalog are no longer text.'
        : 'That dataset is no longer in the ' + state.project + ' catalog.'});
      notify('The notes typed for ' + name + ' could not be saved. They are at the top of the page.', true);
      renderLost();
    }
  }
}
// Drawn only when the list changes, so a redraw of the page leaves a selection in the text alone.
function renderLost() {
  $('lost').innerHTML = state.lost.map((item, i) => '<div class="note error lost"><div><b>The notes typed for ' + esc(item.name) +
    ' were not saved.</b> ' + esc(item.reason) + ' Copy the text to keep it.<pre>' + esc(item.text) +
    '</pre></div><button type="button" class="small" data-dismiss="' + i + '">Dismiss</button></div>').join('');
}
$('lost').onclick = event => {
  const index = event.target.closest('button[data-dismiss]')?.dataset.dismiss;
  if (index == null) return;
  state.lost.splice(Number(index), 1);
  renderLost();
};
for (const root of [$('rows'), $('detail')]) {
  root.addEventListener('input', event => {
    const box = event.target.closest('textarea[data-notes]');
    if (!box) return;
    // A name can pass to another dataset, so the notes also remember the location of the one they were typed for.
    const name = box.dataset.notes, draft = state.notes[name] ??= {location: state.datasets.find(item => item.name === name)?.location};
    Object.assign(draft, {text: box.value, dirty: true});
    fit(box);
    clearTimeout(draft.timer);
    draft.timer = setTimeout(() => saveNotes(name), 800);
  });
  // Leaving a box saves it at once. A rebuild also takes the box away, but the typing goes on in its replacement.
  root.addEventListener('focusout', event => { if (!rebuilding && event.target.dataset?.notes != null) saveNotes(event.target.dataset.notes); });
}
// Text typed just before the page is left is saved on the way out.
addEventListener('pagehide', () => { for (const [name, draft] of Object.entries(state.notes)) if (draft.dirty) saveNotes(name); });
