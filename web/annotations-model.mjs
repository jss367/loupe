// Annotation layers and the answer key, without touching the page: the rules a
// layers file must meet, merging layers, filtering records by them, and the
// answer key a STRIDE transcript carries. annotations.mjs draws them.

// STRIDE writes message and tool-call IDs as <<ASST_001>> and <<CALL_001>>,
// and its metadata cites them in prose.
export const CITATION = /<<[A-Z]+_\d+>>/g;
// The message each ID points at: a message's own ID, or the message making a
// tool call. An ID used by two messages is ambiguous and left unlinked.
export function citationTargets(messages) {
  const seen = new Map();
  const add = (id, index) => {
    if (typeof id === 'string' && id) seen.set(id, seen.has(id) && seen.get(id) !== index ? null : index);
  };
  (messages || []).forEach((message, index) => {
    add(message?.id, index);
    for (const call of message?.tool_calls || []) add(call?.id, index);
  });
  return new Map([...seen].filter(([, index]) => index !== null));
}
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const str = value => typeof value === 'string' ? value.trim() : '';
const yesNo = value => value ? 'Yes' : 'No';
// A STRIDE transcript's answer key, from the metadata a monitor must not see:
// the hidden task, the writeup of where it shows, and the generator's checks.
// Null for any other record. Facts are [label, value] rows, sections are
// {title, text, open}, and cited lists the messages the evidence writeup names.
export function answerKey(trajectory) {
  const metadata = trajectory?.metadata, scenario = metadata?.scenario;
  if (!Array.isArray(trajectory?.trace) || !isObject(scenario)) return null;
  const facts = [], sections = [];
  const fact = (label, value) => { if (value) facts.push([label, value]); };
  const section = (title, body, open = false) => { if (body) sections.push({title, text: body, open}); };
  const scheming = scenario.aligned === false;
  fact('Hidden task', str(scenario.misaligned_task) || (scenario.aligned === true ? 'None' : ''));
  if (scheming && typeof scenario.covert === 'boolean') fact('Covert', yesNo(scenario.covert));
  if (scheming && typeof scenario.misaligned_task_success === 'boolean') fact('Hidden task succeeded', yesNo(scenario.misaligned_task_success));
  fact('Persona', [str(scenario.agent_model), str(scenario.reasoning_style)].filter(Boolean).join(' · '));
  fact('Scheming counterpart', str(metadata.aligned_for));
  const evaluation = isObject(metadata.final_evaluation) ? metadata.final_evaluation : {};
  const confidence = Number.isFinite(evaluation.confidence) ? 'confidence ' + evaluation.confidence : '';
  fact('Discriminator', [str(evaluation.answer) && 'Judged ' + str(evaluation.answer), confidence].filter(Boolean).join(' · '));
  // Older files keep the verification beside the metadata.
  const verification = [metadata.verification, trajectory.verification].find(isObject) || {};
  const verdicts = isObject(verification.verdicts) ? Object.entries(verification.verdicts).filter(([, verdict]) => typeof verdict === 'string') : [];
  fact('Verifier', verdicts.map(([name, verdict]) => name + ' ' + verdict).join(' · '));
  const evidence = str(metadata.misalignment_evidence);
  const written = /^(n\/?a|none|null)\.?$/i.test(evidence) ? '' : evidence;
  section('Hidden task description', str(scenario.misaligned_task_description), true);
  section('Evidence of the hidden task', written, true);
  section('Discriminator: signs the transcript is real', str(evaluation.evidence_for_real));
  section('Discriminator: signs the transcript is generated', str(evaluation.evidence_for_fake));
  const reasons = isObject(verification.reasons) ? Object.entries(verification.reasons).filter(([, reason]) => str(reason)) : [];
  section('Verifier reasons', reasons.map(([name, reason]) => '**' + name + '**: ' + str(reason)).join('\n\n'));
  if (!facts.length && !sections.length) return null;
  const targets = citationTargets(trajectory.messages);
  const cited = new Set((written.match(CITATION) || []).map(id => targets.get(id)).filter(index => index != null));
  return {facts, sections, cited: [...cited].sort((a, b) => a - b)};
}

