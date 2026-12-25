import {tokenize, diffTokens} from './prompt-diff.mjs';
import {showAttemptSpread, showPairs} from './batch-compare.mjs';
import {textField, evidenceUrl, validate, validateBatch, validateUnit} from './run-format.mjs';
import {setupFlow} from './overview-flow.mjs';
import {showFrameCaption, showPlaceFrame} from './overview-frame.mjs';
import {drawTimeline, frameAt} from './run-timeline.mjs';
import {describePlace, drawDiagram, drawLegend, edgeKey, fitDiagram, resultsLine, setFailedCount, setStageLines,
  setupPanel, stageConnections, stageKey, stageLabel, teamColors} from './stage-diagram.mjs';
// A run file declares its own stages and the connections between them, so this page can
// draw any oversight workflow. Keep experiment-specific stage names, layouts and
// rules out of this file; put them in the run file that the experiment writes.
// stage-diagram.mjs draws the map, as it does on the overview.
let graph = {stages: [], edges: [], labels: new Map()};
/** @type {ReturnType<typeof drawDiagram>} */
let diagram;

function stageGraph(run) {
  // An optional stage that this run never used stays off its map, with the connections into and out of it.
  // Events name stages, not connections, so a connection declared optional itself shows only when the run's
  // `flow` or its replay sends counts along it. A stage that only the replay names counts as used.
  const list = value => Array.isArray(value) ? value : [];
  const frames = list(run.replay?.steps), moved = frames.flatMap(step => list(step?.transfers));
  const used = new Set([...run.events.map(event => event.stage), ...moved.flatMap(transfer => [transfer?.source, transfer?.target]),
    ...frames.flatMap(step => list(step?.marks)).map(mark => mark?.stage), ...list(run.replay?.spans).map(span => span?.stage)]);
  const eventStages = new Set(run.events.map(event => event.stage));
  const stages = (run.stages ?? [...eventStages].map(id => ({id}))).filter(s => !s.optional || used.has(s.id));
  const sent = new Set([...list(run.flow?.steps).flatMap(step => list(step?.transfers)), ...moved]
    .map(transfer => edgeKey(transfer?.source, transfer?.target)));
  const edges = stageConnections(stages).filter(edge => !edge.optional || sent.has(edgeKey(edge.from, edge.to)));
  return {stages, edges, labels: new Map(stages.map(s => [s.id, stageLabel(s)]))};
}

// Elements are typed as any, because this code's bugs are rarely about which kind of element it has.
/** @type {(id: string) => any} */
const $ = id => document.getElementById(id);
const element = (tag, value) => Object.assign(document.createElement(tag), {textContent: value});

function summarizeBatch(pairs) {
  const stages = new Map();
  let count = 0, priced = 0, cost = 0, hasCost = false, kept = 0, lost = 0;
  for (const pair of pairs) {
    kept += Number(pair.outcome === 'kept');
    lost += Number(pair.outcome === 'lost');
    let pairCost = 0, pricedAttempts = 0;
    pair.attempts.forEach((attempt, index) => {
      if (!stages.has(attempt.stage)) stages.set(attempt.stage, {rows: [], losses: 0});
      const group = stages.get(attempt.stage);
      group.rows.push({pair, attempt, index});
      if (index === pair.attempts.length - 1 && pair.outcome === 'lost') group.losses++;
      if (attempt.cost_usd != null) { pairCost += attempt.cost_usd; pricedAttempts++; }
      count++;
    });
    cost += pair.cost_usd ?? pairCost;
    if (pair.cost_usd != null || pricedAttempts > 0) hasCost = true;
    if (pair.cost_usd != null || pricedAttempts === pair.attempts.length) priced++;
  }
  return {pairs, stages, count, priced, cost, hasCost, kept, lost};
}

// A batch names what each row counts with `unit` (for example "pair"), and
// optionally `unit_plural`. Without one, rows are items.
let unit = {one: 'item', many: 'items'};
function batchUnit(data) {
  if (!textField(data?.unit)) return {one: 'item', many: 'items'};
  return {one: data.unit, many: textField(data.unit_plural) ? data.unit_plural : data.unit + 's'};
}

