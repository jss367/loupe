// The coverage page: the records of several catalog datasets counted by one field down and one or more across, with
// each cell split into the groups being compared, such as the datasets' role. The counts come from coverage-model.mjs.
import {COLORS, countedRows, esc, whole} from './catalog-model.mjs';
import {DATASET, ENTRY, NAMED, NO_VALUE, axisFields, blocks, cellKey, countOf, entryFields, entryValue, fieldDimension, fieldName, labelText, namedSplits,
  order, recordFilter, splitKey, splitKeeper, valueText} from './coverage-model.mjs';
import {showCountRecords} from './overview-records.mjs';

/** @import {Table} from './coverage-model.mjs' */
/** @type {(id: string) => any} */
const $ = id => document.getElementById(id);
// Datasets read at once; each read can load a whole dataset.
const READS_AT_ONCE = 3;
const state = {
  project: null, projects: [], entries: [],
  // A dataset's table, {error} when it cannot be read, or null while it loads.
  /** @type {Map<string, any>} */
  tables: new Map(),
  picked: /** @type {string[]} */ ([]),
  // The selected cell. `field` is the column field of its block; a total leaves out what it adds up over.
  selected: /** @type {{row?: string|null, col?: string|null, field?: string} | null} */ (null),
  view: 0,
};

const params = () => new URLSearchParams(location.search);
const openable = entry => entry.kind !== 'link';
const shownValue = value => valueText(value);
// A total leaves its row or column undefined, and reads as the All its row or column is headed with.
const cellName = value => value === undefined ? 'All' : shownValue(value);
const dimensionName = dimension => dimension === DATASET ? 'Dataset' : dimension.startsWith(ENTRY) ? dimension.slice(ENTRY.length) + ' (dataset)'
  : dimension.startsWith(NAMED) ? 'Named split ' + dimension.slice(NAMED.length)
  : dimension === 'label' ? 'Label' : dimension === 'split' ? 'Split' : fieldName(dimension) ?? dimension;
const plural = (n, word) => whole.format(n) + ' ' + word + (n === 1 ? '' : 's');

function notice(text) {
  $('notice').textContent = text;
  $('notice').classList.remove('hidden');
  $('page').classList.add('hidden');
}

// The choices in the address: rows, one cols per column field, by, label, one named per named split part (HANDLE:PART),
// missing, show, and one d per dataset.
function readChoice() {
  const query = params();
  return {rows: query.get('rows') || '', cols: query.getAll('cols').filter(Boolean), by: query.get('by') || '', labels: query.getAll('label'),
    splits: query.getAll('named'),
    hideMissing: query.get('missing') === '0', show: query.get('show') === 'share' ? 'share' : 'count'};
}
function writeChoice(changes, push = false) {
  const query = params();
  for (const [key, value] of Object.entries(changes)) {
    query.delete(key);
    for (const item of Array.isArray(value) ? value : [value]) if (item !== '' && item !== null && item !== undefined) query.append(key, item);
    // No column field chosen is written as one empty cols, so a reload does not take it for a first visit and choose one.
    if (key === 'cols' && !query.has('cols')) query.append('cols', '');
  }
  history[push ? 'pushState' : 'replaceState'](null, '', '?' + query);
}
// No dataset chosen is written as one empty d, so a reload does not take it for a first visit and choose the defaults.
function writePicks() {
  const query = params();
  query.delete('d');
  for (const name of state.picked.length ? state.picked : ['']) query.append('d', name);
  history.replaceState(null, '', '?' + query);
}

async function getJSON(path) {
  const response = await fetch(path);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(body.error || response.statusText);
  return body;
}

