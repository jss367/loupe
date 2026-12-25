// The dataset catalog page's logic that does not touch the page: formatting, reading counted stats,
// filtering, sorting, and the state of update checks. catalog.mjs and its modules draw the page with it, and the
// Node tests import it directly.
export const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c]);

export function size(bytes) {
  if (bytes == null) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes, unit = 0;
  while (value >= 1000 && unit < units.length - 1) { value /= 1000; unit++; }
  return (unit && value < 100 ? value.toFixed(1) : Math.round(value)) + ' ' + units[unit];
}
export const shortRevision = revision => revision ? revision.startsWith('sha256:') ? revision.slice(0, 19) : revision.slice(0, 12) : '';
export const hfRepo = location => location.replace(/^hf:\/\/datasets\//, '');
export const compact = new Intl.NumberFormat('en', {notation: 'compact', maximumFractionDigits: 1});
export const whole = new Intl.NumberFormat('en');
export const tenth = new Intl.NumberFormat('en', {maximumFractionDigits: 1});
export const range = (spread, format = whole.format) => format(spread.min) + '–' + format(spread.max) + ', avg ' + format(spread.mean);
export const finite = value => Number.isFinite(value) ? value : null;
export const readable = stats => stats && typeof stats === 'object' && typeof stats.examples === 'number';
// A value from a dataset's stats, or null when it has none.
export const stat = (entry, read) => entry.kind !== 'link' && readable(entry.stats) ? read(entry.stats) ?? null : null;
const sameManifest = entry => ['file', 'archive', 'log_column', 'uuid_column'].every(key => entry.stats?.inspect_manifest?.[key] === entry.inspect_manifest?.[key]);
const sameColumns = entry => ['prompt', 'response', 'label', 'id'].every(key => (entry.stats?.columns?.[key] ?? null) === (entry.columns?.[key] ?? null));
// countedRows: the stats describe the rows as the entry selects them now. counted adds that the named-split checks
// they recorded cover the card's splits and map files as they are now, which the server reports.
export const countedRows = entry => entry.stats && entry.stats.revision === entry.revision && (entry.stats.split ?? null) === (entry.split ?? null) && sameColumns(entry) && sameManifest(entry) && entry.stats_drop_matches !== false
  && entry.stats_fields_match !== false;
export const counted = entry => countedRows(entry) && entry.stats_named_splits_match !== false;
// What stale stats describe, to follow "Counted" and "These stats describe".
export const staleness = entry => entry.stats.revision !== entry.revision ? ['at another version', 'another version of this dataset']
  : !sameManifest(entry) ? ['with another Inspect manifest', 'another Inspect manifest selection']
  : !sameColumns(entry) ? ['at another column mapping', 'another column mapping of this dataset']
  : entry.stats_drop_matches === false ? ['with other drop rules', 'this dataset with other drop rules']
  : entry.stats_fields_match === false ? ['with other added fields', 'this dataset with other added fields']
  : (entry.stats.split ?? null) === (entry.split ?? null) && entry.stats_named_splits_match === false
    ? ['with other named splits', 'this dataset checked against other named splits or map files']
  : ['at another split', 'another split of this dataset'];
// Drop rules as text: a row is left out when it matches every field of one rule.
const dropValue = value => typeof value === 'string' ? value : JSON.stringify(value);
export const dropText = rules => (Array.isArray(rules) ? rules : []).map(rule => Object.entries(rule || {}).map(([field, values]) =>
  field + (Array.isArray(values) ? ' in (' + values.map(dropValue).join(', ') + ')' : ' = ' + dropValue(values))).join(' and ')).join('; ');
export const leftOut = stats => finite(stats.dropped) == null ? '' : whole.format(stats.dropped) + ' row' + (stats.dropped === 1 ? '' : 's') + ' left out by drop rules';
export const tally = counts => Object.entries(counts || {}).map(([name, n]) => name + ' ' + whole.format(n)).join(' · ');
export const share = (n, total) => total ? n / total * 100 : 0;
export const percent = value => value === 0 ? '0%' : value < 1 ? '<1%' : Math.round(value) + '%';

// The marks under a column's numbers share one axis, so the rows compare at a glance. The axis is logarithmic,
// since these measures span orders of magnitude from one dataset to the next.
const level = value => Math.log2(1 + Math.max(0, value));
// Where a value falls on an axis through values, as a percentage. A bar's axis starts at zero.
export function logAxis(values, fromZero = false) {
  const found = values.length ? {low: fromZero ? 0 : level(Math.min(...values)), high: level(Math.max(...values))} : null;
  return value => (!found ? 0 : found.high > found.low ? Math.max(0, Math.min(1, (level(value) - found.low) / (found.high - found.low))) * 100
    : fromZero ? 100 : 50).toFixed(1);
}

// Every counted dataset charted together colors each dataset by its slot.
export const COLORS = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'];
// Label shares as a split bar. The positive label of a pair is drawn last, in the accent color: the one the
// dataset declared when it was counted, or else the second in sorted order. A lone label is accented only when declared.
export function labelShares(stats) {
  const all = Object.entries(stats.labels || {}).filter(([, n]) => Number.isFinite(n) && n > 0);
  const named = all.filter(([name]) => name !== 'unlabeled'), positive = stats.positive_label;
  if (!named.length) return null;
  if (named.length === 2) named.sort(([a], [b]) => Number(a === positive) - Number(b === positive) || (a < b ? -1 : a > b ? 1 : 0));
  const total = all.reduce((sum, [, n]) => sum + n, 0), pair = named.length <= 2;
  const color = (name, i) => !pair ? COLORS[i] || 'var(--muted)' : (named.length === 2 ? i === 1 : name === positive) ? 'var(--accent)' : 'var(--muted);opacity:.4';
  return [...named.map(([name, n], i) => ({name, n, share: share(n, total), color: color(name, i)})),
    ...all.filter(([name]) => name === 'unlabeled').map(([name, n]) => ({name, n, share: share(n, total), color: 'var(--line)'}))];
}

// Datasets whose counts all match are most likely the same conversations under two names. A count without tokens says too little to tell.
const sortedEntries = value => value == null ? null : Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
export const countPrint = entry => stat(entry, stats => stats.messages && stats.tokens ? JSON.stringify([
  stats.examples, stats.messages, stats.tokens, stats.tool_calls, stats.tool_calls_per_conversation,
  sortedEntries(stats.labels), sortedEntries(stats.splits)]) : null);
// The names of the datasets that share each count print.
export function twinIndex(datasets) {
  const twins = new Map();
  for (const other of datasets) if (countPrint(other)) twins.set(countPrint(other), [...(twins.get(countPrint(other)) || []), other.name]);
  return twins;
}

// The fields Loupe keeps for a dataset: the catalog file's documented keys, then what the server adds to each entry it lists.
// Every other field of the file gets its own column and filter terms.
export const OWN_FIELDS = new Set(['name', 'location', 'revision', 'split', 'drop', 'fields', 'columns', 'card', 'inspect_manifest', 'description', 'notes',
  'parents', 'transform', 'produced_by', 'used_by', 'files', 'bytes', 'pinned', 'stats', 'check',
  'kind', 'stats_drop_matches', 'stats_fields_match', 'stats_named_splits_match', 'named_splits', 'card_info']);
export const fieldsOf = datasets => [...new Set(datasets.flatMap(entry => Object.keys(entry)))].filter(key => !OWN_FIELDS.has(key));
// The plain values of a field the file holds for a dataset: one, or each of a list. A mapping has none.
export const valuesOf = value => (Array.isArray(value) ? value : [value]).filter(item => item != null && item !== '' && typeof item !== 'object');
// The filter box takes field:value terms for those fields, which a click on a value writes; the rest of it is text to find.
// Keys and values can be JSON strings, including escapes. A term for a field this catalog lacks is text, as the colon in a URL is.
export function parseFilter(value, fields) {
  const terms = [];
  const text = value.replace(/(^|\s)("(?:\\.|[^"\\])*"|[^\s:"]+):("(?:\\.|[^"\\])*"|[^\s"]+)(?=\s|$)/g, (all, lead, key, value) => {
    try {
      if (key.startsWith('"')) key = JSON.parse(key);
      if (value.startsWith('"')) value = JSON.parse(value);
    } catch { return all; }
    const field = fields.includes(key) ? key : fields.find(name => name.toLowerCase() === key.toLowerCase());
    if (field === undefined) return all;
    terms.push([field, value]);
    return lead;
  });
  return {fields, terms, text: text.trim()};
}
export const sameTerm = (a, b) => a[0] === b[0] && a[1].toLowerCase() === b[1].toLowerCase();
// The filter box's text after a click on a field's value, which adds its term or takes it away.
export function toggleTerm({terms, text}, term) {
  const next = terms.some(other => sameTerm(other, term)) ? terms.filter(other => !sameTerm(other, term)) : [...terms, term];
  const encoded = (part, key = false) => (key ? /^[^\s:"\\]+$/ : /^[^\s"\\]+$/).test(part) ? part : JSON.stringify(part);
  return [text, ...next.map(([field, held]) => encoded(field, true) + ':' + encoded(held))].filter(Boolean).join(' ');
}
// Whether a parsed filter keeps a dataset. With except, that field's terms are left out, which is how its own values are counted.
export function datasetFilter({fields, terms, text}) {
  const query = text.toLowerCase();
  // Terms for one field widen each other and terms for different fields narrow: role:test role:validation family:Gloom
  // finds the Gloom datasets that have either role.
  const wanted = new Map();
  for (const [field, value] of terms) wanted.set(field, [...(wanted.get(field) || []), value.toLowerCase()]);
  return (entry, except) => [...wanted].every(([field, values]) => field === except || valuesOf(entry[field]).some(item => values.includes(String(item).toLowerCase()))) &&
    (!query || [entry.name, entry.location, entry.description, entry.notes, entry.transform, entry.produced_by, ...(entry.parents || []), ...(entry.used_by || []),
      ...fields.flatMap(field => valuesOf(entry[field]).map(String))].some(held => typeof held === 'string' && held.toLowerCase().includes(query)));
}
// A field's values in the Filters menu, sorted, each with a count of the datasets the rest of the filter keeps.
// Values that differ only in case are one tag, as they are one term.
export function facetValues(datasets, field, passes) {
  const values = new Map();
  for (const entry of datasets) {
    const kept = passes(entry, field), seen = new Set();
    for (const item of valuesOf(entry[field]).map(String)) {
      const key = item.toLowerCase();
      if (!values.has(key)) values.set(key, {label: item, count: 0});
      if (kept && !seen.has(key)) values.get(key).count++;
      seen.add(key);
    }
  }
  return [...values.values()].sort((a, b) => a.label.localeCompare(b.label, undefined, {numeric: true, sensitivity: 'base'}));
}

