// Noticing that the open dataset's files changed on disk, and reloading them. The server watches a dataset it read
// from paths on this computer, and checks its files only when a page asks, so this tab asks every few seconds while
// it is visible. A reload reloads the page: the address keeps the open record, message, search, and filters, and
// session storage carries the scroll positions across.
/** @import {Meta} from './server-data' */
import {$, activity, api, notify, state, storePreference} from './reader-state.mjs';
import {busy} from './dataset-open.mjs';

const AUTOMATIC = 'loupe-reload-automatically';
const VIEW = 'loupe-reload-view';
const INTERVAL = 2000;
const styles = `
.files-changed{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px}
.files-changed[hidden]{display:none}
.files-changed button{font-size:12px;padding:3px 10px}
.files-changed label,.reload-setting{display:flex;gap:7px;align-items:center}
.reload-setting{margin:14px 0 4px;font-size:13px}
`;
// The version of the files this tab shows; every reload on the server adds one.
let shown = 0;
let checking = false, reloading = false;
/** @type {any} */
let notice, message, button, inline, setting;

function automatic() {
  try { return localStorage.getItem(AUTOMATIC) === 'true'; } catch { return false; }
}
// A reload would drop what the reader is typing that the address does not hold yet, or close an open dialog.
function typing() {
  const active = document.activeElement;
  if (document.querySelector('dialog[open]') || active instanceof HTMLTextAreaElement || (active instanceof HTMLElement && active.isContentEditable)) return true;
  return active instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'].includes(active.type);
}
/** @param {string | null} text @param {boolean} [error] */
function render(text, error = false) {
  notice.hidden = !text;
  notice.classList.toggle('error', error);
  // The notice is a live region, so the same text is not written again on every check.
  if (text && message.textContent !== text) message.textContent = text;
  button.disabled = reloading;
}
function build() {
  const style = document.createElement('style');
  style.textContent = styles;
  document.head.append(style);
  notice = document.createElement('div');
  notice.id = 'files-changed';
  notice.className = 'statusbar files-changed';
  notice.setAttribute('role', 'status');
  notice.hidden = true;
  message = document.createElement('span');
  button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Reload';
  button.onclick = () => reload();
  const label = document.createElement('label');
  inline = document.createElement('input');
  inline.type = 'checkbox';
  label.append(inline, 'Reload automatically');
  notice.append(message, button, label);
  $('app-status').after(notice);
  const option = document.createElement('label');
  option.className = 'reload-setting';
  setting = document.createElement('input');
  setting.type = 'checkbox';
  setting.id = 'reload-automatically';
  option.append(setting, 'Reload automatically when the dataset’s files change');
  $('update-loupe').before(option);
  for (const box of [inline, setting]) {
    box.checked = automatic();
    box.onchange = () => {
      storePreference(AUTOMATIC, box.checked ? 'true' : null);
      inline.checked = setting.checked = box.checked;
      if (box.checked) check();
    };
  }
}
async function check() {
  if (checking || reloading) return;
  checking = true;
  try {
    const files = await api('/api/files');
    // Another tab opened a different dataset; the dataset module switches this tab to it.
    if (files.collection_id !== activity.shownCollection || !files.watched) return;
    if (files.error) return render('Cannot reload the dataset: ' + files.error + ' This page shows the contents read before.', true);
    if (!files.changed && files.version === shown) return render(null);
    inline.checked = setting.checked = automatic();
    if (inline.checked && !busy() && !typing()) return reload();
    render(files.changed ? 'The dataset’s files changed on disk.' : 'The dataset was reloaded in another tab.');
  } catch { /* The server may be restarting; the next check asks again. */ }
  finally { checking = false; }
}
async function reload() {
  if (reloading) return;
  if (busy()) return render('Wait until your reviews and layers are saved, then reload.', true);
  reloading = true;
  render(message.textContent || 'Reloading…');
  try {
    // The server reads the files again only if they changed, so a tab behind another tab's reload just catches up.
    await api('/api/reload', {method: 'POST', headers: {'X-Loupe-Open': '1'}});
    try {
      sessionStorage.setItem(VIEW, JSON.stringify({collection: activity.shownCollection, id: state.id, total: state.catalog.length,
        revision: state.meta?.revision, records: $('records').scrollTop, conversation: $('conversation').scrollTop}));
    } catch { /* The page still reloads, at the top of the list and the record. */ }
    location.reload();
  } catch (error) {
    reloading = false;
    render(error.message + ' This page shows the contents read before.', true);
  }
}
// After a reload, puts the list and the record back where they were scrolled and says what changed.
/** @param {Meta} meta */
function restoreView(meta) {
  let view;
  try {
    view = JSON.parse(sessionStorage.getItem(VIEW) || 'null');
    sessionStorage.removeItem(VIEW);
  } catch { return; }
  if (!view || view.collection !== meta.collection_id) return;
  // An instant scroll also stops the smooth scroll to a linked message.
  $('records').scrollTo({top: view.records, behavior: 'instant'});
  if (state.id === view.id) $('conversation').scrollTo({top: view.conversation, behavior: 'instant'});
  const added = meta.total - view.total;
  let text = 'Reloaded the dataset’s files' + (added > 0 ? ': ' + added.toLocaleString() + ' new record' + (added === 1 ? '' : 's') + '.'
    : added < 0 ? ': ' + (-added).toLocaleString() + ' fewer record' + (added === -1 ? '' : 's') + '.' : '.');
  if (view.revision !== meta.revision) text += ' The dataset has a new revision, so reviews, bookmarks, and annotation layers saved for the earlier contents don’t show.';
  notify(text);
}
/** Watches the files of the collection this tab shows, when the server read it from this computer. @param {Meta} meta */
export function watchFiles(meta) {
  if (typeof meta.files_version !== 'number') return;
  shown = meta.files_version;
  build();
  restoreView(meta);
  check();
  setInterval(() => { if (document.visibilityState === 'visible') check(); }, INTERVAL);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
}
