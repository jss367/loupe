// Opening another dataset, updating Loupe, and switching every tab once its
// reviews and layers are saved.
import {$, activity, api, notify} from './reader-state.mjs';
import {pendingReviews} from './reviews.mjs';
window.addEventListener('beforeunload', event => {
  if (!pendingReviews.size && !activity.layersUnsaved && !activity.layerWrites && !activity.layerImports) return;
  event.preventDefault();
  event.returnValue = '';
});
// Files chosen or dropped here replace the collection the server holds. The
// browser cannot pass file paths, so their bytes go to the local server in one
// body, with names and sizes in a header to split it. Every tab then reloads.
const datasetChannel = 'BroadcastChannel' in window ? new BroadcastChannel('loupe-dataset') : null;
const reopen = () => location.assign(location.pathname);
// This tab's own open, which a reload would abort.
let opening = false;
const pinned = new URLSearchParams(location.search).has('pin');
async function serverChanged() {
  try { return (await api('/api/meta')).collection_id !== activity.shownCollection; } catch { return false; }
}
// Work a reload or a switch to another dataset would lose.
export const busy = () => pendingReviews.size > 0 || activity.reviewWrites > 0 || opening || activity.writeFailed || activity.importing > 0 || activity.layerWrites > 0 || activity.layerImports > 0 || activity.layersUnsaved;

async function waitForUpdate(instance) {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 700));
    try {
      const server = await api('/api/update', {signal: AbortSignal.timeout(2500)});
      if (server.instance && server.instance !== instance) return;
    } catch { /* The old server may have stopped before the new one is ready. */ }
  }
  throw Error('Loupe is taking longer to restart. Reload the window in a moment.');
}

