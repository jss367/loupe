// The records behind one recorded count, listed below the overview diagram so the reader stays on the page.
import {safeHref} from './overview-flow.mjs';

// Trajectories filters that the records API applies itself. A link with any other filter
// (saved, review, judge, message counts) can still be opened, but its records are not listed here.
const SERVER_FILTERS = new Set(['q', 'regex', 'label', 'split', 'dataset', 'examples', 'field', 'value']);
const LIST_LIMIT = 200;
// The most records requests in flight at once after the first.
const REQUESTS_AT_ONCE = 6;
// The most values of one field a records request carries, and the most characters a field's values take once
// encoded: 8,000, or an equal share of 48,000 among the fields, so the whole query stays well inside the server's
// limit on a request line (64 KiB).
export const VALUES_PER_REQUEST = 100;
const CHARACTERS_PER_FIELD = 8000, CHARACTERS_PER_REQUEST = 48000;
const encodedLength = (field, value) => new URLSearchParams({field, value}).toString().length + 1;

// A field's values in parts, each within both limits. A value longer than the character limit is a part of its own.
function parts(field, values, budget) {
  const out = [];
  let part = [], size = 0;
  for (const value of values) {
    const length = encodedLength(field, value);
    if (part.length && (part.length === VALUES_PER_REQUEST || size + length > budget)) {
      out.push(part);
      part = [];
      size = 0;
    }
    part.push(value);
    size += length;
  }
  if (part.length) out.push(part);
  return out;
}

// A field value as the reader's field filter writes it (fieldValue in record-groups.mjs).
export const fieldText = value => value === null || value === undefined ? '' : String(value);

// What to list for a count: {id} for one record, {params} for a records query, or null when Loupe can't list it.
// A count's `records` names field values directly, and its `dataset` names the catalog dataset that holds them;
// without a dataset, the records come from the dataset open in Trajectories. Otherwise a Trajectories address
// in its url is read as the query.
export function recordQuery(transfer, base = location.href) {
  if (typeof transfer.dataset === 'string' && transfer.dataset || transfer.records && typeof transfer.records === 'object') {
    const params = new URLSearchParams();
    // A list of values selects records with any one of them.
    for (const [field, wanted] of Object.entries(transfer.records || {})) {
      for (const value of Array.isArray(wanted) ? wanted : [wanted]) {
        params.append('field', field);
        params.append('value', fieldText(value));
      }
    }
    // recordLabel keeps only the records with that dataset label, as the reader's label filter does. (A count's own
    // `label` names the count, so it filters nothing.)
    if (typeof transfer.recordLabel === 'string' && transfer.recordLabel) params.set('label', transfer.recordLabel);
    // recordNamed keeps only the records in that named split, HANDLE:PART or HANDLE, as the reader's Named split filter does.
    if (typeof transfer.recordNamed === 'string' && transfer.recordNamed) params.set('named', transfer.recordNamed);
    if (!transfer.dataset) return {params};
    const where = new URLSearchParams({name: transfer.dataset});
    if (transfer.project) where.set('project', transfer.project);
    return {params, catalog: where};
  }
  const href = safeHref(transfer.url);
  if (!href) return null;
  const url = new URL(href, base);
  if (url.origin !== new URL(base).origin || !['/', '/index.html'].includes(url.pathname)) return null;
  if (url.hash.length > 1 && !url.search) {
    const match = url.hash.slice(1).match(/^(.*?)(?:\/m\d+)?$/);
    try { return {id: decodeURIComponent(match[1])}; } catch { return null; }
  }
  if (![...url.searchParams.keys()].every(key => SERVER_FILTERS.has(key))) return null;
  // Without an explicit value the reader selects the first option from its dataset.
  const fields = url.searchParams.getAll('field'), values = url.searchParams.getAll('value');
  if (fields.some((field, index) => field && index >= values.length)) return null;
  const params = new URLSearchParams();
  for (const key of SERVER_FILTERS) {
    if (key !== 'field' && key !== 'value' && url.searchParams.has(key)) params.set(key, url.searchParams.get(key));
  }
  // The link may repeat field and value to filter on several fields, and the records panel keeps every pair.
  fields.forEach((field, index) => {
    if (field) { params.append('field', field); params.append('value', values[index]); }
  });
  return {params};
}

