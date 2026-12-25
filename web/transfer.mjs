// The import and export menu: review notebooks in and out, comparing with
// another notebook, a judgment or tag for every filtered trajectory at once,
// sharing trajectories as a standalone page, and downloading the open trajectory.
import {MAX_TAGS, bulkReview, compareNotebook, comparisonStats, makeNotebook, mergeNotebook, missingQuote, normalizeTags, reviewLabels, reviewsCsv, undoBulkReview, validateNotebook} from './model.mjs';
import {judgment} from './reader-format.mjs';
import {phasesForExport} from './phases.mjs';
import {staticViewer} from './sharing.mjs';
import {$, activity, api, download, logEvent, notify, state} from './reader-state.mjs';
import {applyFilters} from './record-list.mjs';
import {knownRecords, preserveSavedJudgments, renderReview, updateProgress, updateReviewSummary, writeReviews} from './reviews.mjs';
import {reopenWhenIdle} from './dataset-open.mjs';
/** @typedef {import('./model.mjs').Review} Review */
const downloadJson = (value, filename) => download(JSON.stringify(value, null, 2), filename, 'application/json');
const today = () => new Date().toISOString().slice(0, 10);
function setComparison(other, filename) {
  state.comparison = other || null;
  state.comparisonName = filename || '';
  $('compare-option').hidden = !state.comparison;
  $('compare-summary').classList.toggle('hidden', !state.comparison);
  if (!state.comparison && $('review-filter').value === 'compare-disagree') $('review-filter').value = '';
  updateComparison();
  if (state.record) updateReviewSummary();
}
// The comparison summary follows the current local reviews, so changing a
// judgment after loading a notebook updates agreement and kappa immediately.
export function updateComparison() {
  if (!state.comparison) return;
  const stats = comparisonStats(state.reviews, state.comparison);
  const kappa = stats.kappa === null ? 'n/a' : stats.kappa.toFixed(2);
  $('compare-text').textContent = state.comparisonName + ': ' + stats.agree + ' / ' + stats.both + ' shared judgments agree · κ ' + kappa +
    ' · ' + stats.disagreements.length + ' disagree';
}
$('share-html').onclick = () => {
  if (!state.record) return;
  $('share-scope').value = 'current';
  $('share-scope').options[1].textContent = 'All filtered results (' + state.records.length + ')';
  $('share-reviews').checked = false;
  $('share-status').textContent = '';
  $('share-dialog').showModal();
};
$('share-cancel').onclick = () => $('share-dialog').close();
$('share-save').onclick = async () => {
  if (!state.record) return;
  const revision = state.meta.revision;
  const records = $('share-scope').value === 'current' ? [state.record] : [...state.records];
  const reviews = $('share-reviews').checked ? structuredClone(state.reviews) : {};
  const current = state.record;
  $('share-save').disabled = true;
  try {
    const loaded = [];
    for (const record of records) {
      if (!$('share-dialog').open) return;
      $('share-status').textContent = 'Preparing trajectory ' + (loaded.length + 1) + ' of ' + records.length + '…';
      loaded.push(record.id === current.id ? current : await api('/api/records/' + encodeURIComponent(record.id)));
      if (state.meta.revision !== revision) throw Error('The dataset changed. Please export again.');
    }
    if (!$('share-dialog').open) return;
    download(staticViewer(loaded, {reviews}), 'loupe-shared-trajectories.html', 'text/html');
    $('share-dialog').close();
    logEvent('download', {format: 'html', count: loaded.length});
  } catch (error) { $('share-status').textContent = error.message; }
  finally { $('share-save').disabled = false; }
};
$('download').onclick = () => {
  if (!state.record) return;
  downloadJson(phasesForExport(state.record, state.meta.revision), state.id + '.json');
  logEvent('download', {id: state.id});
};
$('export-reviews').onclick = () => {
  downloadJson(makeNotebook(state.reviews, state.meta), 'loupe-reviews-' + today() + '.json');
  logEvent('export', {format: 'json', reviews: Object.keys(state.reviews).length});
};
$('export-csv').onclick = () => {
  download(reviewsCsv(state.reviews, state.whole), 'loupe-reviews-' + today() + '.csv', 'text/csv');
  logEvent('export', {format: 'csv', reviews: Object.keys(state.reviews).length});
};
$('import-reviews').onclick = () => { state.fileMode = 'import'; $('review-file').click(); };
$('compare-reviews').onclick = () => { state.fileMode = 'compare'; $('review-file').click(); };
$('clear-comparison').onclick = () => { setComparison(null); applyFilters(); };
// The import and export menu opens above its button and closes once an item is chosen.
$('transfer-menu').addEventListener('beforetoggle', event => {
  if (event.newState !== 'open') return;
  const box = $('transfer-toggle').getBoundingClientRect(), menu = $('transfer-menu').style;
  menu.right = innerWidth - box.right + 'px';
  menu.top = '';
  menu.bottom = innerHeight - box.top + 6 + 'px';
});
// On a narrow window the sidebar scrolls with the page, so the button can be just below the header that stays at
// the top of the window, with no room above it. The menu then opens below the button. Its height is known only once it is shown.
$('transfer-menu').addEventListener('toggle', event => {
  if (event.newState !== 'open') return;
  const header = document.querySelector('body > header')?.getBoundingClientRect().bottom ?? 0;
  if ($('transfer-menu').getBoundingClientRect().top >= Math.max(0, header)) return;
  const menu = $('transfer-menu').style;
  menu.bottom = 'auto';
  menu.top = $('transfer-toggle').getBoundingClientRect().bottom + 6 + 'px';
});
$('transfer-menu').addEventListener('click', event => { if (event.target.closest('button')) $('transfer-menu').hidePopover(); });
$('review-file').onchange = async () => {
  const file = $('review-file').files[0];
  if (!file) return;
  // Reading the notebook comes before its write is queued; a reload here would drop it.
  // Imports and comparisons can overlap, so each one counts.
  activity.importing++;
  try {
    if (file.size > 5 * 1024 * 1024) throw Error('Review notebooks must be smaller than 5 MB.');
    const notebook = JSON.parse(await file.text());
    const known = knownRecords();
    // A quote must be text its message holds, which only the trajectory itself can show. The trajectories
    // the notebook quotes are read before anything is merged or compared, and a quote that is not in its
    // message rejects the whole notebook, as a mark on a message that does not exist does.
    const quoted = validateNotebook(notebook, state.meta, known).filter(entry => known.has(entry.id) && entry.evidence_quotes);
    if (quoted.length) notify('Checking the quotes in ' + quoted.length + (quoted.length === 1 ? ' review' : ' reviews') + ' against their trajectories…');
    const missing = await missingQuote(quoted, async id => {
      const record = state.record?.id === id ? state.record : await api('/api/records/' + encodeURIComponent(id) + (state.meta.scope ? '?whole=1' : ''));
      return record.display_messages ?? record.trajectory.messages;
    });
    if (missing) throw Error('The notebook quotes text that is not in message ' + (missing.message + 1) + ' of ' + missing.id + '. No reviews were imported.');
    if (state.fileMode === 'compare') {
      const result = compareNotebook(notebook, state.reviews, state.meta, known);
      setComparison(result.other, file.name);
      if (result.disagreements.length) $('review-filter').value = 'compare-disagree';
      await applyFilters();
      notify('Compared ' + result.count + ' reviews from ' + file.name + '. ' + result.agree + ' of ' + result.both +
        ' shared judgments agree. Skipped ' + result.skipped + ' unknown records. The comparison is not saved.');
      return;
    }
    // Imports share the same lock and merge against the latest saved notebook.
    const result = await writeReviews(latest => mergeNotebook(notebook, latest, state.meta, known));
    preserveSavedJudgments();
    updateProgress();
    if (state.record) renderReview();
    await applyFilters();
    notify('Imported ' + result.imported + ' reviews. Kept ' + result.kept + ' local reviews with equal or newer edits. Skipped ' + result.skipped + ' unknown records.');
  } catch (error) { notify((state.fileMode === 'compare' ? 'Comparison failed: ' : 'Import failed: ') + error.message, true); }
  finally {
    $('review-file').value = '';
    activity.importing--;
    reopenWhenIdle();
  }
};
// The bulk change: a judgment, a tag, or both for every trajectory the filters match, including those on
// other pages of the list, and a one-step undo of the last such change in this tab.
//
// The last bulk change, as the reviews it wrote and what each of them was before. Null when there is none to undo.
/** @type {{applied: Record<string, Review>, previous: Record<string, Review | null>} | null} */
let lastBulk = null;
// The trajectories the dialog was opened for. The dialog is modal, so the filters cannot change while it is open.
let targets = [];
const plural = (count, one, many = one + 's') => count.toLocaleString() + ' ' + (count === 1 ? one : many);
function change() {
  return {verdict: $('bulk-verdict').value, tag: normalizeTags([$('bulk-tag').value])[0] ?? '', replace: $('bulk-replace').checked};
}
// The dialog says what Apply would do before it does it, and Apply names how many reviews change.
function describe() {
  const wanted = change(), preview = bulkReview(state.reviews, targets, wanted, '');
  const lines = [];
  if (wanted.verdict) {
    const already = targets.length - preview.judged - preview.keptJudgments;
    lines.push(plural(preview.judged, 'trajectory', 'trajectories') + ' will get the judgment ' + judgment(wanted.verdict) +
      (preview.replaced ? ', replacing another judgment on ' + preview.replaced.toLocaleString() : '') + '.' +
      (preview.keptJudgments ? ' ' + plural(preview.keptJudgments, 'trajectory', 'trajectories') + ' with another judgment will keep it.' : '') +
      (already ? ' ' + plural(already, 'trajectory', 'trajectories') + ' already ' + (already === 1 ? 'has' : 'have') + ' it.' : ''));
  }
  if (wanted.tag) {
    const already = targets.length - preview.tagged - preview.full;
    lines.push(plural(preview.tagged, 'trajectory', 'trajectories') + ' will get the tag “' + wanted.tag + '”.' +
      (already ? ' ' + plural(already, 'trajectory', 'trajectories') + ' already ' + (already === 1 ? 'has' : 'have') + ' it.' : '') +
      (preview.full ? ' ' + plural(preview.full, 'review') + ' already ' + (preview.full === 1 ? 'holds' : 'hold') + ' ' + MAX_TAGS + ' tags and will not get it.' : ''));
  }
  $('bulk-summary').textContent = lines.length ? lines.join(' ') + ' Notes, evidence, and other tags are kept.' : 'Choose a judgment, a tag, or both.';
  $('bulk-apply').disabled = !preview.changed;
  $('bulk-apply').textContent = preview.changed ? 'Change ' + plural(preview.changed, 'review') : 'Apply';
}
$('bulk-open').onclick = () => {
  targets = state.records.map(record => record.id);
  const pages = Math.ceil(targets.length / state.pageSize);
  $('bulk-scope').textContent = 'The current filters match ' + plural(targets.length, 'trajectory', 'trajectories') +
    (pages > 1 ? ', on ' + pages + ' pages of the list' : '') + '. The change applies to every one of them.';
  $('bulk-verdict').replaceChildren(new Option('Leave judgments as they are', ''),
    ...reviewLabels(state.meta).map(label => new Option('Set ' + judgment(label), label)));
  $('bulk-replace').checked = false;
  $('bulk-tag').value = '';
  describe();
  $('bulk-dialog').showModal();
};
for (const id of ['bulk-verdict', 'bulk-replace']) $(id).onchange = describe;
$('bulk-tag').oninput = describe;
$('bulk-cancel').onclick = () => $('bulk-dialog').close();
// Redraws what the reviews show after a bulk change or its undo. The open trajectory stays open, as after a judgment.
async function showChanged() {
  if (state.record) renderReview();
  updateProgress();
  await applyFilters({autoSelect: false});
}
$('bulk-apply').onclick = async () => {
  const wanted = change(), ids = targets;
  $('bulk-apply').disabled = true;
  try {
    // The change is worked out again against the latest saved reviews, so edits from other tabs are kept.
    const result = await writeReviews(latest => bulkReview(latest, ids, wanted, new Date().toISOString()));
    $('bulk-dialog').close();
    lastBulk = result.changed ? {applied: Object.fromEntries(Object.keys(result.previous).map(id => [id, result.reviews[id]])), previous: result.previous} : lastBulk;
    $('bulk-undo').hidden = !lastBulk;
    await showChanged();
    const parts = [wanted.verdict && result.judged ? 'set the judgment ' + judgment(wanted.verdict) + ' on ' + result.judged.toLocaleString() : '',
      wanted.tag && result.tagged ? 'added the tag “' + wanted.tag + '” to ' + result.tagged.toLocaleString() : ''].filter(Boolean);
    notify('Changed ' + plural(result.changed, 'review') + ' of ' + plural(ids.length, 'matching trajectory', 'matching trajectories') +
      (parts.length ? ': ' + parts.join(' and ') : '') + '. Notes were kept.' + (result.changed ? ' Choose Undo bulk change in the Import / export menu to reverse it.' : ''));
  } catch {
    $('bulk-summary').textContent = 'Browser storage failed, so nothing was changed. Export your reviews to keep earlier edits.';
    $('bulk-apply').disabled = false;
  }
};
$('bulk-undo').onclick = async () => {
  const undo = lastBulk;
  if (!undo) return;
  try {
    const result = await writeReviews(latest => undoBulkReview(latest, undo));
    lastBulk = null;
    $('bulk-undo').hidden = true;
    await showChanged();
    notify('Undid the bulk change on ' + plural(result.restored, 'review') + '.' +
      (result.kept ? ' Kept ' + plural(result.kept, 'review') + ' edited since the change.' : ''));
  } catch { notify('Browser storage failed, so the bulk change was not undone.', true); }
};
