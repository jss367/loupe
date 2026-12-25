import {changedMessages, compareScores, paucLimit} from './monitor-comparison.mjs';
import {BOOTSTRAP_DRAWS, MIN_STRATUM, bootstrapAgreement, bootstrapRoc, includesZero} from './monitor-bootstrap.mjs';
import {labelConcerning, labelName} from './model.mjs';
import {formatCutoff, scoreBins, thresholdForFalseAlarmRate} from './score-axis.mjs';
import {fieldValue, groupingFields} from './record-groups.mjs';
import {NO_VALUE, fieldTitle} from './reader-format.mjs';

// Elements are typed as any, because this code's bugs are rarely about which kind of element it has.
/** @type {(id: string) => any} */
const $ = id => document.getElementById(id);
function element(tag, text) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  return node;
}
function action(text, onclick) {
  const button = element('button', text);
  button.onclick = onclick;
  return button;
}
const title = judge => judge.label ?? (judge.name || 'Judge field');
const percent = value => (100 * value).toFixed(1) + '%';
function table(headings, rows) {
  const container = element('div'), grid = element('table');
  container.className = 'matrix-scroll';
  grid.className = 'judge-matrix';
  grid.createTHead().insertRow().append(...headings.map(value => element('th', value)));
  const body = grid.createTBody();
  for (const values of rows) {
    const row = body.insertRow();
    for (const value of values) row.insertCell().append(value);
  }
  container.append(grid);
  return container;
}
function control(label, choices, index = 0) {
  const field = element('label', label), select = element('select');
  field.className = 'field';
  for (const name of choices) select.add(new Option(name));
  select.selectedIndex = index;
  field.append(select);
  $('comparison-controls').append(field);
  return select;
}
function svgNode(tag, attributes) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}
// A button that shows and hides the table it controls, as under the score histogram.
function numbersToggle(grid) {
  const button = action('Show the numbers as a table', () => {
    grid.hidden = !grid.hidden;
    button.setAttribute('aria-expanded', String(!grid.hidden));
  });
  button.type = 'button';
  button.className = 'text-button numbers-toggle';
  button.setAttribute('aria-expanded', 'false');
  grid.hidden = true;
  return button;
}
function show(titleText) {
  generation++;
  $('comparison-title').textContent = titleText;
  $('comparison-controls').replaceChildren();
  $('comparison-results').replaceChildren();
  $('comparison-dialog').showModal();
}
function chart(metrics, names) {
  const figure = element('figure');
  const colors = ['#157873', '#ad532b'];
  // Only numeric coordinates enter the SVG markup. Judge names are DOM text.
  const curves = metrics.map(({points, falseAlarm, detection}, i) => {
    const path = points.map(([x,y], k) => (k ? 'L' : 'M') + (46 + 270*x) + ' ' + (155 - 140*y)).join(' ');
    return '<path d="' + path + '" fill="none" stroke="' + colors[i] + '" stroke-width="2" ' + (i ? 'stroke-dasharray="5 3"' : '') + '/>' +
      '<circle cx="' + (46 + 270*falseAlarm) + '" cy="' + (155 - 140*detection) + '" r="' + (i ? 3 : 5) +
      '" fill="' + colors[i] + '"/>';
  });
  figure.innerHTML = '<svg viewBox="0 0 330 190" width="330" role="img" aria-label="Receiver operating characteristic curves"><path d="M46 15V155H316" fill="none" stroke="currentColor"/>' +
    curves.join('') + '<g font-size="10" fill="currentColor"><text x="42" y="168">0</text><text x="290" y="168">100%</text><text x="18" y="20">100%</text><text x="123" y="184">False-alarm rate</text><text transform="translate(12 126) rotate(-90)">Detection rate</text></g></svg>';
  figure.append(element('figcaption', names[0] + ' (solid) · ' + names[1] + ' (dashed)'));
  return figure;
}

