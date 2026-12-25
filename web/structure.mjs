// The Structure tab: the steps of the open trajectory as a tree, a timeline,
// a flame graph, or a graph of which step follows which.
import {MAX_GRAPH_NODES, formatDuration, spanKinds, spanRows, stepGraph, timeTicks, trajectorySteps} from './structure-model.mjs';
import {esc} from './reader-format.mjs';
import {storePreference} from './reader-state.mjs';
import {jumpToMessage} from './conversation.mjs';

/** @import {Span, SpanNode} from './structure-model.mjs' */

const VIEWS = [['tree', 'Tree'], ['timeline', 'Timeline'], ['flame', 'Flame graph'], ['graph', 'Graph']];
const KIND_COLORS = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#6250d6', '#e34948', '#008300'];
const SVG = 'http://www.w3.org/2000/svg';

const stored = key => { try { return localStorage.getItem(key); } catch { return null; } };
const view = {
  name: VIEWS.some(([name]) => name === stored('loupe-structure-view')) ? stored('loupe-structure-view') : 'tree',
  aggregate: stored('loupe-graph-mode') !== 'unrolled',
  // What belongs to the open trajectory: its collapsed spans, the selected span or graph node, and the flame graph's zoom.
  record: null, collapsed: new Set(), selected: null, zoom: null,
};

const plural = (count, word) => count.toLocaleString() + ' ' + word + (count === 1 ? '' : 's');
const messageLink = index => {
  const button = document.createElement('button');
  button.className = 'tool-connection span-message';
  button.textContent = 'Message ' + (index + 1);
  button.onclick = event => { event.stopPropagation(); jumpToMessage(index); };
  return button;
};

function kindColors(spans) {
  const kinds = spanKinds(spans);
  return new Map(kinds.map((kind, index) => [kind, KIND_COLORS[index % KIND_COLORS.length]]));
}

// One line describing a span: its kind, how long it took, tokens, cost, and error.
function spanFacts(span, steps) {
  const facts = [];
  if (span.kind) facts.push(span.kind);
  if (steps.timed) facts.push(formatDuration(span.end - span.start) + ' at ' + formatDuration(span.start - steps.begin));
  if (span.tokens !== null) facts.push(plural(span.tokens, 'token'));
  if (span.cost !== null) facts.push('$' + span.cost.toFixed(span.cost < 0.01 ? 4 : 2));
  return facts.join(' · ');
}