// The column layout this browser remembered, keeping only the parts that are well formed.
export function readLayout(stored) {
  const layout = {};
  if (Array.isArray(stored?.columns) && stored.columns.every(id => typeof id === 'string')) layout.columns = [...new Set(stored.columns)];
  if (stored?.widths && typeof stored.widths === 'object') layout.widths = Object.fromEntries(
    Object.entries(stored.widths).filter(([, width]) => Number.isFinite(width) && width >= 64 && width <= 2000));
  if (typeof stored?.sort?.column === 'string') layout.sort = {column: stored.sort.column, descending: Boolean(stored.sort.descending)};
  if (typeof stored?.group === 'string') layout.group = stored.group;
  return layout;
}
// Rows in a column's order. Datasets without a value come last either way, and ties keep the catalog's order.
export function sortRows(entries, column, descending) {
  const blank = value => value == null || value === '' || Number.isNaN(value);
  const compare = (a, b) => typeof a === 'number' && typeof b === 'number' ? a - b
    : String(a).localeCompare(String(b), undefined, {numeric: true, sensitivity: 'base'});
  return entries.map(entry => [column.sort(entry), entry])
    .sort(([a], [b]) => blank(a) || blank(b) ? Number(blank(a)) - Number(blank(b)) : compare(a, b) * (descending ? -1 : 1)).map(([, entry]) => entry);
}
// A header sorts ascending, then descending, then returns the rows to the catalog's order.
export function nextSort(sort, id) {
  const current = sort?.column === id ? sort : null;
  return !current ? {column: id, descending: false} : current.descending ? null : {column: id, descending: true};
}

