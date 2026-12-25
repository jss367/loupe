import {savedInvestigations} from './investigation-model.mjs';
import {renderLeaderboard} from './monitor-leaderboard.mjs';
import {safeHref, setupFlow} from './overview-flow.mjs';
import {showCountRecords} from './overview-records.mjs';
import {hasPromptHistory} from './prompt-history.mjs';
import {showFrameCaption, showPlaceFrame} from './overview-frame.mjs';
import {showScoreChart} from './overview-scores.mjs';
import {describePlace, drawDiagram, drawLegend, edgeKey, fitDiagram, setFailedCount, setStageLines, setupPanel, stageConnections,
  stageKey, teamColors} from './stage-diagram.mjs';
// Elements are typed as any, because this code's bugs are rarely about which kind of element it has.
/** @type {(id: string) => any} */
const $ = id => document.getElementById(id);
const element = (tag, text = '', className = '') => {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
};

const HIDE_UNUSED_KEY = 'loupe-overview-hide-unused';
// An annotation's role. A problem marks where the work went wrong; the others say how the work touched the stage.
const ROLES = ['problem', 'changed', 'used', 'measured'];
const OUTCOMES = new Map([['worked', 'Worked'], ['failed', 'Failed'], ['inconclusive', 'Inconclusive']]);
const plural = (count, one, many = one + 's') => count.toLocaleString() + ' ' + (count === 1 ? one : many);
const number = (value, digits = 3) => value.toLocaleString(undefined, {maximumFractionDigits:digits});
// Three decimals, or more when two different values would otherwise look the same.
const distinctDigits = (value, other) => {
  let digits = 3;
  while (digits < 20 && value !== other && number(value, digits) === number(other, digits)) digits++;
  return digits;
};

function showDescription(point) {
  const paragraph = $('place-description');
  paragraph.textContent = point?.description || '';
  paragraph.hidden = !point?.description;
}

// Why a work item can't be shown, or nothing when it can.
function itemProblem(item) {
  if (item.date !== undefined && typeof item.date !== 'string') return 'its date is not text';
  const outcome = item.outcome;
  if (outcome === undefined) return null;
  const metric = outcome?.metric;
  const valid = OUTCOMES.has(outcome?.status)
    && (outcome.summary === undefined || typeof outcome.summary === 'string')
    && (metric === undefined || (typeof metric?.label === 'string' && metric.label && Number.isFinite(metric.value)
      && (metric.baseline === undefined || Number.isFinite(metric.baseline))
      && (metric.better === undefined || ['higher', 'lower'].includes(metric.better))));
  return valid ? null : 'its outcome is invalid';
}

// The headline number, with its baseline and the change from it when the work records one.
function metricText(metric) {
  if (!metric) return null;
  if (metric.baseline === undefined) return element('span', metric.label + ' ' + number(metric.value));
  const digits = distinctDigits(metric.value, metric.baseline);
  const text = element('span', metric.label + ' ' + number(metric.value, digits));
  const change = metric.value - metric.baseline;
  const size = Math.abs(change);
  const delta = element('span', (change > 0 ? '+' : change < 0 ? '−' : '±') + number(size, distinctDigits(size, 0)), 'delta');
  if (metric.better && change) {
    const improved = metric.better === 'higher' ? change > 0 : change < 0;
    delta.classList.add(improved ? 'better' : 'worse');
    delta.title = improved ? 'Better than the baseline' : 'Worse than the baseline';
  }
  text.append(' (baseline ' + number(metric.baseline, digits) + ', ', delta, ')');
  return text;
}

function outcomeBadge(outcome) {
  const badge = element('span', OUTCOMES.get(outcome?.status) || 'No outcome', 'outcome-badge');
  if (outcome) badge.dataset.status = outcome.status;
  return badge;
}

