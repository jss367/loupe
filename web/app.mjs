// The reader page's entry point. It loads the reader modules, which wire up
// their own controls, and then opens the collection the server holds.
import {loadStoredReviews, nameLabels} from './model.mjs';
import {repeatCases, transcriptPairs} from './record-groups.mjs';
import {imageStyles} from './images.mjs';
import {parseHash} from './reader-format.mjs';
import {$, activity, api, notify, state} from './reader-state.mjs';
import {linkedEvidence, linkedFinding, restoreUrl} from './url-state.mjs';
import {applyFilters, distributionsShown, refresh, renderFieldControls, selectRecord} from './record-list.mjs';
import {jumpToMessage, showEmpty} from './conversation.mjs';
import {combineJudges, datasetAssessments, pickedJudge, setJudge, setJudges} from './judge.mjs';
import {knownRecords, loadBookmarks, preserveSavedJudgments, reviewKey, updateProgress} from './reviews.mjs';
import {loadLayers} from './annotations.mjs';
import {applyLabelVisibility, renderDatasetInfo} from './dataset-info.mjs';
import './dataset-open.mjs';
import {showRecentInPanel, showStart} from './reader-start.mjs';
import {watchFiles} from './file-watch.mjs';
import './transfer.mjs';
import './layout.mjs';
import './keyboard.mjs';
import {restoreInvestigation, setupInvestigations} from './investigations.mjs';
const imageStyle = document.createElement('style');
imageStyle.textContent = imageStyles;
document.head.append(imageStyle);
(async () => {
  try {
    const meta = await api('/api/meta');
    if (meta.experiment && !location.hash && !location.search) {
      location.replace('/experiment');
      return;
    }
    activity.shownCollection = meta.collection_id;
    document.querySelector('.site-nav').dispatchEvent(new CustomEvent('reader-collection', {detail: meta}));
    $('update-loupe').classList.toggle('hidden', !meta.can_update);
    if (meta.update_notice) notify(meta.update_notice);
    if (meta.empty) {
      $('dataset-eyebrow').textContent = meta.title;
      $('source-note').textContent = meta.note;
      $('result-count').textContent = 'No dataset open';
      document.querySelector('.filters').classList.add('hidden');
      document.body.classList.add('no-collection');
      await showStart(meta);
      return;
    }
    const data = await api('/api/records');
    state.meta = meta;
    nameLabels(meta.labels);
    state.catalog = data.records;
    state.whole = meta.scope?.investigation ? (await api('/api/records?whole=1')).records : data.records;
    state.pairs = transcriptPairs(data.records);
    state.cases = repeatCases(data.records);
    $('group-toggle').classList.toggle('hidden', !state.cases.size);
    loadLayers();
    state.candidates = data.records;
    $('total').textContent = meta.total.toLocaleString();
    loadBookmarks();
    renderDatasetInfo();
    showRecentInPanel();
    try {
      const stored = localStorage.getItem(reviewKey());
      if (stored) state.reviews = loadStoredReviews(JSON.parse(stored), meta, knownRecords());
    } catch { notify('Saved reviews could not be loaded. Browser storage may be unavailable or contain an invalid notebook.', true); }
    preserveSavedJudgments();
    // The threshold and positive label decide which "Judge says" filters exist,
    // so they are restored before those filters are built and the rest of the address read.
    renderFieldControls();
    setJudges(datasetAssessments());
    restoreUrl(['jc', 'judge']);
    combineJudges();
    setJudge(pickedJudge());
    restoreUrl(['jt', 'jp', 'by']);
    updateProgress();
    $('import-reviews').disabled = $('compare-reviews').disabled = $('load-judge').disabled = $('bulk-open').disabled = false;
    const serverSide = restoreUrl();
    if (!state.cases.size) $('group-repeats').checked = false;
    applyLabelVisibility();
    setupInvestigations();
    const linked = parseHash(location.hash);
    state.id = linked.id;
    if (linked.id && state.catalog.some(record => record.id === linked.id)) await selectRecord(linked.id);
    // A table restored with its distributions showing needs the facets, which only a search brings.
    // The linked record stays open when the address's filters leave it out of the list, as a record does after a
    // judgment takes it out of the queue it was opened from.
    if (serverSide || distributionsShown()) await refresh({keepOpen: true}); else await applyFilters({keepOpen: true});
    // Filters can re-render the conversation, so scroll to the message last.
    if (linkedFinding.id && state.record?.id === linked.id) {
      const card = [...$('findings-list').children].find(card => card.dataset.layer === $('layer-filter').value && card.dataset.finding === linkedFinding.id);
      if (card) {
        $('findings-panel').open = true;
        card.tabIndex = -1;
        card.focus();
      }
    }
    if (linkedEvidence.key && !state.hideLabels && state.record?.id === linked.id) $('cited-evidence-title').focus();
    if (linked.message !== null && state.record?.id === linked.id) jumpToMessage(linked.message);
    restoreInvestigation();
    watchFiles(meta);
  } catch (error) {
    showEmpty('Unable to load collection', error.message);
    if (new URLSearchParams(location.search).has('pin')) $('welcome').append(Object.assign(document.createElement('a'), {href:'/', textContent:'Return to the current dataset'}));
  }
})();
