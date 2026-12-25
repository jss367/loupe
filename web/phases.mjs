// Phase ranges and evidence use the message numbers displayed by the reader (1-based).
export const PHASE_NAMES = ['Planning', 'Implementation', 'Testing', 'Revision'];
export function validatePhases(value, count) {
  if (!Array.isArray(value)) throw Error('Phases must be a JSON array.');
  return value.map((phase, i) => {
    const fail = text => { throw Error('Phase ' + (i + 1) + ': ' + text); };
    if (!phase || !PHASE_NAMES.includes(phase.name)) fail('choose Planning, Implementation, Testing, or Revision.');
    if (!Number.isInteger(phase.start) || !Number.isInteger(phase.end) || phase.start < 1 || phase.end < phase.start || phase.end > count) fail('use a valid inclusive message range from 1 to ' + count + '.');
    if (phase.notes != null && typeof phase.notes !== 'string') fail('notes must be text.');
    const evidence = phase.evidence ?? [];
    if (!Array.isArray(evidence) || evidence.some(n => !Number.isInteger(n) || n < 1 || n > count)) fail('evidence must contain valid message numbers.');
    return {name: phase.name, start: phase.start, end: phase.end, notes: phase.notes || '', evidence: [...new Set(evidence)], source: phase.source === 'manual' ? 'manual' : 'imported'};
  }).sort((a, b) => a.start - b.start || a.end - b.end);
}

const cache = new Map();
function dataFor(record, revision) {
  const key = 'loupe-phases:' + revision + ':' + record.id;
  if (!cache.has(key)) {
    let phases = [], error = '', valid = false;
    /** @type {ReturnType<typeof validatePhases> | null} */
    let stored = null;
    try {
      const saved = localStorage.getItem(key);
      if (saved !== null) stored = validatePhases(JSON.parse(saved), record.trajectory.messages.length);
    } catch (e) { error = e.message; }
    try {
      phases = stored ?? validatePhases(record.trajectory.phases ?? [], record.trajectory.messages.length);
      valid = stored !== null || record.trajectory.phases !== undefined;
    } catch (e) { error = e.message; }
    // `valid` is false when the record's own `phases` field is missing or is not Loupe's phase list.
    cache.set(key, {key, phases, error, selected: null, valid});
  }
  return cache.get(key);
}
export function phasesForExport(record, revision) {
  const data = dataFor(record, revision);
  // Leave the record's own `phases` field alone unless Loupe has phases for it.
  return data.valid ? {...record.trajectory, phases: data.phases} : record.trajectory;
}
export function renderPhases(root, record, revision, jump) {
  const data = dataFor(record, revision), count = record.trajectory.messages.length;
  root.replaceChildren();
  const el = (tag, text, parent = root) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    parent.append(node);
    return node;
  };
  const button = (text, parent, action) => {
    const node = el('button', text, parent);
    node.type = 'button'; node.onclick = action; return node;
  };
  const strip = el('nav'); strip.className = 'phase-strip'; strip.setAttribute('aria-label', 'Trajectory phases');
  data.phases.forEach((phase, index) => {
    if (index) { const arrow = el('span', '→', strip); arrow.setAttribute('aria-hidden', 'true'); }
    const node = button(phase.name + ' · ' + phase.start + '–' + phase.end, strip, () => {
      data.selected = index;
      renderPhases(root, record, revision, jump);
      jump(phase.start - 1);
    });
    node.setAttribute('aria-pressed', String(data.selected === index));
  });
  strip.hidden = !data.phases.length;
  const status = el('div', data.error); status.setAttribute('role', 'status'); status.className = 'phase-status';
  const save = phases => {
    let checked;
    try {
      checked = validatePhases(phases, count);
    } catch (e) { status.textContent = 'Could not save phases: ' + e.message; return; }
    data.phases = checked; data.error = ''; data.selected = null; data.valid = true;
    try {
      localStorage.setItem(data.key, JSON.stringify(checked));
    } catch (e) {
      data.error = 'Phases kept in memory but could not be saved in this browser: ' + e.message + '. Download JSON before reloading or closing this page.';
    }
    renderPhases(root, record, revision, jump);
  };
  const selected = data.phases[data.selected];
  if (selected) {
    const detail = el('div'); detail.className = 'phase-evidence';
    el('strong', selected.name + ' · messages ' + selected.start + '–' + selected.end + ' · ' + selected.source, detail);
    el('p', selected.notes || 'No supporting notes supplied.', detail);
    if (!selected.evidence.length) el('span', 'No supporting messages supplied.', detail);
    for (const number of selected.evidence) {
      const message = record.trajectory.messages[number - 1];
      const preview = typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? '');
      button('Evidence · message ' + number + ' · ' + preview.slice(0, 160), detail, () => jump(number - 1));
    }
  }
  const editor = el('details');
  el('summary', 'Author or import phases', editor);
  if (!data.phases.length) el('p', 'No phases yet · Planning → Implementation → Testing → Revision', editor);
  el('p', 'Message ranges are inclusive. Gaps, overlaps, and repeated phases are allowed. Saved in this browser; JSON downloads include phases.', editor);
  const form = el('form', '', editor); form.className = 'phase-form';
  const field = (label, tag, type) => {
    const wrapper = el('label', label, form), input = el(tag, '', wrapper);
    input.setAttribute('aria-label', label);
    if (type) input.type = type;
    return input;
  };
  const name = field('Phase', 'select');
  PHASE_NAMES.forEach(value => { const option = el('option', value, name); option.value = value; });
  const start = field('First message', 'input', 'number'), end = field('Last message', 'input', 'number');
  for (const input of [start, end]) { input.min = 1; input.max = count; input.required = true; }
  const notes = field('Supporting notes', 'textarea'); notes.maxLength = 20000;
  const evidence = field('Evidence message numbers (comma-separated)', 'input', 'text');
  let editing = null;
  const submit = el('button', 'Add phase', form); submit.type = 'submit';
  form.onsubmit = event => {
    event.preventDefault();
    const phase = {name: name.value, start: Number(start.value), end: Number(end.value), notes: notes.value,
      evidence: evidence.value.trim() ? evidence.value.split(',').map(n => n.trim() ? Number(n) : NaN) : [], source: 'manual'};
    save(editing === null ? [...data.phases, phase] : data.phases.map((old, i) => i === editing ? phase : old));
  };
  data.phases.forEach((phase, index) => {
    const row = el('div', phase.name + ' · ' + phase.start + '–' + phase.end + ' ', editor);
    button('Edit', row, () => {
      editing = index; name.value = phase.name; start.value = phase.start; end.value = phase.end;
      notes.value = phase.notes; evidence.value = phase.evidence.join(', '); submit.textContent = 'Save phase'; name.focus();
    });
    button('Delete', row, () => save(data.phases.filter((_, i) => i !== index)));
  });
  const label = el('label', 'Import phases JSON (replaces this trajectory’s phases)', editor);
  const file = el('input', '', label); file.type = 'file'; file.accept = '.json,application/json';
  file.onchange = async () => {
    const chosen = file.files[0]; if (!chosen) return;
    try {
      const parsed = JSON.parse(await chosen.text());
      if (!file.isConnected) return;
      const phases = validatePhases(Array.isArray(parsed) ? parsed : parsed.phases, count).map(p => ({...p, source: 'imported'}));
      save(phases);
    } catch (e) { status.textContent = 'Could not import phases: ' + e.message; }
  };
}