async function loadCatalog(project = params().get('project')) {
  const view = ++state.view;
  const listing = await getJSON('/api/catalog' + (project ? '?' + new URLSearchParams({project}) : ''));
  if (view !== state.view) return;
  if (listing.error) return notice(listing.error);
  state.project = listing.project;
  state.projects = listing.projects || [];
  state.entries = listing.datasets.filter(openable);
  state.tables = new Map();
  const select = $('project');
  select.replaceChildren(...state.projects.map(({project: name}) => new Option(name, name, false, name === state.project)));
  select.classList.toggle('hidden', state.projects.length < 2);
  if (state.projects.length > 1) writeChoice({project: state.project});
  const names = new Set(state.entries.map(entry => entry.name));
  const requested = params().getAll('d');
  const asked = [...new Set(requested.filter(name => names.has(name)))];
  state.picked = asked.length || requested.includes('') ? asked : state.entries.filter(entry => entry.fields).map(entry => entry.name);
  writePicks();
  $('notice').classList.add('hidden');
  $('page').classList.remove('hidden');
  if (!state.entries.length) return notice('This catalog has no dataset Loupe can open. Add one on the Datasets page.');
  renderPicks();
  readTables();
  render();
}

// Reads the field values of every picked dataset not yet read, a few at a time, and redraws as each arrives.
function readTables() {
  const waiting = state.picked.filter(name => !state.tables.has(name));
  const view = state.view;
  for (const name of waiting) state.tables.set(name, null);
  const worker = async () => {
    while (waiting.length) {
      const name = waiting.shift();
      await readTable(name, view);
      if (view !== state.view) return;
    }
  };
  // Each worker takes a dataset as it starts, so the number to start is counted first.
  const workers = Math.min(READS_AT_ONCE, waiting.length);
  for (let i = 0; i < workers; i++) worker();
}

async function readTable(name, view) {
  let table;
  try { table = await getJSON('/api/catalog/coverage?' + new URLSearchParams({name, ...(state.project ? {project: state.project} : {})})); }
  catch (error) { table = {error: error.message}; }
  if (view !== state.view) return;
  state.tables.set(name, table);
  renderPicks();
  render();
}

const nameOrder = new Intl.Collator(undefined, {numeric: true, sensitivity: 'base'});

function matchingEntries() {
  const query = $('pick-filter').value.trim().toLowerCase();
  return state.entries.filter(entry => entry.name.toLowerCase().includes(query));
}

function renderPicks() {
  const {by} = readChoice();
  const field = by.startsWith(ENTRY) ? by.slice(ENTRY.length) : null;
  const groups = new Map();
  const matches = matchingEntries();
  const direction = $('pick-sort').value === 'desc' ? -1 : 1;
  matches.sort((a, b) => direction * nameOrder.compare(a.name, b.name));
  for (const entry of matches) {
    const group = field ? entryValue(entry, field) : '';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(entry);
  }
  const picked = new Set(state.picked);
  const list = $('pick-list');
  const focus = /** @type {HTMLElement | null} */ (document.activeElement)?.dataset;
  list.replaceChildren();
  for (const [group, entries] of [...groups].sort(([a], [b]) => a === null ? 1 : b === null ? -1 : a.localeCompare(b, undefined, {numeric: true}))) {
    if (field) list.append(Object.assign(document.createElement('div'), {className: 'pick-group', textContent: group ?? 'No ' + field}));
    for (const entry of entries) {
      const label = document.createElement('label');
      label.className = 'pick';
      const box = Object.assign(document.createElement('input'), {type: 'checkbox', checked: picked.has(entry.name)});
      box.dataset.pick = entry.name;
      box.onchange = () => pick(box.checked ? [...state.picked, entry.name] : state.picked.filter(name => name !== entry.name));
      const table = state.tables.get(entry.name);
      const note = !picked.has(entry.name) ? '' : table === null ? '<small>reading…</small>'
        : table?.error ? '<small class="error" title="' + esc(table.error) + '">cannot read</small>'
        : table ? '<small>' + whole.format(table.records) + '</small>' : '';
      label.append(box);
      label.insertAdjacentHTML('beforeend', '<span>' + esc(entry.name) + '</span> ' + note);
      const slot = document.createElement('div');
      slot.append(label);
      list.append(slot);
      if (focus?.pick === entry.name) box.focus();
      if (box.checked && table?.error) {
        for (const child of state.entries.filter(candidate => candidate.parents?.includes(entry.name))) {
          const button = preparedAction(entry, child);
          slot.append(button);
          if (focus?.source === entry.name && focus?.child === child.name) button.focus();
        }
      }
    }
  }
  const filtered = Boolean($('pick-filter').value.trim());
  $('pick-matches').textContent = filtered ? matches.length ? plural(matches.length, 'matching dataset') : 'No matching datasets' : '';
  $('pick-matches').classList.toggle('hidden', !filtered);
  $('pick-all').textContent = filtered ? 'Select matches' : 'All';
  $('pick-none').textContent = filtered ? 'Clear matches' : 'None';
  $('pick-fields').textContent = filtered ? 'Matches with added fields' : 'With added fields';
  for (const id of ['pick-fields', 'pick-all', 'pick-none']) $(id).disabled = !matches.length;
  $('datasets-summary').textContent = 'Datasets: ' + state.picked.length + ' of ' + state.entries.length + ' chosen';
}

