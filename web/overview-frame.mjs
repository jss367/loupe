// What a recorded replay frame says: its own label, detail and links, and what happened at one stage or connection.
import {frameName, safeHref} from './overview-flow.mjs';
import {diffTokens, tokenize} from './prompt-diff.mjs';

function explanation(parent, {detail, links}) {
  if (detail) {
    const text = document.createElement('p');
    text.textContent = detail;
    parent.append(text);
  }
  // A link with an unsafe url still shows its label, as plain text.
  const anchors = (links || []).map(link => {
    const href = safeHref(link.url);
    const a = document.createElement(href ? 'a' : 'span');
    if (href) /** @type {HTMLAnchorElement} */ (a).href = href;
    a.textContent = link.label;
    return a;
  });
  if (anchors.length) {
    const row = document.createElement('div');
    row.className = 'frame-links';
    row.append(...anchors);
    parent.append(row);
  }
}

// A prompt that a mark names, folded until opened: its full text, and what changed from its parent when the
// table has the parent's text. The text is built on first open, since a long run names many long prompts. A prompt
// left open stays open on the next step that shows it, so stepping through a run keeps the prompt in view.
const openPrompts = new Set();
function promptPanel({id, label}, prompts) {
  const prompt = prompts[id];
  if (!prompt) return null;
  const panel = document.createElement('details');
  panel.className = 'frame-prompt';
  const summary = document.createElement('summary');
  summary.textContent = 'Show ' + label.charAt(0).toLowerCase() + label.slice(1);
  panel.append(summary);
  panel.ontoggle = () => {
    if (panel.open) openPrompts.add(id); else openPrompts.delete(id);
    if (!panel.open || panel.childElementCount > 1) return;
    const full = document.createElement('pre');
    full.textContent = prompt.text;
    panel.append(full);
    const parent = prompts[prompt.parent];
    if (!parent) return;
    const changes = document.createElement('details');
    const heading = document.createElement('summary');
    heading.textContent = 'Changes from ' + (parent.label || prompt.parent);
    changes.append(heading);
    changes.ontoggle = () => {
      if (!changes.open || changes.childElementCount > 1) return;
      const diff = document.createElement('pre');
      const parts = diffTokens(tokenize(parent.text), tokenize(prompt.text)) ||
        [{t:'-', s:parent.text}, {t:'+', s:prompt.text}];
      for (const part of parts) {
        const span = document.createElement(part.t === '-' ? 'del' : part.t === '+' ? 'ins' : 'span');
        span.textContent = part.s;
        diff.append(span);
      }
      changes.append(diff);
    };
    panel.insertBefore(changes, full);
  };
  panel.open = openPrompts.has(id);
  return panel;
}

// A score as the replay writes one: at most three decimals, without trailing zeros.
const scoreText = value => value === null || value === undefined ? '–' : String(Number(value.toFixed(3)));

// A transfer's or mark's per-item scores, folded until opened: one row per item, one column per scored prompt. A
// row that names the records behind its scores opens them in the records panel, as a count does.
function scorePanel(scores, openRecords) {
  const panel = document.createElement('details');
  panel.className = 'frame-scores';
  const summary = document.createElement('summary');
  summary.textContent = 'Show ' + (scores.rows.length === 1 ? '1 score' : scores.rows.length.toLocaleString() + ' scores');
  panel.append(summary);
  panel.ontoggle = () => {
    if (!panel.open || panel.childElementCount > 1) return;
    const table = document.createElement('table');
    const head = table.createTHead().insertRow();
    for (const text of [scores.heading || 'Item', ...scores.columns]) {
      const cell = document.createElement('th');
      cell.scope = 'col';
      cell.textContent = text;
      head.append(cell);
    }
    const body = table.createTBody();
    for (const row of scores.rows) {
      const line = body.insertRow();
      const name = document.createElement('th');
      name.scope = 'row';
      const values = row.values.map(scoreText);
      if (row.records && openRecords) {
        const open = document.createElement('button');
        open.type = 'button';
        open.className = 'count-open';
        open.textContent = row.label;
        open.title = 'List the records behind these scores';
        const description = row.label + ' · ' + scores.columns.map((column, i) => column + ' ' + values[i]).join(', ');
        open.onclick = () => openRecords(row, description, row.count ?? null);
        name.append(open);
      } else name.textContent = row.label;
      line.append(name);
      for (const value of values) line.insertCell().textContent = value;
    }
    // A frame that scores many prompts has a wide table, which scrolls on its own in a narrow window.
    const scroll = document.createElement('div');
    scroll.className = 'table-scroll';
    scroll.append(table);
    panel.append(scroll);
  };
  return panel;
}

function laneTag(lane, lanes) {
  const tag = document.createElement('span');
  tag.className = 'frame-lane';
  tag.textContent = lane;
  tag.style.setProperty('--lane', lanes.get(lane));
  return tag;
}