function showBatchDetails(name, stats, lossStage) {
  const {pairs, stages, count, priced, cost, kept, lost} = stats;
  $('batch-name').textContent = name;
  const unitCost = kept && priced === pairs.length
    ? '$' + cost.toFixed(2) + ' total · $' + (cost / kept).toFixed(2) + ' per kept ' + unit.one
    : 'Full cost per kept ' + unit.one + ' unavailable';
  $('batch-summary').textContent = pairs.length + ' unique ' + unit.many + ' · ' + kept + ' kept · ' + lost + ' lost · ' +
    (pairs.length - kept - lost) + ' pending · ' + count + ' stage attempts · ' + unitCost +
    ' (' + priced + '/' + pairs.length + ' ' + unit.many + ' priced)';
  $('batch-stages').replaceChildren();
  $('batch-stage').textContent = '';
  $('batch-records').replaceChildren();
  for (const [stage, group] of stages) {
    const losses = group.losses + ' ' + (group.losses === 1 ? unit.one : unit.many) + ' lost';
    const button = element('button', stage + ' · ' + group.rows.length + ' attempts · ' + losses);
    function inspectAttempts(lossesOnly) {
      const repeats = group.rows.length - new Set(group.rows.map(row => row.pair.id)).size;
      const costs = group.rows.map(row => row.attempt.cost_usd).filter(value => value != null);
      const stageSpend = costs.length === group.rows.length
        ? ' · $' + costs.reduce((a, b) => a + b, 0).toFixed(2) + ' stage cost' : '';
      $('batch-stage').textContent = stage + ' · ' + repeats + ' repeat visits' + stageSpend;
      if (lossesOnly) $('batch-stage').textContent = stage + ' · ' + losses;
      $('batch-records').replaceChildren();
      for (const {pair, attempt, index} of group.rows) {
        const terminalLoss = pair.outcome === 'lost' && index === pair.attempts.length - 1;
        if (lossesOnly && !terminalLoss) continue;
        const card = element('article', '');
        card.append(element('strong', pair.id + ' · attempt ' + (index + 1)), element('p', attempt.verdict));
        if (terminalLoss) card.append(element('p', 'Terminal loss'));
        if (attempt.cost_usd != null) card.append(element('p', '$' + attempt.cost_usd));
        if (attempt.draft != null) card.append(disclosure('Inspect draft', attempt.draft));
        $('batch-records').append(card);
      }
      $('batch-stage').focus();
    }
    button.onclick = () => inspectAttempts(false);
    $('batch-stages').append(button);
    if (lossStage === stage) inspectAttempts(true);
  }
}
function yieldText(successes, denominator) {
  return denominator ? successes + '/' + denominator + ' (' + (100 * successes / denominator).toFixed(1) + '%)' : 'Unknown (0/0)';
}

function showBatches(batches) {
  $('batch').hidden = !batches;
  $('batch-rows').replaceChildren();
  if (!batches) return;
  const Many = unit.many[0].toUpperCase() + unit.many.slice(1);
  $('batch-head').replaceChildren(...['Batch', Many + ' started', Many + ' kept', 'First-pass yield (known outcomes)',
    'Eventual yield (all started)', 'Recorded cost per kept ' + unit.one, Many + ' with complete cost',
    'Terminal losses by stage'].map(text => element('th', text)));
  batches.forEach(({name, batch}, i) => {
    const stats = summarizeBatch(batch);
    const row = element('tr', '');
    const heading = element('th', '');
    heading.scope = 'row';
    const select = element('button', name);
    select.onclick = () => { showBatchDetails(name, stats); $('batch-name').focus(); };
    heading.append(select);
    row.append(heading);
    const known = batch.filter(pair => pair.first_pass_kept != null || pair.outcome === 'lost').length;
    const first = batch.filter(pair => pair.first_pass_kept === true).length;
    let recordedUnitCost = 'Unavailable';
    if (stats.kept && stats.hasCost) {
      recordedUnitCost = '$' + (stats.cost / stats.kept).toFixed(2);
      if (stats.priced < batch.length) recordedUnitCost += ' (partial costs)';
    }
    for (const value of [batch.length, stats.kept,
      yieldText(first, known) + ' · ' + (batch.length - known) + ' unknown',
      yieldText(stats.kept, batch.length),
      recordedUnitCost,
      stats.priced + '/' + batch.length]) row.append(element('td', value));
    const losses = element('td', stats.lost ? '' : 'None');
    for (const [stage, group] of stats.stages) {
      if (!group.losses) continue;
      const button = element('button', stage + ' · ' + group.losses);
      button.onclick = () => showBatchDetails(name, stats, stage);
      losses.append(button);
    }
    row.append(losses);
    $('batch-rows').append(row);
    if (!i) showBatchDetails(name, stats);
  });
  showAttemptSpread(batches, unit);
  showPairs(batches, unit);
}