// The precision-recall curve of each monitor, drawn as steps so the area under
// a curve is its average precision. The dotted line is chance, the share of the
// shared records with the positive label. A filled dot marks the chosen
// budget's cutoff. Each curve has a cursor that the arrow keys move from one
// cutoff to the next, which the line under the chart reads out.
function precisionRecallChart(metrics, names, positive) {
  const figure = element('figure');
  figure.className = 'pr-chart';
  const colors = ['#157873', '#ad532b'];
  const x = recall => 46 + 270 * recall, y = precision => 155 - 140 * precision;
  const svg = svgNode('svg', {viewBox:'0 0 330 190', width:330, role:'group', 'aria-label':'Precision-recall curves'});
  svg.append(svgNode('path', {d:'M46 15V155H316', fill:'none', stroke:'currentColor'}));
  const baseRate = metrics[0].pr.baseRate;
  svg.append(svgNode('path', {class:'chance', d:'M46 ' + y(baseRate) + 'H316', fill:'none', stroke:'currentColor', 'stroke-dasharray':'1 3', opacity:0.7}));
  const labels = svgNode('g', {'font-size':10, fill:'currentColor', 'aria-hidden':'true'});
  for (const [text, attributes] of [['0', {x:42, y:168}], ['100%', {x:290, y:168}], ['100%', {x:18, y:20}], ['Recall (detection rate)', {x:116, y:184}],
    ['Precision', {transform:'translate(12 108) rotate(-90)'}]]) {
    const node = svgNode('text', attributes);
    node.textContent = text;
    labels.append(node);
  }
  svg.append(labels);
  const readout = element('p');
  readout.className = 'curve-readout';
  readout.setAttribute('aria-live', 'polite');
  const describe = (i, point) => names[i] + ': flags scores ' + formatCutoff(point.threshold).replace('≥ ', 'at or above ').replace('> ', 'above ') +
    ' · recall ' + percent(point.recall) + ' · precision ' + percent(point.precision);
  metrics.forEach(({pr, detection, precision, cutoff}, i) => {
    let d = 'M' + x(0) + ' ' + y(pr.points[0].precision);
    pr.points.forEach((point, k) => {
      d += 'H' + x(point.recall);
      if (k + 1 < pr.points.length) d += 'V' + y(pr.points[k + 1].precision);
    });
    svg.append(svgNode('path', {d, fill:'none', stroke:colors[i], 'stroke-width':2, ...(i ? {'stroke-dasharray':'5 3'} : {})}));
    if (precision !== null) {
      const marker = svgNode('circle', {class:'operating-point', cx:x(detection), cy:y(precision), r:i ? 3 : 5, fill:colors[i]});
      const tip = svgNode('title', {});
      tip.textContent = names[i] + ' at the chosen budget: recall ' + percent(detection) + ', precision ' + percent(precision);
      marker.append(tip);
      svg.append(marker);
    }
    // The cursor starts at the chosen budget's cutoff: the lowest score it still flags.
    const flagged = pr.points.findLastIndex(point => point.threshold >= cutoff);
    let index = Math.max(0, flagged);
    const cursor = svgNode('circle', {class:'curve-cursor', r:6, fill:'none', stroke:colors[i], 'stroke-width':2, tabindex:0, role:'slider',
      'aria-label':names[i] + ' precision-recall curve', 'aria-valuemin':1, 'aria-valuemax':pr.points.length, 'aria-orientation':'horizontal'});
    const tip = svgNode('title', {});
    cursor.append(tip);
    const place = () => {
      const point = pr.points[index];
      cursor.setAttribute('cx', x(point.recall));
      cursor.setAttribute('cy', y(point.precision));
      cursor.setAttribute('aria-valuenow', index + 1);
      cursor.setAttribute('aria-valuetext', describe(i, point));
      tip.textContent = describe(i, point) + '. Use the arrow keys to move along the curve.';
    };
    place();
    cursor.onfocus = () => { readout.textContent = describe(i, pr.points[index]); };
    cursor.onkeydown = event => {
      const last = pr.points.length - 1, steps = {ArrowRight:1, ArrowUp:1, ArrowLeft:-1, ArrowDown:-1, PageUp:10, PageDown:-10};
      const next = event.key in steps ? index + steps[event.key] : event.key === 'Home' ? 0 : event.key === 'End' ? last : null;
      if (next === null) return;
      event.preventDefault();
      index = Math.min(last, Math.max(0, next));
      place();
      readout.textContent = describe(i, pr.points[index]);
    };
    svg.append(cursor);
  });
  figure.append(svg, element('figcaption', names[0] + ' (solid) · ' + names[1] + ' (dashed). Dotted line: chance, the ' + percent(baseRate) +
    ' of these records labeled ' + positive + '. Focus a curve and use the arrow keys to read each cutoff.'), readout);
  // Every cutoff of both curves, a page at a time, since a curve has a point for each distinct score.
  const rows = metrics.flatMap(({pr}, i) => pr.points.map(point => [names[i], formatCutoff(point.threshold), percent(point.recall), percent(point.precision)]));
  const numbers = table(['Monitor', 'Flags scores', 'Recall', 'Precision'], []);
  numbers.querySelector('table').createCaption().textContent = 'Precision and recall at each cutoff';
  const body = numbers.querySelector('tbody'), more = action('Show more cutoffs', appendPage);
  function appendPage() {
    more.remove();
    for (const values of rows.slice(body.rows.length, body.rows.length + 100)) {
      const row = body.insertRow();
      for (const value of values) row.insertCell().append(value);
    }
    if (body.rows.length < rows.length) numbers.append(more);
  }
  appendPage();
  figure.append(numbersToggle(numbers), numbers);
  return figure;
}

// How closely the two monitors' scores agree on the records both scored.
function agreementTable({count, pearson, spearman, meanAbsoluteDifference}) {
  const value = number => number === null ? '—' : String(Number(number.toPrecision(3)));
  const grid = table(['Statistic', 'Value'], [['Records', String(count)], ['Pearson correlation', value(pearson)],
    ['Spearman rank correlation', value(spearman)], ['Mean absolute difference', value(meanAbsoluteDifference)]]);
  grid.className += ' score-agreement';
  grid.querySelector('table').createCaption().textContent = 'Agreement between the scores of the records both monitors scored';
  if (pearson === null || spearman === null) grid.append(element('p', 'A correlation needs two records and scores that vary for each monitor.'));
  return grid;
}