function show({stages, group_colors = {}, flow}, work) {
  const picker = $('work'), map = $('map'), filter = $('outcome-filter');
  const layout = $('diagram-layout'), reveal = setupPanel($('place-panel'));
  let place = null, recordedFrame = null;

  function selectPlace(key) {
    place = key;
    update();
    // The panel opens beside the diagram, or below it in a narrow window, where the page scrolls to it.
    if (key) reveal($('location'));
    else $('location').focus({preventScroll:true});
  }
  $('clear-place').onclick = () => selectPlace(null);

  // Counts on a connection, and the replay's counts, rise above the wire, and marks and ended counts sit under a
  // stage, so the diagram leaves room above its top connection and below its bottom stage.
  const diagram = drawDiagram(map, {stages, edges:stageConnections(stages), colors:teamColors(stages, group_colors),
    room:{aboveWires:36, belowStages:50}, onSelect:key => selectPlace(place === key ? null : key)});
  const {places, names, fullView} = diagram;
  const optional = new Set(stages.filter(stage => stage.optional).map(stage => stage.id));
  fitDiagram(map, map.parentElement, $('diagram-size'));

  // Hiding unused stages is on unless this browser remembers turning it off.
  const hideUnused = $('hide-unused');
  try { hideUnused.checked = localStorage.getItem(HIDE_UNUSED_KEY) !== 'false'; } catch { /* storage is unavailable */ }
  hideUnused.onchange = () => {
    try { localStorage.setItem(HIDE_UNUSED_KEY, String(hideUnused.checked)); } catch { /* storage is unavailable */ }
    update();
  };

  // The stages and connections that the work in `items` and the replay frames in `steps` use. Annotating a stage or
  // connection uses it, and so does a replay that sends counts through it or marks it, and a linked run with failed
  // or skipped events there.
  function usedKeys(items, steps) {
    const used = new Set(items.flatMap(item => item.annotations.map(note => note.key)));
    // Annotating a connection into or out of an optional stage uses that stage too.
    for (const id of items.flatMap(item => item.annotations.filter(note => note.to).flatMap(note => [note.stage, note.to])))
      if (optional.has(id)) used.add(stageKey(id));
    // A stage with failed or skipped events in a linked run is used too, so its failure pill has a stage to sit on.
    for (const item of items)
      for (const [stage, totals] of Object.entries(item.run_summary?.stages || {}))
        if (totals.failed || totals.skipped) used.add(stageKey(stage));
    for (const step of steps) {
      for (const {source, target} of step?.transfers || []) {
        used.add(stageKey(source));
        if (target) used.add(stageKey(target)).add(edgeKey(source, target));
      }
      for (const mark of step?.marks || []) used.add(stageKey(mark.stage));
    }
    return used;
  }
  // Whether an optional connection is in use. It is when it is used directly. A connection into or out of an
  // optional stage is also in use when the stages it joins are: both of them when it leads out of an optional
  // stage, or else the optional stage it leads into. A connection declared optional itself must be used directly.
  function connectionUsed(used, key, point) {
    const [from, to] = point.ends, usedStage = id => used.has(stageKey(id));
    return used.has(key) || (!point.optionalItself && (optional.has(from) ? usedStage(from) && usedStage(to) : usedStage(to)));
  }
  const replaySteps = item => item.recorded_flow?.steps || [];

  // With "Hide unused stages" on, an optional stage is left off the diagram unless the work uses it. The selected
  // work decides, or with all work shown, any work and the diagram's own flow. A stage that a shown connection
  // touches shows too.
  let currentView = fullView.join(' ');
  function showUsed(selected) {
    const shown = new Set(places.keys());
    if (hideUnused.checked) {
      const used = selected ? usedKeys([selected], replaySteps(selected))
        : usedKeys(work, work.flatMap(replaySteps).concat(flow?.steps || []));
      for (const [key, point] of places) {
        if (point.ends ? point.optionalEnd && !connectionUsed(used, key, point) : point.optional && !used.has(key))
          shown.delete(key);
      }
      for (const point of places.values())
        if (point.ends && shown.has(edgeKey(...point.ends))) for (const id of point.ends) shown.add(stageKey(id));
    }
    // The diagram's frame shrinks to the stages and connections that are left.
    const view = diagram.setShown(shown);
    drawLegend($('shape-key'), diagram.legend(shown));
    if (view.join(' ') !== currentView) {
      currentView = view.join(' ');
      flowView(view);
    }
    return shown;
  }

  // The flow opens the records behind a row of scores in its records panel, pausing the replay as a count does.
  let openRecords = null;
  const {play:setPlayback, setView:flowView, openCount} = setupFlow(flow, names, map,
    (from, to) => places.get(edgeKey(from, to))?.node.querySelector('.wire'),
    id => places.get(stageKey(id))?.node,
    frame => {
      recordedFrame = frame;
      showFrameCaption($('flow-frame'), frame);
      // A recorded frame always belongs to the selected work item.
      showScoreChart($('flow-scores'), frame, (run, candidate) =>
        '/oversight/prompts?' + new URLSearchParams({work:picker.value, run:String(run), candidate}));
      showPlaceFrame($('place-frame'), frame, place, names, openRecords);
    }, {showRecords:showCountRecords});
  openRecords = openCount;

  // A malformed work item is left out and named above the diagram, so one bad entry doesn't hide the rest.
  // An annotation that names a stage or connection this diagram doesn't have is left out the same way, and the
  // rest of its work item still shows. Each annotation keeps its index in the file for the prompt history link.
  // The run and prompt history links open the first item with an ID, so an item left out still takes its ID.
  const entries = new Map(), ids = new Set(), leftOut = [];
  // The page looks items up by the text of their ID in the address and the work picker, so a whole-number ID becomes
  // text here, as the server's work links compare it.
  work = work.filter(item => {
    if (Number.isSafeInteger(item?.id)) item.id = String(item.id);
    const named = item?.title ? '“' + item.title + '”' : item?.id ? '“' + item.id + '”' : 'a work item';
    const repeated = ids.has(item?.id);
    ids.add(item?.id);
    if (typeof item !== 'object' || !item?.id || repeated || !item.title || !Array.isArray(item.annotations)) {
      leftOut.push('Left out ' + named + ' because each work item needs a unique ID, a title, and annotations.');
      return false;
    }
    const problem = itemProblem(item);
    if (problem) {
      leftOut.push('Left out ' + named + ' because ' + problem + '.');
      return false;
    }
    const notes = [];
    item.annotations.forEach((note, index) => {
      const key = note?.to ? edgeKey(note.stage, note.to) : stageKey(note?.stage);
      if (places.has(key) && ROLES.includes(note.role) && note.summary) notes.push(Object.assign(note, {key, index}));
    });
    const dropped = item.annotations.length - notes.length;
    if (dropped) leftOut.push('Left out ' + plural(dropped, 'annotation') + ' of ' + named
      + ' that name a stage or connection this diagram does not have, or have no summary or a role other than '
      + ROLES.join(', ') + '.');
    item.annotations = notes;
    entries.set(item.id, item);
    picker.add(new Option(item.title, item.id));
    return true;
  });
  renderLeaderboard($('monitor-leaderboard'), work);
  $('error').textContent = leftOut.join(' ');

  // What went wrong in one work item, at one place on the diagram or anywhere: the problems it reports,
  // the failed or skipped events in its linked run, and the items it lost between two recorded counts.
  function findings(item, key) {
    const here = candidate => !key || candidate === key;
    const failures = Object.entries(item.run_summary?.stages || {})
      .filter(([stage, totals]) => (totals.failed || totals.skipped) && here(stageKey(stage)));
    const drops = (item.recorded_flow?.drops || [])
      .map(drop => ({...drop, key:drop.to ? edgeKey(drop.stage, drop.to) : stageKey(drop.stage), lost:drop.total - drop.count}))
      .filter(drop => (drop.lost > 0 || (drop.replay && drop.lost < 0)) && here(drop.key))
      .sort((a, b) => Math.abs(b.lost) - Math.abs(a.lost));
    return {
      problems: item.annotations.filter(note => note.role === 'problem' && here(note.key)),
      others: item.annotations.filter(note => note.role !== 'problem' && here(note.key)),
      failures, drops,
    };
  }
  const wrongCount = ({problems, failures, drops}) => problems.length + failures.length + drops.length;

  const shown = () => work.filter(item => !filter.value
    || (filter.value === 'none' ? !item.outcome : item.outcome?.status === filter.value));
  function step(offset) {
    const list = shown();
    if (!list.length) return;
    const at = list.findIndex(item => item.id === picker.value);
    const next = at < 0 ? (offset > 0 ? 0 : list.length - 1) : at + offset;
    if (next < 0 || next >= list.length) return;
    choose(list[next].id);
  }
  $('work-prev').onclick = () => step(-1);
  $('work-next').onclick = () => step(1);
  // j and k walk through the work, the way they move through a list elsewhere, unless a control has focus.
  document.addEventListener('keydown', event => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
    if (/** @type {Element} */ (event.target).closest?.('a, button, input, select, summary, textarea, [contenteditable], [role=button]')) return;
    if (event.key === 'j') step(1);
    else if (event.key === 'k') step(-1);
  });

  function setParam(name, value) {
    const url = new URL(location.href);
    if (value) url.searchParams.set(name, value); else url.searchParams.delete(name);
    history.replaceState(null, '', url);
  }
  function choose(id) {
    picker.value = id;
    setPlayback(entries.get(id));
    place = null;
    setParam('work', id);
    document.querySelector('.site-nav').dispatchEvent(new Event('work-change'));
    update();
  }
  function evidence(parent, label, href) {
    const url = safeHref(href);
    if (!url) return;
    const a = element('a', label);
    a.href = url;
    parent.append(a);
  }
  // A row's heading: the stage, or the two ends of a connection, in their team colors, then a small tag.
  function heading(key, tag) {
    const box = document.createElement('div');
    for (const id of JSON.parse(key)) {
      if (box.childElementCount) box.append(' → ');
      const point = places.get(stageKey(id));
      const name = element('strong', point?.label || id);
      if (point?.color) name.style.setProperty('--lane', point.color);
      box.append(name);
    }
    box.append(element('small', tag));
    return box;
  }
  function noteRow(item, note) {
    const row = element('div', '', 'annotation' + (note.role === 'problem' ? ' problem' : ''));
    row.append(heading(note.key, note.role), element('p', note.summary));
    evidence(row, 'Evidence', note.url);
    if (hasPromptHistory(note)) {
      const query = new URLSearchParams({work:item.id, annotation:note.index});
      const url = '/oversight/prompts?' + query;
      evidence(row, `Explore prompt versions (${note.prompt_history.length})`, url);
      const panel = document.createElement('details');
      panel.className = 'embedded-prompts';
      panel.append(element('summary', 'Show prompt viewer here'));
      panel.ontoggle = () => {
        if (!panel.open || panel.querySelector('iframe')) return;
        const frame = document.createElement('iframe');
        frame.title = `Prompt versions for ${names.get(note.stage)} · ${item.title}`;
        frame.src = url;
        panel.append(frame);
      };
      panel.open = Boolean(place && entries.get(picker.value));
      row.append(panel);
    }
    return row;
  }
  function failureRow(item, [stage, totals]) {
    const row = element('div', '', 'annotation problem');
    const counts = [totals.failed && plural(totals.failed, 'failed event'), totals.skipped && plural(totals.skipped, 'skipped event')];
    const tag = [totals.failed && 'failed', totals.skipped && 'skipped'].filter(Boolean).join(' and ');
    row.append(heading(stageKey(stage), tag));
    const list = element('div', '', 'failures');
    list.append(element('p', counts.filter(Boolean).join(' · ') + ' of ' + plural(totals.events, 'event') + ' at this stage.'));
    for (const failure of totals.failures) {
      const line = element('p');
      const link = element('a', 'Iteration ' + failure.iteration + ': ' + failure.summary);
      link.href = '/oversight?' + new URLSearchParams({work:item.id, stage, iteration:failure.iteration});
      line.append(link);
      list.append(line);
    }
    if (totals.failed > totals.failures.length)
      list.append(element('p', plural(totals.failed - totals.failures.length, 'more failed event') + ' in the run viewer.'));
    row.append(list);
    const all = element('a', 'Open this stage in the run viewer');
    all.href = '/oversight?' + new URLSearchParams({work:item.id, stage});
    row.append(all);
    return row;
  }
  function dropRow(drop) {
    const row = element('div', '', 'annotation problem');
    if (drop.replay) {
      const lane = drop.lane === undefined ? '' : drop.lane + ': ';
      const when = drop.batches ? ', in ' + drop.batches + ' batches from step ' + (drop.step + 1) + ' to ' + (drop.last_step + 1)
        : ', by step ' + (drop.step + 1);
      // A replay may name a stage the diagram does not declare, such as a misspelled ID, so the ID shows as written.
      const declared = names.has(drop.stage);
      const sentence = lane + number(drop.total) + (drop.unit ? ' ' + drop.unit : '') + ' arrived at '
        + (declared ? names.get(drop.stage) : '“' + drop.stage + '”') + ' and ' + number(drop.count) + ' left it' + when + '. '
        + (declared ? '' : 'This diagram declares no stage with that ID. ');
      row.append(heading(drop.key, drop.lost > 0 ? 'lost' : 'counted twice'), element('p', sentence + (drop.lost > 0
        ? number(drop.lost) + ' did not go on. If the stage turns several items into one, the transfers that leave it'
          + ' can name the new unit.'
        : number(-drop.lost) + ' more left than arrived. Either some items are counted twice, or the count changes'
          + ' what it counts without naming the new unit.')));
      return row;
    }
    const share = Math.round(100 * drop.lost / drop.total);
    row.append(heading(drop.key, 'dropped'), element('p', drop.label + ': ' + number(drop.count) + ' of ' + number(drop.total)
      + ' (' + drop.of + '). ' + number(drop.lost) + ' dropped (' + share + '%).'));
    evidence(row, 'Open the dropped records', drop.url);
    return row;
  }
  function list(title, rows) {
    if (!rows.length) return [];
    return [element('h3', title), ...rows];
  }

  function workTable() {
    const wrap = element('div', '', 'table-scroll');
    wrap.tabIndex = 0;
    wrap.setAttribute('role', 'region');
    wrap.setAttribute('aria-label', 'Work items');
    const table = document.createElement('table');
    table.id = 'work-table';
    const head = table.createTHead().insertRow();
    const columns = ['Work', 'Date', 'Outcome', 'Result', 'What went wrong'];
    for (const title of columns) head.append(element('th', title));
    const body = table.createTBody();
    for (const item of shown()) {
      const row = body.insertRow();
      const button = element('button', item.title, 'work-button');
      button.onclick = () => { choose(item.id); picker.focus(); };
      row.insertCell().append(button);
      row.insertCell().textContent = item.date || '';
      row.insertCell().append(outcomeBadge(item.outcome));
      const result = row.insertCell();
      const metric = metricText(item.outcome?.metric);
      if (metric) result.append(metric);
      if (item.outcome?.summary) result.append(element('small', item.outcome.summary));
      const {problems, failures, drops} = findings(item);
      const failedEvents = failures.reduce((sum, [, totals]) => sum + totals.failed, 0);
      const skippedEvents = failures.reduce((sum, [, totals]) => sum + totals.skipped, 0);
      const wrong = [problems.length && plural(problems.length, 'problem'), failedEvents && plural(failedEvents, 'failed event'),
        skippedEvents && plural(skippedEvents, 'skipped event'), drops.length && plural(drops.length, 'drop')].filter(Boolean);
      row.insertCell().textContent = wrong.join(' · ') || [item.run_error, item.count_error].filter(Boolean).join(' ') || 'None recorded';
      // A narrow window stacks each row's cells, so each cell carries its column's name.
      [...row.cells].forEach((cell, index) => { cell.dataset.label = columns[index]; });
    }
    if (!body.rows.length) {
      const cell = body.insertRow().insertCell();
      cell.colSpan = 5;
      cell.textContent = 'No work has this outcome.';
    }
    wrap.append(table);
    return wrap;
  }

  // The selected work: its outcome, then what went wrong, then the rest of what it touched.
  function workDetail(item) {
    const section = element('article', '', 'detail');
    if (!place) {
      const summary = element('div', '', 'outcome');
      const line = element('p');
      line.append(outcomeBadge(item.outcome));
      if (item.date) line.append(' ', element('span', item.date, 'date'));
      const metric = metricText(item.outcome?.metric);
      if (metric) line.append(' ', metric);
      summary.append(line);
      if (item.outcome?.summary) summary.append(element('p', item.outcome.summary));
      if (item.run_summary) {
        const run = item.run_summary;
        const text = element('p', 'Linked run' + (run.name ? ': ' + run.name : '') + ' · ' + plural(run.events, 'event')
          + ' · ' + plural(run.failed, 'failed event') + ' · ');
        const open = element('a', 'Open run');
        open.href = '/oversight?' + new URLSearchParams({work:item.id});
        text.append(open);
        summary.append(text);
      }
      for (const error of [item.run_error, item.count_error].filter(Boolean)) summary.append(element('p', error, 'error'));
      section.append(summary);
    }
    const found = findings(item, place);
    const wrong = [...found.problems.map(note => noteRow(item, note)), ...found.failures.map(failure => failureRow(item, failure)),
      ...found.drops.map(dropRow)];
    section.append(...list('What went wrong', wrong));
    if (!wrong.length && !place) section.append(element('h3', 'What went wrong'), element('p', 'This work records no problems, failed or skipped events, or dropped items.'));
    section.append(...list(place ? 'What it did here' : 'What it touched', found.others.map(note => noteRow(item, note))));
    if (place && !wrong.length && !found.others.length) section.append(element('p', 'This work records nothing here.'));
    evidence(section, 'Open work', item.url);
    return section;
  }

  // With all work and a place selected: each work item that did something there, what went wrong first.
  function placeDetail(item) {
    const found = findings(item, place);
    if (!wrongCount(found) && !found.others.length) return null;
    const section = element('article', '', 'detail');
    const button = element('button', item.title, 'work-button');
    button.onclick = () => { choose(item.id); picker.focus(); };
    section.append(button, ...found.problems.map(note => noteRow(item, note)),
      ...found.failures.map(failure => failureRow(item, failure)), ...found.drops.map(dropRow),
      ...found.others.map(note => noteRow(item, note)));
    evidence(section, 'Open work', item.url);
    return section;
  }

  function update() {
    const selected = entries.get(picker.value);
    // A selected stage or connection that is now hidden can't be seen, so the selection is cleared.
    if (!showUsed(selected).has(place)) place = null;
    $('overview-work').textContent = 'Viewing in Oversight · ' + (selected?.title || 'All work');
    const list = shown();
    const at = list.findIndex(item => item.id === picker.value);
    $('work-prev').disabled = !list.length || at === 0;
    $('work-next').disabled = !list.length || at === list.length - 1;
    $('inspect-run').href = selected?.run ? '/oversight?' + new URLSearchParams({work:selected.id}) : '/oversight';

    // Across all work, count the items that report a problem at each place. Selected work marks its own problems with "!".
    const problemWork = new Map();
    if (!selected) for (const item of work)
      for (const key of new Set(item.annotations.filter(note => note.role === 'problem').map(note => note.key)))
        problemWork.set(key, (problemWork.get(key) || 0) + 1);
    const found = selected ? findings(selected) : null;
    const keys = {problems:0, failed:0, drops:0};
    for (const [key, point] of places) {
      const notes = selected?.annotations.filter(n => n.key === key) || [];
      const roles = new Set(notes.map(n => n.role));
      point.node.classList.toggle('match', roles.size > 0);
      point.node.classList.toggle('problem', roles.has('problem'));
      const status = [];
      const problems = problemWork.get(key) || 0;
      point.badge.style.display = problems || roles.has('problem') ? '' : 'none';
      point.count.textContent = problems || '!';
      if (problems) { keys.problems++; status.push('Problem reported by ' + plural(problems, 'work item')); }
      if (roles.has('problem')) { keys.problem = true; status.push('Problem reported by this work'); }
      if (point.failed) {
        const totals = selected?.run_summary?.stages[JSON.parse(key)[0]];
        setFailedCount(point, totals?.failed);
        if (totals?.failed) {
          keys.failed++;
          status.push(plural(totals.failed, 'failed event') + ' in the linked run');
        }
      }
      if (point.lost) {
        const here = found?.drops.filter(d => d.key === key && d.replay) || [];
        // Counts of different units don't add up, so each unit has its own total.
        const named = unit => unit ? ' ' + unit : '';
        const totals = (sign, outcome) => {
          const byUnit = new Map();
          for (const d of here) if (sign * d.lost > 0) byUnit.set(d.unit, (byUnit.get(d.unit) || 0) + sign * d.lost);
          return [...byUnit].map(([unit, count]) => number(count) + named(unit) + outcome);
        };
        const words = [...totals(1, ' lost'), ...totals(-1, ' counted twice')];
        point.lost.style.display = words.length ? '' : 'none';
        if (words.length) {
          keys.lost = true;
          point.lostText.textContent = words.join(' · ');
          const width = point.lostText.getComputedTextLength() + 16;
          point.lost.querySelector('rect').setAttribute('width', width);
          // Keep the pill inside the diagram, which would clip it: one past the right edge moves left,
          // and one wider than the diagram shrinks to fit.
          const view = map.viewBox.baseVal;
          const scale = Math.min(1, (view.width - 2) / width);
          const x = Math.min(0, view.x + view.width - 1 - point.x - width * scale);
          point.lost.setAttribute('transform', 'translate(' + x + ' 60) scale(' + scale + ')');
          status.push(...here.map(d => (d.lane === undefined ? '' : d.lane + ': ')
            + (d.lost > 0 ? number(d.lost) + named(d.unit) + ' lost in the replay'
              : number(-d.lost) + ' more' + named(d.unit) + ' left than arrived in the replay')));
        }
      }
      // Several counts can name the same connection; each one's drop is shown, as the table and details list each.
      const drops = found?.drops.filter(d => d.key === key && d.to) || [];
      if (point.drop) {
        point.drop.textContent = drops.map(drop => '−' + number(drop.lost)).join(', ');
        if (drops.length) keys.drops++;
        status.push(...drops.map(drop => number(drop.lost) + ' dropped (' + drop.label + ')'));
      }
      point.node.classList.toggle('dropped', drops.length > 0);
      if (point.role) {
        const modelRoles = [...new Set(notes.map(n => n.model_role).filter(Boolean))].join(', ');
        const models = [...new Set(notes.map(n => n.model).filter(Boolean))].join(', ');
        // A data stage names where its data came from on the same line a model stage names its model.
        const sources = [...new Set(notes.map(n => n.source).filter(Boolean))].join(', ');
        const inside = [models, sources].filter(Boolean).join(' · ');
        setStageLines(point, [point.group, modelRoles, ...roles].filter(Boolean).join(' · '), inside);
        point.node.setAttribute('aria-label', [point.label, modelRoles, models, sources].filter(Boolean).join(', '));
      }
      // Assistive technology hears the shape, whether the stage is optional, what is wrong here, and the description.
      describePlace(point, status);
    }
    // An optional stage or connection stops looking faded when the selected work uses it, by the rules that keep it
    // on the diagram. With all work shown, the diagram's own flow is the only replay, and what it sends counts
    // through stops looking faded.
    const used = selected ? usedKeys([selected], replaySteps(selected)) : usedKeys([], flow?.steps || []);
    for (const [key, point] of places) {
      if (point.ends) point.node.classList.toggle('in-use', point.optionalEnd && connectionUsed(used, key, point));
      else point.node.classList.toggle('in-use', point.optional && used.has(key));
    }
    const key = $('badge-key');
    key.replaceChildren(...[
      keys.problems && 'A red number counts the work items that report a problem at that stage or connection.',
      keys.problem && 'A red “!” marks a stage or connection where this work reports a problem.',
      keys.failed && '“Failed” counts the failed events at that stage in the linked run.',
      keys.drops && 'A red “−” number on a connection counts the items lost there between two recorded counts.',
      keys.lost && '“Lost” at the bottom of a stage counts the items the recorded replay brought to it and never sent on.'
        + ' “Counted twice” counts the items that left it beyond those that arrived.',
    ].filter(Boolean).map(text => element('span', text)));
    key.hidden = !key.childElementCount;

    diagram.select(place);
    layout.classList.toggle('panel-open', place !== null);
    $('clear-place').hidden = place === null;
    $('location').textContent = places.get(place)?.label || selected?.title || 'Related work';
    showDescription(places.get(place));
    showPlaceFrame($('place-frame'), recordedFrame, place, names, openRecords);
    const details = $('details');
    details.replaceChildren();
    if (selected) details.append(workDetail(selected));
    else if (place) details.append(...work.map(placeDetail).filter(Boolean));
    else details.append(workTable());
    if (!details.childElementCount) details.textContent = 'No linked work here.';
    showRunLinks(selected, place ? JSON.parse(place) : []);
  }

  // A work item with a `run` links to Inspect a run, and to the selected stage there with its
  // event count once the run has been read. The count is left out when the run cannot be read.
  const runEvents = new Map(); // work ID → events by stage, null when unreadable, or a pending read
  function eventsByStage(item) {
    if (!runEvents.has(item.id)) runEvents.set(item.id, fetch('/api/work-run?' + new URLSearchParams({work:item.id}))
      .then(response => response.ok ? response.json() : null)
      .then(run => run && Map.groupBy(Array.isArray(run.events) ? run.events : [], event => event.stage))
      .catch(() => null)
      .then(groups => {
        runEvents.set(item.id, groups);
        if (picker.value === item.id) showRunLinks(item, place ? JSON.parse(place) : []);
      }));
    const known = runEvents.get(item.id);
    return known instanceof Promise ? null : known;
  }
  function showRunLinks(item, [stage, to]) {
    const links = $('run-links');
    links.replaceChildren();
    links.hidden = !item?.run;
    if (!item?.run) return;
    const link = (text, query) => {
      const a = document.createElement('a');
      a.href = '/oversight?' + new URLSearchParams(query);
      a.textContent = text;
      links.append(a);
    };
    link('Inspect this run', {work:item.id});
    if (!stage || to) return;
    const groups = eventsByStage(item), count = groups?.get(stage)?.length ?? 0;
    const counted = groups ? ' · ' + count + (count === 1 ? ' event' : ' events') : '';
    link('Inspect this run at ' + names.get(stage) + counted, {work:item.id, stage});
  }
  const params = new URL(location.href).searchParams;
  if ([...filter.options].some(option => option.value === params.get('outcome'))) filter.value = params.get('outcome');
  filter.onchange = () => { setParam('outcome', filter.value); update(); };
  const initial = params.get('work');
  if (entries.has(initial)) picker.value = initial;
  setPlayback(entries.get(picker.value));
  picker.onchange = () => choose(picker.value);
  update();
}

