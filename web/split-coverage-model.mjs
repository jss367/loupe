// A combination is an ordered tuple. Field values may themselves contain punctuation.
import {labelName} from './model.mjs';
import {fieldValue} from './record-groups.mjs';

export function coverageIndex(records, fields, roles, missed) {
  const cells = new Map(), total = roles.map(() => 0), labeled = roles.map(() => 0);
  const compared = new Set(missed?.population), errors = new Set(missed?.records);
  for (const record of records) {
    const side = roles.indexOf(fieldValue(record, fields[0]));
    if (side < 0) continue;
    total[side]++;
    const values = fields.slice(1).map(field => fieldValue(record, field));
    if (values.includes('')) continue;
    labeled[side]++;
    const key = JSON.stringify(values);
    if (!cells.has(key)) cells.set(key, {key, values, records: roles.map(() => []), validationLabeled: 0, positives: 0, misses: 0});
    const cell = cells.get(key);
    cell.records[side].push(record);
    if (side === 1 && labelName(record.label)) cell.validationLabeled++;
    if (side === 1 && compared.has(record)) {
      cell.positives++;
      if (errors.has(record)) cell.misses++;
    }
  }
  return {cells: [...cells.values()], total, labeled};
}

export function belowThreshold(cells, side, minimum) {
  return cells.filter(cell => cell.records[0].length < minimum && cell.records[side].length)
    .sort((a, b) => b.records[side].length - a.records[side].length);
}

export function precedents(cells) {
  /** @type {typeof cells[]} */
  const groups = [[], [], [], []];
  for (const cell of cells) {
    if (cell.records[2]?.length) groups[(cell.records[0].length ? 0 : 2) + (cell.records[1].length ? 0 : 1)].push(cell);
  }
  return groups.map(group => group.sort((a, b) => b.records[2].length - a.records[2].length));
}

// Wilson score interval for the proportion of assessed positives missed.
export function missInterval(misses, positives) {
  if (!positives) return null;
  const z = 1.96, p = misses / positives, scale = 1 + z * z / positives;
  const center = p + z * z / (2 * positives);
  const margin = z * Math.sqrt((p * (1 - p) + z * z / (4 * positives)) / positives);
  return [Math.max(0, (center - margin) / scale), Math.min(1, (center + margin) / scale)];
}

// The support map compares a reference split, usually training, with a target split, usually test. Each cell is
// one pair of values of two fields. Its target count sets the square's area, and its reference count sets the
// fill. '' is a record without the field, and it gets its own row or column.
export const SUPPORT_BANDS = [0, 1, 10, 50];
export const supportBand = count => SUPPORT_BANDS.findLastIndex(start => count >= start);
const natural = (a, b) => a.localeCompare(b, undefined, {numeric: true});

export function supportGrid(records, [split, rowField, columnField], [reference, target]) {
  const cells = new Map();
  const totals = {reference: 0, target: 0}, complete = {reference: 0, target: 0};
  const lines = {row: new Map(), column: new Map()};
  const line = (kind, value) => {
    const found = lines[kind].get(value);
    if (found) return found;
    const created = {value, reference: 0, target: 0};
    lines[kind].set(value, created);
    return created;
  };
  for (const record of records) {
    const side = fieldValue(record, split) === reference ? 'reference' : fieldValue(record, split) === target ? 'target' : '';
    if (!side) continue;
    const row = fieldValue(record, rowField), column = fieldValue(record, columnField), key = JSON.stringify([row, column]);
    if (!cells.has(key)) cells.set(key, {row, column, reference: 0, target: 0});
    cells.get(key)[side]++;
    line('row', row)[side]++;
    line('column', column)[side]++;
    totals[side]++;
    if (row && column) complete[side]++;
  }
  // The most target records first, then the most reference records, and the records without a value last.
  const order = map => [...map.values()].sort((a, b) => Number(!a.value) - Number(!b.value) ||
    b.target - a.target || b.reference - a.reference || natural(a.value, b.value));
  return {rows: order(lines.row), columns: order(lines.column), totals, complete,
    cell: (row, column) => cells.get(JSON.stringify([row, column])) ?? {row, column, reference: 0, target: 0},
    cells: [...cells.values()]};
}

// The share of complete target records whose exact pair has fewer than `thin` reference records, and the
// largest such pair.
export function supportSummary(grid, thin) {
  const below = grid.cells.filter(cell => cell.row && cell.column && cell.target && cell.reference < thin)
    .sort((a, b) => b.target - a.target || a.reference - b.reference || natural(a.row + a.column, b.row + b.column));
  const count = below.reduce((sum, cell) => sum + cell.target, 0);
  return {below, count, complete: grid.complete.target, share: grid.complete.target ? count / grid.complete.target : null,
    largest: below[0] ?? null};
}