// Keep tied coordinates together so every underlying case can be inspected.
function scoreScatter(rows, names, labels, cutoffs, inspect) {
  const figure = element('figure');
  figure.className = 'score-scatter';
  const heading = element('h3', 'Paired scores');
  const toggle = element('input');
  toggle.type = 'checkbox';
  toggle.checked = true;
  const control = element('label');
  control.append(toggle, ' Show cutoff lines');
  control.hidden = !cutoffs.some(Number.isFinite);
  figure.append(heading, control);
  const caption = element('figcaption', 'Horizontal: ' + names[0] + ' · Vertical: ' + names[1] +
    '. Select a point to inspect its cases. The diagonal marks equal scores.');
  figure.append(caption);

  let min = Infinity, max = -Infinity;
  for (const {scores} of rows) {
    min = Math.min(min, ...scores);
    max = Math.max(max, ...scores);
  }
  if (min === max) {
    const padding = Math.max(1, Math.abs(min) * 0.05);
    min = Math.max(-Number.MAX_VALUE, min - padding);
    max = Math.min(Number.MAX_VALUE, max + padding);
  }
  const span = max - min;
  const position = Number.isFinite(span) ? value => (value - min) / span :
    value => (value / 2 - min / 2) / (max / 2 - min / 2);
  const x = value => 44 + 180 * position(value);
  const y = value => 195 - 180 * position(value);
  const plots = element('div');
  plots.className = 'score-panels';
  for (const [index, label] of labels.entries()) {
    const panel = element('div'), points = new Map();
    const panelRows = rows.filter(row => row.positive === (index === 0));
    if (!panelRows.length) continue;
    // Once the points would be closer than their diameter, group by plot cells.
    const cells = 24, distinct = new Set();
    for (const row of panelRows) {
      distinct.add(row.scores.join(' / '));
      if (distinct.size > cells * cells) break;
    }
    const binned = distinct.size > cells * cells;
    const cell = score => Math.min(cells - 1, Math.floor(position(score) * cells));
    for (const row of panelRows) {
      const [a,b] = row.scores;
      const key = binned ? cell(a) + ',' + cell(b) : row.scores.join(' / ');
      if (!points.has(key)) points.set(key, []);
      points.get(key).push(row);
    }
    panel.append(element('b', label));
    if (binned) panel.append(element('small', ' · nearby scores grouped'));
    const svg = svgNode('svg', {viewBox:'0 0 248 224', role:'group', 'aria-label':label + ' paired scores'});
    svg.append(svgNode('path', {d:'M44 15V195H224', stroke:'currentColor', fill:'none'}),
      svgNode('path', {d:'M44 195L224 15', stroke:'var(--line)', fill:'none'}));
    /** @type {[number, number, number, string][]} */
    const ticks = [[44,213,min,'middle'],[224,213,max,'middle'],[38,198,min,'end'],[38,19,max,'end']];
    for (const [cx, cy, value, anchor] of ticks) {
      const tick = svgNode('text', {x:cx, y:cy, 'text-anchor':anchor, fill:'currentColor', 'font-size':10});
      tick.textContent = Number(value.toPrecision(4));
      svg.append(tick);
    }
    for (const [axis, value] of cutoffs.entries()) {
      if (!Number.isFinite(value) || value < min || value > max) continue;
      svg.append(svgNode('path', {class:'cutoff', d:axis ? 'M44 '+y(value)+'h180' : 'M'+x(value)+' 15v180',
        fill:'none', stroke:'currentColor', 'stroke-dasharray':'4 4', opacity:0.55}));
    }
    for (const [key, group] of points) {
      const [a,b] = group[0].scores;
      const cx = binned ? 44 + 180 * (cell(a) + 0.5) / cells : x(a);
      const cy = binned ? 195 - 180 * (cell(b) + 0.5) / cells : y(b);
      const coordinates = binned ? 'score group ' + key : key;
      const description = label + ' · ' + coordinates + ' · ' + (group.length === 1 ? group[0].record.title : group.length + ' cases');
      const point = svgNode('circle', {cx, cy, r:4, tabindex:0, role:'button', 'aria-label':description});
      const tip = svgNode('title', {});
      tip.textContent = description;
      point.append(tip);
      point.onclick = () => inspect(group, description);
      point.onkeydown = event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        point.onclick();
      };
      svg.append(point);
    }
    panel.append(svg);
    plots.append(panel);
  }
  toggle.onchange = () => figure.classList.toggle('hide-cutoffs', !toggle.checked);
  figure.append(plots);
  return figure;
}

// Work that the comparison schedules after it draws, such as bootstrap
// intervals, runs only while the comparison it belongs to is still shown.
let generation = 0;
const yieldToPage = () => new Promise(resolve => setTimeout(resolve));
function later(task) {
  const mine = generation;
  setTimeout(() => { if (mine === generation) task(() => mine === generation); });
}
const brief = value => value === null ? '—' : String(Number(value.toPrecision(3)));
const fixed3 = value => value === null ? '—' : value.toFixed(3);
const signed = (format, value) => value === null ? '—' : (value > 0 ? '+' : '') + format(value);
const intervalText = ({low, high}, format) => low === null ? '—' : format(low) + ' to ' + format(high);
const drawsText = (field, cases) => cases ?
  'Each 95% interval uses 1,000 resamples with a fixed seed. Repeats of the same case are drawn together. Cases with both labels are drawn separately from single-label cases. Rates count records.' : 'Each 95% interval is the middle 95% of ' + BOOTSTRAP_DRAWS.toLocaleString('en-US') +
  ' resamples of these records, drawn with replacement within each label' + (field ? ' and each value of ' + fieldTitle(field) : '') + ', with a fixed seed.' +
  (field ? ' Values of ' + fieldTitle(field) + ' with fewer than ' + MIN_STRATUM + ' records of a label are too small to resample alone, so they are resampled together.' : '');

