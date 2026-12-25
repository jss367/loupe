// One renderer for the pipeline diagram on both Oversight pages (overview.mjs and oversight.mjs). A stage of a given
// kind and team looks the same on each page: its shape, its team color, its connections, and how it looks when it is
// selected or unused. The styles are in stage-diagram.css. Stage names, kinds, teams, and connections all come from
// the data, so keep one experiment's identifiers out of this file.
// loupe.py pastes this file into the standalone run page, in one scope with that page's other scripts. A top-level
// name here must not repeat a top-level name in one of them; tests/test_check.py checks that.

export const STAGE_SIZE = {width: 150, height: 60};
// The kinds a stage can declare, and what the key calls each shape. A stage without a known kind is a plain rectangle.
export const STAGE_KINDS = new Map([
  ['model', 'Model or agent'], ['prompt', 'Prompt'], ['data', 'Data'], ['process', 'Process'],
]);
// The diagram shrinks to fit its space down to `min` of its drawn size, where a stage's name is still about 9px
// tall, and grows up to `max`. Below `min` it scrolls sideways.
export const DIAGRAM_SCALE = {min: 0.7, max: 1.2};
// Team colors in the order teams first appear, for teams the data gives no color.
const TEAM_PALETTE = ['#ce603e', '#16858c', '#785db1', '#b5830d', '#3f8f4f', '#c4508c'];
// `loop` is the space between two lanes, for loops and for connections that pass a stage. A lane stays `laneAbove`
// over the row under it, clear of the labels there, and `laneBelow` under the row over it. `port` is the space
// between two connections on a stage's top or bottom edge.
const AUTO_LAYOUT = {gapX: 44, gapY: 26, pad: 18, loop: 8, laneAbove: 30, laneBelow: 14, port: 14};
// The width of the outline around a connection label's letters, as `.edge-label text` sets it in stage-diagram.css.
const LABEL_OUTLINE = 4;

export const stageKey = id => JSON.stringify([id]);
export const edgeKey = (from, to) => JSON.stringify([from, to]);
const nonEmptyText = value => typeof value === 'string' && value.trim().length > 0;
export const stageLabel = stage => nonEmptyText(stage.label) ? stage.label : stage.id;

/**
 * The color of each team (a stage's `group`), in the order teams first appear. A team takes the six-digit hex color
 * that `declared` gives it, or else the next color of the palette.
 * @param {any[]} stages
 * @param {Record<string, unknown>} [declared]
 * @returns {Map<string, string>}
 */
export function teamColors(stages, declared) {
  const colors = new Map();
  for (const {group} of stages) {
    if (!nonEmptyText(group) || colors.has(group)) continue;
    const own = declared && Object.hasOwn(declared, group) ? declared[group] : null;
    colors.set(group, typeof own === 'string' && /^#[0-9a-f]{6}$/i.test(own) ? own
      : TEAM_PALETTE[colors.size % TEAM_PALETTE.length]);
  }
  return colors;
}

/**
 * The connections that the stages declare in `next`. An entry is a stage ID or {to, label, description, loop, path}.
 * A connection to a stage that isn't in the list is left out, and so is a second connection between the same two
 * stages. An unmarked connection that closes a cycle is treated as a loop, found by a depth-first walk in declaration
 * order, so every set of stages can be laid out.
 * @param {any[]} stages
 */
