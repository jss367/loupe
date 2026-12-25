// What Inspect a run shows before a run is open: what a run file is and what each way of opening one does.
// It also lists the recent runs, and opens a run file dropped on the page. oversight.mjs loads this module
// on the served page only. A standalone export of a run has no server to ask and nothing to start.
import {addRecentStyles, renderRecent} from './recent-list.mjs';
/** @import {RecentItem} from './recent-list.mjs' */
// A recent run is a work item's run, which the server reads again, or a copy of a run file kept in this browser.
/** @typedef {RecentItem & {work?: string, serverId?: string, raw?: string, file?: string}} RunItem */

/** @type {(id: string) => any} */
const $ = id => document.getElementById(id);
const element = (tag, text = '') => Object.assign(document.createElement(tag), {textContent: text});

const startStyles = `
.start{margin:16px 0}.start[hidden]{display:none}
.start-about{max-width:920px;padding:18px 20px;line-height:1.5;background:var(--panel);border:1px solid var(--line);border-radius:10px;overflow-wrap:anywhere}
.start-about p{margin:0 0 12px;color:var(--ink);max-width:80ch}
.start-about dl{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:8px 16px;margin:0 0 12px}
.start-about dt{font-weight:600}.start-about dd{margin:0;min-width:0;color:var(--muted)}
.start-about .start-note{margin:0;font-size:12px;color:var(--muted)}
.start-about a{color:var(--accent)}
.start .start-link{padding:0;border:0;background:none;color:var(--accent);font:inherit;text-decoration:underline;cursor:pointer}
.start-recent{max-width:920px;margin-top:16px}
.start-recent>summary{font-weight:600}
.start-recent .recent{margin-top:8px}
.start-recent .recent-head{justify-content:flex-end}.start-recent .recent-head h3{display:none}
body.dropping-run main{outline:2px dashed var(--accent);outline-offset:-8px}
@media(max-width:600px){.start-about dl{grid-template-columns:minmax(0,1fr);gap:0}.start-about dd{margin-bottom:10px}}
`;

// Runs opened from a file never give the browser a path, so the page keeps a copy of each in this browser's
// IndexedDB to list them. localStorage is left alone: it holds the reviews, and a few runs would fill it.
const DATABASE = 'loupe-recent-runs', STORE = 'runs', KEPT = 8, LARGEST = 8 * 1024 * 1024;

/** @returns {Promise<IDBDatabase>} */
function database() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, {keyPath: 'id'});
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
// Runs `work` on the store in one transaction and gives the result of the request it returns.
/** @param {IDBTransactionMode} mode @param {(store: IDBObjectStore) => IDBRequest | void} work */
async function withStore(mode, work) {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = work(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request ? request.result : undefined);
      transaction.onerror = transaction.onabort = () => reject(transaction.error);
    });
  } finally { db.close(); }
}
// The copies, most recent first. Without storage there are none.
async function copies() {
  try {
    const kept = /** @type {any[]} */ (await withStore('readonly', store => store.getAll()));
    return kept.filter(copy => typeof copy?.raw === 'string').sort((a, b) => String(b.opened).localeCompare(String(a.opened)));
  } catch { return []; }
}
// A short fingerprint of a run's text (32-bit FNV-1a), so files that share a name, such as run.json, keep separate copies.
const fingerprint = text => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, '0') + '-' + text.length.toString(16);
};
// Keeps a copy of the run just opened from `file`, in place of an earlier copy of the same file name and contents.
async function keepCopy({raw, name, file}) {
  if (typeof raw !== 'string' || raw.length > LARGEST) return;
  const copy = {id: 'file:' + file + ':' + fingerprint(raw), title: String(name), file: String(file), opened: new Date().toISOString(), raw};
  try {
    await withStore('readwrite', store => { store.put(copy); });
    const extra = (await copies()).slice(KEPT);
    if (extra.length) await withStore('readwrite', store => { for (const old of extra) store.delete(old.id); });
  } catch { /* The run is open; it is only missing from the recent list. */ }
}
const dropCopy = id => withStore('readwrite', store => { store.delete(id); });

