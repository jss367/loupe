// What the reader shows before a dataset is open: what the page is for and each way to open a dataset.
// It also lists the recent datasets, there and in the header's dataset panel once one is open.
import {$, api} from './reader-state.mjs';
import {showEmpty} from './conversation.mjs';
import {openOnServer} from './dataset-open.mjs';
import {addRecentStyles, renderRecent} from './recent-list.mjs';
/** @import {RecentItem} from './recent-list.mjs' */

const startStyles = `
.start-more{flex:none;width:min(560px,100%);margin:0 auto;padding:0 18px 32px;text-align:left;font-size:13px;line-height:1.55;color:light-dark(#465472,#c6cee6)}
.start-more .recent{margin-bottom:22px}
.start-ways h3{margin:0 0 6px;font:650 13px/1.4 system-ui,sans-serif;color:var(--ink)}
.start-ways dl{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:6px 14px;margin:0}
.start-ways dt{font-weight:600;color:var(--ink)}
.start-ways dd{margin:0;min-width:0;overflow-wrap:anywhere}
.start-ways code{font:12px ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--code);border-radius:4px;padding:1px 4px}
.start-ways a,.start-ways .start-link{color:var(--accent)}
.start-ways .start-link{padding:0;border:0;background:none;box-shadow:none;font:inherit;text-decoration:underline;cursor:pointer}
.start-ways p{margin:12px 0 0;font-size:12px}
.start-problem{color:var(--red)}
.info-panel .recent{margin-top:14px;padding-top:12px;border-top:1px solid var(--line)}
@media(max-width:520px){.start-ways dl{grid-template-columns:minmax(0,1fr);gap:0}.start-ways dd{margin-bottom:8px}}
`;

const post = body => ({method: 'POST', headers: {'Content-Type': 'application/json', 'X-Loupe-Open': '1'}, body: JSON.stringify(body)});

// Draws the recent datasets into `container` and draws them again after one is removed.
/** @param {HTMLElement} container @param {RecentItem[]} items @param {number} [first] */
function drawRecent(container, items, first) {
  const redraw = async request => drawRecent(container, (await request).datasets, first);
  renderRecent(container, {
    heading: 'Recent datasets', items, first,
    open: item => openOnServer('/api/recent/open', {id: item.id}, item.title),
    remove: item => redraw(api('/api/recent/remove', post({list: 'datasets', id: item.id}))),
    clear: () => redraw(api('/api/recent/remove', post({list: 'datasets'}))).catch(() => {}),
  });
}

async function recentDatasets() {
  try { return (await api('/api/recent')).datasets; } catch { return []; }
}

// A term and its explanation. Text is a string, or nodes built by the caller.
function way(list, term, ...explanation) {
  const name = document.createElement('dt'), text = document.createElement('dd');
  name.textContent = term;
  text.append(...explanation);
  list.append(name, text);
}

/** Fills the reader when no dataset is open. `meta` is the server's reply for the empty collection. */
export async function showStart(meta) {
  const style = document.createElement('style');
  style.textContent = startStyles;
  document.head.append(style);
  addRecentStyles();
  showEmpty('Open a dataset', 'Trajectories shows the records of one dataset. You read each conversation or agent trajectory, search and filter the records, and note your review of each. No dataset is open yet. Choose files, or drop them anywhere on this page.');
  const choose = document.createElement('button');
  choose.textContent = 'Choose files';
  choose.className = 'primary';
  choose.onclick = () => $('dataset-file').click();
  $('welcome').append(choose);
  if (meta.catalog) {
    const browse = document.createElement('a');
    browse.textContent = 'Or open one from the dataset catalog';
    browse.href = '/catalog';
    browse.className = 'catalog-start';
    $('welcome').append(browse);
  }
  const more = document.createElement('div'), recent = document.createElement('section'), ways = document.createElement('section');
  more.className = 'start-more';
  ways.className = 'start-ways';
  const heading = document.createElement('h3'), list = document.createElement('dl'), note = document.createElement('p');
  heading.textContent = 'Ways to open a dataset';
  way(list, 'Choose files', 'Opens CSV, TSV, JSON, JSONL/NDJSON (also .gz), Parquet, or Inspect .eval files from this computer. Several files chosen together open as one collection.');
  way(list, 'Drop files', 'Dropping the same kinds of files anywhere on this page opens them too.');
  if (meta.catalog) {
    const link = document.createElement('a');
    link.href = '/catalog';
    link.textContent = 'Datasets';
    way(list, 'Dataset catalog', link, ' lists datasets by where they live: a local path, a Hugging Face dataset, a GitHub URL, or an S3 location. Open one from its row.');
  }
  const example = document.createElement('button'), problem = document.createElement('span');
  example.type = 'button';
  example.className = 'start-link';
  example.textContent = 'Open the example dataset';
  problem.className = 'start-problem';
  problem.setAttribute('role', 'alert');
  example.onclick = async () => {
    problem.textContent = '';
    example.disabled = true;
    try { await openOnServer('/api/open-example', {}, 'the example dataset'); }
    catch (error) { problem.textContent = ' ' + error.message; }
    finally { example.disabled = false; }
  };
  way(list, 'Example', example, ', a few synthetic conversations that come with Loupe.', problem);
  const command = document.createElement('code');
  command.textContent = 'python loupe.py open PATH';
  way(list, 'Command line', command, ' opens a file, a folder, or a Hugging Face dataset from a terminal.');
  note.textContent = 'Recent datasets lists what Loupe can open again by itself: a dataset opened from the catalog, from the command line, or as the example. Files chosen or dropped here reach Loupe without their path, so they are not listed.';
  ways.append(heading, list, note);
  more.append(recent, ways);
  $('welcome').after(more);
  drawRecent(recent, await recentDatasets(), 5);
}

/** Lists the recent datasets in the header's dataset panel, so another one is a click away while one is open. */
export async function showRecentInPanel() {
  const style = document.createElement('style');
  style.textContent = startStyles;
  document.head.append(style);
  const recent = document.createElement('section');
  recent.hidden = true;
  document.querySelector('.reader-collection .info-panel').append(recent);
  drawRecent(recent, await recentDatasets());
}
