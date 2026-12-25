// The sidebar's width and visibility, and where the review panel sits.
import {$, state, storePreference} from './reader-state.mjs';
// The sidebar width and visibility persist in this browser. The CSS also
// clamps the width, so a width saved on a wide window still fits a narrow one.
// The main pane keeps room for the record header's action buttons (7px is the
// divider), even if that pushes the sidebar below its usual minimum on narrow
// windows. Keep both numbers in sync with the grid columns in index.html.
const SIDEBAR_MIN = 220, MAIN_MIN = 400 + 7;
// The table list needs more room than the cards, so it starts wider (see .table-list in index.html) and remembers
// its own width. Switching the list between the two restores the width last set for each.
const widthKey = () => state.table ? 'loupe-sidebar-width-table' : 'loupe-sidebar-width';
export function applyListView() {
  $('workspace').classList.toggle('table-list', state.table);
  let width = 0;
  try { width = Number(localStorage.getItem(widthKey())); } catch { /* Default layout still works. */ }
  if (width > 0) $('workspace').style.setProperty('--sidebar', width + 'px');
  else $('workspace').style.removeProperty('--sidebar');
  if (!$('workspace').classList.contains('sidebar-collapsed')) updateResizer();
}
// Matches the CSS breakpoint where the layout stacks and the divider is hidden.
export const stackedLayout = matchMedia('(max-width:600px)');
const sidebarMax = () => {
  const width = $('workspace').clientWidth;
  return Math.round(Math.min(width * 0.6, width - MAIN_MIN));
};
const sidebarMin = () => Math.min(SIDEBAR_MIN, sidebarMax());
function updateResizer() {
  $('resizer').setAttribute('aria-valuemin', sidebarMin());
  $('resizer').setAttribute('aria-valuemax', sidebarMax());
  $('resizer').setAttribute('aria-valuenow', Math.round($('sidebar').getBoundingClientRect().width));
}
function setSidebarWidth(width) {
  width = Math.round(Math.min(sidebarMax(), Math.max(sidebarMin(), width)));
  $('workspace').style.setProperty('--sidebar', width + 'px');
  updateResizer();
  return width;
}
function setSidebarCollapsed(collapsed) {
  const label = collapsed ? 'Show sidebar' : 'Hide sidebar';
  $('workspace').classList.toggle('sidebar-collapsed', collapsed);
  $('sidebar-toggle').setAttribute('aria-expanded', String(!collapsed));
  $('sidebar-toggle').setAttribute('aria-label', label);
  $('sidebar-toggle').title = label + ' ([)';
  $('sidebar-toggle').textContent = collapsed ? '›' : '‹';
  storePreference('loupe-sidebar-collapsed', String(collapsed));
  if (!collapsed) updateResizer();
}
$('sidebar-toggle').onclick = () => setSidebarCollapsed(!$('workspace').classList.contains('sidebar-collapsed'));
$('resizer').onpointerdown = event => {
  if (event.button !== 0) return;
  event.preventDefault();
  const resizer = $('resizer'), left = $('workspace').getBoundingClientRect().left;
  let width = null;
  resizer.setPointerCapture(event.pointerId);
  resizer.classList.add('dragging');
  document.body.classList.add('resizing');
  resizer.onpointermove = drag => { width = setSidebarWidth(drag.clientX - left); };
  resizer.onpointerup = resizer.onpointercancel = resizer.onlostpointercapture = () => {
    resizer.onpointermove = resizer.onpointerup = resizer.onpointercancel = resizer.onlostpointercapture = null;
    resizer.classList.remove('dragging');
    document.body.classList.remove('resizing');
    if (width !== null) storePreference(widthKey(), String(width));
  };
};
$('resizer').ondblclick = () => {
  $('workspace').style.removeProperty('--sidebar');
  storePreference(widthKey(), null);
  updateResizer();
};
$('resizer').onfocus = updateResizer;
window.addEventListener('resize', () => { if (!$('workspace').classList.contains('sidebar-collapsed')) updateResizer(); });
$('resizer').onkeydown = event => {
  const current = $('sidebar').getBoundingClientRect().width;
  const width = {ArrowLeft: current - 20, ArrowRight: current + 20, Home: sidebarMin(), End: sidebarMax()}[event.key];
  if (width !== undefined) {
    event.preventDefault();
    storePreference(widthKey(), String(setSidebarWidth(width)));
  } else if (event.key === 'Enter') {
    event.preventDefault();
    setSidebarCollapsed(true);
    $('sidebar-toggle').focus();
  }
};
try {
  if (localStorage.getItem('loupe-sidebar-collapsed') === 'true') setSidebarCollapsed(true);
} catch { /* Default layout still works. */ }
applyListView();
// The review panel docks beside the conversation while the reader has room for
// both. Below that width it is a disclosure above the messages, closed until
// the reviewer opens it. Whether the docked panel is hidden persists in this
// browser; the disclosure starts closed on every load, as it always has.
const REVIEW_DOCK_MIN = 760;
export const reviewPanel = {docked: true, hidden: false, inlineOpen: false};
export const reviewPanelOpen = () => reviewPanel.docked ? !reviewPanel.hidden : reviewPanel.inlineOpen;
function renderReviewPanel() {
  const open = reviewPanelOpen(), label = (open ? 'Hide' : 'Show') + ' review panel';
  $('reading').classList.toggle('review-inline', !reviewPanel.docked);
  $('review-panel').classList.toggle('closed', !open);
  $('review-toggle').setAttribute('aria-expanded', String(open));
  $('review-toggle').setAttribute('aria-label', label);
  $('review-toggle').title = label + ' (])';
  $('review-toggle').textContent = reviewPanel.docked ? (open ? '›' : '‹') : (open ? '▾' : '▸');
}
export function setReviewPanelOpen(open) {
  if (open === reviewPanelOpen()) return;
  if (reviewPanel.docked) {
    reviewPanel.hidden = !open;
    storePreference('loupe-review-hidden', String(!open));
  } else reviewPanel.inlineOpen = open;
  renderReviewPanel();
}
$('review-toggle').onclick = () => setReviewPanelOpen(!reviewPanelOpen());
// The whole heading opens the disclosure, as a summary would.
/** @type {Element} */ (document.querySelector('.review-panel-head')).addEventListener('click', event => {
  if (!reviewPanel.docked && !/** @type {Element} */ (event.target).closest('button')) setReviewPanelOpen(!reviewPanelOpen());
});
try { reviewPanel.hidden = localStorage.getItem('loupe-review-hidden') === 'true'; } catch { /* Default layout still works. */ }
const placeReviewPanel = width => {
  const docked = width >= REVIEW_DOCK_MIN;
  if (docked === reviewPanel.docked) return;
  reviewPanel.docked = docked;
  renderReviewPanel();
};
// The reader's width changes with the window, the sidebar's width, and hiding the sidebar.
if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(entries => placeReviewPanel(entries[0].contentRect.width)).observe($('reading'));
  placeReviewPanel($('reading').clientWidth);
}
renderReviewPanel();
