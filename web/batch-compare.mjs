// The Oversight page's views of compared batches beyond their totals: how many attempts each
// item needed at each stage, and an item-by-item comparison of two batches run on the same items.
// Every stage, batch and item name comes from the batch files. loupe.py inlines this module and
// batch-pairs.mjs into the offline page's one script, so their names must differ from oversight.mjs's.
import {attemptSpread, batchMeasures, batchStages, batchesShareItems, pairRows, pairedSummary,
  rowCost, rowDuration, stageCounts, BOOTSTRAP_RESAMPLES} from './batch-pairs.mjs';

/** @type {(id: string) => any} */
const byId = id => document.getElementById(id);
const make = (tag, value = '', className = '') => Object.assign(document.createElement(tag), {textContent: value, className});
const MINUS = '−';
const signedText = (value, text) => (value > 0 ? '+' : value < 0 ? MINUS : '') + text(Math.abs(value));

// How each kind of measure reads, as a value and as a signed difference.
const FORMATS = {
  count: {value: v => String(v), diff: v => signedText(v, x => String(Math.round(x * 100) / 100))},
  usd: {value: v => '$' + v.toFixed(2), diff: v => signedText(v, x => '$' + x.toFixed(2))},
  seconds: {value: v => v.toFixed(1) + ' s', diff: v => signedText(v, x => x.toFixed(1) + ' s')},
  kept: {value: v => v ? 'kept' : 'lost', diff: v => signedText(v * 100, x => x.toFixed(1) + ' percentage points')},
};
const ITEM_CHANGE = {kept: v => v > 0 ? 'Now kept' : v < 0 ? 'Now lost' : 'Same'};
const pValue = p => p == null ? 'not applicable (no changed items)' : p < 0.001 ? 'p < 0.001' : 'p = ' + p.toFixed(3);
const MAX_BUCKET = 10;
// The height in pixels of a bar that holds every item of its batch.
const BAR_HEIGHT = 64;

/**
 * The spread of attempts per item at each stage, one histogram per batch.
 * @param {{name: string, batch: any[]}[]} batches
 * @param {{one: string, many: string}} unit
 */
export function showAttemptSpread(batches, unit) {
  const stages = batchStages(batches.map(b => b.batch));
  byId('spread-title').textContent = 'Attempts per ' + unit.one + ' at each stage';
  byId('spread-note').textContent = 'Each bar is the share of a batch’s ' + unit.many +
    ' that reached the stage that many times. Its number is the count, and hovering a bar names it.';
  byId('spread-head').replaceChildren(make('th', 'Stage'), ...batches.map(b => make('th', b.name)));
  byId('spread-rows').replaceChildren();
  for (const stage of stages) {
    const spreads = batches.map(b => attemptSpread(b.batch, stage));
    // One set of buckets per stage, so the batches' histograms line up.
    const buckets = Math.min(MAX_BUCKET, Math.max(...spreads.map(s => s.length - 1))) + 1;
    const row = make('tr');
    const heading = make('th', stage);
    heading.scope = 'row';
    row.append(heading);
    batches.forEach((b, i) => {
      const counts = Array.from({length: buckets}, (_, k) => k < buckets - 1 ? spreads[i][k] ?? 0
        : spreads[i].slice(k).reduce((x, y) => x + y, 0));
      const total = b.batch.length;
      const attempts = spreads[i].reduce((sum, n, k) => sum + n * k, 0);
      const name = k => (k === buckets - 1 && spreads[i].length > MAX_BUCKET + 1 ? k + ' or more' : String(k)) +
        (k === 1 ? ' attempt' : ' attempts');
      const cell = make('td');
      const chart = make('div', '', 'spread');
      chart.setAttribute('role', 'img');
      chart.setAttribute('aria-label', b.name + ', ' + stage + ': ' +
        counts.map((n, k) => name(k) + ', ' + n + ' ' + (n === 1 ? unit.one : unit.many)).join('; '));
      counts.forEach((n, k) => {
        const column = make('span', '', 'spread-column');
        const bar = make('span', '', 'spread-bar');
        bar.style.height = (total ? BAR_HEIGHT * n / total : 0) + 'px';
        column.title = name(k) + ': ' + n + ' of ' + total + ' ' + unit.many;
        column.append(make('small', String(n)), bar, make('small', k === buckets - 1 && spreads[i].length > MAX_BUCKET + 1 ? k + '+' : String(k)));
        chart.append(column);
      });
      cell.append(chart, make('small', 'Mean ' + (total ? (attempts / total).toFixed(2) : '0') + ' per ' + unit.one));
      row.append(cell);
    });
    byId('spread-rows').append(row);
  }
  byId('spread').hidden = !stages.length;
}

