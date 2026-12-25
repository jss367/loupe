// The steps of a trajectory and how they nest, for the Structure tab. A record
// can list its own `spans`; otherwise each assistant message is one step and
// each of its tool calls another, timed by the messages' timestamps when every
// message has one. Nothing here knows any one experiment's step names: names
// and kinds come from the data.
import {toolConnections} from './tool-calls.mjs';

/** @import {Message} from './server-data' */

/**
 * @typedef {object} Span
 * @property {string} id
 * @property {string | null} parent
 * @property {string} name
 * @property {string} kind
 * @property {number | null} start  Milliseconds.
 * @property {number | null} end    Milliseconds.
 * @property {number | null} message  The 0-based index of the message the step belongs to.
 * @property {number | null} tokens
 * @property {number | null} cost
 * @property {string} error
 * @property {number} order  The span's place in the source, which breaks ties.
 */
/** @typedef {{span: Span, depth: number, children: SpanNode[]}} SpanNode */

export const MAX_SPANS = 5000;
// The unrolled graph draws one node per step, so a long trajectory is cut short.
export const MAX_GRAPH_NODES = 400;

// A time is an ISO 8601 string or a number of seconds.
export function parseTime(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value * 1000 : null;
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

const text = value => typeof value === 'string' ? value.trim() : '';
const identifier = value => typeof value === 'string' && value !== '' ? value
  : typeof value === 'number' && Number.isFinite(value) ? String(value) : null;
const amount = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const toolName = call => text(call?.name) || text(call?.function?.name) || text(call?.function) || 'tool';
function errorText(value) {
  if (typeof value === 'string') return value.trim();
  if (value && typeof value === 'object' && typeof value.message === 'string') return value.message.trim() || 'Error';
  return value === true ? 'Error' : '';
}

// Messages by their `id`, and the message that holds each tool call, for
// spans that name the message they belong to by either one.
function messageLookups(messages) {
  const byId = new Map(), byCall = new Map(), repeated = new Set();
  messages.forEach((message, index) => {
    const id = identifier(message.id);
    if (id !== null) byId.set(id, byId.has(id) ? -1 : index);
    for (const call of message.tool_calls || []) {
      const callId = identifier(call?.id);
      if (callId === null) continue;
      if (byCall.has(callId)) repeated.add(callId);
      byCall.set(callId, index);
    }
  });
  for (const id of repeated) byCall.delete(id);
  return {byId, byCall};
}

// A record's own `spans`, checked one by one. A span needs an `id` no other
// span has; one without is skipped and counted. An unknown parent, or one that
// would make a cycle, makes the span a top-level step.
function recordSpans(entries, messages) {
  const {byId, byCall} = messageLookups(messages);
  /** @type {Map<string, Span>} */
  const spans = new Map();
  let skipped = Math.max(0, entries.length - MAX_SPANS);
  entries.slice(0, MAX_SPANS).forEach((entry, order) => {
    const id = entry && typeof entry === 'object' ? identifier(entry.id) : null;
    if (id === null || spans.has(id)) { skipped++; return; }
    const kind = text(entry.kind);
    /** @type {number | null} */
    let message = null;
    if (Number.isInteger(entry.message) && entry.message >= 1 && entry.message <= messages.length) message = entry.message - 1;
    else if (identifier(entry.message_id) !== null && (byId.get(identifier(entry.message_id)) ?? -1) >= 0) message = byId.get(identifier(entry.message_id));
    else if (identifier(entry.tool_call_id) !== null && byCall.has(identifier(entry.tool_call_id))) message = byCall.get(identifier(entry.tool_call_id));
    spans.set(id, {
      id, parent: identifier(entry.parent), name: text(entry.name) || kind || id, kind,
      start: parseTime(entry.start), end: parseTime(entry.end), message,
      tokens: amount(entry.tokens), cost: amount(entry.cost_usd), error: errorText(entry.error), order,
    });
  });
  for (const span of spans.values()) if (span.parent !== null && !spans.has(span.parent)) span.parent = null;
  // Walk up from each span until a top-level span or one already checked. Meeting
  // a span already on this walk means the parents form a cycle, and the first
  // span of the cycle that the walk met becomes a top-level step.
  const checked = new Set();
  for (const span of spans.values()) {
    const path = [], onPath = new Map();
    for (let /** @type {Span | undefined} */ up = span; up && !checked.has(up.id); up = up.parent === null ? undefined : spans.get(up.parent)) {
      if (onPath.has(up.id)) { path[onPath.get(up.id)].parent = null; break; }
      onPath.set(up.id, path.length);
      path.push(up);
    }
    for (const item of path) checked.add(item.id);
  }
  return {spans: [...spans.values()], skipped};
}

// Steps read from the messages: each assistant message, named by its `model`
// or `name`, and each tool call it makes. With timestamps, an assistant step
// runs from the message before it to its own message, and a tool call from its
// message to its first result. Steps are timed only when every message has a
// timestamp, since a missing one would make a duration up.
function messageSpans(messages) {
  const {byCall} = toolConnections(messages);
  let times = messages.map(message => parseTime(message.timestamp));
  if (times.includes(null)) times = times.map(() => null);
  /** @type {Span[]} */
  const spans = [];
  let previous = null;
  messages.forEach((message, index) => {
    const time = times[index];
    if (message.role === 'assistant') {
      const step = (id, name, kind, start, end) => spans.push({
        id, parent: null, name, kind, start, end, message: index, tokens: null, cost: null, error: '', order: spans.length,
      });
      step('m' + (index + 1), text(message.model) || text(message.name) || 'assistant', 'model', time === null ? null : previous ?? time, time);
      (message.tool_calls || []).forEach((call, number) => {
        const result = (byCall.get(call) || [])[0];
        step('m' + (index + 1) + '.' + (number + 1), toolName(call), 'tool', time, result === undefined ? time : times[result]);
      });
    }
    if (time !== null) previous = time;
  });
  return spans;
}

/**
 * The steps of one trajectory, with what can be drawn from them.
 * @param {Record<string, any>} trajectory
 * @param {Message[]} messages
 */
export function trajectorySteps(trajectory, messages) {
  const own = Array.isArray(trajectory?.spans);
  const {spans, skipped} = own ? recordSpans(trajectory.spans, messages) : {spans: messageSpans(messages), skipped: 0};
  const roots = spanTree(spans);
  // Timed when every step has a start. A step without an end lasts until its
  // last step ends, or no time at all.
  const timed = spans.length > 0 && spans.every(span => span.start !== null);
  // Every step, each before the steps inside it. Nothing here recurses, so a
  // deeply nested record cannot exhaust the call stack.
  const all = spanRows(roots);
  // When the steps are timed, every start is set, and the loop below sets every end.
  if (timed) {
    for (const node of all.toReversed()) {
      const ends = [node.span.start, node.span.end, ...node.children.map(child => child.span.end)].filter(value => value !== null);
      if (node.span.end === null || node.span.end < /** @type {number} */ (node.span.start)) node.span.end = Math.max(...ends);
    }
  }
  const begin = timed ? spans.reduce((low, span) => Math.min(low, /** @type {number} */ (span.start)), Infinity) : null;
  const finish = timed ? spans.reduce((high, span) => Math.max(high, /** @type {number} */ (span.end)), -Infinity) : null;
  const sum = key => spans.some(span => span[key] !== null) ? spans.reduce((total, span) => total + (span[key] ?? 0), 0) : null;
  const depth = all.reduce((deepest, node) => Math.max(deepest, node.depth + 1), 0);
  return {
    source: own ? 'record' : 'messages', spans, roots, skipped, timed, begin, end: finish, depth,
    // Totals count leaf steps only, so a parent's tokens are not counted again with its children's.
    tokens: own ? leafSum(all, 'tokens') : sum('tokens'), cost: own ? leafSum(all, 'cost') : sum('cost'),
    errors: spans.filter(span => span.error).length,
  };
}

function leafSum(nodes, key) {
  let total = null;
  for (const node of nodes) if (!node.children.length && node.span[key] !== null) total = (total ?? 0) + node.span[key];
  return total;
}

// The spans as a tree. Siblings run in start order when they all have one,
// and otherwise in the order the source lists them.
export function spanTree(spans) {
  /** @type {Map<string, SpanNode>} */
  const nodes = new Map(spans.map(span => [span.id, {span, depth: 0, children: []}]));
  /** @type {SpanNode[]} */
  const roots = [];
  for (const node of nodes.values()) {
    const parent = node.span.parent === null ? undefined : nodes.get(node.span.parent);
    (parent ? parent.children : roots).push(node);
  }
  const sort = list => {
    const timed = list.every(node => node.span.start !== null);
    list.sort((a, b) => (timed ? a.span.start - b.span.start : 0) || a.span.order - b.span.order);
  };
  sort(roots);
  for (const node of nodes.values()) sort(node.children);
  for (const node of spanRows(roots)) for (const child of node.children) child.depth = node.depth + 1;
  return roots;
}

// The tree as rows, depth first, leaving out the children of collapsed spans.
export function spanRows(roots, collapsed = new Set()) {
  /** @type {SpanNode[]} */
  const rows = [], stack = roots.toReversed();
  while (stack.length) {
    const node = stack.pop();
    rows.push(node);
    if (!collapsed.has(node.span.id)) for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
  }
  return rows;
}

/**
 * The steps as a graph. Each step leads to the step after it among its
 * siblings, and a step with steps inside it leads to the first of them.
 * Aggregated, the graph has one node per kind and name, so a loop of steps
 * becomes a cycle; unrolled, it has one node per step.
 * @param {SpanNode[]} roots
 * @param {{aggregate?: boolean, limit?: number}} options
 */
export function stepGraph(roots, {aggregate = true, limit = MAX_GRAPH_NODES} = {}) {
  /** @type {Map<string, {key: string, name: string, kind: string, depth: number, spans: Span[]}>} */
  const nodes = new Map();
  /** @type {Map<string, {from: string, to: string, count: number, calls: boolean}>} */
  const edges = new Map();
  let truncated = false;
  const keyOf = span => aggregate ? span.kind + '\u0000' + span.name : span.id;
  const edge = (from, to, calls) => {
    const id = from + '\u0001' + to + (calls ? '\u0001calls' : '');
    const entry = edges.get(id) || {from, to, count: 0, calls};
    entry.count++;
    edges.set(id, entry);
  };
  // Depth first, with one frame per list of siblings: where the walk is in it,
  // the node of the step they run inside, and the node of the step before.
  /** @type {{list: SpanNode[], next: number, parent: string | null, previous: string | null}[]} */
  const frames = [{list: roots, next: 0, parent: null, previous: null}];
  while (frames.length) {
    const frame = frames[frames.length - 1];
    if (frame.next >= frame.list.length) { frames.pop(); continue; }
    const node = frame.list[frame.next++], key = keyOf(node.span);
    let entry = nodes.get(key);
    if (!entry) {
      if (nodes.size >= limit) { truncated = true; break; }
      entry = {key, name: node.span.name, kind: node.span.kind, depth: node.depth, spans: []};
      nodes.set(key, entry);
    }
    entry.spans.push(node.span);
    entry.depth = Math.min(entry.depth, node.depth);
    if (frame.previous !== null) edge(frame.previous, key, false);
    else if (frame.parent !== null) edge(frame.parent, key, true);
    frame.previous = key;
    if (node.children.length) frames.push({list: node.children, next: 0, parent: key, previous: null});
  }
  const order = new Map([...nodes.keys()].map((key, index) => [key, index]));
  // Every edge joins two nodes of the graph.
  const place = key => /** @type {number} */ (order.get(key));
  return {
    nodes: [...nodes.values()],
    edges: [...edges.values()].map(entry => ({
      ...entry, direction: entry.from === entry.to ? 'self' : place(entry.to) > place(entry.from) ? 'forward' : 'back',
    })),
    truncated,
  };
}

// The kinds in order of first appearance, so each keeps one color.
export function spanKinds(spans) {
  return [...new Set(spans.map(span => span.kind))];
}

export function formatDuration(ms) {
  if (ms === null || !Number.isFinite(ms)) return '';
  if (ms < 1) return ms === 0 ? '0 ms' : '<1 ms';
  if (ms < 1000) return Math.round(ms) + ' ms';
  if (ms < 60000) return (ms / 1000).toFixed(ms < 10000 ? 2 : 1).replace(/\.?0+$/, '') + ' s';
  const seconds = Math.round(ms / 1000);
  if (seconds < 3600) return Math.floor(seconds / 60) + ' min' + (seconds % 60 ? ' ' + seconds % 60 + ' s' : '');
  const minutes = Math.round(seconds / 60);
  return Math.floor(minutes / 60) + ' h' + (minutes % 60 ? ' ' + minutes % 60 + ' min' : '');
}

// Round tick marks for a time axis of `length` milliseconds: a step of 1, 2, or
// 5 times a power of ten that gives at most `count` intervals.
export function timeTicks(length, count = 6) {
  if (!(length > 0)) return [0];
  const raw = length / count, power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map(factor => factor * power).find(value => value >= raw) ?? 10 * power;
  const ticks = [];
  for (let tick = 0; tick <= length + step * 1e-9; tick += step) ticks.push(tick);
  return ticks;
}
