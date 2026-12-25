// The collection's own description: its labels, splits, and source, and
// showing or hiding the dataset labels.
import {positiveLabel, reviewLabels} from './model.mjs';
import {esc, judgment} from './reader-format.mjs';
import {$, labelsShown, logEvent, state} from './reader-state.mjs';
import {fieldsShown, fillFieldValues, refresh, renderList, showSecondField} from './record-list.mjs';
import {renderConversation, renderHeader} from './conversation.mjs';
import {renderJudge} from './judge.mjs';
import {renderJudgments, updateProgress, updateReviewSummary} from './reviews.mjs';
import {updateCitations} from './annotations.mjs';
import {checkProblems, namedSplitOptions, splitParts} from './named-splits.mjs';
// The named splits the dataset's card lists: the Named split filter's options, and each split under About this
// dataset with how many of its map's rows match a record in each part.
function renderNamedSplits(splits) {
  const options = namedSplitOptions(splits);
  $('named-split').replaceChildren(new Option('All records', ''), ...options.map(option => new Option(option.label, option.value)));
  $('named-split-row').classList.toggle('hidden', !options.length);
  if (!splits?.length) { $('named-splits-info').replaceChildren(); return; }
  const count = n => n.toLocaleString('en');
  $('named-splits-info').innerHTML = '<h3>Named splits</h3>' + splits.map(split => {
    const parts = splitParts(split, split.check ?? null);
    const lines = split.error ? ['<span class="split-problem">' + esc(split.error) + '</span>']
      : parts.map(row => esc(row.part) + ': ' + (row.matched == null ? count(row.inMap ?? 0) + ' in the map'
        : count(row.matched) + ' of ' + count(row.inMap ?? 0) + ' map rows match a record') +
        (row.mapDiffers ? ' <span class="split-problem">(the card expects ' + count(row.expected) + ')</span>' : ''));
    lines.push(...checkProblems(split.check ?? null).map(problem => '<span class="split-problem">' + esc(problem) + '</span>'));
    return '<p><span class="split-handle">' + esc(split.handle) + '</span>' + (split.name ? ' ' + esc(split.name) : '') +
      lines.map(line => '<br>' + line).join('') + '</p>';
  }).join('');
}
export function renderDatasetInfo() {
  const meta = state.meta;
  const labels = meta.labels ?? [];
  $('label').replaceChildren(new Option('All labels', ''), ...labels.map(label => new Option(label.name, String(label.value))));
  const splits = meta.splits ?? [...new Set(state.catalog.map(record => record.split))];
  $('split').replaceChildren(new Option('All splits', ''), ...splits.map(split => new Option(split, split)));
  $('split').classList.toggle('hidden', splits.length < 2);
  renderNamedSplits(meta.named_splits);
  renderJudgments();
  for (const label of reviewLabels(meta)) $('review-filter').add(new Option('Judged ' + judgment(label), 'verdict:' + label));
  // A collection that declares which of its two labels is positive shows each
  // label's count, the positive one second. Any other shows the labeled records
  // and how many labels they use.
  const names = labels.map(label => label.name);
  const positive = names.includes(meta.positive_label) ? positiveLabel(names, meta) : '';
  const stats = positive
    ? [...labels].sort((a, b) => Number(a.name === positive) - Number(b.name === positive)).map(label => [label.count, 'Labeled ' + label.name])
    : [[labels.reduce((sum, label) => sum + label.count, 0), 'Labeled records'], [labels.length, 'Distinct labels']];
  ['label-stat-1', 'label-stat-2'].forEach((id, index) => {
    $(id).textContent = stats[index][0];
    $(id).nextElementSibling.textContent = stats[index][1];
  });
  $('reader-prefix').hidden = false;
  $('dataset-eyebrow').textContent = $('dataset-eyebrow').title = meta.title || 'Conversation';
  if (meta.registry_card) {
    const card = meta.registry_card;
    $('dataset-eyebrow').textContent += ' · Label definitions';
    $('registry-card').innerHTML = '<h3>Registry label definitions</h3><p>' + esc(card.id) + ' · ' + esc(card.file) + ' · SHA-256 ' + esc(card.sha256.slice(0, 12)) + '</p>' +
      card.fields.map(([label, value]) => '<p><strong>' + esc(label) + '</strong><br>' + esc(value) + '</p>').join('');
  } else {
    $('registry-card').replaceChildren();
  }
  $('source-note').innerHTML = esc(meta.note || '') + (meta.source_url
    ? ' <a href="' + esc(meta.source_url) + '" target="_blank" rel="noreferrer">Author’s release ↗</a>' : '') +
    (meta.has_labels === false ? ' This file has no dataset labels.' : '');
  if (meta.dataset_location) {
    const source = document.createElement('div');
    source.textContent = 'Dataset source · ' + meta.dataset_location;
    $('source-note').append(source);
  }
  if (meta.has_labels === false) /** @type {NodeListOf<HTMLOptionElement>} */ (document.querySelectorAll('.label-option')).forEach(option => option.hidden = true);
  const datasets = new Map(state.catalog.filter(record => record.dataset).map(record => [record.dataset, record.dataset_title || record.dataset]));
  $('dataset').replaceChildren(new Option('All datasets', ''), ...[...datasets].map(([key, title]) => new Option(title, key)));
  $('dataset').classList.toggle('hidden', datasets.size < 2);
  // Sorting by split or dataset, and the table's columns for them, need more than one to tell apart.
  state.several = {splits: splits.length > 1, datasets: datasets.size > 1};
  /** @type {NodeListOf<HTMLOptionElement>} */ (document.querySelectorAll('.split-option')).forEach(option => option.hidden = !state.several.splits);
  /** @type {NodeListOf<HTMLOptionElement>} */ (document.querySelectorAll('.dataset-option')).forEach(option => option.hidden = !state.several.datasets);
}
export function applyLabelVisibility() {
  $('hide-labels').checked = state.hideLabels;
  $('label-stat-1').closest('.stat').classList.toggle('hidden', !labelsShown());
  $('label-stat-2').closest('.stat').classList.toggle('hidden', !labelsShown());
  $('label').classList.toggle('hidden', !labelsShown());
  const hasExamples = state.meta?.audit_examples !== false && state.catalog.some(record => record.example_note);
  $('examples-filter').classList.toggle('hidden', !labelsShown() || !hasExamples);
  if (!hasExamples) $('examples').checked = false;
  /** @type {NodeListOf<HTMLOptionElement>} */ (document.querySelectorAll('.label-option')).forEach(option => option.hidden = !labelsShown());
  $('field-filter-row').classList.toggle('hidden', !fieldsShown());
  if (!fieldsShown()) { $('field-filter').value = ''; fillFieldValues(); }
  showSecondField();
  if (!labelsShown()) {
    $('label').value = '';
    $('examples').checked = false;
    if (['agree', 'disagree'].includes($('review-filter').value)) $('review-filter').value = '';
  }
  // Updates the judge filters before the list is drawn, since hiding labels hides them.
  renderJudge();
  renderHeader();
  if (state.record) updateReviewSummary();
  updateCitations();
  if (state.record?.preference || state.record?.twin_id) renderConversation();
  renderList();
  updateProgress();
}
$('hide-labels').onchange = () => {
  state.hideLabels = $('hide-labels').checked;
  try { localStorage.setItem('loupe-hide-labels', String(state.hideLabels)); } catch { /* Session preference still works. */ }
  logEvent('labels', {hidden: state.hideLabels});
  applyLabelVisibility();
  refresh();
};
