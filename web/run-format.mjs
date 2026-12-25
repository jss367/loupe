// What an Oversight run file must contain. The page and `loupe.py check` (check.py)
// apply the same rules; tests/run-format-cases.json holds the cases both must agree on.
export const textField = value => typeof value === 'string' && value.trim().length > 0;

export function validPrompt(prompt) {
  const content = prompt?.content;
  const structured = content !== null && typeof content === 'object' && Object.keys(content).length > 0;
  return textField(prompt?.label) && (textField(content) || structured);
}

export function validateBatch(pairs) {
  if (!Array.isArray(pairs) || !pairs.length) throw new Error('A batch needs one row per item.');
  const ids = new Set();
  for (const pair of pairs) {
    if (!textField(pair?.id) || ids.has(pair.id) || !['kept', 'lost', 'pending'].includes(pair.outcome))
      throw new Error('Each row needs a unique ID and a kept, lost, or pending outcome.');
    ids.add(pair.id);
    if (pair.first_pass_kept != null && (typeof pair.first_pass_kept !== 'boolean' ||
        (pair.first_pass_kept && pair.outcome !== 'kept')))
      throw new Error('first_pass_kept must be a boolean, and true requires a kept outcome.');
    if (pair.cost_usd != null && !(Number.isFinite(pair.cost_usd) && pair.cost_usd >= 0))
      throw new Error('Row costs must be nonnegative USD amounts.');
    if (pair.duration_seconds != null && !(Number.isFinite(pair.duration_seconds) && pair.duration_seconds >= 0))
      throw new Error('Row durations must be nonnegative numbers of seconds.');
    if (!Array.isArray(pair.attempts) || !pair.attempts.length) throw new Error('List each row’s stage attempts in order.');
    for (const attempt of pair.attempts) {
      if (!textField(attempt?.stage) || !textField(attempt.verdict))
        throw new Error('Each attempt needs a stage and verdict.');
      if (attempt.cost_usd != null && !(Number.isFinite(attempt.cost_usd) && attempt.cost_usd >= 0))
        throw new Error('Attempt costs must be nonnegative USD amounts.');
      if (attempt.duration_seconds != null && !(Number.isFinite(attempt.duration_seconds) && attempt.duration_seconds >= 0))
        throw new Error('Attempt durations must be nonnegative numbers of seconds.');
    }
  }
}

export function validateUnit(data) {
  for (const key of ['unit', 'unit_plural'])
    if (data[key] !== undefined && !textField(data[key])) throw Error(key + ' must be text.');
}

function validateGraph(run) {
  const ids = new Set();
  if (run.stages === undefined) {
    for (const event of run.events) if (textField(event?.stage)) ids.add(event.stage);
    return ids;
  }
  if (!Array.isArray(run.stages) || !run.stages.length) throw Error('Declare at least one stage.');
  for (const stage of run.stages) {
    if (!textField(stage?.id) || ids.has(stage.id)) throw Error('Each stage needs a unique text id.');
    for (const key of ['label', 'group', 'description'])
      if (stage[key] !== undefined && !textField(stage[key])) throw Error('Stage ' + stage.id + ' ' + key + ' must be text.');
    ids.add(stage.id);
  }
  for (const stage of run.stages) {
    const target = entry => typeof entry === 'string' ? entry : entry?.to;
    if (stage.compare !== undefined && !(ids.has(stage.compare?.report) && ids.has(stage.compare?.prompt)))
      throw Error('Stage comparisons need declared report and prompt stages.');
    if (stage.next !== undefined && !(Array.isArray(stage.next) && stage.next.every(entry => ids.has(target(entry)) &&
        (entry.label === undefined || textField(entry.label)) &&
        (typeof entry === 'string' || entry.loop === undefined || typeof entry.loop === 'boolean') &&
        (typeof entry === 'string' || entry.optional === undefined || typeof entry.optional === 'boolean'))))
      throw Error('Stage ' + stage.id + ' must list declared stage IDs in next, each as an ID or {"to": ID, "loop": true}.');
    if (stage.next?.some(entry => typeof entry !== 'string' && entry.description !== undefined && !textField(entry.description)))
      throw Error('Stage ' + stage.id + ' connection descriptions must be text.');
  }
  return ids;
}

// A link's address, resolved against base, when it has a label and a web URL.
export function evidenceUrl(link, base = 'http://127.0.0.1/') {
  if (!textField(link?.label) || !textField(link.url)) return null;
  try {
    const url = new URL(link.url, base);
    if (['http:', 'https:'].includes(url.protocol)) return url.href;
  } catch { /* Malformed evidence link. */ }
  return null;
}

export function validCase(row) {
  return textField(row?.id) && (row.record === undefined || textField(row.record)) &&
    (row.message === undefined || (textField(row.record) && Number.isSafeInteger(row.message) && row.message > 0));
}