// Histogram buckets match the server's: each count to 4, then two per doubling, so any two datasets line up.
export function bucketEdges(top) {
  const edges = [0, 1, 2, 3, 4];
  while (edges[edges.length - 1] <= top) edges.push(edges[edges.length - 2] * 2);
  return edges;
}
// A stored histogram as counts by lower edge, or null when it is missing or malformed (the file is hand-editable).
// Its edges must be a run of the shared edges, so its buckets line up with every other histogram's.
export function readHistogram(measure) {
  const found = measure?.histogram, edges = found?.edges, counts = found?.counts;
  if (!Array.isArray(edges) || !Array.isArray(counts) || edges.length !== counts.length + 1 || !counts.length ||
      !edges.every(Number.isSafeInteger) || !counts.every(n => Number.isSafeInteger(n) && n >= 0)) return null;
  const shared = bucketEdges(edges.at(-1)), start = shared.indexOf(edges[0]);
  if (start < 0 || edges.some((edge, i) => shared[start + i] !== edge)) return null;
  return {counts: new Map(counts.map((n, i) => [edges[i], n])), top: edges.at(-1), total: counts.reduce((a, b) => a + b, 0)};
}
function mergeHistograms(found) {
  if (!found.length || !found.every(Boolean)) return null;
  const counts = new Map();
  for (const histogram of found) for (const [edge, n] of histogram.counts) counts.set(edge, (counts.get(edge) || 0) + n);
  return {counts, top: Math.max(...found.map(h => h.top)), total: found.reduce((a, h) => a + h.total, 0)};
}
const addCounts = list => list.reduce((total, counts) => {
  for (const [name, n] of Object.entries(counts || {})) total[name] = (total[name] || 0) + n;
  return total;
}, {});
// Several datasets' stats added together, weighting means by examples; a measure missing from any parent is left out.
export function combine(list) {
  const examples = list.reduce((a, s) => a + s.examples, 0);
  const measure = key => list.every(s => s[key] && Number.isFinite(s[key].mean)) ? {
    mean: list.reduce((a, s) => a + s[key].mean * s.examples, 0) / examples,
    histogram: mergeHistograms(list.map(s => readHistogram(s[key]))),
    total: list.every(s => Number.isFinite(s[key].total)) ? list.reduce((a, s) => a + s[key].total, 0) : null,
  } : null;
  return {examples, labels: addCounts(list.map(s => s.labels)), splits: addCounts(list.map(s => s.splits)),
    messages: measure('messages'), tokens: measure('tokens'), perCall: measure('tool_calls_per_conversation'),
    tool_calls: list.every(s => Number.isFinite(s.tool_calls)) ? list.reduce((a, s) => a + s.tool_calls, 0) : null};
}
export function difference(value, before, base, format = whole.format) {
  if (!base || before == null || value == null) return '';
  const diff = value - before;
  if (Math.abs(diff) < 0.05) return 'same as ' + base;
  return (diff > 0 ? '+' : '−') + format(Math.abs(diff)) + (before ? ' (' + (diff > 0 ? '+' : '−') + tenth.format(Math.abs(diff / before * 100)) + '%)' : '') + ' vs ' + base;
}

