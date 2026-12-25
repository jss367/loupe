// What a dataset's buttons ask the server to do: check for updates, count, pin or delete, and open in Trajectories.
import {countable} from './catalog-model.mjs';
import {coverage, notify, post, render, request, state} from './catalog-state.mjs';
import {checkKey, status} from './catalog-columns.mjs';
import {load, show} from './catalog-listing.mjs';
// A row check and Check all share a request only within the same project view.
// The batch awaits its outcome rather than issuing a second, potentially stale observation.
const activeChecks = new Map();
export function check(entry) {
  const key = JSON.stringify([state.view, checkKey(entry)]);
  if (activeChecks.has(key)) return activeChecks.get(key);
  const pending = runCheck(entry).finally(() => { if (activeChecks.get(key) === pending) activeChecks.delete(key); });
  activeChecks.set(key, pending);
  return pending;
}
async function runCheck(entry) {
  const project = state.project, checks = state.checks, sent = request(), key = checkKey(entry);
  let outcome;
  checks[entry.name] = {checking: true};
  render();
  try {
    const listing = await post('check', {project, name: entry.name, location: entry.location, revision: entry.revision});
    const checked = listing.datasets.find(item => item.name === entry.name)?.check;
    if (checked) {
      try {
        // Separate views can finish out of order. Keep the newest observation across them.
        let previous;
        try { previous = JSON.parse(localStorage.getItem(key)); } catch { /* Replace unreadable cache data. */ }
        if (!previous || !Number.isFinite(Date.parse(previous.checked)) ||
            Date.parse(checked.checked) >= Date.parse(previous.checked)) {
          localStorage.setItem(key, JSON.stringify(checked));
        }
      } catch { /* Keep persisted catalog results when storage is unavailable. */ }
    }
    delete checks[entry.name];
    show(listing, sent);
    outcome = status(listing.datasets.find(item => item.name === entry.name));
  } catch (error) {
    outcome = {kind: 'error', text: error.message};
    checks[entry.name] = {error: error.message, location: entry.location, revision: entry.revision ?? null};
    if (error.status === 409 && sent.view === state.view) {
      notify(error.message, true);
      // Another tab changed the entry; the next check must use its current identity.
      try { await load(); }
      catch (reloadError) { if (sent.view === state.view) notify(reloadError.message, true); }
    }
  }
  // Switching projects replaces state.checks, so a late answer about the old project is dropped.
  if (checks === state.checks) render();
  return outcome;
}
// Counts a dataset and returns the name it was counted under, which a save during the count can change.
export async function count(entry) {
  const project = state.project, counts = state.counts, sent = request();
  // again names the dataset to count once this one ends, when a save during it asked for another count.
  /** @type {{counting: boolean, again?: string}} */
  const running = counts[entry.name] = {counting: true};
  render();
  try {
    // Counting writes to the file as it is when the count finishes, so it sends no version.
    const listing = await post('count', {project, name: entry.name});
    delete counts[entry.name];
    // A count writes the dataset's field values, so the coverage heatmap asks again.
    coverage.cache.clear();
    show(listing, sent);
  } catch (error) {
    counts[entry.name] = {error: error.message};
    if (counts === state.counts) render();
  }
  // A save made during the count asked for another: this one described the dataset as it was before the save.
  const next = counts === state.counts && running.again != null && state.datasets.find(item => item.name === running.again);
  if (!next || !countable(next)) return entry.name;
  // After a rename, the follow-up reports for the dataset; an error under its old name describes nothing.
  if (next.name !== entry.name) delete counts[entry.name];
  return count(next);
}
// Counts a dataset whose save asked for it. original is its name before the save.
export function countSaved(saved, original) {
  // An unpinned dataset stays uncounted, since a count would pin it.
  if (!saved.revision || !countable(saved)) return;
  // A count already loading this dataset, under its old name after a rename, is followed by another.
  const running = [saved.name, original].filter(name => name != null).map(name => state.counts[name]).find(found => found?.counting);
  const queue = state.running['count-all'];
  if (running) running.again = saved.name;
  // Count all loads one dataset at a time, so this count joins its run.
  else if (queue) queue.includes(saved.name) || queue.push(saved.name);
  else count(saved);
}
export async function change(action, body, done) {
  const sent = request();
  try {
    if (!show(await post(action, {...body, version: state.version}), sent)) return false;
    if (done) notify(done);
    return true;
  } catch (error) {
    if (sent.view !== state.view) return false;
    notify(error.message, true);
    // Another tab or a hand edit changed the file; show what it holds now.
    if (error.status === 409) await load();
    return false;
  }
}
// named opens the reader filtered to one named split, as HANDLE:PART or HANDLE.
export async function open(entry, button, named = '') {
  const project = state.project, view = state.view;
  notify('Opening ' + entry.name + '… Large datasets take a while to download.');
  button.disabled = true;
  try {
    await post('open', {project, name: entry.name});
    // Reader tabs switch to the new collection, as when files are opened there.
    if ('BroadcastChannel' in window) new BroadcastChannel('loupe-dataset').postMessage('opened');
    // After a switch to another project, stay on it; the reader holds the dataset opened.
    if (view === state.view) location.assign('/' + (named ? '?' + new URLSearchParams({named}) : ''));
    else notify('Opened ' + entry.name + ' from ' + project + ' in Trajectories.');
  } catch (error) {
    notify('Cannot open ' + entry.name + (view === state.view ? '' : ' from ' + project) + ': ' + error.message, true);
    button.disabled = false;
  }
}
