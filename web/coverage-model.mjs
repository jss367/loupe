// Counts for the coverage page: the records of several catalog datasets by one field down and another across,
// with each cell split into the groups being compared, such as the datasets' role or the records' split.
// A table is one dataset's field values as /api/catalog/coverage sends them, with the dataset's catalog entry.

import {OWN_FIELDS} from './catalog-model.mjs';

/** @typedef {{values: string[], codes: number[]}} Column */
/** @typedef {{name: string, entry: Record<string, any>, records: number, label_names: Record<string, string>, columns: Record<string, Column>, named_splits?: Record<string, Column>}} Table */
/** @typedef {{rows: string, cols: string, by: string, labels?: string[], splits?: string[], hideMissing?: boolean}} Choice */

export const NO_VALUE = '(no value)';
// A value as the page shows it, with `missing` for null. A real value that reads as `missing`, or starts with a quote,
// is shown quoted, so it can't be taken for the records without a value or for another quoted value.
export const valueText = (value, missing = NO_VALUE) => value === null ? missing
  : value === missing || value.startsWith('"') ? JSON.stringify(value) : value;
// The dataset each record comes from, as a dimension of its own.
export const DATASET = '@dataset';
// A catalog field of the dataset, such as role: every record of a dataset has its dataset's value.
export const ENTRY = '@entry:';
// A named split from the dataset's card, such as a test sample an experiment drew: each record reads the part it is
// in, or null when the split doesn't hold it.
export const NAMED = '@named:';
// The dimensions above start with @, so a record field whose name starts with @ is written with one more @ and can't
// be taken for them.
export const fieldDimension = name => name.startsWith('@') ? '@' + name : name;
// The record field a dimension reads, or null for the dataset, a catalog field, or nothing.
export const fieldName = dimension => !dimension ? null : dimension.startsWith('@@') ? dimension.slice(1) : dimension.startsWith('@') ? null : dimension;
// A field with more values than this across the chosen datasets is left out of the axes; no matrix that wide reads.
export const MAX_AXIS_VALUES = 120;
// Loupe's own fields describe a dataset's source and counts rather than what it holds, so they don't group datasets.
// The exceptions say how a dataset was made and what uses it, which can group them.
const GROUPING_OWN_FIELDS = new Set(['transform', 'produced_by', 'used_by']);
const NOT_GROUPS = new Set([...OWN_FIELDS].filter(key => !GROUPING_OWN_FIELDS.has(key)));

const collator = new Intl.Collator(undefined, {numeric: true, sensitivity: 'base'});
// Values in natural order, so T2 comes before T10 and "2 · middle" before "3 · late"; records without a value come last.
export function order(values) {
  return [...values].sort((a, b) => a === null ? 1 : b === null ? -1 : collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0));
}

// A label as the dataset names it, such as benign for 0.
// Only the dataset's own names count, so a label such as toString is not read as an Object property.
export const labelText = (table, raw) => table.label_names && Object.hasOwn(table.label_names, raw) ? table.label_names[raw] ?? raw : raw;

// A catalog field's value for one dataset as text, or null. A list reads as its items joined, so `role: [test, validation]`
// is one group of its own.
export function entryValue(entry, field) {
  // A field the entry doesn't hold itself, such as an inherited toString, has no value.
  const value = entry && Object.hasOwn(entry, field) ? entry[field] : undefined;
  if (value === null || value === undefined || value === '') return null;
  if (Array.isArray(value)) return value.length ? value.map(String).join(', ') : null;
  return typeof value === 'object' ? null : String(value);
}

// The catalog fields that can group datasets: fields with text, numbers, or lists of them, with at least two values
// among the given entries.
export function entryFields(entries) {
  const found = new Map();
  for (const entry of entries) {
    for (const key of Object.keys(entry)) {
      if (NOT_GROUPS.has(key)) continue;
      const value = entryValue(entry, key);
      if (value === null) continue;
      if (!found.has(key)) found.set(key, new Set());
      found.get(key).add(value);
    }
  }
  return [...found].filter(([, values]) => values.size >= 2).map(([key]) => key).sort(collator.compare);
}

