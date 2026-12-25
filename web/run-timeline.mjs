// The time axis of a run's replay: spans of work in rows under their stage, series of numbers, and a cursor at the
// frame on view. A run file declares all of it in `replay` (see "Replay a run on its own stages" in the README), so
// nothing here knows what a stage does or what a series measures.

const least = (values, fallback) => values.reduce((a, b) => Math.min(a, b), fallback);
const most = (values, fallback) => values.reduce((a, b) => Math.max(a, b), fallback);

/** When a span first needs room on the axis: when it started to wait, or when it started. */
const spanFrom = span => span.waited_from ?? span.start;

/**
 * Put spans in as few rows as possible so that no two in a row overlap, counting the time each one waited.
 * @param {any[]} spans
 * @returns {{rows: number, placed: {span: any, row: number}[]}} `placed` is in order of when each span began.
 */
export function packSpans(spans) {
  const ends = [], placed = [];
  for (const span of [...spans].sort((a, b) => spanFrom(a) - spanFrom(b) || a.end - b.end)) {
    let row = ends.findIndex(end => end <= spanFrom(span));
    if (row < 0) row = ends.push(0) - 1;
    ends[row] = span.end;
    placed.push({span, row});
  }
  return {rows: ends.length, placed};
}

/**
 * What a replay puts on its time axis, or null when it has no times.
 * @param {any} replay
 * @param {{id: string}[]} stages the run's stages, in the order their rows are drawn
 */
export function timelineModel(replay, stages) {
  const spans = replay.spans ?? [], series = replay.series ?? [];
  const times = [...replay.steps.map(step => step.at), ...spans.flatMap(span => [spanFrom(span), span.end]),
    ...series.flatMap(item => item.points.map(point => point.at))].filter(Number.isFinite);
  if (!times.length || !replay.steps.every(step => Number.isFinite(step.at))) return null;
  const groups = stages.filter(stage => spans.some(span => span.stage === stage.id))
    .map(stage => ({stage: stage.id, ...packSpans(spans.filter(span => span.stage === stage.id))}));
  return {start: least(times, Infinity), end: most(times, -Infinity), groups, series};
}

/** The last frame at or before a time, counting from 0, or the first frame when the time is before all of them. */
export function frameAt(steps, time) {
  let low = 0, high = steps.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (steps[middle].at <= time) low = middle; else high = middle - 1;
  }
  return low;
}

/** The spans that are waiting or running at a time. A span has ended at its end time. */
export function activeAt(spans, time) {
  return spans.filter(span => spanFrom(span) <= time && time < span.end)
    .map(span => ({span, state: time < span.start ? 'waiting' : 'running'}));
}

/** Round tick positions between two times: steps of 1, 2 or 5 times a power of ten, about `wanted` of them. */
export function timeTicks(start, end, wanted = 8) {
  if (!(end > start)) return [start];
  const rough = (end - start) / wanted, power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map(m => m * power).find(size => size >= rough);
  const ticks = [];
  for (let tick = Math.ceil(start / step) * step; tick <= end + step * 1e-9; tick += step) ticks.push(Number(tick.toPrecision(12)));
  return ticks;
}

/** A number as the axis writes it: at most two decimals, and thousands separated. */
export const plainNumber = value => value.toLocaleString('en-US', {maximumFractionDigits: 2});
/** A time with the axis's unit, such as "17.25 h". */
export const timeText = (value, unit) => plainNumber(value) + (unit ? ' ' + unit : '');

/** The latest point of a series at or before a time, and the best so far when the series names a direction. */
export function seriesAt(item, time) {
  let latest = null, best = null;
  for (const point of item.points) {
    if (point.at > time) break;
    latest = point;
    if (item.best && (!best || (item.best === 'higher' ? point.value > best.value : point.value < best.value))) best = point;
  }
  return {latest, best};
}