// A records query split into several, each within the limits above for any one field filter. A
// record must match every field and any one of a field's values, so each request takes one part of every long
// field, and together the requests cover every combination of parts.
export function splitQuery(query) {
  const others = [], byField = new Map();
  const entries = [...(query.params || [])];
  for (let i = 0; i < entries.length; i++) {
    const [key, value] = entries[i];
    if (key === 'field' && entries[i + 1]?.[0] === 'value') {
      if (!byField.has(value)) byField.set(value, []);
      byField.get(value).push(entries[++i][1]);
    } else others.push([key, value]);
  }
  const budget = Math.min(CHARACTERS_PER_FIELD, Math.floor(CHARACTERS_PER_REQUEST / Math.max(1, byField.size)));
  const split = new Map([...byField].map(([field, values]) => [field, parts(field, values, budget)]));
  if ([...split.values()].every(fieldParts => fieldParts.length <= 1)) return [query];
  let combos = [[]];
  for (const [field, fieldParts] of split) {
    combos = combos.flatMap(combo => fieldParts.map(part => [...combo, [field, part]]));
  }
  return combos.map(combo => {
    const params = new URLSearchParams(others);
    for (const [field, values] of combo) for (const value of values) {
      params.append('field', field);
      params.append('value', value);
    }
    return {...query, params};
  });
}

async function getJSON(path) {
  const response = await fetch(path);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Loupe could not read these records (' + response.status + ').');
  return data;
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(part => typeof part === 'string' ? part
    : typeof part?.text === 'string' ? part.text : JSON.stringify(part, null, 2)).join('\n');
  return content === undefined || content === null ? '' : JSON.stringify(content, null, 2);
}

// Walk the server's display projection in transcript order, including nested tool results.
function messageLines(message) {
  const callText = call => 'Tool call: ' + (call.name || call.function?.name || 'tool') + ' '
    + contentText(call.args ?? call.function?.arguments ?? call.arguments ?? '');
  if (!message.content_parts) return [contentText(message.content), ...(message.tool_calls || []).map(callText)];
  return message.content_parts.flatMap(part => {
    if (part.kind === 'call') return callText(message.tool_calls[part.index]);
    if (part.kind === 'result') {
      const result = message.tool_results[part.index];
      return [result.is_error ? 'Tool error' : 'Tool result', ...messageLines(result)];
    }
    if (part.kind === 'image') return part.alt ? 'Image: ' + part.alt : 'Image';
    return contentText(part.content);
  });
}

// One record's messages as plain text, with each tool call named.
function renderMessages(body, payload) {
  const messages = payload.display_messages || payload.trajectory?.messages || [];
  const list = element('ol', undefined, 'count-messages');
  for (const message of messages) {
    const item = element('li');
    item.append(element('strong', String(message.role || 'message')));
    for (const line of messageLines(message)) {
      if (line) item.append(element('pre', line));
    }
    list.append(item);
  }
  body.replaceChildren(messages.length ? list : element('p', 'This record has no messages.'));
}

// Where a query's records and each single record are read: the open dataset, or a named catalog dataset.
function recordsPath(query, id) {
  const path = (query.catalog ? '/api/catalog/records' : '/api/records') + (id === undefined ? '' : '/' + encodeURIComponent(id));
  const params = new URLSearchParams(query.catalog);
  if (id === undefined) for (const [key, value] of query.params || []) params.append(key, value);
  return path + (params.size ? '?' + params : '');
}

// A record already read in full passes its payload, so expanding it reads nothing more.
function recordItem(summary, query, payload) {
  const item = element('details');
  const head = element('summary', summary.title || summary.source_id || summary.id);
  item.append(head);
  const body = element('div', 'Loading the record…');
  // A catalog dataset isn't the one Trajectories shows, so its records open from the panel's catalog link instead.
  if (!query.catalog) {
    const open = element('a', 'Open in Trajectories');
    open.href = '/#' + encodeURIComponent(summary.id);
    item.append(open);
  }
  item.append(body);
  let loaded = false;
  item.addEventListener('toggle', async () => {
    if (!item.open || loaded) return;
    loaded = true;
    try { renderMessages(body, payload ?? await getJSON(recordsPath(query, summary.id))); }
    catch (error) { loaded = false; body.textContent = error.message; }
  });
  return item;
}

