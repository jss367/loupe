import {compareMix, contributions} from './mix-comparison.mjs';

const get = id => document.getElementById(id);
const percent = value => (100 * value).toFixed(1) + '%';
function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}
function tableHead(table, labels) {
  table.replaceChildren();
  const tr = table.createTHead().insertRow();
  for (const label of labels) tr.append(element('th', label));
  return table.createTBody();
}
function shareLine(cell, label, share) {
  const line = element('small', label + ' ' + (share === null ? '—' : percent(share)));
  if (share !== null) {
    const bar = document.createElement('meter');
    bar.setAttribute('aria-label', label);
    bar.value = share;
    line.append(bar);
  }
  cell.append(line);
}

export function renderMix(records, by, measure, hold, recordHref) {
  const model = compareMix(records, by, measure, hold);
  const {names, groups, weights, rows} = model;
  const adjusted = hold && weights.size > 0 && names.length >= 2;
  let note = 'Shares use records with a ' + measure + ' value. Categories are ordered by their largest observed gap.';
  if (model.ungrouped) note += ' Excluded ' + model.ungrouped + ' records without ' + by + '.';
  if (names.length < 2) note += ' This slice needs two groups for a comparison.';
  else if (!hold) note += ' Choose a field to hold constant to compare the groups at the same mix.';
  else if (!adjusted) note += ' No ' + hold + ' value has labeled records in every group.';
  else note += ' Shared and adjusted shares use the same labeled records. Adjusted shares weight each shared ' + hold + ' value by its share of those records pooled across groups.';
  get('mix-note').textContent = note;
  const table = /** @type {HTMLTableElement} */ (get('mix-shares'));
  const body = tableHead(table, [measure, ...names]);
  names.forEach((name, i) => {
    const group = groups.get(name), th = table.tHead.rows[0].cells[i + 1];
    th.append(element('small', group.labeled + ' / ' + group.total + ' labeled'));
    if (hold) th.append(element('small', model.support.get(name) + ' on shared support'));
  });
  const buttons = new Map();
  function inspect(row) {
    for (const [value, button] of buttons) button.setAttribute('aria-pressed', String(value === row.value));
    get('mix-detail-title').textContent = row.value + (hold ? ' by ' + hold : ' examples');
    const detail = get('mix-detail');
    const result = contributions(model, row);
    get('mix-detail-note').textContent = adjusted
      ? 'Contribution is the weighted difference in percentage points (' + result.high + ' minus ' + result.low + '), ordered by magnitude. Each cell shows matches / labeled and one example when available.'
      : 'Each cell shows matches / labeled and one example when available.';
    const details = tableHead(detail, [hold || measure, ...names, ...(adjusted ? ['Contribution'] : [])]);
    const lines = hold ? result.lines : [{level: row.value, cells: groups, difference: null}];
    for (const {level, cells, difference} of lines) {
      const tr = details.insertRow();
      tr.append(element('th', level || '(no value)'));
      for (const name of names) {
        const cell = tr.insertCell(), counts = cells.get(name);
        if (!counts) { cell.textContent = 'No records'; continue; }
        if (!counts.labeled) { cell.textContent = '0 labeled / ' + counts.total + ' records'; continue; }
        cell.textContent = (counts.counts.get(row.value) ?? 0) + ' / ' + counts.labeled;
        const record = counts.examples.get(row.value);
        if (record) {
          const link = element('a', record.title || record.id);
          link.href = recordHref(record);
          cell.append(link);
        }
      }
      if (adjusted) tr.insertCell().textContent = difference === null ? 'Outside shared support' : (100 * difference).toFixed(1) + ' pts';
    }
  }
  const requested = get('mix-detail-title').dataset;
  for (const row of rows) {
    const tr = body.insertRow(), th = element('th', ''), button = element('button', row.value);
    button.type = 'button';
    button.onclick = () => {
      requested.field = measure;
      requested.value = row.value;
      inspect(row);
      get('mix-detail-title').focus();
    };
    buttons.set(row.value, button);
    th.append(button);
    tr.append(th);
    for (const share of row.shares) {
      const cell = tr.insertCell();
      shareLine(cell, 'Observed', share.full);
      if (adjusted) {
        shareLine(cell, 'Shared', share.observed);
        shareLine(cell, 'Adjusted', share.adjusted);
      }
    }
  }
  if (rows.length) inspect(rows.find(r => requested.field === measure && r.value === requested.value) ?? rows[0]);
  else {
    get('mix-detail-title').textContent = 'No labeled records';
    get('mix-detail-note').textContent = '';
    get('mix-detail').replaceChildren();
  }
}
