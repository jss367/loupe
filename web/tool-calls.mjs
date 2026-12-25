// Tool calls in a transcript, without touching the page: links between calls
// and their outputs, file edits read from call arguments, and line diffs.
/** @import {Message, ToolResult} from './server-data' */
/** @type {(message: Message) => (Message | ToolResult)[]} */
export const toolResults = message => [...(message.role === 'tool' && message.tool_call_id != null ? [message] : []), ...(message.tool_results || [])];

// Links between tool calls and their outputs, by call ID: the messages that
// answer each call, and the call behind each output message and each result.
// Refuse ambiguous IDs instead of guessing which invocation produced an output.
/** @param {Message[]} messages */
export function toolConnections(messages) {
  const calls = new Map(), outputs = new Map();
  messages.forEach((message, index) => {
    for (const call of message.tool_calls || []) {
      if (call.id == null) continue;
      const entries = calls.get(call.id) || [];
      entries.push({index, call});
      calls.set(call.id, entries);
    }
    for (const result of toolResults(message)) {
      const entries = outputs.get(result.tool_call_id) || [];
      entries.push({index, result});
      outputs.set(result.tool_call_id, entries);
    }
  });
  const byCall = new Map(), byOutput = new Map(), byResult = new Map();
  for (const [id, entries] of calls) {
    if (entries.length !== 1) continue;
    const {index, call} = entries[0];
    const results = (outputs.get(id) || []).filter(result => result.index > index);
    byCall.set(call, [...new Set(results.map(result => result.index))]);
    for (const result of results) {
      byOutput.set(result.index, {index, call});
      byResult.set(result.result, {index, call});
    }
  }
  return {byCall, byOutput, byResult};
}

// File edits recognized from tool-call arguments rather than tool names, so
// `text_editor`, `str_replace_editor`, and Edit/Write-style tools all count.
// Reads (`view`) and shell commands that write files are not edits here.
const EDIT_COMMANDS = new Set(['str_replace', 'create', 'write', 'insert', 'undo_edit']);
const firstString = (args, keys) => keys.map(key => args[key]).find(value => typeof value === 'string');

export function editFromArgs(args) {
  if (typeof args === 'string') { try { args = JSON.parse(args); } catch { return null; } }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  const path = firstString(args, ['path', 'file_path']);
  const command = typeof args.command === 'string' ? args.command : null;
  if (!path || (command && !EDIT_COMMANDS.has(command))) return null;
  const before = firstString(args, ['old_str', 'old_string']), after = firstString(args, ['new_str', 'new_string']);
  const text = firstString(args, ['file_text', 'content']);
  if (command === 'undo_edit') return {path, kind: 'undo', before: null, after: null};
  if (command === 'insert' && after !== undefined) return {path, kind: 'insert', before: '', after, line: args.insert_line ?? null};
  if ((!command || command === 'str_replace') && before !== undefined && after !== undefined) return {path, kind: 'replace', before, after};
  if ((!command || command === 'create' || command === 'write') && text !== undefined) return {path, kind: 'write', before: null, after: text};
  return null;
}

