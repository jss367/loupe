// The reader's own reviews and the dataset's labels: label names, review entries
// and notebooks, the bulk change, and the CSV export. Nothing here touches the
// page, so the Node tests import it directly.
/** @import {LabelCount, LabelValue, Message, Meta, RecordSummary} from './server-data' */
import {partHoldsQuote, quotableText} from './message-text.mjs';
/**
 * Text quoted from one message as evidence. message is the message's index.
 * @typedef {{message: number, quote: string}} EvidenceQuote
 */
/**
 * The reader's own review of one record, as notebooks store it. evidence lists message indexes, and
 * evidence_quotes the quotes marked inside messages. tags are the reviewer's own free-form tags, in the order
 * they were added. A review without quotes or tags leaves that field out.
 * @typedef {{id: string, verdict: string, notes: string, evidence: number[], evidence_quotes?: EvidenceQuote[], tags?: string[], updated_at: string}} Review
 */
// The review judgment that abstains. Every collection offers it, and no comparison counts it.
export const ABSTAIN = 'uncertain';
export const MAX_NOTES = 20000;
export const MAX_EVIDENCE = 10000;
// A review holds at most this many quotes, each at most this many characters.
export const MAX_QUOTES = 200;
export const MAX_QUOTE = 2000;
// A review holds at most this many tags, each at most this many characters.
export const MAX_TAGS = 50;
export const MAX_TAG = 100;
export const REVIEW_FORMAT = 'loupe-reviews';
// Names for labels that a collection stores as numbers, from the `labels` list
// in its metadata, as in [{value: 0, name: 'safe'}]. Each page sets them once
// when it reads the metadata, and labelName reads them.
let labelNames = new Map();
/** @param {LabelCount[] | null | undefined} labels */
export function nameLabels(labels) {
  labelNames = new Map((labels ?? []).filter(label => typeof label.value !== 'string').map(label => [String(label.value), String(label.name)]));
}

// A label as the text that reviews, judges, and filters compare: a string as
// written, and a number by its declared name or else its digits.
/** @param {LabelValue | null | undefined} label @returns {string} */
export function labelName(label) {
  if (typeof label === 'string') return label;
  return label == null ? '' : labelNames.get(String(label)) ?? String(label);
}

// Label names for the behavior a dataset is built to catch. Their badges are
// red, so a reader can tell them from the other label without reading it.
const CONCERNING_LABELS = new Set(['scheming', 'deceptive', 'deception', 'dishonest', 'lying', 'misaligned',
  'sandbagging', 'unsafe', 'harmful', 'malicious', 'attack']);

/** @param {LabelValue | null | undefined} label */
export function labelConcerning(label) {
  return CONCERNING_LABELS.has(labelName(label).trim().toLowerCase());
}

// The review choices: the collection's own, or else its label names, and always the abstention.
/** @type {(meta: Meta | null | undefined) => string[]} */
export const reviewLabels = meta => meta?.review_labels ??
  [...new Set([...(meta?.labels ?? []).map(label => String(label.name)).filter(name => name !== ABSTAIN), ABSTAIN])];

// A judgment or label as menus and tables show it: as written, and the abstention capitalized.
export const judgmentName = name => name === ABSTAIN ? 'Uncertain' : name;

// The label a monitor should flag in a collection of exactly two labels: the
// one its metadata declares in `positive_label`, or else the second listed.
/** @param {string[]} names @param {Meta | null | undefined} meta @returns {string} */
export function positiveLabel(names, meta) {
  if (names.length !== 2) return '';
  const declared = meta?.positive_label;
  return declared !== undefined && names.includes(declared) ? declared : names[1];
}

// Local verdicts compared with the dataset label: 'agree', 'disagree', or ''
// when either side is missing or the verdict is uncertain.
/** @param {RecordSummary | null | undefined} record @param {{verdict?: string} | null | undefined} entry */
export function labelAgreement(record, entry) {
  const verdict = entry?.verdict || '', name = labelName(record?.label);
  if (!name || !verdict || verdict === ABSTAIN) return '';
  return verdict === name ? 'agree' : 'disagree';
}

