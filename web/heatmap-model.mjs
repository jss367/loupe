// A coverage heatmap's numbers: how many records have each pair of values of
// two fields, laid out as a grid with one row per value of the first field and
// one column per value of the second. The Breakdown page counts the open
// collection's records, and the catalog's Compare all page sums counts the
// server reads from each counted dataset. Both draw the grid with heatmap.mjs.

// '' is a record without the field, as fieldValue in record-groups.mjs gives it.
export const NO_VALUE = '';
// An axis shows its most common values, and the rest share one Other line.
export const MAX_AXIS = 60;
// A cell with fewer records than this is thin, and its share says little.
export const THIN = 10;
// The color scale's steps, from the lightest blue to the deepest.
export const LEVELS = 5;
const natural = (a, b) => a.localeCompare(b, undefined, {numeric: true});

/**
 * The number of records with each pair of values, as [row value, column value, count].
 * @template T
 * @param {T[]} records
 * @param {(record: T) => string} rowOf
 * @param {(record: T) => string} columnOf
 * @returns {[string, string, number][]}
 */
export function crossCounts(records, rowOf, columnOf) {
  /** @type {Map<string, Map<string, [string, string, number]>>} */
  const counts = new Map();
  for (const record of records) {
    const row = rowOf(record), column = columnOf(record);
    let line = counts.get(row);
    if (!line) counts.set(row, line = new Map());
    const found = line.get(column);
    if (found) found[2]++;
    else line.set(column, [row, column, 1]);
  }
  return [...counts.values()].flatMap(line => [...line.values()]);
}

/** @typedef {{value: string | null, total: number, folded?: number}} HeatmapLine */
/** Values with the most records first, ties in natural order, and no value last. A null value holds
 * `preFolded` values the server already folded, and joins the Other line. */
function axis(totals, limit, preFolded = 0) {
  const named = [...totals].filter(([value]) => value !== NO_VALUE && value !== null)
    .sort((a, b) => b[1] - a[1] || natural(a[0], b[0]));
  const keep = named.length > limit || totals.has(null) ? limit - 1 : limit;
  /** @type {HeatmapLine[]} */
  const lines = named.slice(0, keep).map(([value, total]) => ({value, total}));
  const rest = named.slice(keep);
  if (rest.length || totals.has(null)) {
    lines.push({value: null, total: rest.reduce((sum, entry) => sum + entry[1], 0) + (totals.get(null) || 0),
      folded: rest.length + preFolded});
  }
  if (totals.has(NO_VALUE)) lines.push({value: NO_VALUE, total: totals.get(NO_VALUE)});
  return lines;
}

/**
 * The grid of counts. Rows and columns hold the values with the most records
 * first and the records without a value last. An axis with more than
 * `maxAxis` values keeps the most common ones and folds the rest into one
 * line whose value is null. A cell's value may already be null, for values
 * the server folded, and `folded` says how many values each axis's null holds.
 * @param {[string | null, string | null, number][]} cells
 * @param {{maxAxis?: number, folded?: {rows?: number, columns?: number}}} [options]
 */
export function heatmapGrid(cells, {maxAxis = MAX_AXIS, folded = {}} = {}) {
  const rowTotals = new Map(), columnTotals = new Map();
  for (const [row, column, count] of cells) {
    rowTotals.set(row, (rowTotals.get(row) || 0) + count);
    columnTotals.set(column, (columnTotals.get(column) || 0) + count);
  }
  const rows = axis(rowTotals, maxAxis, folded.rows || 0), columns = axis(columnTotals, maxAxis, folded.columns || 0);
  const place = lines => {
    const index = new Map(lines.map((line, i) => [line.value, i]));
    const other = lines.findIndex(line => line.value === null);
    return value => index.get(value) ?? other;
  };
  const rowAt = place(rows), columnAt = place(columns);
  const counts = rows.map(() => columns.map(() => 0));
  for (const [row, column, count] of cells) counts[rowAt(row)][columnAt(column)] += count;
  return {rows, columns, counts, total: [...rowTotals.values()].reduce((sum, count) => sum + count, 0)};
}

/**
 * The step of the color scale for a value, from 1 to `levels`, or 0 for none.
 * Counts are on a logarithmic scale, so a cell of 10 and one of 1,000 are both
 * visible beside one of 100,000. Shares of a row, from 0 to 100, are on a
 * linear scale, with `log` false.
 * @param {number} value
 * @param {number} max
 */
export function heatLevel(value, max, levels = LEVELS, log = true) {
  if (!(value > 0) || !(max > 0)) return 0;
  const fraction = log ? Math.log1p(value) / Math.log1p(max) : value / max;
  return Math.min(levels, Math.max(1, Math.ceil(levels * fraction - 1e-9)));
}

const percentText = value => value === 0 ? '0%' : value < 1 ? '<1%' : Math.round(value) + '%';

/**
 * Every cell of the grid as it is drawn. With `share`, a cell shows its share
 * of its row in percent, and the colors follow those shares. A cell is
 * `empty` with no records, `none` when its row or column holds the records
 * without a value, which are drawn gray rather than on the scale, and `value`
 * otherwise. A `value` cell with fewer than `thin` records is marked thin,
 * unless it is in a folded Other line.
 * @param {ReturnType<typeof heatmapGrid>} grid
 * @param {{share?: boolean, thin?: number}} [options]
 */