function preparedAction(source, child) {
  const loaded = state.tables.get(child.name);
  const count = loaded?.records ?? (countedRows(child) ? child.stats.examples : null);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'prepared';
  button.dataset.source = source.name;
  button.dataset.child = child.name;
  button.disabled = loaded === null || Boolean(loaded?.error);
  const action = loaded?.error ? 'Cannot read' : loaded === null ? 'Reading' : Number.isFinite(count) ? 'Use prepared dataset' : 'Check prepared dataset';
  button.textContent = action + ': ' + child.name + (Number.isFinite(count) ? ' · ' + plural(count, 'record') : '');
  const details = document.createElement('small');
  details.textContent = loaded?.error || 'Derived from ' + child.parents.join(', ');
  button.append(details);
  button.onclick = async () => {
    const selection = state.picked;
    const view = state.view;
    if (!loaded) {
      state.tables.set(child.name, null);
      renderPicks();
      await readTable(child.name, view);
      if (view !== state.view || selection !== state.picked || state.tables.get(child.name)?.error) return;
      if (!Number.isFinite(count)) return; // Show the newly read count before replacing the parents.
    }
    pick([...selection.filter(name => !child.parents.includes(name) && name !== child.name), child.name]);
    $('pick-list').querySelector('input[data-pick="' + CSS.escape(child.name) + '"]')?.focus();
  };
  return button;
}

// A new choice of datasets changes every count, so a selected cell and its records no longer apply.
function pick(names) {
  state.picked = names;
  state.selected = null;
  writePicks();
  readTables();
  renderPicks();
  render();
}
// Bulk changes apply to matches, keeping selections outside the filter.
function pickMatching(include) {
  const picked = new Set(state.picked);
  for (const entry of matchingEntries()) {
    if (include(entry)) picked.add(entry.name);
    else picked.delete(entry.name);
  }
  pick([...picked]);
}
$('pick-filter').oninput = renderPicks;
$('pick-sort').onchange = renderPicks;
$('pick-fields').onclick = () => pickMatching(entry => entry.fields);
$('pick-all').onclick = () => pickMatching(() => true);
$('pick-none').onclick = () => pickMatching(() => false);

const pickList = $('pick-list');
const pickResizer = $('pick-resizer');

function updatePickRange() {
  pickResizer.setAttribute('aria-valuemin', Math.min(24, pickList.scrollHeight));
  pickResizer.setAttribute('aria-valuemax', pickList.scrollHeight);
  pickResizer.setAttribute('aria-valuenow', pickList.clientHeight);
}
new ResizeObserver(updatePickRange).observe(pickList);
pickResizer.onfocus = updatePickRange;

function resizePickList(height) {
  pickList.style.maxHeight = Math.min(pickList.scrollHeight, Math.max(24, height)) + 'px';
  updatePickRange();
}
pickResizer.onpointerdown = event => {
  if (event.button !== 0) return;
  event.preventDefault();
  const startHeight = pickList.clientHeight;
  const startY = event.clientY;
  pickResizer.focus({preventScroll: true});
  pickResizer.setPointerCapture(event.pointerId);
  pickResizer.onpointermove = move => resizePickList(startHeight + move.clientY - startY);
  pickResizer.onlostpointercapture = () => { pickResizer.onpointermove = null; };
};
pickResizer.onkeydown = event => {
  const height = {ArrowUp: pickList.clientHeight - 24, ArrowDown: pickList.clientHeight + 24,
    Home: 0, End: pickList.scrollHeight}[event.key];
  if (height === undefined) return;
  event.preventDefault();
  resizePickList(height);
};