async function load() {
  const read = async path => {
    const response = await fetch(path);
    if (!response.ok) throw Error('Could not load ' + path);
    return response.json();
  };
  show(...await Promise.all([read('/oversight-example.json'), read('/oversight-work.json')]));
}
load().catch(error => { $('error').textContent = error.message; });


// Keep the diagram as the work index, with a short route back into ongoing reviews.
async function continueReview() {
  const meta = await (await fetch('/api/meta')).json();
  const bar = $('continue-review');
  const link = (label, params) => {
    const anchor = element('a', label);
    anchor.href = '/?' + new URLSearchParams(params);
    bar.append(anchor);
  };
  if (!meta.empty) link('Read ' + meta.title, {reader:1});
  link('Open a recent dataset', {recent:1});
  bar.hidden = false;
  if (meta.empty || localStorage.getItem('loupe-hide-labels') === 'true') return;
  const notebook = JSON.parse(localStorage.getItem('loupe-reviews:' + meta.revision) || 'null');
  const judged = new Set(notebook?.reviews?.filter(review => review.verdict).map(review => review.id));
  let shown = 0;
  for (const item of savedInvestigations(meta)) {
    const remaining = item.ids.filter(id => !judged.has(id)).length;
    if (!remaining) continue;
    link('Resume ' + item.name + ' · ' + remaining.toLocaleString() + ' left', {resume:item.id});
    if (++shown === 3) break;
  }
}
continueReview().catch(() => { /* The diagram is available even without local storage or a dataset. */ });
