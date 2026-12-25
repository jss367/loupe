// Direct standardization on the pooled distribution of labeled records in shared strata.
import {fieldValue} from './record-groups.mjs';

function bucket() {
  return {total: 0, labeled: 0, counts: new Map(), examples: new Map()};
}
function count(cell, value, record) {
  cell.total++;
  if (!value) return;
  cell.labeled++;
  cell.counts.set(value, (cell.counts.get(value) ?? 0) + 1);
  if (!cell.examples.has(value)) cell.examples.set(value, record);
}
const rate = (cell, value) => (cell.counts.get(value) ?? 0) / cell.labeled;

export function compareMix(records, by, measure, hold) {
  const groups = new Map(), levels = new Map(), values = new Set();
  let ungrouped = 0;
  for (const record of records) {
    const group = fieldValue(record, by), value = fieldValue(record, measure);
    if (!group) { ungrouped++; continue; }
    if (!groups.has(group)) groups.set(group, bucket());
    count(groups.get(group), value, record);
    if (value) values.add(value);
    if (!hold) continue;
    const level = fieldValue(record, hold);
    if (!levels.has(level)) levels.set(level, new Map());
    const cells = levels.get(level);
    if (!cells.has(group)) cells.set(group, bucket());
    count(cells.get(group), value, record);
  }
  const names = [...groups.keys()], weights = new Map();
  const support = new Map(names.map(name => [name, 0]));
  let pooled = 0;
  for (const [level, cells] of levels) {
    if (!level || !names.every(name => cells.get(name)?.labeled)) continue;
    let size = 0;
    for (const [name, cell] of cells) {
      support.set(name, support.get(name) + cell.labeled);
      size += cell.labeled;
    }
    weights.set(level, size);
    pooled += size;
  }
  for (const [level, size] of weights) weights.set(level, size / pooled);
  const rows = [...values].map(value => {
    const shares = names.map(name => {
      const full = groups.get(name);
      let matches = 0, adjusted = 0;
      for (const [level, weight] of weights) {
        const cell = levels.get(level).get(name);
        matches += cell.counts.get(value) ?? 0;
        adjusted += weight * rate(cell, value);
      }
      return {full: full.labeled ? rate(full, value) : null,
        observed: pooled ? matches / /** @type {number} */ (support.get(name)) : null, adjusted: pooled ? adjusted : null};
    });
    const rates = shares.map(s => s.full).filter(x => x !== null);
    return {value, shares, gap: Math.max(...rates) - Math.min(...rates)};
  }).sort((a, b) => b.gap - a.gap || a.value.localeCompare(b.value));
  return {names, groups, levels, weights, support, rows, ungrouped};
}

// Contributions use one fixed pair so their signed sum equals its adjusted gap.
export function contributions(model, row) {
  const order = model.names.map((name, i) => ({name, share: row.shares[i].adjusted}))
    .sort((a, b) => b.share - a.share);
  const high = order[0].name, low = order.at(-1).name;
  const lines = [...model.levels].map(([level, cells]) => {
    const weight = model.weights.get(level);
    const difference = weight === undefined ? null : weight * (rate(cells.get(high), row.value) - rate(cells.get(low), row.value));
    return {level, cells, difference};
  }).sort((a, b) => Number(a.difference === null) - Number(b.difference === null) || Math.abs(b.difference ?? 0) - Math.abs(a.difference ?? 0) || a.level.localeCompare(b.level));
  return {high, low, lines};
}