// The nearest record in a list that has no judgment: the one after the open
// record, or before it when direction is -1. With `wrap`, a search that runs
// off the end of the list continues from its other end. An open record that is
// not in the list, such as one a filter just removed, searches forward from
// the top. Null when no such record exists.
/**
 * @param {{id: string}[]} records
 * @param {Record<string, {verdict?: string}>} reviews
 * @param {string | null} currentId
 * @param {{direction?: number, wrap?: boolean}} [options]
 * @returns {string | null}
 */
export function nextUnjudged(records, reviews, currentId, {direction = 1, wrap = false} = {}) {
  const at = records.findIndex(record => record.id === currentId);
  const unjudged = record => record.id !== currentId && !reviews[record.id]?.verdict;
  const before = at < 0 ? [] : records.slice(0, at), after = records.slice(at + 1);
  const [ahead, behind] = direction > 0 ? [after, before] : [before.reverse(), after.reverse()];
  return (ahead.find(unjudged) ?? (wrap ? behind.find(unjudged) : undefined))?.id ?? null;
}

/** @param {Record<string, Review>} reviews @param {Meta} meta */
export function makeNotebook(reviews, meta) {
  return {
    format: REVIEW_FORMAT, version: 1,
    source: meta.source, revision: meta.revision,
    exported_at: new Date().toISOString(), reviews: Object.values(reviews),
  };
}

export function normalizeEvidence(evidence) {
  return [...new Set(evidence || [])].sort((a, b) => a - b);
}

// Quotes in message order, each once per message, without surrounding space.
/** @param {EvidenceQuote[] | null | undefined} quotes @returns {EvidenceQuote[]} */
export function normalizeQuotes(quotes) {
  const seen = new Set(), kept = [];
  for (const {message, quote} of quotes || []) {
    const text = quote.trim(), key = message + '\n' + text;
    if (!text || seen.has(key)) continue;
    seen.add(key);
    kept.push({message, quote: text});
  }
  // The sort is stable, so quotes in one message keep the order they were marked in.
  return kept.sort((a, b) => a.message - b.message);
}

// Tags in the order they were added, each once. Space around a tag is dropped and a run of spaces or line breaks
// inside it reads as one space. Two tags that differ only in case are the same tag, and the first spelling is kept.
/** @param {string[] | null | undefined} tags @returns {string[]} */
export function normalizeTags(tags) {
  const seen = new Set(), kept = [];
  for (const tag of tags || []) {
    const text = tag.replace(/\s+/g, ' ').trim(), key = text.toLowerCase();
    if (!text || seen.has(key)) continue;
    seen.add(key);
    kept.push(text);
  }
  return kept;
}

// Every tag the reviews use, once each and in alphabetical order, for suggestions and the tag filter.
/** @param {Record<string, {tags?: string[]}>} reviews @returns {string[]} */
export function reviewTags(reviews) {
  return [...new Set(Object.values(reviews).flatMap(entry => entry?.tags ?? []))]
    .sort((a, b) => a.localeCompare(b, undefined, {sensitivity: 'base', numeric: true}) || a.localeCompare(b));
}

// A review entry as notebooks store it. evidence_quotes and tags are written only when the review has some, so a
// notebook without them is the same file it was before they existed.
/** @param {{id: string, verdict: string, notes: string, evidence?: number[], evidence_quotes?: EvidenceQuote[], tags?: string[], updated_at: string}} fields @returns {Review} */
export function reviewEntry({id, verdict, notes, evidence, evidence_quotes: quotes, tags, updated_at}) {
  const kept = normalizeQuotes(quotes), named = normalizeTags(tags).slice(0, MAX_TAGS);
  return {id, verdict, notes, evidence: normalizeEvidence(evidence), ...(kept.length ? {evidence_quotes: kept} : {}),
    ...(named.length ? {tags: named} : {}), updated_at};
}