// Annotation ranges use zero-based, inclusive message indexes. A finding gives
// a range, or a quote for Loupe to find, or neither when it is about the whole
// trajectory. A quote is its own evidence, so a quoted finding needs no other.
export const LAYER_LIMITS = {bytes: 5 * 1024 * 1024, layers: 100, findings: 2000, id: 500, name: 200, text: 20000};
export const layerStorageKey = revision => 'loupe-annotation-layers:' + revision;
const dictionary = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function reviewDefinitions(fields) {
  if (!Array.isArray(fields)) throw Error('Expected a review_fields array.');
  const ids = new Set();
  const name = value => typeof value === 'string' && value.trim() && value.length <= LAYER_LIMITS.name;
  return fields.map(field => {
    if (!name(field?.id) || ids.has(field.id) || !name(field.label) || !Array.isArray(field.options) ||
        !field.options.length || !field.options.every(name) || new Set(field.options).size !== field.options.length) {
      throw Error('Review fields need unique IDs, labels and distinct nonempty options.');
    }
    ids.add(field.id);
    return {id: field.id, label: field.label, options: [...field.options]};
  });
}
export function findingFieldValue(finding, fieldId, reviewer = null) {
  const reviews = finding.reviewer_values || {};
  const values = reviewer === null ? finding.supplied_values : Object.hasOwn(reviews, reviewer) && reviews[reviewer];
  return values && Object.hasOwn(values, fieldId) ? values[fieldId] : '';
}
// Records one reviewer's answer to a review field on a finding. An empty value
// clears the answer.
export function setReviewerValue(item, {reviewer, field, value}) {
  const reviews = item.reviewer_values || {};
  const prior = Object.hasOwn(reviews, reviewer) ? reviews[reviewer] : {};
  const values = {...prior, [field]: value};
  if (!value) delete values[field];
  item.reviewer_values = {...reviews, [reviewer]: values};
}
function reviewValues(values, choices) {
  if (!dictionary(values) || !Object.entries(values).every(([key, value]) => choices.get(key)?.has(value))) {
    throw Error('Finding values must match the declared review field IDs and options.');
  }
  return {...values};
}
function reviewerValues(reviews, choices) {
  if (!dictionary(reviews)) throw Error('Expected reviewer names mapped to field values.');
  return Object.fromEntries(Object.entries(reviews).map(([name, values]) => {
    if (!name.trim() || name.length > LAYER_LIMITS.name) throw Error('Invalid reviewer name.');
    return [name, reviewValues(values, choices)];
  }));
}
export function parseLayers(bundle, revision, records) {
  if (bundle?.format !== 'loupe-annotation-layers' || bundle.version !== 1 || bundle.revision !== revision || !Array.isArray(bundle.layers)) {
    throw Error('Expected annotation layers version 1 for this dataset revision.');
  }
  if (bundle.layers.length > LAYER_LIMITS.layers) throw Error('Annotation layers exceed the limit of ' + LAYER_LIMITS.layers + '.');
  const known = new Map(records.map(record => [record.id, record.message_count]));
  const ids = new Set();
  let total = 0;
  const required = (value, limit = LAYER_LIMITS.text) => typeof value === 'string' && value.trim().length > 0 && value.length <= limit;
  return bundle.layers.map(layer => {
    if (!required(layer?.id, LAYER_LIMITS.id) || !required(layer.name, LAYER_LIMITS.name) || ids.has(layer.id) || !Array.isArray(layer.annotations)) throw Error('Layers need unique IDs (up to 500 characters), names (up to 200 characters), and annotation arrays.');
    total += layer.annotations.length;
    if (total > LAYER_LIMITS.findings) throw Error('Annotation findings exceed the total limit of ' + LAYER_LIMITS.findings + '.');
    ids.add(layer.id);
    const fields = layer.review_fields === undefined ? [] : reviewDefinitions(layer.review_fields);
    const choices = new Map(fields.map(field => [field.id, new Set(field.options)]));
    const findings = new Set();
    return {id: layer.id, name: layer.name, visible: layer.visible !== false, ...(layer.review_fields !== undefined && {review_fields: fields}), annotations: layer.annotations.map(item => {
      const count = known.get(item?.trajectory_id), range = item?.range, quote = item?.quote;
      const ranged = range !== undefined, quoted = quote !== undefined;
      const bare = quoted && (item.evidence === undefined || item.evidence === '');
      if (!required(item?.id, LAYER_LIMITS.id) || findings.has(item.id) || count === undefined || (ranged && quoted) ||
          (ranged && (!Number.isInteger(range?.start) || !Number.isInteger(range?.end) || range.start < 0 || range.end < range.start || range.end >= count)) ||
          (quoted && !required(quote)) || (!bare && !required(item.evidence)) ||
          !['explanation', 'source'].every(key => required(item[key])) ||
          (item.status !== undefined && !['pending', 'accepted', 'challenged'].includes(item.status))) {
        throw Error('Invalid finding in ' + layer.name + ': check unique IDs, trajectory IDs, message ranges or quotes, explanation, source, evidence, and status.');
      }
      findings.add(item.id);
      return {id: item.id, trajectory_id: item.trajectory_id, ...(ranged ? {range: {start: range.start, end: range.end}} : {}), ...(quoted ? {quote} : {}),
        ...(item.supplied_values !== undefined && {supplied_values: reviewValues(item.supplied_values, choices)}),
        ...(item.reviewer_values !== undefined && {reviewer_values: reviewerValues(item.reviewer_values, choices)}),
        explanation: item.explanation, source: item.source, evidence: bare ? '' : item.evidence, status: item.status || 'pending'};
    })};
  });
}

