import {seededRandom} from './batch-pairs.mjs';
import {breakdownSlices, fieldValue} from './record-groups.mjs';
import {belowThreshold, coverageIndex, missInterval, precedents, SUPPORT_BANDS, supportBand, supportGrid, supportSummary} from './split-coverage-model.mjs';

const thresholds = [1, 5, 10, 25];
// Stands for a record without the field in the examples' value menus and the address. No field value is a NUL.
const NONE = '\0';
const shown = value => value === '' || value === NONE ? 'No value' : value;
const recordCount = n => n.toLocaleString() + (n === 1 ? ' record' : ' records');
const percent = value => (100 * value).toLocaleString(undefined, {maximumFractionDigits: 1}) + '%';
const sumRecords = (cells, side) => cells.reduce((count, cell) => count + cell.records[side].length, 0);
function element(tag, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}
function select(parent, title, choices, initial = '') {
  const label = element('label', title), node = document.createElement('select');
  node.replaceChildren(...choices.map(([value, name]) => new Option(name, value)));
  if (choices.some(([value]) => value === initial)) node.value = initial;
  label.append(node);
  parent.append(label);
  return node;
}
const contentText = content => typeof content === 'string' ? content : JSON.stringify(content ?? '');
// Walk the server's display projection in transcript order, so tool results and images stay visible.
function messageNodes(message) {
  const result = output => [element('p', output.is_error ? 'Tool error' : 'Tool result'),
    ...(output.content_parts ? messageNodes(output) : [element('pre', contentText(output.content))])];
  if (!message.content_parts) return [element('p', contentText(message.content)),
    ...(message.tool_calls?.length ? [element('pre', JSON.stringify(message.tool_calls,null,2))] : []),
    ...(message.tool_results || []).flatMap(result)];
  return message.content_parts.flatMap(part => {
    if (part.kind === 'call') return [element('pre', JSON.stringify(message.tool_calls?.[part.index] ?? null,null,2))];
    if (part.kind === 'result') return message.tool_results?.[part.index] ? result(message.tool_results[part.index]) : [];
    if (part.kind === 'image') return [element('p', part.alt ? 'Image: ' + part.alt : 'Image')];
    return [element('p', contentText(part.content))];
  });
}
const options = values => values.map(value => [value, value]);
function button(title, click) {
  const node = document.createElement('button');
  node.type = 'button';
  node.textContent = title;
  node.onclick = click;
  return node;
}
function table(parent, headings) {
  const scroll = element('div'), grid = document.createElement('table');
  scroll.className = 'table-scroll';
  grid.createTHead().insertRow().append(...headings.map(title => element('th', title)));
  const body = grid.createTBody();
  scroll.append(grid);
  parent.append(scroll);
  return values => {
    const row = body.insertRow();
    for (const value of values) row.insertCell().append(value);
  };
}

// Both plots share a percentage axis. Every mark also has a native button in the data table.
function plot(parent, title, xTitle, ticks) {
  function mark(tag, attrs, text = '') {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
    node.textContent = text;
    return node;
  }
  parent.append(element('h3', title));
  const svg = mark('svg', {viewBox: '0 0 560 215', role: 'group', 'aria-label': title});
  const x = fraction => 55 + fraction * 475, y = fraction => 160 - fraction * 140;
  for (const value of [0, 0.5, 1]) {
    svg.append(mark('line', {x1:x(0), x2:x(1), y1:y(value), y2:y(value), stroke:'var(--line)'}),
      mark('text', {x:x(0)-8, y:y(value)+4, 'text-anchor':'end'}, percent(value)));
  }
  for (const [position, label] of ticks) svg.append(mark('text', {x:x(position), y:182, 'text-anchor':'middle'}, label));
  svg.append(mark('text', {x:290, y:207, 'text-anchor':'middle'}, xTitle));
  parent.append(svg);
  return {
    line(points, color, dashed) {
      svg.append(mark('polyline', {points:points.map(([a,b]) => [x(a),y(b)].join(',')).join(' '),
        fill:'none', stroke:color, 'stroke-width':2, 'stroke-dasharray':dashed ? '5 3' : 'none'}));
    },
    point(a, b, radius, color, label, click) {
      const dot = mark('circle', {cx:x(a), cy:y(b), r:radius, fill:color, 'fill-opacity':0.65,
        stroke:color, tabindex:0, role:'button', 'aria-label':label});
      dot.append(mark('title', {}, label));
      dot.addEventListener('click', click);
      dot.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); click(); }
      });
      svg.append(dot);
    }
  };
}