function attemptCards(row) {
  const cards = make('div');
  row.attempts.forEach((attempt, index) => {
    const card = make('article');
    card.append(make('strong', attempt.stage + ' · attempt ' + (index + 1)), make('p', attempt.verdict));
    const facts = [attempt.cost_usd != null && FORMATS.usd.value(attempt.cost_usd),
      attempt.duration_seconds != null && FORMATS.seconds.value(attempt.duration_seconds)].filter(Boolean);
    if (facts.length) card.append(make('p', facts.join(' · ')));
    if (attempt.draft != null) {
      const details = make('details');
      details.append(make('summary', 'Inspect draft'),
        make('pre', typeof attempt.draft === 'string' ? attempt.draft : JSON.stringify(attempt.draft, null, 2)));
      card.append(details);
    }
    cards.append(card);
  });
  return cards;
}

function itemSide(name, row) {
  const side = make('div', '', 'pair-side');
  side.append(make('h4', name));
  if (!row) { side.append(make('p', 'Not in this batch.')); return side; }
  const cost = rowCost(row), duration = rowDuration(row);
  side.append(make('p', [row.outcome, row.attempts.length + (row.attempts.length === 1 ? ' attempt' : ' attempts'),
    cost != null && FORMATS.usd.value(cost), duration != null && FORMATS.seconds.value(duration)].filter(Boolean).join(' · ')));
  side.append(attemptCards(row));
  return side;
}

function showItem(id, a, b, rowA, rowB) {
  byId('pair-item').textContent = id;
  byId('pair-attempts').replaceChildren(itemSide(a.name, rowA), itemSide(b.name, rowB));
  byId('pair-item').focus();
}

/**
 * Compares two batches item by item when some batches share item IDs.
 * @param {{name: string, batch: any[]}[]} batches
 * @param {{one: string, many: string}} unit
 */
export function showPairs(batches, unit) {
  byId('pairs').hidden = !(batches.length > 1 && batchesShareItems(batches.map(b => b.batch)));
  if (byId('pairs').hidden) return;
  const choose = (select, chosen) => {
    select.replaceChildren(...batches.map((b, i) => new Option(b.name, String(i))));
    select.value = String(chosen);
  };
  // Start from the first two batches that share an item.
  const pairs = batches.flatMap((_, i) => batches.slice(i + 1).map((__, k) => [i, i + 1 + k]));
  const [first, second] = pairs.find(([i, j]) => pairRows(batches[i].batch, batches[j].batch).shared.length) ?? [0, 1];
  choose(byId('pair-a'), first);
  choose(byId('pair-b'), second);
  const state = {sort: 'file', measure: 0};
  const draw = () => drawPairs(batches[Number(byId('pair-a').value)], batches[Number(byId('pair-b').value)], unit, state);
  byId('pair-a').onchange = byId('pair-b').onchange = () => { state.measure = 0; draw(); };
  byId('pair-measure').onchange = () => { state.measure = Number(byId('pair-measure').value); draw(); };
  draw();
}