// A named split's column for a table, or null when the table's card doesn't list it or the split holds none of its records.
const namedColumn = (table, handle) => table.named_splits && Object.hasOwn(table.named_splits, handle) ? table.named_splits[handle] : null;
// The column a dimension reads: a record field's or a named split's, or null for the dataset, a catalog field, or nothing.
function dimensionColumn(table, dimension) {
  if (dimension?.startsWith(NAMED)) return namedColumn(table, dimension.slice(NAMED.length));
  const name = fieldName(dimension);
  return name === null ? null : columnOf(table, name);
}

// The named splits of the chosen datasets: each handle with its parts in order, how many records each part holds, and
// the datasets that have it. A handle is unique across a registry, so one handle in two datasets is one split.
export function namedSplits(tables) {
  const found = new Map();
  for (const table of tables) {
    for (const [handle, column] of Object.entries(table.named_splits || {})) {
      if (!found.has(handle)) found.set(handle, {handle, parts: new Map(), datasets: []});
      const split = found.get(handle);
      split.datasets.push(table.name);
      for (const code of column.codes) if (code >= 0) split.parts.set(column.values[code], (split.parts.get(column.values[code]) || 0) + 1);
    }
  }
  return [...found.values()].sort((a, b) => collator.compare(a.handle, b.handle))
    .map(split => ({...split, parts: order(split.parts.keys()).map(part => ({part, records: split.parts.get(part)}))}));
}
// A chosen named split part, as the records API's named filter writes it.
export const splitKey = (handle, part) => handle + ':' + part;
const handleOf = key => key.slice(0, key.indexOf(':'));

// Which records of a table the chosen named split parts keep, as a function of the record's index, or null to keep
// every record. Only a table that has one of the chosen splits is narrowed, to the records in any chosen part of its
// splits; the others count in full, so a test sample can be chosen without also choosing parts of the training sets.
export function splitKeeper(table, splits = []) {
  const wanted = splits.filter(key => namedColumn(table, handleOf(key)));
  if (!wanted.length) return null;
  const columns = [...new Set(wanted.map(handleOf))].map(handle => {
    const column = namedColumn(table, handle);
    const parts = new Set(column.values.map((part, code) => wanted.includes(splitKey(handle, part)) ? code : -1).filter(code => code >= 0));
    return column.codes.map(code => parts.has(code));
  });
  return index => columns.some(kept => kept[index]);
}

// The record fields the axes can use: the label, the split, and every field that some chosen dataset holds, with at
// most MAX_AXIS_VALUES values across them. Fields that more datasets hold come first.
export function axisFields(tables) {
  const values = new Map(), held = new Map();
  for (const table of tables) {
    for (const [name, column] of Object.entries(table.columns)) {
      if (!values.has(name)) { values.set(name, new Set()); held.set(name, 0); }
      held.set(name, held.get(name) + 1);
      const seen = values.get(name);
      for (const value of column.values) seen.add(name === 'label' ? labelText(table, value) : value);
    }
  }
  const fixed = ['label', 'split'].filter(name => values.has(name));
  const rest = [...values.keys()].filter(name => !fixed.includes(name) && values.get(name).size <= MAX_AXIS_VALUES)
    .sort((a, b) => held.get(b) - held.get(a) || collator.compare(a, b));
  return [...fixed, ...rest].map(name => ({name, datasets: held.get(name), values: values.get(name).size}));
}

// A table's column for a record field, or null; a field named like an Object property, such as toString, is only its own.
const columnOf = (table, name) => Object.hasOwn(table.columns, name) ? table.columns[name] : null;

// How a table's records read one dimension: a function of the record's index that returns text or null.
function reader(table, dimension) {
  if (!dimension) return () => '';
  if (dimension === DATASET) return () => table.name;
  if (dimension.startsWith(ENTRY)) {
    const value = entryValue(table.entry, dimension.slice(ENTRY.length));
    return () => value;
  }
  const column = dimensionColumn(table, dimension);
  if (!column) return () => null;
  const values = dimension === 'label' ? column.values.map(raw => labelText(table, raw)) : column.values;
  return index => column.codes[index] >= 0 ? values[column.codes[index]] : null;
}

export const cellKey = (row, col) => JSON.stringify([row, col]);