/** @returns {Table[]} */
function readTablesNow() {
  return state.picked.map(name => {
    const table = state.tables.get(name);
    return table && !('error' in table) ? {...table, entry: state.entries.find(entry => entry.name === name)} : null;
  }).filter(Boolean);
}

function fillSelect(select, options, value) {
  select.replaceChildren(...options.map(([id, text]) => new Option(text, id)));
  select.value = options.some(([id]) => id === value) ? value : options[0]?.[0] ?? '';
  return select.value;
}

// Fills the controls from the tables read so far and returns the choice they show.
function controls(tables) {
  const choice = readChoice();
  const fields = axisFields(tables);
  const named = fields.map(field => [fieldDimension(field.name), dimensionName(fieldDimension(field.name)) + (field.datasets < tables.length ? ' (' + field.datasets + ' of ' + tables.length + ' datasets)' : '')]);
  const catalogFields = entryFields(tables.map(table => table.entry)).map(field => [ENTRY + field, dimensionName(ENTRY + field)]);
  const splits = namedSplits(tables);
  const splitDimensions = splits.map(split => [NAMED + split.handle, dimensionName(NAMED + split.handle)]);
  const dimensions = [...named, [DATASET, 'Dataset'], ...catalogFields, ...splitDimensions];
  // By default the two fields most datasets hold, after the label and split.
  const plain = fields.filter(field => !['label', 'split'].includes(field.name)).map(field => fieldDimension(field.name));
  const rows = fillSelect($('rows'), dimensions, choice.rows || plain[0] || named[0]?.[0]);
  // The column fields keep the order they were checked in, which is the order their blocks are drawn in. A field no
  // chosen dataset has is dropped from the choice, but stays in the address for when one is read.
  const across = dimensions.filter(([id]) => id !== rows);
  const cols = params().has('cols') ? [...new Set(choice.cols)].filter(id => across.some(([other]) => other === id))
    : [plain.find(name => name !== rows)].filter(Boolean);
  const colsList = $('cols-list');
  colsList.replaceChildren(...across.map(([id, text]) => {
    const box = Object.assign(document.createElement('input'), {type: 'checkbox', checked: cols.includes(id), value: id});
    box.onchange = () => {
      writeChoice({cols: box.checked ? [...cols, id] : cols.filter(other => other !== id)}, true);
      state.selected = null;
      render();
      colsList.querySelector('input[value="' + CSS.escape(id) + '"]')?.focus();
    };
    const label = document.createElement('label');
    label.append(box, text);
    return label;
  }));
  $('cols-summary').textContent = cols.length ? cols.map(dimensionName).join(', ') : 'Nothing';
  const by = fillSelect($('by'), [['', 'Nothing'], ...dimensions.filter(([id]) => id !== rows && !cols.includes(id))], choice.by);
  // A label no chosen dataset has is dropped from the choice, but stays in the address for when one is read.
  const names = new Set();
  for (const table of tables) for (const raw of table.columns.label?.values || []) names.add(labelText(table, raw));
  const all = order(names);
  const labels = choice.labels.filter(name => names.has(name));
  const list = $('label-list');
  list.replaceChildren(...all.map(name => {
    const box = Object.assign(document.createElement('input'), {type: 'checkbox', checked: labels.includes(name), value: name});
    box.onchange = () => {
      writeChoice({label: [...list.querySelectorAll('input:checked')].map(input => input.value)}, true);
      state.selected = null;
      render();
      list.querySelector('input[value="' + CSS.escape(name) + '"]')?.focus();
    };
    const label = document.createElement('label');
    label.append(box, name);
    return label;
  }));
  $('label-summary').textContent = labels.length ? labels.join(', ') : 'All labels';
  // A named split part no chosen dataset has is dropped from the choice, but stays in the address for when one is read.
  const parts = splits.flatMap(split => split.parts.map(({part}) => splitKey(split.handle, part)));
  const chosenSplits = choice.splits.filter(key => parts.includes(key));
  const namedList = $('named-list');
  namedList.replaceChildren(...splits.flatMap(split => [
    Object.assign(document.createElement('div'), {className: 'menu-group', textContent: split.handle, title: split.datasets.join(', ')}),
    ...split.parts.map(({part, records}) => {
      const key = splitKey(split.handle, part);
      const box = Object.assign(document.createElement('input'), {type: 'checkbox', checked: chosenSplits.includes(key), value: key});
      box.onchange = () => {
        writeChoice({named: [...namedList.querySelectorAll('input:checked')].map(input => input.value)}, true);
        state.selected = null;
        render();
        namedList.querySelector('input[value="' + CSS.escape(key) + '"]')?.focus();
      };
      const label = document.createElement('label');
      const count = Object.assign(document.createElement('small'), {textContent: whole.format(records)});
      label.append(box, part, count);
      return label;
    })]));
  $('named-summary').textContent = chosenSplits.length ? chosenSplits.join(', ') : 'All records';
  $('named-control').classList.toggle('hidden', !splits.length);
  $('show').value = choice.show;
  $('hide-missing').checked = choice.hideMissing;
  return {rows, cols, by, labels, splits: chosenSplits, hideMissing: choice.hideMissing, show: choice.show};
}
const pickers = [$('cols-menu'), $('label-menu'), $('named-menu')];
function dismissOutsidePicker(event) {
  for (const picker of pickers) {
    if (picker.open && !event.composedPath().includes(picker)) picker.open = false;
  }
}
document.addEventListener('click', dismissOutsidePicker, true);
document.addEventListener('focusin', dismissOutsidePicker);
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  const picker = pickers.find(menu => menu.open);
  if (picker) {
    picker.open = false;
    picker.querySelector('summary').focus();
    event.preventDefault();
  }
});

