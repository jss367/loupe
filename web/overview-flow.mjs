// A link the page may follow: http, https, or a path on this server. Anything else gives null.
export function safeHref(href) {
  if (typeof href !== 'string' || !href || !URL.canParse(href, location.href)) return null;
  const url = new URL(href, location.href);
  return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
}

// A count names the records behind it or links to them.
const namesRecords = transfer => Boolean(transfer.records || transfer.dataset || safeHref(transfer.url));

// What a transfer can say it carries, in its `carries` field, and what the key calls each kind. A count that names a
// kind shows that kind's picture beside its number, so a reader can tell a trained model from the transcripts that
// trained it without reading the caption. overview_counts.py accepts the same names (CARRIED_KINDS there).
export const CARRIED_KINDS = new Map([
  ['data', 'Data'], ['prompt', 'Prompt'], ['model', 'Model weights'], ['score', 'Scores'],
]);
// Each kind's picture, as SVG shapes within 7 units of the middle. They take the color of the text around them.
const CARRIED_SHAPES = {
  // Rows of records.
  data: [-4.5, 0, 4.5].flatMap(y => [
    ['rect', {x:-6.5, y:y - 1.2, width:2.4, height:2.4, rx:0.6, fill:'currentColor'}],
    ['path', {d:`M-1.5 ${y} H6`, stroke:'currentColor', 'stroke-width':1.8, 'stroke-linecap':'round'}]]),
  // A sheet with a folded corner, as a prompt stage is drawn.
  prompt: [
    ['path', {d:'M-4.5 -6.5 H1.5 L4.5 -3.5 V6.5 H-4.5 Z M1.5 -6.5 V-3.5 H4.5', fill:'none', stroke:'currentColor',
      'stroke-width':1.3, 'stroke-linejoin':'round'}],
    ['path', {d:'M-2 0 H2 M-2 3 H2', stroke:'currentColor', 'stroke-width':1.2, 'stroke-linecap':'round'}]],
  // A small network: three nodes wired to two. The nodes light up in turn.
  model: [
    ['path', {d:[-4.5, 0, 4.5].flatMap(a => [-2.5, 2.5].map(b => `M-4.5 ${a} L4.5 ${b}`)).join(' '),
      stroke:'currentColor', 'stroke-width':0.8, opacity:0.7}],
    ...[[-4.5, -4.5], [-4.5, 0], [-4.5, 4.5], [4.5, -2.5], [4.5, 2.5]].map(([cx, cy], i) =>
      ['circle', {cx, cy, r:1.9, fill:'currentColor', class:'node', style:`--node:${i}`}])],
  // Bars of rising height.
  score: [[-6, 5.5], [-1.5, 9], [3, 12.5]].map(([x, height]) =>
    ['rect', {x, y:6.5 - height, width:3, height, rx:0.5, fill:'currentColor'}]),
};
/**
 * The picture of one kind of carried item, as an SVG group centered on its middle.
 * @param {Document} doc
 * @param {string} kind A key of CARRIED_KINDS.
 */
export function carriedPicture(doc, kind) {
  const node = tag => doc.createElementNS('http://www.w3.org/2000/svg', tag);
  const group = node('g');
  group.setAttribute('class', 'carried carried-' + kind);
  for (const [tag, attributes] of CARRIED_SHAPES[kind]) {
    const shape = node(tag);
    for (const [key, value] of Object.entries(attributes)) shape.setAttribute(key, String(value));
    group.append(shape);
  }
  return group;
}
// A kind's picture on its own, for the key and the status line, where it stands beside words.
function carriedIcon(kind, label) {
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [key, value] of Object.entries({viewBox:'-8 -8 16 16', width:16, height:16, class:'carried-icon'}))
    icon.setAttribute(key, String(value));
  if (label) { icon.setAttribute('role', 'img'); icon.setAttribute('aria-label', label); }
  else icon.setAttribute('aria-hidden', 'true');
  icon.append(carriedPicture(document, kind));
  return icon;
}
// A count's badge is this tall. One that shows a picture is taller, so the picture is large enough to read, and
// keeps this much room for it at its left.
const BADGE_HEIGHT = 20, PICTURE_HEIGHT = 26, PICTURE_ROOM = 25, PICTURE_SCALE = 1.35;
const badgeHeight = transfer => CARRIED_KINDS.has(transfer.carries) ? PICTURE_HEIGHT : BADGE_HEIGHT;
// The name tag that travels with a connection's counts is this tall.
const TAG_HEIGHT = 17;