async function serverRuns() {
  try {
    const response = await fetch('/api/recent');
    return response.ok ? (await response.json()).runs : [];
  } catch { return []; }
}
const post = body => fetch('/api/recent/remove', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Loupe-Open': '1'}, body: JSON.stringify(body)});

const panel = element('section'), about = element('div'), recentBox = element('details'), recent = element('section');
const workLinked = new URLSearchParams(location.search).has('work');
const runShown = () => !$('view').hidden || !$('batch').hidden;

// With a run open, only the recent runs stay, folded away. A work item's run that is still loading counts as open,
// so the explanation does not flash before the run appears. If that run fails, the explanation shows under the reason.
let wasQuiet = null;
function update() {
  const quiet = runShown() || (workLinked && !$('error').textContent);
  about.hidden = quiet;
  // The list unfolds when the page has no run and folds when one opens. In between, it stays as the reader left it.
  if (quiet !== wasQuiet) recentBox.open = !quiet;
  wasQuiet = quiet;
  panel.hidden = quiet && recent.hidden;
  recentBox.hidden = recent.hidden;
}

async function drawRecent() {
  const [served, kept] = await Promise.all([serverRuns(), copies()]);
  /** @type {RunItem[]} */
  const items = [
    ...served.map(run => ({...run, id: 'server:' + run.id, serverId: run.id,
      href: '/oversight?' + new URLSearchParams({work: run.work})})),
    ...kept.map(copy => ({id: copy.id, title: copy.title, opened: copy.opened, raw: copy.raw, file: copy.file,
      origin: copy.file + ' · copy kept in this browser'})),
  ].sort((a, b) => Date.parse(b.opened) - Date.parse(a.opened));
  renderRecent(recent, {
    heading: 'Recent runs', items,
    open: async (/** @type {RunItem} */ item) => {
      if (item.raw !== undefined) {
        document.dispatchEvent(new CustomEvent('loupe-open-run', {detail: {raw: item.raw, file: item.file}}));
        return;
      }
      // The run is read from its file again, so a file that has moved is reported here, beside its row.
      const response = await fetch('/api/work-run?' + new URLSearchParams({work: item.work}));
      if (!response.ok) throw Error('Could not open run. ' + ((await response.json().catch(() => ({}))).error || 'The server gave no reason.'));
      location.assign(item.href);
    },
    remove: async (/** @type {RunItem} */ item) => {
      if (item.raw !== undefined) await dropCopy(item.id);
      else await post({list: 'runs', id: item.serverId});
      await drawRecent();
    },
    clear: async () => {
      try {
        await Promise.all([post({list: 'runs'}), withStore('readwrite', store => { store.clear(); })]);
      } catch { /* Whatever could not be cleared is still listed. */ }
      await drawRecent();
    },
  });
  update();
}

function build() {
  document.head.append(element('style', startStyles));
  addRecentStyles();
  panel.className = 'start';
  panel.setAttribute('aria-label', 'Open a run');
  about.className = 'start-about';
  const format = element('a', 'example run file');
  format.href = '/oversight-example.json';
  const lead = element('p');
  lead.append('No run is open. A run file is the JSON record an oversight experiment writes about itself: the stages it declares, ' +
    'the connections between them, and one event for each step, retry, and reported failure. This page draws the stages as a map ' +
    'and lists the events behind each one. The ', format, ' shows the format.');
  const ways = element('dl');
  const way = (term, ...explanation) => {
    const text = element('dd');
    text.append(...explanation);
    ways.append(element('dt', term), text);
  };
  const example = element('button', 'Open it now');
  example.type = 'button';
  example.className = 'start-link';
  example.onclick = () => $('example').click();
  way('Open run JSON', 'Opens one run file from this computer. It also opens a batch file, which counts the items a generation run kept and lost at each stage. Dropping the file on this page does the same.');
  way('Open experiment folder', 'Opens a folder that holds a run.json manifest and the datasets, prompts, and reports it lists, so you can compare checkpoints and trace each result to its inputs.');
  way('Compare batch files', 'Opens several batch files together, one row per batch, to compare their yield and cost.');
  way('Load example', 'Opens a synthetic run that comes with Loupe. ', example, '.');
  // The page's own Overview link keeps that name to itself, for people who find links by name.
  const overview = element('a', 'The work overview');
  overview.href = '/oversight/overview';
  way('Overview', overview, ' lists the work in your work index. Each item links to its run here.');
  const note = element('p', 'Recent runs lists a run opened from the work index, which Loupe reads from its file again, and a run opened ' +
    'with Open run JSON or Compare batch files, which is kept as a copy in this browser because the browser never learns its path. ' +
    'A copy does not change when the file does. Experiment folders are not listed.');
  note.className = 'start-note';
  about.append(lead, ways, note);
  recentBox.className = 'start-recent';
  recentBox.append(element('summary', 'Recent runs'), recent);
  recent.hidden = true;
  panel.append(about, recentBox);
  $('error').after(panel);
}

build();
update();
const watcher = new MutationObserver(update);
for (const id of ['view', 'batch']) watcher.observe($(id), {attributes: true, attributeFilter: ['hidden']});
watcher.observe($('error'), {childList: true, characterData: true, subtree: true});
document.addEventListener('loupe-run-opened', async event => {
  await keepCopy(/** @type {CustomEvent} */ (event).detail);
  drawRecent();
});
drawRecent();

// One run or batch file dropped on the page opens as Open run JSON opens it.
const draggingFiles = event => [...(event.dataTransfer?.types ?? [])].includes('Files');
let dragDepth = 0;
const dragEnded = () => { dragDepth = 0; document.body.classList.remove('dropping-run'); };
addEventListener('dragenter', event => {
  if (!draggingFiles(event)) return;
  dragDepth++;
  document.body.classList.add('dropping-run');
});
addEventListener('dragleave', event => { if (draggingFiles(event) && --dragDepth <= 0) dragEnded(); });
addEventListener('dragover', event => { if (draggingFiles(event)) event.preventDefault(); });
addEventListener('drop', async event => {
  if (!draggingFiles(event)) return;
  event.preventDefault();
  dragEnded();
  const files = [...event.dataTransfer.files];
  if (files.length !== 1) {
    $('error').textContent = 'Drop one run or batch JSON file. Use Compare batch files for several, and Open experiment folder for a folder.';
    return;
  }
  let raw;
  try { raw = await files[0].text(); }
  catch { $('error').textContent = 'Could not open run. ' + files[0].name + ' is not a file Loupe can read.'; return; }
  document.dispatchEvent(new CustomEvent('loupe-open-run', {detail: {raw, file: files[0].name}}));
});