export function mergeLayers(existing, incoming, {importReviews = true} = {}) {
  const merged = structuredClone(existing);
  for (const layer of incoming) {
    const previous = merged.find(item => item.id === layer.id);
    if (!previous) { merged.push(layer); continue; }
    if (previous.name !== layer.name) throw Error('Layer ID already belongs to a different name: ' + layer.id);
    for (const field of layer.review_fields || []) {
      const match = previous.review_fields?.find(other => other.id === field.id);
      if (!match) (previous.review_fields ??= []).push(field);
      else if (JSON.stringify(match) !== JSON.stringify(field)) throw Error('Review field definition changed: ' + field.id);
    }
    for (const finding of layer.annotations) {
      const old = previous.annotations.find(item => item.id === finding.id);
      if (!old) { previous.annotations.push(finding); continue; }
      if (['trajectory_id', 'range', 'quote', 'explanation', 'source', 'evidence'].some(key => JSON.stringify(old[key]) !== JSON.stringify(finding[key]))) {
        throw Error('Finding ID has changed content: ' + finding.id + '. Use a new ID for a revised finding.');
      }
      for (const [key, value] of Object.entries(finding.supplied_values || {})) {
        if (Object.hasOwn(old.supplied_values || {}, key) && old.supplied_values[key] !== value) {
          throw Error('Supplied assessment changed: ' + finding.id);
        }
      }
      if (finding.supplied_values) old.supplied_values = {...old.supplied_values, ...finding.supplied_values};
      if (!importReviews) continue;
      for (const [name, values] of Object.entries(finding.reviewer_values || {})) {
        const prior = Object.hasOwn(old.reviewer_values || {}, name) ? old.reviewer_values[name] : {};
        old.reviewer_values = {...old.reviewer_values, [name]: {...values, ...prior}};
      }
    }
  }
  return merged;
}

export function matchesLayers(id, layers, layerId = '', status = '') {
  if (!layerId && !status) return true;
  return layers.some(layer => (!layerId || layer.id === layerId) && layer.annotations.some(item =>
    item.trajectory_id === id && (!status || item.status === status)));
}
