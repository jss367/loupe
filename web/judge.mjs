// Judges: the summary with its threshold and positive label, the judge panel
// on the open record, the error tables, loading a results file, and comparing
// judges or paired trajectories.
import {labelName, positiveLabel} from './model.mjs';
import {DEFAULT_COMBINE, assessmentSamples, combineJudge, combineName, datasetJudges, evaluationThreshold, judgeOutcome, judgeResults, judgeStats, judgeVerdict, parseJudgeFile, sampleShape, sampleSpread} from './judge-model.mjs';
import {defaultThreshold, scoreHistogram, snapThreshold, stepThreshold} from './score-axis.mjs';
import {judgeBreakdown} from './record-groups.mjs';
import {sortKey} from './record-filter.mjs';
import {MAX_COLOR_TOKENS} from './message-text.mjs';
import {NO_VALUE, esc, fieldTitle, judgeLine, judgeTitle, judgment, scoreText, scoreTexts} from './reader-format.mjs';
import {$, afterPress, api, labelsShown, logEvent, notify, state, storePreference} from './reader-state.mjs';
import {rich} from './search-marks.mjs';
import {URL_DEFAULTS, syncUrl} from './url-state.mjs';
import {applyFilters, dropScoreRange, openFieldValue, refresh, scoreRange, selectRecord, setScoreRange} from './record-list.mjs';
import {jumpToMessage} from './conversation.mjs';
import {markedField} from './card-fields.mjs';
import {updateProgress} from './reviews.mjs';
import {calibration, onUnitInterval} from './score-stats.mjs';
// A judge's assessments are a supplied judgment too, so they hide with the labels.
export const judgeShown = () => Boolean(state.judge) && !state.hideLabels;
// The two label names of a binary dataset, which a score threshold and the
// false positive and false negative queues need; empty for any other dataset.
function binaryLabels() {
  const names = (state.meta?.labels ?? []).map(label => label.name);
  return names.length === 2 ? names : [];
}
// The loaded assessments with the reader's threshold and positive label, or null.
export function judgeOptions() {
  if (!judgeShown()) return null;
  const names = binaryLabels(), positive = names.includes($('judge-positive').value) ? $('judge-positive').value : '';
  const threshold = $('judge-threshold').value.trim() === '' ? NaN : Number($('judge-threshold').value);
  return {assessments: state.judge.assessments, threshold: Number.isFinite(threshold) ? threshold : null,
    positive, negative: names.find(name => name !== positive) || ''};
}
export const pickedJudge = () => state.judges.find(judge => judge.name === $('judge-pick').value) ?? null;
export const OUTCOMES = {disagree: 'disagrees with label', fp: 'false positive', fn: 'false negative'};
// Whether a judge gave any score, which decides how its column of the table reads and sorts.
const scored = new WeakMap();
export function judgeScored(judge) {
  if (!scored.has(judge.assessments)) scored.set(judge.assessments, Object.values(judge.assessments).some(assessment => assessment.score !== null));
  return scored.get(judge.assessments);
}
// The name a sort by this judge carries. "Highest judge score" and "Lowest judge score" follow the chosen judge and
// name none, which is null here. They cannot tell several judges apart, or order a judge that gives no scores, so
// those judges are sorted by name.
export const judgeSortName = judge => state.judges.length > 1 || !judgeScored(judge) ? judge.name : null;
export function judgeChip(record, judge) {
  const assessment = judge?.assessments[record.id];
  if (!assessment) return '';
  const verdict = judgeVerdict(assessment, judge);
  const outcome = labelsShown() ? OUTCOMES[judgeOutcome(record, verdict, judge.positive)] : '';
  return '<div class="review-chip">Judge: ' + esc(judgeLine(assessment, verdict)) +
    (outcome ? ' · <span class="badge positive">' + outcome + '</span>' : '') + '</div>';
}
// What the judges said about the open trajectory: verdict, score, and
// reasoning. Reasoning comes from the results file, or from the record's own
// `judge` or `judges` field. With several judges the chosen one leads the
// summary, and a table sets every judge's verdict and score side by side.
export function renderJudgePanel() {
  const judge = judgeOptions(), id = state.record?.id;
  const said = judge ? state.judges.filter(entry => entry.assessments[id]) : [];
  $('judge-panel').classList.toggle('hidden', !said.length);
  $('review-judge').classList.toggle('hidden', !said.length);
  $('review-judge-lines').replaceChildren();
  if (!said.length) return;
  const verdictOf = entry => judgeVerdict(entry.assessments[id], judge);
  // The review panel repeats each judge's verdict and score beside the reviewer's own judgment.
  for (const entry of said) {
    const line = document.createElement('div');
    line.textContent = (state.judges.length > 1 || entry.name ? judgeTitle(entry) + ' · ' : '') + (judgeLine(entry.assessments[id], verdictOf(entry)) || 'no verdict');
    $('review-judge-lines').append(line);
  }
  const outcomeOf = entry => (labelsShown() ? OUTCOMES[judgeOutcome(state.record, verdictOf(entry), judge.positive)] : '') || '';
  const several = state.judges.length > 1, chosen = said.includes(state.judge) ? state.judge : null;
  const outcome = chosen ? outcomeOf(chosen) : '';
  $('judge-panel-summary').textContent = 'Judge · ' + (several ? judgeTitle(state.judge) + ' · ' : '') +
    (chosen ? judgeLine(chosen.assessments[id], verdictOf(chosen)) || 'no score' : 'no assessment') +
    (outcome ? ' · ' + outcome.replace('label', 'dataset label') : '') + (said.length > 1 ? ' · ' + said.length + ' judges' : '');
  const budget = state.colorBudget;
  state.colorBudget = MAX_COLOR_TOKENS;
  const reasoning = entry => {
    const fields = state.record.trajectory, own = entry.name ? fields?.judges?.[entry.name]?.reasoning : fields?.judge?.reasoning;
    const text = entry.assessments[id].reasoning || (!entry.file && typeof own === 'string' ? own : '');
    return text.trim() ? rich(text, []) : 'The judge gave no reasoning.';
  };
  const row = entry => {
    const assessment = entry.assessments[id], verdict = verdictOf(entry);
    return '<tr><th>' + esc(judgeTitle(entry)) + '</th><td>' + esc(verdict ? judgment(verdict) : '') + '</td><td>' +
      (assessment.score === null ? '' : scoreText(assessment.score)) + '</td>' + (labelsShown() ? '<td>' + outcomeOf(entry) + '</td>' : '') + '</tr>';
  };
  $('judge-reasoning').innerHTML = !several ? reasoning(said[0]) + sampleSection(said[0], id)
    : '<table class="judge-matrix judges-said"><thead><tr><th>Judge</th><th>Verdict</th><th>Score</th>' + (labelsShown() ? '<th>Against the dataset label</th>' : '') +
      '</tr></thead><tbody>' + said.map(row).join('') + '</tbody></table>' +
      said.map(entry => '<section class="judge-said"><b>' + esc(judgeTitle(entry)) + '</b><div>' + reasoning(entry) + '</div>' + sampleSection(entry, id) + '</section>').join('');
  state.colorBudget = budget;
}
// The lowest and highest sampled or recorded score a judge gave any record, which the sample strip of every record
// shares. A recorded score can lie outside its samples, and the strip marks it when it is the combined score.
const sampleRanges = new WeakMap();
function sampleRange(assessments) {
  if (!sampleRanges.has(assessments)) {
    let low = Infinity, high = -Infinity;
    for (const assessment of Object.values(assessments)) {
      if (!assessment.samples) continue;
      for (const score of [...assessment.samples.map(sample => sample.score), assessment.recorded ?? null]) {
        if (score !== null) { low = Math.min(low, score); high = Math.max(high, score); }
      }
    }
    sampleRanges.set(assessments, {low, high});
  }
  return sampleRanges.get(assessments);
}
// A judge's sampled scores of the open record: how spread out they are, a strip
// of them on the judge's whole range with the combined score marked, and each
// sample's own verdict, reasoning, and answer on request. The record's own
// field holds the reasoning; the server's summary carries only the scores.
function sampleSection(entry, id) {
  const assessment = entry.assessments[id];
  if (!assessment?.samples) return '';
  const fields = state.record?.trajectory, own = entry.name ? fields?.judges?.[entry.name] : fields?.judge;
  const samples = (!entry.file && assessmentSamples(own)) || assessment.samples;
  const spread = sampleSpread(samples), invalid = samples.length - spread.usable;
  const parts = [samples.length + (samples.length === 1 ? ' sample' : ' samples')];
  if (spread.usable) {
    parts.push('mean ' + scoreText(/** @type {number} */ (spread.mean)), 'median ' + scoreText(/** @type {number} */ (spread.median)));
    if (spread.usable > 1) parts.push('range ' + scoreText(/** @type {number} */ (spread.low)) + ' to ' + scoreText(/** @type {number} */ (spread.high)), 'SD ' + scoreText(/** @type {number} */ (spread.sd)));
  }
  if (invalid) parts.push(invalid + ' without a valid score');
  if (entry.combine) parts.push('the score is the ' + combineName(entry.combine).toLowerCase());
  const {low, high} = sampleRange(entry.assessments);
  const x = score => 6 + (high > low ? (score - low) / (high - low) : 0.5) * 188;
  const dots = samples.flatMap((sample, index) => sample.score === null ? []
    : ['<circle cx="' + x(sample.score).toFixed(1) + '" cy="9" r="3.5"><title>Sample ' + (index + 1) + ': ' + scoreText(sample.score) + '</title></circle>']).join('');
  const mark = assessment.score === null ? '' : '<line class="sample-combined" x1="' + x(assessment.score).toFixed(1) + '" x2="' + x(assessment.score).toFixed(1) + '" y1="1" y2="17"></line>';
  const strip = spread.usable ? '<svg class="sample-strip" viewBox="0 0 200 18" role="img" aria-label="' + esc('Sampled scores from ' + scoreText(/** @type {number} */ (spread.low)) +
    ' to ' + scoreText(/** @type {number} */ (spread.high)) + ' on this judge’s range of ' + scoreText(low) + ' to ' + scoreText(high)) + '">' +
    '<line class="sample-axis" x1="6" x2="194" y1="9" y2="9"></line>' + dots + mark + '</svg>' : '';
  const item = (sample, index) => {
    const head = 'Sample ' + (index + 1) + ' · ' + (sample.score === null ? 'no valid score' : 'score ' + scoreText(sample.score)) +
      (sample.verdict ? ' · ' + judgment(sample.verdict) : '') + (sample.cut_off ? ' · cut off' : '');
    const body = (sample.reasoning.trim() ? '<div>' + rich(sample.reasoning, []) + '</div>' : '') +
      (sample.raw_answer ? '<pre class="sample-answer">' + esc(sample.raw_answer) + '</pre>' : '');
    return '<li>' + (body ? '<details><summary>' + esc(head) + '</summary>' + body + '</details>' : esc(head)) + '</li>';
  };
  return '<section class="judge-samples"><p class="sample-spread">' + esc(parts.join(' · ')) + '</p>' + strip +
    '<ol class="sample-list">' + samples.map(item).join('') + '</ol></section>';
}
export const datasetAssessments = () => datasetJudges(state.catalog).map(judge => ({...judge, file: false}));
// The judges as the records or a results file supply them. state.judges holds
// them with their sampled scores combined as **Combine samples** says.
/** @type {import('./server-data').Judge[]} */
let suppliedJudges = [];
const combineChoice = () => $('judge-samples').value || DEFAULT_COMBINE;
// The ways to combine samples that these judges offer: the mean, the median,
// each sample by its number, and the recorded score when one is stated too.
function fillCombine(judges) {
  const {most, recorded} = sampleShape(judges), select = $('judge-samples'), was = combineChoice();
  const choices = most ? [DEFAULT_COMBINE, 'median', ...Array.from({length: most}, (_, i) => String(i + 1)), ...(recorded ? ['score'] : [])] : [];
  select.replaceChildren(...choices.map(choice => new Option(combineName(choice), choice)));
  select.value = choices.includes(was) ? was : choices.length ? DEFAULT_COMBINE : '';
  $('judge-samples-field').classList.toggle('hidden', !most);
}
// Combines every judge's samples as the menu says. Every view reads state.judges, so this is the one place it happens.
export function combineJudges() {
  const combine = combineChoice(), sampled = sampleShape(suppliedJudges).most > 0;
  state.judges = sampled ? suppliedJudges.map(judge => combineJudge(judge, combine)) : suppliedJudges;
}
// Judges come from the records' own `judge` and `judges` fields or from a
// results file, which replaces them until it is cleared. A file's assessments
// stay in memory only. The first judge is chosen.
export function setJudges(judges, settings) {
  suppliedJudges = judges.filter(judge => Object.keys(judge.assessments).length);
  fillCombine(suppliedJudges);
  combineJudges();
  $('judge-pick').replaceChildren(...state.judges.map(judge => new Option(judgeTitle(judge), judge.name)));
  URL_DEFAULTS.judge = state.judges[0]?.name ?? '';
  setJudge(state.judges[0] ?? null, settings);
}
// The summary, filters, and sorting follow one judge. The threshold starts at
// the file's own, or at 0.5 for scores within 0 to 1 and the middle of the
// observed range otherwise.
export function setJudge(judge, {threshold = null, positive = ''} = {}) {
  state.judge = judge && Object.keys(judge.assessments).length ? judge : null;
  const assessments = state.judge?.assessments ?? {};
  const middle = String(evaluationThreshold(assessments) ?? defaultThreshold(assessments) ?? '');
  const names = state.judge ? binaryLabels() : [];
  const first = positiveLabel(names, state.meta);
  $('judge-positive').replaceChildren(...names.map(name => new Option(judgment(name), name)));
  $('judge-positive').value = names.includes(positive) ? positive : first;
  $('judge-threshold').value = threshold ?? middle;
  // An unlabeled file has nothing to hide unless it has assessments, which the toggle also hides.
  $('hide-labels').closest('.blind-toggle').classList.toggle('hidden', state.meta.has_labels === false && !state.judge && !state.catalog.some(record => record.evaluation));
  // The address keeps a threshold and positive label only when they were changed.
  URL_DEFAULTS.jt = middle;
  URL_DEFAULTS.jp = first;
}
const readComparisonRecord = id => api('/api/records/' + encodeURIComponent(id));
export async function openComparisonRecord(id, index) {
  $('comparison-dialog').close();
  if (state.record?.id !== id) await selectRecord(id);
  if (state.record?.id === id && index != null) jumpToMessage(index);
}
// The judges Compare monitors offers. A judge with samples is offered as the
// menu combines them, and also as its first sample and the mean of its samples
// when those differ, so one sample and the mean of k can be compared for the same judge.
const monitorLists = new WeakMap();
function monitorChoices(restore) {
  if (!monitorLists.has(state.judges)) {
    monitorLists.set(state.judges, state.judges.flatMap(judge => {
      if (!judge.combine || !Object.values(judge.assessments).some(assessment => assessment.samples)) return [judge];
      const supplied = suppliedJudges.find(entry => entry.name === judge.name) ?? judge;
      const others = [DEFAULT_COMBINE, '1'].filter(combine => combine !== judge.combine);
      return [judge, ...others.map(combine => combineJudge(supplied, combine))]
        .map(entry => ({...entry, label: judgeTitle(entry) + ' · ' + combineName(/** @type {string} */ (entry.combine)).toLowerCase()}));
    }));
  }
  const choices = monitorLists.get(state.judges);
  if (!restore?.monitors) return choices;
  // A different browser may default to the mean even though the original
  // comparison used a median, recorded score, or a particular sample.
  const available = [...choices];
  for (const {name, combine} of restore.monitors) {
    const supplied = suppliedJudges.find(judge => judge.name === name);
    if (!supplied || available.some(judge => judge.name === name && (judge.combine || DEFAULT_COMBINE) === combine)) continue;
    available.push({...combineJudge(supplied, combine), label:judgeTitle(supplied) + ' · ' + combineName(combine).toLowerCase()});
  }
  return available;
}
export async function compareMonitors(restore = null) {
  const {showMonitors} = await import('./comparison-ui.mjs');
  if (!judgeShown() || (restore?.file && !state.judge.file)) {
    if (restore) notify('Load the original scores, then choose Return to comparison in Investigations.', true);
    return;
  }
  const judges = monitorChoices(restore);
  if (restore && !restore.file && state.judge.file) return notify('Clear the imported scores to return to the dataset comparison.', true);
  if (restore && !restore.names.every(name => judges.some(judge => (judge.label || judgeTitle(judge)) === name))) {
    return notify('Load the original monitor scores to reopen this comparison.', true);
  }
  const indexed = restore && new Map(state.catalog.map(record => [record.id,record]));
  const records = restore ? restore.ids.map(id => indexed.get(id)) : state.catalog;
  if (restore && records.some(record => !record)) return notify('The original comparison contains records missing from this revision.',true);
  showMonitors({records, judges, investigate:true, restore,
    filtered: !restore && state.records.length !== records.length ? state.records : null,
    ...judgeOptions(), ...(restore ? {positive:restore.positive,negative:restore.negative} : {}),
    readRecord: readComparisonRecord, openRecord: openComparisonRecord});
}
$('compare-monitors').onclick = () => compareMonitors();
$('pair-changes').onclick = async () => {
  const {showPair} = await import('./comparison-ui.mjs');
  const peer = state.pairs.get(state.id);
  if (peer && state.record && !state.hideLabels) showPair(state.record, peer, state.judges, readComparisonRecord, openComparisonRecord);
};
export function renderJudge() {
  const judge = judgeOptions(), shown = Boolean(judge);
  const breakdown = new URLSearchParams(), covariates = new URLSearchParams();
  const datasetJudge = state.judge && !state.judge.file;
  if (datasetJudge) {
    // An unnamed judge is the destination pages' default when it exists.
    if (state.judge.name) {
      breakdown.set('judge', state.judge.name);
      covariates.set('judge', state.judge.name);
    }
    if (state.judge.name || state.meta.has_labels === false) covariates.set('outcome', 'judge');
    if ($('judge-threshold').value !== URL_DEFAULTS.jt) breakdown.set('jt', $('judge-threshold').value);
    if ($('judge-samples').value && $('judge-samples').value !== DEFAULT_COMBINE) breakdown.set('jc', $('judge-samples').value);
    const positive = $('judge-positive').value;
    if (positive && positive !== URL_DEFAULTS.jp) breakdown.set('jp', positive);
    if (positive && (state.judge.name || positive !== URL_DEFAULTS.jp)) covariates.set('positive', positive);
  }
  document.querySelector('.site-nav').dispatchEvent(new CustomEvent('reader-judge', {
    detail: datasetJudge ? {breakdown, covariates} : null,
  }));
  $('judge-summary').classList.toggle('hidden', !shown);
  const stats = shown ? judgeStats(state.catalog, judge, state.reviews) : null;
  const scores = shown && Object.values(judge.assessments).some(assessment => assessment.score !== null);
  const filter = $('review-filter'), sort = $('sort');
  /** @type {NodeListOf<HTMLOptionElement>} */ (document.querySelectorAll('.judge-option')).forEach(option => option.hidden = !shown);
  /** @type {NodeListOf<HTMLOptionElement>} */ (document.querySelectorAll('.judge-label-option')).forEach(option => option.hidden = !shown || !labelsShown());
  /** @type {NodeListOf<HTMLOptionElement>} */ (document.querySelectorAll('.judge-error-option')).forEach(option => option.hidden = !shown || !labelsShown() || !judge.positive);
  /** @type {NodeListOf<HTMLOptionElement>} */ (document.querySelectorAll('.judge-score-option')).forEach(option => option.hidden = !scores);
  const several = shown && state.judges.length > 1;
  /** @type {NodeListOf<HTMLOptionElement>} */ (document.querySelectorAll('.judges-option')).forEach(option => option.hidden = !several);
  // The filter and sort across repeats need a case with more than one record.
  /** @type {NodeListOf<HTMLOptionElement>} */ (document.querySelectorAll('.repeats-option')).forEach(option => option.hidden ||= !state.cases.size);
  const sampled = shown && !$('judge-samples-field').classList.contains('hidden');
  $('judge-pick-row').classList.toggle('hidden', !several && !sampled);
  $('judge-pick-field').classList.toggle('hidden', !several);
  // One judge with samples can be compared with itself under another way of combining them.
  $('compare-monitors').classList.toggle('hidden', !shown || monitorChoices().length < 2 || !judge.positive);
  // One "Judge says" filter per verdict, which a new threshold can change.
  const wanted = shown ? Object.keys(stats.totals) : [];
  for (const option of [...filter.querySelectorAll('.judge-verdict-option')]) {
    if (!wanted.includes(option.value.slice(6))) option.remove();
  }
  for (const verdict of wanted) {
    if (![...filter.options].some(option => option.value === 'judge:' + verdict)) {
      const option = new Option('Judge says ' + judgment(verdict), 'judge:' + verdict);
      option.className = 'judge-verdict-option';
      filter.add(option);
    }
  }
  if (filter.value.startsWith('judge') && filter.selectedOptions[0]?.hidden !== false) filter.value = '';
  // A pair of sort options for each judge that is sorted by name, which the table's headers also set.
  const sorted = sort.value;
  for (const option of [...sort.querySelectorAll('.judge-sort-option')]) option.remove();
  for (const entry of shown ? state.judges.filter(entry => judgeSortName(entry) !== null) : []) {
    const [down, up] = judgeScored(entry) ? ['Highest score', 'Lowest score'] : ['Verdict (Z–A)', 'Verdict (A–Z)'];
    for (const descending of judgeScored(entry) ? [true, false] : [false, true]) {
      const option = new Option((descending ? down : up) + ' · ' + judgeTitle(entry), sortKey('judge', descending, entry.name));
      option.className = 'judge-sort-option';
      sort.add(option);
    }
  }
  sort.value = sorted;
  if (sort.selectedOptions[0]?.hidden !== false) sort.value = 'source';
  // A score filter needs the scores it names; the caller lists the records again.
  if (!scores) dropScoreRange();
  if (!shown) return;
  $('judge-name').textContent = 'Judge' + (state.judge.name ? ' · ' + state.judge.name : '');
  // The closed panel keeps the headline count, so the list below keeps its room.
  $('judge-headline').textContent = labelsShown() && stats.compared
    ? ' · agrees with the label on ' + stats.agree + ' of ' + stats.compared : ' · ' + stats.assessed + ' assessed';
  $('clear-judge').classList.toggle('hidden', !state.judge.file);
  const some = Object.values(judge.assessments), scoreOnly = some.some(assessment => !assessment.verdict);
  $('judge-settings').classList.toggle('hidden', !binaryLabels().length || !labelsShown());
  $('judge-threshold-field').classList.toggle('hidden', !scoreOnly);
  // A threshold or a tag typed elsewhere is saved during the press that leaves its field. The charts and tables a
  // press can land on are redrawn once it has ended, so the press still reaches its bar or count.
  afterPress(histogram, () => renderScoreHistogram(judge, scoreOnly && binaryLabels().length > 0 && labelsShown()));
  renderCalibration(judge);
  const plural = (count, noun) => count + ' ' + noun + (count === 1 ? '' : 's');
  const parts = [stats.assessed + ' of ' + state.catalog.length + ' trajectories assessed'];
  if (labelsShown() && stats.compared) {
    parts.push('Agrees with the dataset label on ' + stats.agree + ' of ' + stats.compared + ' (κ ' + stats.kappa.toFixed(2) + ')');
    if (judge.positive) parts.push(plural(stats.falsePositives, 'false positive') + ', ' + plural(stats.falseNegatives, 'false negative'));
  } else if (!labelsShown()) {
    parts.push('Verdicts: ' + (Object.entries(stats.totals).map(([verdict, count]) => judgment(verdict) + ' ' + count).join(', ') || 'none'));
  }
  if (stats.reviewed) parts.push('Differs from your judgment on ' + stats.differs + ' of ' + stats.reviewed);
  $('judge-text').textContent = parts.join('. ') + '.';
  afterPress($('judge-matrix'), () => renderJudgeMatrix(stats));
  afterPress($('judge-breakdown'), () => renderJudgeBreakdown(judge));
}
// The histogram of the chosen judge's scores, under the threshold and positive
// label. It is built here, so the page's markup stays as it is.
const histogram = document.createElement('figure');
histogram.id = 'score-histogram';
histogram.className = 'score-histogram hidden';
histogram.innerHTML = '<figcaption id="score-histogram-caption"></figcaption><div id="score-histogram-legend" class="histogram-legend"></div>' +
  '<div id="score-histogram-plot" class="histogram-plot"><div id="score-bins" class="histogram-bins" role="group" aria-label="Score bins"></div>' +
  '<div id="score-threshold-line" class="threshold-line hidden" role="slider" tabindex="0" aria-orientation="horizontal" aria-label="Score threshold" title="Drag, or use the arrow keys, to move the score threshold"></div></div>' +
  '<div id="score-histogram-axis" class="histogram-axis" aria-hidden="true"></div>' +
  '<button id="score-histogram-numbers" type="button" class="text-button" aria-expanded="false" aria-controls="score-histogram-table">Show the numbers as a table</button>' +
  '<table id="score-histogram-table" class="judge-matrix hidden"></table>';