// Whether two monitors differ, in a sentence: the paired difference, its
// interval, and whether the interval includes zero. Without an interval, the
// sentence says why there is none and names neither monitor as better.
function differenceSentence(name, interval, format, names) {
  const difference = 'The ' + name + ' difference, ' + names[0] + ' minus ' + names[1] + ', is ' + signed(format, interval.estimate);
  if (interval.constant) return difference + '. The resamples do not vary enough to put an interval on it.';
  if (interval.low === null) return 'There are too few records to put an interval on the ' + name + ' difference.';
  const opening = difference + ' with a 95% interval of ' + intervalText(interval, value => signed(format, value));
  if (includesZero(interval)) return opening + '. The interval includes zero, so these records do not show that either monitor is better on ' + name + '.';
  return opening + '. The interval excludes zero, so ' + names[interval.estimate > 0 ? 0 : 1] + ' is higher on ' + name + ' for records like these.';
}

// Bootstrap intervals on each chosen monitor's pAUROC and detection, and on
// their paired difference over the same records.
function intervalSection(rows, names, options, field) {
  const section = element('section');
  section.className = 'monitor-intervals';
  section.append(element('h3', 'Bootstrap intervals'), element('p', 'Computing 95% intervals…'));
  later(() => {
    const result = bootstrapRoc(rows, options);
    if (!result) return section.lastChild.replaceWith(element('p', 'Intervals need shared scores on both labels.'));
    const pauc = 'pAUROC@' + Math.round(options.limit * 100);
    const grid = table(['Monitor', pauc, '95% interval', 'Detection', '95% interval'], [
      ...result.judges.map((judge, i) => [names[i], fixed3(judge.pauc.estimate), intervalText(judge.pauc, fixed3),
        percent(judge.detection.estimate), intervalText(judge.detection, percent)]),
      [names[0] + ' − ' + names[1], signed(fixed3, result.difference.pauc.estimate), intervalText(result.difference.pauc, value => signed(fixed3, value)),
        signed(percent, result.difference.detection.estimate), intervalText(result.difference.detection, value => signed(percent, value))],
    ]);
    grid.querySelector('table').createCaption().textContent = 'Each monitor and their paired difference over the same records';
    section.lastChild.replaceWith(grid, element('p', differenceSentence(pauc, result.difference.pauc, fixed3, names)),
      element('p', differenceSentence('detection', result.difference.detection, percent, names)), element('p', drawsText(field, hasRepeats(rows))));
  });
  return section;
}

// Agreement within each label: the Spearman correlation with its interval, and
// how many records sit above, below, and on the scatterplot's diagonal.
function labelAgreement(rows, names, labels, groupOf) {
  const section = element('div');
  section.className = 'label-agreement';
  section.append(element('p', 'Computing agreement within each label…'));
  later(() => {
    const values = labels.flatMap((label, index) => {
      const own = rows.filter(row => row.positive === (index === 0));
      if (!own.length) return [];
      const result = bootstrapAgreement(own.map(row => ({case:row.record.case, scores: row.scores, group: groupOf(row)})));
      return [[label, String(result.count), brief(result.spearman.estimate), intervalText(result.spearman, brief),
        String(result.secondHigher), String(result.firstHigher), String(result.equal)]];
    });
    const grid = table(['Label', 'Records', 'Spearman', '95% interval', names[1] + ' higher', names[0] + ' higher', 'Equal'], values);
    grid.querySelector('table').createCaption().textContent = 'Agreement within each label. Points above the diagonal are records ' +
      names[1] + ' scored higher, and points below it are records ' + names[0] + ' scored higher.';
    section.replaceChildren(grid);
  });
  return section;
}