function drawPairs(a, b, unit, state) {
  const {shared, onlyA, onlyB} = pairRows(a.batch, b.batch);
  const rows = [...a.batch, ...b.batch];
  const stages = batchStages([a.batch, b.batch]);
  const hasCost = rows.some(row => rowCost(row) != null);
  const hasDuration = rows.some(row => rowDuration(row) != null);
  // Leave out the measures neither batch records.
  const measures = batchMeasures(stages).filter(m => (m.kind !== 'usd' || hasCost) && (m.kind !== 'seconds' || hasDuration));
  const measure = measures[state.measure] ?? measures[0];
  const measureIndex = measures.indexOf(measure);
  byId('pair-measure').replaceChildren(...measures.map((m, i) => new Option(m.label, String(i))));
  byId('pair-measure').value = String(measureIndex);
  byId('pair-item').textContent = '';
  byId('pair-attempts').replaceChildren();

  const same = a === b;
  // Sorting redraws the table but not the statistics, so reuse the summary while the batches and measure stay.
  const cached = state.summary;
  const summary = cached && cached.a === a && cached.b === b && cached.measure === measureIndex ? cached.value
    : pairedSummary(shared, measure);
  state.summary = {a, b, measure: measureIndex, value: summary};
  const format = FORMATS[measure.kind];
  const lines = [shared.length + ' ' + (shared.length === 1 ? unit.one : unit.many) + ' in both batches. Each cell reads ' +
    a.name + ' → ' + b.name + ', and a difference is ' + b.name + ' minus ' + a.name + '.'];
  if (same) lines.push('Choose two different batches to compare.');
  if (summary.unmeasured) lines.push(summary.unmeasured + ' without ' + measure.label.toLowerCase() + ' in both batches are left out.');
  byId('pair-note').textContent = lines.join(' ');
  const better = measure.better === 'lower' ? 'lower' : 'higher';
  const stats = [
    ['Improved', summary.improved + ' (' + better + ' in ' + b.name + ')'],
    ['Worse', String(summary.worse)],
    ['Tied', String(summary.tied)],
    ['Sign test', pValue(summary.p)],
    ['Mean difference', summary.mean == null ? 'Unavailable' : format.diff(summary.mean) + (summary.interval
      ? ' (95% bootstrap interval ' + format.diff(summary.interval[0]) + ' to ' + format.diff(summary.interval[1]) +
        ', ' + BOOTSTRAP_RESAMPLES + ' resamples)' : '')],
  ];
  byId('pair-stats').replaceChildren(...stats.flatMap(([term, value]) => {
    const group = make('div');
    group.append(make('dt', term), make('dd', value));
    return [group];
  }));

  const columns = [
    {label: 'Outcome', value: row => row.outcome, format: String},
    ...stages.map(stage => ({label: stage, value: row => stageCounts(row).get(stage) ?? 0, format: String})),
    ...(hasCost ? [{label: 'Cost', value: rowCost, format: FORMATS.usd.value}] : []),
    ...(hasDuration ? [{label: 'Duration', value: rowDuration, format: FORMATS.seconds.value}] : []),
  ];
  const head = byId('pair-head');
  const sortHeader = (label, key) => {
    const th = make('th');
    th.scope = 'col';
    const button = make('button', label);
    const order = state.sort === key ? 'ascending' : key === 'diff' && state.sort === 'diff-desc' ? 'descending' : null;
    if (order) th.setAttribute('aria-sort', order);
    button.textContent = label + (order === 'ascending' ? ' ↑' : order === 'descending' ? ' ↓' : '');
    button.onclick = () => {
      state.sort = key === 'file' ? 'file' : state.sort === 'diff' ? 'diff-desc' : 'diff';
      drawPairs(a, b, unit, state);
      head.querySelector('[data-sort=' + key + ']')?.focus();
    };
    button.dataset.sort = key;
    th.append(button);
    return th;
  };
  const columnHead = text => Object.assign(make('th', text), {scope: 'col'});
  head.replaceChildren(sortHeader(unit.one[0].toUpperCase() + unit.one.slice(1), 'file'),
    ...columns.map(c => columnHead(c.label)), sortHeader('Difference in ' + measure.label.toLowerCase(), 'diff'));
  if (state.sort === 'file') head.firstChild.setAttribute('aria-sort', 'ascending');

  const diffOf = ({a: rowA, b: rowB}) => {
    const before = measure.value(rowA), after = measure.value(rowB);
    return before == null || after == null ? null : after - before;
  };
  const ordered = shared.map(pair => ({pair, diff: diffOf(pair)}));
  if (state.sort !== 'file') {
    const sign = state.sort === 'diff' ? 1 : -1;
    // Unmeasured items stay at the end in either order.
    ordered.sort((x, y) => Number(x.diff == null) - Number(y.diff == null) || sign * ((x.diff ?? 0) - (y.diff ?? 0)));
  }
  byId('pair-rows').replaceChildren(...ordered.map(({pair, diff}) => {
    const tr = make('tr');
    const th = make('th');
    th.scope = 'row';
    const open = make('button', pair.id);
    open.onclick = () => showItem(pair.id, a, b, pair.a, pair.b);
    th.append(open);
    tr.append(th);
    for (const column of columns) {
      const show = row => { const v = column.value(row); return v == null ? '—' : column.format(v); };
      tr.append(make('td', show(pair.a) + ' → ' + show(pair.b)));
    }
    const cell = make('td');
    if (diff == null) cell.textContent = '—';
    else {
      const change = diff === 0 ? 'tied' : (diff < 0) === (measure.better === 'lower') ? 'improved' : 'worse';
      cell.append(make('span', (ITEM_CHANGE[measure.kind] ?? format.diff)(diff)), make('small', change, 'change-' + change));
    }
    tr.append(cell);
    return tr;
  }));

  byId('pair-unmatched').replaceChildren();
  for (const [batch, only] of [[a, onlyA], [b, onlyB]]) {
    if (!only.length || same) continue;
    const group = make('div', '', 'issues');
    group.append(make('p', only.length + ' only in ' + batch.name + ':'));
    for (const row of only) {
      const button = make('button', row.id);
      button.onclick = () => batch === a ? showItem(row.id, a, b, row, null) : showItem(row.id, a, b, null, row);
      group.append(button);
    }
    byId('pair-unmatched').append(group);
  }
}
