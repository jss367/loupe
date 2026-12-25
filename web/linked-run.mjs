// Runs inside the standalone experiment page, using only its embedded resources.
// A checkpoint's evaluation on one split, or null. A checkpoint without named splits has one evaluation, whose
// split is null.
const evaluationOn = (cp, split) => cp.evaluations.find(e => e.split === split) ?? null;
// An evaluation's value or interval ([low, high]) for a metric, or null.
const metricValue = (evaluation, metric) =>
  evaluation && Object.hasOwn(evaluation.metrics ?? {}, metric.id) ? evaluation.metrics[metric.id] : null;
const metricInterval = (evaluation, metric) =>
  evaluation && Object.hasOwn(evaluation.intervals ?? {}, metric.id) ? evaluation.intervals[metric.id] : null;
const shortNumber = value => String(Number(value.toPrecision(5)));
const signed = value => (value > 0 ? '+' : '') + shortNumber(value);
const splitName = split => split ?? 'Unnamed evaluation';
function svg(tag, attributes, text) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  if (text !== undefined) node.textContent = text;
  return node;
}
// Where a value sits from min (0) to max (1), or 0.5 when they are equal.
function fraction(value, min, max) {
  if (min === max) return 0.5;
  // Halving the bounds avoids overflow for measurements near opposite numeric limits.
  if (!Number.isFinite(max - min)) return (value / 2 - min / 2) / (max / 2 - min / 2);
  return (value - min) / (max - min);
}

// One line chart of a metric over steps, for the given checkpoints, or null with fewer than two measured. Checkpoints
// that name inputs are drawn as a tree, one line from each input among the given checkpoints. Without inputs, one line
// joins the checkpoints in step order. `first` and `last` are the steps at the ends of the axis, so charts drawn for
// different groups line up.
function checkpointTrend(checkpoints, metric, split, {first, last, color, label, branching}) {
  const samples = checkpoints.map(cp => {
    const evaluation = evaluationOn(cp, split);
    return {cp, step: cp.step, value: metricValue(evaluation, metric), interval: metricInterval(evaluation, metric)};
  });
  const measured = samples.filter(p => Number.isFinite(p.value));
  if (measured.length < 2) return null;
  const bounds = measured.flatMap(p => p.interval ? [p.value, ...p.interval] : [p.value]);
  const low = bounds.reduce((v, x) => Math.min(v, x), Infinity);
  const high = bounds.reduce((v, x) => Math.max(v, x), -Infinity);
  const plot = svg('svg', {viewBox: '0 0 520 144', role: 'img', 'aria-label': label});
  plot.append(svg('path', {d: 'M75 12V112H488', fill: 'none', stroke: 'var(--line)'}));
  plot.append(svg('text', {x: 70, y: high === low ? 65 : 18, 'text-anchor':'end'}, Number(high.toPrecision(5))));
  if (high !== low) plot.append(svg('text', {x: 70, y: 112, 'text-anchor':'end'}, Number(low.toPrecision(5))));
  const stepX = step => 80 + 400 * fraction(step, first, last);
  for (const step of new Set([first, last]))
    plot.append(svg('text', {x: stepX(step), y: 135, 'text-anchor':'middle'}, 'Step ' + step));
  const valueY = value => 108 - 92 * fraction(value, low, high);
  const at = new Map(measured.map(p => [p.cp.id, {x: stepX(p.step), y: valueY(p.value)}]));
  const line = (a, b) => plot.append(svg('line', {x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: color}));
  if (branching) {
    for (const cp of checkpoints) for (const input of cp.inputs ?? [])
      if (at.has(input) && at.has(cp.id)) line(at.get(input), at.get(cp.id));
  } else {
    let previous;
    for (const point of samples) {
      const here = at.get(point.cp.id);
      if (previous && here) line(previous, here);
      previous = here;
    }
  }
  for (const point of measured) {
    const {x, y} = at.get(point.cp.id);
    if (point.interval)
      plot.append(svg('line', {x1: x, y1: valueY(point.interval[0]), x2: x, y2: valueY(point.interval[1]),
        stroke: color, 'stroke-opacity': 0.5, 'stroke-width': 3}));
    const dot = svg('circle', {cx: x, cy: y, r: 3, fill: color});
    dot.append(svg('title', {}, point.cp.label + ' · step ' + point.step + ' · ' + point.value +
      (point.interval ? ' (' + point.interval.join(' to ') + ')' : '')));
    plot.append(dot);
  }
  return plot;
}

