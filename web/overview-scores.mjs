// A recorded replay's validation scores by step: one line per lane for the best score so far, a dot for each
// scored candidate, and a marker at the step on view. Points after that step are faded, so stepping through a run
// shows the score rising and then going flat. Under the chart, a line per lane says where the best came and why the
// run stopped. A dot whose lane names its run links to that candidate in the prompt viewer.
const SVG = 'http://www.w3.org/2000/svg';
const WIDTH = 640, HEIGHT = 210, LEFT = 46, RIGHT = 14, TOP = 10, BOTTOM = 30;

function svg(tag, attributes = {}) {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
  return node;
}

// Three decimals, without trailing zeros, as the replay's own marks write scores.
const score = value => value.toFixed(3).replace(/\.?0+$/, '');

// About `count` round tick values that cover [low, high], at least `least` apart.
export function ticks(low, high, count, least = 0) {
  const span = high - low || 1;
  const raw = Math.max(span / count, least), power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map(f => f * power).find(s => s >= raw) ?? 10 * power;
  const first = Math.ceil(low / step - 1e-9) * step;
  const values = [];
  for (let v = first; v <= high + step * 1e-9; v += step) values.push(Number(v.toFixed(10)));
  return values;
}

// The best score so far, as points to join with horizontal and vertical lines, from the first score to the end.
function bestLine(points, end) {
  const corners = [];
  let best = null;
  for (const point of points) {
    if (best !== null && point.score <= best) continue;
    if (best !== null) corners.push([point.x, best]);
    best = point.score;
    corners.push([point.x, best]);
  }
  if (best !== null && end > corners[corners.length - 1][0]) corners.push([end, best]);
  return corners;
}

// An SVG path joining the corners with horizontal and vertical lines.
function pathData(corners, {x, y}) {
  return corners.map(([cx, cy], i) => (i ? 'H' + x(cx) + 'V' + y(cy) : 'M' + x(cx) + ' ' + y(cy))).join('');
}

const built = new WeakMap();

/**
 * @param {HTMLElement} container
 * @param {{steps: any[], index: number, lanes: Map<any, string>, scores?: any} | null} frame
 * @param {(run: number, candidate: string) => string | null} [promptLink] the prompt viewer's address for a candidate
 */
export function showScoreChart(container, frame, promptLink = () => null) {
  const chart = frame?.scores;
  container.hidden = !chart;
  if (!chart || !frame) {
    container.replaceChildren();
    built.delete(container);
    return;
  }
  let view = built.get(container);
  if (view?.chart !== chart) view = build(container, chart, frame.lanes, promptLink);
  // A step split into parts keeps its whole frame's number, so every part marks the same place.
  const current = frame.steps[frame.index]?.frame ?? frame.index;
  const x = view.x(chart.frames[current] ?? chart.frames[chart.frames.length - 1]);
  view.marker.setAttribute('x1', String(x));
  view.marker.setAttribute('x2', String(x));
  view.clip.setAttribute('width', String(Math.max(0, x - LEFT + 0.5)));
  // Several frames can share a step, so the full line leaves out bests whose candidate has not joined yet.
  for (const [path, lane] of view.paths) {
    path.setAttribute('d', pathData(bestLine(lane.points.filter(point => point.frame <= current), lane.end.x), view));
  }
  for (const [dot, point] of view.dots) dot.classList.toggle('future', point.frame > current);
  for (const panel of view.panels) {
    panel.marker.setAttribute('x1', String(x));
    panel.marker.setAttribute('x2', String(x));
    for (const [dot, point] of panel.dots) dot.classList.toggle('future', point.frame > current);
  }
}