export function heatmapView(grid, {share = false, thin = THIN} = {}) {
  const {rows, columns, counts} = grid;
  const onScale = (i, j) => rows[i].value !== NO_VALUE && columns[j].value !== NO_VALUE;
  const measure = (i, j) => share ? (rows[i].total ? 100 * counts[i][j] / rows[i].total : 0) : counts[i][j];
  let max = 0;
  rows.forEach((_, i) => columns.forEach((_, j) => { if (onScale(i, j)) max = Math.max(max, measure(i, j)); }));
  const thinCells = [];
  const lines = rows.map((row, i) => columns.map((column, j) => {
    const count = counts[i][j];
    const rowShare = row.total ? 100 * count / row.total : 0, columnShare = column.total ? 100 * count / column.total : 0;
    const kind = !count ? 'empty' : onScale(i, j) ? 'value' : 'none';
    const isThin = kind === 'value' && count < thin && row.value !== null && column.value !== null;
    const cell = {row: row.value, column: column.value, count, rowShare, columnShare, kind, thin: isThin,
      level: kind === 'value' ? heatLevel(measure(i, j), max, LEVELS, !share) : 0,
      text: share ? (count ? percentText(rowShare) : '') : count ? count.toLocaleString('en') : ''};
    if (isThin) thinCells.push(cell);
    return cell;
  }));
  return {rows, columns, cells: lines, max, share, thin, thinCells, total: grid.total};
}

// What the legend says about the scale: whether it is logarithmic, and its highest value as the cells show it.
export const legendScale = view => view.share ? '(max ' + percentText(view.max) + ' of a row)' : '(log scale, max ' + Math.round(view.max).toLocaleString('en') + ')';

/**
 * The hover text for a cell, one line each: the two values, the count, and its
 * shares of its row and column.
 * @param {ReturnType<typeof heatmapView>['cells'][number][number]} cell
 * @param {{rowField: string, columnField: string, noun?: string, value?: (value: string | null) => string}} names
 */
export function cellTip(cell, {rowField, columnField, noun = 'records', value = shown}) {
  return [rowField + ': ' + value(cell.row), columnField + ': ' + value(cell.column),
    cell.count.toLocaleString('en') + ' ' + noun,
    percentText(cell.rowShare) + ' of the row · ' + percentText(cell.columnShare) + ' of the column'];
}
/** @param {string | null} value */
export function shown(value) {
  return value === null ? 'Other' : value === NO_VALUE ? 'No value' : value;
}

/**
 * How much the rows of a grid differ in their mix of column values. Only the
 * records with a value of both fields count, so a row is compared on the
 * records that say something about the column field.
 *
 * `rows` holds each value of the row field, most records first: `total`
 * records with a column value, `without` records that lack one, and `missing`,
 * the number of column values the row has no records with. `columns` holds
 * each column value with its count and its share of each row, from 0 to 1, or
 * null for a row with nothing to share. `gap` is the highest share minus the
 * lowest, and the columns with the largest gap come first. `pairs` holds the
 * total variation distance between every two rows that have records, as
 * indexes into `rows`: half the sum of the absolute differences in share,
 * which is the share of one row's records that would need another value for
 * the two rows to have the same mix. `largest` is the pair furthest apart.
 * @param {[string | null, string | null, number][]} cells
 */
export function rowDifferences(cells) {
  /** @type {Map<string, {total: number, without: number, counts: Map<string, number>}>} */
  const lines = new Map();
  /** @type {Map<string, number>} */
  const columnTotals = new Map();
  for (const [row, column, count] of cells) {
    if (row === NO_VALUE || row === null || column === null) continue;
    let line = lines.get(row);
    if (!line) lines.set(row, line = {total: 0, without: 0, counts: new Map()});
    if (column === NO_VALUE) { line.without += count; continue; }
    line.total += count;
    line.counts.set(column, (line.counts.get(column) || 0) + count);
    columnTotals.set(column, (columnTotals.get(column) || 0) + count);
  }
  const ordered = [...lines].sort((a, b) => b[1].total + b[1].without - a[1].total - a[1].without || natural(a[0], b[0]));
  const compared = ordered.flatMap(([, line], index) => line.total ? [index] : []);
  const columns = [...columnTotals].map(([value, total]) => {
    const counts = ordered.map(([, line]) => line.counts.get(value) || 0);
    const shares = ordered.map(([, line], index) => line.total ? counts[index] / line.total : null);
    const known = compared.map(index => counts[index] / ordered[index][1].total);
    return {value, total, counts, shares, gap: known.length > 1 ? Math.max(...known) - Math.min(...known) : 0};
  }).sort((a, b) => b.gap - a.gap || b.total - a.total || natural(a.value, b.value));
  const rows = ordered.map(([value, line]) => ({value, total: line.total, without: line.without,
    missing: line.total ? columns.length - line.counts.size : 0}));
  /** @type {{a: number, b: number, distance: number}[]} */
  const pairs = [];
  compared.forEach((a, at) => {
    for (const b of compared.slice(at + 1)) {
      pairs.push({a, b, distance: columns.reduce((sum, column) => sum + Math.abs(Number(column.shares[a]) - Number(column.shares[b])), 0) / 2});
    }
  });
  const largest = pairs.reduce((/** @type {typeof pairs[number] | null} */ most, pair) => most && most.distance >= pair.distance ? most : pair, null);
  return {rows, columns, pairs, largest};
}