// Keep unknown and conflicting labels distinct from any producer-supplied label of the same name.
const conflictingLabels = Symbol('conflicting labels');
function movementLabel(first, second) {
  const label = row => {
    const value = row.label ?? row.ground_truth;
    return ['string', 'boolean', 'number'].includes(typeof value) && String(value).trim() ? String(value) : null;
  };
  const a = label(first), b = label(second);
  return a !== null && b !== null && a !== b ? conflictingLabels : a ?? b;
}

function showMovement(container, entries, shared, metric, filterRows) {
  const plotted = entries.filter(entry => Number.isFinite(entry.delta));
  container.append(element('h4', metric.label + ' change per example'),
    element('p', entries.length + ' of ' + shared + ' shared examples scored at both checkpoints.'));
  if (plotted.length < entries.length)
    container.append(element('p', (entries.length - plotted.length) + ' changes exceed the numeric range.'));
  if (!plotted.length) return;

  // Use symmetric bounds shared by every label. Give exact ties their own column.
  const limit = plotted.reduce((max, item) => Math.max(max, Math.abs(item.delta)), 0);
  const edges = [...new Set([0, limit * 0.25, limit * 0.5, limit * 0.75, limit])];
  const middle = edges.length - 1;
  const groups = new Map();
  let peak = 0;
  for (const {id, delta, group} of plotted) {
    if (!groups.has(group)) groups.set(group, Array.from({length: 2 * middle + 1}, () => []));
    const band = edges.findIndex(edge => Math.abs(delta) <= edge);
    const bin = groups.get(group)[middle + Math.sign(delta) * band];
    bin.push(id);
    peak = Math.max(peak, bin.length);
  }
  const selection = element('p', '');
  selection.setAttribute('aria-live', 'polite');
  const clear = element('button', 'Show all examples');
  clear.hidden = true;
  let active;
  function select(button, ids) {
    active?.setAttribute('aria-pressed', 'false');
    active = button;
    active?.setAttribute('aria-pressed', 'true');
    selection.textContent = button?.title ?? '';
    clear.hidden = !button;
    filterRows(ids ? new Set(ids) : null);
  }
  clear.onclick = () => {
    active?.focus();
    select(null, null);
  };
  for (const [group, bins] of groups) {
    const chart = element('div', '');
    chart.className = 'movement-chart';
    const name = group === conflictingLabels ? 'Conflicting labels' : group ?? 'Unlabeled';
    if (group !== null || groups.size > 1) chart.append(element('strong', name));
    const bars = element('div', '');
    bars.className = 'movement-bins';
    bins.forEach((ids, index) => {
      const band = Math.abs(index - middle);
      let range = 'No change';
      if (index < middle) range = signed(-edges[band]) + ' ≤ change < ' + signed(-edges[band - 1]);
      if (index > middle) range = signed(edges[band - 1]) + ' < change ≤ ' + signed(edges[band]);
      const button = element('button', ids.length ? String(ids.length) : '');
      button.className = 'movement-bin';
      button.disabled = !ids.length;
      button.title = name + ' · ' + range + ' · ' + ids.length + (ids.length === 1 ? ' example' : ' examples');
      button.setAttribute('aria-label', button.title);
      button.setAttribute('aria-pressed', 'false');
      const bar = element('span', '');
      bar.className = 'movement-bar';
      bar.style.height = ids.length ? Math.max(2, ids.length / peak * 64) + 'px' : '0';
      button.append(bar);
      button.onclick = () => select(button, ids);
      bars.append(button);
    });
    const axis = element('div', '');
    axis.className = 'movement-axis';
    if (limit) axis.append(element('span', signed(-limit)), element('span', '0'), element('span', signed(limit)));
    else axis.append(element('span', 'No change'));
    chart.append(bars, axis);
    container.append(chart);
  }
  container.append(selection, clear);
}