export function stageConnections(stages) {
  const ids = new Set(stages.map(stage => stage.id)), seen = new Set();
  const edges = stages.flatMap(stage => (stage.next ?? []).map(entry => typeof entry === 'string'
    ? {from: stage.id, to: entry, loop: false}
    : {from: stage.id, to: entry?.to, label: entry?.label, description: entry?.description, path: entry?.path,
      loop: entry?.loop === true, optional: entry?.optional === true})).filter(edge => {
    const key = edgeKey(edge.from, edge.to);
    if (!ids.has(edge.to) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const state = new Map();
  const visit = id => {
    state.set(id, 1);
    for (const edge of edges) if (edge.from === id && !edge.loop) {
      if (state.get(edge.to) === 1) edge.loop = true;
      else if (!state.has(edge.to)) visit(edge.to);
    }
    state.set(id, 2);
  };
  for (const {id} of stages) if (!state.has(id)) visit(id);
  return edges;
}

// How far a stage's outline sits inside its box on one side, at a height below the top of the box. A connection
// that the layout draws starts and ends on the outline, so an arrow touches a pill or a slanted side.
function sideInset(kind, side, y) {
  const {height} = STAGE_SIZE, radius = height / 2;
  if (kind === 'model') return radius - Math.sqrt(radius ** 2 - (radius - y) ** 2);
  if (kind === 'data') return side === 'left' ? 9 * (1 - y / height) : 9 * y / height;
  if (kind === 'prompt' && side === 'right' && y < 12) return 12 - y;
  return 0;
}

// Stages without connections sit in a grid in file order. Otherwise each stage goes one column right of its latest
// input, and a stage with no inputs sits just left of its first consumer. Loop connections run above the stages.
// A forward connection runs along its source's row to the gap before its target. When a stage sits in that row in
// between, the connection would run behind that stage and on top of its connections. It takes a lane of its own
// instead, in the gap above its source's row or toward its target's row, and it leaves and enters through the top
// or bottom edges of its stages, which no other connection uses.
function autoLayout(stages, edges) {
  const {width, height} = STAGE_SIZE, {gapX, gapY, pad, loop, laneAbove, laneBelow, port} = AUTO_LAYOUT;
  const forward = edges.filter(edge => !edge.loop), loops = edges.filter(edge => edge.loop);
  const column = new Map(), row = new Map();
  if (!forward.length) {
    const perRow = Math.min(stages.length, 5);
    stages.forEach((stage, i) => { column.set(stage.id, i % perRow); row.set(stage.id, Math.floor(i / perRow)); });
  } else {
    const incoming = new Map(stages.map(s => [s.id, []])), outgoing = new Map(stages.map(s => [s.id, []]));
    for (const {from, to} of forward) { incoming.get(to).push(from); outgoing.get(from).push(to); }
    const order = [], pending = new Map(stages.map(s => [s.id, incoming.get(s.id).length]));
    const ready = stages.filter(s => !pending.get(s.id)).map(s => s.id);
    while (ready.length) {
      const id = ready.shift();
      order.push(id);
      for (const next of outgoing.get(id)) if (pending.set(next, pending.get(next) - 1).get(next) === 0) ready.push(next);
    }
    for (const id of order) column.set(id, Math.max(-1, ...incoming.get(id).map(from => column.get(from))) + 1);
    for (const id of order) if (!incoming.get(id).length && outgoing.get(id).length)
      column.set(id, Math.max(0, Math.min(...outgoing.get(id).map(to => column.get(to))) - 1));
    const filled = new Map();
    for (const stage of stages) {
      const c = column.get(stage.id);
      row.set(stage.id, filled.get(c) ?? 0);
      filled.set(c, row.get(stage.id) + 1);
    }
  }

  // The connections that need a lane. Gap `g` is the space above row `g`. A connection to a stage in its own row
  // runs in the gap above that row. One to another row runs in the gap on its source's side toward the target,
  // and when the target's row is further away it also runs in the gap next to the target.
  const taken = new Set(stages.map(s => column.get(s.id) + ' ' + row.get(s.id)));
  const lanes = new Map(), ports = new Map(), turns = new Map();
  const listed = (map, key) => map.get(key) ?? map.set(key, []).get(key);
  const skips = forward.flatMap(edge => {
    const fromRow = row.get(edge.from), toRow = row.get(edge.to), span = column.get(edge.to) - column.get(edge.from);
    let blocked = false;
    for (let c = column.get(edge.from) + 1; c < column.get(edge.to); c++) blocked ||= taken.has(c + ' ' + fromRow);
    if (!blocked) return [];
    const down = toRow > fromRow, up = toRow < fromRow;
    const skip = {edge, span, down, up, gaps: [...new Set([down ? fromRow + 1 : fromRow, up ? toRow + 1 : toRow])], lanes: []};
    for (const gap of skip.gaps) listed(lanes, gap).push(skip);
    listed(ports, edge.from + (down ? ' bottom' : ' top')).push(skip);
    listed(ports, edge.to + (up ? ' bottom' : ' top')).push(skip);
    if (skip.gaps.length > 1) listed(turns, column.get(edge.to)).push(skip);
    return [skip];
  });
  // In a gap the longest connection takes the lane furthest above the row, so a shorter one nests under it. On a
  // stage's edge the shortest takes the corner, leaving on the right and entering on the left, for the same reason.
  for (const list of lanes.values()) list.sort((a, b) => b.span - a.span);
  for (const list of ports.values()) list.sort((a, b) => a.span - b.span);

  // The top of each row. A gap grows by the lanes it holds, and the lanes of the top gap sit under the loops.
  const rows = Math.max(0, ...row.values()) + 1, tops = [];
  for (let gap = 0; gap < rows; gap++) {
    const held = lanes.get(gap) ?? [], above = gap ? tops[gap - 1] + height : 0;
    const first = gap ? above + laneBelow : pad + loops.length * loop;
    held.forEach((skip, i) => { skip.lanes[skip.gaps.indexOf(gap)] = first + i * loop; });
    if (held.length) tops.push(first + (held.length - 1) * loop + laneAbove);
    else tops.push(gap ? above + gapY : pad + (loops.length ? loops.length * loop + 12 : 0));
  }
  const at = new Map(stages.map(s => [s.id, {x: pad + column.get(s.id) * (width + gapX), y: tops[row.get(s.id)]}]));
  const kinds = new Map(stages.map(s => [s.id, s.kind]));
  const round = value => Math.round(value * 10) / 10;
  // Where a connection meets the top or bottom edge of a stage, on the flat part that every shape has. The points
  // on a bottom edge sit half a step from those on a top edge, so the connections of two stages in one column
  // never share an upright run in the gap between them.
  const portX = (skip, id, side, leaving) => {
    const list = ports.get(id + ' ' + side), flat = width - 60 - port;
    const step = Math.min(port, flat / list.length);
    const inset = 30 + (side === 'bottom' ? port / 2 : 0) + list.filter(other => (other.edge.from === id) === leaving).indexOf(skip) * step;
    return at.get(id).x + (leaving ? width - inset : inset);
  };
  const paths = edges.map(edge => {
    const a = at.get(edge.from), b = at.get(edge.to);
    const skip = skips.find(found => found.edge === edge);
    if (skip) {
      const leave = round(portX(skip, edge.from, skip.down ? 'bottom' : 'top', true));
      const enter = round(portX(skip, edge.to, skip.up ? 'bottom' : 'top', false));
      // Between two gaps the connection runs down or up the space before its target's column. The connections
      // that turn there share the half of that space next to the column, beside the ones that enter from the side.
      const turning = turns.get(column.get(edge.to));
      const turn = skip.gaps.length > 1
        ? ` H${round(b.x - gapX / 2 * (1 - (turning.indexOf(skip) + 1) / (turning.length + 1)))} V${skip.lanes[1]}` : '';
      return `M${leave} ${skip.down ? a.y + height : a.y} V${skip.lanes[0]}${turn} H${enter} V${skip.up ? b.y + height + 2 : b.y - 2}`;
    }
    if (!edge.loop) {
      const leave = a.x + width - sideInset(kinds.get(edge.from), 'right', height / 2);
      const enter = b.x + sideInset(kinds.get(edge.to), 'left', height / 2) - 2;
      return `M${round(leave)} ${a.y + height / 2} H${b.x - gapX / 2} V${b.y + height / 2} H${round(enter)}`;
    }
    // A loop leaves the upper right of its stage and enters the upper left of its target.
    // Its vertical runs stay in the gaps between columns, so it never crosses a stage.
    const i = loops.indexOf(edge), lane = pad + i * loop, shift = 8 + i * 4;
    const leave = a.x + width - sideInset(kinds.get(edge.from), 'right', 14);
    const enter = b.x + sideInset(kinds.get(edge.to), 'left', 14) - 2;
    return `M${round(leave)} ${a.y + 14} H${a.x + width + shift} V${lane} H${b.x - shift} V${b.y + 14} H${round(enter)}`;
  });
  return {at, paths};
}

const validPosition = position => Array.isArray(position) && position.length === 2 && position.every(Number.isFinite);
const validPath = path => typeof path === 'string' && /^\s*[Mm][\d\s.,+\-eEMmLlHhVvCcSsQqTtAaZz]*$/.test(path);

/**
 * Where each stage goes and the path of each connection. When every stage declares a `position: [x, y]` and every
 * connection declares an SVG `path` in the same coordinates, the diagram is drawn as declared. Otherwise it is laid
 * out automatically. `paths` follows the order of `edges`.
 * @param {any[]} stages
 * @param {any[]} edges
 * @returns {{declared: boolean, at: Map<string, {x: number, y: number}>, paths: string[]}}
 */
export function layoutStages(stages, edges) {
  if (stages.length && stages.every(stage => validPosition(stage.position)) && edges.every(edge => validPath(edge.path)))
    return {declared: true, at: new Map(stages.map(s => [s.id, {x: s.position[0], y: s.position[1]}])),
      paths: edges.map(edge => edge.path)};
  return {declared: false, ...autoLayout(stages, edges)};
}

/** How much to scale a diagram `natural` wide so that it fits `available`, within the limits of DIAGRAM_SCALE. */
export function fitScale(available, natural) {
  if (!(available > 0) || !(natural > 0)) return 1;
  return Math.min(DIAGRAM_SCALE.max, Math.max(DIAGRAM_SCALE.min, available / natural));
}

/**
 * The frame around the boxes in `shown`: `full` cropped by the room that the boxes left out of `shown` took at each
 * edge. The margins of `full` stay the same.
 * @param {number[]} full the frame around `all`, as [x, y, width, height]
 * @param {{x: number, y: number, width: number, height: number}[]} all
 * @param {{x: number, y: number, width: number, height: number}[]} shown
 */
export function cropView(full, all, shown) {
  if (!shown.length) return full;
  const extent = boxes => [Math.min(...boxes.map(b => b.x)), Math.min(...boxes.map(b => b.y)),
    Math.max(...boxes.map(b => b.x + b.width)), Math.max(...boxes.map(b => b.y + b.height))];
  const whole = extent(all), seen = extent(shown), [x, y, width, height] = full;
  const left = x + seen[0] - whole[0], top = y + seen[1] - whole[1];
  return [left, top, x + width - (whole[2] - seen[2]) - left, y + height - (whole[3] - seen[3]) - top];
}

const svgNode = (name, attrs = {}) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
};

function stageOutline(kind) {
  const {width, height} = STAGE_SIZE, outline = {class: 'outline'};
  if (kind === 'prompt')
    return svgNode('path', {...outline, d: `M0 0 H${width - 12} L${width} 12 V${height} H0 Z M${width - 12} 0 V12 H${width}`});
  if (kind === 'data') return svgNode('path', {...outline, d: `M9 0 H${width} L${width - 9} ${height} H0 Z`});
  return svgNode('rect', {...outline, width, height, rx: kind === 'model' ? height / 2 : 5});
}

// The widest a line of text can be inside a stage's shape. A model's rounded ends and a data stage's slanted sides
// narrow it, and more so near the top and bottom, where the lines sit when the stage has a line inside it.
function lineWidth(kind, crowded) {
  if (kind === 'model') return crowded ? 126 : 134;
  if (kind === 'data') return 130;
  return 140;
}

/**
 * Show text in an SVG text element inside `width`: at the largest of `sizes` that fits, or cut short with an
 * ellipsis at the smallest. The element must be drawn, because a hidden one has no length.
 * @param {SVGTextElement} node
 * @param {string} text
 * @param {number} width
 * @param {number[]} sizes font sizes in px, largest first
 * @returns {boolean} whether the whole text fits
 */
export function fitText(node, text, width, sizes) {
  node.textContent = text;
  for (const size of sizes) {
    node.style.fontSize = size + 'px';
    if (node.getComputedTextLength() <= width) return true;
  }
  let low = 0, high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    node.textContent = text.slice(0, middle).trimEnd() + '…';
    if (node.getComputedTextLength() <= width) low = middle;
    else high = middle - 1;
  }
  // End on a whole word when that keeps most of what fits.
  const space = text.lastIndexOf(' ', low);
  const end = space > low / 2 ? space : low;
  node.textContent = text.slice(0, end).replace(/[\s·,]+$/, '') + '…';
  return false;
}

// A stage or connection may describe what it does. The diagram shows it as a hover tooltip.
function hoverText(node, text) {
  if (!text) return;
  const tooltip = svgNode('title');
  tooltip.textContent = text;
  node.prepend(tooltip);
}

/**
 * Draw the stages and their connections into an SVG, replacing what it held. Each stage and each connection is a
 * button. `onSelect` hears its key (`stageKey` or `edgeKey`) when the reader presses it. The page decides what is
 * selected and says so with `select`.
 *
 * Each entry of `places` holds the parts a page fills in: for a stage, the line inside it (`model`), the line under
 * its name (`role`), a failed pill, a lost pill, a count badge, and an empty layer over the stage (`extra`) for
 * links, which can't go inside a button. `resultsLine` makes the box for a row of links in that layer. For a connection, a count badge and a drop label at its midpoint.
 *
 * @param {SVGSVGElement} svg
 * @param {{stages: any[], edges: any[], colors: Map<string, string>, onSelect: (key: string) => void,
 *   room?: {aboveWires?: number, belowStages?: number}}} options `room` is the space to leave above the top
 *   connection and below the bottom stage, for a page that draws counts or notes there.
 */
export function drawDiagram(svg, {stages, edges, colors, onSelect, room = {}}) {
  svg.replaceChildren();
  svg.classList.add('stage-diagram');
  const {width, height} = STAGE_SIZE, pad = 12;
  const {at, paths, declared} = layoutStages(stages, edges);
  const names = new Map(stages.map(stage => [stage.id, stageLabel(stage)]));
  const optional = new Set(stages.filter(stage => stage.optional).map(stage => stage.id));
  /** @type {Map<string, any>} */
  const places = new Map();
  const labels = [];
  let selected = null;

  // A connection's label shows while the connection, or the stage it leaves, is selected or has focus.
  function showLabels(key) {
    for (const {node, from, edge} of labels) node.style.display = key && (key === edge || key === stageKey(from)) ? '' : 'none';
  }
  function selectable(key, label, className) {
    const node = svgNode('g', {role: 'button', tabindex: 0, 'aria-label': label, 'aria-pressed': 'false', class: className});
    node.addEventListener('click', () => onSelect(key));
    node.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect(key); }
    });
    node.addEventListener('focus', () => showLabels(key));
    node.addEventListener('blur', () => showLabels(selected));
    return node;
  }
  // A red circle with a number, drawn at (x, y) inside a stage or connection.
  function countBadge(x, y) {
    const badge = svgNode('g', {class: 'problem-count', transform: `translate(${x} ${y})`, 'aria-hidden': 'true'});
    const text = svgNode('text', {y: 4});
    badge.append(svgNode('circle', {r: 10}), text);
    badge.style.display = 'none';
    return {badge, text};
  }
  // A small red pill with text, hidden until a page gives it a count.
  function pill(className) {
    const node = svgNode('g', {class: className, 'aria-hidden': 'true'});
    const text = svgNode('text', {x: 8, y: 0});
    node.append(svgNode('rect', {x: 0, y: -9, height: 18, rx: 9}), text);
    node.style.display = 'none';
    return {node, text};
  }

  const marker = svgNode('marker', {id: 'arrow', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 5, markerHeight: 5, orient: 'auto'});
  marker.append(svgNode('path', {d: 'M0 0 L8 4 L0 8Z', fill: 'var(--muted)'}));
  const defs = svgNode('defs');
  defs.append(marker);
  svg.append(defs);

  const wireBoxes = [];
  edges.forEach((edge, index) => {
    const key = edgeKey(edge.from, edge.to), label = names.get(edge.from) + ' → ' + names.get(edge.to);
    // A connection into or out of an optional stage is drawn as optional too, and so is one declared optional itself.
    const optionalEnd = edge.optional === true || optional.has(edge.from) || optional.has(edge.to);
    const node = selectable(key, label, 'connection' + (optionalEnd ? ' optional' : ''));
    const wire = svgNode('path', {d: paths[index], class: 'wire' + (edge.loop ? ' loop' : ''), 'marker-end': 'url(#arrow)'});
    node.append(wire, svgNode('path', {d: paths[index], class: 'hit'}));
    hoverText(node, edge.description);
    svg.append(node);
    // Counts on a connection sit at its midpoint.
    const middle = wire.getPointAtLength(wire.getTotalLength() / 2);
    const {badge, text} = countBadge(middle.x, middle.y);
    const drop = svgNode('text', {x: middle.x, y: middle.y - 14, class: 'drop-label', 'aria-hidden': 'true'});
    node.append(badge, drop);
    const {x, y, width: w, height: h} = wire.getBBox();
    wireBoxes.push({x, y, width: w, height: h});
    places.set(key, {node, wire, label, description: edge.description, connectionLabel: nonEmptyText(edge.label) ? edge.label : '',
      loop: edge.loop, badge, count: text, drop, box: {x, y, width: w, height: h}, ends: [edge.from, edge.to], optionalEnd,
      optionalItself: edge.optional === true});
  });

  for (const stage of stages) {
    const key = stageKey(stage.id), {x, y} = at.get(stage.id), label = names.get(stage.id);
    const node = selectable(key, label, 'stage' + (stage.optional ? ' optional' : ''));
    node.dataset.id = stage.id;
    const transform = `translate(${x} ${y})`;
    node.setAttribute('transform', transform);
    const color = nonEmptyText(stage.group) ? colors.get(stage.group) : undefined;
    if (color) node.style.setProperty('--lane', color);
    const name = svgNode('text', {x: width / 2, y: 28});
    const role = svgNode('text', {x: width / 2, y: 46, class: 'role'});
    const modelLine = svgNode('foreignObject', {x: 4, y: 21, width: width - 8, height: 17});
    const model = document.createElement('div');
    model.className = 'stage-model';
    modelLine.append(model);
    // Failed events at this stage sit at the top left, and items lost at it at the bottom left.
    const failed = pill('failed-pill'), lost = pill('lost-pill');
    const {badge, text} = countBadge(width - 2, 2);
    node.append(stageOutline(stage.kind), name, modelLine, role, failed.node, lost.node, badge);
    // Links can't go inside a button, so they go in a layer over the stage.
    const extra = svgNode('g', {class: 'stage-extra', transform});
    const wrap = svgNode('g', {class: 'node'});
    wrap.append(node, extra);
    svg.append(wrap);
    const whole = fitText(/** @type {any} */ (name), label, lineWidth(stage.kind, false) + 8, [13, 12, 11]);
    hoverText(node, stage.description || (whole ? '' : label));
    places.set(key, {node, extra, id: stage.id, label, color, description: stage.description, model, role,
      group: nonEmptyText(stage.group) ? stage.group : '', kind: STAGE_KINDS.get(stage.kind), shape: stage.kind,
      optional: Boolean(stage.optional), badge, count: text, failed: failed.node, failedText: failed.text,
      lost: lost.node, lostText: lost.text, x, box: {x, y, width, height}});
  }

  const stageBoxes = [...at.values()];
  const most = (list, pick, fallback) => list.reduce((value, item) => Math.max(value, pick(item)), fallback);
  const least = (list, pick, fallback) => list.reduce((value, item) => Math.min(value, pick(item)), fallback);
  const left = Math.min(least(stageBoxes, p => p.x, Infinity), least(wireBoxes, b => b.x, Infinity)) - pad;
  const right = Math.max(most(stageBoxes, p => p.x, -Infinity) + width, most(wireBoxes, b => b.x + b.width, -Infinity)) + pad;

  // A connection's label sits just above the stage it leads to, beside the arrow when the arrow comes in from above.
  // `labelTops` keeps the top of each label's text, so the frame leaves room for it.
  const labelTops = [];
  for (const edge of edges) {
    if (!nonEmptyText(edge.label)) continue;
    const key = edgeKey(edge.from, edge.to), {wire} = places.get(key), target = at.get(edge.to);
    const holder = svgNode('g', {class: 'edge-label', 'aria-hidden': 'true'});
    const text = svgNode('text', {y: 0});
    holder.append(text);
    hoverText(holder, edge.description);
    svg.append(holder);
    fitText(/** @type {any} */ (text), edge.label, width, [12, 11]);
    // The text clears the failed pill, which starts 9px above the stage's top left corner. How far a font's
    // letters reach below the line differs from font to font, so the text is measured: with the line at 0, its
    // box ends that far below it. The outline around the letters adds 2px.
    const measured = /** @type {any} */ (text).getBBox(), below = measured.y + measured.height;
    const line = target.y - 9 - LABEL_OUTLINE / 2 - below;
    text.setAttribute('y', String(line));
    const end = wire.getPointAtLength(wire.getTotalLength());
    const fromAbove = Math.abs(end.y - target.y) < 3 && end.x > target.x && end.x < target.x + width;
    const length = /** @type {any} */ (text).getComputedTextLength();
    const fits = fromAbove && end.x + 6 + length <= target.x + width;
    // A label that does not fit right of the arrow above its stage goes left of the arrow. When the frame's edge is
    // too close there, it goes on whichever side has more room inside the frame, cut short to that room.
    const leftRoom = end.x - 6 - left, rightRoom = right - end.x - 6;
    const before = fromAbove && !fits && (length <= leftRoom || (length > rightRoom && leftRoom >= rightRoom));
    if (fromAbove && !fits && length > (before ? leftRoom : rightRoom))
      fitText(/** @type {any} */ (text), edge.label, Math.max(0, before ? leftRoom : rightRoom), [12, 11]);
    text.setAttribute('x', String(!fromAbove ? target.x + 2 : before ? end.x - 6 : end.x + 6));
    if (before) text.setAttribute('text-anchor', 'end');
    labels.push({node: holder, from: edge.from, edge: key});
    labelTops.push(line + measured.y);
  }
  showLabels(null);

  const stageTop = least(stageBoxes, p => p.y, Infinity), stageBottom = most(stageBoxes, p => p.y, -Infinity) + height;
  const top = Math.min(stageTop - pad, least(wireBoxes, b => b.y, Infinity) - (room.aboveWires ?? pad),
    least(labelTops, y => y, Infinity) - pad / 2);
  const bottom = Math.max(stageBottom + (room.belowStages ?? pad), most(wireBoxes, b => b.y + b.height, -Infinity) + pad);
  const fullView = stages.length ? [left, top, right - left, bottom - top] : [0, 0, width, height];
  svg.setAttribute('viewBox', fullView.join(' '));

  return {
    places, names, fullView, declared,
    /** Mark one stage or connection as selected, or none with null. */
    select(key) {
      selected = key;
      for (const [other, place] of places) place.node.setAttribute('aria-pressed', String(other === key));
      showLabels(key);
    },
    /** Draw only the stages and connections whose keys are in `shown`, and return the frame around them. */
    setShown(shown) {
      for (const [key, place] of places) {
        place.node.style.display = shown.has(key) ? '' : 'none';
        if (place.extra) place.extra.style.display = place.node.style.display;
      }
      for (const {node, edge} of labels) node.classList.toggle('off', !shown.has(edge));
      const all = [...places.values()].map(place => place.box);
      return cropView(fullView, all, [...places].filter(([key]) => shown.has(key)).map(([, place]) => place.box));
    },
    /** What the key should explain for the stages and connections whose keys are in `shown`. */
    legend(shown) {
      const seen = [...places].filter(([key]) => shown.has(key)).map(([, place]) => place);
      const teams = new Map();
      for (const place of seen) if (place.group && place.color) teams.set(place.group, place.color);
      return {kinds: new Set(seen.map(place => place.shape)), teams,
        loops: seen.some(place => place.loop), optional: seen.some(place => place.optional)};
    },
  };
}