// What a held-out panel says about a lane: the score of the prompt the run returned against the starting prompt's,
// and how many of the other scored candidates beat the starting prompt.
function heldOutSummary(lane) {
  const name = lane.lane ? lane.lane + ': ' : '';
  const {pick, start} = lane;
  if (!pick) return name + 'the run returned no candidate.';
  let text = name + `the prompt the run returned, candidate ${pick.candidate}, `;
  if (pick.score === undefined) text += 'was not scored here';
  else if (!start) text += `scores ${score(pick.score)}; the starting prompt was not scored here`;
  else {
    const side = pick.score > start.score ? 'above' : pick.score < start.score ? 'below' : 'the same as';
    text += `scores ${score(pick.score)}, ${side} the starting prompt's ${score(start.score)}`;
  }
  const others = lane.points.filter(point => point.candidate !== start?.candidate);
  if (start && others.length) {
    text += `. ${others.filter(point => point.score > start.score).length} of ${others.length} scored candidates beat the starting prompt`;
  }
  return text + '.';
}

// One held-out metric's panel: the scored candidates on the validation chart's step axis, the starting prompt's
// score as a dashed line, and the prompt each run returned as a filled dot.
function heldOutPanel(panel, {xAt, xTicks, startLabel, color, promptLink}) {
  const height = 170;
  const values = panel.lanes.flatMap(lane => [...lane.points.map(p => p.score), lane.start?.score, lane.pick?.score])
    .filter(value => value !== undefined && value !== null);
  const pad = Math.max((Math.max(...values) - Math.min(...values)) * 0.08, 0.005);
  const [low, high] = [Math.min(...values) - pad, Math.max(...values) + pad];
  const y = v => TOP + (high - v) / (high - low) * (height - TOP - BOTTOM);
  const plot = svg('svg', {viewBox: `0 0 ${WIDTH} ${height}`, role: 'img', class: 'score-chart held-out-chart'});
  const summary = panel.lanes.map(heldOutSummary);
  plot.setAttribute('aria-label', `${panel.label ?? panel.metric} by step. ${summary.join(' ')}`);
  const axes = svg('g', {class: 'axes'});
  for (const value of ticks(low, high, 4)) {
    axes.append(svg('line', {x1: LEFT, x2: WIDTH - RIGHT, y1: y(value), y2: y(value), class: 'grid'}));
    const label = svg('text', {x: LEFT - 6, y: y(value) + 4, 'text-anchor': 'end'});
    label.textContent = score(value);
    axes.append(label);
  }
  for (const value of xTicks) {
    const label = svg('text', {x: xAt(value), y: height - BOTTOM + 16, 'text-anchor': 'middle'});
    label.textContent = startLabel(value);
    axes.append(label);
  }
  plot.append(axes);
  // Runs that share a starting prompt score share one line, labeled; otherwise each run's line takes its color.
  // A lane whose starting prompt has no score here keeps the others' line from passing as its own.
  const starts = panel.lanes.filter(lane => lane.start);
  const shared = starts.length === panel.lanes.length && new Set(starts.map(lane => lane.start.score)).size === 1;
  for (const lane of shared ? starts.slice(0, 1) : starts) {
    const at = y(lane.start.score);
    plot.append(svg('line', {x1: LEFT, x2: WIDTH - RIGHT, y1: at, y2: at, class: 'start-line',
      stroke: shared ? 'var(--muted)' : color(lane.lane)}));
    if (shared) {
      const label = svg('text', {x: WIDTH - RIGHT, y: at - 5, 'text-anchor': 'end', class: 'start-label'});
      label.textContent = `starting prompt ${score(lane.start.score)}`;
      plot.append(label);
    }
  }
  const dots = [];
  for (const lane of panel.lanes) {
    for (const point of lane.points) {
      const picked = lane.pick?.candidate === point.candidate, started = lane.start?.candidate === point.candidate;
      const dot = svg('circle', {cx: xAt(point.x), cy: y(point.score), r: picked ? 4.5 : 2.5,
        class: picked ? 'dot pick-dot' : 'dot', stroke: color(lane.lane), fill: picked ? color(lane.lane) : 'var(--panel)'});
      const tip = svg('title');
      tip.textContent = (lane.lane ? lane.lane + ' · ' : '') + `candidate ${point.candidate} · ${score(point.score)}`
        + (picked ? ', the prompt the run returned' : started ? ', the starting prompt' : '');
      dot.append(tip);
      const href = lane.run === undefined ? null : promptLink(lane.run, point.candidate);
      if (href) {
        const link = svg('a', {href, class: 'dot-link'});
        link.setAttribute('aria-label', tip.textContent + '. Open its prompt');
        link.append(dot);
        plot.append(link);
      } else plot.append(dot);
      dots.push([dot, point]);
    }
  }
  const marker = svg('line', {y1: TOP, y2: height - BOTTOM, class: 'now'});
  plot.append(marker);
  const heading = document.createElement('strong');
  heading.textContent = `${panel.label ?? panel.metric} by step`;
  const parts = [heading];
  if (panel.note) {
    const note = document.createElement('p');
    note.className = 'held-out-note';
    note.textContent = panel.note;
    parts.push(note);
  }
  const key = document.createElement('ul');
  key.className = 'score-key';
  for (const [i, lane] of panel.lanes.entries()) {
    const item = document.createElement('li');
    if (lane.lane !== undefined) item.style.setProperty('--lane', color(lane.lane));
    else item.classList.add('no-lane');
    item.textContent = summary[i];
    key.append(item);
  }
  const legend = document.createElement('small');
  legend.textContent = 'Filled dots are the prompts the runs returned. The dashed line is the starting prompt\'s score.';
  const section = document.createElement('section');
  section.className = 'held-out';
  section.append(...parts, plot, key, legend);
  return {section, marker, dots};
}