// eslint-disable-next-line no-unused-vars -- loupe.py calls this after pasting the file into the experiment page.
function createLinkedViewer(data) {
  const resources = new Map(data.resources.map(r => [r.id, r]));
  const panel = $('run-resource');
  function resourceButton(id, record, message, label) {
    const button = element('button', label ?? resources.get(id).label);
    button.type = 'button';
    button.onclick = () => openResource(id, record, message);
    return button;
  }
  function messages(row, target) {
    const section = document.createElement('div');
    for (const [i, msg] of row.messages.entries()) {
      const card = document.createElement('article');
      card.append(element('strong', (i + 1) + ' · ' + (msg.role ?? 'Message')));
      if (typeof msg.content === 'string') card.append(element('pre', msg.content));
      if (typeof msg.content !== 'string' || Object.keys(msg).some(k => !['role','content'].includes(k)))
        card.append(disclosure('Message details', msg));
      section.append(card);
      if (i + 1 === target) card.tabIndex = -1;
    }
    return section;
  }
  function openResource(id, record, message) {
    const resource = resources.get(id);
    const heading = element('h3', resource.label);
    heading.tabIndex = -1;
    panel.replaceChildren(heading);
    if (resource.inputs.length) {
      const inputs = element('div', 'Inputs ');
      inputs.append(...resource.inputs.map(input => resourceButton(input)));
      panel.append(inputs);
    }
    const outputs = data.resources.filter(other => other.inputs.includes(id));
    if (outputs.length) {
      const links = element('div', 'Used by ');
      links.append(...outputs.map(other => resourceButton(other.id)));
      panel.append(links);
    }
    for (const cp of data.checkpoints) for (const evaluation of cp.evaluations.filter(e => e.dataset === id)) {
      const named = (data.splits ?? []).length > 1 ? ' · ' + splitName(evaluation.split) : '';
      const button = element('button', 'Compare checkpoint · ' + cp.label + named);
      button.onclick = () => {
        $('checkpoint-split').value = String((data.splits ?? []).indexOf(evaluation.split));
        const picker = $('checkpoint-right');
        picker.value = cp.id;
        picker.onchange();
        picker.focus();
      };
      panel.append(button);
    }
    if (resource.kind === 'gepa') {
      const frame = document.createElement('iframe');
      frame.title = resource.label;
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.srcdoc = resource.page;
      panel.append(frame);
    } else if (resource.kind === 'artifact') {
      panel.append(element('pre', resource.content));
    } else {
      const rows = Object.values(resource.records);
      if (!rows.length) panel.append(element('p', 'No records.'));
      else {
        const picker = document.createElement('select');
        picker.setAttribute('aria-label', 'Dataset record');
        for (const row of rows) picker.add(new Option(row.id, row.id));
        if (record !== undefined) picker.value = record;
        const content = document.createElement('div');
        const display = target => {
          const row = resource.records[picker.value];
          content.replaceChildren(messages(row, target), disclosure('Source record', row));
        };
        picker.onchange = () => display();
        display(message);
        panel.append(picker, content);
      }
    }
    (panel.querySelector('article[tabindex]') ?? heading).focus();
  }
  $('run-resources').append(...data.resources.map(r => resourceButton(r.id)));
  const {metrics, checkpoints} = data;
  const differences = data.differences ?? [];
  const splits = data.splits?.length ? data.splits : [null];
  const intervalName = (data.interval_level ? Math.round(data.interval_level * 1000) / 10 + '% ' : '') + 'interval';
  const checkpointById = new Map(checkpoints.map(cp => [cp.id, cp]));
  const checkpointLabel = new Map(checkpoints.map(cp => [cp.id, cp.label]));
  // Checkpoints by their group, in step order. Checkpoints without a group share a null key when others have one.
  const groups = new Map();
  for (const cp of checkpoints) {
    const key = cp.group ?? null;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(cp);
  }
  const grouped = checkpoints.some(cp => cp.group != null);
  const groupName = key => key ?? 'No group';
  const colors = teamColors([...(data.stage_groups ?? []).map(group => ({group})), ...checkpoints], data.group_colors);
  const groupColor = key => colors.get(key) ?? 'var(--accent)';
  function swatch(key) {
    const mark = element('span', '');
    mark.className = 'group-swatch';
    mark.style.background = groupColor(key);
    return mark;
  }
  // A reported difference between two checkpoints, read in the from → to direction asked for.
  function reported(from, to, metric, split) {
    const matches = d => d.metric === metric.id && (d.split ?? null) === split;
    const same = differences.find(d => matches(d) && d.from === from.id && d.to === to.id);
    if (same) return same;
    const flipped = differences.find(d => matches(d) && d.from === to.id && d.to === from.id);
    return flipped && {...flipped, from: from.id, to: to.id, value: -flipped.value,
      interval: flipped.interval && [-flipped.interval[1], -flipped.interval[0]]};
  }
  function differenceText(item, metric) {
    const range = item.interval ? ', ' + intervalName + ' ' + signed(item.interval[0]) + ' to ' + signed(item.interval[1]) : '';
    const unclear = item.interval && item.interval[0] <= 0 && item.interval[1] >= 0;
    const improved = metric.direction === 'higher' ? item.value > 0 : item.value < 0;
    const verdict = unclear ? 'No clear change' : item.value === 0 ? 'Unchanged' : improved ? 'Improved' : 'Regressed';
    return verdict + ' (' + signed(item.value) + range + ')';
  }
  const section = $('checkpoint-comparison');
  section.hidden = !checkpoints.length;
  if (checkpoints.length) {
    const metricSelect = $('checkpoint-metric'), splitSelect = $('checkpoint-split');
    const left = $('checkpoint-left'), right = $('checkpoint-right');
    for (const metric of metrics) metricSelect.add(new Option(metric.label, metric.id));
    for (const [i, split] of splits.entries()) splitSelect.add(new Option(splitName(split), String(i)));
    $('checkpoint-split-label').hidden = splits.length < 2;
    // The pickers list each group's checkpoints under the group's name.
    for (const picker of [left, right]) {
      for (const [key, members] of groups) {
        const parent = grouped ? Object.assign(document.createElement('optgroup'), {label: groupName(key)}) : picker;
        for (const cp of members) parent.append(new Option(cp.label + ' · step ' + cp.step, cp.id));
        if (grouped) picker.append(parent);
      }
    }
    // By default, compare the first checkpoint with the last one of its own group, or the last one when it is alone.
    const firstGroup = groups.get(checkpoints[0].group ?? null);
    left.value = checkpoints[0].id;
    right.value = (firstGroup.length > 1 ? firstGroup : checkpoints).at(-1).id;
    const head = $('checkpoint-history-head');
    for (const text of grouped ? ['Step', 'Group', 'Checkpoint', 'Inputs', 'Value'] : ['Step', 'Checkpoint', 'Inputs', 'Value'])
      head.append(element('th', text));
    // The metric each group's trend shows, when the researcher picked one there instead of the metric above.
    const groupMetric = new Map();
    let shownMetric;
    function drawTrends(metric, split) {
      const trend = $('checkpoint-trend');
      trend.replaceChildren();
      const axis = {first: checkpoints[0].step, last: checkpoints.at(-1).step,
        branching: checkpoints.some(cp => cp.inputs?.length)};
      if (!grouped) {
        const chart = checkpointTrend(checkpoints, metric, split,
          {...axis, color: 'var(--accent)', label: metric.label + ' by step'});
        if (chart) trend.append(chart);
        return;
      }
      // One chart per group, each on a metric the group measures, on one step axis.
      for (const [key, members] of groups) {
        const panel = document.createElement('div');
        panel.className = 'group-trend';
        const heading = element('h4', groupName(key));
        heading.prepend(swatch(key));
        const measures = m => members.some(cp => Number.isFinite(metricValue(evaluationOn(cp, split), m)));
        const own = metrics.filter(measures);
        const choices = own.length ? own : metrics;
        const picked = choices.find(m => m.id === groupMetric.get(key)) ??
          (choices.includes(metric) ? metric : choices[0]);
        const picker = document.createElement('select');
        picker.setAttribute('aria-label', groupName(key) + ' metric');
        for (const m of choices) picker.add(new Option(m.label, m.id));
        picker.value = picked.id;
        const area = document.createElement('div');
        const draw = chosen => {
          // Each group is a tree only when its own checkpoints name inputs; otherwise its line joins them in step order.
          const branching = members.some(cp => cp.inputs?.length);
          const chart = checkpointTrend(members, chosen, split, {...axis, branching, color: groupColor(key),
            label: groupName(key) + ' · ' + chosen.label + ' by step'});
          area.replaceChildren(chart ?? element('p', 'Fewer than two ' + groupName(key) + ' checkpoints measure ' +
            chosen.label + (splits.length > 1 ? ' on ' + splitName(split) : '') + '.'));
          // An input from another group has no point on this chart, which may show another metric on its own scale,
          // so the chart names those inputs instead of leaving the checkpoint looking disconnected.
          const inputGroup = id => checkpointById.get(id)?.group ?? null;
          const outside = members.flatMap(cp => (cp.inputs ?? []).filter(id => inputGroup(id) !== key)
            .map(id => cp.label + ' ← ' + checkpointLabel.get(id) + ' (' + groupName(inputGroup(id)) + ')'));
          if (outside.length) area.append(element('p', 'Inputs from other groups: ' + outside.join(', ')));
        };
        picker.onchange = () => {
          groupMetric.set(key, picker.value);
          draw(choices.find(m => m.id === picker.value));
        };
        draw(picked);
        panel.append(heading, picker, area);
        trend.append(panel);
      }
    }
    function compare() {
      const metric = metrics[metricSelect.selectedIndex];
      const split = splits[splitSelect.selectedIndex];
      if (metric !== shownMetric) groupMetric.clear();
      shownMetric = metric;
      const a = checkpointById.get(left.value), b = checkpointById.get(right.value);
      const evalA = evaluationOn(a, split), evalB = evaluationOn(b, split);
      const score = values => values && Object.hasOwn(values, metric.id) ? values[metric.id] : null;
      const value = values => score(values) ?? 'Unmeasured';
      const difference = (first, second) => {
        const x = score(first), y = score(second);
        if (x == null || y == null) return 'Unavailable';
        if (x === y) return 'Unchanged';
        const delta = y - x;
        const improved = metric.direction === 'higher' ? y > x : y < x;
        const direction = improved ? 'Improved' : 'Regressed';
        return Number.isFinite(delta) ? direction + ' (' + (delta > 0 ? '+' : '') + Number(delta.toPrecision(6)) + ')' : direction;
      };
      const missing = 'No ' + splitName(split) + ' evaluation';
      const measured = cp => {
        const evaluation = evaluationOn(cp, split);
        if (!evaluation) return missing;
        const range = metricInterval(evaluation, metric);
        return value(evaluation.metrics) + (range ? ' (' + intervalName + ' ' + range.join(' to ') + ')' : '');
      };
      drawTrends(metric, split);
      const history = $('checkpoint-history');
      history.replaceChildren();
      for (const cp of checkpoints) {
        const row = history.insertRow();
        row.insertCell().textContent = cp.step;
        if (grouped) {
          const cell = row.insertCell();
          cell.append(swatch(cp.group ?? null), groupName(cp.group ?? null));
        }
        const inputs = (cp.inputs ?? []).map(id => checkpointLabel.get(id)).join(', ');
        for (const text of [cp.label, inputs, measured(cp)]) row.insertCell().textContent = text;
      }
      const declared = reported(a, b, metric, split);
      $('checkpoint-change').textContent = metric.label + ' · ' + measured(a) + ' → ' + measured(b) + ' · ' +
        (declared ? differenceText(declared, metric) + ', as reported' : difference(evalA?.metrics, evalB?.metrics));
      const listed = differences.filter(d => d.metric === metric.id && (d.split ?? null) === split);
      $('checkpoint-differences').hidden = !listed.length;
      $('checkpoint-difference-rows').replaceChildren();
      for (const item of listed) {
        const row = $('checkpoint-difference-rows').insertRow();
        for (const text of [checkpointLabel.get(item.from), checkpointLabel.get(item.to), differenceText(item, metric)])
          row.insertCell().textContent = text;
      }
      const examples = $('checkpoint-examples');
      examples.replaceChildren();
      const movement = $('checkpoint-movement');
      movement.replaceChildren();
      $('checkpoint-detail').replaceChildren();
      if (!evalA || !evalB) {
        $('checkpoint-coverage').textContent = [[a, evalA], [b, evalB]].filter(([, e]) => !e)
          .map(([cp]) => cp.label + ' has no ' + splitName(split) + ' evaluation').join(' · ');
        return;
      }
      const before = resources.get(evalA.dataset).records, after = resources.get(evalB.dataset).records;
      const shared = Object.keys(before).filter(id => Object.hasOwn(after, id)).length;
      $('checkpoint-coverage').textContent = shared + (shared === 1 ? ' shared example · ' : ' shared examples · ') +
        (Object.keys(before).length - shared) + ' only in ' + a.label + ' · ' +
        (Object.keys(after).length - shared) + ' only in ' + b.label;
      const entries = [];
      const rowsById = new Map();
      for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
        const first = Object.hasOwn(before, id) ? before[id] : null;
        const second = Object.hasOwn(after, id) ? after[id] : null;
        const row = examples.insertRow();
        rowsById.set(id, row);
        const x = score(first?.metrics), y = score(second?.metrics);
        if (x != null && y != null) entries.push({id, delta: y - x, group: movementLabel(first, second)});
        row.insertCell().textContent = id;
        for (const [item, dataset] of [[first, evalA.dataset], [second, evalB.dataset]]) {
          const cell = row.insertCell();
          if (item) cell.append(resourceButton(dataset, id, undefined, 'Inspect · ' + value(item.metrics)));
          else cell.textContent = 'Absent';
        }
        row.insertCell().textContent = difference(first?.metrics, second?.metrics);
        const cell = row.insertCell();
        if (first && second) {
          const button = element('button', 'Compare outputs');
          button.onclick = () => {
            const detail = $('checkpoint-detail');
            const title = element('h4', id);
            title.tabIndex = -1;
            const pair = document.createElement('div');
            pair.className = 'output-pair';
            for (const [cp, item, dataset] of [[a, first, evalA.dataset], [b, second, evalB.dataset]]) {
              const side = document.createElement('div');
              side.append(element('strong', cp.label), messages(item), resourceButton(dataset, id));
              pair.append(side);
            }
            detail.replaceChildren(title, pair);
            title.focus();
          };
          cell.append(button);
        }
      }
      showMovement(movement, entries, shared, metric, ids => {
        for (const [id, row] of rowsById) row.hidden = ids !== null && !ids.has(id);
        $('checkpoint-detail').replaceChildren();
      });
    }
    for (const input of [metricSelect, splitSelect, left, right]) input.onchange = compare;
    compare();
    drawMatchups();
  }

  // The matchup grid: rows are the checkpoints of the group that comes first in every matchup, columns those of the
  // group that comes second, each in step order. A cell shows the selected metric for that pair.
  function drawMatchups() {
    const matchups = data.matchups ?? [];
    const matchupMetrics = data.matchup_metrics ?? [];
    $('matchups').hidden = !matchups.length;
    if (!matchups.length) return;
    const [rowGroup, columnGroup] = matchups[0].checkpoints.map(id => checkpointById.get(id).group);
    // Every checkpoint of either group gets a row or column, so an unplayed one shows as not played instead of vanishing.
    const rows = groups.get(rowGroup), columns = groups.get(columnGroup);
    const picker = $('matchup-metric');
    for (const metric of matchupMetrics) picker.add(new Option(metric.label ?? metric.id, metric.id));
    $('matchup-metric-label').hidden = matchupMetrics.length < 2;
    function draw() {
      const metric = matchupMetrics[picker.selectedIndex];
      const name = metric.label ?? metric.id;
      const cells = new Map(matchups.filter(m => m.metric === metric.id).map(m => [m.checkpoints.join('\n'), m]));
      const values = [...cells.values()].map(m => m.value);
      const low = Math.min(...values), high = Math.max(...values);
      const direction = metric.higher_is_better === true ? 'Higher is better, and darker cells are better.'
        : metric.higher_is_better === false ? 'Lower is better, and darker cells are better.' : 'Darker cells are higher.';
      $('matchup-caption').textContent = name + ' for each ' + rowGroup + ' checkpoint (rows) against each ' +
        columnGroup + ' checkpoint (columns). ' + direction;
      const grid = $('matchup-grid');
      grid.replaceChildren();
      const top = grid.createTHead().insertRow();
      top.append(element('th', rowGroup + ' ↓ · ' + columnGroup + ' →'));
      for (const cp of columns) {
        const th = element('th', cp.label);
        th.scope = 'col';
        th.style.borderTop = '3px solid ' + groupColor(columnGroup);
        top.append(th);
      }
      const body = grid.createTBody();
      for (const rowCp of rows) {
        const row = body.insertRow();
        const th = element('th', rowCp.label);
        th.scope = 'row';
        th.style.borderLeft = '3px solid ' + groupColor(rowGroup);
        row.append(th);
        for (const columnCp of columns) {
          const cell = row.insertCell();
          const item = cells.get(rowCp.id + '\n' + columnCp.id);
          if (!item) {
            cell.textContent = '–';
            cell.title = 'Not played';
            continue;
          }
          // Shade from 8% to 48% by how good the value is, or how high when the metric gives no direction.
          const position = low === high ? 1 : fraction(item.value, low, high);
          const strength = metric.higher_is_better === false ? 1 - position : position;
          cell.style.background = 'color-mix(in srgb, var(--accent) ' + Math.round(8 + 40 * strength) + '%, transparent)';
          const lines = [shortNumber(item.value)];
          if (item.interval) lines.push(item.interval.map(shortNumber).join(' to '));
          if (item.count != null) lines.push('n = ' + item.count);
          const summary = rowCp.label + ' against ' + columnCp.label + ' · ' + name + ' ' + shortNumber(item.value) +
            (item.interval ? ' (' + intervalName + ' ' + item.interval.map(shortNumber).join(' to ') + ')' : '') +
            (item.count != null ? ' · n = ' + item.count : '');
          cell.title = summary;
          const evidence = item.evidence ?? [];
          const holder = evidence.length ? element('button', '') : cell;
          const records = evidence.length + (evidence.length === 1 ? ' evidence record' : ' evidence records');
          if (evidence.length) lines.push(records);
          for (const [i, text] of lines.entries()) holder.append(element(i ? 'small' : 'strong', text));
          if (!evidence.length) continue;
          holder.type = 'button';
          holder.setAttribute('aria-label', summary + ' · ' + records);
          holder.onclick = () => {
            const detail = $('matchup-detail');
            const title = element('h4', rowCp.label + ' against ' + columnCp.label);
            title.tabIndex = -1;
            const list = document.createElement('div');
            list.append(...evidence.map(e => resourceButton(e.dataset, e.record, e.message,
              e.label ?? e.record + (e.message ? ' · message ' + e.message : ''))));
            detail.replaceChildren(title, element('p', summary), list);
            title.focus();
          };
          cell.append(holder);
        }
      }
      $('matchup-detail').replaceChildren();
    }
    picker.onchange = draw;
    draw();
  }
  return resourceButton;
}