// Cut a label short, with an ellipsis, until it is at most `width` wide. A label that is not drawn has no length.
function cutToFit(label, width) {
  let text = label.textContent;
  while (text.length > 1 && label.getComputedTextLength?.() > width) {
    text = text.slice(0, -1);
    label.textContent = text.trimEnd() + '…';
  }
}

const watchers = new WeakMap();
const GUTTER = 170, RIGHT = 16, AXIS = 22, ROW = 12, GROUP_GAP = 8, CHART = 64, CHART_GAP = 30, MIN_WIDTH = 640;

/**
 * Draw the timeline in `container` and list what is in progress in `now`.
 * @param {HTMLElement} container
 * @param {HTMLElement} now
 * @param {any} replay a run's `replay`, with a time on every step
 * @param {{stages: {id: string}[], names: Map<string, string>, colorOf: (stage: string) => string | undefined,
 *   onSeek: (time: number) => void}} options
 * @returns {{setCursor: (time: number | null) => void} | null} null when the replay has no times
 */
export function drawTimeline(container, now, replay, {stages, names, colorOf, onSeek}) {
  const model = timelineModel(replay, stages);
  // A container that held another run's timeline stops redrawing that one.
  watchers.get(container)?.disconnect();
  watchers.delete(container);
  container.replaceChildren();
  now.replaceChildren();
  if (!model) return null;
  const unit = replay.time?.unit ?? '', axisLabel = replay.time?.label ?? 'Time';
  const spans = replay.spans ?? [];
  const node = (tag, attributes = {}, text) => {
    const made = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attributes)) made.setAttribute(key, String(value));
    if (text !== undefined) made.textContent = text;
    return made;
  };
  let cursor = null, parts = null;

  function draw() {
    const width = Math.max(container.clientWidth, MIN_WIDTH), plot = width - GUTTER - RIGHT;
    const range = model.end - model.start || 1;
    const x = time => GUTTER + plot * (time - model.start) / range;
    let y = AXIS;
    const svg = node('svg', {class: 'timeline', role: 'img', width,
      'aria-label': 'Timeline over ' + axisLabel.toLowerCase() + ': ' + spans.length + ' spans of work at '
        + model.groups.length + ' stages and ' + model.series.length + ' series. The Frame slider moves the cursor.'});
    const grid = node('g', {class: 'timeline-grid'}), body = node('g');
    svg.append(grid, body);
    const ticks = timeTicks(model.start, model.end, Math.max(2, Math.floor(plot / 90)));
    for (const tick of ticks) body.append(node('text', {x: x(tick), y: 14, class: 'tick'}, timeText(tick, unit)));
    const axisName = node('text', {x: 0, y: 14, class: 'axis-name'});
    axisName.append(node('tspan', {}, axisLabel), node('title', {}, axisLabel + (unit ? ' (' + unit + ')' : '')));
    body.append(axisName);

    // A row's name at the left of its row, with the whole name as its tooltip.
    // A series writes its highest value at the top right of the gutter, and its name stops short of that number.
    const labels = [{name: axisName, beside: null}];
    const rowName = (text, title, top, beside = null) => {
      const name = node('text', {x: 0, y: top + 10, class: 'row-name'});
      name.append(node('tspan', {}, text), node('title', {}, title));
      labels.push({name, beside});
      return name;
    };
    // What a series reads at the cursor, under its name.
    const readoutAt = top => {
      const readout = node('text', {x: 0, y: top + 26, class: 'readout'});
      readout.append(node('tspan'), node('title'));
      return readout;
    };
    const rects = [];
    for (const group of model.groups) {
      const top = y, color = colorOf(group.stage) ?? 'var(--accent)';
      body.append(rowName(names.get(group.stage) ?? group.stage, names.get(group.stage) ?? group.stage, top));
      body.append(node('rect', {x: GUTTER, y: top - 2, width: plot, height: group.rows * ROW + 3, class: 'band'}));
      for (const {span, row} of group.placed) {
        const held = node('g', {class: 'span' + (span.status ? ' ' + span.status : '')});
        held.style.setProperty('--lane', color);
        const rowTop = top + row * ROW;
        if (span.waited_from !== undefined && span.waited_from < span.start)
          held.append(node('rect', {x: x(span.waited_from), y: rowTop + 3, width: Math.max(1, x(span.start) - x(span.waited_from)),
            height: ROW - 7, class: 'waited'}));
        held.append(node('rect', {x: x(span.start), y: rowTop, width: Math.max(2, x(span.end) - x(span.start)), height: ROW - 2,
          rx: 2, class: 'ran'}));
        const waited = span.waited_from !== undefined && span.waited_from < span.start
          ? ' · waited from ' + timeText(span.waited_from, unit) : '';
        held.append(node('title', {}, span.label + ' · ' + timeText(span.start, unit) + ' to ' + timeText(span.end, unit) + waited
          + (span.status ? ' · ' + span.status : '') + (span.detail ? '\n' + span.detail : '')));
        held.addEventListener('click', event => { event.stopPropagation(); onSeek(span.start); });
        body.append(held);
        rects.push({span, held});
      }
      y += group.rows * ROW + GROUP_GAP;
    }

    const charts = [];
    for (const item of model.series) {
      y += 6;
      const top = y, values = item.points.map(point => point.value).concat(item.limit === undefined ? [] : [item.limit]);
      const low = least(values, Infinity), high = most(values, -Infinity);
      const valueY = value => high === low ? top + CHART / 2 : top + CHART - CHART * (value - low) / (high - low);
      const readout = readoutAt(top), highest = node('text', {x: GUTTER - 6, y: top + 4, class: 'bound'}, plainNumber(high));
      body.append(rowName(item.label, item.label + (item.unit ? ' (' + item.unit + ')' : ''), top, highest), readout);
      body.append(node('rect', {x: GUTTER, y: top - 2, width: plot, height: CHART + 4, class: 'band'}));
      body.append(highest);
      if (high !== low) body.append(node('text', {x: GUTTER - 6, y: top + CHART + 3, class: 'bound'}, plainNumber(low)));
      if (item.limit !== undefined) {
        body.append(node('line', {x1: GUTTER, x2: GUTTER + plot, y1: valueY(item.limit), y2: valueY(item.limit), class: 'limit'}));
        body.append(node('text', {x: GUTTER + plot, y: valueY(item.limit) + (valueY(item.limit) < top + 14 ? 12 : -4), class: 'limit-name'},
          (item.limit_label ?? 'Limit') + ' ' + plainNumber(item.limit)));
      }
      const marker = node('circle', {r: 4.5, class: 'at-cursor'});
      if (item.best) {
        // Each point is a dot, and a stepped line follows the best value so far.
        let best = null, path = '';
        for (const point of item.points) {
          if (!best || (item.best === 'higher' ? point.value > best.value : point.value < best.value)) {
            path += (best ? ' H' + x(point.at) + ' V' : 'M' + x(point.at) + ' ') + valueY(point.value);
            best = point;
          }
        }
        if (best) body.append(node('path', {d: path + ' H' + x(model.end), class: 'best-line'}));
        for (const point of item.points) {
          const dot = node('circle', {cx: x(point.at), cy: valueY(point.value), r: 3, class: 'dot'});
          dot.append(node('title', {}, (point.label ? point.label + ' · ' : '') + plainNumber(point.value)
            + (item.unit ? ' ' + item.unit : '') + ' at ' + timeText(point.at, unit)));
          dot.addEventListener('click', event => { event.stopPropagation(); onSeek(point.at); });
          body.append(dot);
        }
      } else {
        body.append(node('path', {d: 'M' + item.points.map(point => x(point.at) + ' ' + valueY(point.value)).join(' L'), class: 'series-line'}));
      }
      body.append(marker);
      charts.push({item, readout, marker, valueY});
      y += CHART + CHART_GAP - 6;
    }
    const height = y - (model.series.length ? CHART_GAP - 12 : GROUP_GAP - 4);
    for (const tick of ticks) grid.append(node('line', {x1: x(tick), x2: x(tick), y1: AXIS - 4, y2: height}));
    const line = node('line', {y1: AXIS - 6, y2: height, class: 'cursor'});
    svg.append(line);
    svg.setAttribute('height', String(height));
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
    // Pressing anywhere on the plot moves the replay to the last frame at or before that time.
    svg.addEventListener('click', event => {
      const box = svg.getBoundingClientRect(), at = (event.clientX - box.left) * width / box.width;
      if (at >= GUTTER - 4) onSeek(model.start + range * Math.min(1, Math.max(0, (at - GUTTER) / plot)));
    });
    container.replaceChildren(svg);
    for (const {name, beside} of labels)
      cutToFit(name.firstChild, GUTTER - 14 - (beside ? beside.getComputedTextLength?.() + 6 || 0 : 0));
    parts = {x, line, rects, charts};
    place();
  }

  // Move the cursor, fade what has not happened yet, and say what is in progress.
  function place() {
    const {x, line, rects, charts} = parts;
    line.style.display = cursor === null ? 'none' : '';
    if (cursor === null) { now.replaceChildren(); return; }
    line.setAttribute('x1', x(cursor));
    line.setAttribute('x2', x(cursor));
    for (const {span, held} of rects) {
      held.classList.toggle('future', spanFrom(span) > cursor);
      held.classList.toggle('active', spanFrom(span) <= cursor && cursor < span.end);
    }
    for (const {item, readout, marker, valueY} of charts) {
      const {latest, best} = seriesAt(item, cursor), shown = item.best ? best : latest;
      marker.style.display = shown ? '' : 'none';
      if (shown) { marker.setAttribute('cx', x(shown.at)); marker.setAttribute('cy', valueY(shown.value)); }
      const [text, title] = readout.children;
      text.textContent = title.textContent = !shown ? 'None yet' : (item.best ? 'Best ' : '') + plainNumber(shown.value)
        + (item.unit ? ' ' + item.unit : '') + (shown.label ? ' · ' + shown.label : '');
      cutToFit(text, GUTTER - 14);
    }
    const active = activeAt(spans, cursor);
    const heading = document.createElement('strong');
    heading.textContent = 'In progress at ' + timeText(cursor, unit);
    if (!active.length) { now.replaceChildren(heading, ' · Nothing is waiting or running.'); return; }
    const table = document.createElement('table');
    const head = table.createTHead().insertRow();
    for (const text of ['Stage', 'Work', 'State', 'Since']) {
      const cell = document.createElement('th');
      cell.scope = 'col';
      cell.textContent = text;
      head.append(cell);
    }
    const order = new Map(stages.map((stage, index) => [stage.id, index]));
    const rows = table.createTBody();
    for (const {span, state} of active.sort((a, b) => order.get(a.span.stage) - order.get(b.span.stage) || spanFrom(a.span) - spanFrom(b.span))) {
      const row = rows.insertRow();
      row.className = state;
      for (const text of [names.get(span.stage) ?? span.stage, span.label, state === 'waiting' ? 'Waiting' : 'Running',
        timeText(state === 'waiting' ? span.waited_from : span.start, unit)]) row.insertCell().textContent = text;
    }
    const scroll = document.createElement('div');
    scroll.className = 'table-scroll';
    scroll.append(table);
    now.replaceChildren(heading, scroll);
  }

  draw();
  // The chart is drawn at the width it has, so a resized window draws it again.
  let drawnAt = container.clientWidth, pending = 0;
  if (typeof ResizeObserver === 'function') {
    const watcher = new ResizeObserver(() => {
      if (container.clientWidth === drawnAt) return;
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(() => { drawnAt = container.clientWidth; draw(); });
    });
    watcher.observe(container);
    watchers.set(container, watcher);
  }
  return {setCursor(time) { cursor = time; place(); }};
}