/**
 * Set the two lines a stage can show besides its name: the line under the name, which shrinks and is then cut short
 * to stay inside the shape, and the line inside the stage, which is cut short with an ellipsis.
 * @param {any} place a stage from `drawDiagram`
 * @param {string} role the line under the name, such as the stage's team
 * @param {string} [inside] the line between the name and the role, such as a model's name
 */
export function setStageLines(place, role, inside = '') {
  fitText(place.role, role, lineWidth(place.shape, Boolean(inside)), [10, 9, 8]);
  place.model.textContent = place.model.title = inside;
  place.node.classList.toggle('has-model', Boolean(inside));
}

/**
 * A box in a stage's `extra` layer for one row of HTML, such as links to the stage's results. It takes the place of
 * the line under the stage's name and leaves the middle of the stage clear, so pressing there selects the stage.
 * @param {any} place a stage from `drawDiagram`
 * @param {HTMLElement} content
 */
export function resultsLine(place, content) {
  const line = svgNode('foreignObject', {x: 4, y: 35, width: STAGE_SIZE.width - 8, height: 17});
  line.append(content);
  place.extra.replaceChildren(line);
}

/**
 * Show how many events failed at a stage, in a pill at its top left, or hide the pill for none.
 * @param {any} place a stage from `drawDiagram`
 * @param {number} [count]
 */