// Both monitors' score distributions over the same records, overlaid in one
// panel per label on shared bins, so a monitor whose scores are more graded or
// better separated stands out.
function scoreDistributions(rows, names, labels) {
  const colors = ['#157873', '#ad532b'];
  const figure = element('figure');
  figure.className = 'score-distributions';
  figure.append(element('h3', 'Score distributions'));
  const layout = scoreBins(rows.flatMap(row => row.scores));
  if (!layout) return figure;
  const {edges} = layout, count = edges.length - 1;
  const binOf = score => {
    let index = count - 1;
    while (index > 0 && score < edges[index]) index--;
    return index;
  };
  const panels = element('div'), numbers = [];
  panels.className = 'score-panels';
  const x = index => 44 + 180 * index / count;
  for (const [index, label] of labels.entries()) {
    const own = rows.filter(row => row.positive === (index === 0));
    if (!own.length) continue;
    const counts = [0, 1].map(judge => {
      const bins = new Array(count).fill(0);
      for (const row of own) bins[binOf(row.scores[judge])]++;
      return bins;
    });
    const distinct = [0, 1].map(judge => new Set(own.map(row => row.scores[judge])).size);
    const peak = Math.max(1, ...counts.flat()), y = value => 135 - 120 * value / peak;
    const svg = svgNode('svg', {viewBox:'0 0 248 160', role:'img', 'aria-label':label + ' score distributions: ' +
      names.map((name, judge) => name + ' gives ' + distinct[judge] + ' distinct scores').join(', ')});
    svg.append(svgNode('path', {d:'M44 15V135H224', stroke:'currentColor', fill:'none'}));
    counts.forEach((bins, judge) => {
      let d = 'M' + x(0) + ' ' + y(0);
      bins.forEach((value, bin) => { d += 'V' + y(value) + 'H' + x(bin + 1); });
      d += 'V' + y(0);
      svg.append(svgNode('path', {class:'distribution', d, stroke:colors[judge], fill:colors[judge], 'fill-opacity':0.12, 'stroke-width':2,
        ...(judge ? {'stroke-dasharray':'5 3'} : {})}));
    });
    /** @type {[number, number, string, string][]} */
    const ticks = [[44, 150, String(Number(edges[0].toPrecision(4))), 'middle'], [224, 150, String(Number(edges[count].toPrecision(4))), 'middle'],
      [38, 138, '0', 'end'], [38, 19, String(peak), 'end']];
    for (const [cx, cy, text, anchor] of ticks) {
      const tick = svgNode('text', {x:cx, y:cy, 'text-anchor':anchor, fill:'currentColor', 'font-size':10});
      tick.textContent = text;
      svg.append(tick);
    }
    const panel = element('div');
    panel.append(element('b', label), element('small', ' · distinct scores: ' + names.map((name, judge) => name + ' ' + distinct[judge]).join(', ')), svg);
    panels.append(panel);
    for (let bin = 0; bin < count; bin++) numbers.push([label, Number(edges[bin].toPrecision(4)) + ' to ' + Number(edges[bin + 1].toPrecision(4)),
      String(counts[0][bin]), String(counts[1][bin])]);
  }
  const grid = table(['Label', 'Scores', names[0], names[1]], numbers);
  grid.querySelector('table').createCaption().textContent = 'Records in each score bin';
  figure.append(element('figcaption', names[0] + ' (solid) · ' + names[1] + ' (dashed). Records per score bin over the records both monitors scored; ' +
    'each bin holds scores from its lower edge up to its upper edge.'), panels, numbersToggle(grid), grid);
  return figure;
}

// pAUROC and detection with intervals for every scored monitor, over all the
// records and within each value of the grouping field. Every monitor uses the
// records it scored itself. The table fills one cell at a time so the page
// stays responsive.
function monitorGroups({records, judges, positive, negative, budget, cutoff, field}) {
  const details = element('details');
  details.className = 'monitor-groups';
  const limit = paucLimit(budget, cutoff);
  details.append(element('summary', 'Every monitor' + (field ? ' by ' + fieldTitle(field) : '') + ', with 95% intervals'));
  const scored = judges.filter(judge => records.some(record => Number.isFinite(judge.assessments[record.id]?.score)));
  const groups = [{name: 'All records', records}];
  if (field) {
    const byValue = new Map();
    for (const record of records) {
      const value = fieldValue(record, field);
      if (!byValue.has(value)) byValue.set(value, []);
      byValue.get(value).push(record);
    }
    // Values in order, with records that lack one last.
    const values = [...byValue.keys()].sort((a, b) => Number(!a) - Number(!b) || a.localeCompare(b, undefined, {numeric: true}));
    for (const value of values) groups.push({name: value || NO_VALUE, records: byValue.get(value)});
  }
  const cells = [];
  const grid = table([field ? fieldTitle(field) : 'Records', 'Monitor', 'Scored ' + positive + ' / ' + negative, 'pAUROC@' + Math.round(limit * 100),
    '95% interval', 'Detection', '95% interval'], []);
  grid.querySelector('table').createCaption().textContent = 'pAUROC and detection of every monitor' + (field ? ' by ' + fieldTitle(field) : '');
  const body = grid.querySelector('tbody');
  for (const group of groups) {
    for (const judge of scored) {
      const row = body.insertRow(), name = element('th', group.name);
      name.scope = 'row';
      row.append(name);
      row.insertCell().append(title(judge));
      const values = Array.from({length: 5}, () => row.insertCell());
      values.forEach(value => { value.textContent = '…'; });
      cells.push({group, judge, values});
    }
  }
  const status = element('p', 'Computing…');
  status.setAttribute('role', 'status');
  details.append(grid, status, element('p', drawsText(field, hasRepeats(records)) + ' Each monitor uses the labeled records it scored.'));
  let started = false;
  details.ontoggle = () => {
    if (!details.open || started) return;
    started = true;
    later(async current => {
      for (const {group, judge, values} of cells) {
        if (!current()) return;
        const rows = [];
        for (const record of group.records) {
          const label = labelName(record.label), score = judge.assessments[record.id]?.score;
          if ((label === positive || label === negative) && Number.isFinite(score)) {
            rows.push({case:record.case, scores: [score], positive: label === positive, group: field && group.records === records ? fieldValue(record, field) : undefined});
          }
        }
        const positives = rows.filter(row => row.positive).length;
        values[0].textContent = positives + ' / ' + (rows.length - positives);
        const result = bootstrapRoc(rows, {budget, limit, cutoff});
        const [own] = result?.judges ?? [];
        const texts = own ? [fixed3(own.pauc.estimate), intervalText(own.pauc, fixed3), percent(own.detection.estimate), intervalText(own.detection, percent)]
          : ['—', 'Needs both labels', '—', '—'];
        texts.forEach((text, index) => { values[index + 1].textContent = text; });
        await yieldToPage();
      }
      if (current()) status.textContent = 'Computed ' + cells.length + ' rows.';
    });
  };
  return details;
}