function build(container, chart, lanes, promptLink) {
  const points = chart.lanes.flatMap(lane => lane.points);
  const xs = [...chart.frames, ...chart.lanes.map(lane => lane.end.x)];
  const [xLow, xHigh] = [Math.min(...xs), Math.max(...xs)];
  const scores = points.map(p => p.score);
  const pad = Math.max((Math.max(...scores) - Math.min(...scores)) * 0.08, 0.005);
  const [yLow, yHigh] = [Math.min(...scores) - pad, Math.max(...scores) + pad];
  const x = v => LEFT + (v - xLow) / (xHigh - xLow || 1) * (WIDTH - LEFT - RIGHT);
  const y = v => TOP + (yHigh - v) / (yHigh - yLow) * (HEIGHT - TOP - BOTTOM);
  const color = lane => (lane === undefined ? 'var(--accent)' : lanes.get(lane) || 'var(--ink)');

  const plot = svg('svg', {viewBox: `0 0 ${WIDTH} ${HEIGHT}`, role: 'img', class: 'score-chart'});
  const summary = chart.lanes.map(lane => {
    const best = lane.points.reduce((a, b) => (b.score > a.score ? b : a), lane.points[0]);
    return (lane.lane ? lane.lane + ': ' : '') + (best ? `best ${score(best.score)} ` + (best.x === chart.frames[0] ? 'at the start' : `at step ${best.x}`) : 'no scores')
      + (lane.end.reason ? ', ' + lane.end.reason : '');
  });
  plot.setAttribute('aria-label', `${chart.metric} by step. ${summary.join('. ')}.`);
  const clipId = 'score-past-' + Math.random().toString(36).slice(2);
  const clip = svg('rect', {x: LEFT, y: 0, width: 0, height: HEIGHT});
  const defs = svg('defs');
  const clipPath = svg('clipPath', {id: clipId});
  clipPath.append(clip);
  defs.append(clipPath);
  plot.append(defs);

  const axes = svg('g', {class: 'axes'});
  for (const value of ticks(yLow, yHigh, 6)) {
    axes.append(svg('line', {x1: LEFT, x2: WIDTH - RIGHT, y1: y(value), y2: y(value), class: 'grid'}));
    const label = svg('text', {x: LEFT - 6, y: y(value) + 4, 'text-anchor': 'end'});
    label.textContent = score(value);
    axes.append(label);
  }
  // Steps are whole numbers, so the step axis has no ticks between them.
  const xTicks = ticks(xLow, xHigh, 8, 1);
  const startLabel = value => (value === xLow && chart.frames[0] === xLow ? 'start' : String(value));
  for (const value of xTicks) {
    const label = svg('text', {x: x(value), y: HEIGHT - BOTTOM + 16, 'text-anchor': 'middle'});
    label.textContent = startLabel(value);
    axes.append(label);
  }
  const xName = svg('text', {x: WIDTH - RIGHT, y: HEIGHT - 2, 'text-anchor': 'end'});
  xName.textContent = 'step';
  axes.append(xName);
  plot.append(axes);

  // Each lane's best line is drawn faded across the whole run, and again in full up to the step on view.
  const dots = [], paths = [];
  let linked = false;
  for (const past of [false, true]) {
    const layer = svg('g', past ? {'clip-path': `url(#${clipId})`} : {class: 'future'});
    for (const lane of chart.lanes) {
      const corners = bestLine(lane.points, lane.end.x);
      if (!corners.length) continue;
      const path = svg('path', {d: pathData(corners, {x, y}), class: 'best', stroke: color(lane.lane)});
      layer.append(path);
      if (past) paths.push([path, lane]);
      // A short upright stroke where the run ended.
      const [endX, endY] = corners[corners.length - 1];
      layer.append(svg('line', {x1: x(endX), x2: x(endX), y1: y(endY) - 6, y2: y(endY) + 6, class: 'end', stroke: color(lane.lane)}));
    }
    plot.append(layer);
  }
  for (const lane of chart.lanes) {
    for (const point of lane.points) {
      const dot = svg('circle', {cx: x(point.x), cy: y(point.score), r: point.best ? 3.5 : 2.5,
        class: point.best ? 'dot best-dot' : 'dot', stroke: color(lane.lane), fill: point.best ? color(lane.lane) : 'var(--panel)'});
      const tip = svg('title');
      tip.textContent = (lane.lane ? lane.lane + ' · ' : '') + `candidate ${point.candidate} · `
        + (point.x === chart.frames[0] ? 'start' : `step ${point.x}`) + ` · ${score(point.score)}`
        + (point.best ? ', a new best' : '');
      dot.append(tip);
      const href = lane.run === undefined ? null : promptLink(lane.run, point.candidate);
      if (href) {
        // A link around the dot opens the candidate's prompt, so it also takes the keyboard and a new-tab click.
        const link = svg('a', {href, class: 'dot-link'});
        link.setAttribute('aria-label', tip.textContent + '. Open its prompt');
        tip.textContent += '. Click to open its prompt.';
        link.append(dot);
        plot.append(link);
        linked = true;
      } else plot.append(dot);
      dots.push([dot, point]);
    }
  }
  const marker = svg('line', {y1: TOP, y2: HEIGHT - BOTTOM, class: 'now'});
  plot.append(marker);

  const heading = document.createElement('strong');
  heading.textContent = `${chart.metric} by step`;
  const key = document.createElement('ul');
  key.className = 'score-key';
  for (const [i, lane] of chart.lanes.entries()) {
    const item = document.createElement('li');
    if (lane.lane !== undefined) item.style.setProperty('--lane', color(lane.lane));
    else item.classList.add('no-lane');
    item.textContent = summary[i] + '.';
    key.append(item);
  }
  // An image's contents are hidden from assistive technology, so a chart whose dots are links is a labeled group.
  if (linked) plot.setAttribute('role', 'group');
  const note = document.createElement('small');
  note.textContent = 'Filled dots are new bests. The line is the best score so far; later steps are faded.'
    + (linked ? ' Click a dot to open its prompt.' : '');
  const panels = (chart.held_out || []).map(panel => heldOutPanel(panel, {xAt: x, xTicks, startLabel, color, promptLink}));
  // A run without validation scores has only its held-out panels to show, on the same step axis.
  const validation = points.length ? [heading, plot, key, note] : [];
  container.replaceChildren(...validation, ...panels.map(panel => panel.section));
  const view = {chart, x, y, marker, clip, dots, paths, panels};
  built.set(container, view);
  return view;
}