export function setFailedCount(place, count) {
  place.failed.style.display = count ? '' : 'none';
  if (!count) return;
  place.failedText.textContent = count + ' failed';
  place.failed.querySelector('rect').setAttribute('width', place.failedText.getComputedTextLength() + 16);
}

/**
 * Tell assistive technology about a stage or connection: its shape, whether it is optional, a connection's label,
 * what the page reports there (`status`), and its description.
 * @param {any} place
 * @param {string[]} [status]
 */
export function describePlace(place, status = []) {
  const text = [[place.kind, place.optional && 'Optional'].filter(Boolean).join(', '), place.connectionLabel, ...status,
    place.description].filter(Boolean).join('. ');
  if (text) place.node.setAttribute('aria-description', text);
  else place.node.removeAttribute('aria-description');
}

/**
 * The key above a diagram: the shape of each stage kind that is drawn, each team's color, and the line styles in
 * use. `shown` comes from the diagram's `legend`.
 * @param {HTMLElement} container
 * @param {{kinds: Set<string>, teams: Map<string, string>, loops: boolean, optional: boolean}} shown
 */
export function drawLegend(container, {kinds, teams, loops, optional}) {
  const {width, height} = STAGE_SIZE;
  const entry = (className, icon, text) => {
    const item = document.createElement('span');
    item.className = className;
    item.append(icon, text);
    return item;
  };
  const picture = (...parts) => {
    const icon = svgNode('svg', {viewBox: `-5 -5 ${width + 10} ${height + 10}`, 'aria-hidden': 'true'});
    icon.append(...parts);
    return icon;
  };
  const entries = [];
  for (const [kind, name] of STAGE_KINDS) if (kinds.has(kind)) entries.push(entry('shape', picture(stageOutline(kind)), name));
  for (const [team, color] of teams) {
    const item = entry('team', picture(stageOutline()), team);
    item.style.setProperty('--lane', color);
    entries.push(item);
  }
  if (optional) entries.push(entry('line optional', picture(stageOutline()), 'Optional stage'));
  if (loops) entries.push(entry('line loop', picture(svgNode('path', {d: `M0 ${height / 2} H${width}`})),
    'Returns to an earlier stage'));
  container.replaceChildren(...entries);
  container.hidden = !entries.length;
}

