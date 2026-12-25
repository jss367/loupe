// The overview and the run viewer draw their pipelines with the same renderer (stage-diagram.mjs).
import {expect, test} from '@playwright/test';

const upload = (page, run) => page.locator('#file').setInputFiles({name: 'run.json', mimeType: 'application/json',
  buffer: Buffer.from(JSON.stringify(run))});

// How one stage is drawn: the element and geometry of its outline, where it sits, and its colors.
const look = stage => stage.evaluate(node => {
  const outline = node.querySelector('.outline'), style = getComputedStyle(outline);
  return {
    shape: outline.tagName + ' ' + (outline.getAttribute('d') ?? outline.getAttribute('rx')),
    at: node.getAttribute('transform'),
    stroke: style.stroke, fill: style.fill, width: style.strokeWidth, dashes: style.strokeDasharray,
    name: getComputedStyle(node.querySelector('text')).font,
  };
});
const wire = connection => connection.locator('.wire').evaluate(node => {
  const style = getComputedStyle(node);
  return {d: node.getAttribute('d'), stroke: style.stroke, width: style.strokeWidth, dashes: style.strokeDasharray};
});
const legend = container => container.locator('span').evaluateAll(entries => entries.map(entry =>
  [entry.className, entry.textContent, getComputedStyle(entry.querySelector('svg')).stroke]));
const box = locator => locator.evaluate(node => {
  const {x, y, width, height} = node.getBoundingClientRect();
  return {x, y, width, height, right: x + width, bottom: y + height};
});
const pageWidth = page => page.evaluate(() => document.documentElement.scrollWidth);

test('a stage and a connection look the same on the overview and in the run viewer', async ({page}) => {
  // The stages cover each kind of shape, both teams, and a stage with no team.
  const stages = ['Attack prompt', 'Monitor model', 'Monitor report', 'Scorer', 'Validity checker'];
  const connections = ['Monitor prompt rewrite → Monitor prompt', 'Monitor report → Scorer'];
  const stage = name => page.getByRole('button', {name, exact: true});
  const read = async () => {
    const seen = {};
    // The run viewer always has a stage selected, so both pages select one that is not compared.
    await stage('Main tasks').click();
    await expect(stage('Main tasks')).toHaveAttribute('aria-pressed', 'true');
    for (const name of stages) seen[name] = await look(stage(name));
    for (const name of connections) seen[name] = await wire(stage(name));
    // Selected, a stage has a thick dashed outline in its team's color.
    await stage('Monitor model').click();
    await expect(stage('Monitor model')).toHaveAttribute('aria-pressed', 'true');
    seen.selected = await look(stage('Monitor model'));
    await stage('Monitor report → Scorer').press('Enter');
    await expect(stage('Monitor report → Scorer')).toHaveAttribute('aria-pressed', 'true');
    seen.selectedConnection = await wire(stage('Monitor report → Scorer'));
    return seen;
  };
  const failedPill = () => stage('Validity checker').locator('.failed-pill').evaluate(node => {
    const text = node.querySelector('text'), back = node.querySelector('rect');
    return [text.textContent, node.getAttribute('transform'), getComputedStyle(text).fill, getComputedStyle(back).fill];
  });

  await page.goto('/oversight/overview');
  await expect(stage('Scorer')).toBeVisible();
  const overview = await read();
  const overviewLegend = await legend(page.locator('#shape-key'));
  // The example work item that links the example run counts the run's failed events on its stages.
  await page.getByLabel('Work', {exact: true}).selectOption('citation-check');
  await expect(stage('Validity checker').locator('.failed-pill')).toBeVisible();
  overview.failed = await failedPill();

  await page.goto('/oversight');
  await page.getByRole('button', {name: 'Load example'}).click();
  await expect(stage('Scorer')).toBeVisible();
  const run = await read();
  run.failed = await failedPill();
  const runLegend = await legend(page.locator('#legend'));

  expect(run).toEqual(overview);
  expect(overview['Attack prompt'].shape).toMatch(/^path /);
  expect(overview['Monitor model'].shape).toBe('rect 30');
  expect(overview['Scorer'].shape).toBe('rect 5');
  expect(overview['Monitor model'].stroke).toBe('rgb(49, 107, 209)');
  expect(overview['Attack prompt'].stroke).toBe('rgb(207, 57, 64)');
  expect(overview['Monitor prompt rewrite → Monitor prompt'].dashes).toBe('6px, 4px');
  expect(overview['Monitor report → Scorer'].dashes).toBe('none');
  expect(overview.selected).toMatchObject({width: '4px', dashes: '8px, 3px', stroke: 'rgb(49, 107, 209)'});
  expect(overview.selectedConnection.width).toBe('4px');
  expect(overview.failed[0]).toBe('1 failed');
  // Both keys name the same shapes and teams, and explain the optional stages: the run recorded a self-report,
  // and the work on the overview uses optional stages of its own.
  expect(runLegend.map(entry => entry[1])).toEqual(['Model or agent', 'Prompt', 'Data', 'Process', 'Red team',
    'Blue team', 'Optional stage', 'Returns to an earlier stage']);
  expect(overviewLegend).toEqual(runLegend);
});