$('judge-settings').after(histogram);
// The table opens from a button, since a second summary inside the judge summary would answer to selectors meant for the first.
$('score-histogram-numbers').onclick = () => {
  const hidden = $('score-histogram-table').classList.toggle('hidden');
  $('score-histogram-numbers').setAttribute('aria-expanded', String(!hidden));
};
// The score axis the histogram last drew, which dragging and the arrow keys read: its two ends, a bin's width, and the grid a moved threshold lands on.
/** @type {{low: number, high: number, step: number, grid: number} | null} */
let scoreAxis = null;
const trajectories = count => count.toLocaleString() + (count === 1 ? ' trajectory' : ' trajectories');
// A bin's scores in words: "0.2 to below 0.25", the last bin "0.95 to 1", and a whole-number bin its one score.
const binText = (bin, unit) => unit ? String(bin.from) : bin.from + (bin.max === null ? ' to ' : ' to below ') + bin.to;
// Draws one column per bin. With a positive label its records rise above the
// axis and the rest hang below it, so position tells the two groups apart as
// well as color. A column filters the list to its bin, and the same counts are
// in the table under the chart. `withLine` says whether the threshold decides
// verdicts, which is when the line is drawn.
function renderScoreHistogram(judge, withLine) {
  const split = labelsShown() && Boolean(judge.positive);
  const data = scoreHistogram(state.catalog, judge.assessments, split ? judge.positive : '');
  histogram.classList.toggle('hidden', !data);
  scoreAxis = null;
  if (!data) return;
  const {bins, edges, unit} = data, low = edges[0], high = /** @type {number} */ (edges.at(-1));
  // A moved threshold lands on a fifth of a bin or finer, and on whole numbers when the scores are whole.
  // A step at the subnormal scale has no representable fifth, so it is its own grid there.
  const fine = 10 ** Math.floor(Math.log10(data.step / 5) + 1e-9) || data.step;
  scoreAxis = {low, high, step: data.step, grid: data.whole ? Math.max(1, fine) : fine};
  // The rest are named by their label when they share one, which a dataset with two labels gives them.
  const oneRest = data.restLabels.length === 1 && Boolean(data.restLabels[0]);
  const restName = oneRest ? 'Labeled ' + judgment(data.restLabels[0]) : 'Other trajectories';
  const positiveName = 'Labeled ' + judgment(judge.positive);
  $('score-histogram-caption').textContent = 'Scores of ' + trajectories(data.scored) + '. A bar lists its trajectories.' +
    (withLine && judge.threshold !== null ? ' Drag the line to move the threshold.' : '');
  const key = (name, where, group) => {
    const item = document.createElement('span'), swatch = document.createElement('i');
    item.className = group;
    item.append(swatch, name + ', ' + where);
    return item;
  };
  $('score-histogram-legend').replaceChildren(...(split ? [key(positiveName, 'above the axis', 'positive'), key(restName, 'below it', 'rest')] : []));
  $('score-histogram-legend').classList.toggle('hidden', !split);
  const counts = bin => split ? bin.positive.toLocaleString() + ' labeled ' + judgment(judge.positive) + ', ' + bin.rest.toLocaleString() +
    (oneRest ? ' labeled ' + judgment(data.restLabels[0]) : ' other') : trajectories(bin.rest);
  const container = $('score-bins');
  container.classList.toggle('split', split);
  while (container.children.length > bins.length) container.lastChild.remove();
  while (container.children.length < bins.length) {
    const button = document.createElement('button');
    button.type = 'button';
    container.append(button);
  }
  for (const [index, bin] of bins.entries()) {
    const button = container.children[index], total = bin.positive + bin.rest;
    button.disabled = !total;
    button.dataset.min = String(bin.from);
    button.dataset.max = bin.max === null ? '' : String(bin.max);
    button.title = binText(bin, unit) + ': ' + counts(bin);
    button.setAttribute('aria-label', 'Score ' + button.title + '. List these trajectories.');
    button.onclick = () => setScoreRange(button.getAttribute('aria-pressed') === 'true' ? null : {min: bin.from, max: bin.max});
    const bar = (count, group) => {
      const mark = document.createElement('i');
      mark.className = group;
      mark.style.height = count ? 'max(2px, ' + 100 * count / data.peak + '%)' : '0';
      return mark;
    };
    button.replaceChildren(...(split ? [bar(bin.positive, 'positive'), bar(bin.rest, 'rest')] : [bar(bin.rest, 'rest')]));
  }
  // A whole-number bin is one score, named under its middle; other axes name their two ends.
  const tick = (text, column) => {
    const node = document.createElement('span');
    node.textContent = text;
    node.style.gridColumn = String(column);
    return node;
  };
  const axis = $('score-histogram-axis');
  axis.classList.toggle('unit', unit);
  axis.style.gridTemplateColumns = unit ? 'repeat(' + bins.length + ', minmax(0, 1fr))' : '';
  const [lowText, highText] = scoreTexts(low, unit ? /** @type {number} */ (bins.at(-1)?.from) : high);
  axis.replaceChildren(...(unit ? [tick(lowText, 1), ...(bins.length > 1 ? [tick(highText, bins.length)] : [])]
    : [tick(lowText, 1), tick(highText, 2)]));
  const line = $('score-threshold-line'), threshold = withLine ? judge.threshold : null;
  line.classList.toggle('hidden', threshold === null);
  if (threshold !== null) {
    const shown = Math.min(high, Math.max(low, threshold));
    line.style.left = 100 * (shown - low) / (high - low) + '%';
    line.setAttribute('aria-valuemin', String(low));
    line.setAttribute('aria-valuemax', String(high));
    line.setAttribute('aria-valuenow', String(shown));
    line.setAttribute('aria-valuetext', scoreText(threshold) + (shown === threshold ? '' : ' (outside the score range)'));
  }
  const table = $('score-histogram-table'), cell = (row, tag, text) => { const node = document.createElement(tag); node.textContent = text; row.append(node); return node; };
  table.replaceChildren();
  table.createCaption().textContent = 'Trajectories by judge score' + (split ? ' and dataset label' : '');
  const head = table.createTHead().insertRow(), body = table.createTBody();
  for (const text of ['Score', ...(split ? [positiveName, restName] : ['Trajectories'])]) cell(head, 'th', text);
  for (const bin of bins) {
    const row = body.insertRow(), name = cell(row, 'th', ''), total = bin.positive + bin.rest;
    name.scope = 'row';
    if (total) {
      const open = cell(name, 'button', binText(bin, unit));
      open.type = 'button';
      open.title = 'List the ' + trajectories(total) + ' with ' + (unit ? 'this score' : 'these scores');
      open.onclick = () => setScoreRange({min: bin.from, max: bin.max});
    } else name.textContent = binText(bin, unit);
    if (split) cell(row, 'td', bin.positive.toLocaleString());
    cell(row, 'td', bin.rest.toLocaleString());
  }
  markScoreBins();
}
// Marks the bin the list is filtered to, and keeps one bin in the tab order: the marked one, or else the first with records.
export function markScoreBins() {
  const range = scoreRange(), bins = /** @type {HTMLButtonElement[]} */ ([...$('score-bins').children]);
  const pressed = bins.find(bin => range && bin.dataset.min === String(range.min ?? '') && bin.dataset.max === String(range.max ?? ''));
  const focused = bins.find(bin => bin === document.activeElement && !bin.disabled);
  const stop = focused ?? pressed ?? bins.find(bin => !bin.disabled);
  for (const bin of bins) {
    bin.setAttribute('aria-pressed', String(bin === pressed));
    bin.tabIndex = bin === stop ? 0 : -1;
  }
}
// The left and right arrow keys move between the bins that hold records.
$('score-bins').addEventListener('keydown', event => {
  const direction = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
  if (!direction || event.altKey || event.ctrlKey || event.metaKey) return;
  const bins = /** @type {HTMLButtonElement[]} */ ([...$('score-bins').children]).filter(bin => !bin.disabled);
  const next = bins[bins.indexOf(/** @type {HTMLButtonElement} */ (document.activeElement)) + direction];
  event.preventDefault();
  if (!next) return;
  next.focus();
  markScoreBins();
});
// A moved line writes the threshold field and reports the change as typing does, so everything that follows the field follows the line.
function moveThreshold(value) {
  const field = $('judge-threshold');
  if (String(value) === field.value) return;
  field.value = String(value);
  field.dispatchEvent(new Event('change', {bubbles: true}));
}
const thresholdLine = $('score-threshold-line');
thresholdLine.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  // No text selection while dragging; the line takes the focus the browser would have given it.
  event.preventDefault();
  thresholdLine.focus();
  thresholdLine.setPointerCapture(event.pointerId);
});
thresholdLine.addEventListener('pointermove', event => {
  if (!scoreAxis || !thresholdLine.hasPointerCapture(event.pointerId)) return;
  const box = $('score-bins').getBoundingClientRect(), {low, high, grid} = scoreAxis;
  const value = low + (event.clientX - box.left) / box.width * (high - low);
  moveThreshold(snapThreshold(value, grid, low, high));
});
thresholdLine.addEventListener('keydown', event => {
  if (!scoreAxis || event.altKey || event.ctrlKey || event.metaKey) return;
  const {low, high, step, grid} = scoreAxis, current = Number($('judge-threshold').value);
  const moves = {ArrowRight: [1, grid], ArrowUp: [1, grid], ArrowLeft: [-1, grid], ArrowDown: [-1, grid], PageUp: [1, step], PageDown: [-1, step]};
  const move = moves[event.key];
  if (!move && event.key !== 'Home' && event.key !== 'End') return;
  // The reader's own arrow keys move between trajectories; here they belong to the slider.
  event.preventDefault();
  moveThreshold(move ? stepThreshold(current, move[0], move[1], low, high) : event.key === 'Home' ? low : high);
});
// The calibration plot of the chosen judge: its scores in ten bins of equal
// width from 0 to 1, each bin's mean score against the share of its labeled
// trajectories with the positive label. Equal widths keep the bins the same
// from judge to judge and leave a bin empty where the judge gives no scores,
// which is itself worth seeing. It needs scores from 0 to 1 and a positive
// label; otherwise a line says why it is missing.
const calibrationPlot = document.createElement('figure');
calibrationPlot.id = 'calibration';
calibrationPlot.className = 'score-histogram calibration-plot hidden';
calibrationPlot.innerHTML = '<figcaption id="calibration-caption"></figcaption><svg id="calibration-chart" viewBox="0 0 260 268" role="group" aria-label="Calibration bins"></svg>' +
  '<p id="calibration-readout" class="calibration-readout" aria-live="polite"></p><p id="calibration-brier"></p>' +
  '<button id="calibration-numbers" type="button" class="text-button" aria-expanded="false" aria-controls="calibration-table">Show the numbers as a table</button>' +
  '<table id="calibration-table" class="judge-matrix hidden"></table>';