/**
 * Keep a diagram at the width its space allows. It scales with its space within DIAGRAM_SCALE, and the space
 * scrolls sideways when the diagram can't shrink further. `toggle` switches between that and the size it is drawn
 * at. The button shows only while the fitted diagram is smaller than drawn, because otherwise the two are the same
 * or fitting is larger.
 * @param {SVGSVGElement} svg
 * @param {HTMLElement} scroller the element the diagram scrolls in
 * @param {HTMLButtonElement} toggle
 */
export function fitDiagram(svg, scroller, toggle) {
  let actual = false;
  const apply = () => {
    const natural = svg.viewBox.baseVal?.width, available = scroller.clientWidth;
    if (!natural || !available) return;
    const fit = fitScale(available, natural);
    if (fit >= 1) actual = false;
    svg.style.width = natural * (actual ? 1 : fit) + 'px';
    svg.dataset.scale = String(actual ? 1 : fit);
    toggle.hidden = fit >= 1;
    toggle.textContent = actual ? 'Fit to width' : 'Actual size';
    toggle.title = actual ? 'Shrink the diagram to fit this width' : 'Show the diagram at full size and scroll sideways';
  };
  toggle.onclick = () => { actual = !actual; apply(); };
  // The page changes the diagram's frame when it hides stages, and a replay does when its counts need room.
  new MutationObserver(apply).observe(svg, {attributes: true, attributeFilter: ['viewBox']});
  new ResizeObserver(apply).observe(scroller);
  apply();
}