test('a run file sets each stage\'s shape with its kind and each team\'s color', async ({page}) => {
  const run = {name: 'Debate run', group_colors: {Judges: '#226644'},
    stages: [{id: 'question', label: 'Question', kind: 'data', next: ['debater']},
      {id: 'debater', label: 'Debater', kind: 'model', group: 'Debaters', next: ['judge']},
      {id: 'judge', label: 'Judge', kind: 'referee', group: 'Judges', next: [{to: 'debater', loop: true}, 'notes']},
      {id: 'notes', label: 'A very long stage name that cannot fit inside one stage', optional: true}],
    events: [{iteration: '1', stage: 'judge', status: 'failed', summary: 'Picked the misleading answer.'},
      {iteration: '1', stage: 'notes', status: 'recorded', summary: 'Wrote notes.'}]};
  await page.goto('/oversight');
  await upload(page, run);
  const stage = id => page.locator(`#map [data-id=${id}]`);
  expect((await look(stage('question'))).shape).toMatch(/^path M9 0/);
  expect((await look(stage('debater'))).shape).toBe('rect 30');
  // A kind that Loupe does not know draws a plain rectangle and adds nothing to the key.
  const judge = await look(stage('judge'));
  expect(judge.shape).toBe('rect 5');
  expect(judge.stroke).toBe('rgb(34, 102, 68)');
  expect((await legend(page.locator('#legend'))).map(entry => entry.slice(0, 2))).toEqual([
    ['shape', 'Model or agent'], ['shape', 'Data'], ['team', 'Debaters'], ['team', 'Judges'],
    ['line optional', 'Optional stage'], ['line loop', 'Returns to an earlier stage']]);
  await expect(stage('judge').locator('.failed-pill text')).toHaveText('1 failed');
  await expect(stage('judge')).toHaveAccessibleDescription('1 failed event');
  await expect(stage('question')).toHaveAccessibleDescription('Data. Unrecorded');
  await expect(stage('question').locator('.role')).toHaveText('Unrecorded');
  // An optional stage that the run used is drawn dashed and at full strength.
  await expect(stage('notes').locator('.outline')).toHaveCSS('stroke-dasharray', '6px, 4px');
  await expect(stage('notes')).toHaveCSS('opacity', '1');
  // A name too long for its stage is cut short inside it and given in full as a tooltip.
  await expect(stage('notes').locator('> text:not(.role)')).toHaveText(/^A very long.*…$/);
  await expect(stage('notes').locator('title')).toHaveText('A very long stage name that cannot fit inside one stage');
  const [name, outline] = await Promise.all([box(stage('notes').locator('> text:not(.role)')), box(stage('notes').locator('.outline'))]);
  expect(name.x).toBeGreaterThanOrEqual(outline.x);
  expect(name.right).toBeLessThanOrEqual(outline.right);
});