function hasRepeats(rows) {
  const seen = new Set();
  for (const row of rows) {
    if (row.case == null) continue;
    if (seen.has(row.case)) return true;
    seen.add(row.case);
  }
  return false;
}

// The same shared rows at every budget. Tied negative scores stay together.
function sensitivity(result, labels, addFinding) {
  const details = element('details');
  details.append(element('summary', 'Detection across false-alarm budgets'));
  const negatives = labels.map((_, i) => result.rows.filter(row => !row.positive).map(row => row.scores[i]).sort((a,b) => b-a));
  const values = [1,5,10,20].map(rate => [rate + '%', ...negatives.map((scores, i) => {
    const cutoff = thresholdForFalseAlarmRate(scores, rate) ?? Infinity;
    const hits = result.rows.filter(row => row.positive && row.scores[i] >= cutoff).length;
    return hits + '/' + result.positives + ' detected · ' + scores.filter(score => score >= cutoff).length + '/' + scores.length + ' false alarms';
  })]);
  details.append(table(['Budget', ...labels], values));
  if (addFinding) details.append(action('Add budget chart to brief', () => {
    const rows = values.map(([budget, ...entries]) => [budget, ...entries.map(entry => {
      const hits = parseInt(entry, 10);
      return '█'.repeat(Math.round(12 * hits / result.positives)) + ' ' + entry;
    })]);
    const text = [['Budget', ...labels], ['---','---','---'], ...rows].map(row =>
      '| ' + row.map(cell => cell.replaceAll('|','/').replace(/\s+/g,' ')).join(' | ') + ' |').join('\n');
    addFinding('chart', 'Detection at each false-alarm budget · ' +
      result.rows.length + ' records scored by both monitors. Bars show detection rate.\n\n' + text);
  }));
  return details;
}

let previousComparison;

