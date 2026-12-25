// Membership is frozen at save time. Sampling starts from sorted IDs so a
// different reader sort or a different page size cannot change the draw.
import {seededRandom} from './monitor-bootstrap.mjs';

export function sampleIds(ids, size, seed) {
  if (!Number.isSafeInteger(size) || size < 1 || size > ids.length) throw Error('Choose a sample size between 1 and ' + ids.length + '.');
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw Error('Choose a seed between 0 and 4294967295.');
  const shuffled = [...ids].sort(), random = seededRandom(seed);
  for (let i = 0; i < size; i++) {
    const j = i + Math.floor(random() * (ids.length - i));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled.slice(0, size);
}

export function progress(ids, reviews) {
  const tags = new Map();
  let judged = 0, evidence = 0;
  for (const id of ids) {
    const entry = reviews[id];
    if (entry?.verdict) judged++;
    if (entry?.evidence?.length || entry?.evidence_quotes?.length) evidence++;
    for (const tag of entry?.tags ?? []) tags.set(tag, (tags.get(tag) ?? 0) + 1);
  }
  return {judged, evidence, tags: [...tags].sort((a,b) => b[1] - a[1] || a[0].localeCompare(b[0]))};
}

export function overlap(first, second) {
  const other = new Set(second);
  const shared = first.filter(id => other.has(id)).length;
  return {shared, first: first.length - shared, second: second.length - shared};
}

export const investigationKey = 'loupe.investigation.';
export function savedInvestigations(meta) {
  return Object.keys(localStorage).filter(key => key.startsWith(investigationKey)).map(key => {
    try {
      const item = JSON.parse(localStorage.getItem(key));
      return item && key === investigationKey + item.id && item.revision === meta.revision &&
        item.source === meta.source && Array.isArray(item.ids) ? item : null;
    } catch { return null; }
  }).filter(Boolean).sort((a,b) => b.created - a.created);
}

// The surrounding notebook is validated separately. Never take a storage key
// or a path to reopen from an imported file.
export function importedSelection(value, known, binding) {
  const validIds = ids => Array.isArray(ids) && ids.length > 0 && ids.every(id => known.has(id)) && ids.length === new Set(ids).size;
  if (!value || value.binding?.loupe_sha256 !== binding.loupe_sha256 || value.binding?.loupe_revision !== binding.loupe_revision) {
    throw Error('Open the exact dataset used to export this investigation. Its fingerprint must match.');
  }
  const {name, ids, filters, context, population, seed, comparison, draft, position} = value;
  if (typeof name !== 'string' || !name.trim() || name.length > 120 || !validIds(ids) ||
      ![filters,context,draft,position].every(v => typeof v === 'string') || (position && !position.startsWith('#')) ||
      !Number.isSafeInteger(population) || population < ids.length || population > known.size ||
      (seed != null && (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff))) {
    throw Error('Invalid investigation details or record selection.');
  }
  if (comparison != null) {
    const {names, budget, fixed, positive, negative, field, file, monitors, filtered, dataset} = comparison;
    if (monitors != null && (!Array.isArray(monitors) || monitors.length !== 2 || !monitors.every(monitor =>
      typeof monitor?.name === 'string' && typeof monitor.combine === 'string' && /^(mean|median|score|[1-9][0-9]*)$/.test(monitor.combine)))) {
      throw Error('Invalid monitor settings.');
    }
    if (!validIds(comparison.ids) || !Array.isArray(names) || names.length !== 2 ||
        ![...names,positive,negative].every(v => typeof v === 'string') || typeof file !== 'boolean' ||
        (filtered != null && typeof filtered !== 'boolean') ||
        [field,dataset,comparison.filters].some(value => value != null && typeof value !== 'string') ||
        (budget === 'Use a fixed score' ? !Number.isFinite(fixed) : !['1%','5%','10%','20%'].includes(budget))) {
      throw Error('Invalid monitor comparison.');
    }
  }
  return {name, ids, filters, context, population, seed, comparison, binding};
}