/**
 * How far to scroll a page down (or up, when negative) so that the start of a box shows: its first `enough` pixels,
 * or all of it when it is shorter. The page never scrolls the box's top above `top`, the first row a page header
 * leaves free, so the rest of the window keeps showing what is above the box.
 * @param {{top: number, height: number}} box where the box is in the window
 * @param {number} top
 * @param {number} bottom the window's height
 * @param {number} [enough]
 */
export function scrollToShow(box, top, bottom, enough = 320) {
  if (box.top < top) return box.top - top;
  const hidden = box.top + Math.min(box.height, enough) - bottom;
  return hidden > 0 ? Math.min(hidden, box.top - top) : 0;
}

/**
 * Set up the panel that shows a selected stage or connection. In a wide window it sits beside the diagram and stays
 * in view under the page header as the page scrolls. In a narrow window it sits below the diagram.
 * @param {HTMLElement} panel
 * @returns {(heading: HTMLElement) => void} moves focus to the panel's heading and scrolls the page just far enough
 *   to show the start of the panel, so that as much of the diagram as possible stays in view
 */
export function setupPanel(panel) {
  // The sticky page header covers the top of the window, so the panel stays below it.
  const header = /** @type {HTMLElement | null} */ (document.querySelector('body > header'));
  let top = 8;
  const measure = () => {
    top = (header && getComputedStyle(header).position === 'sticky' ? header.getBoundingClientRect().height : 0) + 8;
    document.documentElement.style.setProperty('--diagram-top', top + 'px');
  };
  if (header) new ResizeObserver(measure).observe(header);
  measure();
  return heading => {
    heading.focus({preventScroll: true});
    scrollBy(0, scrollToShow(panel.getBoundingClientRect(), top, innerHeight - 8));
  };
}