for (const id of ['rows', 'by', 'show']) {
  $(id).onchange = () => {
    writeChoice({[id]: $(id).value || null}, true);
    state.selected = null;
    if (id === 'by') renderPicks();
    render();
  };
}
$('hide-missing').onchange = () => { writeChoice({missing: $('hide-missing').checked ? '0' : ''}, true); state.selected = null; render(); };

// A dataset without the catalog field it is grouped by is in a group named for the field it lacks, and a record a
// named split doesn't hold in a group named for the split.
const groupName = (by, group) => valueText(group, by.startsWith(ENTRY) ? 'No ' + by.slice(ENTRY.length)
  : by.startsWith(NAMED) ? 'Not in ' + by.slice(NAMED.length) : NO_VALUE);
const groupColor = (groups, group) => groups.length === 1 && group === '' ? 'var(--accent)' : COLORS[groups.indexOf(group) % COLORS.length];

function render() {
  const tables = readTablesNow();
  const loading = state.picked.filter(name => state.tables.get(name) === null).length;
  const failed = state.picked.filter(name => state.tables.get(name)?.error);
  $('status').textContent = !state.picked.length ? 'Choose datasets to count.'
    : (loading ? 'Reading ' + plural(loading, 'dataset') + '… Each loads in full the first time. ' : '')
      + (failed.length ? 'Cannot read ' + (failed.length > 3 ? failed.slice(0, 3).join(', ') + ', and ' + (failed.length - 3) + ' more' : failed.join(', '))
        + '; hover over “cannot read” under Datasets to see why. ' : '');
  if (!tables.length) {
    $('matrix').replaceChildren();
    $('legend').replaceChildren();
    $('notes').replaceChildren();
    $('detail').classList.add('hidden');
    $('count-records').hidden = true;
    return;
  }
  const choice = controls(tables);
  const counts = blocks(tables, choice);
  const share = choice.show === 'share';
  const groups = counts.groups;
  const several = counts.blocks.length > 1;
  const hasCols = choice.cols.length > 0;
  // With several column fields and every record counted, each block's rows add up to the same totals, so one All column
  // follows the last block. When records without a value are left out, the blocks differ, and each has its own.
  const sharedTotal = several && !choice.hideMissing;
  $('status').textContent += plural(counts.total, 'record') + ' from ' + plural(tables.length, 'dataset')
    + (counts.missing ? '; ' + plural(counts.missing, 'record') + ' without a value' + (several ? ' of ' + dimensionName(choice.rows) : '') + ' left out' : '')
    + counts.blocks.filter(block => block.missing).map(block => '; ' + whole.format(block.missing) + ' more without a value of '
      + dimensionName(block.field) + ' left out of its columns').join('') + '.';
  $('legend').innerHTML = choice.by ? groups.map(group => '<span><i class="sw" style="--c:' + groupColor(groups, group) + '"></i>'
    + esc(groupName(choice.by, group)) + ' <small>' + whole.format(counts.totals.groups.get(group) || 0) + '</small></span>').join('') : '';

  // Each group's squares shade by its count against the group's largest cell in any block, so a small group reads as
  // clearly as a large one and the blocks share one scale.
  // Records without a value are left out of that largest cell, since they would wash out every other shade.
  const largest = new Map(groups.map(group => [group, 0]));
  for (const block of counts.blocks) for (const row of counts.rows) for (const col of block.cols) {
    if (row === null || col === null) continue;
    for (const [group, datasets] of block.cells.get(cellKey(row, col)) || []) {
      largest.set(group, Math.max(largest.get(group), countOf(datasets)));
    }
  }
  // `of` holds each group's records in the block the squares are in, which a share is taken of.
  const squares = (byGroup, of, total = false) => groups.map(group => {
    const datasets = byGroup?.get(group);
    const n = countOf(datasets);
    const all = of.get(group) || 0;
    const text = share ? (all ? (n / all * 100 < 1 && n ? '<1' : Math.round(n / all * 100)) + '%' : '–') : whole.format(n);
    const where = datasets ? [...datasets].sort((a, b) => b[1] - a[1]).map(([name, k]) => name + ' ' + whole.format(k)).join(', ') : '';
    const tip = (choice.by ? groupName(choice.by, group) + ': ' : '') + plural(n, 'record') + (all ? ', ' + Math.round(n / all * 1000) / 10 + '% of ' + (choice.by ? groupName(choice.by, group) : 'all') : '')
      + (where ? '\n' + where : '');
    if (!n) return '<span class="g' + (total ? '' : ' zero') + '" title="' + esc(tip) + '">' + (share ? '0%' : '0') + '</span>';
    const strength = total ? 0 : Math.min(1, Math.sqrt(n / (largest.get(group) || n)));
    const alpha = Math.round((0.12 + 0.88 * strength) * 100);
    return '<span class="g' + (alpha > 55 ? ' dark' : '') + '" style="background:color-mix(in srgb,' + groupColor(groups, group) + ' ' + alpha + '%,transparent)" title="'
      + esc(tip) + '">' + text + '</span>';
  }).join('');
  const selected = state.selected;
  const same = (row, col, field) => selected && selected.row === row && selected.col === col && selected.field === field;
  // `block` is the block the cell is in, or the page's counts for the All column that several blocks share.
  const button = (byGroup, block, row, col, total = false) => {
    const field = block.field;
    const across = field === undefined ? ', All' : field ? ', ' + (several ? dimensionName(field) + ' ' : '') + cellName(col) : '';
    return '<button type="button" class="cell" data-cell="' + esc(JSON.stringify({row, col, field})) + '" aria-pressed="' + Boolean(same(row, col, field)) + '" aria-label="'
      + esc(cellName(row) + across + ': ' + groups.map(group => (choice.by ? groupName(choice.by, group) + ' ' : '') + countOf(byGroup?.get(group))).join(', ')) + '">'
      + squares(byGroup, block.totals.groups, total) + '</button>';
  };
  const valueHead = (col, i) => '<th class="' + (several && !i ? 'block-start' : '') + (col === null ? ' missing' : '') + '">' + esc(shownValue(col)) + '</th>';
  // Several column fields take two heading rows: each field over its values.
  const head = '<thead>' + (several
    ? '<tr class="fields"><th class="corner" rowspan="2">' + esc(dimensionName(choice.rows)) + ' ↓</th>'
      + counts.blocks.map(block => '<th class="field block-start" scope="colgroup" colspan="' + Math.max(1, block.cols.length + (sharedTotal ? 0 : 1)) + '">' + esc(dimensionName(block.field)) + ' →</th>').join('')
      + (sharedTotal ? '<th class="total" rowspan="2">All</th>' : '') + '</tr><tr class="values">'
      + counts.blocks.map(block => block.cols.map((col, i) => valueHead(col, i)).join('') + (sharedTotal ? '' : '<th class="total">All</th>')).join('') + '</tr>'
    : '<tr><th class="corner">' + esc(dimensionName(choice.rows)) + (hasCols ? ' ↓ · ' + esc(dimensionName(choice.cols[0])) + ' →' : '') + '</th>'
      + (hasCols ? counts.blocks[0].cols.map((col, i) => valueHead(col, i)).join('') + '<th class="total">All</th>' : '<th>Records</th>') + '</tr>')
    + '</thead>';
  const start = i => several && !i ? ' class="block-start"' : '';
  const body = counts.rows.map(row => '<tr><th' + (row === null ? ' class="missing"' : '') + '>' + esc(shownValue(row)) + '</th>'
    + counts.blocks.map(block => block.cols.map((col, i) => '<td' + start(i) + '>' + button(block.cells.get(cellKey(row, col)), block, row, col) + '</td>').join('')
      + (hasCols && !sharedTotal ? '<td class="total">' + button(block.totals.rows.get(row), block, row, undefined, true) + '</td>' : '')).join('')
    + (sharedTotal ? '<td class="total">' + button(counts.totals.rows.get(row), counts, row, undefined, true) + '</td>' : '') + '</tr>').join('');
  const foot = hasCols ? '<tr class="total"><th>All</th>' + counts.blocks.map(block => block.cols.map((col, i) => '<td' + start(i) + '>' + button(block.totals.cols.get(col), block, undefined, col, true) + '</td>').join('')
    + (sharedTotal ? '' : '<td class="total"></td>')).join('') + (sharedTotal ? '<td class="total"></td>' : '') + '</tr>' : '';
  // Redrawing replaces the cells, so a cell that had focus hands it to its replacement.
  const focused = $('matrix').contains(document.activeElement) ? /** @type {HTMLElement} */ (document.activeElement).dataset.cell : null;
  $('matrix').innerHTML = head + '<tbody>' + body + foot + '</tbody>';
  // The values' heading row sticks under the fields' row, whose height depends on how its names wrap.
  $('matrix').style.setProperty('--fields-row', ($('matrix').querySelector('tr.fields')?.offsetHeight || 0) + 'px');
  if (focused) $('matrix').querySelector('button[data-cell="' + CSS.escape(focused) + '"]')?.focus();
  $('matrix').querySelectorAll('button[data-cell]').forEach(cell => cell.onclick = () => {
    // A total leaves out the field it adds up over, so its row or column reads as undefined. So does the field of the
    // All column that several blocks share.
    const {row, col, field} = JSON.parse(cell.dataset.cell);
    // Another cell's records would contradict the new count, so its list closes until a dataset is selected again.
    if (!same(row, col, field)) $('count-records').hidden = true;
    state.selected = {row, col, field};
    render();
  });

  // Datasets that lack a field count all their records under (no value); say so, since that is not a gap in the data.
  const lacking = [choice.rows, ...choice.cols, choice.by].filter(dimension => fieldName(dimension) !== null)
    .flatMap(dimension => {
      const without = tables.filter(table => !Object.hasOwn(table.columns, fieldName(dimension)) || !table.columns[fieldName(dimension)]).map(table => table.name);
      return without.length ? ['<li>' + esc(without.join(', ')) + (without.length === 1 ? ' has' : ' have') + ' no ' + esc(dimensionName(dimension))
        + ', so ' + (without.length === 1 ? 'its' : 'their') + ' records count under ' + NO_VALUE + '.</li>'] : [];
    });
  // Chosen named split parts narrow only the datasets that have those splits; say which count in full.
  const narrowed = choice.splits.length ? tables.filter(table => splitKeeper(table, choice.splits)) : [];
  const inFull = choice.splits.length ? tables.filter(table => !splitKeeper(table, choice.splits)).map(table => table.name) : [];
  const splitNote = choice.splits.length ? ['<li>The chosen named splits keep only their records of ' + esc(narrowed.map(table => table.name).join(', '))
    + (inFull.length ? '; ' + esc(inFull.join(', ')) + (inFull.length === 1 ? ' has' : ' have') + ' none of those splits, so ' + (inFull.length === 1 ? 'it counts' : 'they count') + ' in full' : '') + '.</li>'] : [];
  $('notes').innerHTML = [...splitNote, ...lacking].join('');
  if (selected) showDetail(tables, choice, counts, selected);
  else {
    $('detail').classList.add('hidden');
    $('count-records').hidden = true;
  }
}