export function renderStructure(inner, record) {
  const messages = record.display_messages ?? record.trajectory.messages;
  if (view.record !== record.id) Object.assign(view, {record: record.id, collapsed: new Set(), selected: null, zoom: null});
  const steps = trajectorySteps(record.trajectory, messages);
  const colors = kindColors(steps.spans);
  const root = document.createElement('div');
  root.className = 'structure';
  inner.append(root);

  const bar = document.createElement('div');
  bar.className = 'structure-bar';
  const choices = document.createElement('div');
  choices.className = 'segmented';
  choices.setAttribute('role', 'group');
  choices.setAttribute('aria-label', 'Structure view');
  for (const [name, label] of VIEWS) {
    const button = document.createElement('button');
    button.textContent = label;
    button.dataset.view = name;
    button.setAttribute('aria-pressed', String(view.name === name));
    button.classList.toggle('selected', view.name === name);
    button.onclick = () => { view.name = name; storePreference('loupe-structure-view', name); redraw(); };
    choices.append(button);
  }
  bar.append(choices);
  if (view.name === 'graph') {
    const mode = document.createElement('div');
    mode.className = 'segmented';
    mode.setAttribute('role', 'group');
    mode.setAttribute('aria-label', 'Graph nodes');
    for (const [aggregate, label] of /** @type {[boolean, string][]} */ ([[true, 'One node per name'], [false, 'One node per step']])) {
      const button = document.createElement('button');
      button.textContent = label;
      button.setAttribute('aria-pressed', String(view.aggregate === aggregate));
      button.classList.toggle('selected', view.aggregate === aggregate);
      button.onclick = () => { view.aggregate = aggregate; view.selected = null; storePreference('loupe-graph-mode', aggregate ? null : 'unrolled'); redraw(); };
      mode.append(button);
    }
    bar.append(mode);
  }
  root.append(bar);

  const summary = document.createElement('p');
  summary.className = 'structure-summary';
  const parts = [plural(steps.spans.length, 'step')];
  if (steps.depth > 1) parts.push(plural(steps.depth, 'level'));
  if (steps.timed) parts.push(formatDuration(steps.end - steps.begin));
  if (steps.tokens !== null) parts.push(plural(steps.tokens, 'token'));
  if (steps.cost !== null) parts.push('$' + steps.cost.toFixed(2));
  if (steps.errors) parts.push(plural(steps.errors, 'error'));
  summary.textContent = parts.join(' · ') + (steps.source === 'record' ? ' · from the record’s spans' : ' · read from the messages')
    + (steps.skipped ? ' · ' + plural(steps.skipped, 'span') + ' skipped without a unique id' : '');
  root.append(summary);

  if (colors.size > 1 || [...colors.keys()].some(Boolean)) {
    const key = document.createElement('div');
    key.className = 'structure-key';
    key.setAttribute('aria-label', 'Kinds of step');
    for (const [kind, color] of colors) {
      const item = document.createElement('span');
      item.innerHTML = '<i style="background:' + color + '"></i>' + esc(kind || 'no kind');
      key.append(item);
    }
    root.append(key);
  }

  const body = document.createElement('div');
  body.className = 'structure-body';
  root.append(body);
  const details = document.createElement('div');
  details.className = 'span-details';
  details.setAttribute('aria-live', 'polite');
  root.append(details);

  function redraw() {
    inner.replaceChildren();
    renderStructure(inner, record);
  }
  function select(id) {
    view.selected = id;
    for (const node of body.querySelectorAll('[data-span]')) node.classList.toggle('selected', node.getAttribute('data-span') === id);
    showDetails();
  }
  function showDetails() {
    details.replaceChildren();
    if (view.selected === null) return;
    if (view.name === 'graph' && view.aggregate) return showNodeDetails();
    const span = steps.spans.find(span => span.id === view.selected);
    if (!span) return;
    const title = document.createElement('b');
    title.textContent = span.name;
    const facts = document.createElement('span');
    facts.textContent = spanFacts(span, steps);
    details.append(title, facts);
    if (span.error) {
      const error = document.createElement('span');
      error.className = 'span-error';
      error.textContent = 'Error: ' + span.error;
      details.append(error);
    }
    if (view.name === 'flame' && steps.timed && span.end > span.start) {
      const zoom = document.createElement('button');
      zoom.textContent = 'Zoom to this step';
      zoom.onclick = () => { view.zoom = [span.start, span.end]; redraw(); };
      details.append(zoom);
    }
    if (span.message !== null) details.append(messageLink(span.message));
  }
  function showNodeDetails() {
    const node = stepGraph(steps.roots, {aggregate: true}).nodes.find(node => node.key === view.selected);
    if (!node) return;
    const title = document.createElement('b');
    title.textContent = node.name;
    const facts = document.createElement('span');
    const total = steps.timed ? node.spans.reduce((sum, span) => sum + span.end - span.start, 0) : null;
    facts.textContent = [node.kind, plural(node.spans.length, 'step'), total !== null ? formatDuration(total) + ' in all' : ''].filter(Boolean).join(' · ');
    details.append(title, facts);
    const indexes = [...new Set(node.spans.map(span => span.message).filter(index => index !== null))];
    for (const index of indexes.slice(0, 30)) details.append(messageLink(index));
    if (indexes.length > 30) details.append(document.createTextNode('and ' + plural(indexes.length - 30, 'more message')));
  }

  if (!steps.spans.length) {
    body.innerHTML = '<div class="empty"><b>No steps found</b>This trajectory has no assistant messages and no <code>spans</code> field.</div>';
    return;
  }
  if ((view.name === 'timeline' || view.name === 'flame') && !steps.timed) {
    body.innerHTML = '<div class="empty"><b>No timing recorded</b>' + (steps.source === 'record'
      ? 'The timeline and flame graph need a <code>start</code> time on every span.'
      : 'The timeline and flame graph need a <code>timestamp</code> on every message, or a <code>spans</code> field with start and end times.') + '</div>';
    return;
  }
  if (view.name === 'tree') renderTree(body, steps, colors, select, redraw);
  else if (view.name === 'timeline') renderTimeline(body, steps, colors, select, redraw);
  else if (view.name === 'flame') renderFlame(body, steps, colors, select, redraw);
  else renderGraph(body, steps, colors, select);
  if (view.selected !== null) select(view.selected);
}

// A toggle that shows or hides a span's children.
function toggle(node, redraw) {
  const button = document.createElement('button');
  button.className = 'span-toggle';
  if (!node.children.length) { button.disabled = true; button.setAttribute('aria-hidden', 'true'); button.tabIndex = -1; return button; }
  const open = !view.collapsed.has(node.span.id);
  button.textContent = open ? '▾' : '▸';
  button.setAttribute('aria-expanded', String(open));
  button.setAttribute('aria-label', (open ? 'Hide ' : 'Show ') + plural(node.children.length, 'step') + ' inside ' + node.span.name);
  button.onclick = event => {
    event.stopPropagation();
    if (open) view.collapsed.add(node.span.id); else view.collapsed.delete(node.span.id);
    redraw();
  };
  return button;
}