// Fill the panel with one count's records. The returned promise settles when the list is drawn.
export async function showCountRecords(panel, transfer, description, count) {
  panel.hidden = false;
  const close = element('button', 'Close', 'work-button');
  close.type = 'button';
  close.onclick = () => { panel.hidden = true; panel.replaceChildren(); };
  const heading = element('h3', description);
  heading.tabIndex = -1;
  const bar = element('div', undefined, 'bar');
  bar.append(heading, close);
  const note = element('p');
  const list = element('div', undefined, 'count-list');
  panel.replaceChildren(bar, note, list);
  const href = safeHref(transfer.url);
  if (href) {
    const out = element('a', 'Open these records');
    out.href = href;
    const external = new URL(href).origin !== location.origin;
    if (external) { out.target = '_blank'; out.rel = 'noopener'; }
    panel.insertBefore(element('p', undefined, 'count-out'), note).append(out, external ? ' (opens in a new tab)' : '');
  }
  heading.focus({preventScroll: true});
  panel.scrollIntoView?.({block: 'nearest'});
  const query = recordQuery(transfer);
  if (query?.catalog) {
    const row = element('a', 'Open ' + transfer.dataset + ' in the catalog');
    row.href = '/catalog?' + new URLSearchParams({dataset: transfer.dataset, ...(transfer.project ? {project: transfer.project} : {})});
    panel.insertBefore(element('p', undefined, 'count-out'), note).append(row);
  }
  if (!query) {
    note.textContent = href ? 'Loupe can\'t list these records here. Use the link to open them.' : 'This count names no records.';
    return;
  }
  note.textContent = 'Loading records…';
  try {
    let records, title, payload;
    if (query.id !== undefined) {
      payload = await getJSON(recordsPath(query, query.id));
      records = [payload];
    } else {
      if (query.catalog) note.textContent = 'Loading ' + transfer.dataset + '…';
      // The first request alone, so a catalog dataset is read once before the later requests reuse it; the rest
      // then run a few at a time, since a query split many ways would take too long one request after another.
      const parts = splitQuery(query);
      const pages = [await getJSON(recordsPath(parts[0]))];
      // After one request fails the others take no new parts, since the records can no longer be listed.
      let next = 1, failed = false;
      const worker = async () => {
        while (!failed && next < parts.length) {
          const i = next++;
          try { pages[i] = await getJSON(recordsPath(parts[i])); }
          catch (error) { failed = true; throw error; }
        }
      };
      await Promise.all(Array.from({length: Math.min(REQUESTS_AT_ONCE, parts.length - 1)}, worker));
      const seen = new Set();
      records = [];
      for (const page of pages) {
        title ??= page.title;
        for (const record of page.records || []) if (!seen.has(record.id)) { seen.add(record.id); records.push(record); }
      }
    }
    const found = records.length === 1 ? '1 record matches' : records.length.toLocaleString() + ' records match';
    const where = query.catalog ? ' in ' + transfer.dataset : ' in the open dataset' + (title ? ', ' + title : '');
    const differs = count === null || records.length === count ? ''
      : query.catalog ? ' The count says ' + count.toLocaleString() + '.'
      : ' The count says ' + count.toLocaleString() + ', so the open dataset may not be the one this count describes.';
    note.textContent = found + where + '.' + differs;
    let shown = 0;
    const more = element('button', 'Show more records', 'work-button');
    more.type = 'button';
    function appendPage() {
      const page = records.slice(shown, shown + LIST_LIMIT).map(record => recordItem(record, query, payload));
      list.append(...page);
      if (shown) page[0].querySelector('summary').focus();
      shown += page.length;
      more.hidden = shown === records.length;
    }
    more.onclick = appendPage;
    list.after(more);
    appendPage();
  } catch (error) {
    note.textContent = error.message;
  }
}
