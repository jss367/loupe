// Named splits: subsets of a dataset that its card lists under derived_splits, each with a map file of its rows
// and the part each row is in. The reader filters by them, and the catalog page compares each one with the data.
// Nothing here touches the page, so the Node tests import it directly.

/**
 * A named split as the server describes it. map is the map file's size, and check compares it with loaded records.
 * @typedef {{handle: string, id?: string, name?: string, made_by?: string, purpose?: string, method?: string,
 *   file: string, source?: string, unit?: string, parts?: Record<string, number>, path?: string | null, error?: string,
 *   map?: {rows: number, parts: Record<string, number>, sha256: string}, check?: SplitCheck}} NamedSplit
 * @typedef {{matched: number, missing: number, missing_ids?: string[], ambiguous: number, repeated: number,
 *   parts: Record<string, number>, map_sha256: string}} SplitCheck
 */

// The parts a split's map file holds, in the order they first appear in it.
const mapParts = split => Object.keys(split.check?.parts ?? split.map?.parts ?? {});

// The reader's Named split options: one for each part of each split whose map file reads, labeled "handle · part",
// and one for the whole split when it has more than one part. A value is HANDLE:PART, or HANDLE for every part.
/** @param {NamedSplit[] | undefined} splits */
export function namedSplitOptions(splits) {
  const options = [];
  for (const split of splits || []) {
    const parts = mapParts(split);
    if (!parts.length) continue;
    if (parts.length > 1) options.push({value: split.handle, label: split.handle + ' · every part'});
    for (const part of parts) options.push({value: split.handle + ':' + part, label: split.handle + ' · ' + part});
  }
  return options;
}

// The check that describes a split: the open dataset's when the server sent one, or else the one the dataset's last
// count recorded. stale says why the check may not describe the data as it is now, and is empty when it does.
// current is whether the count's stats describe the dataset's pinned version, split, columns, and drop rules.
/** @param {NamedSplit} split */
export function splitCheck(split, stats, current = true) {
  const recorded = split.check ? null : stats?.named_splits?.[split.handle] ?? null;
  const check = split.check ?? recorded;
  if (!check) return {check: null, from: '', stale: ''};
  const stale = split.map && check.map_sha256 !== split.map.sha256 ? 'The map file changed after this check.'
    : recorded && !current ? 'This check was counted at another version, split, or column mapping, or with other drop rules.' : '';
  return {check, from: split.check ? 'open' : 'count', stale};
}

// One row for each part: the count the card expects, the rows the map file has, and the rows that match a record.
// mapDiffers marks a map that disagrees with the card, and dataDiffers a part whose rows do not all match a record.
/** @param {NamedSplit} split @param {SplitCheck | null} check */
export function splitParts(split, check) {
  const names = [...new Set([...Object.keys(split.parts || {}), ...mapParts(split), ...Object.keys(check?.parts || {})])];
  return names.map(part => {
    const expected = split.parts?.[part] ?? null;
    const inMap = split.map ? split.map.parts[part] ?? 0 : null;
    const matched = check ? check.parts?.[part] ?? 0 : null;
    return {part, expected, inMap, matched,
      mapDiffers: expected != null && inMap != null && inMap !== expected,
      dataDiffers: matched != null && inMap != null && matched !== inMap};
  });
}

// "1 map row matches" or "2 map rows match": a count of map rows with the verb that agrees with it.
const rows = (n, one, many) => n.toLocaleString('en') + (n === 1 ? ' map row ' + one : ' map rows ' + many);
// What a check found that disagrees, in sentences; empty when every row matches one record.
/** @param {SplitCheck | null} check */
export function checkProblems(check) {
  if (!check) return [];
  const problems = [];
  if (check.missing) problems.push(rows(check.missing, 'matches', 'match') + ' no record' +
    (check.missing_ids?.length ? ', such as ' + check.missing_ids.join(', ') : '') + '.');
  if (check.ambiguous) problems.push(rows(check.ambiguous, 'matches', 'match') +
    ' records in more than one of the dataset’s splits. A split column in the map file chooses one.');
  if (check.repeated) problems.push(rows(check.repeated, 'names', 'name') + ' a record that an earlier row already named.');
  return problems;
}