// What a dataset's update checks say. pending is a check running or failed in this page, stored is one this browser saved,
// and the catalog file may hold another; the newest of the last two counts.
export function checkStatus(entry, pending, stored) {
  if (entry.kind === 'link') return {kind: 'idle', text: 'Listed as a link'};
  const unchecked = {kind: 'idle', text: 'Updates not checked',
    note: entry.revision ? 'Your pinned version is ready to use.' : 'No version pinned yet.'};
  const persisted = entry.check;
  const valid = check => check && check.location === entry.location && (check.revision ?? null) === (entry.revision ?? null);
  const latest = valid(persisted) && (!stored || Date.parse(persisted.checked) >= Date.parse(stored.checked)) ? persisted : stored;
  const check = pending || latest;
  if (!check) return unchecked;
  if (check.checking) return {kind: 'idle', text: 'Checking for updates…'};
  if (check.error) return {kind: 'error', text: 'Update check failed', note: check.error};
  // A check describes the location when it ran; a later edit can change what the entry pins.
  if (check.location !== entry.location || (check.revision ?? null) !== (entry.revision ?? null)) return unchecked;
  if (!entry.revision) return {kind: 'drift', text: 'No version pinned', pin: true, checked: check.checked};
  if (check.pinned === check.latest) return {kind: 'ok', text: 'Up to date', checked: check.checked};
  return {kind: 'drift', pin: true, text: 'Newer version available', checked: check.checked,
    note: entry.kind === 'hf' ? 'main is now at ' + shortRevision(check.latest)
      : entry.kind === 'github' ? 'Data files changed in commit ' + shortRevision(check.latest)
      : 'Contents changed since pinned (now ' + [check.files + ' file' + (check.files === 1 ? '' : 's'), size(check.bytes)].join(', ') + ')'};
}