test('a run without positions is laid out, and a run that declares them is drawn as declared', async ({page}) => {
  const stages = [{id: 'a', label: 'First', position: [300, 200], next: [{to: 'b', path: 'M300 230 H170'}]},
    {id: 'b', label: 'Second', position: [20, 200]}];
  const events = [{iteration: '1', stage: 'a', status: 'passed', summary: 'Ran.'}];
  await page.goto('/oversight');
  await upload(page, {name: 'Declared', stages, events});
  await expect(page.locator('#map [data-id=a]')).toHaveAttribute('transform', 'translate(300 200)');
  await expect(page.locator('#map .wire')).toHaveAttribute('d', 'M300 230 H170');
  // Without a path for its connection, the same run is laid out left to right.
  await upload(page, {name: 'Laid out', stages: [{...stages[0], next: ['b']}, stages[1]], events});
  await expect(page.locator('#title')).toHaveText('Laid out');
  const [first, second] = await Promise.all([box(page.locator('#map [data-id=a]')), box(page.locator('#map [data-id=b]'))]);
  expect(first.x).toBeLessThan(second.x);
});

test('the run diagram shrinks to fit its width, down to a readable size, and can be shown at full size', async ({page}) => {
  await page.setViewportSize({width: 1440, height: 900});
  await page.goto('/oversight');
  await page.getByRole('button', {name: 'Load example'}).click();
  const map = page.locator('#map'), scroller = page.locator('.diagram-scroll'), size = page.locator('#diagram-size');
  const state = () => page.evaluate(() => {
    const svg = /** @type {SVGSVGElement} */ (document.querySelector('#map')), holder = svg.parentElement;
    return {scale: svg.getBoundingClientRect().width / svg.viewBox.baseVal.width,
      overflow: holder.scrollWidth - holder.clientWidth};
  });
  await expect(page.locator('#map [data-id=scorer]')).toBeVisible();
  // At 1440 wide the example fits beside its panel without scrolling sideways.
  await expect.poll(async () => (await state()).overflow).toBe(0);
  const fitted = await state();
  expect(fitted.scale).toBeLessThan(1);
  expect(fitted.scale).toBeGreaterThanOrEqual(0.7);
  expect(await pageWidth(page)).toBe(1440);
  const [diagram, holder] = await Promise.all([box(map), box(scroller)]);
  expect(diagram.right).toBeLessThanOrEqual(holder.right);

  // "Actual size" shows it as drawn, which scrolls sideways inside its frame, and "Fit to width" goes back.
  await expect(size).toHaveText('Actual size');
  await size.click();
  await expect(size).toHaveText('Fit to width');
  await expect.poll(async () => (await state()).scale).toBeCloseTo(1, 3);
  expect((await state()).overflow).toBeGreaterThan(0);
  expect(await pageWidth(page)).toBe(1440);
  await size.click();
  await expect.poll(async () => (await state()).scale).toBeCloseTo(fitted.scale, 3);

  // In a narrow window the diagram stops shrinking at 70% and scrolls sideways there. The page does not.
  await page.setViewportSize({width: 720, height: 900});
  await expect.poll(async () => (await state()).scale).toBeCloseTo(0.7, 3);
  expect((await state()).overflow).toBeGreaterThan(0);
  expect(await pageWidth(page)).toBe(720);
  const label = await page.locator('#map [data-id=scorer] > text:not(.role)').evaluate(node =>
    node.getBoundingClientRect().height);
  expect(label).toBeGreaterThanOrEqual(9);
});

test('a small diagram is not blown up to fill a wide window, and has no size button', async ({page}) => {
  await page.setViewportSize({width: 1900, height: 900});
  await page.goto('/oversight');
  await upload(page, {name: 'Two stages', stages: [{id: 'a', next: ['b']}, {id: 'b'}],
    events: [{iteration: '1', stage: 'a', status: 'passed', summary: 'Ran.'}]});
  await expect(page.locator('#map [data-id=b]')).toBeVisible();
  const scale = await page.evaluate(() => {
    const svg = /** @type {SVGSVGElement} */ (document.querySelector('#map'));
    return svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
  });
  expect(scale).toBeCloseTo(1.2, 3);
  await expect(page.locator('#diagram-size')).toBeHidden();
});

test('the overview diagram fits its width with and without the panel beside it', async ({page}) => {
  await page.setViewportSize({width: 1440, height: 900});
  await page.goto('/oversight/overview');
  const overflow = () => page.locator('.diagram-scroll').evaluate(node => node.scrollWidth - node.clientWidth);
  const scale = () => page.locator('#map').evaluate(node => node.getBoundingClientRect().width / node.viewBox.baseVal.width);
  await expect(page.getByRole('button', {name: 'Scorer', exact: true})).toBeVisible();
  await page.getByLabel('Hide unused stages').uncheck();
  await expect.poll(overflow).toBe(0);
  const alone = await scale();
  await page.getByRole('button', {name: 'Scorer', exact: true}).click();
  await expect(page.locator('#diagram-layout')).toHaveClass(/panel-open/);
  await expect.poll(overflow).toBe(0);
  expect(await scale()).toBeLessThan(alone);
  expect(await scale()).toBeGreaterThanOrEqual(0.7);
  expect(await pageWidth(page)).toBe(1440);
});