const calibrationMissing = document.createElement('p');
calibrationMissing.id = 'calibration-missing';
calibrationMissing.className = 'calibration-missing hidden';
histogram.after(calibrationPlot, calibrationMissing);
$('calibration-numbers').onclick = () => {
  const hidden = $('calibration-table').classList.toggle('hidden');
  $('calibration-numbers').setAttribute('aria-expanded', String(!hidden));
};
const svgNode = (tag, attributes, text = '') => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  if (text) node.textContent = text;
  return node;
};
const share = value => Math.round(100 * value) + '%';
const brief = value => String(Number(value.toPrecision(3)));
function renderCalibration(judge) {
  const scores = Object.values(judge.assessments).map(assessment => assessment.score).filter(score => score !== null && Number.isFinite(score));
  const names = binaryLabels();
  let reason = '';
  if (!scores.length || !labelsShown()) reason = null;
  else if (names.length !== 2) reason = 'it needs a dataset with exactly two labels.';
  else if (!judge.positive) reason = 'choose a positive label.';
  else if (!onUnitInterval(scores)) {
    const [low, high] = scoreTexts(scores.reduce((a, b) => Math.min(a, b)), scores.reduce((a, b) => Math.max(a, b)));
    reason = 'the scores run from ' + low + ' to ' + high + ', and the plot needs scores from 0 to 1.';
  }
  const entries = [];
  if (reason === '') {
    for (const record of state.catalog) {
      const score = judge.assessments[record.id]?.score ?? null, label = labelName(record.label);
      if (score !== null && (label === judge.positive || label === judge.negative)) entries.push({score, positive: label === judge.positive});
    }
    if (!entries.length) reason = 'no trajectory with a score has either label.';
  }
  const data = reason === '' ? calibration(entries) : null;
  calibrationPlot.classList.toggle('hidden', !data);
  calibrationMissing.classList.toggle('hidden', !reason);
  calibrationMissing.textContent = reason ? 'No calibration plot: ' + reason : '';
  if (!data) return;
  const positive = judgment(judge.positive);
  $('calibration-caption').textContent = 'Calibration of ' + trajectories(data.total) + ' with a label, in ten equal score bins. A point is one bin: across, its mean score; up, the share labeled ' +
    positive + '. Points on the diagonal are calibrated. The bars count each bin.';
  const rate = data.positives / data.total;
  $('calibration-brier').textContent = 'Brier score ' + brief(data.brier) + ' (0 is perfect; always answering the ' + share(rate) + ' labeled ' + positive + ' scores ' + brief(data.reference) + ').';
  const x = value => 36 + 210 * value, y = value => 188 - 180 * value;
  const chart = $('calibration-chart');
  chart.replaceChildren(
    svgNode('path', {d: 'M36 8V188H246', fill: 'none', stroke: 'currentColor'}),
    svgNode('path', {class: 'diagonal', d: 'M36 188L246 8', fill: 'none', stroke: 'currentColor', 'stroke-dasharray': '4 3', opacity: 0.5}));
  const text = (content, attributes) => svgNode('text', {'font-size': 10, fill: 'currentColor', 'aria-hidden': 'true', ...attributes}, content);
  chart.append(text('0', {x: 36, y: 200, 'text-anchor': 'middle'}), text('0.5', {x: 141, y: 200, 'text-anchor': 'middle'}), text('1', {x: 246, y: 200, 'text-anchor': 'middle'}),
    text('0', {x: 30, y: 191, 'text-anchor': 'end'}), text('1', {x: 30, y: 12, 'text-anchor': 'end'}), text('Mean score', {x: 141, y: 212, 'text-anchor': 'middle'}),
    text('Share labeled', {transform: 'translate(12 98) rotate(-90)', 'text-anchor': 'middle'}));
  const filled = data.bins.filter(bin => bin.count);
  chart.append(svgNode('polyline', {points: filled.map(bin => x(bin.meanScore) + ',' + y(bin.observed)).join(' '), fill: 'none', stroke: 'var(--rest)', 'stroke-width': 1.5}));
  // The counts sit under the plot, one bar per bin on the same score axis.
  const peak = Math.max(...data.bins.map(bin => bin.count)), compact = new Intl.NumberFormat(undefined, {notation: 'compact'});
  for (const bin of data.bins) {
    const height = bin.count ? Math.max(1, 22 * bin.count / peak) : 0, left = x(bin.from) + 1, width = x(bin.to) - x(bin.from) - 2;
    chart.append(svgNode('rect', {class: 'calibration-count', x: left, y: 252 - height, width, height}),
      text(compact.format(bin.count), {x: left + width / 2, y: 250 - height - 2, 'text-anchor': 'middle', 'font-size': 8}));
  }
  chart.append(svgNode('path', {d: 'M36 252H246', fill: 'none', stroke: 'currentColor', opacity: 0.5}), text('Trajectories per bin', {x: 141, y: 264, 'text-anchor': 'middle', 'font-size': 9}));
  const rangeText = bin => bin.from + (bin.to === 1 ? ' to 1' : ' to below ' + bin.to);
  const describe = bin => 'Scores ' + rangeText(bin) + ': ' + trajectories(bin.count) + ', mean score ' + brief(bin.meanScore) + ', ' + share(bin.observed) + ' labeled ' + positive;
  const readout = $('calibration-readout');
  readout.textContent = '';
  // One point is in the tab order, and the left and right arrow keys move between them.
  const points = filled.map((bin, index) => {
    const point = svgNode('circle', {cx: x(bin.meanScore), cy: y(bin.observed), r: 4, tabindex: index ? -1 : 0, role: 'img', 'aria-label': describe(bin)});
    point.append(svgNode('title', {}, describe(bin)));
    point.addEventListener('focus', () => {
      readout.textContent = describe(bin);
      for (const other of points) other.setAttribute('tabindex', other === point ? '0' : '-1');
    });
    point.addEventListener('keydown', event => {
      const direction = event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -1 : 0;
      const target = direction ? points[index + direction] : event.key === 'Home' ? points[0] : event.key === 'End' ? points.at(-1) : undefined;
      if (!direction && event.key !== 'Home' && event.key !== 'End') return;
      event.preventDefault();
      target?.focus();
    });
    return point;
  });
  chart.append(...points);
  const table = $('calibration-table'), cell = (row, tag, content) => { const node = document.createElement(tag); node.textContent = content; row.append(node); return node; };
  table.replaceChildren();
  table.createCaption().textContent = 'Calibration by score bin';
  const head = table.createTHead().insertRow(), body = table.createTBody();
  for (const heading of ['Scores', 'Count', 'Mean score', 'Labeled ' + positive]) cell(head, 'th', heading);
  for (const bin of data.bins) {
    const row = body.insertRow();
    cell(row, 'th', rangeText(bin)).scope = 'row';
    cell(row, 'td', bin.count.toLocaleString());
    cell(row, 'td', bin.count ? brief(bin.meanScore) : '–');
    cell(row, 'td', bin.count ? share(bin.observed) : '–');
  }
}
// The judge's misses and false alarms within each value of a record field.
// A name opens that value's trajectories, and a count opens the errors it counts.
function renderJudgeBreakdown(judge) {
  const shown = labelsShown() && Boolean(judge.positive) && state.fields.length > 0;
  $('judge-breakdown').classList.toggle('hidden', !shown);
  const table = $('judge-breakdown-table');
  table.replaceChildren();
  if (!shown) return;
  const field = $('judge-by').value || state.fields[0].name;
  // A field the open dataset's card describes gives the list its details while it is chosen, as the record-field filter does.
  $('judge-by').title = markedField(state.meta?.registry_card, field, '').tip;
  const cell = (tag, text) => { const node = document.createElement(tag); node.textContent = text; return node; };
  const other = judge.negative ? judgment(judge.negative) : 'other labels';
  table.createCaption().textContent = 'Judge errors by ' + fieldTitle(field);
  table.createTHead().insertRow().append(cell('th', fieldTitle(field)), cell('th', 'Missed ' + judgment(judge.positive)), cell('th', 'Flagged ' + other));
  const body = table.createTBody();
  for (const group of judgeBreakdown(state.catalog, judge, field)) {
    const row = body.insertRow(), name = cell('th', ''), open = cell('button', group.value || NO_VALUE);
    name.scope = 'row';
    open.type = 'button';
    open.title = 'Show the trajectories with this value';
    open.onclick = () => openFieldValue(field, group.value);
    name.append(open);
    row.append(name);
    for (const [count, total, review, what] of [[group.missed, group.positives, 'judge-fn', 'missed'], [group.flagged, group.negatives, 'judge-fp', 'flagged']]) {
      const data = row.insertCell();
      if (!total) { data.textContent = '–'; continue; }
      const share = cell('span', Math.round(100 * count / total) + '%');
      data.classList.toggle('differs', count > 0);
      if (!count) { data.append(count + ' / ' + total, share); continue; }
      const button = cell('button', count + ' / ' + total);
      button.type = 'button';
      button.title = 'Show the ' + count + ' the judge ' + what;
      button.onclick = () => openFieldValue(field, group.value, review);
      data.append(button, share);
    }
  }
}
// Dataset labels down the side, judge verdicts across. A count opens the
// trajectories in its cell by setting the label and "Judge says" filters.
function renderJudgeMatrix(stats) {
  const table = $('judge-matrix');
  table.classList.toggle('hidden', !labelsShown() || !stats.labels.length);
  table.replaceChildren();
  if (!labelsShown() || !stats.labels.length) return;
  const values = new Map((state.meta.labels ?? []).map(label => [label.name, String(label.value)]));
  const cell = (tag, text) => { const node = document.createElement(tag); node.textContent = text; return node; };
  table.createCaption().textContent = 'Dataset label by judge verdict';
  const head = table.createTHead().insertRow();
  head.append(cell('th', ''), ...stats.verdicts.map(verdict => cell('th', 'Judge ' + judgment(verdict))));
  const body = table.createTBody();
  for (const label of stats.labels) {
    const row = body.insertRow();
    const name = cell('th', 'Labeled ' + judgment(label));
    name.scope = 'row';
    row.append(name);
    for (const verdict of stats.verdicts) {
      const count = stats.matrix[label][verdict] || 0, data = row.insertCell();
      data.classList.toggle('differs', count > 0 && verdict !== label && verdict !== 'uncertain');
      if (!count || !values.has(label)) { data.textContent = count; continue; }
      const button = cell('button', count);
      button.type = 'button';
      button.title = 'Show the ' + count + ' labeled ' + label + ' that the judge calls ' + verdict;
      button.onclick = () => {
        $('label').value = values.get(label);
        $('review-filter').value = 'judge:' + verdict;
        $('advanced-filters').open = true;
        refresh();
      };
      data.append(button);
    }
  }
}
$('judge-by').onchange = () => { renderJudge(); syncUrl(); };
$('load-judge').onclick = () => $('judge-file').click();
$('judge-summary').addEventListener('toggle', () => storePreference('loupe-judge-open', String($('judge-summary').open)));
// A score filter belongs to the judge whose histogram set it, so it goes when
// the judge does. The server applied it, so the list is then searched again.
const listAgain = hadScoreRange => hadScoreRange ? refresh() : applyFilters();
$('clear-judge').onclick = () => {
  const had = dropScoreRange();
  setJudges(datasetAssessments()); updateProgress(); renderJudgePanel(); listAgain(had);
};
// A threshold the reader set carries over to the next judge, and so does the positive label.
function followJudge(judge) {
  const threshold = $('judge-threshold').value !== URL_DEFAULTS.jt ? $('judge-threshold').value : null;
  const had = dropScoreRange();
  setJudge(judge, {threshold, positive: $('judge-positive').value});
  updateProgress(); renderJudgePanel();
  return had;
}
$('judge-pick').onchange = () => listAgain(followJudge(pickedJudge()));
// A new way of combining samples changes every score, so the chosen judge is followed again with its new scores.
$('judge-samples').onchange = () => {
  combineJudges();
  listAgain(followJudge(pickedJudge()));
};
// Chooses a judge as the Judge menu does, for a table column's distribution, and reports whether that removed a
// score filter. The caller lists the records again.
export function chooseJudge(judge) {
  if (judge === state.judge) return false;
  $('judge-pick').value = judge.name;
  return followJudge(judge);
}
['judge-threshold', 'judge-positive'].forEach(id => $(id).onchange = () => { updateProgress(); renderJudgePanel(); applyFilters(); });
$('judge-file').onchange = async () => {
  const file = $('judge-file').files[0];
  if (!file) return;
  try {
    if (file.size > 50 * 1024 * 1024) throw Error('Judge results must be smaller than 50 MB.');
    const parsed = parseJudgeFile(await file.text(), file.name);
    const result = judgeResults(parsed.rows, state.catalog, parsed.name || file.name, {untyped: parsed.untyped});
    if (!result.count) throw Error('No row names a trajectory in this collection. Use the trajectory ID or a source ID that only one trajectory has.');
    const had = dropScoreRange();
    setJudges(result.judges.map(judge => ({...judge, file: true})), parsed);
    $('judge-summary').open = true;
    updateProgress();
    renderJudgePanel();
    const stats = judgeStats(state.catalog, judgeOptions() ?? {assessments: {}}, state.reviews);
    // Open the queue of disagreements, and the filters, so the active one shows.
    if (labelsShown() && stats.compared > stats.agree) {
      $('review-filter').value = 'judge-disagree';
      $('advanced-filters').open = true;
    }
    await listAgain(had);
    logEvent('judge', {file: file.name, assessed: result.count, judges: result.judges.length, skipped: result.skipped});
    notify('Loaded ' + result.count + ' judge assessments' + (result.judges.length > 1 ? ' by ' + result.judges.length + ' judges' : '') + ' from ' + file.name + '. Skipped ' + result.skipped + ' rows for other trajectories. They are not saved; load the file again after a reload.' +
      (state.hideLabels ? ' They are hidden while dataset labels are hidden.' : ''));
  } catch (error) { notify('Judge results failed to load: ' + error.message, true); }
  finally { $('judge-file').value = ''; }
};