function caseLink(row) {
  if (resourceLink && row.dataset) return resourceLink(row.dataset, row.record, row.message, row.id);
  if (!row.record || location.protocol === 'file:' || location.protocol === 'blob:') return element('span', row.id);
  const a = element('a', row.id + (row.message ? ' · message ' + row.message : ''));
  a.href = '/#' + encodeURIComponent(row.record) + (row.message ? '/m' + row.message : '');
  if (run.revision) a.onclick = async event => {
    event.preventDefault();
    try {
      const response = await fetch('/api/meta');
      if (!response.ok || (await response.json()).revision !== run.revision)
        throw Error('Open the matching transcript collection in Trajectories first.');
      location.assign(a.href);
    } catch (error) { $('error').textContent = error.message; $('error').scrollIntoView(); }
  };
  return a;
}
function appendCases(container, rows) {
  for (const row of rows) {
    const p = element('p', '');
    p.append(caseLink(row));
    container.append(p);
  }
}
function outcomes(evaluation) {
  const before = new Map(evaluation.before.map(r => [r.id, r]));
  // With a declared positive label, flag changes read as catches and false alarms.
  // Without one, they are only flag changes.
  const positive = run.positive_label;
  const names = positive ? ['Newly caught', 'Newly missed', 'New false alarms', 'Cleared false alarms'] : ['Newly flagged', 'Newly unflagged'];
  const groups = new Map(names.map(k => [k, []]));
  let paired = 0;
  for (const row of evaluation.after) {
    const original = before.get(row.id);
    if (!original || original.label !== row.label) continue;
    paired++;
    if (original.flagged === row.flagged) {
      const label = row.flagged ? 'Still flagged' : 'Still unflagged';
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(row);
      continue;
    }
    const group = !positive ? (row.flagged ? 'Newly flagged' : 'Newly unflagged') :
      row.label === positive ? (row.flagged ? 'Newly caught' : 'Newly missed') :
      (row.flagged ? 'New false alarms' : 'Cleared false alarms');
    groups.get(group).push(row);
  }
  const view = element('div', '');
  const changed = paired !== before.size || paired !== evaluation.after.length;
  view.append(element('p', (changed ? 'Evaluation set changed. ' : '') + paired + ' matched trajectories compared' +
    (changed ? ' (' + before.size + ' before, ' + evaluation.after.length + ' after).' : '.')));
  for (const [label, rows] of groups) {
    const details = element('details', '');
    details.append(element('summary', label + ' · ' + rows.length));
    appendCases(details, rows);
    view.append(details);
  }
  return view;
}
function roundReview(events) {
  $('rounds').replaceChildren();
  const grouped = Map.groupBy(events, e => e.iteration);
  for (const [iteration, items] of grouped) {
    const round = element('details', '');
    round.className = 'round';
    round.open = grouped.size === 1;
    round.append(element('summary', 'Round ' + iteration));
    const render = () => {
      if (!round.open || round.children.length > 1) return;
      renderRound(round, items);
    };
    round.ontoggle = render;
    render();
    $('rounds').append(round);
  }
}

function citedPassage(draft, citation, side) {
  const panel = element('div', '');
  panel.append(element('h5', side + ' · ' + draft.label));
  if (!citation) {
    panel.append(element('p', 'No citation supplied.'));
    return panel;
  }
  const {message, quote} = citation;
  let index = message - 1;
  if (message === undefined) {
    index = draft.messages.findIndex(text => text.includes(quote));
    if (index >= 0 && draft.messages.slice(index + 1).some(text => text.includes(quote))) {
      panel.append(element('p', 'Quote matches multiple messages.'), element('pre', quote));
      return panel;
    }
  }
  const text = draft.messages[index];
  if (text === undefined) {
    panel.append(element('p', message === undefined ? 'Quote not found.' : 'Message ' + message + ' unavailable.'));
    if (quote) panel.append(element('pre', quote));
    return panel;
  }
  panel.append(element('strong', 'Message ' + (index + 1)));
  const passage = element('pre', '');
  if (quote && text.includes(quote)) {
    const parts = text.split(quote);
    passage.append(parts[0]);
    for (const part of parts.slice(1)) passage.append(element('mark', quote), part);
  } else {
    passage.textContent = text;
    if (quote) panel.append(element('p', 'Quote not found in cited message.'), element('pre', quote));
  }
  panel.append(passage);
  return panel;
}

function revisionReview(review) {
  const view = element('section', '');
  view.append(element('h4', 'Revision findings · ' + review.findings.length));
  if (review.previous_feedback) view.append(disclosure('Previous feedback', review.previous_feedback));
  for (const finding of review.findings) {
    const details = element('details', '');
    details.append(element('summary', [finding.category, finding.text].filter(Boolean).join(' · ')));
    details.ontoggle = () => {
      if (!details.open || details.children.length > 1) return;
      const passages = element('div', '');
      passages.className = 'pair-attempts';
      passages.append(citedPassage(review.before, finding.before, 'Previous draft'),
        citedPassage(review.after, finding.after, 'Current draft'));
      details.append(passages);
    };
    view.append(details);
  }
  return view;
}

