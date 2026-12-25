import {diffTokens, tokenize} from './prompt-diff.mjs';

export function hasPromptHistory(note) {
  return Array.isArray(note?.prompt_history) && note.prompt_history.length > 0 &&
    note.prompt_history.every(entry => typeof entry?.id === 'string' && typeof entry.text === 'string');
}

export function promptHistory(revisions) {
  const history = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = `Prompt history (${revisions.length})`;
  const picker = document.createElement('select');
  picker.setAttribute('aria-label', 'Prompt revision');
  for (const revision of revisions) picker.add(new Option(revision.label || revision.id, revision.id));
  const full = document.createElement('pre');
  const comparison = document.createElement('div');
  const render = () => {
    const revision = revisions[picker.selectedIndex];
    full.textContent = revision.text;
    comparison.replaceChildren();
    const parent = revisions.find(entry => entry.id === revision.parent);
    if (!parent) return;
    const heading = document.createElement('strong');
    heading.textContent = `Changes from ${parent.label || parent.id}`;
    const diff = document.createElement('pre');
    const parts = diffTokens(tokenize(parent.text), tokenize(revision.text)) ||
      [{t:'-', s:parent.text}, {t:'+', s:revision.text}];
    for (const part of parts) {
      const tag = part.t === '-' ? 'del' : part.t === '+' ? 'ins' : 'span';
      const span = document.createElement(tag);
      span.textContent = part.s;
      diff.append(span);
    }
    comparison.append(heading, diff);
  };
  picker.onchange = render;
  history.ontoggle = () => { if (history.open) render(); };
  history.className = 'prompt-history';
  history.append(summary, picker, comparison, full);
  return history;
}