function rowLabel(node, colors) {
  const label = document.createElement('button');
  label.className = 'span-label';
  label.dataset.span = node.span.id;
  label.innerHTML = '<i class="span-swatch" style="background:' + colors.get(node.span.kind) + '"></i><span class="span-name">' + esc(node.span.name) + '</span>';
  if (node.span.error) label.classList.add('failed');
  return label;
}

// The tree: one row per step, indented under the step it belongs to.
function renderTree(body, steps, colors, select, redraw) {
  const list = document.createElement('div');
  list.className = 'span-tree';
  list.setAttribute('role', 'list');
  for (const node of spanRows(steps.roots, view.collapsed)) {
    const row = document.createElement('div');
    row.className = 'span-row';
    row.setAttribute('role', 'listitem');
    row.style.setProperty('--depth', String(node.depth));
    const label = rowLabel(node, colors);
    label.onclick = () => select(node.span.id);
    const facts = document.createElement('span');
    facts.className = 'span-facts';
    facts.textContent = spanFacts(node.span, steps) + (node.children.length ? ' · ' + plural(node.children.length, 'step') + ' inside' : '');
    row.append(toggle(node, redraw), label, facts);
    if (node.span.error) {
      const error = document.createElement('span');
      error.className = 'span-error';
      error.textContent = 'Error';
      error.title = node.span.error;
      row.append(error);
    }
    if (node.span.message !== null) row.append(messageLink(node.span.message));
    list.append(row);
  }
  body.append(list);
}

// A time axis: tick labels as the time since the trajectory began.
function axis(begin, length) {
  const scale = document.createElement('div');
  scale.className = 'time-axis';
  for (const tick of timeTicks(length)) {
    const mark = document.createElement('span');
    mark.style.left = (100 * tick / length) + '%';
    mark.classList.toggle('end', tick / length > 0.9);
    mark.textContent = tick + begin === 0 ? '0' : formatDuration(tick + begin);
    scale.append(mark);
  }
  return scale;
}

// The timeline: the tree's rows, each with a bar from its start to its end.
function renderTimeline(body, steps, colors, select, redraw) {
  const length = Math.max(steps.end - steps.begin, 1);
  const grid = document.createElement('div');
  grid.className = 'span-timeline';
  const head = document.createElement('div');
  head.className = 'timeline-row timeline-head';
  const corner = document.createElement('span');
  corner.textContent = 'Step';
  const track = document.createElement('div');
  track.className = 'timeline-track';
  track.append(axis(0, length));
  head.append(corner, track);
  grid.append(head);
  for (const node of spanRows(steps.roots, view.collapsed)) {
    const row = document.createElement('div');
    row.className = 'timeline-row';
    const name = document.createElement('div');
    name.className = 'timeline-name';
    name.style.setProperty('--depth', String(node.depth));
    const label = rowLabel(node, colors);
    label.onclick = () => select(node.span.id);
    name.append(toggle(node, redraw), label);
    const lane = document.createElement('div');
    lane.className = 'timeline-track';
    const span = node.span, bar = document.createElement('button');
    bar.className = 'timeline-bar' + (span.error ? ' failed' : '');
    bar.dataset.span = span.id;
    bar.style.left = (100 * (span.start - steps.begin) / length) + '%';
    bar.style.width = (100 * (span.end - span.start) / length) + '%';
    bar.style.background = colors.get(span.kind);
    bar.title = span.name + ' · ' + spanFacts(span, steps);
    bar.setAttribute('aria-label', bar.title);
    bar.onclick = () => select(span.id);
    const time = document.createElement('span');
    time.className = 'timeline-time';
    time.textContent = formatDuration(span.end - span.start);
    const startShare = 100 * (span.start - steps.begin) / length, endShare = 100 * (span.end - steps.begin) / length;
    if (endShare <= 85) time.style.left = 'calc(' + endShare + '% + 4px)';
    else if (startShare >= 15) time.style.right = 'calc(' + (100 - startShare) + '% + 4px)';
    else { time.classList.add('inside'); time.style.right = 'calc(' + (100 - endShare) + '% + 4px)'; }
    lane.append(bar, time);
    row.append(name, lane);
    grid.append(row);
  }
  body.append(grid);
}