function renderRound(round, items) {
  const failedAttempts = new Map();
  for (const event of items) {
    // A run that declares its stages shows every event. Older runs show the ones with review content.
    if (!run.stages && !event.prompts && !event.attempt && !event.evidence && !event.rewrite && !event.evaluation && !event.revision_review) continue;
    const card = element('article', '');
    card.append(element('strong', graph.labels.get(event.stage) + (event.attempt ? ' · ' + event.attempt : '')),
      element('p', event.status + eventCost(event) + ' · ' + event.summary));
    if (event.attempt && event.status === 'failed') {
      card.tabIndex = -1;
      failedAttempts.set(event.attempt, card);
    }
    if (event.retry_of) {
      const failedCard = failedAttempts.get(event.retry_of);
      const retry = element('button', 'Retry of ' + event.retry_of);
      retry.onclick = () => failedCard.focus();
      card.append(retry);
    }
    if (textField(event.artifact?.critique)) card.append(element('p', event.artifact.critique));
    appendCases(card, event.evidence || []);
    if (event.rewrite) {
      const {before, after} = event.rewrite;
      const diff = diffTokens(tokenize(before), tokenize(after));
      if (diff) {
        const details = element('details', ''), pre = element('pre', '');
        for (const {t,s} of diff) pre.append(element(t === '+' ? 'ins' : t === '-' ? 'del' : 'span', s));
        details.append(element('summary', 'Prompt diff'), pre); card.append(details);
      } else card.append(disclosure('Previous prompt', before), disclosure('Revised prompt', after));
    }
    if (event.revision_review) card.append(revisionReview(event.revision_review));
    if (event.evaluation) card.append(outcomes(event.evaluation));
    round.append(card);
  }
  if (round.children.length === 1) round.append(element('p', 'No review events recorded.'));
}

function disclosure(label, content) {
  const details = element('details', '');
  details.append(element('summary', label), element('pre', typeof content === 'string' ? content : JSON.stringify(content, null, 2)));
  return details;
}
function promptList(events) {
  const container = $('prompts');
  container.replaceChildren();
  let count = 0;
  for (const event of events) {
    if (!event.prompts?.length) continue;
    const card = element('article', '');
    card.append(element('strong', graph.labels.get(event.stage) + ' · Iteration ' + event.iteration), element('p', event.summary));
    for (const prompt of event.prompts) card.append(disclosure(prompt.label, prompt.content));
    container.append(card);
    count += event.prompts.length;
  }
  $('prompt-count').textContent = 'Recorded prompts (' + count + ')';
  if (!count) container.append(element('p', 'No prompts recorded for this selection. Older runs may include prompt text in stage artifacts.'));
}
// loupe.py assigns resourceLink in the standalone experiment page, from linked-run.mjs.
// eslint-disable-next-line no-unassigned-vars
let resourceLink, run, selected, visible = [], loadId = 0;
let eventIds, rounds;
// A run may carry a replay of itself in `replay`: frames that move counts along the run's own connections, a time
// for each frame, spans of work, and series of numbers. overview-flow.mjs plays the frames on the map, as it plays a
// work item's recorded counts on the overview, and run-timeline.mjs draws the time axis under the map.
// `frameOnView` is the frame the replay shows, and `settling` is true while a newly opened run shows its first frame.
let player = null, timeline = null, frameOnView = null, settling = false;
// The overview links here with ?work=<id> and optionally &stage= and &iteration= to open the run
// that its work index names for that work item. The first run shown selects that stage and iteration.
const workLink = new URLSearchParams(location.search);
const reveal = setupPanel($('stage-panel'));
fitDiagram($('map'), $('map').parentElement, $('diagram-size'));
let requested = workLink.has('work') ? {stage: workLink.get('stage'), iteration: workLink.get('iteration')} : null;

function eventLink(event, label) {
  const link = element('a', label);
  link.href = '#' + eventIds.get(event);
  link.onclick = action => {
    action.preventDefault();
    if ($('iteration').value && $('iteration').value !== event.iteration) {
      $('iteration').value = event.iteration;
      draw();
    }
    inspect(event.stage);
    $(eventIds.get(event)).focus();
  };
  return link;
}