// A recorded frame can follow items through several stages at once, such as transcripts that go to a monitor whose
// verdicts go on to a scorer. `splitFrames` plays such a frame as one part per move: a transfer waits for the
// transfers of its lane that bring items to its source in the same frame. Transfers of different lanes, and transfers
// that don't wait on each other, share a part. A mark shows with the first part that moves items into or out of its
// stage in its lane, or with the last part when none does. A frame whose transfers wait on each other in a circle
// stays whole. Each part keeps its frame's number (`frame`, from 0), and `part` and `parts` count from 1.
export function splitFrames(frames) {
  return frames.flatMap((frame, number) => {
    const moves = frame.transfers;
    // A stage of one lane. Each move that leaves its stage leads from its source's place to its target's.
    const place = (lane, stage) => JSON.stringify([lane ?? null, stage]);
    const leads = new Map(), waiting = new Map(), level = new Map();
    for (const {source, target, lane} of moves) {
      if (!target || target === source) continue;
      const from = place(lane, source), to = place(lane, target);
      if (!leads.has(from)) leads.set(from, []);
      leads.get(from).push(to);
      waiting.set(to, (waiting.get(to) ?? 0) + 1);
    }
    // The longest chain of moves into each place, visiting a place once all moves into it are counted.
    // A place still waiting afterwards lies on a circle.
    const ready = [...leads.keys()].filter(from => !waiting.get(from));
    for (const from of ready) for (const to of leads.get(from) ?? []) {
      level.set(to, Math.max(level.get(to) ?? 0, (level.get(from) ?? 0) + 1));
      waiting.set(to, waiting.get(to) - 1);
      if (!waiting.get(to)) ready.push(to);
    }
    const settled = [...waiting.values()].every(count => count === 0);
    const depth = moves.map(({source, lane}) => level.get(place(lane, source)) ?? 0);
    const parts = depth.reduce((most, d) => Math.max(most, d), 0) + 1;
    const whole = {...frame, frame:number, part:1, parts:1};
    if (!settled || parts === 1) return [whole];
    // The first part that moves items into or out of each stage, in any lane and in each lane.
    const firstAt = new Map(), firstInLane = new Map();
    const earliest = (map, key, d) => { if (!(map.get(key) <= d)) map.set(key, d); };
    const marks = Array.from({length:parts}, () => []), transfers = Array.from({length:parts}, () => []);
    moves.forEach((move, i) => {
      transfers[depth[i]].push(move);
      for (const stage of [move.source, move.target]) {
        earliest(firstAt, stage, depth[i]);
        earliest(firstInLane, place(move.lane, stage), depth[i]);
      }
    });
    for (const mark of frame.marks || []) {
      const first = mark.lane === undefined ? firstAt.get(mark.stage) : firstInLane.get(place(mark.lane, mark.stage));
      marks[first ?? parts - 1].push(mark);
    }
    return marks.map((partMarks, part) => ({...frame, frame:number, part:part + 1, parts,
      transfers:transfers[part], marks:partMarks}));
  });
}

// "Frame 2 of 9", with "move 1 of 3" when the frame plays one move at a time. `steps` is the list that `splitFrames`
// returned, or the frames themselves. A frame's own label can name a step of the recorded run, so the replay's
// position is called a frame, and each part of it a move.
export function frameName(steps, index) {
  const step = steps[index], total = steps.at(-1)?.frame === undefined ? steps.length : steps.at(-1).frame + 1;
  return 'Frame ' + ((step.frame ?? index) + 1) + ' of ' + total
    + (step.parts > 1 ? ' · move ' + step.part + ' of ' + step.parts : '');
}

// Each frame describes simultaneous transfers on existing reference-diagram paths.
// `onFrame` hears about each recorded frame shown ({steps, index, lanes, prompts, scores}), and null when none is. `prompts`
// is the replay's prompt table, which a mark's own `prompts` name by key.
/**
 * @param {SVGSVGElement} map the diagram the counts move on
 * @param {(frame: {steps: any[], index: number, lanes: Map<any, string>, prompts: Record<string, any>, scores: any} | null) => void} [onFrame]
 * @param {{showRecords?: Function, title?: string, description?: string}} [page] What differs between the pages that
 *   replay: `showRecords` lists the records behind a count (overview-records.mjs), and without it a count opens
 *   nothing. `title` and `description` name a recorded replay and say where its counts come from.
 */