function validateRevisionReview(review) {
  for (const side of ['before', 'after']) {
    const draft = review?.[side];
    if (!textField(draft?.label) || !Array.isArray(draft.messages) || !draft.messages.every(m => typeof m === 'string'))
      throw Error('Each revision needs a label and an array of message texts.');
  }
  if (review.previous_feedback !== undefined && !textField(review.previous_feedback))
    throw Error('Previous feedback must be nonempty text.');
  if (!Array.isArray(review.findings)) throw Error('List the findings for the current revision.');
  for (const finding of review.findings) {
    if (!textField(finding?.text) || (finding.category !== undefined && !textField(finding.category)))
      throw Error('Each finding needs text and an optional category name.');
    for (const side of ['before', 'after']) {
      const cite = finding[side];
      if (cite === undefined) continue;
      if (!(cite?.message !== undefined || cite?.quote !== undefined) ||
          (cite.message !== undefined && !(Number.isSafeInteger(cite.message) && cite.message > 0)) ||
          (cite.quote !== undefined && !textField(cite.quote)))
        throw Error('A revision citation needs a positive message number or a nonempty quote.');
    }
  }
}

function validateReview(event) {
  if (event.revision_review !== undefined) validateRevisionReview(event.revision_review);
  const {rewrite, evaluation, evidence, attempt} = event;
  if (rewrite !== undefined && !(textField(rewrite?.before) && textField(rewrite?.after)))
    throw Error('A rewrite needs before and after prompt text.');
  if (attempt !== undefined && !textField(attempt)) throw Error('Attempt must be a nonempty ID.');
  if (evidence !== undefined && !(Array.isArray(evidence) && evidence.every(validCase)))
    throw Error('Evidence needs trajectory IDs and optional reader locations.');
  if (evaluation === undefined) return;
  for (const side of ['before', 'after']) {
    const rows = evaluation?.[side];
    if (!Array.isArray(rows) || !rows.every(row => validCase(row) && textField(row.label)
        && typeof row.flagged === 'boolean') || new Set(rows.map(r => r.id)).size !== rows.length)
      throw Error('Each evaluation needs unique labeled cases with a boolean flagged verdict.');
  }
}

// A replay steps through the run on the run's own stages: counts that move along declared connections and notes
// under stages. Its steps can carry times, and then spans of work and series of numbers share that time axis.
const CARRIED = ['data', 'prompt', 'model', 'score'];
const STATUSES = ['passed', 'failed', 'skipped', 'recorded'];
const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const optionalText = (item, keys) => keys.every(key => item[key] === undefined || textField(item[key]));
function validateReplay(run, known) {
  const replay = run.replay;
  if (!plainObject(replay) || !Array.isArray(replay.steps) || !replay.steps.length)
    throw Error('A replay needs a nonempty steps array.');
  const target = entry => typeof entry === 'string' ? entry : entry?.to;
  const connections = new Set((run.stages ?? []).flatMap(stage =>
    (stage.next ?? []).map(entry => JSON.stringify([stage.id, target(entry)]))));
  const declared = id => typeof id === 'string' && known.has(id);
  const time = Number.isFinite;
  let timed = 0, last = -Infinity;
  replay.steps.forEach((step, index) => {
    const name = 'Replay step ' + (index + 1);
    if (!plainObject(step) || !textField(step.label) || !optionalText(step, ['detail', 'iteration']))
      throw Error(name + ' needs a label, and its detail and iteration must be text.');
    const transfers = step.transfers === undefined ? [] : step.transfers, marks = step.marks === undefined ? [] : step.marks;
    if (!Array.isArray(transfers) || !Array.isArray(marks) || !(transfers.length + marks.length))
      throw Error(name + ' needs a transfer or a mark.');
    for (const transfer of transfers) {
      if (!plainObject(transfer) || !declared(transfer.source) || (transfer.target !== undefined &&
          !(declared(transfer.target) && connections.has(JSON.stringify([transfer.source, transfer.target])))))
        throw Error(name + ' has a transfer that does not start at a declared stage or follow a declared connection.');
      if (!Number.isSafeInteger(transfer.count) || transfer.count < 0 || !optionalText(transfer, ['lane', 'unit', 'detail']) ||
          (transfer.carries !== undefined && !CARRIED.includes(transfer.carries)))
        throw Error(name + ' transfers need a nonnegative whole count, text for lane, unit, and detail, and carries of data, prompt, model, or score.');
    }
    for (const mark of marks)
      if (!plainObject(mark) || !declared(mark.stage) || !textField(mark.text) || !optionalText(mark, ['lane', 'detail']) ||
          (mark.highlight !== undefined && typeof mark.highlight !== 'boolean'))
        throw Error(name + ' marks need a declared stage, text, and a true or false highlight.');
    if (step.links !== undefined && !(Array.isArray(step.links) && step.links.every(link => evidenceUrl(link))))
      throw Error(name + ' links need a label and a web URL.');
    if (step.resources !== undefined && !(Array.isArray(step.resources) && step.resources.every(id => textField(id))))
      throw Error(name + ' resources must be a list of resource IDs.');
    if (step.at !== undefined) {
      if (!time(step.at) || step.at < last) throw Error(name + ' at must be a number no earlier than the step before it.');
      last = step.at;
      timed++;
    }
  });
  if (timed && timed !== replay.steps.length) throw Error('Give every replay step an at time, or none.');
  if (replay.time !== undefined && !(plainObject(replay.time) && optionalText(replay.time, ['label', 'unit'])))
    throw Error('A replay’s time needs text for its label and unit.');
  if (replay.notes !== undefined && !(Array.isArray(replay.notes) && replay.notes.every(note => textField(note))))
    throw Error('A replay’s notes must be a list of text.');
  for (const key of ['spans', 'series'])
    if (replay[key] !== undefined && !Array.isArray(replay[key])) throw Error('A replay’s ' + key + ' must be an array.');
  const spans = replay.spans ?? [], series = replay.series ?? [];
  if (spans.length + series.length && !timed) throw Error('A replay with spans or series needs an at time on every step.');
  spans.forEach((span, index) => {
    if (!plainObject(span) || !declared(span.stage) || !textField(span.label) || !time(span.start) || !time(span.end) ||
        span.end < span.start || (span.waited_from !== undefined && !(time(span.waited_from) && span.waited_from <= span.start)) ||
        (span.status !== undefined && !STATUSES.includes(span.status)) || !optionalText(span, ['detail']))
      throw Error('Replay span ' + (index + 1) + ' needs a declared stage, a label, and a start no later than its end. '
        + 'Its waited_from must be no later than its start, its status one an event can have, and its detail text.');
  });
  series.forEach((item, index) => {
    let previous = -Infinity;
    const ordered = plainObject(item) && Array.isArray(item.points) && item.points.length > 0 && item.points.every(point => {
      const valid = plainObject(point) && time(point.at) && time(point.value) && point.at >= previous && optionalText(point, ['label']);
      previous = point?.at;
      return valid;
    });
    if (!ordered || !textField(item.label) || !optionalText(item, ['unit', 'limit_label']) ||
        (item.limit !== undefined && !time(item.limit)) || (item.best !== undefined && !['higher', 'lower'].includes(item.best)))
      throw Error('Replay series ' + (index + 1) + ' needs a label and points in time order, each with an at and a value. '
        + 'Its limit must be a number and its best higher or lower.');
  });
}