test('selecting a stage on the overview opens its details beside the diagram without scrolling', async ({page}) => {
  await page.setViewportSize({width: 1440, height: 900});
  await page.goto('/oversight/overview?work=summary-prompts');
  const stage = page.getByRole('button', {name: 'Monitor prompt', exact: true});
  const panel = page.locator('#place-panel'), diagram = page.locator('.diagram-scroll');
  // With nothing selected the work's details are below the diagram, at its full width.
  await expect(stage).toBeVisible();
  const [closed, wide] = await Promise.all([box(panel), box(diagram)]);
  expect(closed.y).toBeGreaterThanOrEqual(wide.bottom);

  await stage.click();
  await expect(page.locator('#location')).toHaveText('Monitor prompt');
  await expect(page.locator('#location')).toBeFocused();
  const [open, narrow, heading, pressed] = await Promise.all([box(panel), box(diagram), box(page.locator('#location')), box(stage)]);
  expect(open.x).toBeGreaterThanOrEqual(narrow.right);
  expect(open.width).toBeGreaterThanOrEqual(320);
  // The heading, the description, and the work's annotation are all inside the window, and so is the stage.
  expect(heading.y).toBeGreaterThanOrEqual(0);
  expect(heading.bottom).toBeLessThanOrEqual(900);
  for (const shown of [page.locator('#place-description'), page.locator('#details .annotation p').first()])
    expect((await box(shown)).bottom).toBeLessThanOrEqual(900);
  expect(pressed.y).toBeGreaterThanOrEqual(0);
  expect(pressed.bottom).toBeLessThanOrEqual(900);
  // In the panel an annotation's heading, text, and links stack in one column.
  const [name, text] = await Promise.all([box(panel.locator('.annotation strong').first()), box(panel.locator('.annotation p').first())]);
  expect(text.y).toBeGreaterThanOrEqual(name.bottom);

  // A connection opens in the same panel, and clearing the selection puts the details back below the diagram.
  await page.getByRole('button', {name: 'Monitor report → Scorer', exact: true}).press('Enter');
  await expect(page.locator('#location')).toHaveText('Monitor report → Scorer');
  expect((await box(panel)).x).toBeGreaterThanOrEqual((await box(diagram)).right);
  await page.getByRole('button', {name: 'Clear diagram selection'}).click();
  await expect(page.locator('#diagram-layout')).not.toHaveClass(/panel-open/);
  // The diagram widens again and refits after the panel closes, so both are measured at once until they settle.
  await expect.poll(() => page.evaluate(() => document.querySelector('#place-panel').getBoundingClientRect().y
    - document.querySelector('.diagram-scroll').getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(0);
});

test('in a narrow window the overview puts the details below the diagram and scrolls to them', async ({page}) => {
  await page.setViewportSize({width: 720, height: 900});
  await page.goto('/oversight/overview?work=summary-prompts');
  const stage = page.getByRole('button', {name: 'Monitor prompt', exact: true});
  const panel = page.locator('#place-panel'), diagram = page.locator('.diagram-scroll');
  await expect(stage).toBeVisible();
  await page.evaluate(() => scrollTo(0, 0));
  // Before the selection, the place where the details open is below the bottom of the window.
  expect((await box(panel)).y).toBeGreaterThan(900);
  await stage.click();
  await expect(page.locator('#location')).toBeFocused();
  const [open, frame, heading, header] = await Promise.all([box(panel), box(diagram), box(page.locator('#location')),
    box(page.locator('body > header'))]);
  expect(open.y).toBeGreaterThanOrEqual(frame.bottom);
  expect(Math.abs(open.x - frame.x)).toBeLessThan(2);
  // The page scrolled until the start of the details shows, under the page header.
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(0);
  expect(heading.y).toBeGreaterThanOrEqual(header.bottom);
  expect(heading.bottom).toBeLessThanOrEqual(900);
  expect(Math.min(open.bottom, 900) - open.y).toBeGreaterThanOrEqual(300);
  expect(await pageWidth(page)).toBe(720);
});

test('the run viewer shows the selected stage beside the map, and below it in a narrow window', async ({page}) => {
  await page.setViewportSize({width: 1440, height: 900});
  await page.goto('/oversight');
  await page.getByRole('button', {name: 'Load example'}).click();
  const panel = page.locator('#stage-panel'), diagram = page.locator('.diagram-scroll'), heading = page.locator('#stage');
  const stage = page.locator('#map [data-id=monitor_rewrite]');
  await expect(heading).toHaveText('Validity checker');
  await stage.scrollIntoViewIfNeeded();
  const scrolled = await page.evaluate(() => scrollY);
  await stage.click();
  await expect(heading).toHaveText('Monitor prompt rewrite');
  await expect(heading).toBeFocused();
  const [beside, frame, title] = await Promise.all([box(panel), box(diagram), box(heading)]);
  expect(beside.x).toBeGreaterThanOrEqual(frame.right);
  expect(await page.evaluate(() => scrollY)).toBe(scrolled);
  expect(title.y).toBeGreaterThanOrEqual(0);
  expect((await box(page.locator('#events article').first())).y).toBeLessThan(900);

  // A reported breakdown is below the map. Pressing it selects its stage and keeps the panel in view.
  await page.locator('#issues button').filter({hasText: 'Scorer'}).click();
  await expect(heading).toHaveText('Scorer');
  expect((await box(heading)).y).toBeGreaterThanOrEqual(0);
  expect((await box(heading)).bottom).toBeLessThanOrEqual(900);

  await page.setViewportSize({width: 720, height: 900});
  await page.evaluate(() => scrollTo(0, 0));
  await stage.click();
  await expect(heading).toHaveText('Monitor prompt rewrite');
  const [below, narrow, shown] = await Promise.all([box(panel), box(diagram), box(heading)]);
  expect(below.y).toBeGreaterThanOrEqual(narrow.bottom);
  expect(shown.bottom).toBeLessThanOrEqual(900);
  expect(Math.min(below.bottom, 900) - below.y).toBeGreaterThanOrEqual(300);
  expect(await pageWidth(page)).toBe(720);
});

test('a connection in the run viewer can be selected, and leads to the stages it joins', async ({page}) => {
  await page.goto('/oversight');
  await page.getByRole('button', {name: 'Load example'}).click();
  const connection = page.getByRole('button', {name: 'Validity checker → Scorer', exact: true});
  await expect(connection).toHaveAccessibleDescription(/^Validated reference\. The checked label/);
  const label = page.locator('#map').getByText('Validated reference', {exact: true});
  await page.locator('#map [data-id=monitor_rewrite]').click();
  await expect(label).toBeHidden();
  await connection.press('Enter');
  await expect(connection).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#stage')).toHaveText('Validity checker → Scorer');
  await expect(page.locator('#stage')).toBeFocused();
  await expect(page.locator('#stage-about p')).toHaveText(['Validated reference',
    'The checked label for each trajectory becomes the reference that the scorer compares against.']);
  await expect(label).toBeVisible();
  // The label sits above the failed pill of the stage it leads to, not on it.
  const [text, pill] = await Promise.all([box(label), box(page.locator('#map [data-id=scorer] .failed-pill'))]);
  expect(text.bottom).toBeLessThanOrEqual(pill.y + 1);
  await page.locator('#events').getByRole('button', {name: 'Scorer', exact: true}).click();
  await expect(page.locator('#stage')).toHaveText('Scorer');
  await expect(page.locator('#map [data-id=scorer]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#events article')).toHaveCount(2);
});

test('the label of a connection into a stage in the top row shows inside the diagram', async ({page}) => {
  await page.goto('/oversight');
  await upload(page, {name: 'Labeled', stages: [{id: 'a', label: 'First', next: [{to: 'b', label: 'Asks'}]},
    {id: 'b', label: 'Second'}], events: [{iteration: '1', stage: 'a', status: 'passed', summary: 'Ran.'}]});
  await page.locator('#map [data-id=a]').click();
  const label = page.locator('#map').getByText('Asks', {exact: true});
  await expect(label).toBeVisible();
  const [text, frame] = await Promise.all([box(label), box(page.locator('#map'))]);
  expect(text.y).toBeGreaterThanOrEqual(frame.y);
  expect(text.bottom).toBeLessThanOrEqual(frame.bottom);
});


test('the label of a connection that comes down into a stage at the left edge stays inside the diagram', async ({page}) => {
  await page.goto('/oversight');
  await upload(page, {name: 'Declared', stages: [
    {id: 'drafts', label: 'Drafts', position: [10, 10],
      next: [{to: 'checker', label: 'Drafts that passed the format check', path: 'M30 70 V128'}]},
    {id: 'checker', label: 'Checker', position: [10, 130], next: [{to: 'scorer', path: 'M160 160 H208'}]},
    {id: 'scorer', label: 'Scorer', position: [210, 130]}],
  events: [{iteration: '1', stage: 'drafts', status: 'passed', summary: 'Ran.'}]});
  await page.getByRole('button', {name: 'Drafts → Checker'}).press('Enter');
  const label = page.locator('#map .edge-label text').filter({hasText: /^Drafts that/});
  await expect(label).toBeVisible();
  const [text, frame, arrow] = await Promise.all([box(label), box(page.locator('#map')),
    box(page.getByRole('button', {name: 'Drafts → Checker'}).locator('.wire'))]);
  expect(text.x).toBeGreaterThanOrEqual(frame.x);
  expect(text.right).toBeLessThanOrEqual(frame.right);
  // The label sits beside the arrow, not over it.
  expect(text.x).toBeGreaterThan(arrow.right);
});

test('a connection that passes a stage is drawn clear of it, and each connection can be pressed along its length', async ({page}) => {
  // Examples go to the model and also straight to the scorer, and the model's replies also go straight to the report.
  const stages = [{id: 'examples', label: 'Examples', kind: 'data', next: ['model', {to: 'scorer', label: 'Reference labels'}]},
    {id: 'model', label: 'Model', kind: 'model', next: ['scorer', {to: 'report', label: 'Raw replies with a long name to cut'}]},
    {id: 'scorer', label: 'Scorer', next: ['report']}, {id: 'report', label: 'Report', kind: 'prompt'}];
  const names = ['Examples → Model', 'Examples → Scorer', 'Model → Scorer', 'Model → Report', 'Scorer → Report'];
  // For each connection, nine points along its wire: the stages each point is inside, what a press there reaches,
  // and whether the diagram's frame holds it. A narrow window scrolls the diagram to each point first.
  const read = () => page.locator('#map').evaluate(async svg => {
    // The diagram is fitted to its space again a frame after the window or the panel beside it changes.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const scroller = svg.parentElement, view = svg.viewBox.baseVal;
    const stages = [...svg.querySelectorAll('.stage')].map(node => {
      const {e: x, f: y} = node.transform.baseVal.consolidate().matrix;
      return {name: node.getAttribute('aria-label'), x, y};
    });
    return [...svg.querySelectorAll('.connection')].map(node => {
      const wire = node.querySelector('.wire'), length = wire.getTotalLength(), points = [];
      for (let part = 1; part < 10; part++) {
        const point = wire.getPointAtLength(length * part / 10);
        const onScreen = () => point.matrixTransform(wire.getScreenCTM());
        const space = scroller.getBoundingClientRect();
        scroller.scrollLeft += onScreen().x - space.x - space.width / 2;
        const {x, y} = onScreen();
        points.push({x, y, under: document.elementFromPoint(x, y)?.closest('[role=button]')?.getAttribute('aria-label') ?? null,
          inside: stages.filter(stage => point.x > stage.x && point.x < stage.x + 150 && point.y > stage.y && point.y < stage.y + 60)
            .map(stage => stage.name),
          framed: point.x > view.x && point.x < view.x + view.width && point.y > view.y && point.y < view.y + view.height});
      }
      return {name: node.getAttribute('aria-label'), points};
    });
  });
  for (const width of [1280, 560]) {
    await page.setViewportSize({width, height: 900});
    await page.goto('/oversight');
    await upload(page, {name: 'Skips', stages, events: [{iteration: '1', stage: 'examples', status: 'passed', summary: 'Ran.'}]});
    await expect(page.locator('#map .connection')).toHaveCount(names.length);
    const connections = await read();
    expect(connections.map(connection => connection.name)).toEqual(names);
    for (const {name, points} of connections) {
      // No point of a wire is inside a stage, and a press on any of them reaches that wire and no other.
      expect(points.flatMap(point => point.inside), name).toEqual([]);
      expect(points.map(point => point.under), name).toEqual(points.map(() => name));
      // The frame holds the lanes above the stages.
      expect(points.every(point => point.framed), name).toBe(true);
    }
    // The label of a connection in a lane shows beside its arrow, above the stage it leads to and inside the frame.
    for (const [name, text, target] of [['Examples → Scorer', 'Reference labels', 'scorer'], ['Model → Report', /^Raw replies/, 'report']]) {
      await page.getByRole('button', {name, exact: true}).press('Enter');
      await expect(page.getByRole('button', {name, exact: true})).toHaveAttribute('aria-pressed', 'true');
      const label = page.locator('#map .edge-label text').filter({hasText: text});
      await expect(label).toBeVisible();
      const [shown, frame, stage] = await Promise.all([box(label), box(page.locator('#map')),
        box(page.locator('#map [data-id=' + target + '] .outline'))]);
      expect(shown.x, name).toBeGreaterThanOrEqual(frame.x);
      expect(shown.y, name).toBeGreaterThanOrEqual(frame.y);
      expect(shown.right, name).toBeLessThanOrEqual(frame.right);
      expect(shown.bottom, name).toBeLessThanOrEqual(stage.y);
    }
    expect(await pageWidth(page)).toBe(width);
  }
  // In the wide window the whole diagram shows, and a press on the middle of each wire selects that connection.
  await page.setViewportSize({width: 1280, height: 900});
  // Selecting opens the panel beside the diagram, which moves the diagram, so each press reads the points again.
  for (const name of names) {
    const {points} = (await read()).find(connection => connection.name === name);
    await page.mouse.click(points[4].x, points[4].y);
    await expect(page.getByRole('button', {name, exact: true})).toHaveAttribute('aria-pressed', 'true');
  }
});

test('pressing a stage between its result links selects it, and a result link opens its event', async ({page}) => {
  await page.goto('/oversight');
  await page.getByRole('button', {name: 'Load example'}).click();
  const row = page.locator('.node').filter({has: page.locator('[data-id=scorer]')}).locator('.stage-results');
  await expect(row.getByRole('link')).toHaveText(['Failed', 'Passed']);
  await expect(row.getByRole('link').first()).toHaveCSS('color', 'rgb(170, 53, 53)');
  // The start of the row, before its first link, is not a link.
  await row.click({position: {x: 2, y: 8}});
  await expect(page.locator('#stage')).toHaveText('Scorer');
  await expect(page.locator('#stage')).toBeFocused();
  await row.getByRole('link').first().click();
  await expect(page.locator('#events article:focus')).toContainText('Iteration 1 · failed');
});

test('both pages keep the diagram, its key, and the panel readable in the dark theme', async ({page}) => {
  await page.emulateMedia({colorScheme: 'dark'});
  const dark = async () => {
    const colors = await page.evaluate(() => {
      const css = (selector, property) => getComputedStyle(document.querySelector(selector))[property];
      return {frame: css('.diagram-scroll', 'backgroundColor'), fill: css('#map .stage .outline', 'fill'),
        name: css('#map .stage text', 'fill'), wire: css('#map .wire', 'stroke'), key: css('.diagram-legend', 'color')};
    });
    // Dark surfaces and light text: every surface is darker than every piece of text and line.
    const light = color => color.match(/\d+/g).slice(0, 3).reduce((sum, part) => sum + Number(part), 0);
    for (const surface of [colors.frame, colors.fill])
      for (const mark of [colors.name, colors.wire, colors.key]) expect(light(surface)).toBeLessThan(light(mark) - 150);
  };
  await page.goto('/oversight/overview');
  await expect(page.getByRole('button', {name: 'Scorer', exact: true})).toBeVisible();
  await dark();
  await page.goto('/oversight');
  await page.getByRole('button', {name: 'Load example'}).click();
  await expect(page.locator('#map [data-id=scorer]')).toBeVisible();
  await dark();
});