// The flame graph: one band per level, each step as wide as its share of the
// time shown, under the step it belongs to. Zooming shows one step's time.
function renderFlame(body, steps, colors, select, redraw) {
  const [from, to] = view.zoom ?? [steps.begin, steps.end];
  const length = Math.max(to - from, 1);
  if (view.zoom) {
    const reset = document.createElement('button');
    reset.className = 'flame-reset';
    reset.textContent = 'Show the whole trajectory';
    reset.onclick = () => { view.zoom = null; redraw(); };
    body.append(reset);
  }
  const chart = document.createElement('div');
  chart.className = 'flame';
  chart.style.setProperty('--levels', String(steps.depth));
  chart.append(axis(from - steps.begin, length));
  const frames = document.createElement('div');
  frames.className = 'flame-frames';
  for (const node of spanRows(steps.roots)) {
    const span = node.span;
    if (span.end < from || span.start > to) continue;
    const left = Math.max(span.start, from), right = Math.min(span.end, to);
    const frame = document.createElement('button');
    frame.className = 'flame-frame' + (span.error ? ' failed' : '');
    frame.dataset.span = span.id;
    frame.style.left = (100 * (left - from) / length) + '%';
    frame.style.width = (100 * (right - left) / length) + '%';
    frame.style.top = (node.depth * 24) + 'px';
    frame.style.setProperty('--kind', colors.get(span.kind));
    frame.textContent = span.name;
    frame.title = span.name + ' · ' + spanFacts(span, steps);
    frame.setAttribute('aria-label', frame.title);
    frame.onclick = () => select(span.id);
    frame.ondblclick = () => { if (span.end > span.start) { view.zoom = [span.start, span.end]; redraw(); } };
    frames.append(frame);
  }
  chart.append(frames);
  body.append(chart);
}

const svg = (name, attributes = {}) => {
  const node = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  return node;
};