export function validate(run) {
  if (run !== null && typeof run === 'object') validateUnit(run);
  if (run?.batches !== undefined) {
    if (!textField(run.name) || !Array.isArray(run.batches) || !run.batches.length ||
        run.batch !== undefined || run.events !== undefined)
      throw new Error('A comparison needs a name and a nonempty batches array.');
    for (const item of run.batches) {
      if (!textField(item?.name)) throw new Error('Each batch needs a name.');
      validateBatch(item.batch);
    }
    return;
  }
  if (run?.batch !== undefined) {
    validateBatch(run.batch);
    if (textField(run.name) && run.events === undefined) return;
  }
  if (!textField(run?.name) || !Array.isArray(run.events) || !run.events.length)
    throw new Error('Provide a run name and a nonempty events array.');
  if (run.positive_label !== undefined && !textField(run.positive_label)) throw Error('positive_label must be text.');
  if (run.budget_usd !== undefined && !(Number.isFinite(run.budget_usd) && run.budget_usd > 0))
    throw Error('budget_usd must be a positive USD amount.');
  const known = validateGraph(run);
  const failures = new Map();
  run.events.forEach((event, index) => {
    if (!known.has(event?.stage) || !textField(event.iteration) || !textField(event.summary) ||
        !['passed', 'failed', 'skipped', 'recorded'].includes(event.status))
      throw new Error('Event ' + (index + 1) + ' needs a stage from the run’s stages, an iteration, a summary, and a status (passed, failed, skipped, or recorded).');
    if (event.links !== undefined && !(Array.isArray(event.links) && event.links.every(link => evidenceUrl(link))))
      throw new Error('Event ' + (index + 1) + ' evidence links need a label and a web URL.');
    if (event.cost_usd !== undefined && !(Number.isFinite(event.cost_usd) && event.cost_usd >= 0))
      throw new Error('Event ' + (index + 1) + ' cost_usd must be a nonnegative USD amount.');
    validateReview(event);
    if (!failures.has(event.iteration)) failures.set(event.iteration, new Set());
    const attempts = failures.get(event.iteration);
    if (event.retry_of !== undefined && (!event.attempt || !attempts.has(event.retry_of)))
      throw Error('A retry needs an attempt ID and an earlier failed attempt in its round.');
    if (event.status === 'failed' && event.attempt) attempts.add(event.attempt);
    if (event.prompts !== undefined && !(Array.isArray(event.prompts) && event.prompts.every(validPrompt)))
      throw new Error('Event ' + (index + 1) + ' prompts need a label and text or structured content.');
  });
  if (run.replay !== undefined) validateReplay(run, known);
}