// Stats that describe the pinned version and split and chart every measure a count records are complete:
// counting again would load the whole dataset only to write the same stats. The server applies the same rule
// and skips the load. Tokens are checked only when present, since a count without a tokenizer omits them.
export const complete = entry => {
  if (!entry.revision || !readable(entry.stats) || !counted(entry)) return false;
  const {messages, tool_calls_per_conversation: perCall, tokens} = entry.stats;
  return Boolean(readHistogram(messages) && readHistogram(perCall)) && (tokens == null || Boolean(readHistogram(tokens)));
};
export const countable = entry => entry.kind !== 'link' && !complete(entry);
export const chartable = entry => entry.kind !== 'link' && complete(entry);
export const perConversation = stats => stats.tool_calls_per_conversation?.mean ?? (Number.isFinite(stats.tool_calls) ? stats.tool_calls / stats.examples : null);

// A dataset's default name is the last part of its location, or a Hugging Face
// dataset's name, as the server reads it (hf.parse_dataset), whatever revision the URL names.
export function nameFrom(location) {
  const hf = location.match(/^(?:hf:\/\/|https?:\/\/(?:www\.)?huggingface\.co\/)datasets\/([^?#]*)/i);
  if (hf) {
    const name = hf[1].split('/').filter(Boolean)[1];
    if (name) {
      // Decoded before the revision is cut off, so an encoded @ (%40) also marks one.
      let decoded = name;
      try { decoded = decodeURIComponent(name); } catch { /* A malformed escape keeps the name as written. */ }
      return decoded.split('@')[0];
    }
  }
  return location.split(/[?#]/)[0].split(/[/\\]/).filter(Boolean).pop() || '';
}

// The summary above the table, of the datasets the filter keeps: how many there are, their examples, the share of
// the positive label among the datasets that declared one when they were counted, how many are counted at their
// pinned version, and the fields their cards describe. A card that several datasets name counts once, by the hash
// the server read it with, however the catalog spells its path.
export function catalogSummary(datasets) {
  const withStats = datasets.filter(entry => stat(entry, stats => stats.examples) != null);
  const declared = withStats.filter(entry => typeof entry.stats.positive_label === 'string');
  const positives = declared.reduce((sum, entry) => sum + (finite(entry.stats.labels?.[entry.stats.positive_label]) ?? 0), 0);
  const cards = new Map();
  for (const entry of datasets) {
    if (typeof entry.card === 'string' && Array.isArray(entry.card_info?.axes)) cards.set(entry.card_info.sha256 ?? entry.card, entry.card_info.axes);
  }
  return {datasets: datasets.length, examples: withStats.reduce((sum, entry) => sum + entry.stats.examples, 0), withStats: withStats.length,
    counted: datasets.filter(entry => entry.kind !== 'link' && readable(entry.stats) && counted(entry)).length,
    countable: datasets.filter(entry => entry.kind !== 'link').length,
    positive: declared.length ? {n: positives, of: declared.reduce((sum, entry) => sum + entry.stats.examples, 0), datasets: declared.length,
      labels: [...new Set(declared.map(entry => entry.stats.positive_label))]} : null,
    cards: cards.size, axes: [...cards.values()].flat()};
}

// The catalog's field_definitions describe the values of a dataset field, such as role. What a value means is a
// line of text, or a mapping from headings of the file's own, such as used_for, to text. A heading reads with its
// underscores as spaces.
export const headingOf = key => { const text = String(key).replace(/_/g, ' '); return text.charAt(0).toUpperCase() + text.slice(1); };
// Match values as filter terms do, preferring an exact match when the file defines both spellings.
export function definitionKey(definition, value) {
  if (value == null) return;
  const values = definition?.values || {}, key = String(value);
  return Object.hasOwn(values, key) ? key : Object.keys(values).find(other => other.toLowerCase() === key.toLowerCase());
}