// The counts behind the page. `rows` and `cols` are dimensions (fieldDimension of a record field, DATASET, or ENTRY + a catalog field;
// an empty `cols` makes one column), `by` is the dimension each cell is split by (empty for none), and `labels` keeps
// only the records with one of those labels, by name; datasets name their labels differently, so several can be kept. Records without a row or column value are counted under null,
// unless `hideMissing` leaves them out, and then `missing` says how many it left out. `splits` keeps only the records
// in those named split parts (see splitKeeper), and a named split as a dimension reads the part each record is in.
// Every count keeps the datasets it comes from, so a cell can list each dataset's records.
/** @param {Table[]} tables @param {Choice} choice */
export function matrix(tables, {rows, cols, by, labels = [], splits = [], hideMissing = false}) {
  const kept = new Set(labels);
  const rowValues = new Set(), colValues = new Set(), groups = new Set();
  /** @type {Map<string, Map<string|null, Map<string, number>>>} */
  const cells = new Map();
  const totals = {rows: new Map(), cols: new Map(), groups: new Map()};
  let missing = 0, total = 0;
  const add = (map, key, group, dataset) => {
    if (!map.has(key)) map.set(key, new Map());
    const byGroup = map.get(key);
    if (!byGroup.has(group)) byGroup.set(group, new Map());
    const byDataset = byGroup.get(group);
    byDataset.set(dataset, (byDataset.get(dataset) || 0) + 1);
  };
  const groupField = by?.startsWith(NAMED) ? by : fieldName(by);
  for (const table of tables) {
    const readRow = reader(table, rows), readCol = reader(table, cols), readGroup = reader(table, by);
    const readLabel = kept.size ? reader(table, 'label') : null;
    const inSplit = splitKeeper(table, splits);
    // A group every record of the table shares, a dataset or a catalog field, is compared even when the filters keep
    // none of its records, so a chosen dataset without the chosen labels reads 0 rather than going missing. So is every
    // value a compared record field has, such as a split; the label is left out, since its filter chooses which are kept.
    if (by === DATASET || by?.startsWith(ENTRY)) groups.add(readGroup(0));
    else if (groupField !== null && groupField !== 'label') {
      const column = dimensionColumn(table, by);
      for (const value of column?.values || []) groups.add(value);
      if (table.records && (!column || column.codes.some(code => code < 0))) groups.add(null);
    }
    for (let i = 0; i < table.records; i++) {
      if (readLabel && !kept.has(readLabel(i))) continue;
      if (inSplit && !inSplit(i)) continue;
      const row = readRow(i), col = readCol(i);
      if (hideMissing && (row === null || col === null)) { missing++; continue; }
      const group = readGroup(i);
      rowValues.add(row); colValues.add(col); groups.add(group);
      add(cells, cellKey(row, col), group, table.name);
      add(totals.rows, row, group, table.name);
      add(totals.cols, col, group, table.name);
      totals.groups.set(group, (totals.groups.get(group) || 0) + 1);
      total++;
    }
  }
  return {rows: order(rowValues), cols: cols ? order(colValues) : [''], groups: by ? order(groups) : [''],
    cells, totals, total, missing};
}

// The counts for several column fields at once: one matrix per field, to draw side by side on the same rows.
// `cols` lists the column dimensions, and none makes one column of counts. `rows`, `groups`, `totals`, `total`, and
// `missing` describe the records with a row value, whatever their column values. Each block is the matrix of one field,
// and its `missing` counts the records that `hideMissing` leaves out of that block alone, for lacking its field.
/** @param {Table[]} tables @param {Omit<Choice, 'cols'> & {cols: string[]}} choice */
export function blocks(tables, {cols, ...choice}) {
  const each = (cols.length ? [...new Set(cols)] : ['']).map(field => ({field, ...matrix(tables, {...choice, cols: field})}));
  // With one field the page counts what its matrix counts, so a record without a column value is left out of both.
  const all = each.length === 1 ? each[0] : matrix(tables, {...choice, cols: ''});
  return {rows: all.rows, groups: all.groups, totals: all.totals, total: all.total, missing: all.missing,
    blocks: each.map(block => ({...block, missing: block.missing - all.missing}))};
}

// The records of one count: {group: Map(dataset -> count)} summed, or 0.
export const countOf = byGroup => byGroup ? [...byGroup.values()].reduce((sum, n) => sum + n, 0) : 0;