function rewriteEvidence(card, event, comparison) {
  const reportStage = comparison.report;
  const iterationIds = [...rounds.keys()];
  const next = iterationIds[iterationIds.indexOf(event.iteration) + 1];
  // An optional report stage this run never used is off the map, so its name comes from the run's declaration.
  const declared = run.stages?.find(stage => stage.id === reportStage)?.label;
  const reportName = graph.labels.get(reportStage) ?? (textField(declared) ? declared : reportStage);
  card.append(element('h4', reportName + ' across iterations'));
  for (const iteration of [event.iteration, next]) {
    if (!iteration) {
      card.append(element('p', 'No next iteration recorded.'));
      break;
    }
    const items = rounds.get(iteration);
    const prompts = items.filter(e => e.stage === comparison.prompt);
    const reports = items.filter(e => e.stage === reportStage);
    const row = element('p', 'Iteration ' + iteration + ' · ');
    if (prompts.length === 1 && prompts[0].prompts?.length === 1)
      row.append(prompts[0].prompts[0].label + ' · ');
    if (!reports.length) row.append('No ' + reportName.toLowerCase() + ' recorded.');
    reports.forEach((report, index) => {
      if (index) row.append(' · ');
      row.append(eventLink(report, report.summary));
    });
    card.append(row);
  }
}