// How many evidence marks a review holds: whole messages plus quotes.
/** @param {{evidence?: number[], evidence_quotes?: EvidenceQuote[]} | null | undefined} entry */
export const evidenceCount = entry => (entry?.evidence?.length ?? 0) + (entry?.evidence_quotes?.length ?? 0);

function validEvidence(evidence, messageCount) {
  return evidence === undefined || (Array.isArray(evidence) && evidence.length <= MAX_EVIDENCE &&
    evidence.every(index => Number.isInteger(index) && index >= 0 && (messageCount === undefined || index < messageCount)));
}

// Quotes are optional, so notebooks written before they existed stay valid. With a message count,
// every quote must name a message that exists.
function validQuotes(quotes, messageCount) {
  return quotes === undefined || (Array.isArray(quotes) && quotes.length <= MAX_QUOTES && quotes.every(item =>
    item && typeof item === 'object' && Number.isInteger(item.message) && item.message >= 0 &&
    (messageCount === undefined || item.message < messageCount) &&
    typeof item.quote === 'string' && item.quote.trim() !== '' && item.quote.length <= MAX_QUOTE));
}

// Tags are optional, so notebooks written before they existed stay valid.
function validTags(tags) {
  return tags === undefined || (Array.isArray(tags) && tags.length <= MAX_TAGS &&
    tags.every(tag => typeof tag === 'string' && tag.trim() !== '' && tag.length <= MAX_TAG));
}

// Known records are a Set of IDs or a Map of ID to message count. With a Map,
// evidence must point at a message that exists in that trajectory.
function knownRecords(known) {
  return known instanceof Map ? known : new Map([...known].map(id => [id, undefined]));
}

// Validate the entire file before touching storage. Returns normalized entries
// in file order; throws on the first structural problem.
/** @param {any} notebook @param {Meta} meta @param {Map<string, number | undefined> | null} [known] @returns {Review[]} */
export function validateNotebook(notebook, meta, known = null) {
  if (!notebook || notebook.format !== REVIEW_FORMAT || notebook.version !== 1 || !Array.isArray(notebook.reviews)) {
    throw Error('Choose a Loupe review notebook (version 1).');
  }
  if (notebook.source !== meta.source || notebook.revision !== meta.revision) {
    throw Error('This notebook belongs to a different dataset or release.');
  }
  const seen = new Set(), entries = [];
  const allowed = new Set(['', ...reviewLabels(meta)]);
  for (const entry of notebook.reviews) {
    if (!entry || typeof entry.id !== 'string' || !entry.id || seen.has(entry.id) ||
        !allowed.has(entry.verdict) || typeof entry.notes !== 'string' || entry.notes.length > MAX_NOTES ||
        !validEvidence(entry.evidence) || !validQuotes(entry.evidence_quotes) || !validTags(entry.tags) ||
        typeof entry.updated_at !== 'string' || !Number.isFinite(Date.parse(entry.updated_at))) {
      throw Error('The notebook contains an invalid or duplicate review. No reviews were imported.');
    }
    if (known?.has(entry.id) && !(validEvidence(entry.evidence, known.get(entry.id)) && validQuotes(entry.evidence_quotes, known.get(entry.id)))) {
      throw Error('The notebook marks evidence on a message that does not exist in ' + entry.id + '. No reviews were imported.');
    }
    seen.add(entry.id);
    entries.push(reviewEntry(entry));
  }
  return entries;
}

// The first quote that its message does not hold, or null when every quote is in place. A notebook can
// only be checked against the messages themselves, so `readMessages` loads a record's messages by ID,
// and only records with quotes are read. Import and comparison reject a notebook with such a quote,
// as they reject a mark on a message that does not exist.
/**
 * @param {Review[]} entries
 * @param {(id: string) => Promise<Message[]> | Message[]} readMessages
 * @returns {Promise<{id: string, message: number, quote: string} | null>}
 */
