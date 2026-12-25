// The Changes tab and the pieces the conversation shares with it: line diffs,
// links between tool calls and their results, and revert and failure tags.
import {stringContent} from './message-text.mjs';
import {fileEdits, lineDiff, toolConnections, toolResults} from './tool-calls.mjs';
import {editAction, esc} from './reader-format.mjs';
import {state} from './reader-state.mjs';
import {inScope, marked} from './search-marks.mjs';
import {jumpToMessage} from './conversation.mjs';
export function connectionLink(index, text) {
  const button = document.createElement('button');
  button.className = 'tool-connection';
  button.textContent = text;
  button.onclick = () => jumpToMessage(index);
  return button;
}
// A line diff of one edit. Large files written whole start collapsed.
const MAX_DIFF_LINES = 400;
export function diffBlock(edit) {
  const rows = lineDiff(edit.before, edit.after);
  const block = document.createElement('div');
  block.className = 'diff';
  for (const [op, text] of rows.slice(0, MAX_DIFF_LINES)) {
    const line = document.createElement('div');
    line.className = 'diff-line' + (op === '-' ? ' removed' : op === '+' ? ' added' : '');
    line.innerHTML = '<span class="diff-op" aria-hidden="true">' + op + '</span>' + marked(text, 'plain');
    block.append(line);
  }
  if (rows.length > MAX_DIFF_LINES) {
    const more = document.createElement('div');
    more.className = 'diff-more';
    more.textContent = (rows.length - MAX_DIFF_LINES).toLocaleString() + ' more lines; see the call in its message.';
    block.append(more);
  }
  if (edit.kind !== 'write' || rows.length <= 30) return block;
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = 'Show ' + rows.length.toLocaleString() + ' written lines';
  details.append(summary, block);
  return details;
}
// Changes lists every recognized file edit, grouped by path in order of each
// file's first edit, with diffs, tool results, and reverts linked to messages.
export function renderChanges(inner, messages) {
  const edits = fileEdits(messages), connections = toolConnections(messages), tools = new Map();
  for (const message of messages) for (const call of message.tool_calls || []) if (call.id != null) tools.set(call.id, call.name || call.function?.name || 'Tool');
  const note = 'Edits made through shell commands, such as sed or output redirection, are not detected.';
  if (!edits.length) { inner.innerHTML = '<div class="empty"><b>No file edits found</b>' + esc(note) + '</div>'; return; }
  const files = new Map();
  for (const edit of edits) {
    if (!files.has(edit.path)) files.set(edit.path, []);
    files.get(edit.path).push(edit);
  }
  const reverted = edits.filter(edit => edit.revertedBy).length, failed = edits.filter(edit => edit.failed).length;
  // Paths under one shared directory are shown relative to it.
  const paths = [...files.keys()], root = paths.length > 1 ? paths.reduce((prefix, path) => {
    while (!path.startsWith(prefix)) prefix = prefix.slice(0, prefix.slice(0, -1).lastIndexOf('/') + 1);
    return prefix;
  }, paths[0].slice(0, paths[0].lastIndexOf('/') + 1)) : '';
  const plural = (count, word) => count + ' ' + word + (count === 1 ? '' : 's');
  const summary = document.createElement('p');
  summary.className = 'changes-summary';
  summary.textContent = plural(edits.length, 'edit') + ' to ' + plural(files.size, 'file') + (root.length > 1 ? ' under ' + root : '') + (reverted ? ' · ' + reverted + ' reverted' : '') + (failed ? ' · ' + failed + ' failed' : '') + '. ' + note;
  inner.append(summary);
  const allPatterns = state.patterns;
  for (const [path, list] of files) {
    const section = document.createElement('section');
    section.className = 'change-file';
    section.classList.toggle('has-revert', list.some(edit => edit.revertedBy));
    // A path is searchable argument text, so it is marked when any edit's message is in scope.
    state.patterns = list.some(edit => inScope(messages[edit.message], tools)) ? allPatterns : [];
    section.innerHTML = '<h3><span class="change-path" title="' + esc(path) + '">' + marked(root.length > 1 ? path.slice(root.length) : path, 'plain') + '</span><span class="change-count">' + plural(list.length, 'edit') + '</span></h3>';
    for (const edit of list) {
      state.patterns = inScope(messages[edit.message], tools) ? allPatterns : [];
      const entry = document.createElement('div');
      entry.className = 'change';
      entry.classList.toggle('reverted', Boolean(edit.revertedBy));
      entry.classList.toggle('failed', edit.failed);
      const head = document.createElement('div');
      head.className = 'change-head';
      const action = document.createElement('span');
      action.className = 'change-action';
      action.textContent = editAction(edit) + ' · ' + edit.tool;
      head.append(action, connectionLink(edit.message, 'Message ' + (edit.message + 1)));
      if (edit.failed) head.append(failedTag());
      if (edit.revertedBy) head.append(changeTag('Reverted in message ' + (edit.revertedBy.message + 1), edit.revertedBy.message, 'revert'));
      if (edit.reverts) head.append(changeTag('Reverts message ' + (edit.reverts.message + 1), edit.reverts.message, 'reverting'));
      entry.append(head);
      const result = (connections.byCall.get(edit.call) || [])[0];
      if (result !== undefined) {
        const output = stringContent(toolResults(messages[result]).find(output => output.tool_call_id === edit.call.id)?.content ?? '').replace(/\s+/g, ' ').trim();
        const line = document.createElement('div');
        line.className = 'change-result';
        // The result is its own message, so it follows that message's search scope.
        state.patterns = inScope(messages[result], tools) ? allPatterns : [];
        line.innerHTML = 'Result: ' + (output ? marked(output.slice(0, 160), 'plain') : 'empty') + (output.length > 160 ? '…' : '');
        state.patterns = inScope(messages[edit.message], tools) ? allPatterns : [];
        entry.append(line);
      }
      if (edit.kind !== 'undo') entry.append(diffBlock(edit));
      section.append(entry);
    }
    inner.append(section);
  }
  state.patterns = allPatterns;
}
// The tool reported an error, so the diff shows an attempt that was not applied.
export function failedTag() {
  const tag = document.createElement('span');
  tag.className = 'change-tag failed';
  tag.textContent = 'Failed, not applied';
  return tag;
}
export function changeTag(text, index, kind) {
  const button = connectionLink(index, text);
  button.className = 'change-tag ' + kind;
  return button;
}