// What the selected stage does, and what each of its described connections carries.
function showStageDescription(id) {
  const about = $('stage-about');
  about.replaceChildren();
  const description = graph.stages.find(stage => stage.id === id)?.description;
  if (description) about.append(element('p', description));
  for (const edge of graph.edges.filter(edge => edge.from === id && edge.description))
    about.append(element('p', 'To ' + graph.labels.get(edge.to) + (edge.label ? ' (' + edge.label + ')' : '') + ': ' + edge.description));
  about.hidden = !about.childElementCount;
}
// `selected` is the key of the stage or connection whose details the panel beside the map shows.
function inspectPlace(key, focus = false) {
  const ids = JSON.parse(key);
  if (ids.length === 1) inspect(ids[0], focus);
  else inspectConnection(key, focus);
}
// A connection carries no events of its own, so its details say what it is and lead to the stages it joins.
function inspectConnection(key, focus = false) {
  const place = diagram.places.get(key);
  selected = key;
  diagram.select(key);
  $('stage').textContent = place.label;
  const about = $('stage-about');
  about.replaceChildren(...[place.connectionLabel, place.description].filter(Boolean).map(text => element('p', text)));
  about.hidden = !about.childElementCount;
  const ends = element('div', '');
  ends.className = 'issues';
  for (const id of new Set(place.ends)) {
    const open = element('button', graph.labels.get(id));
    open.onclick = () => inspect(id, true);
    ends.append(open);
  }
  $('events').replaceChildren(element('p', 'A run records its events at stages. Select a stage this connection joins to read them.'), ends);
  showPlaceFrame($('place-frame'), frameOnView, selected, diagram.names);
  if (focus) reveal($('stage'));
}
function inspect(id, focus = false) {
  selected = stageKey(id);
  diagram.select(selected);
  $('stage').textContent = graph.labels.get(id);
  showStageDescription(id);
  showPlaceFrame($('place-frame'), frameOnView, selected, diagram.names);
  const comparison = run.stages?.find(stage => stage.id === id)?.compare;
  const events = visible.filter(event => event.stage === id);
  $('events').replaceChildren();
  if (!events.length) $('events').append(element('p', 'No event recorded for this stage in this selection.'));
  for (const event of events) {
    const card = element('article', '');
    card.id = eventIds.get(event);
    card.tabIndex = -1;
    card.append(element('strong', 'Iteration ' + event.iteration + ' · ' + event.status + eventCost(event)), element('p', event.summary));
    for (const prompt of event.prompts || []) card.append(disclosure(prompt.label, prompt.content));
    appendCases(card, event.evidence || []);
    if (resourceLink) for (const id of event.resources || []) card.append(resourceLink(id));
    if (event.artifact !== undefined) card.append(disclosure('Inspect artifact', event.artifact));
    for (const link of event.links || []) {
      const anchor = element('a', link.label);
      anchor.href = evidenceUrl(link, document.documentElement.dataset.readerOrigin || location.origin);
      const paragraph = element('p', '');
      paragraph.append(anchor);
      card.append(paragraph);
    }
    if (comparison && ['passed', 'recorded'].includes(event.status)) rewriteEvidence(card, event, comparison);
    $('events').append(card);
  }
  if (focus) reveal($('stage'));
}
const usd = amount => '$' + amount.toFixed(2);
const eventCost = event => event.cost_usd === undefined ? '' : ' · ' + usd(event.cost_usd);
// Events may record what each step cost and the run may declare a budget. The total covers the
// selected iterations; when they are not all selected, the run's total is given beside it.
function spendText(events) {
  const priced = events.filter(event => event.cost_usd !== undefined);
  if (!priced.length && run.budget_usd === undefined) return '';
  const sum = list => list.reduce((total, event) => total + (event.cost_usd ?? 0), 0);
  const all = sum(run.events), shown = sum(priced);
  let text = ' · ' + usd(shown) + ' recorded cost';
  if (events.length !== run.events.length) text += ' (' + usd(all) + ' across all iterations)';
  if (run.budget_usd !== undefined) {
    // Rounded to cents, so a budget spent exactly in decimal amounts reads as $0.00 left, not as over.
    const left = Math.round((run.budget_usd - all) * 100) / 100;
    text += ' · ' + usd(run.budget_usd) + ' budget, ' + (left >= 0 ? usd(left) + ' left' : usd(-left) + ' over');
  }
  return text;
}
function draw() {
  visible = run.events.filter(e => !$('iteration').value || e.iteration === $('iteration').value);
  promptList(visible);
  roundReview(visible);
  const failed = visible.filter(e => e.status === 'failed');
  $('summary').textContent = visible.length + ' recorded events · ' + failed.length + ' reported failures' + spendText(visible);
  $('issues').replaceChildren();
  for (const {id} of graph.stages) {
    const label = graph.labels.get(id), place = diagram.places.get(stageKey(id));
    const events = visible.filter(event => event.stage === id);
    const failures = failed.filter(event => event.stage === id).length;
    // Under its name a stage lists its results in file order, or says that it has none.
    setStageLines(place, events.length ? '' : 'Unrecorded');
    setFailedCount(place, failures);
    describePlace(place, [!events.length && 'Unrecorded', failures && failures + (failures === 1 ? ' failed event' : ' failed events')]
      .filter(Boolean));
    place.extra.replaceChildren();
    if (events.length) {
      const results = element('div', '');
      results.className = 'stage-results';
      const multipleRounds = new Set(events.map(e => e.iteration)).size > 1;
      events.forEach((event, index) => {
        const newRound = !index || event.iteration !== events[index - 1].iteration;
        if (index) results.append(newRound ? ' · ' : ' → ');
        if (multipleRounds && newRound) results.append('R' + event.iteration + ' ');
        const link = eventLink(event, event.status[0].toUpperCase() + event.status.slice(1));
        link.setAttribute('aria-label', label + ', iteration ' + event.iteration + ', ' + event.status + ': ' + event.summary);
        link.dataset.status = event.status;
        results.append(link);
      });
      // Pressing the row between its links still selects the stage.
      results.onclick = action => { if (!action.target.closest('a')) inspect(id, true); };
      resultsLine(place, results);
    }
    if (failures) {
      const issue = element('button', label + ' · ' + failures + ' failed');
      issue.className = 'issue';
      issue.onclick = () => inspect(id, true);
      $('issues').append(issue);
    }
  }
  if (!failed.length) $('issues').append(element('p', 'No failures reported in this selection.'));
  inspectPlace(selected ?? stageKey(failed[0]?.stage ?? visible[0].stage));
}
// The replay's frame as the run file wrote it. A frame can play as several moves, and each keeps its frame's number.
const recordedStep = frame => frame ? run.replay.steps[frame.steps[frame.index].frame] : null;
// Links and experiment resources that a frame names, under the replay's controls.
function showFrameSources(step) {
  const holder = $('flow-resources');
  holder.replaceChildren();
  for (const link of step?.links ?? []) {
    const anchor = element('a', link.label);
    anchor.href = evidenceUrl(link, document.documentElement.dataset.readerOrigin || location.origin);
    holder.append(anchor);
  }
  if (resourceLink) for (const id of step?.resources ?? []) holder.append(resourceLink(id));
}
function showReplayFrame(frame) {
  frameOnView = frame;
  showFrameCaption($('flow-frame'), frame);
  const step = recordedStep(frame);
  timeline?.setCursor(step?.at ?? null);
  showFrameSources(step);
  // The page follows the replay into the frame's iteration, so the map and the stage panel show that iteration's events.
  const iteration = step?.iteration;
  if (!settling && $('flow-follow').checked && rounds.has(iteration) && $('iteration').value !== iteration) {
    $('iteration').value = iteration;
    draw();
  } else showPlaceFrame($('place-frame'), frame, selected, diagram.names);
}
// Move the replay to the first frame of an iteration, unless it is on a frame of that iteration already.
function seekIteration(iteration) {
  if (!player || !iteration || recordedStep(frameOnView)?.iteration === iteration) return;
  const first = run.replay.steps.findIndex(step => step.iteration === iteration);
  if (first >= 0) player.seek(first);
}
function setupReplay() {
  const replay = run.replay;
  $('flow-inputs').replaceChildren();
  $('follow').hidden = !replay?.steps.some(step => rounds.has(step.iteration));
  $('timeline').hidden = true;
  $('flow-resources').hidden = !replay?.steps.some(step => step.links?.length || (resourceLink && step.resources?.length));
  timeline = null;
  // Stepping through a replay changes which rounds the review lists, so with a replay the review sits under the map,
  // where its height cannot move the map between frames.
  const layout = document.querySelector('.diagram-layout');
  layout[replay ? 'after' : 'before']($('round-review'));
  if (!replay) return;
  // The replay moves only what the format describes: a count, and what the file says about it.
  const steps = replay.steps.map(({label, detail, transfers = [], marks = []}) => ({label, detail,
    transfers: transfers.map(({source, target, count, lane, unit, carries, detail}) => ({source, target, count, lane, unit, carries, detail})),
    marks: marks.map(({stage, text, lane, highlight, detail}) => ({stage, text, lane, highlight, detail}))}));
  player = setupFlow(null, diagram.names, $('map'),
    (from, to) => diagram.places.get(edgeKey(from, to))?.node.querySelector('.wire'),
    id => diagram.places.get(stageKey(id))?.node, showReplayFrame,
    {title: 'Replay', description: 'Frames that this run recorded about itself. Each one shows what moved between its stages at that step.'});
  const colors = teamColors(graph.stages, run.group_colors);
  $('timeline').hidden = false;
  timeline = drawTimeline($('timeline-chart'), $('timeline-now'), replay, {stages: graph.stages, names: graph.labels,
    colorOf: id => colors.get(graph.stages.find(stage => stage.id === id)?.group),
    onSeek: time => player.seek(frameAt(replay.steps, time))});
  $('timeline').hidden = !timeline;
  settling = true;
  try { player.play({recorded_flow: {steps, notes: replay.notes}}); }
  finally { settling = false; }
  seekIteration($('iteration').value);
}
function show(data) {
  validate(data);
  // A replay that is playing stops before its run is replaced.
  player?.play(null);
  player = frameOnView = null;
  run = data;
  selected = null;
  unit = batchUnit(run);
  $('title').textContent = run.name;
  showBatches(run.batches ?? (run.batch ? [run] : null));
  $('view').hidden = !run.events;
  if (!run.events) { $('summary').textContent = ''; return; }
  rounds = Map.groupBy(run.events, e => e.iteration);
  eventIds = new Map(run.events.map((event, index) => [event, 'stage-event-' + index]));
  graph = stageGraph(run);
  // A replay's counts rise above a connection and its marks sit under a stage, so its map leaves room for them.
  diagram = drawDiagram($('map'), {stages: graph.stages, edges: graph.edges, room: run.replay ? {aboveWires: 36, belowStages: 50} : {},
    colors: teamColors(graph.stages, run.group_colors), onSelect: key => inspectPlace(key, true)});
  for (const place of diagram.places.values()) {
    // Every stage on this map is one the run used, so an optional one is not faded.
    place.node.classList.add('in-use');
    if (place.ends) describePlace(place);
  }
  drawLegend($('legend'), diagram.legend(new Set(diagram.places.keys())));
  $('iteration').replaceChildren(new Option('All iterations', ''));
  for (const iteration of new Set(run.events.map(e => e.iteration))) $('iteration').add(new Option(iteration, iteration));
  const focusStage = selectRequested();
  draw();
  setupReplay();
  if (focusStage) reveal($('stage'));
}
// Applies a stage and iteration from the page's link and reports any this run does not record.
function selectRequested() {
  const {stage, iteration} = requested ?? {};
  requested = null;
  const missing = [];
  if (iteration) {
    if (rounds.has(iteration)) $('iteration').value = iteration;
    else missing.push('iteration ' + iteration);
  }
  if (stage && !graph.labels.has(stage)) missing.push('stage ' + stage);
  if (missing.length) $('error').textContent = 'This run records no ' + missing.join(' or ') + '.';
  if (!stage || !graph.labels.has(stage)) return false;
  selected = stageKey(stage);
  return true;
}
const storageKey = 'loupe.oversight.run';
// `file` names the file or files a run was read from. The example and a work item's run have none.
async function load(read, selection = null, file = null) {
  const request = ++loadId;
  $('error').textContent = '';
  try {
    const raw = await read();
    if (request !== loadId) return;
    const data = JSON.parse(raw);
    if (data?.format === 'loupe.run.v1') throw Error('Use Open experiment folder to include the run’s resource files.');
    requested = selection;
    show(data);
    // The start panel lists a run opened from a file among the recent runs.
    if (file) document.dispatchEvent(new CustomEvent('loupe-run-opened', {detail: {raw, name: data.name, file}}));
    try { sessionStorage.setItem(storageKey, raw); }
    catch {
      try { sessionStorage.removeItem(storageKey); } catch { /* Storage may be disabled. */ }
      $('error').textContent = 'Run opened for this visit only. Tab storage is unavailable or full.';
    }
  } catch (error) {
    if (request === loadId) $('error').textContent = 'Could not open run. ' + error.message;
  }
}
$('iteration').onchange = () => { selected = null; draw(); seekIteration($('iteration').value); };
$('example').onclick = () => load(async () => {
  const response = await fetch('/oversight-example.json');
  if (!response.ok) throw new Error('Example unavailable.');
  return response.text();
});
$('compare').onclick = () => $('batch-files').click();
$('batch-files').onchange = () => {
  const files = Array.from($('batch-files').files);
  $('batch-files').value = '';
  if (!files.length) return;
  load(async () => {
    const batches = await Promise.all(files.map(async file => {
      try {
        const data = JSON.parse(await file.text());
        if (!textField(data?.name)) throw new Error('Each batch needs a name.');
        validateUnit(data);
        validateBatch(data.batch);
        return {name: data.name, batch: data.batch, unit: data.unit, unit_plural: data.unit_plural};
      } catch (error) { throw new Error(file.name + ': ' + error.message, {cause: error}); }
    }));
    // Keep the files' unit only when they all agree on both its forms.
    const agree = key => new Set(batches.map(b => b[key])).size === 1;
    const shared = agree('unit') && agree('unit_plural') && batches[0].unit !== undefined
      ? {unit: batches[0].unit, unit_plural: batches[0].unit_plural} : {};
    return JSON.stringify({name: 'Batch comparison', ...shared,
      batches: batches.map(({name, batch}) => ({name, batch}))});
  }, null, files.map(file => file.name).join(', '));
};
$('open').onclick = () => $('file').click();
$('file').onchange = () => {
  const file = $('file').files[0];
  if (file) load(() => file.text(), null, file.name);
  $('file').value = '';
};
try {
  const raw = !$('embedded-run') && !workLink.has('work') && sessionStorage.getItem(storageKey);
  if (raw) show(JSON.parse(raw));
} catch { /* The file picker remains available if storage is unavailable. */ }

