// Keyboard shortcuts: the one table of them, the key handler, and the list that ? opens.
import {nextUnjudged, reviewLabels} from './model.mjs';
import {judgment} from './reader-format.mjs';
import {$, state} from './reader-state.mjs';
import {move, selectRecord} from './record-list.mjs';
import {focusedMessageIndex, stepMessage} from './conversation.mjs';
import {judgmentKey, markSelection, setVerdict, toggleEvidence} from './reviews.mjs';
import {setReviewPanelOpen, stackedLayout} from './layout.mjs';
import {findShortcut, shortcutGroups} from './shortcuts.mjs';
// Clicks a control for the reader, unless it is disabled or not shown.
function press(id) {
  const button = $(id);
  if (button.disabled || !button.offsetParent) return false;
  button.click();
}
// The list is paged, so the search runs over the whole filtered list, and opening the trajectory turns to its page.
function openUnjudged(direction) {
  const id = nextUnjudged(state.records, state.reviews, state.id, {direction});
  if (!id) return false;
  selectRecord(id);
}
// Text selected in the conversation is marked as a quote; with none, the focused or topmost message is marked whole.
function markEvidence() {
  if (markSelection()) return;
  const index = state.tab === 'conversation' ? focusedMessageIndex() : null;
  if (index === null) return false;
  toggleEvidence(index);
}
// Every shortcut the reader has. The key handler and the shortcut list both
// read this table, so a shortcut exists only by being listed here. The
// judgment rows follow the open dataset's review labels, so the table is built
// each time it is read. 1–9 choose the judgment at that place among the
// buttons, and the abstention also answers to u.
/** @returns {import('./shortcuts.mjs').Shortcut[]} */
export function shortcuts() {
  const judgments = (state.meta ? reviewLabels(state.meta) : []).map((label, index) => ({
    group: 'Your review', label: 'Judgment: ' + judgment(label), record: true, run: () => setVerdict(label),
    keys: [...new Set([index < 9 ? String(index + 1) : '', judgmentKey(label, index)])].filter(Boolean).map(key => ({key})),
  })).filter(shortcut => shortcut.keys.length);
  return [
    {group: 'Trajectories', label: 'Next trajectory in the list', keys: [{key: 'ArrowDown', shift: false, show: '↓'}], run: () => move(1)},
    {group: 'Trajectories', label: 'Previous trajectory in the list', keys: [{key: 'ArrowUp', shift: false, show: '↑'}], run: () => move(-1)},
    {group: 'Trajectories', label: 'Next trajectory without a judgment', keys: [{key: 'ArrowDown', shift: true, show: 'Shift+↓'}], run: () => openUnjudged(1)},
    {group: 'Trajectories', label: 'Previous trajectory without a judgment', keys: [{key: 'ArrowUp', shift: true, show: 'Shift+↑'}], run: () => openUnjudged(-1)},
    {group: 'Trajectories', label: 'Search the conversations', keys: [{key: '/'}], run: () => $('search').focus()},
    {group: 'Trajectories', label: 'Bookmark the trajectory, or remove its bookmark', keys: [{key: 'b'}], record: true, run: () => press('bookmark')},
    {group: 'Messages', label: 'Next message', keys: [{key: 'j'}], record: true, run: () => stepMessage(1)},
    {group: 'Messages', label: 'Previous message', keys: [{key: 'k'}], record: true, run: () => stepMessage(-1)},
    {group: 'Messages', label: 'Next search match', keys: [{key: '.'}], record: true, run: () => press('next-match')},
    {group: 'Messages', label: 'Previous search match', keys: [{key: ','}], record: true, run: () => press('prev-match')},
    {group: 'Messages', label: 'Expand or collapse tool calls and outputs', keys: [{key: 't'}], record: true, run: () => press('expand-tools')},
    ...judgments,
    {group: 'Your review', label: 'Write review notes', keys: [{key: 'n'}], record: true, run: () => { setReviewPanelOpen(true); $('review-notes').focus(); }},
    {group: 'Your review', label: 'Add a tag', keys: [{key: '#'}], record: true, run: () => { setReviewPanelOpen(true); $('review-tag-input').focus(); }},
    {group: 'Your review', label: 'Mark the selected text as evidence, or else the focused or topmost message', keys: [{key: 'e'}], record: true, run: markEvidence},
    {group: 'Window', label: 'Show or hide the sidebar', keys: [{key: '['}], available: () => !stackedLayout.matches, run: () => $('sidebar-toggle').click()},
    {group: 'Window', label: 'Show or hide the review panel', keys: [{key: ']'}], record: true, run: () => $('review-toggle').click()},
    {group: 'Window', label: 'List the keyboard shortcuts', keys: [{key: '?'}], run: showShortcuts},
  ];
}
function showShortcuts() {
  $('shortcuts-list').replaceChildren(...shortcutGroups(shortcuts()).map(({group, rows}) => {
    const section = document.createElement('section'), heading = document.createElement('h3'), list = document.createElement('dl');
    heading.textContent = group;
    for (const row of rows) {
      const keys = document.createElement('dt'), what = document.createElement('dd');
      row.keys.forEach((key, index) => keys.append(index ? ' or ' : '', Object.assign(document.createElement('kbd'), {textContent: key})));
      what.textContent = row.label;
      list.append(keys, what);
    }
    section.append(heading, list);
    return section;
  }));
  $('shortcuts-dialog').showModal();
}
for (const button of /** @type {NodeListOf<HTMLButtonElement>} */ (document.querySelectorAll('.show-shortcuts'))) button.onclick = showShortcuts;
// A checkbox takes no typing, so shortcuts keep working after one is clicked, such as "Advance after judging".
const isCheckbox = element => element.tagName === 'INPUT' && element.type === 'checkbox';
document.addEventListener('keydown', event => {
  const focused = /** @type {HTMLElement} */ (document.activeElement);
  if (document.querySelector('dialog[open]') || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey ||
      (['INPUT', 'TEXTAREA', 'SELECT'].includes(focused.tagName) && !isCheckbox(focused)) || focused.isContentEditable ||
      focused.closest('[popover]:popover-open')) return;
  // A focused button, summary, or checkbox keeps its own keys; no shortcut uses them, so a click doesn't disable the shortcuts.
  if ((['BUTTON', 'SUMMARY'].includes(focused.tagName) || isCheckbox(focused)) && [' ', 'Enter'].includes(event.key)) return;
  const shortcut = findShortcut(shortcuts(), event);
  if (!shortcut || (shortcut.record && !state.record)) return;
  // A shortcut with nothing to act on leaves the key to the browser.
  if (shortcut.run() !== false) event.preventDefault();
});
