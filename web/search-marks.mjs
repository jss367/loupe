// Search highlighting: which messages a search covers, syntax coloring, the
// <mark> elements and their budgets, the regular-expression worker, and moving
// between matches.
import {MAX_MARKS, matchesRole, parseQuery, scanRanges, termPatterns} from './record-search.mjs';
import {MAX_COLOR_TOKENS, codeTokens, formatRich, quoteRanges} from './message-text.mjs';
import {toolResults} from './tool-calls.mjs';
import {esc, sliceRanges} from './reader-format.mjs';
import {$, notify, state} from './reader-state.mjs';
import {updateMinimap} from './conversation.mjs';
import {markQuote} from './quote-marks.mjs';
const HIGHLIGHT_BUDGET = 2000;
// Highlight patterns are set only after the server accepted the same query,
// so the browser never runs a pattern the server rejected as unsafe.
export function setPatterns(query, regex) {
  const parsed = parseQuery(query, {regex});
  state.patterns = termPatterns(parsed);
  state.scope = {roles: parsed.roles, tools: parsed.tools, regex};
  state.query = {terms: parsed.terms, regex};
}
// Does a message fall inside the role:/tool: scope of the current search?
export function inScope(message, toolNames) {
  const {roles, tools} = state.scope;
  if (roles.length && !roles.some(role => matchesRole(message, role))) return false;
  if (!tools.length) return true;
  const names = (message.tool_calls || []).map(call => String(call.name || call.function?.name || '').toLowerCase());
  for (const result of toolResults(message)) if (toolNames.has(result.tool_call_id)) names.push(toolNames.get(result.tool_call_id).toLowerCase());
  if (message.role === 'tool' && message.name) names.push(String(message.name).toLowerCase());
  return names.some(name => tools.includes(name));
}
// Escaped slices of source with syntax tokens colored. Calls must cover
// adjacent slices in order. A token cut by a slice boundary becomes two
// spans, so a <mark> around a slice always stays one element.
function painter(source, tokens) {
  let next = 0;
  return (from, to) => {
    if (state.colorBudget <= 0) return esc(source.slice(from, to));
    let out = '', at = from;
    while (next < tokens.length && tokens[next][0] < to) {
      const [start, end, kind] = tokens[next];
      if (end <= at) { next++; continue; }
      if (state.colorBudget <= 0) break;
      // Search ranges may split one token into several spans; count each node.
      state.colorBudget--;
      const cut = Math.min(end, to);
      out += esc(source.slice(at, Math.max(start, at))) + '<span class="tok-' + kind + '">' + esc(source.slice(Math.max(start, at), cut)) + '</span>';
      at = cut;
      if (end > to) break;
      next++;
    }
    return out + esc(source.slice(at, to));
  };
}
// Escape text, color it as the given language, and wrap the given [start,
// end) ranges in <mark>. This is the only place marks are emitted, so the
// per-view budget is enforced here: a single range that rich() splits across
// lines still counts one mark per line.
function highlight(text, ranges, language = null) {
  const source = String(text ?? ''), paint = painter(source, codeTokens(source, language, state.colorBudget));
  let out = '', start = 0;
  for (const [from, to] of ranges) {
    if (state.markBudget <= 0) { state.truncated[state.view] = true; break; }
    state.markBudget--;
    out += paint(start, from) + '<mark>' + paint(from, to) + '</mark>';
    start = to;
  }
  return out + paint(start, source.length);
}
// Literal terms are marked synchronously: matching is linear. Regular
// expressions are matched in a worker with a time limit (flushHighlights), so
// a pattern that is slow on this text cannot freeze the tab. Until the worker
// answers, the text renders without marks. Each view marks at most MAX_MARKS
// ranges so a broad term cannot flood the page with elements. The mode is
// 'rich' for light markdown, or a language to color, or 'plain'.
export function marked(text, mode, patterns = state.patterns) {
  const source = String(text ?? '');
  const render = ranges => mode === 'rich' ? rich(source, ranges) : highlight(source, ranges, mode);
  if (!patterns.length) return render([]);
  if (!state.scope.regex) {
    const scan = state.markBudget > 0 ? scanRanges(source, patterns, state.markBudget) : {ranges: [], truncated: true};
    if (scan.truncated) state.truncated[state.view] = true;
    return render(scan.ranges);
  }
  const id = ++state.segmentId;
  state.segments.set(id, {text: source, mode});
  return '<span data-hl="' + id + '">' + render([]) + '</span>';
}
// Each view (record list, conversation) owns at most one highlight job with
// its own worker and watchdog. Re-rendering a view terminates its previous
// job first, so a slow pattern on an abandoned view cannot delay or cancel
// the view that replaced it. Every job ends with terminate(), whether it
// completed, timed out, or was cancelled, so workers never accumulate.
export function beginView(view) {
  state.view = view;
  state.markBudget = MAX_MARKS;
  state.colorBudget = MAX_COLOR_TOKENS;
  state.truncated[view] = false;
}
function endJob(view, job) {
  clearTimeout(job.timer);
  job.worker.terminate();
  if (state.highlightJobs[view] === job) state.highlightJobs[view] = null;
}
export function cancelHighlight(view) {
  if (state.highlightJobs[view]) endJob(view, state.highlightJobs[view]);
}
export function flushHighlights(view) {
  cancelHighlight(view);
  if (!state.segments.size) return;
  const pending = state.segments;
  state.segments = new Map();
  const job = {worker: new Worker('/highlight.mjs', {type: 'module'}), pending, budget: state.markBudget, timer: null};
  job.worker.onmessage = ({data}) => {
    if (state.highlightJobs[view] !== job) return;
    endJob(view, job);
    state.view = view;
    state.markBudget = job.budget;
    // Repaint every pending segment under one shared color budget, including
    // those with no matches. Preserve the allocation of out-of-scope code.
    const root = view === 'conversation' ? $('conversation') : $('records');
    const retainedColors = [...root.querySelectorAll('[class^="tok-"]')].filter(node => !node.closest('[data-hl]')).length;
    state.colorBudget = Math.max(0, MAX_COLOR_TOKENS - retainedColors);
    if (data.truncated) state.truncated[view] = true;
    for (const [id, ranges] of data.results) {
      const node = document.querySelector('[data-hl="' + id + '"]'), segment = pending.get(id);
      if (!node || !segment) continue;
      node.innerHTML = segment.mode === 'rich' ? rich(segment.text, ranges) : highlight(segment.text, ranges, segment.mode);
    }
    if (view === 'conversation') collectMarks();
  };
  job.timer = setTimeout(() => {
    if (state.highlightJobs[view] !== job) return;
    endJob(view, job);
    notify('Highlighting stopped after 2 seconds because this pattern is slow on this text. Search results are unaffected.', true);
    if (view === 'conversation') collectMarks();
  }, HIGHLIGHT_BUDGET);
  state.highlightJobs[view] = job;
  job.worker.postMessage({query: state.query, segments: [...pending].map(([id, segment]) => ({id, text: segment.text})), limit: job.budget});
  if (view === 'conversation') $('match-count').textContent = 'Highlighting…';
}
const MAX_QUOTE_PLACES = 200;
// The parts of a message a quote can sit in: its text, each tool output, and
// each tool argument. quotableText in message-text.mjs lists the same parts.
const QUOTE_HOLDERS = '.content, .call dt, .call dd, .call pre';
// Marks the reviewer's evidence quotes in the open conversation, in place.
// Search marks are written into the HTML from the message source; a quote is
// marked afterwards on the rendered text, because it can cross Markdown markup.
// A quote the message does not show as one run of text, such as arguments
// drawn as a diff, gets no mark, and its chip still jumps to the message.
// Every save of the review asks for the marks, so they are redrawn only when
// the quotes changed. `redrawn` says the conversation's text was just drawn
// again, which removed the marks.
// Scrolls the conversation to the first place a message shows a quote, for a
// quote that is not marked, such as one from a compared notebook. Returns
// whether the message shows it.
export function scrollToQuote(message, quote) {
  for (const holder of $('message-' + message)?.querySelectorAll(QUOTE_HOLDERS) ?? []) {
    const [found] = quoteRanges(holder.textContent, quote, 1);
    if (!found) continue;
    const walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT);
    let offset = 0;
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      const length = text.nodeValue.length;
      if (offset + length > found[0]) {
        const range = document.createRange(), view = $('conversation').getBoundingClientRect();
        range.setStart(text, found[0] - offset);
        range.setEnd(text, Math.min(length, found[0] - offset + 1));
        $('conversation').scrollBy({top: range.getBoundingClientRect().top - view.top - view.height / 2, behavior: 'smooth'});
        return true;
      }
      offset += length;
    }
  }
  return false;
}
let markedQuotes = '';
export function markEvidenceQuotes({redrawn = false} = {}) {
  const shown = state.record && state.tab === 'conversation';
  const wanted = shown ? state.record.id + '\n' + JSON.stringify(state.reviews[state.record.id]?.evidence_quotes ?? []) : '';
  if (!redrawn && wanted === markedQuotes) return;
  markedQuotes = wanted;
  const root = $('conversation'), parents = new Set();
  for (const mark of root.querySelectorAll('mark.evidence-quote')) {
    parents.add(mark.parentNode);
    mark.replaceWith(...mark.childNodes);
  }
  for (const parent of parents) parent.normalize();
  if (!shown) return;
  // Each quote marks at most MAX_QUOTE_PLACES places, and a conversation holds at most MAX_MARKS quote marks,
  // the cap search marks have. A quote past the cap keeps its chip, which jumps to its message.
  let budget = MAX_MARKS;
  (state.reviews[state.record.id]?.evidence_quotes ?? []).forEach((item, position) => {
    const node = $('message-' + item.message);
    if (!node || budget <= 0) return;
    const marks = markQuote(node.querySelectorAll(QUOTE_HOLDERS), item.quote, Math.min(MAX_QUOTE_PLACES, budget));
    budget -= marks.length;
    for (const mark of marks) mark.dataset.quote = String(position);
  });
}
export function collectMarks() {
  markEvidenceQuotes({redrawn: true});
  state.marks = [...$('conversation').querySelectorAll('mark:not(.evidence-quote)')];
  state.match = -1;
  $('match-controls').classList.toggle('hidden', !state.patterns.length);
  $('match-count').textContent = state.highlightJobs.conversation ? 'Highlighting…'
    : state.truncated.conversation ? 'First ' + state.marks.length.toLocaleString() + ' matches shown' : state.marks.length + ' matches';
  $('prev-match').disabled = $('next-match').disabled = !state.marks.length;
  updateMinimap();
}
export function rich(text, ranges) {
  const source = String(text ?? '');
  return formatRich(source, (from, to, language) =>
    highlight(source.slice(from, to), sliceRanges(ranges, from, to), language));
}
function jumpMatch(delta) {
  if (!state.marks.length) return;
  state.marks[state.match]?.classList.remove('current');
  state.match = state.match === -1 ? (delta > 0 ? 0 : state.marks.length - 1) : (state.match + delta + state.marks.length) % state.marks.length;
  const mark = state.marks[state.match];
  for (let parent = mark.parentElement; parent; parent = parent.parentElement) if (parent.tagName === 'DETAILS') parent.open = true;
  mark.classList.add('current');
  mark.scrollIntoView({block: 'center', behavior: 'smooth'});
  $('match-count').textContent = (state.match + 1) + ' / ' + state.marks.length + ' matches';
}
$('prev-match').onclick = () => jumpMatch(-1);
$('next-match').onclick = () => jumpMatch(1);
