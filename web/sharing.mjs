import {argFields, argText, stringContent} from './message-text.mjs';
import {toolResults} from './tool-calls.mjs';
import {imageController, imageMarkup, imageStyles} from './images.mjs';
import {quoteMarkSource} from './quote-marks.mjs';
// A self-contained, read-only document. Dataset text is always escaped before
// entering HTML; the only executable content is the fixed viewer controller.
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const pretty = value => stringContent(value) ?? '';
function rich(value) {
  const lines = pretty(value).split('\n'), result = [];
  let code = null;
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      if (code) { result.push('<pre>' + esc(code.join('\n')) + '</pre>'); code = null; }
      else code = [];
    } else if (code) code.push(line);
    else {
      const text = esc(line).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
      result.push(/^#{1,4} /.test(line) ? '<h3>' + text.replace(/^#{1,4} /, '') + '</h3>' : text + '\n');
    }
  }
  if (code) result.push('<pre>' + esc(code.join('\n')) + '</pre>');
  return result.join('');
}
// `markQuote` is the function of that name in quote-marks.mjs, whose source the page carries beside this one.
function controller(markQuote) {
  const select = /** @type {HTMLSelectElement} */ (document.getElementById('trajectory'));
  const sections = /** @type {HTMLElement[]} */ ([...document.querySelectorAll('.trajectory')]);
  const jump = /** @type {HTMLSelectElement} */ (document.getElementById('jump'));
  function show(index) {
    select.value = String(index);
    sections.forEach((section, i) => { section.hidden = i !== index; });
    jump.replaceChildren(new Option('Jump to message…', ''));
    /** @type {NodeListOf<HTMLElement>} */ (sections[index].querySelectorAll('.message')).forEach(node => jump.add(new Option(node.dataset.heading, node.id)));
  }
  function followHash() {
    const target = document.getElementById(location.hash.slice(1));
    const section = /** @type {HTMLElement | null} */ (target?.closest('.trajectory'));
    // Going back to the address without a fragment returns to the first trajectory.
    if (!location.hash) show(0);
    if (!section) return;
    show(sections.indexOf(section));
    if (target.classList.contains('message')) {
      target.querySelectorAll('details').forEach(node => { node.open = true; });
      target.focus();
    }
    target.scrollIntoView();
  }
  // Choosing the message already in the address fires no hashchange, so follow it directly.
  const go = hash => { if (location.hash === '#' + hash) followHash(); else location.hash = hash; };
  select.onchange = () => go(sections[Number(select.value)].id);
  jump.onchange = () => { if (jump.value) go(jump.value); };
  document.getElementById('expand').onclick = () => {
    /** @type {NodeListOf<HTMLDetailsElement>} */ (sections[Number(select.value)].querySelectorAll('.tool')).forEach(node => { node.open = true; });
  };
  document.getElementById('collapse').onclick = () => {
    /** @type {NodeListOf<HTMLDetailsElement>} */ (sections[Number(select.value)].querySelectorAll('.tool')).forEach(node => { node.open = false; });
  };
  window.addEventListener('hashchange', followHash);
  // Quoted evidence is marked in the message text.
  // The page marks at most 2,000 places, so short quotes cannot fill it with elements.
  let budget = 2000;
  /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.message[data-quotes]')).forEach(node => {
    for (const quote of JSON.parse(node.dataset.quotes)) {
      if (budget > 0) budget -= markQuote(node.querySelectorAll('.content, details.tool > pre, details.tool > .arg-name'), quote, Math.min(200, budget)).length;
    }
  });
  show(0);
  followHash();
}
export function staticViewer(records, {reviews = {}} = {}) {
  if (!records.length) throw Error('Choose at least one trajectory to export.');
  const sections = records.map((record, r) => {
    const messages = record.display_messages ?? record.trajectory.messages, review = reviews[record.id];
    const evidence = new Set(review?.evidence ?? []), quotes = review?.evidence_quotes ?? [];
    const callsById = new Map();
    messages.forEach((message, i) => (message.tool_calls ?? []).forEach(call => {
      if (call.id != null) callsById.set(call.id, [...(callsById.get(call.id) ?? []), {call, index: i}]);
    }));
    const link = (i, text) => '<a href="#t' + r + '-m' + (i + 1) + '">' + esc(text) + '</a>';
    const articles = messages.map((message, i) => {
      const role = message.role || 'unknown';
      const source = callsById.get(message.tool_call_id);
      const origin = source?.length === 1 ? source[0] : null;
      const name = message.name || (role === 'tool' && (origin?.call.name || origin?.call.function?.name)) || '';
      const heading = (i + 1) + ' · ' + role + (name ? ' · ' + name : '');
      const textHtml = text => role === 'tool' && !message.tool_results?.length
        ? '<details class="tool"><summary>Tool output · ' + esc(pretty(text).replace(/\s+/g, ' ').slice(0, 120)) + '</summary><pre>' + esc(pretty(text)) + '</pre></details>'
        : '<div class="content">' + rich(text) + '</div>';
      const results = (message.tool_results ?? []).map(output => {
        const entries = callsById.get(output.tool_call_id), origin = entries?.length === 1 && entries[0].index < i ? entries[0] : null;
        return (origin ? link(origin.index, '↑ Call in message ' + (origin.index + 1)) : '') +
          '<details class="tool"><summary>' + esc(origin?.call.name || origin?.call.function?.name || 'Tool output') + (output.is_error ? ' · Failed' : '') + '</summary>' +
          (output.content_parts ? output.content_parts.map(part => part.kind === 'image' ? imageMarkup(part, {offline: true}) : '<pre>' + esc(pretty(part.content)) + '</pre>').join('') : '<pre>' + esc(pretty(output.content)) + '</pre>') + '</details>';
      });
      const calls = (message.tool_calls ?? []).map(call => {
        // Object arguments show one field per row, as the reader does, so string values keep their real line breaks.
        const args = call.args ?? call.function?.arguments ?? {}, fields = argFields(args);
        let html = '<details class="tool"><summary>' + esc(call.name || call.function?.name || 'Tool call') + '</summary>' +
          (fields ? fields.map(([key, value]) => '<div class="arg-name">' + esc(key) + '</div><pre>' + esc(argText(value)) + '</pre>').join('') : '<pre>' + esc(pretty(args)) + '</pre>') + '</details>';
        if (call.id != null && callsById.get(call.id)?.length === 1) {
          messages.forEach((output, j) => {
            if (j > i && toolResults(output).some(result => result.tool_call_id === call.id)) html += link(j, '↓ Result in message ' + (j + 1)) + ' ';
          });
        }
        return html;
      });
      const body = message.content_parts
        ? message.content_parts.map(part => part.kind === 'text' ? textHtml(part.content) : part.kind === 'image' ? imageMarkup(part, {offline: true}) : part.kind === 'call' ? calls[part.index] : results[part.index]).join('')
        : textHtml(message.content ?? '') + results.join('') + calls.join('');
      const callLink = role === 'tool' && !message.tool_results?.length && origin ? link(origin.index, '↑ Call in message ' + (origin.index + 1)) : '';
      const quoted = quotes.filter(item => item.message === i).map(item => item.quote);
      return '<article class="message ' + (evidence.has(i) || quoted.length ? 'evidence' : '') + '" id="t' + r + '-m' + (i + 1) + '" tabindex="-1" data-heading="' + esc(heading) + '"' +
        (quoted.length ? ' data-quotes="' + esc(JSON.stringify(quoted)) + '"' : '') + '><div class="message-head">' + link(i, heading) +
        (evidence.has(i) ? '<span>Marked evidence</span>' : quoted.length ? '<span>Quoted evidence</span>' : '') + '</div>' + callLink + body + '</article>';
    });
    const pair = record.preference ? record.trajectory.preference : null;
    const group = (title, items) => '<section class="preference-group"><h2>' + esc(title) + '</h2>' + items.join('') + '</section>';
    const transcript = pair
      ? (pair.prompt_count ? group('Shared prompt', articles.slice(0, pair.prompt_count)) : '') +
        '<div class="preference-pair">' + group('Response A' + (pair.preferred === 'Response A' ? ' · Preferred in dataset' : ' · Not preferred in dataset'), articles.slice(pair.prompt_count, pair.prompt_count + pair.a_count)) +
        group('Response B' + (pair.preferred === 'Response B' ? ' · Preferred in dataset' : ' · Not preferred in dataset'), articles.slice(pair.prompt_count + pair.a_count)) + '</div>'
      : articles.join('');
    const quoteList = quotes.length ? '<ul class="quotes">' + quotes.map(item => '<li>' + link(item.message, 'Message ' + (item.message + 1)) + ' <q>' + esc(item.quote) + '</q></li>').join('') + '</ul>' : '';
    const reviewHtml = review ? '<details class="review" open><summary>Shared review · ' + esc(review.verdict || 'No judgment') + '</summary>' + (review.tags?.length ? '<p class="meta">Tags: ' + esc(review.tags.join(', ')) + '</p>' : '') + '<div class="content">' + esc(review.notes || '') + '</div>' + quoteList + '</details>' : '';
    return '<section class="trajectory" id="t' + r + '"' + (r ? ' hidden' : '') + '><h1>' + esc(record.title) + '</h1><p class="meta">' + messages.length + ' messages · ' + esc(record.id) + (record.label != null ? ' · Label: ' + esc(record.label) : '') + '</p>' + reviewHtml + transcript + '<details class="raw"><summary>Raw trajectory JSON</summary><pre>' + esc(JSON.stringify(record.trajectory, null, 2)) + '</pre></details></section>';
  }).join('');
  return '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data:; base-uri \'none\'; form-action \'none\'"><title>' + esc(records.length === 1 ? records[0].title : 'Shared trajectories') + ' · Loupe</title><style>' + styles + imageStyles + '</style></head><body><header><b>Loupe</b><span>Shared trajectories · read-only · works offline</span></header><nav aria-label="Viewer controls"><label>Trajectory <select id="trajectory">' + records.map((record, i) => '<option value="' + i + '">' + esc(record.title || record.id) + '</option>').join('') + '</select></label><label>Message <select id="jump"></select></label><button id="expand">Expand tools</button><button id="collapse">Collapse tools</button></nav><main>' + sections + '</main><footer>Exported from Loupe. This file contains the shared trajectory data. Use your browser’s Find command to search; expand tools first to search their contents.</footer><script>' + quoteMarkSource + ';(' + controller.toString() + ')(markQuote);(' + imageController.toString() + ')(document);</script></body></html>';
}
const styles = `
.preference-pair{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:20px}.preference-group{min-width:0}.preference-group h2{font:600 15px/1.6 system-ui,sans-serif}@media(max-width:800px){.preference-pair{grid-template-columns:minmax(0,1fr)}}
:root{color-scheme:light;--ink:#19213b;--accent:#4944c8;--line:#d9dfec}*{box-sizing:border-box}body{margin:0;background:#f7f8fc;color:var(--ink);font:15px/1.6 system-ui,sans-serif}header,nav,main,footer{max-width:1050px;margin:auto;padding:20px 28px}header{display:flex;gap:20px;align-items:center;border-bottom:1px solid var(--line)}header b{font:750 28px system-ui,sans-serif}header span,.meta,footer{color:#596781;font-size:13px}nav{display:flex;flex-wrap:wrap;gap:12px;align-items:end}label{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1}select,button{font:inherit;color:var(--ink);background:white;border:1px solid var(--line);border-radius:6px;padding:8px;max-width:100%}select{width:100%}button,summary{cursor:pointer}h1{font:700 30px/1.3 system-ui,sans-serif;overflow-wrap:anywhere}a{color:var(--accent)}.message{background:white;border:1px solid var(--line);border-left:3px solid #9286ed;border-radius:8px;padding:18px;margin:18px 0;overflow-wrap:anywhere;scroll-margin-top:15px}.message:target,.message:focus{outline:2px solid var(--accent);outline-offset:2px}.message-head{display:flex;justify-content:space-between;gap:15px;margin-bottom:14px;font-size:13px}.message-head a{text-decoration:none;font-weight:600}.evidence{border-left:4px solid #bc8d30}.content{white-space:pre-wrap;overflow-wrap:anywhere}.content h3{margin:8px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f0f3fa;padding:14px;border-radius:6px;font:13px/1.6 ui-monospace,monospace}code{background:#f0f3fa;font-size:13px}details{margin:12px 0}summary{overflow-wrap:anywhere;color:var(--accent)}.arg-name{margin-top:10px;font:600 13px ui-monospace,monospace;color:#596781}.review{padding:14px;background:#edf2e7;border-radius:8px}.quotes{margin:10px 0 0;padding-left:18px;font-size:14px}.quotes q{white-space:pre-wrap;overflow-wrap:anywhere}mark.evidence-quote{background:#fff0d9;box-shadow:inset 0 -2px #bc8d30;border-radius:2px;color:inherit}[hidden]{display:none!important}@media(max-width:600px){header,nav,main,footer{padding:15px}header{align-items:start;flex-direction:column;gap:4px}nav label{flex-basis:100%}.message{padding:12px}h1{font-size:25px}}@media print{nav,footer{display:none}.trajectory[hidden]{display:block!important}.message{break-inside:avoid}}
`;