// The records behind one cell, by group and dataset; a dataset's count lists its records below.
/** @param {Table[]} tables @param {any} choice @param {any} counts @param {{row?: string|null, col?: string|null, field?: string}} cell */
function showDetail(tables, choice, counts, {row, col, field}) {
  const panel = $('detail');
  // The block the cell is in. The All column that several blocks share has none, and reads the page's own totals.
  const block = counts.blocks.find(item => item.field === field) ?? counts;
  const byGroup = row === undefined ? block.totals.cols.get(col) : col === undefined ? block.totals.rows.get(row) : block.cells.get(cellKey(row, col));
  const where = [row === undefined ? null : dimensionName(choice.rows) + ': ' + shownValue(row),
    col === undefined || !field ? null : dimensionName(field) + ': ' + shownValue(col)].filter(Boolean).join(' · ');
  const lines = counts.groups.map(group => {
    const datasets = byGroup?.get(group);
    const n = countOf(datasets);
    const of = block.totals.groups.get(group) || 0;
    const list = datasets ? [...datasets].sort((a, b) => b[1] - a[1]).map(([name, k]) => '<button type="button" class="link" data-dataset="' + esc(name)
      + '" data-group="' + esc(JSON.stringify(group)) + '">'
      + esc(name) + '</button> ' + whole.format(k)).join('') : '<span class="sub">No records</span>';
    return '<div class="detail-group"><div>' + (choice.by ? '<i class="sw" style="--c:' + groupColor(counts.groups, group) + '"></i> ' + esc(groupName(choice.by, group)) + ': ' : '')
      + '<b>' + whole.format(n) + '</b>' + (of ? ' <span class="sub">' + Math.round(n / of * 1000) / 10 + '% of ' + whole.format(of) + '</span>' : '')
      + '</div><div class="datasets">' + list + '</div></div>';
  }).join('');
  panel.innerHTML = '<h3>' + esc(where || 'All records') + (choice.labels.length ? ' · ' + (choice.labels.length === 1 ? 'label ' : 'labels ') + esc(choice.labels.join(', ')) : '')
    + (choice.splits.length ? ' · ' + esc(choice.splits.join(', ')) : '') + '</h3>'
    + '<p class="sub">Select a dataset to list its records here.</p>' + lines;
  panel.classList.remove('hidden');
  panel.querySelectorAll('button[data-dataset]').forEach(link => link.onclick = () => {
    const table = tables.find(item => item.name === link.dataset.dataset);
    // The dataset's records in the group whose list was selected; with nothing compared, the one group is ''.
    const group = JSON.parse(link.dataset.group);
    const {records, label, named, exact, labelExact} = recordFilter(table, {...choice, cols: field ?? ''}, row, col, group);
    const n = byGroup.get(group)?.get(table.name) || 0;
    // A (no value) label cell can't be listed on its own: the records API has no filter for a missing label.
    const unlabeledCell = [[choice.rows, row], [field, col], [choice.by, group]].some(([dimension, value]) => dimension === 'label' && value === null);
    const inexact = exact ? '' : !labelExact ? (unlabeledCell ? ' · every label, since the list can’t keep only records without a label'
      : ' · every label, since the list keeps one label at most')
      : ' · more records than the count, since the list can’t apply these named splits exactly';
    showCountRecords($('count-records'), {dataset: table.name, project: state.project, records, recordLabel: label, recordNamed: named},
      table.name + (where ? ' · ' + where : '') + (choice.by ? ' · ' + groupName(choice.by, group) : '') + inexact, n);
  });
}

$('project').onchange = () => {
  writeChoice({project: $('project').value, d: []}, true);
  state.selected = null;
  loadCatalog($('project').value).catch(error => notice(error.message));
};
addEventListener('popstate', () => { state.selected = null; loadCatalog().catch(error => notice(error.message)); });
loadCatalog().catch(error => notice('Cannot read the catalog: ' + error.message));