// The filters that list one count's records of one table in the records API: `records`, the record fields as the
// reader's field filter writes them (a row, column, or compared group that is undefined, as in a total, is left out,
// and so are the dataset and catalog fields, which every record of the table shares), and `label`, the raw label to
// keep or '' for every label. The API keeps one label at most, so when the chosen labels cover several of this table's
// labels, `exact` is false and the listing holds more records than the count. It is false as well for a (no value)
// label (null), since the API has no filter for records without a label. With `hideMissing`, a total still leaves out
// the records without a value of the row or column it adds up over, as the count does: a record field is filtered by
// every value the table has for it, and the label as one more label filter.
// `named` is the named split filter, HANDLE:PART or HANDLE for any part, or '' for none. The API keeps one named split
// at most, so `exact` is false when the count needs more than one, or the records a named split doesn't hold; the
// listing then holds more records than the count, as with labels. `labelExact` says whether the label filter alone is exact.
export function recordFilter(table, {rows, cols, by = '', labels = [], splits = [], hideMissing = false}, row, col, group = undefined) {
  const filters = [];
  const chosenDimensions = [[rows, row], [cols, col], [by, group]];
  for (const [index, [dimension, value]] of chosenDimensions.entries()) {
    const name = fieldName(dimension);
    if (name === null || name === 'label') continue;
    if (value !== undefined) filters.push([name, value ?? '']);
    // The compared group is never missing from a count, so only a row or column total needs this.
    else if (hideMissing && index < 2) {
      const column = columnOf(table, name);
      if (column?.codes.some(code => code < 0)) filters.push([name, [...column.values]]);
    }
  }
  // Built from entries, so a field named __proto__ is a filter of its own rather than the object's prototype.
  const records = Object.fromEntries(filters);
  const raws = columnOf(table, 'label')?.values || [];
  const labelValue = chosenDimensions.find(([dimension, value]) => dimension === 'label' && value !== undefined)?.[1];
  const wanted = labelValue !== undefined ? [labelValue] : labels;
  const chosen = wanted.length ? raws.filter(raw => wanted.includes(labelText(table, raw))) : raws;
  // A total over the label leaves out the records without one when hideMissing is on, as a chosen label does.
  const labeledOnly = wanted.length > 0 || (hideMissing && [[rows, row], [cols, col]].some(([dimension, value]) => dimension === 'label' && value === undefined));
  // `raws` leaves out records without a label, which a chosen label leaves out too, so a label filter is kept even when
  // it names every label the table has.
  const label = labeledOnly && chosen.length === 1 ? chosen[0] : '';
  const unlabeled = table.columns.label ? table.columns.label.codes.some(code => code < 0) : table.records > 0;
  const {named, namedExact} = namedFilter(table, chosenDimensions, splits, hideMissing);
  const labelExact = !labeledOnly || chosen.length === 1 || (chosen.length === raws.length && !unlabeled);
  return {records, label, named, exact: labelExact && namedExact, labelExact};
}

// The one named split filter that lists a count's records: each named split dimension with a value asks for its part,
// a row or column total with hideMissing for any part of its split, and the chosen parts for one of them when the
// table has any. A chosen part that a dimension already asks for adds nothing.
function namedFilter(table, chosenDimensions, splits, hideMissing) {
  const asked = new Set();
  let namedExact = true;
  for (const [index, [dimension, value]] of chosenDimensions.entries()) {
    if (!dimension?.startsWith(NAMED)) continue;
    const handle = dimension.slice(NAMED.length);
    if (value === null) namedExact = false;
    else if (value !== undefined) asked.add(splitKey(handle, value));
    else if (hideMissing && index < 2 && namedColumn(table, handle)?.codes.some(code => code < 0)) asked.add(handle);
  }
  const wanted = splits.filter(key => namedColumn(table, handleOf(key)));
  const covered = [...asked].some(key => wanted.includes(key));
  if (wanted.length && !covered) {
    if (wanted.length === 1) asked.add(wanted[0]);
    else namedExact = false;
  }
  // Each condition narrows the records, so keeping one of several lists more records than the count, never fewer.
  if (asked.size > 1) namedExact = false;
  return {named: [...asked][0] ?? '', namedExact};
}