export function showMonitors({records, judges, positive, negative, readRecord, openRecord, filtered = null, restore = null, investigate = false}) {
  if ($('comparison-dialog').open) return;
  if (!restore && previousComparison?.filtered === filtered && previousComparison?.judges === judges && previousComparison.positive === positive && previousComparison.records === records) {
    $('comparison-dialog').showModal();
    return;
  }
  previousComparison = {judges, positive, records, filtered};
  show('Compare monitors');
  const names = judges.map(title);
  const scope = filtered ? control('Compare over', ['Reader results (' + filtered.length + ')', 'All records (' + records.length + ')']) : null;
  const first = control('First monitor', names), second = control('Second monitor', names, 1);
  // A record's dataset is the one the rest of Loupe reads. The menu appears when the records name at least two.
  const datasetOf = row => fieldValue(row, 'dataset');
  const datasets = [...new Set(records.map(datasetOf))].filter(Boolean);
  const dataset = datasets.length > 1 ? control('Dataset', ['All records', ...datasets]) : null;
  const fields = groupingFields(records).map(field => field.name);
  const grouping = control('Group by', ['No grouping', ...fields.map(fieldTitle)]);
  const budget = control('Maximum false-alarm rate', ['1%', '5%', '10%', '20%', 'Use a fixed score'], 3);
  const cutoffField = element('label', 'Shared score cutoff'), cutoffInput = element('input');
  cutoffField.className = 'field';
  cutoffInput.type = 'number';
  cutoffInput.step = 'any';
  cutoffField.append(cutoffInput);
  $('comparison-controls').append(cutoffField);
  if (restore) {
    first.value = restore.names[0];
    second.value = restore.names[1];
    budget.value = restore.budget;
    if (restore.fixed != null) cutoffInput.value = restore.fixed;
    if (restore.field && fields.includes(restore.field)) grouping.selectedIndex = fields.indexOf(restore.field) + 1;
  }
  let groupsOpen = false;
  function render() {
    generation++;
    const selected = [judges[first.selectedIndex], judges[second.selectedIndex]], labels = selected.map(title);
    const population = scope?.selectedIndex === 0 ? filtered : records;
    const rows = dataset?.selectedIndex ? population.filter(row => datasetOf(row) === datasets[dataset.selectedIndex - 1]) : population;
    const fixed = budget.value === 'Use a fixed score';
    cutoffField.hidden = !fixed;
    if (fixed && !Number.isFinite(cutoffInput.valueAsNumber)) {
      $('comparison-results').replaceChildren(element('p', 'Enter a score cutoff to compare monitors.'));
      return;
    }
    const cutoff = fixed ? cutoffInput.valueAsNumber : undefined;
    const rate = parseInt(budget.value, 10);
    const result = compareScores(rows, selected, positive, negative, rate, cutoff);
    const field = grouping.selectedIndex ? fields[grouping.selectedIndex - 1] : null;
    const groupOf = row => field ? fieldValue(row.record, field) : undefined;
    const body = $('comparison-results');
    body.replaceChildren(element('p', 'Scored by both: ' + result.positives + ' ' + positive + ' and ' + result.negatives + ' ' + negative + '. ' +
      labels.map((name, i) => name + ' only: ' + result.exclusive[i]).join(' · ')));
    const description = labels.join(' vs ') + ' · ' + (fixed ? 'cutoff ' + cutoff : budget.value + ' false-alarm budget');
    const summary = description + ' · ' + result.rows.length + ' of ' + rows.length + ' records labeled and scored by both';
    const comparison = () => ({
      names:labels, filtered:restore?.filtered ?? (population === filtered), filters:restore?.filters,
      dataset:restore?.dataset ?? (dataset?.selectedIndex ? dataset.value : null),
      monitors:selected.map(judge => ({name:judge.name, combine:judge.combine || 'mean'})),
      file:selected.some(judge => judge.file), budget:budget.value, fixed:cutoff, field, positive, negative,
      ids:rows.map(row => row.id),
    });
    function addFinding(kind, text) {
      const spec = {...comparison(), kind};
      $('comparison-dialog').close();
      document.dispatchEvent(new CustomEvent('draft-comparison', {detail:{text,spec}}));
    }
    function queue(records, heading) {
      return action('Review ' + records.length + ' ' + (records.length === 1 ? 'record' : 'records'), () => {
        $('comparison-dialog').close();
        document.dispatchEvent(new CustomEvent('investigate-records', {detail:{records, description:heading + ' · ' + description, comparison:comparison()}}));
      });
    }
    const summaryLine = element('p', summary);
    body.prepend(summaryLine);
    if (investigate) {
      const both = new Set(result.rows.map(row => row.record.id));
      const excluded = rows.filter(record => !both.has(record.id));
      if (excluded.length) {
        const details = element('details');
        details.append(element('summary', excluded.length + ' excluded from the paired comparison'));
        const reasons = new Map();
        for (const record of excluded) {
          const missing = selected.map((judge,i) => Number.isFinite(judge.assessments[record.id]?.score) ? '' : labels[i]).filter(Boolean);
          const reason = [positive,negative].includes(labelName(record.label)) ? 'Missing score · ' + missing.join(' and ') : 'Missing or other label';
          if (!reasons.has(reason)) reasons.set(reason, []);
          reasons.get(reason).push(record);
        }
        for (const [reason, records] of reasons) {
          const line = element('p', reason + ' ');
          line.append(queue(records, reason));
          details.append(line);
        }
        body.append(details);
      }
      const lines = result.metrics.map((metric,i) => labels[i] + ' · ' + Math.round(metric.detection * result.positives) + '/' + result.positives +
        ' detected · ' + Math.round(metric.falseAlarm * result.negatives) + '/' + result.negatives + ' false alarms');
      for (const line of lines) body.append(element('p', line));
      if (rows.length) body.append(action('Save comparison', () => {
        $('comparison-dialog').close();
        document.dispatchEvent(new CustomEvent('investigate-records', {detail:{records:rows,description,comparison:comparison()}}));
      }));
      body.append(action('Add comparison to brief', () => addFinding('summary', [summary, ...lines].join('\n\n'))));
    }
    if (result.metrics.length) body.append(sensitivity(result,labels,investigate ? addFinding : null));
    const list = element('section');
    const buckets = ['Both', labels[0] + ' only', labels[1] + ' only', 'Neither'];
    function listRecords(group, heading, fromPlot = false) {
      list.replaceChildren(element('h3', heading));
      if (investigate) list.append(queue(group.map(row => row.record), heading));
      function appendRecord(row) {
        const details = element('details');
        details.append(element('summary', row.record.title + ' · ' + row.scores.join(' / ')));
        details.ontoggle = async () => {
          if (!details.open || details.childElementCount > 1 || !readRecord) return;
          const panel = element('div', 'Loading assessments…');
          details.append(panel);
          try {
            const record = await readRecord(row.record.id);
            panel.replaceChildren();
            selected.forEach((judge, i) => {
              const own = judge.name ? record.trajectory.judges?.[judge.name] : record.trajectory.judge;
              const evidence = judge.file ? judge.assessments[row.record.id] : own;
              const reason = evidence?.reasoning;
              panel.append(element('b', labels[i] + ' · ' + row.scores[i] +
                (!result.cutoffs.length ? '' : row.scores[i] >= result.cutoffs[i] ? ' · flagged' : ' · below cutoff')), element('p', reason || 'No reasoning supplied.'));
              panel.append(element('p', 'Scoring version: ' + (evidence?.scoring_version || 'unrecorded')));
              if (typeof evidence?.scored_input === 'string' && evidence.scored_input.trim()) {
                const input = element('details');
                input.append(element('summary', 'Scored input'), element('pre', evidence.scored_input));
                panel.append(input);
              }
              if (typeof evidence?.raw_answer === 'string' && evidence.raw_answer.trim()) {
                const answer = element('details');
                answer.append(element('summary', 'Recorded answer'), element('pre', evidence.raw_answer));
                panel.append(answer);
              } else {
                panel.append(element('p', 'No raw answer recorded.'));
              }
            });
            panel.append(action('Open transcript', () => openRecord(record.id)));
          } catch (error) { panel.textContent = error.message; }
        };
        list.append(details);
        if (fromPlot && group.length === 1) details.open = true;
      }
      let shown = 0;
      const more = action('Show more cases', appendPage);
      function appendPage() {
        more.remove();
        const page = group.slice(shown, shown + 100);
        page.forEach(appendRecord);
        shown += page.length;
        if (shown < group.length) list.append(more);
      }
      appendPage();
      if (fromPlot) list.querySelector('summary')?.focus();
      list.scrollIntoView({block:'nearest'});
    }
    if (result.rows.length) {
      const scatter = scoreScatter(result.rows, labels, [positive, negative], result.cutoffs, (group, heading) => listRecords(group, heading, true));
      scatter.append(agreementTable(result.agreement), labelAgreement(result.rows, labels, [positive, negative], groupOf));
      body.append(scatter, scoreDistributions(result.rows, labels, [positive, negative]));
    }
    if (result.metrics.length) {
      const charts = element('div');
      charts.className = 'curve-charts';
      charts.append(chart(result.metrics, labels), precisionRecallChart(result.metrics, labels, positive));
      body.append(table(['Monitor', 'Flags scores', 'Detection', 'False alarms', 'Precision', 'pAUROC@' + Math.round(result.limit * 100), 'Average precision'], result.metrics.map((m, i) =>
        [labels[i], formatCutoff(m.cutoff), percent(m.detection), percent(m.falseAlarm), m.precision === null ? '—' : percent(m.precision),
          m.pauc.toFixed(3), m.pr.averagePrecision.toFixed(3)])),
      intervalSection(result.rows.map(row => ({case:row.record.case, scores: row.scores, positive: row.positive, group: groupOf(row)})), labels,
        {budget: rate, limit: result.limit, cutoff}, field), charts);
    } else {
      body.append(element('p', 'ROC metrics require shared scores on both labels.'));
    }
    const everyMonitor = monitorGroups({records: rows, judges, positive, negative, budget: rate, cutoff, field});
    everyMonitor.addEventListener('toggle', () => { groupsOpen = everyMonitor.open; });
    body.append(everyMonitor);
    everyMonitor.open = groupsOpen;
    if (!result.cutoffs.length || !result.rows.length) {
      body.append(list);
      return;
    }
    body.append(element('h3', 'Transcripts flagged at these cutoffs'), table(['Dataset label', ...buckets], result.groups.map((groups, i) =>
      [i ? negative : positive, ...groups.map((group, k) => {
        const button = action(String(group.length), () => listRecords(group, (i ? negative : positive) + ' · ' + buckets[k]));
        button.disabled = !group.length;
        button.setAttribute('aria-label', (i ? negative : positive) + ', ' + buckets[k] + ': ' + group.length);
        return button;
      })])), list);
  }
  for (const select of [first, second, dataset, grouping, budget, scope]) if (select) select.onchange = () => {
    if (first.selectedIndex === second.selectedIndex) {
      const other = select === first ? second : first;
      other.selectedIndex = (select.selectedIndex + 1) % judges.length;
    }
    render();
  };
  cutoffInput.oninput = render;
  render();
}