export function setupFlow(flow, names, map, pathFor, nodeFor, onFrame = () => {}, page = {}) {
  const opensRecords = transfer => Boolean(page.showRecords) && namesRecords(transfer);
  /** @type {(id: string) => any} */
  const $ = id => document.getElementById(id);
  const panel = $('flow'), form = $('flow-controls'), status = $('flow-status'), shelf = $('count-records');
  const controls = new Map();
  function field(text, input) {
    const label = document.createElement('label');
    label.append(text, input);
    $('flow-inputs').append(label);
  }
  for (const {stage, initial} of flow?.inputs || []) {
    const input = document.createElement('input');
    Object.assign(input, {type:'number', min:'1', step:'1', required:true, value:String(initial)});
    field(names.get(stage), input);
    controls.set(stage, input);
  }
  const update = document.createElement('select');
  for (const id of flow?.updates || []) update.add(new Option(names.get(id), id));
  field('Update this round', update);
  const svg = tag => /** @type {SVGElement} */ (document.createElementNS(map.namespaceURI, tag));
  const layer = svg('g');
  layer.setAttribute('aria-hidden', 'true');
  layer.setAttribute('class', 'flow-token');
  const markLayer = svg('g');
  markLayer.setAttribute('aria-hidden', 'true');
  markLayer.setAttribute('class', 'flow-marks');
  map.append(markLayer, layer);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const lanePalette = ['#2f62c8', '#b8571c', '#2f7d45', '#8a4fb0', '#a83a60'];
  // Stacked badges of different lanes keep 2px between them, and side by side they keep 4px.
  const laneGap = height => height + 2;
  const speed = $('flow-speed'), scrub = $('flow-position'), size = $('flow-size');
  let duration = 1800;
  let diagramView = map.getAttribute('viewBox').split(' ').map(Number);
  let steps = [], recorded = false, lanes = new Map(), prompts = {}, scores = null, baseView = diagramView;
  // A recorded replay's frames as recorded, and played one move at a time.
  let frames = [], parts = [];
  let index = -1, elapsed = 0, previous = null, request = null, tokens = [], tags = [];

  let scenario = null, secondRound = false, scoreIndex = -1;
  // Forward plays one step and then pauses there, so the move is visible.
  let oneStep = false;
  function lastStep() {
    return secondRound ? scoreIndex : steps.length - 1;
  }
  function finish() {
    stop();
    $('flow-play').textContent = 'Replay';
    $('flow-next').hidden = secondRound || !scenario;
  }
  function stop() {
    cancelAnimationFrame(request);
    request = previous = null;
    oneStep = false;
    $('flow-play').textContent = 'Play';
  }
  function openCount(transfer, description, count) {
    stop();
    return page.showRecords(shelf, transfer, description, count);
  }
  function reset() {
    stop();
    if (shelf) { shelf.hidden = true; shelf.replaceChildren(); }
    secondRound = false;
    $('flow-next').hidden = true;
    $('flow-prompt').hidden = true;
    $('flow-score').textContent = '';
    index = -1;
    elapsed = 0;
    tokens = [];
    tags = [];
    layer.replaceChildren();
    markLayer.replaceChildren();
    $('flow-marks').replaceChildren();
    $('flow-marks').hidden = true;
    map.setAttribute('viewBox', baseView.join(' '));
    scrub.value = '1';
    $('flow-position-name').textContent = '';
    status.textContent = '';
    $('flow-back').disabled = true;
    $('flow-step').disabled = false;
    onFrame(null);
  }
  // Lanes on one connection sit side by side across it: stacked on a horizontal path, in a row on a vertical one,
  // so a short vertical connection doesn't pile its badges over the stages at either end.
  function position(progress) {
    for (const token of [...tokens, ...tags]) {
      if (!token.path) continue;
      const [x, y] = pointAt(token, token.length * (reduced.matches ? 0.5 : progress));
      token.group.setAttribute('transform', 'translate(' + x + ' ' + y + ')');
    }
  }
  // Where a count's badge is centered at one point along its path.
  function pointAt({path, length, offset, rowWidth, rowHeight, side, tag, width}, at) {
    const {x, y} = path.getPointAtLength(at);
    if (!offset && !tag) return [x, y];
    const [dx, dy] = direction(path, length, at);
    let reach = offset * (Math.abs(dx) * laneGap(rowHeight) + Math.abs(dy) * (rowWidth + 4));
    // A name tag sits past the outermost badge: under a stack of them, or to the right of a row of them.
    if (tag) reach += Math.abs(dx) * ((rowHeight + TAG_HEIGHT) / 2 + 3) + Math.abs(dy) * ((rowWidth + width) / 2 + 4);
    return [x - dy * reach * side, y + dx * reach * side];
  }
  // The places a frame's badge visits along its path, or only the middle where it rests when it doesn't move.
  function pathPoints(token) {
    if (reduced.matches) return [pointAt(token, token.length / 2)];
    const count = Math.ceil(token.length / 4), points = [pointAt(token, 0)];
    // An outer lane swings wide within a unit of a corner, so a stretch where its badge moves far is split.
    // The 1/64 limit ends the splitting where a path doubles back and its badge changes sides at once.
    const visit = (from, to) => {
      const [x, y] = points.at(-1), end = pointAt(token, to), middle = (from + to) / 2;
      if (to - from > 1 / 64 && Math.hypot(end[0] - x, end[1] - y) > 5) {
        visit(from, middle);
        visit(middle, to);
      } else points.push(end);
    };
    for (let i = 0; i < count; i++) visit(token.length * i / count, token.length * (i + 1) / count);
    return points;
  }
  // The unit vector a path heads along at one point.
  function direction(path, length, at) {
    const ahead = path.getPointAtLength(Math.min(length, at + 1)), behind = path.getPointAtLength(Math.max(0, at - 1));
    const dx = ahead.x - behind.x, dy = ahead.y - behind.y, size = Math.hypot(dx, dy) || 1;
    return [dx / size, dy / size];
  }
  // Which side of a path its first lane takes: the top or the left at the path's middle, where a paused count rests.
  // It holds for the whole path, so a lane doesn't cross the wire at a corner.
  function laneSide(path, length) {
    const [dx, dy] = direction(path, length, length / 2);
    return dx < 0 || (!dx && dy > 0) ? -1 : 1;
  }
  function frame(number) {
    const counts = new Map([...controls].map(([id, input]) => [id, input.valueAsNumber]));
    const pairs = [...counts.values()].reduce((a,b) => a*b, 1);
    if (!recorded && !Number.isSafeInteger(pairs)) {
      reset();
      status.textContent = 'Choose smaller task counts so the pairing total is an exact integer.';
      return false;
    }
    if (number === 0) {
      scoreIndex = recorded ? -1 : steps.findIndex(step => step.id && step.id === flow.score_step);
      const next = flow?.next_rounds?.[update.value];
      scenario = scoreIndex >= 0 && names.has(next?.prompt_stage) && next.scores?.length === 2 ? next : null;
      $('flow-next').hidden = true;
      $('flow-score').textContent = secondRound ? scoreText(false) : '';
    }
    index = number;
    elapsed = 0;
    const step = steps[index], descriptions = [];
    tokens = [];
    tags = [];
    layer.replaceChildren();
    const shown = shownTransfers(step), offsets = countOffsets(shown);
    for (const transfer of shown) {
      const {source, target, count, lane} = transfer;
      const total = typeof count === 'number' ? count : count === 'pairs' ? pairs : counts.get(count);
      const path = target ? pathFor(source, target) : null;
      const group = svg('g'), rect = svg('rect'), text = svg('text');
      const label = total.toLocaleString();
      // A count that says what it carries shows that kind's picture left of its number.
      const kind = CARRIED_KINDS.has(transfer.carries) ? transfer.carries : null;
      const width = Math.max(23, 10 + label.length * 8) + (kind ? PICTURE_ROOM : 0), height = badgeHeight(transfer);
      for (const [key,value] of Object.entries({x:-width/2,y:-height/2,width,height,rx:kind ? 10 : 8})) rect.setAttribute(key,String(value));
      text.setAttribute('y','4');
      text.textContent = label;
      group.append(rect, text);
      if (kind) {
        const picture = carriedPicture(document, kind);
        picture.setAttribute('transform', 'translate(' + (15 - width / 2) + ' 0) scale(' + PICTURE_SCALE + ')');
        text.setAttribute('x', String(PICTURE_ROOM / 2 - 1));
        group.append(picture);
        group.classList.add('carries');
      }
      if (lane !== undefined) {
        group.classList.add('lane');
        group.style.setProperty('--lane', lanes.get(lane));
      }
      const sourceLabel = secondRound && source === scenario.prompt_stage
        ? names.get(source) + ' (' + scenario.revision + ')' : names.get(source);
      const description = (lane !== undefined ? lane + ': ' : '') + sourceLabel
        + (target ? ' → ' + names.get(target) : '') + ' (' + label + (transfer.unit ? ' ' + transfer.unit : '') + ')';
      // In the status line the same picture stands before the count's words, which ties the picture to its name.
      const pictured = node => {
        if (!kind) return node;
        const entry = document.createElement('span');
        entry.className = 'carried-entry';
        entry.append(carriedIcon(kind, CARRIED_KINDS.get(kind) + ':'), ' ', node);
        return entry;
      };
      // A count with records behind it lists them below the diagram. The badge serves the mouse
      // and the same count in the status line serves the keyboard.
      if (opensRecords(transfer)) {
        const button = document.createElement('button');
        Object.assign(button, {type:'button', className:'count-open', textContent:description});
        button.onclick = () => openCount(transfer, description, total);
        descriptions.push(pictured(button));
        const title = svg('title');
        title.textContent = description;
        group.prepend(title);
        group.classList.add('linked');
        group.addEventListener('click', () => openCount(transfer, description, total));
      } else descriptions.push(pictured(document.createTextNode(description)));
      layer.append(group);
      const token = {group, path, place:path || nodeFor(source), stage:source, offset:offsets.get(transfer), width, height,
        unit:transfer.unit};
      if (path) {
        const length = path.getTotalLength();
        Object.assign(token, {length, side:laneSide(path, length)});
      }
      tokens.push(token);
    }
    const bounds = {left:Infinity, right:-Infinity, top:Infinity, bottom:-Infinity};
    // Badges in one row are spaced by the widest and the tallest of them, so a large count doesn't cover its neighbors.
    const rows = Map.groupBy(tokens, token => token.place);
    for (const row of rows.values()) {
      const rowWidth = Math.max(...row.map(token => token.width)), rowHeight = Math.max(...row.map(token => token.height));
      for (const token of row) Object.assign(token, {rowWidth, rowHeight});
      // When the counts on a connection all count the same thing, a tag with its name travels with them, so the
      // diagram says what moves without the status line. Counts that name different units keep to the status line.
      const units = new Set(row.map(token => token.unit).filter(Boolean));
      if (units.size !== 1) continue;
      const group = svg('g'), rect = svg('rect'), text = svg('text');
      group.setAttribute('class', 'flow-tag');
      text.textContent = [...units][0];
      text.setAttribute('y', '4');
      group.append(rect, text);
      layer.append(group);
      // The text has no length while the panel is closed, so estimate it then.
      const measured = /** @type {SVGTextContentElement} */ (text).getComputedTextLength();
      const width = (measured || text.textContent.length * 6.2) + 14;
      for (const [key, value] of Object.entries({x:-width / 2, y:-TAG_HEIGHT / 2, width, height:TAG_HEIGHT, rx:TAG_HEIGHT / 2}))
        rect.setAttribute(key, String(value));
      const [first] = row;
      tags.push({group, tag:true, width, height:TAG_HEIGHT, row, rowWidth, rowHeight, path:first.path,
        place:first.place, length:first.length, side:first.side, offset:Math.max(...row.map(token => token.offset))});
    }
    const reach = (points, width, height) => {
      for (const [x, y] of points) {
        bounds.left = Math.min(bounds.left, x - width / 2 - 3);
        bounds.right = Math.max(bounds.right, x + width / 2 + 3);
        bounds.top = Math.min(bounds.top, y - height / 2 - 3);
        bounds.bottom = Math.max(bounds.bottom, y + height / 2 + 3);
      }
    };
    // How far down the counts that end at each stage reach, so the stage's marks start under them.
    const under = new Map();
    const lower = (stage, y) => under.set(stage, Math.max(under.get(stage) ?? -Infinity, y));
    for (const token of tokens) {
      const {group, path, place, offset, width, height} = token;
      let points;
      if (path) points = pathPoints(token);
      else {
        // A count that ends at a stage sits just under it, its lanes in a row so they don't cover the stage's label.
        const box = place.transform.baseVal.consolidate().matrix;
        const x = box.e + 75 + offset * (token.rowWidth + 4), y = box.f + 62 + token.rowHeight / 2;
        group.setAttribute('transform', 'translate(' + x + ' ' + y + ')');
        Object.assign(token, {x, y});
        points = [[x, y]];
        lower(token.stage, y + height / 2);
      }
      reach(points, width, height);
    }
    for (const tag of tags) {
      let points;
      if (tag.path) points = pathPoints(tag);
      else {
        // Under a row of counts that end at a stage, in the middle of the row.
        const x = tag.row.reduce((sum, token) => sum + token.x, 0) / tag.row.length;
        const y = tag.row[0].y + (tag.rowHeight + TAG_HEIGHT) / 2 + 3;
        tag.group.setAttribute('transform', 'translate(' + x + ' ' + y + ')');
        points = [[x, y]];
        lower(tag.row[0].stage, y + TAG_HEIGHT / 2);
      }
      reach(points, tag.width, tag.height);
    }
    drawMarks(bounds, under);
    scrub.value = String(index + 1);
    $('flow-position-name').textContent = recorded ? frameName(steps, index) : '';
    if (scenario) $('flow-score').textContent = index >= scoreIndex ? scoreText(secondRound)
      : secondRound ? scoreText(false) : '';
    // A recorded frame's caption above the controls names the step, so its status line lists only the counts.
    const name = recorded ? frameName(steps, index).replace(/^Frame/, 'frame').replace(' · move', ', move') : '';
    if (recorded) status.replaceChildren(descriptions.length ? 'Counts on ' + name + ': ' : 'No counts on ' + name + '.');
    else status.replaceChildren((scenario ? (secondRound ? 'Round 2' : 'Round 1') + ' · ' : '') + (index+1) + '/' + (lastStep()+1) + ' · ' + step.label + '. ');
    descriptions.forEach((description, i) => status.append(...(i ? [' · '] : []), description));
    $('flow-back').disabled = index === 0;
    $('flow-step').disabled = index === lastStep();
    position(0);
    onFrame(recorded ? {steps, index, lanes, prompts, scores} : null);
    return true;
  }
  // One row per lane, and one for marks without a lane, with a column for each stage that any step marks,
  // in the order the replay first marks them.
  // A cell holds the lane's latest mark at that stage so far; one set in the current step is highlighted.
  function markTable(latest) {
    const holder = $('flow-marks');
    const stages = [...new Set(steps.flatMap(step => (step.marks || []).map(mark => mark.stage)))];
    const rows = [...(steps.some(step => (step.marks || []).some(mark => mark.lane === undefined)) ? [undefined] : []),
      ...lanes.keys()];
    holder.hidden = !stages.length;
    if (!stages.length) return holder.replaceChildren();
    const current = new Set((steps[index]?.marks || []).map(mark => JSON.stringify([mark.stage, mark.lane ?? null])));
    const now = new Set(steps[index]?.marks || []);
    const cell = (tag, text) => Object.assign(document.createElement(tag), {textContent:text});
    const table = document.createElement('table');
    table.setAttribute('aria-label', 'Notes by lane and stage');
    const head = table.createTHead().insertRow();
    head.append(cell('th', 'Lane'), ...stages.map(stage => cell('th', names.get(stage))));
    for (const th of head.cells) th.scope = 'col';
    const body = table.createTBody();
    for (const lane of rows) {
      const row = body.insertRow();
      const name = cell('th', lane ?? 'All lanes');
      name.scope = 'row';
      if (lane !== undefined) { name.className = 'lane'; name.style.setProperty('--lane', lanes.get(lane)); }
      row.append(name);
      for (const stage of stages) {
        const key = JSON.stringify([stage, lane ?? null]);
        const td = cell('td', latest.get(key)?.text ?? '');
        if (current.has(key)) td.className = 'current';
        if (now.has(latest.get(key)) && latest.get(key).highlight) td.classList.add('highlight');
        row.append(td);
      }
    }
    holder.replaceChildren(table);
  }
  // A lane's place across its connection, in lane widths from the middle.
  function laneOffset(lane) {
    if (lane === undefined || lanes.size < 2) return 0;
    return [...lanes.keys()].indexOf(lane) - (lanes.size - 1) / 2;
  }
  // The counts a step draws: a simulated count for another prompt update is left out.
  const shownTransfers = step => step.transfers.filter(transfer => !transfer.update || transfer.update === update.value);
  // Each count's place across its connection, or in the row under the stage it ends at, in badge widths from the
  // middle. Each lane keeps its own place on every step. When two counts in one place would cover each other, such as
  // two counts on one connection without lanes, that place's counts spread out in the order the step lists them.
  function countOffsets(transfers) {
    const offsets = new Map();
    for (const row of Map.groupBy(transfers, ({source, target}) => JSON.stringify([source, target ?? null])).values()) {
      const byLane = row.map(transfer => laneOffset(transfer.lane)).sort((a, b) => a - b);
      const apart = byLane.every((offset, i) => !i || offset - byLane[i - 1] >= 1);
      row.forEach((transfer, i) => offsets.set(transfer, apart ? laneOffset(transfer.lane) : i - (row.length - 1) / 2));
    }
    return offsets;
  }
  // Lanes stack above a horizontal connection, so grow the diagram when one runs past its top edge.
  // This covers every step, so stacked lanes do not shift the diagram between frames.
  // Other counts that run past an edge, such as lanes turning a corner, grow only their own frame.
  function fitLanes() {
    const [x, y, width, height] = diagramView;
    let top = y;
    for (const step of steps) {
      // Lanes on one connection are spaced by its tallest badge on that step.
      const tallest = new Map();
      const place = ({source, target}) => JSON.stringify([source, target]);
      const shown = shownTransfers(step), offsets = countOffsets(shown);
      for (const transfer of shown)
        tallest.set(place(transfer), Math.max(tallest.get(place(transfer)) ?? 0, badgeHeight(transfer)));
      for (const transfer of shown) {
        const {source, target} = transfer;
        // A count that ends at a stage sits under it, and lanes on a vertical connection spread sideways.
        const box = target && pathFor(source, target).getBBox();
        // Half the badge's height and its border, the same room a frame's counts take.
        if (box?.width) top = Math.min(top, box.y + offsets.get(transfer) * laneGap(tallest.get(place(transfer)))
          - badgeHeight(transfer) / 2 - 3);
      }
    }
    baseView = [x, top, width, height + y - top];
    map.setAttribute('viewBox', baseView.join(' '));
  }
  // Each stage shows the latest mark of each lane up to the current step, so a mark reads as a running value.
  // `bounds` is how far the frame's counts reach, under the stages and along the connections. `under` is how far down
  // the counts that end at each stage reach; that stage's marks start below them.
  function drawMarks(bounds, under) {
    markLayer.replaceChildren();
    const latest = new Map();
    for (const step of steps.slice(0, index + 1))
      for (const mark of step.marks || []) latest.set(JSON.stringify([mark.stage, mark.lane ?? null]), mark);
    const [x, y, width, height] = baseView;
    // Counts under a stage or on a connection at the edge can run past it, so grow the diagram there.
    const start = Math.min(x, bounds.left), end = Math.max(x + width, bounds.right);
    const top = Math.min(y, bounds.top);
    let bottom = Math.max(y + height, bounds.bottom);
    // With several lanes the marks would stack into lines that cover the diagram, so a table lists them instead.
    if (lanes.size > 1) {
      map.setAttribute('viewBox', [start, top, end - start, bottom - top].join(' '));
      markTable(latest);
      return;
    }
    $('flow-marks').hidden = true;
    const order = lane => lane === undefined ? -1 : [...lanes.keys()].indexOf(lane);
    const byStage = new Map();
    for (const mark of latest.values()) {
      if (!byStage.has(mark.stage)) byStage.set(mark.stage, []);
      byStage.get(mark.stage).push(mark);
    }
    // Marks sit below their stage, so grow the diagram when they run past its bottom edge.
    for (const [stage, marks] of byStage) {
      const box = nodeFor(stage).transform.baseVal.consolidate().matrix;
      // A mark's baseline sits 13px under the counts above it, which clears the text's height and its outline.
      const first = Math.max(box.f + 75, (under.get(stage) ?? -Infinity) + 13);
      marks.sort((a, b) => order(a.lane) - order(b.lane));
      marks.forEach((mark, row) => {
        const text = /** @type {SVGTextElement} */ (svg('text'));
        text.setAttribute('x', box.e + 75);
        text.setAttribute('y', String(first + row * 14));
        text.textContent = (mark.lane !== undefined ? mark.lane + ' · ' : '') + mark.text;
        if (mark.lane !== undefined) text.style.setProperty('--lane', lanes.get(mark.lane));
        // A highlighted mark stands out only on the frame that sets it, such as a new best score.
        if (mark.highlight && (steps[index]?.marks || []).includes(mark)) text.classList.add('highlight');
        markLayer.append(text);
        // Keep the text inside the diagram's width: a stage at the edge would clip it.
        const half = text.getComputedTextLength() / 2 + 3;
        const center = Math.min(Math.max(box.e + 75, x + half), x + width - half);
        text.setAttribute('x', String(center));
        bottom = Math.max(bottom, first + 5 + row * 14);
      });
    }
    map.setAttribute('viewBox', [start, top, end - start, bottom - top].join(' '));
  }
  function scoreText(compare) {
    const [first, second] = scenario.scores;
    return 'Illustrative scores · ' + flow.score_label + ' · Round 1: ' + first +
      (compare ? ' · Round 2: ' + second : '');
  }
  function tick(time) {
    if (previous !== null) elapsed += time - previous;
    previous = time;
    if (elapsed >= duration) {
      position(1);
      if (index === lastStep()) {
        finish();
        return;
      }
      if (oneStep) {
        stop();
        return;
      }
      if (!frame(index+1)) return;
    }
    position(Math.min(1, elapsed / (duration * 0.8)));
    request = requestAnimationFrame(tick);
  }
  $('flow-next').onclick = () => {
    secondRound = true;
    if (!frame(0)) return;
    $('flow-prompt').textContent = names.get(scenario.prompt_stage) + ' · ' + scenario.revision + ' · ' + scenario.prompt;
    $('flow-prompt').hidden = false;
    $('flow-play').textContent = 'Pause';
    request = requestAnimationFrame(tick);
  };
  form.onsubmit = event => {
    event.preventDefault();
    if (request !== null && !oneStep) { stop(); return; }
    // Play during a Forward step keeps going past it.
    if (oneStep) {
      oneStep = false;
      $('flow-play').textContent = 'Pause';
      return;
    }
    if (index < 0 || (index === lastStep() && elapsed >= duration)) {
      if (!frame(0)) return;
    }
    $('flow-play').textContent = 'Pause';
    request = requestAnimationFrame(tick);
  };
  function show(number) {
    if (!form.reportValidity()) return;
    stop();
    $('flow-next').hidden = true;
    if (frame(number)) {
      elapsed = duration;
      position(0.5);
      if (index === lastStep()) finish();
    }
  }
  // A count or frame link would be replaced by the next frame, so pressing or focusing one pauses playback first.
  const hold = event => { if (request !== null && event.target.closest?.('a, button, .linked')) stop(); };
  for (const area of [status, layer, $('flow-frame'), $('place-frame')]) {
    area?.addEventListener('pointerdown', hold);
    area?.addEventListener('focusin', hold);
  }
  $('flow-back').onclick = () => show(index-1);
  $('flow-step').onclick = () => {
    if (reduced.matches) { show(index+1); return; }
    if (!form.reportValidity()) return;
    stop();
    $('flow-next').hidden = true;
    if (!frame(index+1)) return;
    oneStep = true;
    request = requestAnimationFrame(tick);
  };
  $('flow-reset').onclick = reset;
  speed.onchange = () => {
    const position = duration ? elapsed / duration : 0;
    duration = 1800 / Number(speed.value);
    elapsed = position * duration;
  };
  scrub.oninput = () => {
    stop();
    if (frame(scrub.valueAsNumber - 1)) {
      elapsed = duration;
      position(0.5);
      if (index === lastStep()) finish();
    }
  };
  // Changing the step size keeps the replay on the same recorded step, at its first part.
  size.onchange = () => {
    const at = steps[index]?.frame;
    steps = size.value === 'whole' ? frames : parts;
    scrub.max = String(Math.max(steps.length, 1));
    scrub.hidden = !recorded || steps.length < 2;
    scrub.labels[0].hidden = scrub.hidden;
    if (at === undefined) return;
    show(steps.findIndex(step => step.frame === at));
  };
  form.oninput = event => { if (![speed, scrub, size].includes(event.target)) reset(); };
  panel.ontoggle = () => { if (!panel.open) reset(); };
  let valid = false;
  // The diagram's own frame changes when stages are hidden or shown, so the counts fit inside the new one.
  // The current frame is drawn again in it, where it was, and a playing replay keeps playing.
  function setView(view) {
    diagramView = baseView = view;
    if (valid) fitLanes();
    else map.setAttribute('viewBox', view.join(' '));
    if (index < 0) return;
    const at = elapsed;
    if (!frame(index)) return;
    elapsed = at;
    position(Math.min(1, elapsed / (duration * 0.8)));
  }
  // Why the diagram cannot replay these steps: the first stage or connection they name that the diagram does not
  // declare, with the ID as the file writes it.
  function replayProblem(list) {
    const unknown = id => (typeof id === 'string' && id
      ? `The recorded counts name stage “${id}”, and this diagram declares no stage with that ID.`
      : 'The recorded counts have a count or mark without a stage.');
    for (const step of list) {
      for (const t of step.transfers) {
        if (!nodeFor(t.source)) return unknown(t.source);
        if (t.target && !nodeFor(t.target)) return unknown(t.target);
        if (t.target && !pathFor(t.source, t.target)) return `The recorded counts move items from ${names.get(t.source)}`
          + ` to ${names.get(t.target)}, and this diagram declares no connection between them.`;
      }
      const mark = (step.marks || []).find(m => !nodeFor(m.stage));
      if (mark) return unknown(mark.stage);
    }
    return null;
  }
  function play(item) {
    baseView = diagramView;
    reset();
    recorded = Boolean(item);
    const data = recorded ? item.recorded_flow : flow;
    prompts = (recorded && item.recorded_flow?.prompts) || {};
    scores = (recorded && item.recorded_flow?.scores) || null;
    frames = (data?.steps || []).map((step, number) => ({...step, frame:number, part:1, parts:1}));
    parts = recorded ? splitFrames(data?.steps || []) : frames;
    steps = size.value === 'whole' ? frames : parts;
    size.labels[0].hidden = parts.length === frames.length;
    lanes = new Map();
    for (const step of steps)
      for (const {lane} of [...step.transfers, ...(step.marks || [])])
        if (lane !== undefined && !lanes.has(lane)) lanes.set(lane, lanePalette[lanes.size % lanePalette.length]);
    const legend = $('flow-lanes');
    legend.replaceChildren();
    for (const [lane, color] of lanes) {
      const entry = document.createElement('span');
      entry.textContent = lane;
      entry.style.setProperty('--lane', color);
      legend.append(entry);
    }
    legend.hidden = !lanes.size;
    // The key names each kind of thing the replay's counts say they carry, in the order CARRIED_KINDS lists them.
    const moved = new Set(steps.flatMap(step => step.transfers.map(transfer => transfer.carries)));
    const carriedKey = $('flow-carried');
    carriedKey.replaceChildren(...[...CARRIED_KINDS].filter(([kind]) => moved.has(kind)).map(([kind, name]) => {
      const entry = document.createElement('span');
      entry.append(carriedIcon(kind), name);
      return entry;
    }));
    carriedKey.hidden = !carriedKey.childElementCount;
    scrub.max = String(Math.max(steps.length, 1));
    scrub.hidden = !recorded || steps.length < 2;
    scrub.labels[0].hidden = scrub.hidden;
    const problem = replayProblem(steps);
    valid = !problem;
    if (valid) fitLanes();
    panel.hidden = !item && !flow;
    panel.querySelector('summary').textContent = recorded ? page.title ?? 'Recorded counts' : 'Simulate task flow';
    $('flow-inputs').hidden = recorded;
    for (const input of controls.values()) input.disabled = recorded;
    form.hidden = !steps.length || !valid;
    const link = $('flow-source'), source = recorded ? safeHref(data?.url) : null;
    link.hidden = !source;
    if (source) link.href = source;
    // What the replay cannot show holds for the whole run, so it stays in view on every step.
    const notes = $('flow-notes'), missing = (recorded && !form.hidden && data?.notes) || [];
    notes.replaceChildren(...missing.map(note => {
      const item = document.createElement('li');
      item.textContent = note;
      return item;
    }));
    notes.hidden = !missing.length;
    $('flow-description').textContent = recorded
      ? (form.hidden ? item.count_error || problem || 'No recorded flow counts are available for this work.'
        : page.description ?? 'Counts from the linked experiment artifact. Each step shows the population or calls counted there.')
      : flow?.description || '';
    panel.open = recorded || new URL(location.href).searchParams.get('flow') === '1';
    if (recorded && !form.hidden) frame(0);
  }
  // Show the first move of a recorded frame, by the frame's number from 0.
  function seek(number) {
    const at = steps.findIndex(step => step.frame === number);
    if (at >= 0 && at !== index) show(at);
  }
  return {play, setView, openCount, seek};
}