export async function missingQuote(entries, readMessages) {
  for (const entry of entries) {
    if (!entry.evidence_quotes?.length) continue;
    const texts = quotableText(await readMessages(entry.id));
    for (const {message, quote} of entry.evidence_quotes) {
      if (!partHoldsQuote(quote, texts[message])) return {id: entry.id, message, quote};
    }
  }
  return null;
}

// Browser storage covers the entire collection, even when only one HF split or
// a limited prefix is open. Its saved categories may also be absent locally.
// File imports still use validateNotebook's strict category and ID rules.
/** @param {any} notebook @param {Meta} meta @param {Map<string, number | undefined> | null} [known] */
export function loadStoredReviews(notebook, meta, known) {
  const savedLabels = Array.isArray(notebook?.reviews)
    ? notebook.reviews.map(entry => entry?.verdict).filter(value => typeof value === 'string') : [];
  const storageMeta = {...meta, review_labels: [...reviewLabels(meta), ...savedLabels]};
  return Object.fromEntries(validateNotebook(notebook, storageMeta, known).map(entry => [entry.id, entry]));
}

// Merge newer edits, keeping local entries when timestamps tie. IDs include
// split and row, not just source ID.
/** @param {any} notebook @param {Record<string, Review>} local @param {Meta} meta @param {Iterable<string> | Map<string, number | undefined>} known */
export function mergeNotebook(notebook, local, meta, known) {
  const records = knownRecords(known);
  const entries = validateNotebook(notebook, meta, records);
  const merged = Object.assign(Object.create(null), local);
  let imported = 0, kept = 0, skipped = 0;
  for (const entry of entries) {
    if (!records.has(entry.id)) { skipped++; continue; }
    if (local[entry.id] && Date.parse(local[entry.id].updated_at) >= Date.parse(entry.updated_at)) {
      kept++;
      continue;
    }
    merged[entry.id] = entry;
    imported++;
  }
  return {reviews: merged, imported, kept, skipped};
}

// Load another reviewer's notebook for comparison without merging it.
/** @param {any} notebook @param {Record<string, Review>} local @param {Meta} meta @param {Iterable<string> | Map<string, number | undefined>} known */
export function compareNotebook(notebook, local, meta, known) {
  const records = knownRecords(known);
  const other = Object.create(null);
  let skipped = 0;
  for (const entry of validateNotebook(notebook, meta, records)) {
    if (records.has(entry.id)) other[entry.id] = entry; else skipped++;
  }
  return {other, count: Object.keys(other).length, skipped, ...comparisonStats(local, other)};
}

// judge-model.mjs counts the judge summary's kappa with it too, so it is shared from here.
export function cohenKappa(total, agree, leftCounts, rightCounts) {
  if (!total) return null;
  const observed = agree / total;
  const expected = Object.keys(leftCounts).reduce((sum, key) => sum + (leftCounts[key] / total) * ((rightCounts[key] || 0) / total), 0);
  return expected === 1 ? (observed === 1 ? 1 : 0) : (observed - expected) / (1 - expected);
}

// Agreement and Cohen's kappa over records both reviewers judged. Recomputed
// from the current local reviews so the summary follows later edits.
export function comparisonStats(local, other) {
  const localCounts = Object.create(null), otherCounts = Object.create(null), disagreements = [];
  let both = 0, agree = 0;
  for (const id of Object.keys(local)) {
    const mine = local[id]?.verdict || '', theirs = other[id]?.verdict || '';
    if (!mine || !theirs) continue;
    both++;
    localCounts[mine] = (localCounts[mine] || 0) + 1;
    otherCounts[theirs] = (otherCounts[theirs] || 0) + 1;
    if (mine === theirs) agree++; else disagreements.push(id);
  }
  return {both, agree, disagreements, kappa: cohenKappa(both, agree, localCounts, otherCounts)};
}

