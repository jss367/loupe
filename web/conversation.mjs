// The open record: its header, the conversation and its message overview, the
// twins and raw tabs, and moving between messages.
import {matchesRole} from './record-search.mjs';
import {argFields, argText, codeLanguage, isStandaloneToolOutput, stringContent} from './message-text.mjs';
import {fileEdits, toolConnections} from './tool-calls.mjs';
import {activateImages, imageMarkup} from './images.mjs';
import {renderPhases} from './phases.mjs';
import {esc, isJson, judgeTitle, outlineLabel, recordHash} from './reader-format.mjs';
import {$, api, logEvent, state, storePreference} from './reader-state.mjs';
import {beginView, cancelHighlight, collectMarks, flushHighlights, inScope, marked} from './search-marks.mjs';
import {linkedEvidence, syncUrl} from './url-state.mjs';
import {badge, updateNavigation} from './record-list.mjs';
import {changeTag, connectionLink, diffBlock, failedTag, renderChanges} from './file-changes.mjs';
import {renderStructure} from './structure.mjs';
import {openComparisonRecord, renderJudgePanel} from './judge.mjs';
import {evidenceMessages, evidenceSet, toggleEvidence, updateBookmark} from './reviews.mjs';
import {citedSet, markedByLayers, renderAnswerKey, renderFindings} from './annotations.mjs';
// Argument fields colored as the call's language, such as python's `code`.
const CODE_FIELDS = new Set(['code', 'command', 'cmd', 'script', 'source', 'program']);
const DIFF_FIELDS = new Set(['old_str', 'old_string', 'new_str', 'new_string']);
export function showEmpty(title, description) {
  $('welcome').classList.remove('hidden');
  $('welcome').innerHTML = '<b>' + esc(title) + '</b>' + esc(description);
  ['detail-head', 'toolbar', 'conversation', 'review-panel', 'message-navigation', 'trajectory-map', 'phase-band'].forEach(id => $(id).classList.add('hidden'));
  $('conversation').replaceChildren();
  cancelHighlight('conversation');
  state.marks = [];
}
export function renderHeader() {
  const record = state.record;
  if (!record) return;
  $('title').textContent = record.title;
  $('record-id').textContent = state.hideLabels ? 'Split ' + record.split + ' · row ' + record.row_index : record.source_id + ' · ' + record.split + ' row ' + record.row_index + ' · trajectory ID: ' + record.id;
  $('detail-meta').innerHTML = badge(record.label) + '<span>' + esc(record.dataset_title || ('Split ' + record.split)) + '</span><span>·</span><span>' + record.message_count + ' messages</span><span>·</span><span>' + record.tool_call_count + ' tool calls</span>';
  $('example-note').classList.toggle('hidden', state.hideLabels || !record.example_note);
  $('example-note').textContent = !state.hideLabels && record.example_note ? 'Audit note: ' + record.example_note : '';
  const evidence = record.trajectory.brief_evidence;
  const key = linkedEvidence.record === record.id && linkedEvidence.key;
  const entry = key && evidence && Object.hasOwn(evidence, key) && evidence[key];
  const showEvidence = Boolean(key && !state.hideLabels);
  const available = showEvidence && typeof entry?.label === 'string' && typeof entry.text === 'string';
  $('cited-evidence').classList.toggle('hidden', !showEvidence);
  $('cited-evidence-title').textContent = available ? entry.label : 'Cited evidence unavailable';
  $('cited-evidence-text').textContent = available ? entry.text : '';
  $('cited-evidence').open = showEvidence;
  $('blind-note').classList.toggle('hidden', !state.hideLabels);
  updateBookmark();
  $('pair-changes').classList.toggle('hidden', state.hideLabels || Boolean(record.twin_id) || !state.pairs?.has(record.id));
  renderJudgePanel();
  renderAnswerKey();
  renderEvaluation();
}
function renderEvaluation() {
  const panel = $('evaluation-panel'), evaluation = state.record?.evaluation ? state.record.trajectory.inspect : null;
  panel.classList.toggle('hidden', !evaluation);
  if (!evaluation) return;
  const {run, sample} = evaluation;
  $('evaluation-summary').textContent = 'Evaluation · ' + (run.eval?.task || 'Inspect') + ' · ' + (run.status || 'unknown status');
  const body = $('evaluation-body');
  body.replaceChildren();
  const facts = [['Model', run.eval?.model], ['Sample', state.hideLabels ? 'Hidden' : sample.id], ['Epoch', sample.epoch]];
  if (!state.hideLabels) {
    facts.push(['Target', sample.target]);
    for (const [name, score] of Object.entries(sample.scores || {})) {
      facts.push(['Score · ' + name, score.value], ['Explanation · ' + name, score.explanation]);
    }
    if (sample.error) facts.push(['Sample error', sample.error.message || sample.error]);
    if (run.error) facts.push(['Run error', run.error.message || run.error]);
  }
  for (const [name, value] of facts) {
    if (value == null || value === '') continue;
    const term = document.createElement('dt'), definition = document.createElement('dd');
    term.textContent = name;
    definition.textContent = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    body.append(term, definition);
  }
  if (state.hideLabels) {
    const note = document.createElement('p');
    note.textContent = 'Targets, scores, explanations, and errors are hidden with dataset labels.';
    body.append(note);
  }
}
// The overview uses message order, not elapsed time or message length.
let minimapObserver;
export function updateMinimap() {
  const evidence = evidenceMessages(), cited = citedSet();
  $('trajectory-map').querySelector('.map-key')?.classList.toggle('hidden', !cited.size);
  for (const button of $('trajectory-map').querySelectorAll('button')) {
    const index = Number(button.dataset.index);
    const matched = Boolean($('message-' + index)?.querySelector('mark:not(.evidence-quote)'));
    button.classList.toggle('has-match', matched);
    button.classList.toggle('has-evidence', evidence.has(index));
    button.classList.toggle('has-citation', cited.has(index));
    const label = button.dataset.label + (matched ? ' · search match' : '') + (evidence.has(index) ? ' · evidence' : '') + (cited.has(index) ? ' · cited in answer key' : '');
    button.title = label;
    button.setAttribute('aria-label', label);
  }
}
function renderMinimap() {
  $('phase-band').classList.toggle('hidden', state.tab !== 'conversation');
  if (state.tab === 'conversation') renderPhases($('phase-band'), state.record, state.meta.revision, jumpToMessage);
  minimapObserver?.disconnect();
  const map = $('trajectory-map');
  map.replaceChildren();
  map.classList.toggle('hidden', state.tab !== 'conversation');
  if (state.tab !== 'conversation') return;
  const caption = document.createElement('span');
  caption.className = 'map-caption';
  caption.textContent = 'Messages · outline: in view · ● match · ⚑ evidence · underline: file edit';
  const keyCaption = document.createElement('span');
  keyCaption.className = 'map-key hidden';
  keyCaption.textContent = ' · ◆ cited in answer key';
  caption.append(keyCaption);
  const changed = new Map();
  for (const edit of fileEdits(state.record.display_messages ?? state.record.trajectory.messages).filter(edit => !edit.failed)) changed.set(edit.message, changed.get(edit.message) || Boolean(edit.revertedBy || edit.reverts));
  const strip = document.createElement('div');
  strip.className = 'map-strip';
  const buttons = new Map();
  const roles = new Set();
  for (const option of [...$('message-outline').options].slice(1)) {
    const index = Number(option.value), message = (state.record.display_messages ?? state.record.trajectory.messages)[index];
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'map-message';
    button.dataset.role = ['user', 'assistant', 'tool', 'system'].includes(message.role) ? message.role : 'other';
    roles.add(button.dataset.role);
    button.dataset.index = String(index);
    button.dataset.label = 'Message ' + (index + 1) + ' · ' + option.dataset.name + ' · ' + option.dataset.preview + (changed.has(index) ? ' · file edit' + (changed.get(index) ? ' (reverted or reverting)' : '') : '');
    button.classList.toggle('has-change', changed.has(index));
    button.classList.toggle('has-revert', changed.get(index) === true);
    button.textContent = String(index + 1);
    // An empty marker, drawn by CSS on cited messages; the match and evidence marks use both pseudo-elements.
    const citation = document.createElement('span');
    citation.className = 'map-cite';
    citation.setAttribute('aria-hidden', 'true');
    button.append(citation);
    button.onclick = () => jumpToMessage(index);
    buttons.set('message-' + index, button);
    strip.append(button);
  }
  const legend = document.createElement('span');
  legend.className = 'map-roles';
  for (const role of roles) {
    const item = document.createElement('span');
    item.dataset.role = role;
    item.textContent = role;
    legend.append(item);
  }
  caption.append(legend);
  map.append(caption, strip);
  if (typeof IntersectionObserver !== 'undefined') {
    minimapObserver = new IntersectionObserver(entries => {
      for (const entry of entries) buttons.get(entry.target.id)?.classList.toggle('in-view', entry.isIntersecting);
    }, {root: $('conversation'), threshold: 0});
    for (const id of buttons.keys()) minimapObserver.observe($(id));
  }
  updateMinimap();
}
async function renderTwins(inner, id) {
  const el = (tag, content) => Object.assign(document.createElement(tag), {textContent: content});
  inner.textContent = 'Loading both trajectories…';
  let pair;
  try {
    pair = await api('/api/pairs/' + encodeURIComponent(id));
  } catch (error) {
    inner.textContent = error.message;
    return;
  }
  if (!inner.isConnected) return;
  const names = pair.side_names;
  const controls = el('div', '');
  controls.className = 'twin-controls';
  const next = el('button', 'Next difference'), status = el('span', '');
  status.setAttribute('aria-live', 'polite');
  controls.append(next, status);
  inner.replaceChildren(controls);
  const scores = state.judges.map(judge => [judgeTitle(judge), pair.records.map(key => judge.assessments[key]?.score)]);
  scores.push(['Record score', pair.record_scores]);
  const scored = scores.filter(([, values]) => values.some(Number.isFinite));
  for (const [title, values] of scored) {
    inner.append(el('p', title + ' · ' + values.map((score, i) => names[i] + ' ' + (score ?? 'unscored')).join(' · ')));
  }
  if (!scored.length) inner.append(el('p', 'No scores recorded for these twins.'));
  function appendRows(parent, a, b, c, d) {
    for (let offset = 0; offset < Math.max(b - a, d - c); offset++) {
      const row = el('div', '');
      row.className = 'twin-row';
      for (const [side, start, end] of [[0, a, b], [1, c, d]]) {
        const cell = el('section', ''), index = start + offset;
        cell.className = 'twin-cell';
        if (index < end) {
          const [role, content] = pair.messages[side][index];
          const source = el('button', names[side] + ' · message ' + (index + 1) + ' · ' + role);
          source.onclick = () => openComparisonRecord(pair.records[side], index);
          cell.append(source, el('pre', content));
        } else cell.textContent = names[side] + ' · No corresponding message';
        row.append(cell);
      }
      parent.append(row);
    }
  }
  const changes = [];
  for (const [op, a, b, c, d] of pair.alignment) {
    if (op === 'equal') {
      const context = el('details', '');
      context.className = 'twin-context';
      context.append(el('summary', (b - a) + ' matching ' + (b - a === 1 ? 'message' : 'messages')));
      context.ontoggle = () => {
        if (context.open && context.childElementCount === 1) appendRows(context, a, b, c, d);
      };
      inner.append(context);
    } else {
      const edit = el('section', '');
      edit.className = 'twin-edit';
      edit.append(el('h3', 'Difference ' + (changes.length + 1)));
      appendRows(edit, a, b, c, d);
      inner.append(edit);
      changes.push(edit);
    }
  }
  let position = -1;
  next.disabled = !changes.length;
  status.textContent = changes.length ? changes.length + (changes.length === 1 ? ' difference' : ' differences') : 'Identical trajectories';
  next.onclick = () => {
    position = (position + 1) % changes.length;
    changes[position].scrollIntoView({block: 'start'});
    status.textContent = 'Difference ' + (position + 1) + ' of ' + changes.length;
  };
}
export function renderConversation() {
  if (!state.record) return;
  renderFindings();
  beginView('conversation');
  const container = $('conversation');
  container.replaceChildren();
  const inner = document.createElement('div');
  inner.className = 'conversation-inner';
  container.append(inner);
  const pair = state.record.preference ? state.record.trajectory.preference : null;
  const showTwins = Boolean(state.record.twin_id) && !state.hideLabels;
  $('twins-tab').classList.toggle('hidden', !showTwins);
  if (!showTwins && state.tab === 'twins') state.tab = 'conversation';
  $('changes-tab').classList.toggle('hidden', Boolean(pair));
  $('structure-tab').classList.toggle('hidden', Boolean(pair));
  if (pair && (state.tab === 'changes' || state.tab === 'structure')) state.tab = 'conversation';
  for (const tab of ['conversation', 'twins', 'changes', 'structure', 'raw']) $(tab + '-tab').classList.toggle('selected', state.tab === tab);
  $('expand-tools').classList.toggle('hidden', state.tab !== 'conversation');
  $('expand-tools').textContent = state.expanded ? 'Collapse tools' : 'Expand tools';
  $('message-navigation').classList.toggle('hidden', state.tab !== 'conversation');
  if (state.tab === 'twins') {
    renderTwins(inner, state.record.id);
  } else if (state.tab === 'changes') {
    renderChanges(inner, state.record.display_messages ?? state.record.trajectory.messages);
  } else if (state.tab === 'structure') {
    renderStructure(inner, state.record);
  } else if (state.tab === 'raw') {
    const pre = document.createElement('pre');
    pre.className = 'raw';
    pre.innerHTML = marked(JSON.stringify(state.record.trajectory, null, 2), 'plain');
    inner.append(pre);
  } else {
    const messages = state.record.display_messages ?? state.record.trajectory.messages;
    const layerMarks = markedByLayers();
    let promptGroup, aGroup, bGroup;
    if (pair) {
      const note = document.createElement('p');
      note.className = 'preference-note';
      note.textContent = 'Compare both responses, then choose Response A, Response B, Tie, or Uncertain in Your review.';
      inner.append(note);
      const group = (title, parent) => {
        const section = document.createElement('section'), heading = document.createElement('h3');
        section.className = 'preference-group';
        section.setAttribute('aria-label', title);
        heading.textContent = title;
        section.append(heading);
        parent.append(section);
        return section;
      };
      promptGroup = group('Shared prompt', inner);
      promptGroup.hidden = pair.prompt_count === 0;
      const candidates = document.createElement('div');
      candidates.className = 'preference-pair';
      inner.append(candidates);
      const title = name => name + (state.hideLabels ? '' : pair.preferred === name ? ' · Preferred in dataset' : ' · Not preferred in dataset');
      aGroup = group(title('Response A'), candidates);
      bGroup = group(title('Response B'), candidates);
    }
    // A message counts as evidence when it is marked whole or holds a quote; its button shows only the whole mark.
    const evidence = evidenceSet(), flagged = evidenceMessages(), cited = citedSet();
    const connections = toolConnections(messages);
    const edits = new Map((pair ? [] : fileEdits(messages)).map(edit => [edit.call, edit]));
    const tools = new Map();
    for (const message of messages) {
      // Only calls with an ID can be linked to outputs, as on the server.
      for (const call of message.tool_calls || []) if (call.id != null) tools.set(call.id, call.name || call.function?.name || 'Tool');
    }
    const allPatterns = state.patterns;
    const outline = $('message-outline');
    outline.replaceChildren(new Option('Jump to message…', ''));
    messages.forEach((message, index) => {
      if (!matchesRole(message, $('role-filter').value)) return;
      // Marks follow the server's scope: out-of-scope messages get no marks.
      state.patterns = inScope(message, tools) ? allPatterns : [];
      const role = message.role || 'unknown', node = document.createElement('article');
      // Dataset-controlled roles never become HTML or CSS class attributes.
      node.className = 'message';
      if (['user', 'assistant', 'tool', 'system'].includes(role)) node.classList.add(role);
      node.classList.toggle('evidence', flagged.has(index));
      node.classList.toggle('cited', cited.has(index));
      node.classList.toggle('current', state.outlined === index);
      node.id = 'message-' + index;
      node.tabIndex = -1;
      // A message's own name is searchable for every role, so headings show
      // it; tool headings also show the linked call's name.
      const own = message.name ? String(message.name) : '';
      const linked = role === 'tool' && message.tool_call_id != null ? tools.get(message.tool_call_id) || '' : '';
      const base = role === 'tool' ? linked || own || 'Tool output' : role === 'user' ? 'User request' : role;
      const branch = pair ? index < pair.prompt_count ? 'Prompt' : index < pair.prompt_count + pair.a_count ? 'A' : 'B' : '';
      const name = (branch ? branch + ' · ' : '') + (own && own !== base ? base + ' · ' + own : base);
      // Tool names are searchable text, so a tool heading can carry a match.
      // The base is highlighted only when it is itself indexed text: a linked
      // or own tool name, or an own name that equals the role. A bare role
      // and the synthetic "Tool output" label never get marks.
      const indexedBase = role === 'tool' ? Boolean(linked || own) : own === base;
      const baseHtml = indexedBase ? marked(base, 'plain') : esc(base);
      const heading = own && own !== base ? baseHtml + ' · ' + marked(own, 'plain') : baseHtml;
      node.innerHTML = '<div class="message-head"><span class="role">' + heading + '</span><span class="message-head-right">' +
        '<button class="evidence-toggle" aria-pressed="' + evidence.has(index) + '" title="Mark this message as evidence for your review">' + (evidence.has(index) ? '⚑ Evidence' : '⚐ Evidence') + '</button>' +
        '<a class="message-number" href="' + esc(recordHash(state.record.id, index)) + '" title="Link to this message">' + String(index + 1).padStart(2, '0') + ' / ' + messages.length + '</a></span></div>';
      const layers = layerMarks.get(index);
      if (layers) {
        node.classList.add('layer-marked');
        const badges = document.createElement('div');
        badges.className = 'layer-badges';
        badges.textContent = 'Findings: ' + layers.join(' · ');
        node.append(badges);
      }
      /** @type {HTMLButtonElement} */ (node.querySelector('.evidence-toggle')).onclick = () => toggleEvidence(index);
      const text = stringContent(message.content ?? '');
      const imageParts = [...(message.content_parts || []), ...(message.tool_results || []).flatMap(output => output.content_parts || [])].filter(part => part.kind === 'image');
      const preview = (text || (message.tool_results || []).map(output => stringContent(output.content)).join(' ')).replace(/\s+/g, ' ').slice(0, 80) || (message.tool_calls || []).map(call => call.name || call.function?.name || 'Tool call').join(', ') || (imageParts.length ? 'Image' : 'Empty message');
      const option = new Option(outlineLabel(index, name, preview, flagged.has(index)), String(index));
      option.dataset.name = name;
      option.dataset.preview = preview;
      outline.append(option);
      if (isStandaloneToolOutput(message)) {
        const source = connections.byOutput.get(index);
        if (source) {
          node.classList.add('connected-output');
          node.append(connectionLink(source.index, '↖ ' + (source.call.name || source.call.function?.name || 'Tool') + ' · call in message ' + (source.index + 1)));
        }
      }
      const appendText = text => {
        if (isStandaloneToolOutput(message)) {
          const details = document.createElement('details');
          details.className = 'tool-output';
          details.open = state.expanded;
          const summary = document.createElement('summary');
          summary.textContent = text.replace(/\s+/g, ' ').slice(0, 145) || 'Empty output';
          const content = document.createElement('div');
          content.className = 'content';
          content.innerHTML = marked(text, 'plain');
          details.append(summary, content);
          node.append(details);
        } else if (text) {
          const content = document.createElement('div');
          content.className = 'content';
          content.innerHTML = marked(text, 'rich');
          node.append(content);
        }
      };
      if (!message.content_parts) appendText(text);
      const outputNodes = [], callNodes = [];
      for (const output of message.tool_results || []) {
        const source = connections.byResult.get(output), group = document.createElement('div');
        group.className = 'tool-exchange';
        if (source) group.append(connectionLink(source.index, '↖ Call in message ' + (source.index + 1)));
        const details = document.createElement('details'), summary = document.createElement('summary'), content = document.createElement('div');
        details.className = 'tool-output';
        details.open = state.expanded;
        const name = tools.get(output.tool_call_id);
        summary.innerHTML = (name ? marked(name, 'plain') : 'Tool output') + (output.is_error ? ' · Failed' : '');
        content.className = 'content';
        content.innerHTML = output.content_parts
          ? output.content_parts.map(part => part.kind === 'image' ? imageMarkup(part) : marked(stringContent(part.content), 'plain')).join('')
          : marked(stringContent(output.content), 'plain');
        details.append(summary, content);
        group.append(details);
        outputNodes.push(group);
        if (!message.content_parts) node.append(group);
      }
      if (message.tool_calls?.length) {
        const calls = document.createElement('div');
        calls.className = 'calls';
        for (const call of message.tool_calls) {
          const details = document.createElement('details');
          details.className = 'call';
          details.open = state.expanded;
          const summary = document.createElement('summary');
          const args = call.args ?? call.function?.arguments ?? {}, name = call.name || call.function?.name || 'Tool call';
          // Search indexes serialized arguments, including quotes, punctuation,
          // and escaped newlines. Show that same text while highlighting.
          const parsed = argFields(args), edit = edits.get(call);
          // Replacements and insertions show a diff in place of their text fields.
          const diffed = !state.patterns.length && edit && (edit.kind === 'replace' || edit.kind === 'insert');
          const fields = state.patterns.length ? null : diffed ? parsed.filter(([key]) => !DIFF_FIELDS.has(key)) : parsed;
          // A `language` argument names the code's language; otherwise the tool name does.
          const declaredLanguage = parsed?.find(([key]) => key === 'language');
          const language = codeLanguage(declaredLanguage ? declaredLanguage[1] : name);
          // The collapsed row previews the arguments as plain text, so search
          // marks and match counts come only from the full arguments below.
          const preview = document.createElement('span');
          preview.className = 'call-args';
          preview.textContent = (fields ? fields.map(([key, value]) => key + ': ' + argText(value)).join('  ') : stringContent(args)).replace(/\s+/g, ' ').slice(0, 160);
          summary.innerHTML = '<span class="call-name">' + marked(name, 'plain') + '</span>';
          summary.append(preview);
          let body;
          if (fields) {
            body = document.createElement('div');
            const list = document.createElement('dl');
            body.append(list);
            if (diffed) body.append(diffBlock(edit));
            for (const [key, value] of fields) {
              const term = document.createElement('dt'), text = argText(value), definition = document.createElement('dd');
              term.innerHTML = marked(key, 'plain');
              definition.innerHTML = marked(text, typeof value === 'string' && CODE_FIELDS.has(key) && language || 'plain');
              // Multi-line values, such as code, get a full-width block.
              definition.classList.toggle('block', text.includes('\n'));
              list.append(term, definition);
            }
          } else {
            body = document.createElement('pre');
            // Serialized arguments are colored as JSON; a raw string as the call's language.
            body.innerHTML = marked(stringContent(args), typeof args !== 'string' || isJson(args) ? 'json' : language || 'plain');
          }
          details.append(summary, body);
          const group = document.createElement('div');
          group.className = 'tool-exchange';
          group.append(details);
          const results = connections.byCall.get(call) || [];
          for (const result of results) group.append(connectionLink(result, '↳ Result · message ' + (result + 1)));
          if (edit?.failed) group.append(failedTag());
          if (edit?.revertedBy) group.append(changeTag('Reverted in message ' + (edit.revertedBy.message + 1), edit.revertedBy.message, 'revert'));
          if (edit?.reverts) group.append(changeTag('Reverts message ' + (edit.reverts.message + 1), edit.reverts.message, 'reverting'));
          calls.append(group);
          callNodes.push(group);
        }
        if (!message.content_parts) node.append(calls);
      }
      for (const part of message.content_parts || []) {
        if (part.kind === 'text') appendText(stringContent(part.content));
        else if (part.kind === 'image') node.insertAdjacentHTML('beforeend', imageMarkup(part));
        else if (part.kind === 'result') node.append(outputNodes[part.index]);
        else if (part.kind === 'call') {
          const calls = document.createElement('div');
          calls.className = 'calls';
          calls.append(callNodes[part.index]);
          node.append(calls);
        }
      }
      (pair ? index < pair.prompt_count ? promptGroup : index < pair.prompt_count + pair.a_count ? aGroup : bGroup : inner).append(node);
    });
    state.patterns = allPatterns;
    const count = outline.options.length - 1;
    $('visible-messages').textContent = count + ' / ' + messages.length + ' messages';
    outline.disabled = !count;
    if (!count) inner.innerHTML = '<div class="empty">No messages with this role. Choose another role above.</div>';
  }
  activateImages(container);
  renderMinimap();
  flushHighlights('conversation');
  collectMarks();
  updateNavigation();
}
// Scrolls to a message and focuses it. A jump from a link or a list also opens the message's tool details.
export function jumpToMessage(index, {expand = true} = {}) {
  if (state.tab !== 'conversation') { state.tab = 'conversation'; renderConversation(); }
  if (!$('message-' + index)) { $('role-filter').value = ''; renderConversation(); }
  const node = $('message-' + index);
  if (!node) return;
  if (expand) node.querySelectorAll('details').forEach(details => details.open = true);
  node.focus({preventScroll: true});
  scrollTarget = node;
  node.scrollIntoView({block: 'start', behavior: 'smooth'});
  state.message = index;
  syncUrl();
}
// The message a jump is still scrolling toward. It counts as in view until the scroll ends.
let scrollTarget = null;
$('conversation').addEventListener('scrollend', () => { scrollTarget = null; });
function inView(node) {
  const view = $('conversation').getBoundingClientRect(), box = node.getBoundingClientRect();
  return box.bottom > view.top && box.top < view.bottom;
}
function topmostMessage() {
  const top = $('conversation').getBoundingClientRect().top + 10;
  return [...$('conversation').querySelectorAll('.message')].find(node => node.getBoundingClientRect().bottom > top);
}
export function focusedMessageIndex() {
  const focused = document.activeElement?.closest?.('.message');
  if (focused) return Number(focused.id.replace('message-', ''));
  const visible = topmostMessage();
  return visible ? Number(visible.id.replace('message-', '')) : null;
}
// Steps to the next or previous message the role filter shows. It counts from
// the focused or outlined message while part of that message is in view, or
// while a jump is still scrolling to it, and otherwise starts at the topmost
// visible message. Tool details stay as they are.
export function stepMessage(delta) {
  if (state.tab !== 'conversation') return false;
  const nodes = [...$('conversation').querySelectorAll('.message')];
  if (!nodes.length) return false;
  const current = document.activeElement?.closest?.('.message') ?? $('conversation').querySelector('.message.current');
  const target = current && (current === scrollTarget || inView(current)) ? nodes[nodes.indexOf(current) + delta]
    : topmostMessage();
  if (target) jumpToMessage(Number(target.id.replace('message-', '')), {expand: false});
}
for (const tab of ['conversation', 'twins', 'changes', 'structure', 'raw']) $(tab + '-tab').onclick = () => {
  state.tab = tab;
  renderConversation();
  logEvent('tab', {id: state.id, tab});
};
// Tool details open and close in place, and the focused message, when in view,
// or else the topmost visible message stays where it is, so the reader keeps their place when the content above it changes height.
$('expand-tools').onclick = () => {
  state.expanded = !state.expanded;
  $('expand-tools').textContent = state.expanded ? 'Collapse tools' : 'Expand tools';
  const container = $('conversation'), focused = document.activeElement?.closest?.('.message');
  // A focused message scrolled out of view is not where the reader is, so the topmost visible message anchors instead.
  const anchor = focused && inView(focused) ? focused : topmostMessage();
  const before = anchor?.getBoundingClientRect().top;
  for (const details of container.querySelectorAll('details.tool-output, details.call')) details.open = state.expanded;
  if (!anchor) return;
  container.style.scrollBehavior = 'auto';
  container.scrollTop += anchor.getBoundingClientRect().top - before;
  container.style.scrollBehavior = '';
};
$('role-filter').onchange = () => { renderConversation(); $('conversation').scrollTop = 0; };
// The outline goes back to its placeholder after each jump. A select fires change
// only for a new choice, so this lets the reader jump to the same message again.
$('message-outline').onchange = () => {
  const value = $('message-outline').value;
  if (value === '') return;
  jumpToMessage(Number(value));
  $('message-outline').value = '';
};
// The last message focused keeps its outline after focus moves elsewhere.
$('conversation').addEventListener('focusin', event => {
  const node = event.target.closest('.message');
  if (!node) return;
  $('conversation').querySelector('.message.current')?.classList.remove('current');
  node.classList.add('current');
  state.outlined = Number(node.id.replace('message-', ''));
});
$('keep-outline').checked = state.keepOutline;
$('conversation').classList.toggle('keep-outline', state.keepOutline);
$('keep-outline').onchange = () => {
  state.keepOutline = $('keep-outline').checked;
  storePreference('loupe-keep-outline', String(state.keepOutline));
  $('conversation').classList.toggle('keep-outline', state.keepOutline);
};