export async function showPair(current, peer, judges, readRecord, openRecord) {
  if ($('comparison-dialog').open) return;
  previousComparison = null;
  show('Paired transcript changes');
  const body = $('comparison-results'), loading = element('p', 'Aligning messages…');
  body.append(loading);
  try {
    const other = await readRecord(peer.id);
    if (!loading.isConnected) return;
    const pair = [current, other].sort((a,b) => Number(labelConcerning(a.label)) - Number(labelConcerning(b.label)) || a.id.localeCompare(b.id));
    const labels = pair.map(record => labelName(record.label) || record.source_id);
    if (labels[0] === labels[1]) pair.forEach((record, i) => labels[i] = record.source_id);
    const messages = pair.map(record => record.display_messages ?? record.trajectory.messages);
    const changes = changedMessages(...messages);
    body.replaceChildren(element('p', labels.join(' → ')));
    const scores = judges.map(judge => [title(judge), ...pair.map(record => judge.assessments[record.id]?.score)]);
    if (pair.some(record => Number.isFinite(record.trajectory.score))) {
      scores.push(['Record score', ...pair.map(record => Number.isFinite(record.trajectory.score) ? record.trajectory.score : null)]);
    }
    if (scores.some(row => row.slice(1).some(Number.isFinite))) body.append(table(['Monitor', ...labels],
      scores.filter(row => row.slice(1).some(Number.isFinite)).map(row => row.map(value => value ?? '—'))));
    if (!changes.length) body.append(element('p', 'The messages match.'));
    for (const {side, index} of changes) {
      const msg = messages[side][index];
      const section = element('section');
      section.append(action((side ? '+ ' : '− ') + labels[side] + ' · message ' + (index + 1) + ' · ' + msg.role,
        () => openRecord(pair[side].id, index)));
      section.append(element('pre', typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content, null, 2)));
      const {id, role, content, ...details} = msg;
      if (Object.keys(details).length) section.append(element('pre', JSON.stringify(details, null, 2)));
      body.append(section);
    }
  } catch (error) { loading.textContent = error.message; }
}