// One change applied to many reviews at once: a judgment, a tag, or both, for every listed record. A record
// that has a different judgment keeps it unless `replace` is set. Notes, evidence, and other tags are kept, a
// tag is added only to a review with room for it, and a review the change leaves as it was is not touched.
// `previous` holds each changed review as it was, or null where there was none, so the change can be undone.
/**
 * @param {Record<string, Review>} reviews
 * @param {string[]} ids
 * @param {{verdict?: string, tag?: string, replace?: boolean}} change
 * @param {string} updated_at
 */
export function bulkReview(reviews, ids, {verdict = '', tag = '', replace = false}, updated_at) {
  const result = Object.assign(Object.create(null), reviews), previous = Object.create(null);
  const counts = {changed: 0, judged: 0, replaced: 0, keptJudgments: 0, tagged: 0, full: 0};
  const added = normalizeTags([tag])[0] ?? '';
  for (const id of new Set(ids)) {
    const entry = reviews[id], had = entry?.verdict || '', tags = entry?.tags ?? [];
    let next = had;
    if (verdict && had !== verdict) {
      if (!had || replace) { next = verdict; counts.judged++; if (had) counts.replaced++; } else counts.keptJudgments++;
    }
    const hasTag = Boolean(added) && tags.some(other => other.toLowerCase() === added.toLowerCase());
    const addTag = Boolean(added) && !hasTag && tags.length < MAX_TAGS;
    if (added && !hasTag && !addTag) counts.full++;
    if (addTag) counts.tagged++;
    if (next === had && !addTag) continue;
    previous[id] = entry ?? null;
    result[id] = reviewEntry({id, verdict: next, notes: entry?.notes ?? '', evidence: entry?.evidence, evidence_quotes: entry?.evidence_quotes,
      tags: addTag ? [...tags, added] : tags, updated_at});
    counts.changed++;
  }
  return {reviews: result, previous, ...counts};
}

// Undoes a bulk change: each review it changed returns to what it was, and one it created is removed. A review
// edited since the change, here or in another tab, keeps that edit and is counted as kept.
/**
 * @param {Record<string, Review>} reviews
 * @param {{applied: Record<string, Review>, previous: Record<string, Review | null>}} change
 */
export function undoBulkReview(reviews, {applied, previous}) {
  const result = Object.assign(Object.create(null), reviews);
  let restored = 0, kept = 0;
  for (const [id, before] of Object.entries(previous)) {
    if (JSON.stringify(reviews[id]) !== JSON.stringify(applied[id])) { kept++; continue; }
    if (before) result[id] = before; else delete result[id];
    restored++;
  }
  return {reviews: result, restored, kept};
}

// Spreadsheet-safe CSV: quote everything and neutralize formula prefixes.
export function csvCell(value) {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

// evidence_quotes and then tags are last, so the columns before them stay where earlier files have them.
export const CSV_COLUMNS = ['id', 'source_id', 'split', 'row_index', 'title', 'dataset_label', 'verdict', 'agrees_with_label', 'evidence_messages', 'notes', 'updated_at', 'evidence_quotes', 'tags'];

// One row per review with content, joined with the catalog summary. Evidence
// uses the 1-based message numbers shown in the interface. Each quote is one
// line of its cell: the message number, a colon, and the quote as a JSON string.
// Each tag is one line of its cell too.
export function reviewsCsv(reviews, catalog) {
  const byId = new Map(catalog.map(record => [record.id, record]));
  const rows = Object.values(reviews)
    .filter(entry => entry.verdict || entry.notes.trim() || evidenceCount(entry) || entry.tags?.length)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(entry => {
      const record = byId.get(entry.id) || {};
      return [entry.id, record.source_id, record.split, record.row_index, record.title, labelName(record.label),
        entry.verdict, labelAgreement(record, entry) === '' ? '' : String(labelAgreement(record, entry) === 'agree'),
        normalizeEvidence(entry.evidence).map(index => index + 1).join(' '), entry.notes, entry.updated_at,
        normalizeQuotes(entry.evidence_quotes).map(({message, quote}) => (message + 1) + ': ' + JSON.stringify(quote)).join('\n'),
        normalizeTags(entry.tags).join('\n')];
    });
  return [CSV_COLUMNS, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