// The caption above the replay controls. `frame` is null when no recorded replay is on a frame.
// Every step's caption shares one grid cell and only the current one shows, so the cell is as tall as the
// longest caption and the controls below it stay put from frame to frame.
const built = new WeakMap();
export function showFrameCaption(container, frame) {
  container.hidden = !frame;
  if (!frame) {
    container.replaceChildren();
    built.delete(container);
    return;
  }
  const {steps, index} = frame;
  if (built.get(container) !== steps) {
    const stack = document.createElement('div');
    stack.className = 'frame-steps';
    stack.append(...steps.map(step => {
      const entry = document.createElement('div');
      const title = document.createElement('strong');
      title.textContent = step.label;
      entry.append(title);
      explanation(entry, step);
      return entry;
    }));
    const hint = document.createElement('small');
    hint.textContent = 'Select a stage or connection to see what happened there on this frame.';
    container.replaceChildren(stack, hint);
    built.set(container, steps);
  }
  [...container.querySelector('.frame-steps').children].forEach((entry, number) =>
    entry.classList.toggle('current', number === index));
}

// What happened at a stage (`[stage]`) or connection (`[from, to]`) on the current frame. `openRecords` opens the
// records behind a row of scores in the records panel.
export function showPlaceFrame(container, frame, place, names, openRecords = null) {
  container.replaceChildren();
  container.hidden = !frame || !place;
  if (container.hidden) return;
  const {steps, index, lanes, prompts = {}} = frame, step = steps[index];
  const [stage, to] = JSON.parse(place);
  const name = id => names.get(id) || id;
  const heading = document.createElement('h3');
  heading.textContent = step.label;
  container.append(heading);

  const moves = [];
  for (const transfer of step.transfers) {
    const {source, target, count, lane, unit, detail, prompts: shown, scores} = transfer;
    // The panel's heading already names a selected connection, so its rows give only the count.
    let text = null;
    if (to !== undefined) {
      if (source === stage && target === to) text = '';
    } else if (target === stage) text = 'In from ' + name(source);
    else if (source === stage) text = target ? 'Out to ' + name(target) : 'Counted here';
    if (text !== null) moves.push({text, count, lane, unit, detail, shown, scores});
  }
  const latest = new Map();
  if (to === undefined) {
    steps.slice(0, index + 1).forEach((past, number) => {
      for (const mark of past.marks || [])
        if (mark.stage === stage) latest.set(mark.lane ?? null, {mark, number});
    });
  }
  if (!moves.length && !latest.size) {
    const none = document.createElement('p');
    none.textContent = 'Nothing moved through here on this frame.';
    container.append(none);
    return;
  }
  // A stage's marks name their prompts with what each did there, so a transfer leaves out a prompt that a mark of
  // its own lane shows. Lanes may share prompt IDs, and each lane's count still names its prompt.
  const shownKey = (lane, id) => JSON.stringify([lane ?? null, id]);
  const marked = new Set([...latest.values()].flatMap(({mark}) =>
    (mark.prompts || []).map(prompt => shownKey(mark.lane, prompt.id))));
  if (moves.length) {
    const list = document.createElement('ul');
    list.className = 'frame-transfers';
    list.setAttribute('aria-label', 'Transfers on this step');
    for (const {text, count, lane, unit, detail, shown, scores} of moves) {
      const item = document.createElement('li');
      if (lane !== undefined) item.append(laneTag(lane, lanes), ' ');
      const total = document.createElement('b');
      total.textContent = typeof count === 'number' ? count.toLocaleString() : String(count);
      item.append(...(text ? [text + ' · '] : []), total, ...(unit ? [' ' + unit] : []));
      explanation(item, {detail, links:undefined});
      for (const prompt of (shown || []).filter(prompt => !marked.has(shownKey(lane, prompt.id)))) {
        const panel = promptPanel(prompt, prompts);
        if (panel) item.append(panel);
      }
      if (scores) item.append(scorePanel(scores, openRecords));
      list.append(item);
    }
    container.append(list);
  }
  if (latest.size) {
    const order = lane => lane === null ? -1 : [...lanes.keys()].indexOf(lane);
    const list = document.createElement('ul');
    list.className = 'frame-marks';
    list.setAttribute('aria-label', 'Marks at this stage');
    for (const {mark, number} of [...latest.values()].sort((a, b) => order(a.mark.lane ?? null) - order(b.mark.lane ?? null))) {
      const item = document.createElement('li');
      if (mark.lane !== undefined) item.append(laneTag(mark.lane, lanes), ' ');
      const text = document.createElement('b');
      text.textContent = mark.text;
      if (mark.highlight && number === index) item.classList.add('highlight');
      item.append(text);
      if (number !== index) {
        const since = document.createElement('small');
        since.textContent = ' · from ' + frameName(steps, number).replace(/^Frame (\d+) of \d+/, 'frame $1');
        item.append(since);
      }
      explanation(item, mark);
      if (mark.scores) item.append(scorePanel(mark.scores, openRecords));
      for (const shown of mark.prompts || []) {
        const panel = promptPanel(shown, prompts);
        if (panel) item.append(panel);
      }
      list.append(item);
    }
    container.append(list);
  }
}
