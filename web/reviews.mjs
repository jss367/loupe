// Your reviews and bookmarks: the review panel's controls, evidence marks, progress,
// and saving both in this browser's storage.
import {ABSTAIN, MAX_QUOTE, MAX_QUOTES, MAX_TAGS, evidenceCount, labelAgreement, loadStoredReviews, makeNotebook, nextUnjudged, normalizeEvidence, normalizeTags, reviewEntry, reviewLabels, reviewTags} from './model.mjs';
import {partHoldsQuote, plainTextMap} from './message-text.mjs';
import {judgment, outlineLabel, quoteExcerpt} from './reader-format.mjs';
import {$, activity, afterPress, labelsShown, logEvent, notify, state, storePreference} from './reader-state.mjs';
import {applyFilters, renderList, selectRecord} from './record-list.mjs';
import {reviewPanel, setReviewPanelOpen} from './layout.mjs';
import {jumpToMessage, updateMinimap} from './conversation.mjs';
import {renderJudge} from './judge.mjs';
import {markEvidenceQuotes, scrollToQuote} from './search-marks.mjs';
import {messageTexts} from './annotations.mjs';
import {updateComparison} from './transfer.mjs';
import {reopenWhenIdle, switchByHand} from './dataset-open.mjs';
export let saved = new Set();
// Bookmarks are scoped to the collection revision so row IDs shared between
// generic files do not share bookmarks. A collection whose bookmarks were saved
// under an earlier key names it in `previous_bookmark_key`, and they are read
// from there until the next bookmark saves them under the scoped key.
const bookmarkKey = () => 'trajectory-bookmarks:' + state.meta.revision;
export function loadBookmarks() {
  try {
    const previous = state.meta.previous_bookmark_key;
    const stored = localStorage.getItem(bookmarkKey()) ?? (typeof previous === 'string' ? localStorage.getItem(previous) : null);
    const bookmarks = JSON.parse(stored || '[]');
    if (Array.isArray(bookmarks)) saved = new Set(bookmarks.filter(id => typeof id === 'string'));
  } catch { notify('Browser storage is unavailable. Export your reviews before leaving.', true); }
}
export const reviewKey = () => 'loupe-reviews:' + state.meta.revision;
// The trajectory whose judgment found no other trajectory to advance to, which its save status says.
let queueDone = null;
// Saved judgments can use a choice the collection no longer offers, such as one
// from an earlier version of its file. Keep them selectable and filterable.
export function preserveSavedJudgments() {
  for (const entry of Object.values(state.reviews)) {
    if (!entry.verdict || reviewLabels(state.meta).includes(entry.verdict)) continue;
    state.meta.review_labels.push(entry.verdict);
    $('review-filter').add(new Option('Judged ' + judgment(entry.verdict), 'verdict:' + entry.verdict));
    renderJudgments();
  }
}
// The key that chooses each judgment: its place among the first nine choices, and u for the abstention.
export const judgmentKey = (label, index) => label === ABSTAIN ? 'u' : index < 9 ? String(index + 1) : '';
// One button per judgment the collection offers, in the order the number keys follow.
export function renderJudgments() {
  const chosen = state.record ? state.reviews[state.record.id]?.verdict || '' : '';
  $('review-judgments').replaceChildren(...reviewLabels(state.meta).map((label, index) => {
    const button = document.createElement('button'), name = document.createElement('span'), key = judgmentKey(label, index);
    button.type = 'button';
    button.dataset.verdict = label;
    button.setAttribute('aria-pressed', String(label === chosen));
    button.title = (key ? 'Press ' + key + ' to choose ' : 'Choose ') + judgment(label) + '. Click it again to clear your judgment.';
    if (key) button.append(Object.assign(document.createElement('kbd'), {textContent: key}));
    name.className = 'judgment-name';
    name.textContent = judgment(label);
    button.append(name);
    return button;
  }));
}
function showJudgment(verdict) {
  for (const button of $('review-judgments').children) button.setAttribute('aria-pressed', String(button.dataset.verdict === verdict));
}
// Evidence is marked two ways: a whole message, by its index, or a quote inside one message.
export function evidenceSet() {
  return new Set(state.reviews[state.record?.id]?.evidence || []);
}
const evidenceQuotes = () => state.reviews[state.record?.id]?.evidence_quotes ?? [];
// The messages that carry evidence of either kind, for the flags on messages, the overview, and the jump list.
export function evidenceMessages() {
  return new Set([...evidenceSet(), ...evidenceQuotes().map(item => item.message)]);
}
export function updateBookmark() {
  const active = saved.has(state.id);
  $('bookmark').textContent = active ? '★ Bookmarked' : '☆ Bookmark';
  $('bookmark').classList.toggle('active', active);
  $('bookmark').setAttribute('aria-pressed', String(active));
}
export function renderReview() {
  const entry = state.reviews[state.record.id];
  showJudgment(entry?.verdict || '');
  $('review-notes').value = entry?.notes || '';
  renderTags();
  updateReviewSummary();
  $('review-status').textContent = entry ? 'Saved in this browser. Edits save as you type.' : 'Saved in this browser as you type.';
  $('review-status').classList.remove('error');
}
export function updateReviewSummary() {
  const entry = state.reviews[state.record.id];
  const evidence = normalizeEvidence(entry?.evidence), quotes = entry?.evidence_quotes ?? [], marks = evidenceCount(entry);
  const agreement = labelsShown() ? labelAgreement(state.record, entry) : '';
  const tags = entry?.tags?.length ?? 0;
  $('review-summary').textContent = 'Your review · ' + judgment(entry?.verdict) + (entry?.notes.trim() ? ' · notes' : '') +
    (marks ? ' · ' + marks + ' evidence' : '') + (tags ? ' · ' + tags + (tags === 1 ? ' tag' : ' tags') : '') +
    (agreement === 'disagree' ? ' · disagrees with dataset label' : '');
  const list = $('review-evidence');
  list.classList.toggle('hidden', !marks);
  list.replaceChildren('Evidence:');
  for (const index of evidence) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.textContent = '⚑ ' + (index + 1);
    chip.title = 'Jump to message ' + (index + 1);
    chip.onclick = () => jumpToMessage(index);
    list.append(chip);
  }
  // A quote chip jumps to the quote and can remove it. A quote its message no longer holds says so, and stays until removed.
  const texts = quotes.length ? messageTexts() : [];
  quotes.forEach((item, position) => {
    const chip = document.createElement('span'), jump = quoteChip(item), remove = document.createElement('button');
    const found = partHoldsQuote(item.quote, texts[item.message]);
    chip.className = 'quote-chip';
    chip.classList.toggle('missing', !found);
    if (!found) {
      jump.append(' · not found');
      jump.title = 'This text is not in message ' + (item.message + 1) + ': ' + item.quote;
    }
    jump.onclick = () => jumpToQuote(position);
    remove.type = 'button';
    remove.className = 'quote-remove';
    remove.textContent = '×';
    remove.title = 'Remove this quote';
    remove.setAttribute('aria-label', 'Remove the quote from message ' + (item.message + 1));
    remove.onclick = () => saveEvidence({evidence_quotes: evidenceQuotes().filter(other => other !== item)});
    chip.append(jump, remove);
    list.append(chip);
  });
  const other = state.comparison?.[state.record.id], otherQuotes = other?.evidence_quotes ?? [];
  $('other-review').classList.toggle('hidden', !state.comparison);
  $('other-verdict').textContent = other ? judgment(other.verdict) + (other.evidence.length ? ' · evidence ' + other.evidence.map(index => index + 1).join(', ') : '') +
    (otherQuotes.length ? ' · ' + otherQuotes.length + (otherQuotes.length === 1 ? ' quote' : ' quotes') : '') : 'Not reviewed in the compared notebook';
  $('other-notes').textContent = other?.notes || '';
  $('other-tags').classList.toggle('hidden', !other?.tags?.length);
  $('other-tags').replaceChildren(...(other?.tags ?? []).map(tag => tagChip(tag)));
  $('other-quotes').classList.toggle('hidden', !otherQuotes.length);
  $('other-quotes').replaceChildren(...otherQuotes.map(item => {
    const jump = quoteChip(item);
    // A compared quote is not marked, so the chip finds its text in the message.
    jump.onclick = () => { jumpToMessage(item.message); scrollToQuote(item.message, item.quote); };
    return jump;
  }));
}
// A tag as a small chip. With `remove`, the chip has a × button that calls it.
/** @param {string} tag @param {(() => void) | null} [remove] */
function tagChip(tag, remove = null) {
  const chip = document.createElement('span');
  chip.className = 'tag';
  chip.textContent = tag;
  if (remove) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = '×';
    button.title = 'Remove this tag';
    button.setAttribute('aria-label', 'Remove the tag ' + tag);
    button.onclick = remove;
    chip.append(button);
  }
  return chip;
}
// The open review's tags as chips before the field that adds one. The field keeps any text being typed.
function renderTags() {
  // The chips are replaced around the field, because moving a focused field takes its focus away.
  const tags = state.reviews[state.record?.id]?.tags ?? [], input = $('review-tag-input');
  for (const chip of [...$('review-tags').querySelectorAll('.tag')]) chip.remove();
  input.before(...tags.map(tag => tagChip(tag, () => removeTag(tag))));
  fillTagSuggestions();
}
// Suggestions are the tags used anywhere in this collection that the open review does not have yet.
function fillTagSuggestions() {
  const own = new Set((state.reviews[state.record?.id]?.tags ?? []).map(tag => tag.toLowerCase()));
  $('review-tag-options').replaceChildren(...reviewTags(state.reviews).filter(tag => !own.has(tag.toLowerCase())).map(tag => new Option(tag, tag)));
}
// The tag filter lists every tag in use, and keeps the chosen one while no review has it any longer.
function fillTagFilter() {
  const select = $('tag-filter'), chosen = select.value, tags = reviewTags(state.reviews);
  if (chosen && !tags.includes(chosen)) tags.push(chosen);
  select.replaceChildren(new Option('Any tag', ''), ...tags.map(tag => new Option(tag, tag)));
  select.value = chosen;
  $('tag-filter-row').classList.toggle('hidden', !tags.length);
}
// Adds the typed tag to the open review. A full review keeps the typed text in the field and says why.
function addTag(text) {
  if (!state.record) return;
  const tags = state.reviews[state.record.id]?.tags ?? [], [tag] = normalizeTags([text]);
  if (tag && !tags.some(other => other.toLowerCase() === tag.toLowerCase()) && tags.length >= MAX_TAGS) {
    $('review-status').textContent = 'A review holds up to ' + MAX_TAGS + ' tags. Remove one to add another.';
    $('review-status').classList.add('error');
    return;
  }
  $('review-tag-input').value = '';
  if (tag && !tags.some(other => other.toLowerCase() === tag.toLowerCase())) saveTags([...tags, tag]);
}
function removeTag(tag) {
  saveTags((state.reviews[state.record.id]?.tags ?? []).filter(other => other !== tag));
  $('review-tag-input').focus();
}
// The button that names a quote: its message number and the start of its text, with the whole quote as its tooltip.
function quoteChip(item) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'quote-jump';
  button.textContent = '❝ ' + (item.message + 1) + ' · ' + quoteExcerpt(item.quote);
  button.title = 'Jump to this quote in message ' + (item.message + 1) + ': ' + item.quote;
  return button;
}
function jumpToQuote(position) {
  const item = evidenceQuotes()[position];
  if (!item) return;
  jumpToMessage(item.message);
  const marks = [...$('conversation').querySelectorAll('mark.evidence-quote')];
  for (const mark of marks) mark.classList.toggle('current', mark.dataset.quote === String(position));
  marks.find(mark => mark.dataset.quote === String(position))?.scrollIntoView({block: 'center', behavior: 'smooth'});
}
export function updateProgress() {
  fillTagFilter();
  if (state.record) fillTagSuggestions();
  const count = state.catalog.filter(record => state.reviews[record.id]?.verdict).length;
  $('review-progress').textContent = count + ' / ' + state.catalog.length + ' judged · saved in this browser';
  $('export-reviews').disabled = $('export-csv').disabled = !Object.keys(state.reviews).length;
  updateComparison();
  renderJudge();
  const agreement = $('agreement');
  const compared = labelsShown() ? state.catalog.filter(record => labelAgreement(record, state.reviews[record.id])) : [];
  agreement.classList.toggle('hidden', !compared.length);
  if (compared.length) {
    const disagree = compared.filter(record => labelAgreement(record, state.reviews[record.id]) === 'disagree').length;
    agreement.textContent = 'You disagree with the dataset label on ' + disagree + ' of ' + compared.length + ' compared judgments.';
  }
}
// Keep failed and not-yet-written edits in memory until a successful save.
export const pendingReviews = new Map();
let reviewSaveQueue = Promise.resolve();
export function writeReviews(update) {
  activity.reviewWrites++;
  const operation = reviewSaveQueue.then(async () => {
    if (!navigator.locks) throw Error('Cross-tab storage coordination is unavailable.');
    return navigator.locks.request(reviewKey(), () => {
      const stored = localStorage.getItem(reviewKey());
      const latest = stored ? loadStoredReviews(JSON.parse(stored), state.meta, knownRecords()) : {};
      const pending = Object.fromEntries(pendingReviews);
      const result = update({...latest, ...pending});
      localStorage.setItem(reviewKey(), JSON.stringify(makeNotebook(result.reviews, state.meta)));
      pendingReviews.clear();
      state.reviews = result.reviews;
      return result;
    });
  });
  reviewSaveQueue = operation.catch(() => {});
  // Another tab may have opened a dataset while this write waited; switch once it is stored.
  // A failed write, such as an import that pendingReviews does not keep, stops
  // the automatic switch so the tab stays open to show the failure.
  // A later successful write stores everything pending, which recovers from the failure.
  operation.then(() => { activity.reviewWrites--; activity.writeFailed = false; reopenWhenIdle(); }, () => {
    activity.reviewWrites--;
    activity.writeFailed = true;
    if (activity.reopenRequested) setTimeout(switchByHand);
  });
  return operation;
}
function savedReviewMessage() {
  if (state.record && !state.records.some(record => record.id === state.id)) {
    return state.records.length
      ? 'Saved. This trajectory no longer matches your filters. Next opens the remaining queue.'
      : 'Saved. No trajectories remain in this queue. Reset filters to continue browsing.';
  }
  return 'Saved in this browser.' + (queueDone !== null && queueDone === state.record?.id ? ' No other trajectory in this list needs a judgment.' : '');
}
// A changed list can hold trajectories that need a judgment, so the open
// trajectory's status no longer says that none does.
export function forgetQueueDone() {
  const shown = queueDone !== null && queueDone === state.record?.id;
  queueDone = null;
  if (shown && !$('review-status').classList.contains('error')) $('review-status').textContent = savedReviewMessage();
}
// Notes save on every keystroke; the log gets one line per trajectory once the edits pause.
// It records the length of the notes, not their text, which a review export holds.
const reviewLogs = new Map();
function logReview({id, verdict, notes, evidence, evidence_quotes: quotes = [], tags = []}) {
  clearTimeout(reviewLogs.get(id));
  reviewLogs.set(id, setTimeout(() => {
    reviewLogs.delete(id);
    // Quotes are counted, not logged, as notes are.
    logEvent('review', {id, judgment: verdict, note_characters: notes.length, evidence_messages: evidence.map(index => index + 1), evidence_quotes: quotes.length, tags: tags.length});
  }, 1000));
}
async function persistReviews(entry) {
  pendingReviews.set(entry.id, entry);
  try {
    await writeReviews(reviews => ({reviews}));
    logReview(entry);
    preserveSavedJudgments();
    if (state.record) renderReview();
    syncEvidenceControls();
    await applyFilters({autoSelect: false});
    $('review-status').textContent = savedReviewMessage();
    $('review-status').classList.remove('error');
    updateProgress();
  } catch {
    $('review-status').textContent = 'Browser storage failed. Export reviews to keep these edits.';
    $('review-status').classList.add('error');
    notify('Reviews are only in memory because browser storage failed. Export them before leaving.', true);
  }
}
function saveReview(verdict = state.reviews[state.record?.id]?.verdict || '') {
  if (!state.record) return;
  const entry = state.reviews[state.record.id];
  state.reviews[state.record.id] = reviewEntry({
    id: state.record.id, verdict, notes: $('review-notes').value,
    evidence: entry?.evidence, evidence_quotes: entry?.evidence_quotes, tags: entry?.tags, updated_at: new Date().toISOString(),
  });
  showJudgment(verdict);
  persistReviews(state.reviews[state.record.id]);
  updateReviewSummary();
  updateProgress();
  // Keep the current trajectory open if its judgment changes queue membership.
  // Navigation uses the updated queue; leaving the trajectory applies normal selection.
  applyFilters({autoSelect: false});
  if (!state.records.some(record => record.id === state.id) && !$('review-status').classList.contains('error')) {
    $('review-status').textContent = savedReviewMessage();
  }
}
// Choosing a judgment keeps the trajectory open for notes. With "Advance after
// judging" on, it opens the next trajectory in the list that has no judgment,
// starting again from the top of the list when none follows. The target is
// picked before the save, because the save can take this trajectory out of the list.
export function setVerdict(verdict) {
  if (!state.record) return;
  // The disclosure opens to show the choice; a docked panel the reviewer hid stays hidden.
  if (!reviewPanel.docked) setReviewPanelOpen(true);
  const advance = Boolean(verdict) && $('advance-after-judging').checked;
  const next = advance ? nextUnjudged(state.records, state.reviews, state.id, {wrap: true}) : null;
  queueDone = advance && !next ? state.record.id : null;
  saveReview(verdict);
  if (next) selectRecord(next);
}
// Evidence is the messages and the quotes supporting the review. A change
// updates the messages in place so scroll position and open details survive.
function syncEvidenceControls() {
  markEvidenceQuotes();
  updateMinimap();
  const evidence = evidenceSet(), flagged = evidenceMessages();
  for (const node of $('conversation').querySelectorAll('.message')) {
    const index = Number(node.id.slice('message-'.length)), selected = evidence.has(index);
    node.classList.toggle('evidence', flagged.has(index));
    const button = node.querySelector('.evidence-toggle');
    button.setAttribute('aria-pressed', String(selected));
    button.textContent = selected ? '⚑ Evidence' : '⚐ Evidence';
  }
  for (const option of $('message-outline').options) {
    if (option.value !== '') option.text = outlineLabel(Number(option.value), option.dataset.name, option.dataset.preview, flagged.has(Number(option.value)));
  }
}
// Saves the open review with new message marks or quotes, and keeps the rest of it.
function saveEvidence(changes) {
  const entry = state.reviews[state.record.id];
  state.reviews[state.record.id] = reviewEntry({
    id: state.record.id, verdict: entry?.verdict || '', notes: entry?.notes ?? $('review-notes').value,
    evidence: entry?.evidence, evidence_quotes: entry?.evidence_quotes, tags: entry?.tags, ...changes, updated_at: new Date().toISOString(),
  });
  persistReviews(state.reviews[state.record.id]);
  syncEvidenceControls();
  updateReviewSummary();
  updateProgress();
  applyFilters({autoSelect: false});
}
// Saves the open review with a new list of tags, and keeps the rest of it.
function saveTags(tags) {
  const entry = state.reviews[state.record.id];
  state.reviews[state.record.id] = reviewEntry({
    id: state.record.id, verdict: entry?.verdict || '', notes: entry?.notes ?? $('review-notes').value,
    evidence: entry?.evidence, evidence_quotes: entry?.evidence_quotes, tags, updated_at: new Date().toISOString(),
  });
  persistReviews(state.reviews[state.record.id]);
  // Leaving the tag field saves the tag during the press that left it, so the panel is redrawn once that press has
  // ended. A press on another tag's remove button or on an evidence chip then still lands.
  afterPress($('review-panel'), () => { if (state.record) { renderTags(); updateReviewSummary(); } });
  updateProgress();
  applyFilters({autoSelect: false});
}
export function toggleEvidence(index) {
  if (!state.record) return;
  const evidence = evidenceSet();
  if (evidence.has(index)) evidence.delete(index); else evidence.add(index);
  saveEvidence({evidence: [...evidence]});
}
// The text selected in the conversation, as a quote of the message the
// selection starts in. Null when nothing in the conversation is selected, and
// the e key then marks the whole message. `problem` says why a selection
// cannot be a quote. A quote must be text its message holds, by the same
// lookup that places a quoted layer finding, so one that runs into another
// message, a heading, or a second tool output is refused.
export function selectedQuote() {
  const selection = getSelection();
  if (!state.record || state.tab !== 'conversation' || !selection?.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0), quote = selection.toString().trim();
  if (!quote || !$('conversation').contains(range.commonAncestorContainer)) return null;
  const start = range.startContainer, node = (start instanceof Element ? start : start.parentElement)?.closest('.message');
  const message = node ? Number(node.id.replace('message-', '')) : null;
  if (message === null || !partHoldsQuote(quote, messageTexts()[message])) {
    return {problem: 'To mark a quote, select text inside one message, within its text or one tool call or output.'};
  }
  if (quote.length > MAX_QUOTE) return {problem: 'A quote holds up to ' + MAX_QUOTE.toLocaleString() + ' characters. Select less, or mark the whole message.'};
  return {message, quote};
}
const sameQuote = (item, selected) => item.message === selected.message && plainTextMap(item.quote) === plainTextMap(selected.quote);
// A small control beside the selection offers to mark it, and shows why a selection could not be marked.
function placeQuoteControl(note = '') {
  const control = $('quote-control'), selection = getSelection(), selected = note ? null : selectedQuote();
  const range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null;
  const rects = range ? range.getClientRects() : [], box = rects[rects.length - 1], view = $('conversation').getBoundingClientRect();
  const shown = Boolean(box) && box.bottom > view.top && box.top < view.bottom && (Boolean(note) || Boolean(selected && !selected.problem));
  control.classList.toggle('hidden', !shown);
  if (!shown) return;
  $('add-quote').classList.toggle('hidden', Boolean(note) || state.hideLabels);
  $('mark-quote').classList.toggle('hidden', Boolean(note));
  $('mark-quote').textContent = selected && evidenceQuotes().some(item => sameQuote(item, selected)) ? '⚐ Remove evidence mark' : '⚑ Mark as evidence';
  $('quote-note').textContent = note;
  control.style.top = Math.max(6, Math.min(box.bottom + 6, innerHeight - control.offsetHeight - 6)) + 'px';
  control.style.left = Math.max(view.left + 6, Math.min(box.right - control.offsetWidth, view.right - control.offsetWidth - 6)) + 'px';
}
// Marks the selected text as evidence, or removes the mark when that quote is
// already marked. Returns whether a selection in the conversation was handled.
export function markSelection() {
  const selected = selectedQuote();
  if (!selected) return false;
  if (selected.problem) { placeQuoteControl(selected.problem); return true; }
  const quotes = evidenceQuotes(), marked = quotes.find(item => sameQuote(item, selected));
  if (!marked && quotes.length >= MAX_QUOTES) { placeQuoteControl('A review holds up to ' + MAX_QUOTES + ' quotes. Remove one to add another.'); return true; }
  saveEvidence({evidence_quotes: marked ? quotes.filter(item => item !== marked) : [...quotes, selected]});
  getSelection().removeAllRanges();
  return true;
}
// The control waits for the pointer to be released, so it never appears under a selection still being dragged.
let quoteTimer, selecting = false;
function scheduleQuoteControl() {
  clearTimeout(quoteTimer);
  quoteTimer = setTimeout(() => { if (!selecting) placeQuoteControl(); }, 150);
}
document.addEventListener('selectionchange', scheduleQuoteControl);
$('conversation').addEventListener('pointerdown', () => { selecting = true; });
document.addEventListener('pointerup', () => { selecting = false; scheduleQuoteControl(); });
$('conversation').addEventListener('scroll', () => { $('quote-control').classList.add('hidden'); scheduleQuoteControl(); }, {passive: true});
// The button must not take the focus, or the click would clear the selection it acts on.
$('mark-quote').onmousedown = event => event.preventDefault();
$('mark-quote').onclick = markSelection;
export const knownRecords = () => new Map(state.whole.map(record => [record.id, record.message_count]));
$('bookmark').onclick = () => {
  if (saved.has(state.id)) saved.delete(state.id); else saved.add(state.id);
  try { localStorage.setItem(bookmarkKey(), JSON.stringify([...saved])); }
  catch { notify('Could not save bookmarks in browser storage.', true); }
  updateBookmark();
  logEvent('bookmark', {id: state.id, bookmarked: saved.has(state.id)});
  // A bookmark changes which records the bookmark filter shows and where a sort by bookmark puts them.
  if ($('saved-only').checked || $('sort').value.startsWith('bookmark-')) applyFilters(); else renderList();
};
// A click on the chosen judgment clears it; the keys only ever choose.
$('review-judgments').onclick = event => {
  const button = event.target.closest('button[data-verdict]');
  if (button) setVerdict(button.getAttribute('aria-pressed') === 'true' ? '' : button.dataset.verdict);
};
$('review-notes').oninput = () => saveReview();
// Enter or a comma adds the typed tag, and so does leaving the field with text in it. Backspace in the empty
// field removes the last tag, and Escape leaves the field so the shortcuts work again.
$('review-tag-input').onkeydown = event => {
  const input = $('review-tag-input');
  if (event.key === 'Enter' || event.key === ',') {
    event.preventDefault();
    addTag(input.value);
  } else if (event.key === 'Backspace' && !input.value) {
    const tags = state.reviews[state.record?.id]?.tags;
    if (tags?.length) { event.preventDefault(); removeTag(tags[tags.length - 1]); }
  } else if (event.key === 'Escape') {
    input.value = '';
    input.blur();
  }
};
// Choosing a suggestion adds it at once. Typing never matches here, because a typed character is an insertText input.
$('review-tag-input').oninput = event => {
  const input = $('review-tag-input');
  const picked = !(event instanceof InputEvent) || event.inputType === 'insertReplacementText';
  if (picked && [...$('review-tag-options').options].some(option => option.value === input.value)) addTag(input.value);
};
$('review-tag-input').onblur = () => { if ($('review-tag-input').value.trim()) addTag($('review-tag-input').value); };
try { $('advance-after-judging').checked = localStorage.getItem('loupe-advance-after-judging') === 'true'; } catch { /* Off by default. */ }
$('advance-after-judging').onchange = () => storePreference('loupe-advance-after-judging', String($('advance-after-judging').checked));