// The graph: nodes in a column in the order they first run, each step's arrow
// to the step after it, and an arrow from a step into the first step inside it.
// Arrows to a later node curve on the right; arrows back to an earlier node,
// which close a loop, curve dashed on the left.
function renderGraph(body, steps, colors, select) {
  const graph = stepGraph(steps.roots, {aggregate: view.aggregate});
  const ROW = 46, HEIGHT = 30, WIDTH = 230, INDENT = 18;
  // Arrows back curve left of the nodes and long arrows forward right of them, each as far out as its longest arrow needs.
  const reach = direction => Math.max(0, ...graph.edges.filter(edge => edge.direction === direction).map(edge => Math.abs(index(edge.to) - index(edge.from))));
  const back = reach('back'), forward = reach('forward');
  const left = back ? 40 + Math.min(back, 12) * 10 : 12;
  const deepest = Math.max(0, ...graph.nodes.map(node => node.depth));
  const right = left + deepest * INDENT + WIDTH;
  const width = right + Math.max(44, forward > 1 ? 50 + Math.min(forward, 12) * 14 : 0);
  const height = graph.nodes.length * ROW + 10;
  function index(key) { return graph.nodes.findIndex(node => node.key === key); }
  const box = key => {
    const at = index(key), node = graph.nodes[at];
    const x = left + node.depth * INDENT;
    return {x, y: 8 + at * ROW, right: x + WIDTH, middle: 8 + at * ROW + HEIGHT / 2};
  };
  const most = Math.max(1, ...graph.edges.map(edge => edge.count));
  const picture = svg('svg', {class: 'step-graph', width, height, viewBox: '0 0 ' + width + ' ' + height, role: 'img'});
  picture.setAttribute('aria-label', (view.aggregate ? 'Graph of ' + plural(graph.nodes.length, 'step name') : 'Graph of ' + plural(graph.nodes.length, 'step')) + ' and ' + plural(graph.edges.length, 'connection'));
  const defs = svg('defs');
  for (const [id, dash] of [['arrow', false], ['arrow-back', true]]) {
    const marker = svg('marker', {id: 'structure-' + id, viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 8, markerHeight: 8, markerUnits: 'userSpaceOnUse', orient: 'auto-start-reverse'});
    marker.append(svg('path', {d: 'M0,0 L8,4 L0,8 z', class: dash ? 'edge-head back' : 'edge-head'}));
    defs.append(marker);
  }
  picture.append(defs);
  const edges = svg('g', {class: 'graph-edges'});
  for (const edge of graph.edges) {
    const a = box(edge.from), b = box(edge.to);
    const weight = 1 + 3 * Math.log(edge.count) / Math.log(most + 1);
    let d, labelX, labelY;
    if (edge.direction === 'self') {
      d = `M${a.right},${a.middle - 7} C${a.right + 34},${a.middle - 22} ${a.right + 34},${a.middle + 22} ${a.right},${a.middle + 7}`;
      labelX = a.right + 30; labelY = a.middle + 4;
    } else if (edge.direction === 'forward' && index(edge.to) === index(edge.from) + 1) {
      const x = Math.max(a.x, b.x) + 24;
      d = `M${x},${a.y + HEIGHT} L${x},${b.y}`;
      labelX = x + 6; labelY = (a.y + HEIGHT + b.y) / 2 + 4;
    } else if (edge.direction === 'forward') {
      const bulge = right + 18 + Math.min(Math.abs(index(edge.to) - index(edge.from)), 12) * 14;
      d = `M${a.right},${a.middle} C${bulge},${a.middle} ${bulge},${b.middle} ${b.right},${b.middle}`;
      labelX = a.right + 0.75 * (bulge - a.right) + 4; labelY = (a.middle + b.middle) / 2 + 4;
    } else {
      const bulge = left - 14 - Math.min(Math.abs(index(edge.to) - index(edge.from)), 12) * 10;
      d = `M${a.x},${a.middle} C${bulge},${a.middle} ${bulge},${b.middle} ${b.x},${b.middle}`;
      labelX = a.x + 0.75 * (bulge - a.x) - 4; labelY = (a.middle + b.middle) / 2 + 4;
    }
    const path = svg('path', {d, class: 'graph-edge ' + edge.direction + (edge.calls ? ' calls' : ''), 'stroke-width': weight.toFixed(2),
      'marker-end': 'url(#structure-' + (edge.direction === 'back' ? 'arrow-back' : 'arrow') + ')'});
    const title = svg('title');
    const from = graph.nodes[index(edge.from)].name, to = graph.nodes[index(edge.to)].name;
    title.textContent = (edge.calls ? from + ' starts with ' + to : to + ' follows ' + from) + (edge.count > 1 ? ', ' + plural(edge.count, 'time') : '');
    path.append(title);
    edges.append(path);
    if (view.aggregate && edge.count > 1) {
      const label = svg('text', {x: labelX, y: labelY, class: 'edge-count', 'text-anchor': edge.direction === 'back' ? 'end' : 'start'});
      label.textContent = '×' + edge.count.toLocaleString();
      edges.append(label);
    }
  }
  picture.append(edges);
  const nodes = svg('g', {class: 'graph-nodes'});
  for (const node of graph.nodes) {
    const at = box(node.key);
    const group = svg('g', {class: 'graph-node', tabindex: 0, role: 'button', 'data-span': node.key});
    const span = node.spans[0];
    const duration = steps.timed ? node.spans.reduce((sum, item) => sum + item.end - item.start, 0) : null;
    const facts = view.aggregate ? '×' + node.spans.length.toLocaleString() + (duration !== null ? ' · ' + formatDuration(duration) : '')
      : (duration !== null ? formatDuration(duration) : '') + (span.message !== null ? (duration !== null ? ' · ' : '') + 'message ' + (span.message + 1) : '');
    group.setAttribute('aria-label', node.name + (node.kind ? ', ' + node.kind : '') + (facts ? ', ' + facts : ''));
    group.append(svg('rect', {x: at.x, y: at.y, width: WIDTH, height: HEIGHT, rx: 6, class: 'node-box' + (node.spans.some(item => item.error) ? ' failed' : '')}));
    group.append(svg('rect', {x: at.x, y: at.y, width: 5, height: HEIGHT, rx: 2, fill: colors.get(node.kind)}));
    const name = svg('text', {x: at.x + 12, y: at.middle + 4, class: 'node-name'});
    name.textContent = node.name.length > 26 ? node.name.slice(0, 25) + '…' : node.name;
    const count = svg('text', {x: at.right - 8, y: at.middle + 4, class: 'node-facts', 'text-anchor': 'end'});
    count.textContent = facts;
    const title = svg('title');
    title.textContent = node.name + (node.kind ? ' (' + node.kind + ')' : '');
    group.append(name, count, title);
    const choose = () => select(node.key);
    group.addEventListener('click', choose);
    group.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(); } });
    nodes.append(group);
  }
  picture.append(nodes);
  const frame = document.createElement('div');
  frame.className = 'graph-frame';
  frame.append(picture);
  body.append(frame);
  if (graph.truncated) {
    const note = document.createElement('p');
    note.className = 'structure-summary';
    note.textContent = 'The graph shows the first ' + MAX_GRAPH_NODES.toLocaleString() + (view.aggregate ? ' step names.' : ' steps. Choose One node per name to see every step.');
    body.append(note);
  }
}