export function setupSplitCoverage(fields, records, judgeOptions, recordLink, syncUrl) {
  const panel = /** @type {HTMLDetailsElement} */ (document.getElementById('split-coverage')), fieldBox = document.getElementById('coverage-fields');
  const roleBox = document.getElementById('coverage-roles'), results = document.getElementById('coverage-results');
  const view = /** @type {HTMLSelectElement} */ (document.getElementById('coverage-view'));
  if (fields.length < 3) return;
  panel.hidden = false;
  const params = new URLSearchParams(location.search);
  const names = fields.map(field => field.name);
  const split = select(fieldBox, 'Split field', [['', 'Choose field'], ...options(names)], names.includes('split') ? 'split' : '');
  const category = select(fieldBox, 'Category', options(names));
  const context = select(fieldBox, 'Second field', options(names));
  let roles = [], index, selectedCategory = '', lock = '', draw = 0, judge, target = '', thin = 10, cellsShow = 'count';
  function configureAxes() {
    const axes = names.filter(name => name !== split.value);
    function fill(control, values) {
      const previous = control.value;
      control.replaceChildren(...values.map(name => new Option(name, name)));
      if (values.includes(previous)) control.value = previous;
    }
    fill(category, axes);
    fill(context, axes.filter(name => name !== category.value));
  }
  function configureRoles() {
    roleBox.replaceChildren();
    const values = fields.find(field => field.name === split.value)?.values ?? [];
    roles = ['Training', 'Validation', 'Test'].map((label, i) => {
      const aliases = [['training','train'], ['validation','val'], ['test']][i];
      const initial = values.find(value => aliases.includes(value.toLowerCase()));
      return select(roleBox, label + ' value', [['', i === 2 ? 'Optional' : 'Choose value'], ...options(values)], initial);
    });
  }
  function refresh() {
    if (!panel.open) return;
    const sides = roles.map(control => control.value);
    if (!sides[2]) sides.pop();
    results.replaceChildren();
    if (!split.value || sides.includes('') || new Set(sides).size !== sides.length) {
      results.append(element('p', 'Choose a split field and distinct values for the split roles.'));
      return;
    }
    judge = judgeOptions();
    const missed = judge && breakdownSlices(records, judge).find(slice => slice.id === 'missed');
    index = coverageIndex(records, [split.value, category.value, context.value], sides, missed);
    show();
  }
  function inspect(cell) {
    [selectedCategory, lock] = cell.values;
    draw = 0;
    view.value = 'Matched examples';
    show();
    syncUrl();
    view.focus();
  }
  function combinations(parent, cells, side) {
    if (!cells.length) { parent.append(element('p', 'No combinations in this group.')); return; }
    const columns = roles.slice(0, side + 1);
    const row = table(parent, [category.value, context.value, ...columns.map(role => role.value), 'Examples']);
    for (const cell of cells) row([...cell.values, ...columns.map((_, i) => cell.records[i].length),
      button('Inspect', () => inspect(cell))]);
  }
  function curve() {
    results.append(element('p', 'Select a point or percentage to inspect the combinations below that training minimum.'));
    const chart = plot(results, 'Share with training precedent', 'Minimum training records in the combination', thresholds.map(n => [(n-1)/24, String(n)]));
    const row = table(results, ['Split', ...thresholds.map(n => 'At least ' + n)]);
    const detail = element('div');
    function pick(side, n) {
      detail.replaceChildren(element('h3', roles[side].value + ' combinations with fewer than ' + n + ' training records'));
      combinations(detail, belowThreshold(index.cells, side, n), side);
    }
    for (let side = 1; side < index.labeled.length; side++) {
      const color = 'var(--series-' + side + ')', name = roles[side].value;
      if (!index.labeled[side]) { row([name, ...thresholds.map(() => '—')]); continue; }
      const counts = Array(26).fill(0);
      for (const cell of index.cells) counts[Math.min(25, cell.records[0].length)] += cell.records[side].length;
      let remaining = index.labeled[side];
      const points = Array.from({length: 25}, (_, i) => {
        remaining -= counts[i];
        return [i / 24, remaining / index.labeled[side]];
      });
      // A change at an integer threshold is a step, including when all the remaining records drop out.
      const steps = points.flatMap(([x,y], i) => i ? [[x, points[i-1][1]], [x,y]] : [[x,y]]);
      chart.line(steps, color, side === 2);
      for (const [i, [x,y]] of points.entries()) {
        const n = i + 1;
        chart.point(x,y,thresholds.includes(n) ? (side === 1 ? 6 : 4) : 2,color,
          name + ', minimum ' + n + ', ' + percent(y),() => pick(side, n));
      }
      const legend = element('span', name + (side === 2 ? ' · dashed' : ' · solid'));
      legend.style.color = color;
      row([legend, ...thresholds.map(n => button(percent(points[n-1][1]), () => pick(side, n)))]);
    }
    results.append(detail);
    pick(1, 1);
  }
  function testPrecedents() {
    if (!roles[2].value) { results.append(element('p', 'Choose a test value to compare its precedents.')); return; }
    const groups = precedents(index.cells), labels = ['Training and validation','Training only','Validation only','Neither'];
    for (const [i, group] of groups.entries()) {
      const count = sumRecords(group, 2), section = document.createElement('details');
      section.append(element('summary', labels[i] + ' · ' + count + (count === 1 ? ' test record' : ' test records') +
        (index.labeled[2] ? ' (' + percent(count/index.labeled[2]) + ')' : '')));
      section.ontoggle = () => { if (section.open && section.children.length === 1) combinations(section, group, 2); };
      results.append(section);
    }
  }
  function examples() {
    const choices = element('div'); choices.className = 'controls';
    const values = name => fields.find(field => field.name === name).values;
    const withNone = name => [...options(values(name)), ...(records.some(record => !fieldValue(record, name)) ? [[NONE, 'No value']] : [])];
    const cat = select(choices, category.value, withNone(category.value), selectedCategory);
    const ctx = select(choices, context.value, [['','Any value'], ...withNone(context.value)], lock);
    const is = (record, name, value) => fieldValue(record, name) === (value === NONE ? '' : value);
    const byId = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    selectedCategory = cat.value; lock = ctx.value;
    const cards = element('div'); cards.className = 'samples';
    function sample() {
      cards.replaceChildren();
      const random = seededRandom(1);
      for (const role of roles.filter(control => control.value)) {
        const inSplit = records.filter(record => fieldValue(record,split.value) === role.value);
        const matches = inSplit.filter(record => is(record,category.value,selectedCategory) && (!lock || is(record,context.value,lock)))
          .sort(byId);
        // Shuffle a stable ID order so successive draws visit every match before repeating.
        for (let i = matches.length - 1; i > 0; i--) {
          const j = Math.floor(random() * (i + 1));
          [matches[i], matches[j]] = [matches[j], matches[i]];
        }
        const card = element('article');
        cards.append(card);
        card.append(element('h3', role.value + ' · ' + matches.length + ' matches'));
        if (!matches.length) {
          card.append(element('p', 'No matching transcript.'));
          // Without an exact match, point to the records that share one of the two values.
          if (lock) for (const [name, value] of [[category.value, selectedCategory], [context.value, lock]]) {
            const near = inSplit.filter(record => is(record, name, value)).sort(byId);
            const line = element('p', 'Same ' + name + ' (' + shown(value) + ') · ' + recordCount(near.length));
            if (near.length) {
              const link = document.createElement('a');
              link.textContent = near[0].title || near[0].id;
              link.href = recordLink(near[0], judge);
              line.append(' · ', link);
            }
            card.append(line);
          }
          continue;
        }
        const record = matches[draw % matches.length], link = document.createElement('a');
        link.textContent = record.title || record.id;
        link.href = recordLink(record,judge);
        const messages = element('div', 'Loading transcript…'); messages.className = 'messages'; messages.tabIndex = 0;
        card.append(link, messages);
        fetch(window.loupePath('/api/records/' + encodeURIComponent(record.id))).then(async response => {
          if (!response.ok) throw Error();
          const data = await response.json();
          messages.replaceChildren();
          for (const message of data.display_messages ?? data.trajectory.messages) {
            messages.append(element('strong', message.role || 'Message'), ...messageNodes(message));
          }
        }).catch(() => { messages.textContent = 'Could not load this transcript.'; });
      }
    }
    const next = button('Next sample', () => { draw++; sample(); syncUrl(); });
    choices.onchange = () => { selectedCategory = cat.value; lock = ctx.value; draw = 0; sample(); syncUrl(); };
    choices.append(next); results.append(choices,cards);
    sample();
  }
  function performance() {
    const cells = index.cells.filter(cell => cell.positives).sort((a,b) => b.misses-a.misses || b.positives-a.positives);
    if (!cells.length) { results.append(element('p', 'No assessed positive validation records have both fields under the current judge settings.')); return; }
    results.append(element('p', 'Point area represents labeled validation records. Rates count assessed positives labeled ' + judge.positive + '. Select a combination for its 95% Wilson interval.'));
    const max = Math.max(1, ...cells.map(cell => cell.records[0].length));
    const ticks = [...new Set([0, Math.round(max/2), max])].map(n => [n/max, String(n)]);
    const chart = plot(results, 'Validation miss rate', 'Training records', ticks);
    const detail = element('p');
    detail.setAttribute('aria-live','polite'); results.append(detail);
    const row = table(results,[category.value, context.value,'Training records','Labeled validation records','Missed / assessed positives','Miss rate']);
    const maxN = Math.max(...cells.map(cell => cell.validationLabeled));
    for (const cell of cells) {
      const rate = cell.misses/cell.positives, interval = missInterval(cell.misses,cell.positives);
      const name = cell.values.join(' / '), pick = () => {
        detail.replaceChildren(name + ' · ' + cell.misses + ' of ' + cell.positives + ' missed · 95% interval ' +
          interval.map(percent).join('–') + ' ', button('Inspect examples', () => inspect(cell)));
      };
      chart.point(cell.records[0].length/max,rate,12*Math.sqrt(cell.validationLabeled/maxN),'var(--series-1)',name + ', ' + percent(rate),pick);
      row([...cell.values,cell.records[0].length,cell.validationLabeled,cell.misses + ' / ' + cell.positives, button(percent(rate),pick)]);
    }
  }
  // One square per pair of values: its area is the target count and its fill the reference count.
  function supportMap() {
    const targets = roles.slice(1).map(role => role.value).filter(Boolean);
    if (!targets.includes(target)) target = targets.at(-1);
    const controls = element('div'), body = element('div');
    controls.className = 'controls';
    const pick = select(controls, 'Target split', options(targets), target);
    const thinLabel = element('label', 'Thin below'), thinInput = document.createElement('input');
    Object.assign(thinInput, {type: 'number', min: '1', step: '1', value: String(thin)});
    thinLabel.append(thinInput);
    controls.append(thinLabel);
    const mode = select(controls, 'Cells show', [['count', 'Target count'], ['share', 'Target share']], cellsShow);
    function update() {
      target = pick.value;
      const requested = Number(thinInput.value);
      if (Number.isSafeInteger(requested) && requested > 0) thin = requested;
      cellsShow = mode.value;
      renderMap(body);
      syncUrl();
    }
    controls.onchange = update;
    thinInput.oninput = update;
    results.append(controls, body);
    renderMap(body);
  }
  function renderMap(body) {
    const reference = roles[0].value, rowName = category.value, columnName = context.value;
    const grid = supportGrid(records, [split.value, rowName, columnName], [reference, target]);
    const summary = supportSummary(grid, thin), percentOf = n => grid.totals.target ? percent(n / grid.totals.target) : '0%';
    const headline = element('p');
    headline.className = 'support-headline';
    if (summary.complete) {
      headline.textContent = summary.count.toLocaleString() + ' of ' + recordCount(summary.complete) + ' in ' + target +
        ' with both fields (' + percent(summary.share) + ') fall in pairs with fewer than ' + thin + ' ' + reference + ' records.';
      if (summary.largest) headline.append(' The largest is ' + summary.largest.row + ' × ' + summary.largest.column + ', with ' +
        recordCount(summary.largest.target) + ' in ' + target + ' and ' + summary.largest.reference.toLocaleString() + ' in ' + reference + '.');
    } else {
      headline.textContent = 'No ' + target + ' records have both ' + rowName + ' and ' + columnName + ', so there is no share to report.';
    }
    const completeness = element('p', 'Both fields present · ' + [[target, 'target'], [reference, 'reference']].map(([name, side]) =>
      name + ' ' + grid.complete[side].toLocaleString() + ' / ' + grid.totals[side].toLocaleString()).join(' · '));
    completeness.className = 'sub';
    const legend = element('div');
    legend.className = 'support-legend';
    const bandNames = SUPPORT_BANDS.map((start, i) => i === SUPPORT_BANDS.length - 1 ? start + '+' :
      start === SUPPORT_BANDS[i + 1] - 1 || start === 0 ? String(start) : start + '–' + (SUPPORT_BANDS[i + 1] - 1));
    for (const [i, name] of bandNames.entries()) {
      const key = element('span'), swatch = element('i');
      swatch.className = 'band-' + i;
      key.append(swatch, name + (i === bandNames.length - 1 ? ' ' + reference : ''));
      legend.append(key);
    }
    for (const [className, text] of [['none', 'No value'], ['ring', reference + ' only'], ['thin', 'Below ' + thin + ' with ' + target + ' records']]) {
      const key = element('span'), swatch = element('i');
      swatch.className = className;
      key.append(swatch, text);
      legend.append(key);
    }
    const caption = element('p', 'Square area shows the ' + target + ' count. Fill shows the ' + reference +
      ' count of the exact pair. Bars count every ' + reference + ' record with that one value.');
    caption.className = 'sub';
    const scroll = element('div'), table = document.createElement('table');
    scroll.className = 'table-scroll support-scroll';
    table.className = 'support-map';
    const largest = Math.max(1, ...grid.cells.map(cell => cell.target));
    const mostReference = Math.max(1, ...grid.rows.map(line => line.reference), ...grid.columns.map(line => line.reference));
    const bar = n => {
      const node = element('span');
      node.className = 'support-bar';
      node.style.width = (40 * n / mostReference) + 'px';
      return node;
    };
    const head = table.createTHead().insertRow(), corner = element('th', rowName + ' ↓ · ' + columnName + ' →');
    corner.className = 'corner';
    head.append(corner, ...grid.columns.map(line => {
      const th = element('th'), name = element('span', shown(line.value));
      th.scope = 'col';
      if (!line.value) th.className = 'no-value';
      th.append(name);
      return th;
    }), element('th', reference + ' by ' + rowName));
    const tableBody = table.createTBody();
    for (const row of grid.rows) {
      const tr = tableBody.insertRow(), label = element('th', shown(row.value));
      label.scope = 'row';
      if (!row.value) label.className = 'no-value';
      tr.append(label);
      for (const column of grid.columns) {
        const cell = grid.cell(row.value, column.value), td = tr.insertCell();
        const missing = !row.value || !column.value;
        if (!cell.target && !cell.reference) continue;
        const name = shown(row.value) + ', ' + shown(column.value) + ': ' + recordCount(cell.target) + ' in ' + target +
          ' (' + percentOf(cell.target) + ')' + ', ' + recordCount(cell.reference) + ' in ' + reference;
        const node = button('', () => inspect({values: [row.value || NONE, column.value || NONE]}));
        node.setAttribute('aria-label', name);
        node.title = name;
        if (cell.target) {
          const square = element('span'), side = Math.max(3, 36 * Math.sqrt(cell.target / largest));
          square.className = 'square ' + (missing ? 'none' : 'band-' + supportBand(cell.reference));
          square.style.width = square.style.height = side + 'px';
          node.append(square, element('small', cellsShow === 'share' ? percentOf(cell.target) : cell.target.toLocaleString()));
          if (!missing && cell.reference < thin) td.className = 'thin';
        } else {
          const ring = element('span');
          ring.className = 'ring';
          node.append(ring);
        }
        td.append(node);
      }
      const margin = tr.insertCell();
      margin.className = 'margin';
      margin.append(bar(row.reference), row.reference.toLocaleString());
    }
    const foot = table.createTFoot().insertRow(), footLabel = element('th', reference + ' by ' + columnName);
    footLabel.scope = 'row';
    foot.append(footLabel);
    for (const column of grid.columns) {
      const td = foot.insertCell();
      td.className = 'margin';
      td.append(bar(column.reference), element('small', column.reference.toLocaleString()));
    }
    foot.insertCell();
    scroll.append(table);
    body.replaceChildren(headline, completeness, legend, scroll, caption);
  }
  const views = {'Support map': supportMap, 'Training coverage': curve, 'Test precedents': testPrecedents,
    'Matched examples': examples, 'Validation misses': performance};
  function show() {
    results.replaceChildren(element('p', 'Records with both taxonomy values · ' +
      index.labeled.map((count,i) => roles[i].value + ' ' + count.toLocaleString() + ' / ' + index.total[i].toLocaleString()).join(' · ')));
    views[view.value]();
  }
  function reset() { selectedCategory = ''; lock = ''; draw = 0; refresh(); }
  split.onchange = () => { configureAxes(); configureRoles(); reset(); };
  category.onchange = () => { configureAxes(); reset(); };
  context.onchange = reset;
  roleBox.onchange = reset;
  view.onchange = refresh;
  panel.addEventListener('change',syncUrl);
  panel.addEventListener('toggle', () => { refresh(); syncUrl(); });
  function restore(control, key) {
    const value = params.get(key);
    if ([...control.options].some(option => option.value === value)) control.value = value;
  }
  restore(split, 'coverageSplit');
  configureAxes();
  restore(category, 'coverageCategory');
  configureAxes();
  restore(context, 'coverageContext');
  configureRoles();
  roles.forEach((role,i) => restore(role, 'coverageRole' + i));
  restore(view, 'coverageView');
  selectedCategory = params.get('coverageValue') ?? '';
  lock = params.get('coverageLock') ?? '';
  const requestedDraw = Number(params.get('coverageSample'));
  draw = Number.isSafeInteger(requestedDraw) && requestedDraw > 0 ? requestedDraw : 0;
  target = params.get('coverageTarget') ?? '';
  const requestedThin = Number(params.get('coverageThin'));
  if (Number.isSafeInteger(requestedThin) && requestedThin > 0) thin = requestedThin;
  if (params.get('coverageCells') === 'share') cellsShow = 'share';
  panel.open = params.has('coverageView');
  function writeParams(out) {
    if (!panel.open) return;
    out.set('coverageView', view.value);
    out.set('coverageSplit', split.value);
    out.set('coverageCategory', category.value);
    out.set('coverageContext', context.value);
    roles.forEach((role,i) => out.set('coverageRole' + i, role.value));
    if (view.value === 'Support map') {
      if (target) out.set('coverageTarget', target);
      if (thin !== 10) out.set('coverageThin', String(thin));
      if (cellsShow !== 'count') out.set('coverageCells', cellsShow);
    }
    if (view.value === 'Matched examples') {
      out.set('coverageValue', selectedCategory);
      if (lock) out.set('coverageLock', lock);
      if (draw) out.set('coverageSample', String(draw));
    }
  }
  return {refresh, writeParams};
}