$('update-loupe').onclick = async () => {
  $('loupe-settings').close();
  if (busy()) return notify('Finish opening the dataset and saving your reviews and layers before updating.', true);
  const button = $('update-loupe');
  button.disabled = true;
  notify('Checking for Loupe updates…');
  try {
    const result = await api('/api/update', {method: 'POST', headers: {'X-Loupe-Open': '1'}});
    if (!result.updated) return notify('Loupe is up to date.');
    notify('Restarting Loupe…');
    await waitForUpdate(result.instance);
    if (busy()) return notify('Loupe updated. Finish saving, then reload this window.');
    location.reload();
  } catch (error) {
    notify(error.message, true);
  } finally {
    button.disabled = false;
  }
};
// After a failed write the tab keeps the failure on screen and says how to switch.
export function switchByHand() {
  notify($('app-status').textContent + ' Another tab opened a different dataset; reload this tab to switch to it.', true);
}
export function reopenWhenIdle() { if (activity.reopenRequested && !busy()) reopen(); }
datasetChannel?.addEventListener('message', () => {
  if (pinned) return;
  activity.reopenRequested = true;
  if (!busy()) return reopen();
  if (activity.writeFailed || (activity.layersUnsaved && !activity.layerWrites)) return switchByHand();
  if (!opening) notify('Another tab opened a different dataset. This tab will switch to it once your reviews and layers are saved.');
});
async function uploadDataset(files, path, columns) {
  const headers = {'X-Loupe-Open': '1',
    'X-Loupe-Files': encodeURIComponent(JSON.stringify(files.map(file => ({name: file.name, size: file.size})))),
  };
  if (columns !== undefined) headers['X-Loupe-Columns'] = encodeURIComponent(JSON.stringify(columns));
  const response = await fetch(path, {method: 'POST', body: new Blob(files), headers});
  let result = {};
  try { result = await response.json(); } catch { /* Non-JSON error body. */ }
  if (!response.ok) throw Error(result.error || 'Unable to read files (' + response.status + ').');
  return result;
}
function chooseColumns(files) {
  const dialog = $('mapping-dialog'), body = $('mapping-files'), fields = ['prompt', 'response', 'label', 'id'];
  body.replaceChildren();
  const selections = files.map(file => {
    const section = document.createElement('section'), title = document.createElement('h3');
    title.textContent = file.name;
    section.append(title);
    const grid = document.createElement('div');
    grid.className = 'mapping-fields';
    const inputs = Object.fromEntries(fields.map(field => {
      const label = document.createElement('label'), select = document.createElement('select');
      label.className = 'field';
      label.append((field === 'id' ? 'ID' : field[0].toUpperCase() + field.slice(1)) + ' column');
      select.dataset.field = field;
      select.add(new Option('Skip', ''));
      for (const header of file.headers) select.add(new Option(header, header));
      select.value = file.columns[field] || '';
      label.append(select);
      grid.append(label);
      return [field, select];
    }));
    section.append(grid);
    const preview = document.createElement('div'), table = document.createElement('table'), head = document.createElement('tr');
    preview.className = 'table-preview';
    preview.tabIndex = 0;
    preview.setAttribute('aria-label', 'Sample rows from ' + file.name);
    for (const header of file.headers) {
      const th = document.createElement('th');
      th.textContent = header;
      head.append(th);
    }
    const thead = document.createElement('thead'), tbody = document.createElement('tbody');
    thead.append(head);
    for (const row of file.sample) {
      const tr = document.createElement('tr');
      for (const header of file.headers) {
        const td = document.createElement('td');
        td.textContent = row[header];
        tr.append(td);
      }
      tbody.append(tr);
    }
    table.append(thead, tbody);
    preview.append(table);
    section.append(preview);
    body.append(section);
    return {name: file.name, inputs};
  });
  const mapping = () => Object.fromEntries(selections.map(({name, inputs}) =>
    [name, Object.fromEntries(fields.map(field => [field, inputs[field].value || null]))]));
  const validate = () => {
    let error = '';
    for (const [name, columns] of Object.entries(mapping())) {
      const chosen = Object.values(columns).filter(Boolean);
      if (!columns.prompt && !columns.response) error = name + ': choose a prompt or response column.';
      else if (new Set(chosen).size !== chosen.length) error = name + ': choose a different column for each field.';
      if (error) break;
    }
    $('mapping-status').textContent = error;
    $('mapping-open').disabled = Boolean(error);
  };
  body.onchange = validate;
  validate();
  return new Promise(resolve => {
    let result = null;
    $('mapping-open').onclick = () => { result = mapping(); dialog.close(); };
    $('mapping-cancel').onclick = () => dialog.close();
    dialog.onclose = () => { dialog.onclose = null; resolve(result); };
    dialog.showModal();
  });
}
async function openDataset(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  if (opening) return;
  if (pendingReviews.size || activity.reviewWrites || activity.importing || activity.layerWrites || activity.layerImports || activity.layersUnsaved) return notify('Wait until your reviews and layers are saved before opening another dataset.', true);
  const names = files.map(file => file.name);
  notify('Opening ' + (names.length > 1 ? names.length + ' files' : names[0]) + '…');
  $('open-dataset').disabled = true;
  opening = true;
  let opened = false;
  try {
    let columns;
    const tables = files.filter(file => /\.(csv|tsv)$/i.test(file.name));
    if (tables.length) {
      notify('Reading table columns…');
      const preview = await uploadDataset(tables, '/api/preview');
      columns = await chooseColumns(preview.files);
    }
    if (columns === null) notify('Import canceled.');
    else {
      // A confirmed open leaves this collection; canceling a preview does not.
      activity.writeFailed = false;
      notify('Opening ' + (names.length > 1 ? names.length + ' files' : names[0]) + '…');
      await uploadDataset(files, '/api/open', columns);
      opened = true;
    }
  } catch (error) {
    notify(error.message, true);
  }
  await finishOpen(opened);
}
// Switches every tab to the collection the server now holds, and says whether it changed.
async function finishOpen(opened) {
  // Ask the server what it holds rather than trusting the response: a lost
  // response can follow a successful open, and another tab may have opened
  // a dataset meanwhile.
  const changed = pinned ? opened : await serverChanged();
  opening = false;
  $('open-dataset').disabled = false;
  if (!changed) return false;
  datasetChannel?.postMessage('opened');
  activity.reopenRequested = true;
  // Unsaved reviews and failed writes keep the tab here; a write in flight
  // switches it once stored.
  reopenWhenIdle();
  if ((pendingReviews.size || activity.writeFailed) && !activity.reviewWrites) switchByHand();
  return true;
}
// Opens a dataset the server reads by itself, such as a recent one or the bundled example. No file
// leaves the browser: `body` only names the item. Rejects with the server's reason when it stays closed.
/** @param {string} path @param {object} body @param {string} label */
export async function openOnServer(path, body, label) {
  // `wait` marks a reason that says nothing about the dataset itself, so a recent list keeps its row.
  if (opening) throw Object.assign(Error('Loupe is still opening another dataset.'), {wait: true});
  if (pendingReviews.size || activity.reviewWrites || activity.importing || activity.layerWrites || activity.layerImports || activity.layersUnsaved) throw Object.assign(Error('Wait until your reviews and layers are saved before opening another dataset.'), {wait: true});
  notify('Opening ' + label + '…');
  $('open-dataset').disabled = true;
  opening = true;
  let failure = null;
  try {
    activity.writeFailed = false;
    await api(path, {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Loupe-Open': '1'}, body: JSON.stringify(body)});
  } catch (error) { failure = error; }
  if (await finishOpen(!failure) || !failure) return;
  // The caller shows the reason beside the item, so the progress notice only needs to go.
  $('app-status').classList.add('hidden');
  throw failure;
}
$('open-dataset').onclick = () => $('dataset-file').click();
$('dataset-file').onchange = () => { openDataset($('dataset-file').files); $('dataset-file').value = ''; };
const draggingFiles = event => [...(event.dataTransfer?.types ?? [])].includes('Files');
let dragDepth = 0;
window.addEventListener('dragenter', event => {
  if (!draggingFiles(event)) return;
  dragDepth++;
  document.body.classList.add('dropping');
});
window.addEventListener('dragleave', event => {
  if (!draggingFiles(event) || --dragDepth > 0) return;
  dragDepth = 0;
  document.body.classList.remove('dropping');
});
window.addEventListener('dragover', event => { if (draggingFiles(event)) event.preventDefault(); });
window.addEventListener('drop', event => {
  if (!draggingFiles(event)) return;
  event.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dropping');
  openDataset(event.dataTransfer.files);
});