// Editor error messages, such as text_editor's "No replacement was performed"
// or "did not appear verbatim". Only the result's first line is checked, since
// a successful edit can echo a file snippet containing any of these phrases.
const EDIT_FAILURE = /^\s*(?:error|failed|failure)\b|no replacement was performed|did not appear verbatim|multiple occurrences|not found in|does not exist|no such file|already exists|permission denied|is not a valid|invalid `?(?:path|command|insert_line)/i;
const FAILED_STATUS = new Set(['error', 'failed', 'failure']);
const failedFlags = value => value?.is_error === true || value?.success === false ||
  FAILED_STATUS.has(String(value?.status ?? '').toLowerCase());
// A structured result is never serialized whole, since that joins an echoed
// snippet onto the first line. Its status flags and its leading text are read
// instead: the first text block of a content array, or an object's error,
// message, output, or text field.
function leadingText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return leadingText(content.find(block => typeof block === 'string' || typeof block?.text === 'string'));
  if (content && typeof content === 'object') {
    const field = ['error', 'message', 'output', 'text'].find(key => typeof content[key] === 'string');
    return field ? content[field] : '';
  }
  return '';
}
export function editFailed(result) {
  if (!result) return false;
  const content = result.content;
  if (failedFlags(result) || (content && typeof content === 'object' && !Array.isArray(content) && (failedFlags(content) || typeof content.error === 'string'))) return true;
  return EDIT_FAILURE.test(leadingText(content).trimStart().split('\n', 1)[0].slice(0, 500));
}

// Every recognized edit in message order. An edit whose tool result reports
// an error is kept as a failed attempt. Among applied edits, a replacement
// that swaps back an earlier one's text, or an undo, is linked to the edit
// it reverts.
/** @param {Message[]} messages */
export function fileEdits(messages) {
  const edits = [], calls = new Map();
  messages.forEach((message, index) => {
    for (const call of message.tool_calls || []) {
      if (call.id != null) calls.set(call.id, calls.has(call.id) ? null : index);
      const edit = editFromArgs(call.args ?? call.function?.arguments);
      if (edit) edits.push({...edit, message: index, call, tool: call.name || call.function?.name || 'Tool call', failed: false, reverts: null, revertedBy: null});
    }
  });
  // A result is the first later tool message answering a call ID used once.
  const results = new Map();
  messages.forEach((message, index) => {
    for (const result of toolResults(message)) {
      const source = calls.get(result.tool_call_id);
      if (source != null && source < index && !results.has(result.tool_call_id)) results.set(result.tool_call_id, result);
    }
  });
  for (const edit of edits) if (edit.call.id != null && calls.get(edit.call.id) != null) edit.failed = editFailed(results.get(edit.call.id));
  const applied = edits.filter(edit => !edit.failed);
  applied.forEach((edit, position) => {
    const earlier = applied.slice(0, position).reverse().filter(prior => prior.path === edit.path && !prior.revertedBy && prior.kind !== 'undo');
    const target = edit.kind === 'undo' ? earlier[0]
      : edit.kind === 'replace' ? earlier.find(prior => prior.kind === 'replace' && prior.before === edit.after && prior.after === edit.before)
      : null;
    if (target) { target.revertedBy = edit; edit.reverts = target; }
  });
  return edits;
}

// Line diff as [op, text] rows with op ' ', '-', or '+'. The common prefix and
// suffix are kept as context; a middle too large for an exact LCS is shown as
// a block removal followed by a block addition.
export const MAX_DIFF_CELLS = 250000;
export function lineDiff(before, after) {
  const a = before === null || before === '' ? [] : String(before).split('\n');
  const b = after === null || after === '' ? [] : String(after).split('\n');
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const midA = a.slice(start, endA), midB = b.slice(start, endB), middle = [];
  if (midA.length * midB.length > MAX_DIFF_CELLS) {
    // A file-sized spread can exceed the engine's function argument limit.
    for (const line of midA) middle.push(['-', line]);
    for (const line of midB) middle.push(['+', line]);
  } else {
    // lengths[i][j] is the LCS length of midA[i:] and midB[j:].
    const lengths = Array.from({length: midA.length + 1}, () => new Uint32Array(midB.length + 1));
    for (let i = midA.length - 1; i >= 0; i--) {
      for (let j = midB.length - 1; j >= 0; j--) {
        lengths[i][j] = midA[i] === midB[j] ? lengths[i + 1][j + 1] + 1 : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < midA.length || j < midB.length) {
      if (i < midA.length && j < midB.length && midA[i] === midB[j]) { middle.push([' ', midA[i]]); i++; j++; }
      else if (i < midA.length && (j === midB.length || lengths[i + 1][j] >= lengths[i][j + 1])) middle.push(['-', midA[i++]]);
      else middle.push(['+', midB[j++]]);
    }
  }
  return [...a.slice(0, start).map(line => [' ', line]), ...middle, ...a.slice(endA).map(line => [' ', line])];
}