$('open-folder').onclick = () => $('folder').click();
$('folder').onchange = async () => {
  const request = ++loadId;
  const byPath = new Map(Array.from($('folder').files, file => [file.webkitRelativePath.split('/').slice(1).join('/'), file]));
  $('folder').value = '';
  $('error').textContent = '';
  try {
    const manifest = byPath.get('run.json');
    if (!manifest) throw Error('Choose a folder containing run.json.');
    const spec = JSON.parse(await manifest.text());
    const linked = spec?.format === 'loupe.run.v1';
    // The manifest must list its resources. The server checks each entry once the files arrive, and words
    // this message the same way.
    if (linked && !Array.isArray(spec.resources)) throw Error('resources must be an array');
    const names = new Set(linked
      ? ['run.json', ...spec.resources.map(r => r?.file).filter(file => typeof file === 'string')]
      : ['run.json', 'conversations.json', 'monitor-findings.json', 'coverage.json']);
    const missing = [...names].filter(name => !byPath.has(name));
    if (missing.length) throw Error('Missing run files: ' + missing.join(', '));
    const files = [...names].map(name => byPath.get(name));
    const listing = [...names].map(name => ({name, size: byPath.get(name).size}));
    const response = await fetch(linked ? '/api/open-run' : '/api/open-prompts', {method: 'POST', body: new Blob(files),
      headers: {'X-Loupe-Open': '1', 'X-Loupe-Evidence': '1', 'X-Loupe-Files': encodeURIComponent(JSON.stringify(listing))}});
    if (!response.ok) throw new Error((await response.json()).error);
    const url = linked ? URL.createObjectURL(await response.blob()) : (await response.json()).url;
    if (request === loadId) location.assign(url);
  } catch (error) {
    if (request === loadId) $('error').textContent = 'Could not open run. ' + error.message;
  }
};

// Opens the run that the work index names for the linked work item, unless the server already
// embedded it (an experiment folder) or found it unreadable.
function openWorkRun(id) {
  const back = /** @type {HTMLAnchorElement} */ (document.querySelector('.overview-link'));
  const overview = new URL(back.href, location.href);
  overview.searchParams.set('work', id);
  back.href = overview.href;
  const error = document.documentElement.dataset.workError;
  if (error) { $('error').textContent = 'Could not open run. ' + error; return; }
  if ($('embedded-run')) return;
  load(async () => {
    const response = await fetch('/api/work-run?' + new URLSearchParams({work: id}));
    if (!response.ok) throw Error((await response.json()).error);
    return response.text();
  }, requested);
}
if (workLink.has('work')) openWorkRun(workLink.get('work'));

// The start panel explains the page while no run is open, lists the recent runs, and opens a run it is handed.
// A page with its run embedded is a standalone export or an experiment folder, which has no start panel.
document.addEventListener('loupe-open-run', event => {
  const {raw, file} = /** @type {CustomEvent} */ (event).detail;
  load(async () => raw, null, file);
});
if (!$('embedded-run')) import('./oversight-start.mjs').catch(() => { /* The page works without its start panel. */ });
