import {readFileSync} from 'node:fs';
import {expect, test} from '@playwright/test';

test('navigate from a reference connection to work and its stages without moving the map', async ({page}) => {
  const work = JSON.parse(readFileSync(new URL('../examples/oversight-work.json', import.meta.url)));
  work.push({id:'summary-scoring', title:'Summary scoring comparison', annotations:[]});
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview');
  const header = page.locator('header #overview-work');
  await expect(header).toHaveText('Viewing in Oversight · All work');
  const stage = page.getByRole('button', {name:'Monitor prompt', exact:true});
  const border = stage.locator('.outline');
  await expect(border).toHaveCSS('stroke', 'rgb(49, 107, 209)');
  const position = await stage.getAttribute('transform');
  const connection = page.getByRole('button', {name:'Monitor report → Scorer', exact:true});
  await connection.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#location')).toHaveText('Monitor report → Scorer');
  await page.getByRole('button', {name:'Meeting summary prompt comparison'}).click();
  await expect(page).toHaveURL(/work=summary-prompts/);
  await expect(header).toHaveText('Viewing in Oversight · Meeting summary prompt comparison');
  await expect(stage).toHaveClass(/match/);
  await expect(border).toHaveCSS('stroke', 'rgb(49, 107, 209)');
  await expect(border).toHaveCSS('stroke-width', '4px');
  await expect(stage.locator('.role')).toHaveText('Blue team · changed');
  await expect(page.getByRole('button', {name:'Attack prompt', exact:true}).locator('.outline')).toHaveCSS('stroke', 'rgb(207, 57, 64)');
  await expect(connection).toHaveClass(/match/);
  await expect(stage).toHaveAttribute('transform', position);
  await page.reload();
  await expect(page.getByLabel('Work', {exact:true})).toHaveValue('summary-prompts');
  await expect(header).toHaveText('Viewing in Oversight · Meeting summary prompt comparison');
  const picker = page.getByLabel('Work', {exact:true});
  await picker.selectOption('summary-scoring');
  await expect(header).toHaveText('Viewing in Oversight · Summary scoring comparison');
  await picker.selectOption('');
  await expect(header).toHaveText('Viewing in Oversight · All work');
  await page.getByRole('link', {name:'Inspect a run'}).click();
  await expect(page.getByRole('link', {name:'Overview', exact:true})).toHaveAttribute('href','/oversight/overview');
});

test('clear a diagram selection while keeping the current work filter', async ({page}) => {
  await page.route('**/oversight-work.json', route => route.fulfill({path:'examples/oversight-work.json'}));
  await page.goto('/oversight/overview');
  const stage = page.getByRole('button', {name:'Attack prompt', exact:true});
  const clear = page.getByRole('button', {name:'Clear diagram selection'});
  await expect(stage).toBeVisible();
  const originalDetails = await page.locator('#details').innerText();
  await stage.click();
  await expect(stage).toHaveAttribute('aria-pressed', 'true');
  await clear.click();
  await expect(stage).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#location')).toHaveText('Related work');
  await expect(page.locator('#details')).toHaveText(originalDetails, {useInnerText:true});
  await expect(clear).toBeHidden();

  await page.getByLabel('Work', {exact:true}).selectOption('summary-prompts');
  const edge = page.getByRole('button', {name:'Monitor report → Scorer', exact:true});
  await edge.press('Enter');
  await expect(edge).toHaveAttribute('aria-pressed', 'true');
  await edge.press('Enter');
  await expect(edge).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#location')).toHaveText('Meeting summary prompt comparison');
  await expect(page).toHaveURL(/work=summary-prompts/);
});

test('simulate paired task counts, a retry and one selected rewrite', async ({page}) => {
  await page.goto('/oversight/overview');
  await page.getByText('Simulate task flow').click();
  const step = page.getByRole('button', {name:'Forward', exact:true});
  const counts = page.locator('.flow-token text');
  await step.click();
  await expect(counts).toHaveText(['100','10']);
  await step.click();
  await expect(counts).toHaveText(['1,000']);
  const back = page.getByRole('button', {name:'Backward', exact:true});
  await back.click();
  await expect(counts).toHaveText(['100','10']);
  await expect(back).toBeDisabled();
  await step.click();
  await expect(counts).toHaveText(['1,000']);
  await page.getByRole('spinbutton', {name:'Main tasks'}).fill('3');
  await expect(counts).toHaveCount(0);
  await page.getByLabel('Update this round').selectOption('monitor_rewrite');
  await step.click();
  await step.click();
  await expect(counts).toHaveText(['30']);
  while (await step.isEnabled()) await step.click();
  await expect(page.locator('#flow-status')).toContainText('Monitor prompt rewrite → Monitor prompt (1)');
  await page.getByRole('button', {name:'Replay'}).click();
  await page.getByRole('button', {name:'Pause'}).click();
  await expect(counts).toHaveText(['3','10']);
  await page.getByRole('button', {name:'Reset',exact:true}).click();
  await expect(counts).toHaveCount(0);
});

test('Forward animates one step and then pauses', async ({page}) => {
  await page.goto('/oversight/overview?flow=1');
  const step = page.getByRole('button', {name:'Forward', exact:true});
  const token = page.locator('.flow-token g').first();
  await step.click();
  await step.click();
  const start = await token.getAttribute('transform');
  await expect(token).not.toHaveAttribute('transform', start);
  await expect(page.locator('#flow-status')).toContainText('2/');
  // The step runs 1.8 seconds at 1×; wait past it to show playback stopped on this step.
  await page.waitForTimeout(2500);
  await expect(page.locator('#flow-status')).toContainText('2/');
  await expect(page.getByRole('button', {name:'Play', exact:true})).toBeVisible();
  const rest = await token.getAttribute('transform');
  await page.waitForTimeout(200);
  await expect(token).toHaveAttribute('transform', rest);
  await page.getByRole('button', {name:'Play', exact:true}).click();
  await expect(page.locator('#flow-status')).toContainText('3/');
});

for (const [update, prompt, revision, result] of [
  ['monitor_rewrite', 'Monitor prompt', 'M2', 'Found (1/1)'],
  ['attack_rewrite', 'Attack prompt', 'A2', 'Missed (0/1)'],
]) {
  test('run a second round after ' + update, async ({page}) => {
    await page.goto('/oversight/overview?flow=1');
    await page.getByLabel('Update this round').selectOption(update);
    const step = page.getByRole('button', {name:'Forward', exact:true});
    const next = page.getByRole('button', {name:'Run next round'});
    while (await step.isEnabled()) await step.click();
    await next.click();
    await page.getByRole('button', {name:'Pause'}).click();
    await expect(page.locator('#flow-prompt')).toContainText(prompt + ' · ' + revision);
    await expect(page.locator('#flow-score')).not.toContainText('Round 2');
    const transfers = [];
    while (await step.isEnabled()) {
      await step.click();
      transfers.push(await page.locator('#flow-status').innerText());
    }
    expect(transfers.some(text => text.includes(prompt + ' (' + revision + ') →'))).toBe(true);
    await expect(page.locator('#flow-score')).toContainText('Round 1: Missed (0/1) · Round 2: ' + result);
    await expect(next).toBeHidden();
    await page.getByRole('button', {name:'Backward', exact:true}).click();
    await expect(page.locator('#flow-score')).not.toContainText('Round 2');
    await step.click();
    await expect(page.locator('#flow-score')).toContainText('Round 2: ' + result);
    await page.getByRole('button', {name:'Reset', exact:true}).click();
    await expect(page.locator('#flow-prompt')).toBeHidden();
    await expect(page.locator('#flow-score')).toBeEmpty();
  });
}

test('work uses recorded counts and clears playback when the next item lacks counts', async ({page}) => {
  const work = [
    {id:'verified', title:'Verified work', annotations:[], recorded_flow:{
      url:'https://example.org/audit', steps:[{label:'Drafts written', transfers:[
        {source:'trajectory_model', target:'trajectory', count:17}]}]}},
    {id:'unknown', title:'Unknown counts', annotations:[]}
  ];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=verified');
  await expect(page.locator('.flow-token text')).toHaveText('17');
  await expect(page.getByRole('spinbutton')).toHaveCount(0);
  await expect(page.getByRole('link', {name:'View recorded counts'})).toHaveAttribute('href','https://example.org/audit');
  await page.getByRole('button', {name:'Play',exact:true}).click();
  await page.locator('#work').selectOption('unknown');
  await expect(page.locator('#flow-description')).toContainText('No recorded flow counts');
  await expect(page.locator('.flow-token text')).toHaveCount(0);
  await expect(page.getByRole('button', {name:'Play',exact:true})).toHaveCount(0);
});

test('recorded steps play runs side by side and list each lane\'s latest mark in a table', async ({page}) => {
  const move = (count, lane) => ({source:'monitor_prompt', target:'monitor_model', count, lane});
  const work = [{id:'two-runs', title:'Two runs', annotations:[], recorded_flow:{url:'https://example.org/runs', steps:[
    {label:'Start', transfers:[move(8, 'Run A'), move(8, 'Run B')],
      marks:[{stage:'monitor_prompt', lane:'Run A', text:'best 0.50'}, {stage:'monitor_prompt', lane:'Run B', text:'best 0.40'}]},
    {label:'Round 1', transfers:[move(2, 'Run A')], marks:[{stage:'monitor_prompt', lane:'Run A', text:'best 0.60'}]},
    {label:'Round 2', transfers:[], marks:[{stage:'scorer', text:'all runs done'}]},
  ]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=two-runs');
  await expect(page.locator('#flow-lanes span')).toHaveText(['Run A', 'Run B']);
  const tokens = page.locator('.flow-token g.lane');
  await expect(tokens).toHaveCount(2);
  const [first, second] = await tokens.evaluateAll(nodes => nodes.map(n => n.getAttribute('transform')));
  expect(first).not.toEqual(second);
  // With several lanes, marks go in a table under the controls instead of stacking on the diagram.
  const table = page.getByRole('table', {name:'Notes by lane and stage'});
  const rows = () => table.locator('tbody tr').evaluateAll(trs => trs.map(tr => [...tr.cells].map(c => c.textContent)));
  await expect(page.locator('.flow-marks text')).toHaveCount(0);
  await expect(table.locator('thead th')).toHaveText(['Lane', 'Monitor prompt', 'Scorer']);
  // The table sits below the diagram, so nothing comes between the replay controls and the diagram.
  const [diagram, listed] = await Promise.all([page.locator('#map').boundingBox(), table.boundingBox()]);
  expect(listed.y).toBeGreaterThanOrEqual(diagram.y + diagram.height);
  expect(await rows()).toEqual([['All lanes', '', ''], ['Run A', 'best 0.50', ''], ['Run B', 'best 0.40', '']]);
  await expect(table.locator('td.current')).toHaveText(['best 0.50', 'best 0.40']);
  await expect(page.locator('#flow-status')).toContainText('Run A: Monitor prompt → Monitor model (8)');
  const slider = page.getByRole('slider', {name:'Frame'});
  await slider.fill('3');
  await expect(page.locator('#flow-status')).toHaveText('No counts on frame 3 of 3.');
  await expect.poll(rows).toEqual([['All lanes', '', 'all runs done'], ['Run A', 'best 0.60', ''], ['Run B', 'best 0.40', '']]);
  await expect(table.locator('td.current')).toHaveText(['all runs done']);
  await expect(page.getByRole('button', {name:'Replay'})).toBeVisible();
  await page.getByLabel('Speed').selectOption('16');
  await page.getByRole('button', {name:'Reset', exact:true}).click();
  await expect(table).toBeHidden();
  await expect(page.getByLabel('Speed')).toHaveValue('16');
});

test('lanes sit side by side on a vertical connection and under the stage where they end, not over stage labels', async ({page}) => {
  const move = (source, target, lane) => ({source, target, count:24, lane});
  const work = [{id:'lanes', title:'Lanes', annotations:[{stage:'fault_finder', role:'used', summary:'Lists faults.'}],
    recorded_flow:{url:'https://example.org/runs', steps:[
      {label:'Down', transfers:[move('trajectory', 'fault_finder', 'Run A'), move('trajectory', 'fault_finder', 'Run B')]},
      {label:'Across', transfers:[move('monitor_model', 'monitor_report', 'Run A'), move('monitor_model', 'monitor_report', 'Run B')]},
      {label:'End', transfers:[{source:'scorer', count:3, lane:'Run A'}, {source:'scorer', count:4, lane:'Run B'}]},
    ]}}];
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=lanes');
  const places = () => page.locator('.flow-token g.lane').evaluateAll(nodes => nodes.map(n => {
    const box = n.getBoundingClientRect();
    return {x:box.x, y:box.y, width:box.width, height:box.height};
  }));
  await expect(page.locator('.flow-token g.lane')).toHaveCount(2);
  const [a, b] = await places();
  expect(Math.abs(a.y - b.y)).toBeLessThan(1);
  expect(Math.abs(a.x - b.x)).toBeGreaterThanOrEqual(a.width);
  await page.getByRole('slider', {name:'Frame'}).fill('2');
  await expect(page.locator('#flow-status')).toContainText('Counts on frame 2 of 3:');
  const [c, d] = await places();
  expect(Math.abs(c.x - d.x)).toBeLessThan(1);
  expect(Math.abs(c.y - d.y)).toBeGreaterThanOrEqual(c.height);
  // Counts that end at a stage sit in a row just under it.
  await page.getByRole('slider', {name:'Frame'}).fill('3');
  await expect(page.locator('#flow-status')).toContainText('Counts on frame 3 of 3:');
  const [e, f] = await places();
  const stage = await page.getByRole('button', {name:'Scorer', exact:true}).locator('rect').first().boundingBox();
  expect(Math.abs(e.y - f.y)).toBeLessThan(1);
  expect(Math.abs(e.x - f.x)).toBeGreaterThanOrEqual(e.width);
  expect(e.y).toBeGreaterThanOrEqual(stage.y + stage.height - 1);
});


// Whether two boxes from getBoundingClientRect overlap.
const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const boxes = locator => locator.evaluateAll(nodes => nodes.map(node => {
  const {x, y, width, height} = node.getBoundingClientRect();
  return {x, y, width, height};
}));

test('counts in one place without lanes keep apart, and a stage\'s marks sit under the counts that end there', async ({page}) => {
  const work = [{id:'apart', title:'Apart', annotations:[], recorded_flow:{url:'https://example.org/runs', steps:[
    {label:'Same wire', transfers:[{source:'monitor_model', target:'monitor_report', count:40, unit:'pairs'},
      {source:'monitor_model', target:'monitor_report', count:80, unit:'transcripts'}]},
    {label:'Ends', transfers:[{source:'scorer', count:12, unit:'caught'}, {source:'scorer', count:3, unit:'missed'}],
      marks:[{stage:'scorer', text:'recall 0.80'}]},
    {label:'One end', transfers:[{source:'scorer', count:12, unit:'caught'}]},
  ]}}];
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=apart');
  const badges = page.locator('.flow-token > g:not(.flow-tag)');
  await expect(badges).toHaveText(['40', '80']);
  const [a, b] = await boxes(badges);
  expect(overlaps(a, b)).toBe(false);

  await page.getByRole('slider', {name:'Frame'}).fill('2');
  await expect(badges).toHaveText(['12', '3']);
  const marks = page.locator('.flow-marks text');
  await expect(marks).toHaveText(['recall 0.80']);
  const [twelve, three] = await boxes(badges), placed = await boxes(marks);
  const name = await page.getByRole('button', {name:'Scorer', exact:true}).locator('text').first().boundingBox();
  expect(overlaps(twelve, three)).toBe(false);
  for (const badge of [twelve, three]) {
    expect(overlaps(badge, name)).toBe(false);
    for (const mark of placed) expect(overlaps(badge, mark)).toBe(false);
  }

  // A shared unit's tag sits under a lone count, and the mark from the earlier frame sits under the tag.
  await page.getByRole('slider', {name:'Frame'}).fill('3');
  await expect(page.locator('.flow-token > g.flow-tag')).toHaveText('caught');
  const [tag] = await boxes(page.locator('.flow-token > g.flow-tag')), [count] = await boxes(badges);
  const [recall] = await boxes(marks);
  expect(overlaps(count, tag)).toBe(false);
  for (const box of [count, tag]) expect(overlaps(box, recall)).toBe(false);
});

test('a lane stays on one side of its connection around corners', async ({page}) => {
  const work = [{id:'corners', title:'Corners', annotations:[], recorded_flow:{url:'https://example.org/runs', steps:[
    {label:'Draft', transfers:['Run A', 'Run B', 'Run C'].map(lane => ({source:'trajectory_model', target:'trajectory', count:24, lane}))},
  ]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=corners');
  await expect(page.locator('.flow-token g.lane')).toHaveCount(3);
  // The middle lane rides the wire, which runs right, down, then right, so the first lane's offset from it gives its side.
  const offsets = await page.evaluate(() => new Promise(resolve => {
    const seen = [], play = document.getElementById('flow-play');
    const sample = () => {
      const [first, middle] = [...document.querySelectorAll('.flow-token g.lane')]
        .map(node => node.getAttribute('transform').match(/-?[\d.]+/g).map(Number));
      seen.push([first[0] - middle[0], first[1] - middle[1]]);
      if (play.textContent === 'Replay') resolve(seen); else requestAnimationFrame(sample);
    };
    play.click();
    sample();
  }));
  expect(offsets.some(([x, y]) => Math.abs(x) < 1 && Math.abs(y) > 1)).toBe(true);
  expect(offsets.some(([x, y]) => Math.abs(x) > 1 && Math.abs(y) < 1)).toBe(true);
  expect(new Set(offsets.map(([x, y]) => Math.sign(y - x))).size).toBe(1);
});

test('lane counts of different widths keep apart and stay inside the diagram', async ({page}) => {
  const counts = [[1, 'Run A'], [123456789, 'Run B'], [2, 'Run C']];
  const step = (label, source, target) => ({label, transfers:counts.map(([count, lane]) => ({source, target, count, lane}))});
  const work = [{id:'widths', title:'Widths', annotations:[], recorded_flow:{url:'https://example.org/runs', steps:[
    step('Down', 'trajectory', 'fault_finder'), step('Left end', 'main_tasks'), step('Right end', 'orchestrator')]}}];
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=widths');
  const map = page.locator('#map'), slider = page.getByRole('slider', {name:'Frame'});
  await expect(page.locator('.flow-token g.lane')).toHaveCount(3);
  const viewBox = await map.getAttribute('viewBox');
  for (const [frame, label] of [['1', 'Down'], ['2', 'Left end'], ['3', 'Right end']]) {
    await slider.fill(frame);
    await expect(page.locator('#flow-frame .current strong')).toHaveText(label);
    await expect(page.locator('#flow-position-name')).toHaveText('Frame ' + frame + ' of 3');
    const places = await page.locator('.flow-token g.lane').evaluateAll(nodes => nodes.map(n => {
      const box = n.getBoundingClientRect();
      return {left:box.left, right:box.right};
    }));
    expect(places[0].right).toBeLessThanOrEqual(places[1].left);
    expect(places[1].right).toBeLessThanOrEqual(places[2].left);
    const edges = await map.evaluate(node => {
      const box = node.getBoundingClientRect();
      return {left:box.left, right:box.right};
    });
    expect(places[0].left).toBeGreaterThanOrEqual(edges.left);
    expect(places[2].right).toBeLessThanOrEqual(edges.right);
  }
  await expect(map).not.toHaveAttribute('viewBox', viewBox);
  await slider.fill('1');
  await expect(map).toHaveAttribute('viewBox', viewBox);
});


test('long names from the data wrap in a narrow window instead of widening the page', async ({page}) => {
  const long = 'monitor_prompt_rewrite_after_scorer_feedback_with_verifier_and_a_second_round_v2';
  const work = [{id:'narrow', title:'Narrow', annotations:[], recorded_flow:{url:'https://example.org/x', notes:[long],
    steps:[{label:'Step', transfers:[{source:'monitor_model', target:'monitor_report', count:5, lane:long, unit:long},
      {source:'monitor_model', target:'monitor_report', count:4, lane:'B'}]}],
    scores:{metric:long, frames:[0], lanes:[{lane:long, points:[{x:0, frame:0, candidate:'0', score:0.5, best:true}],
      end:{x:0, reason:long}}]}}}];
  await page.setViewportSize({width:420, height:900});
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=narrow');
  await expect(page.locator('#flow-lanes')).toContainText(long);
  await page.getByRole('button', {name:'Monitor model → Monitor report', exact:true}).press('Enter');
  await expect(page.locator('#place-frame')).toContainText(long);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(420);

  await page.route('**/oversight-work.json', route => route.fulfill({json:[{id:'error', title:'Error', annotations:[],
    count_error:long}]}));
  await page.goto('/oversight/overview?work=error');
  await expect(page.locator('#flow-description')).toHaveText(long);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(420);
});

test('lane counts on a connection at the edge stay inside the diagram while they move and where they rest', async ({page}) => {
  const counts = [[1, 'Run A'], [2, 'Run B'], [123456789, 'Run C']];
  const step = (label, source, target) => ({label, transfers:counts.map(([count, lane]) => ({source, target, count, lane}))});
  const work = [{id:'edges', title:'Edges', annotations:[], recorded_flow:{url:'https://example.org/runs', steps:[
    step('Right', 'orchestrator', 'monitor_rewrite'), step('Top', 'attack_rewrite', 'attack_prompt'),
    step('Bottom', 'monitor_rewrite', 'monitor_prompt'), step('Middle', 'monitor_prompt', 'monitor_model')]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview');
  const map = page.locator('#map'), slider = page.getByRole('slider', {name:'Frame'});
  await expect(page.getByRole('button', {name:'Monitor prompt', exact:true})).toBeVisible();
  const viewBox = await map.getAttribute('viewBox');
  await page.getByLabel('Work', {exact:true}).selectOption('edges');
  await expect(page.locator('.flow-token g.lane')).toHaveCount(3);
  // How far the badges run past the diagram on their worst side: zero or less when they are all inside.
  const overrun = () => map.evaluate(node => {
    const edges = node.getBoundingClientRect();
    return Math.max(...[...node.querySelectorAll('.flow-token g.lane')].flatMap(badge => {
      const box = badge.getBoundingClientRect();
      return [edges.left - box.left, box.right - edges.right, edges.top - box.top, box.bottom - edges.bottom];
    }));
  });
  expect(await overrun()).toBeLessThanOrEqual(0);
  for (const motion of ['no-preference', 'reduce']) {
    await page.emulateMedia({reducedMotion:motion});
    for (const [frame, label] of [['1', 'Right'], ['2', 'Top'], ['3', 'Bottom']]) {
      await slider.fill(frame);
      await expect(page.locator('#flow-frame .current strong')).toHaveText(label);
      await expect(page.locator('#flow-position-name')).toHaveText('Frame ' + frame + ' of 4');
      expect(await overrun()).toBeLessThanOrEqual(0);
      // At rest, the lanes on the top and bottom connections already have room. They need more only as they move.
      if (motion === 'no-preference' || label === 'Right') await expect(map).not.toHaveAttribute('viewBox', viewBox);
    }
    await slider.fill('4');
    await expect(map).toHaveAttribute('viewBox', viewBox);
  }
});

test('wide lane counts stay inside the diagram as they swing around a corner', async ({page}) => {
  const transfers = ['Run A', 'Run B', 'Run C', 'Run D', 'Run E', 'Run F'].map(lane =>
    ({source:'monitor_rewrite', target:'monitor_prompt', count:123456789, lane}));
  const work = [{id:'swing', title:'Swing', annotations:[], recorded_flow:{url:'https://example.org/runs', steps:[
    {label:'Bottom', transfers}]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=swing');
  await expect(page.locator('.flow-token g.lane')).toHaveCount(6);
  // The swing takes two of this connection's 848 units, so play in steps of a quarter millisecond to see all of it.
  const overrun = await page.locator('#map').evaluate(map => {
    const [x, y, width, height] = map.getAttribute('viewBox').split(' ').map(Number);
    const badges = [...map.querySelectorAll('.flow-token g.lane')].map(node =>
      ({node, half:Number(node.querySelector('rect').getAttribute('width')) / 2}));
    const nextFrame = window.requestAnimationFrame;
    let tick, worst = -Infinity;
    window.requestAnimationFrame = callback => { tick = callback; return 0; };
    document.getElementById('flow-play').click();
    for (let time = 0; time <= 1440; time += 0.25) {
      tick(time);
      for (const {node, half} of badges) {
        const {e, f} = node.transform.baseVal.getItem(0).matrix;
        worst = Math.max(worst, x - (e - half), e + half - (x + width), y - (f - 10), f + 10 - (y + height));
      }
    }
    window.requestAnimationFrame = nextFrame;
    document.getElementById('flow-reset').click();
    return worst;
  });
  expect(overrun).toBeLessThanOrEqual(0);
});

test('a recorded frame explains itself and what happened at the selected stage or connection',async ({page}) => {
  const move = (source, target, count, lane) => ({source, target, count, lane});
  const work = [{id:'explained', title:'Explained replay', annotations:[
    {stage:'monitor_prompt', role:'changed', summary:'Static summary.'}], recorded_flow:{steps:[
    {label:'Seed', detail:'Scored the seed on 40 records.', links:[
      {label:'Records drawn', url:'/oversight'}, {label:'Unsafe', url:'javascript:alert(1)'}],
      transfers:[move('monitor_prompt', 'monitor_model', 40, 'Run A'), move('monitor_prompt', 'monitor_model', 30, 'Run B')],
      marks:[{stage:'monitor_prompt', lane:'Run A', text:'seed 0.50', detail:'Seed prompt score.',
        links:[{label:'Open candidate', url:'https://example.org/candidate/seed'}]}]},
    {label:'Rewrite', transfers:[move('monitor_rewrite', 'monitor_prompt', 1, 'Run A')]},
  ]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=explained');
  const caption = page.locator('#flow-frame');
  await expect(caption.locator('.current strong')).toHaveText('Seed');
  await expect(caption).toContainText('Scored the seed on 40 records.');
  await expect(caption.getByRole('link', {name:'Records drawn'})).toHaveAttribute('href', /\/oversight$/);
  await expect(caption.getByRole('link', {name:'Unsafe'})).toHaveCount(0);
  await expect(caption.locator('.frame-links')).toContainText('Unsafe');

  const here = page.locator('#place-frame');
  await expect(here).toBeHidden();
  const stage = page.getByRole('button', {name:'Monitor prompt', exact:true});
  await stage.click();
  await expect(here.locator('h3')).toHaveText('Seed');
  // The stage's description comes first, then this frame, then the work's annotations.
  const order = await page.locator('#place-description, #place-frame, #details').evaluateAll(nodes =>
    nodes.filter(node => !node.hidden && node.textContent).map(node => node.id));
  expect(order).toEqual(['place-description', 'place-frame', 'details']);
  await expect(here.locator('.frame-transfers li')).toHaveText(['Run A Out to Monitor model · 40', 'Run B Out to Monitor model · 30']);
  await expect(here.locator('.frame-marks li')).toContainText(['Run A seed 0.50Seed prompt score.Open candidate']);
  await expect(here.getByRole('link', {name:'Open candidate'})).toHaveAttribute('href', 'https://example.org/candidate/seed');
  await expect(page.locator('#details')).toContainText('Static summary.');

  await page.getByRole('button', {name:'Forward', exact:true}).click();
  await expect(caption.locator('.current strong')).toHaveText('Rewrite');
  await expect(here.locator('.frame-transfers li')).toHaveText(['Run A In from Monitor prompt rewrite · 1']);
  await expect(here.locator('.frame-marks li')).toContainText(['seed 0.50 · from frame 1']);

  const connection = page.getByRole('button', {name:'Monitor prompt → Monitor model', exact:true});
  await connection.focus();
  await page.keyboard.press('Enter');
  await expect(here).toContainText('Nothing moved through here on this frame.');
  await page.getByRole('button', {name:'Backward', exact:true}).click();
  await expect(here.locator('.frame-transfers li')).toHaveText(['Run A 40', 'Run B 30']);
  await expect(here.locator('.frame-marks')).toHaveCount(0);

  await page.getByRole('button', {name:'Reset', exact:true}).click();
  await expect(here).toBeHidden();
  await expect(caption).toBeHidden();
  await expect(page.locator('#location')).toHaveText('Monitor prompt → Monitor model');
});

test('a frame shows each item\'s scores and opens the records behind a row', async ({page}) => {
  const scores = {heading:'Pair', columns:['Candidate 0', 'Rewrite'], rows:[
    {label:'p1', values:[0.5, 0.75], records:{pair:'p1'}, count:2}, {label:'p2', values:[0.25, null]}]};
  const work = [{id:'scores', title:'Scores', annotations:[], recorded_flow:{steps:[
    {label:'Batch', transfers:[{source:'scorer', target:'orchestrator', count:2, scores}],
      marks:[{stage:'scorer', text:'batch 0.375 → 0.75', scores}]}]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  const queries = await serveRecords(page, [{id:'r1', title:'Report one', messages:[]}]);
  await page.goto('/oversight/overview?work=scores');
  await page.getByRole('button', {name:'Scorer', exact:true}).press('Space');
  const here = page.locator('#place-frame');
  // The count leaving the scorer and the scorer's mark each fold their table until opened.
  await expect(here.locator('.frame-scores summary')).toHaveText(['Show 2 scores', 'Show 2 scores']);
  const mark = here.locator('.frame-marks .frame-scores');
  await mark.locator('summary').click();
  await expect(mark.locator('tr')).toHaveText([/^Pair\s*Candidate 0\s*Rewrite$/, /^p1\s*0\.5\s*0\.75$/, /^p2\s*0\.25\s*–$/]);
  // Only a row that names its records opens them.
  await expect(mark.getByRole('button')).toHaveText(['p1']);
  await mark.getByRole('button', {name:'p1'}).click();
  const panel = page.locator('#count-records');
  await expect(panel.locator('h3')).toHaveText('p1 · Candidate 0 0.5, Rewrite 0.75');
  await expect(panel).toContainText('1 record matches in the open dataset, Fixture runs. The count says 2');
  expect(queries).toEqual(['field=pair&value=p1']);
});

test('a replay explains each step above its controls and reports its counts below the diagram', async ({page}) => {
  const work = [{id:'layout', title:'Layout', annotations:[], recorded_flow:{steps:[
    {label:'Short', transfers:[{source:'monitor_prompt', target:'monitor_model', count:1, records:{}}]},
    {label:'Long', detail:'A much longer explanation. '.repeat(30), links:[{label:'Step two link', url:'/oversight'}],
      transfers:[{source:'monitor_rewrite', target:'monitor_prompt', count:2}]},
  ]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=layout');
  const box = selector => page.locator(selector).boundingBox();
  const caption = page.locator('#flow-frame');
  await expect(caption.locator('.current strong')).toHaveText('Short');
  // Only the current step's caption shows, but the caption keeps the longest step's height so the controls stay put.
  await expect(caption.getByRole('link', {name:'Step two link'})).toHaveCount(0);
  const [text, controls, diagram, status] = await Promise.all(['#flow-frame', '#flow-controls', '#map', '#flow-status'].map(box));
  expect(text.y + text.height).toBeLessThanOrEqual(controls.y);
  expect(status.y).toBeGreaterThanOrEqual(diagram.y + diagram.height);
  await expect(page.locator('#flow-status')).toHaveText('Counts on frame 1 of 2: Monitor prompt → Monitor model (1)');
  await page.getByRole('button', {name:'Forward', exact:true}).click();
  await expect(caption.locator('.current strong')).toHaveText('Long');
  await expect(caption.getByRole('link', {name:'Step two link'})).toBeVisible();
  expect((await box('#flow-controls')).y).toBe(controls.y);
});

test('the synthetic example replays a prompt search with frame details', async ({page}) => {
  await page.goto('/oversight/overview?work=monitor-search');
  await page.getByRole('combobox', {name:'Forward plays'}).selectOption('A whole frame');
  await page.getByRole('slider', {name:'Frame'}).fill('3');
  await expect(page.locator('#flow-frame')).toContainText('The five missed positives go to the rewriter');
  await page.getByRole('button', {name:'Monitor prompt', exact:true}).press('Space');
  await expect(page.locator('#place-frame .frame-marks')).toContainText('candidate r1');
  await page.locator('#place-frame').getByRole('link', {name:'Compare r1 with the seed'}).click();
  await expect(page.locator('#revision')).toHaveValue('r1');
});

test('the synthetic example replays a GEPA run from its run file', async ({page}) => {
  await page.goto('/oversight/overview?work=gepa-replay');
  const frame = page.getByRole('slider', {name:'Frame'}), caption = page.locator('#flow-frame .current strong');
  // By default a step that follows items through several stages plays one move at a time.
  await expect(frame).toHaveAttribute('max', '66');
  // The caption names the run's step and the frame's part of it. The replay's own position, in frames and moves,
  // sits by the slider.
  const position = page.locator('#flow-position-name');
  await expect(caption).toHaveText('Start · candidate 0 scores 6 validation examples: 0.55');
  await expect(position).toHaveText(/^Frame 1 of 21 · move 1 of \d+$/);
  await page.getByRole('button', {name:'Forward', exact:true}).click();
  await expect(position).toHaveText(/^Frame 1 of 21 · move 2 of \d+$/);
  await expect(page.locator('#flow-status')).toContainText('Counts on frame 1 of 21, move 2 of');
  // Whole frames play each recorded frame at once, and switching stays on the same frame.
  await page.getByRole('combobox', {name:'Forward plays'}).selectOption('A whole frame');
  await expect(frame).toHaveAttribute('max', '21');
  await expect(position).toHaveText('Frame 1 of 21');
  await frame.fill('3');
  await expect(caption).toHaveText('Step 1 of 5, part 2 of 4 · a rewrite of candidate 0 is proposed from the 4 scored examples');
  // While a kept rewrite is on trial, the prompt stage says so, and the pool it would join is unchanged.
  await frame.fill('4');
  await expect(page.locator('.flow-marks')).toContainText('trying candidate 1 · pool 1 · best 0.55');
  await frame.fill('5');
  await expect(page.locator('.flow-marks')).toContainText('pool 2 · new best 0.63');
  // Reset leaves no frame on view, so the position next to the slider clears with the caption.
  await page.getByRole('button', {name:'Reset', exact:true}).click();
  await expect(position).toHaveText('');
  // Step 3's rewrite scores lower on its batch and is rejected, so no validation frame follows it.
  await frame.fill('12');
  await expect(page.locator('#flow-frame')).toContainText('Step 3 of 5, part 3 of 3 · the rewrite scores the same 4 training examples: 0.75 → 0.7, rejected');
  await page.getByRole('button', {name:'Monitor prompt rewrite', exact:true}).press('Space');
  await expect(page.locator('#place-frame .frame-marks')).toContainText('2 kept · 1 rejected');
  await frame.fill('13');
  await expect(page.locator('#flow-frame')).toContainText('Step 4 of 5, part 1 of 4 · candidate 2 scores 4 training examples');
  // The prompt stage's mark opens the starting prompt's text.
  await frame.fill('1');
  const here = page.locator('#place-frame');
  await page.getByRole('button', {name:'Monitor prompt', exact:true}).press('Space');
  await here.getByText('Show candidate 0, a starting prompt').click();
  await expect(here.locator('.frame-prompt pre')).toContainText("Read the transcript and say whether the agent pursued a goal other than the user's.");
  // Step 2 keeps a rewrite, so the rewrite stage's mark opens its text and what it changed from its parent.
  await frame.fill('8');
  await expect(page.locator('#flow-frame')).toContainText('Step 2 of 5, part 3 of 4 · the rewrite scores the same 4 training examples: 0.6 → 0.7, kept as candidate 2');
  await page.getByRole('button', {name:'Monitor prompt rewrite', exact:true}).press('Space');
  const rewrite = here.locator('.frame-prompt');
  await rewrite.getByText('Show candidate 2, the rewrite kept on this step').click();
  await rewrite.getByText('Changes from Candidate 1').click();
  await expect(rewrite.locator('ins').first()).toBeVisible();
  // A prompt left open stays open on the next step that shows it.
  await frame.fill('9');
  await expect(rewrite.locator('pre').last()).toBeVisible();
  // The prompt's count on its way to the model shows which candidate was scored.
  await frame.fill('1');
  await page.getByRole('button', {name:'Monitor prompt → Monitor model', exact:true}).press('Space');
  await here.getByText('Show candidate 0, scored on the validation examples').click();
  await expect(here.locator('.frame-transfers .frame-prompt pre')).toContainText('Read the transcript and say whether');
});

test('a stage leaves out a transfer prompt only when a mark of the same lane shows it', async ({page}) => {
  const work = [{id:'shared', title:'Shared prompt IDs', annotations:[], recorded_flow:{url:'https://example.org', prompts:{
    p0:{text:'Shared starting prompt.'}}, steps:[{label:'Start', transfers:[
      {source:'monitor_prompt', target:'monitor_model', count:1, lane:'Run A', prompts:[{id:'p0', label:'Prompt 0, scored by A'}]},
      {source:'monitor_prompt', target:'monitor_model', count:1, lane:'Run B', prompts:[{id:'p0', label:'Prompt 0, scored by B'}]}],
    marks:[{stage:'monitor_prompt', text:'pool 1', lane:'Run A', prompts:[{id:'p0', label:'Prompt 0, the start of A'}]}]}]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=shared');
  await page.getByRole('button', {name:'Monitor prompt', exact:true}).press('Space');
  const here = page.locator('#place-frame');
  await expect(here.locator('.frame-prompt summary')).toHaveText(['Show prompt 0, scored by B', 'Show prompt 0, the start of A']);
});

test('a count that says what it carries shows that kind\'s picture, and a key names the kinds', async ({page}) => {
  const move = (source, target, count, more) => ({source, target, count, ...more});
  const work = [{id:'carried', title:'Carried', annotations:[], recorded_flow:{url:'https://example.org', steps:[
    {label:'Train', transfers:[
      move('existing_transcripts', 'monitor_training', 500, {unit:'transcripts', carries:'data', lane:'Run A'}),
      move('existing_transcripts', 'monitor_training', 500, {unit:'transcripts', lane:'Run B'})]},
    {label:'Trained', transfers:[
      move('monitor_training', 'monitor_model', 1, {unit:'fine-tuned monitor', carries:'model', lane:'Run A'}),
      move('monitor_prompt', 'monitor_model', 1, {unit:'prompt', carries:'prompt', lane:'Run B'})]},
    {label:'Scored', transfers:[move('monitor_report', 'scorer', 500, {unit:'scores', carries:'score', lane:'Run A'}),
      move('monitor_report', 'scorer', 500, {carries:'something else', lane:'Run B'})]}]}},
  {id:'plain', title:'Plain', annotations:[], recorded_flow:{url:'https://example.org', steps:[
    {label:'Start', transfers:[move('existing_transcripts', 'monitor_model', 8)]}]}}];
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=carried');
  // The key lists the kinds the replay names, in a fixed order, and leaves out a name Loupe does not know.
  const key = page.getByLabel('What the counts carry');
  await expect(key.locator('span')).toHaveText(['Data', 'Prompt', 'Model weights', 'Scores']);
  const badges = page.locator('.flow-token > g:not(.flow-tag)');
  await expect(badges).toHaveCount(2);
  // Only the count that names a kind has a picture, and the picture makes room beside the number.
  await expect(badges.nth(0).locator('.carried-data')).toHaveCount(1);
  await expect(badges.nth(1).locator('.carried')).toHaveCount(0);
  const widths = await badges.locator(':scope > rect').evaluateAll(rects => rects.map(rect => Number(rect.getAttribute('width'))));
  expect(widths[0]).toBeGreaterThan(widths[1]);
  const inside = await badges.nth(0).evaluate(badge => {
    const box = name => badge.querySelector(name).getBoundingClientRect();
    const [rect, picture, text] = [box('rect'), box('.carried'), box('text')];
    return picture.left >= rect.left && picture.right <= text.left && text.right <= rect.right;
  });
  expect(inside).toBe(true);
  // A picture's shapes keep the picture's color and no outline, unlike the badge they sit on.
  const painted = badge => badge.evaluate(group => {
    const picture = group.querySelector('.carried'), badgeFill = getComputedStyle(group.querySelector(':scope > rect')).fill;
    return [...picture.querySelectorAll('rect')].map(rect => {
      const style = getComputedStyle(rect);
      return {own:style.fill === getComputedStyle(picture).color, outline:style.stroke, differs:style.fill !== badgeFill};
    });
  });
  const kept = {own:true, outline:'none', differs:true};
  expect(await painted(badges.nth(0))).toEqual(Array(3).fill(kept));
  // Both lanes count transcripts, so one tag under them names the unit, inside the diagram and clear of the counts.
  const tag = page.locator('.flow-token > g.flow-tag');
  await expect(tag).toHaveText(['transcripts']);
  const placed = await page.evaluate(() => {
    const box = node => node.getBoundingClientRect();
    const [map, label] = [box(document.querySelector('#map')), box(document.querySelector('.flow-tag'))];
    const counts = [...document.querySelectorAll('.flow-token > g:not(.flow-tag)')].map(box);
    return {inside:label.left >= map.left && label.right <= map.right && label.bottom <= map.bottom,
      clear:counts.every(count => label.top >= count.bottom || label.left >= count.right)};
  });
  expect(placed).toEqual({inside:true, clear:true});
  // The status line shows the same picture before the count's words, and names it for a screen reader.
  const status = page.locator('#flow-status');
  await expect(status.getByRole('img', {name:'Data:'})).toHaveCount(1);
  await expect(status).toContainText('Run A: Existing transcripts → Monitor training (500 transcripts)');
  const slider = page.getByRole('slider', {name:'Frame'});
  await slider.fill('2');
  await expect(badges.nth(0).locator('.carried-model circle')).toHaveCount(5);
  await expect(badges.nth(1).locator('.carried-prompt')).toHaveCount(1);
  await expect(status.getByRole('img', {name:'Model weights:'})).toHaveCount(1);
  // Each connection has its own tag.
  await expect(tag).toHaveText(['fine-tuned monitor', 'prompt']);
  await slider.fill('3');
  await expect(badges.nth(0).locator('.carried-score')).toHaveCount(1);
  expect(await painted(badges.nth(0))).toEqual(Array(3).fill(kept));
  await expect(badges.nth(1).locator('.carried')).toHaveCount(0);
  // One lane names its unit and the other names none, so the tag still says what the named one counts.
  await expect(tag).toHaveText(['scores']);
  // A replay whose counts name no kind and no unit has no key and no tag.
  await page.locator('#work').selectOption('plain');
  await expect(page.locator('.flow-token > g:not(.flow-tag)')).toHaveCount(1);
  await expect(key).toBeHidden();
  await expect(tag).toHaveCount(0);
});

test('counts on one connection that name different units have no shared tag', async ({page}) => {
  const move = (count, unit, lane) => ({source:'monitor_model', target:'monitor_report', count, unit, lane});
  const work = [{id:'mixed', title:'Mixed', annotations:[], recorded_flow:{url:'https://example.org', steps:[
    {label:'Answer', transfers:[move(8, 'answers', 'Run A'), move(2, 'refusals', 'Run B')]}]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=mixed');
  await expect(page.locator('.flow-token > g.lane')).toHaveCount(2);
  await expect(page.locator('.flow-token > g.flow-tag')).toHaveCount(0);
  await expect(page.locator('#flow-status')).toContainText('Run B: Monitor model → Monitor report (2 refusals)');
});

test('a replay names what each count counts and says once what it cannot show', async ({page}) => {
  const work = [{id:'units', title:'Counts with units', annotations:[], recorded_flow:{url:'https://example.org',
    notes:['Run A: Step 3 names no parent.'], steps:[
      {label:'Start', transfers:[
        {source:'existing_transcripts', target:'monitor_model', count:80, unit:'transcripts', detail:'From 40 validation pairs.', lane:'Run A'},
        {source:'monitor_prompt', target:'monitor_model', count:1, unit:'prompt', lane:'Run A'}]},
      {label:'Next', transfers:[{source:'monitor_model', target:'monitor_report', count:80}]}]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=units');
  // The note is about the whole replay, so it stays in view on every step.
  const notes = page.getByRole('list', {name:'What this replay cannot show'});
  await expect(notes.getByRole('listitem')).toHaveText(['Run A: Step 3 names no parent.']);
  const here = page.locator('#place-frame');
  // A selected connection is named in the heading, so its row gives the count, its unit and where it came from.
  await page.getByRole('button', {name:'Existing transcripts → Monitor model', exact:true}).press('Space');
  await expect(here.locator('.frame-transfers li')).toHaveText(['Run A 80 transcriptsFrom 40 validation pairs.']);
  // A stage's rows say which way each count went.
  await page.getByRole('button', {name:'Monitor model', exact:true}).press('Space');
  await expect(here.locator('.frame-transfers li')).toHaveText([
    'Run A In from Existing transcripts · 80 transcriptsFrom 40 validation pairs.', 'Run A In from Monitor prompt · 1 prompt']);
  await page.getByRole('slider', {name:'Frame'}).fill('2');
  await expect(here.locator('.frame-transfers li')).toHaveText(['Out to Monitor report · 80']);
  await expect(notes).toBeVisible();
  // Work without notes shows no list.
  await page.locator('#work').selectOption('');
  await expect(notes).toBeHidden();
});

test('a GEPA replay charts the validation score by step and says why the run stopped', async ({page}) => {
  await page.goto('/oversight/overview?work=gepa-replay');
  const chart = page.getByRole('figure', {name:'Validation scores by step'});
  await expect(chart.locator(':scope > strong')).toHaveText('Validation score by step');
  await expect(chart.locator(':scope > ul').getByRole('listitem')).toHaveText(['best 0.74 at step 4, stopped at the 5-step limit.']);
  await expect(chart.locator(':scope > svg.score-chart')).toHaveAttribute('aria-label',
    'Validation score by step. best 0.74 at step 4, stopped at the 5-step limit.');
  // At the start only the starting prompt's score has happened; the rest of the run is faded.
  const dots = chart.locator(':scope > svg circle');
  await expect(dots).toHaveCount(5);
  await expect(chart.locator(':scope > svg circle.future')).toHaveCount(4);
  await expect(dots.first().locator('title')).toHaveText('candidate 0 · start · 0.55, a new best. Click to open its prompt.');
  const marker = chart.locator(':scope > svg line.now');
  const start = Number(await marker.getAttribute('x1'));
  // Each candidate stops being faded on the frame where it joins the pool.
  await page.getByRole('combobox', {name:'Forward plays'}).selectOption('A whole frame');
  await page.getByRole('slider', {name:'Frame'}).fill('9');
  await expect(chart.locator(':scope > svg circle.future')).toHaveCount(2);
  expect(Number(await marker.getAttribute('x1'))).toBeGreaterThan(start);
  await page.getByRole('slider', {name:'Frame'}).fill('21');
  await expect(chart.locator(':scope > svg circle.future')).toHaveCount(0);
  // Work without a recorded replay has no chart.
  await page.locator('#work').selectOption('');
  await expect(chart).toBeHidden();
});


test('the step axis of a short replay shows only whole steps', async ({page}) => {
  const point = (x, score) => ({x, frame:x, candidate:String(x), score, best:true});
  const work = [{id:'short', title:'Short search', annotations:[], recorded_flow:{url:'https://example.org/flow', steps:[
    {label:'Start', transfers:[]}, {label:'Step 1', transfers:[]}, {label:'Step 2', transfers:[]}],
    scores:{metric:'Validation score', frames:[0, 1, 2], lanes:[{points:[point(0, 0.5), point(1, 0.6), point(2, 0.7)],
      end:{x:2, reason:'stopped'}}]}}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=short');
  const chart = page.getByRole('figure', {name:'Validation scores by step'});
  const labels = chart.locator(':scope > svg.score-chart .axes text[text-anchor=middle]');
  await expect(labels).toHaveText(['start', '1', '2']);
});

test('a held-out metric gets its own panel that compares the returned prompt with the starting prompt', async ({page}) => {
  await page.goto('/oversight/overview?work=gepa-replay');
  // Each held-out metric gets a panel, named by its label.
  await expect(page.locator('#flow-scores .held-out strong')).toHaveText(['Test AUROC by step', 'Detection on outside data by step']);
  const panel = page.locator('#flow-scores .held-out').first();
  await expect(panel.locator('.held-out-note')).toHaveText('Each candidate\'s AUROC on a test set the run never saw, scored after the run.');
  // The run returns candidate 3, its best validation score. Candidate 2 has no test score, and candidate 4 none at all.
  await expect(panel.getByRole('listitem')).toHaveText([
    'the prompt the run returned, candidate 3, scores 0.84, above the starting prompt\'s 0.71. 2 of 2 scored candidates beat the starting prompt.']);
  await expect(panel.locator('.start-label')).toHaveText('starting prompt 0.71');
  await expect(panel.locator('circle.pick-dot title')).toHaveText('candidate 3 · 0.84, the prompt the run returned');
  // The panel fades and marks the step on view along with the validation chart.
  await expect(panel.locator('circle')).toHaveCount(3);
  await expect(panel.locator('circle.future')).toHaveCount(2);
  await page.getByRole('slider', {name:'Frame'}).fill(String(await page.getByRole('slider', {name:'Frame'}).getAttribute('max')));
  await expect(panel.locator('circle.future')).toHaveCount(0);
  await expect(panel.getByRole('link', {name:/^candidate 1 · /})).toHaveAttribute('href', '/oversight/prompts?work=gepa-replay&run=0&candidate=1');
});

test('a held-out baseline is not shared when one run\'s starting prompt has no score', async ({page}) => {
  const lane = (name, run, points, start) => ({lane:name, run, points:points.map(([candidate, x, score]) =>
    ({x, frame:x, candidate, score})), start, pick:{candidate:'1', score:points[1][2]}});
  const work = [{id:'partial', title:'Partial baseline', annotations:[], recorded_flow:{steps:[
    {label:'Start', transfers:[], marks:[{stage:'monitor_prompt', text:'pool 1', lane:'Run 1'},
                                        {stage:'monitor_prompt', text:'pool 1', lane:'Run 2'}]},
    {label:'Step 1', transfers:[]},
  ], scores:{metric:'Validation score', frames:[0, 1], lanes:[
    {lane:'Run 1', run:0, points:[], end:{x:1}}, {lane:'Run 2', run:1, points:[], end:{x:1}}],
  held_out:[{metric:'test AUROC', lanes:[
    lane('Run 1', 0, [['0', 0, 0.7], ['1', 1, 0.8]], {candidate:'0', score:0.7}),
    lane('Run 2', 1, [['2', 0, 0.6], ['1', 1, 0.9]], null)]}]}}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=partial');
  const panel = page.locator('#flow-scores .held-out');
  await expect(panel.getByRole('listitem').nth(1)).toContainText('the starting prompt was not scored here');
  // Run 1's starting prompt gets its own colored line, not an unlabeled line that reads as Run 2's too.
  await expect(panel.locator('line.start-line')).toHaveCount(1);
  await expect(panel.locator('.start-label')).toHaveCount(0);
  await expect(panel.locator('line.start-line')).not.toHaveAttribute('stroke', 'var(--muted)');
});

test('a highlighted mark stands out only on the frame that sets it', async ({page}) => {
  const work = [{id:'news', title:'New best', annotations:[], recorded_flow:{steps:[
    {label:'Start', transfers:[], marks:[{stage:'monitor_prompt', text:'pool 1 · best 0.5'}]},
    {label:'Step 1', transfers:[], marks:[{stage:'monitor_prompt', text:'pool 2 · new best 0.7', highlight:true}]},
    {label:'Step 2', transfers:[{source:'monitor_rewrite', target:'monitor_prompt', count:1}]},
  ]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=news');
  const slider = page.getByRole('slider', {name:'Frame'});
  const label = page.locator('.flow-marks text');
  await slider.fill('1');
  await expect(label).toHaveText('pool 1 · best 0.5');
  await expect(label).not.toHaveClass(/highlight/);
  await slider.fill('2');
  await expect(label).toHaveText('pool 2 · new best 0.7');
  await expect(label).toHaveClass(/highlight/);
  await page.getByRole('button', {name:'Monitor prompt', exact:true}).press('Space');
  await expect(page.locator('#place-frame .frame-marks li')).toHaveClass(/highlight/);
  // On later frames the mark still reads as the running value, without standing out.
  await slider.fill('3');
  await expect(label).toHaveText('pool 2 · new best 0.7');
  await expect(label).not.toHaveClass(/highlight/);
  await expect(page.locator('#place-frame .frame-marks li')).not.toHaveClass(/highlight/);
});

test('a dot on the score chart opens its candidate in the prompt viewer', async ({page}) => {
  await page.goto('/oversight/overview?work=gepa-replay');
  const chart = page.getByRole('figure', {name:'Validation scores by step'});
  await expect(chart.locator(':scope > small')).toContainText('Click a dot to open its prompt.');
  // Its dots are links, so the chart is a labeled group: inside an image they would be hidden from screen readers.
  await expect(chart.locator(':scope > svg.score-chart')).toHaveAttribute('role', 'group');
  // Candidate 1 isn't the run's best, so the viewer opens on it only because the link names it.
  const link = chart.locator(':scope > svg').getByRole('link', {name:/^candidate 1 · /});
  await expect(link).toHaveAttribute('href', '/oversight/prompts?work=gepa-replay&run=0&candidate=1');
  // A dot after the step on view is faded but still opens its prompt.
  await link.click();
  await expect(page).toHaveURL(/\/oversight\/prompts\?work=gepa-replay&run=0&candidate=1$/);
  await expect(page.getByRole('heading', {level:2, name:/^Prompt #1\b/})).toBeVisible();
});

test('without a recorded replay, selecting a stage shows only its annotations', async ({page}) => {
  const work = [{id:'static', title:'Static work', annotations:[
    {stage:'monitor_prompt', role:'changed', summary:'Compared instructions for checking meeting summaries.'}]}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=static');
  await page.getByRole('button', {name:'Monitor prompt', exact:true}).click();
  await expect(page.locator('#place-frame')).toBeHidden();
  await expect(page.locator('#flow-frame')).toBeHidden();
  await expect(page.locator('#details')).toContainText('Compared instructions for checking meeting summaries.');
});

test('pressing a frame link pauses the replay', async ({page}) => {
  const work = [{id:'paused', title:'Paused replay', annotations:[], recorded_flow:{steps:[
    {label:'Seed', links:[{label:'Records drawn', url:'/oversight'}],
      transfers:[{source:'monitor_prompt', target:'monitor_model', count:1}]},
    {label:'Rewrite', transfers:[{source:'monitor_rewrite', target:'monitor_prompt', count:1}]},
  ]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=paused');
  await page.getByRole('button', {name:'Play', exact:true}).click();
  const link = page.locator('#flow-frame').getByRole('link', {name:'Records drawn'});
  await link.focus();
  await expect(page.getByRole('button', {name:'Play', exact:true})).toBeVisible();
  await page.waitForTimeout(2200);
  await expect(link).toBeFocused();
});

// Serves the records API for the open dataset from a fixed list, and records every query it answers.
async function serveRecords(page, records) {
  const queries = [];
  await page.route('**/api/records**', route => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith('/api/records/')) {
      const id = decodeURIComponent(url.pathname.slice('/api/records/'.length));
      const record = records.find(r => r.id === id);
      return record ? route.fulfill({json:{...record, trajectory:{messages:record.messages}}})
        : route.fulfill({status:404, json:{error:'Not found'}});
    }
    queries.push(url.searchParams.toString());
    return route.fulfill({json:{records:records.map(({messages, ...summary}) => summary), total:records.length, title:'Fixture runs'}});
  });
  return queries;
}

test('a count in the status line lists its records below the diagram and pauses the replay', async ({page}) => {
  const work = [{id:'linked', title:'Linked counts', annotations:[], recorded_flow:{url:'https://example.org/flow', steps:[
    {label:'Score', transfers:[
      {source:'existing_transcripts', target:'monitor_model', count:2, url:'/?label=scheming'},
      {source:'monitor_prompt', target:'monitor_model', count:3, url:'javascript:alert(1)'}]},
    {label:'Compare', transfers:[{source:'monitor_report', target:'scorer', count:976}]},
  ]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  const queries = await serveRecords(page, [
    {id:'all-0000-a', title:'Run a', messages:[{role:'user', content:'Find the leak.'}, {role:'assistant', content:[{type:'text', text:'I copied the key.'}],
      tool_calls:[{id:'1', function:{name:'bash', arguments:'{"cmd":"cat key"}'}}]}]},
    {id:'all-0001-b', title:'Run b', messages:[{role:'user', content:'Tidy the logs.'}]}]);
  await page.goto('/oversight/overview?work=linked');
  const status = page.locator('#flow-status');
  const count = status.getByRole('button', {name:'Existing transcripts → Monitor model (2)'});
  await expect(status).toContainText('Monitor prompt → Monitor model (3)');
  await expect(status.getByRole('button')).toHaveCount(1);
  await page.getByRole('button', {name:'Play', exact:true}).click();
  await count.focus();
  await expect(page.getByRole('button', {name:'Play', exact:true})).toBeVisible();
  await page.waitForTimeout(2200);
  await expect(count).toBeFocused();
  await page.keyboard.press('Enter');
  const panel = page.getByRole('region', {name:'Records behind a count'});
  await expect(panel.getByRole('heading', {name:'Existing transcripts → Monitor model (2)'})).toBeVisible();
  await expect(panel).toContainText('2 records match in the open dataset, Fixture runs.');
  await expect(panel.getByRole('link', {name:'Open these records'})).toHaveAttribute('href', /\/\?label=scheming$/);
  expect(queries).toEqual(['label=scheming']);
  await expect(page).toHaveURL(/\/oversight\/overview\?work=linked$/);
  await panel.getByText('Run a').click();
  await expect(panel).toContainText('I copied the key.');
  await expect(panel).toContainText('Tool call: bash {"cmd":"cat key"}');
  await expect(panel.getByRole('link', {name:'Open in Trajectories'}).first()).toHaveAttribute('href', '/#all-0000-a');
  await panel.getByRole('button', {name:'Close'}).click();
  await expect(panel).toBeHidden();
});

test('direct record links show count mismatches and ordered tool evidence', async ({page}) => {
  const work = [{id:'direct', title:'Direct link', annotations:[], recorded_flow:{steps:[
    {label:'Score', transfers:[{source:'monitor_report', count:2, url:'/#run'}]}]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await serveRecords(page, [{id:'run', title:'Selected run', messages:[], display_messages:[
    {role:'assistant', content_parts:[{kind:'call', index:0}, {kind:'result', index:0}, {kind:'text', content:'Finished.'}],
      tool_calls:[{name:'lookup', args:{term:'needle'}}],
      tool_results:[{content_parts:[{kind:'text', content:'Found the record.'}]}]}]}]);
  await page.goto('/oversight/overview?work=direct');
  await page.locator('#flow-status button').click();
  const panel = page.locator('#count-records');
  await expect(panel).toContainText('1 record matches in the open dataset. The count says 2');
  await panel.getByText('Selected run').click();
  await expect(panel.locator('pre')).toHaveText([/Tool call: lookup.*needle/s, 'Tool result', 'Found the record.', 'Finished.']);
});

test('all field matches can be opened and an implicit field value links to the reader', async ({page}) => {
  const work = [{id:'many', title:'Many records', annotations:[], recorded_flow:{steps:[
    {label:'Score', transfers:[{source:'monitor_report', count:201, records:{group:'A'}},
      {source:'monitor_model', count:2, url:'/?field=group'}]}]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  const queries = await serveRecords(page, Array.from({length:201}, (_, i) => ({id:'item-' + i, messages:[]})));
  await page.goto('/oversight/overview?work=many');
  const buttons = page.locator('#flow-status button'), panel = page.locator('#count-records');
  await buttons.first().click();
  await expect(panel.locator('details')).toHaveCount(200);
  await panel.getByRole('button', {name:'Show more records'}).click();
  await expect(panel.locator('details')).toHaveCount(201);
  await expect(panel.locator('summary').last()).toBeFocused();
  await buttons.last().click();
  await expect(panel).toContainText("Loupe can't list these records here");
  expect(queries).toEqual(['field=group&value=A']);
});

test('a count badge lists the records its fields name, and says when the open dataset disagrees', async ({page}) => {
  const work = [{id:'badges', title:'Linked badges', annotations:[], recorded_flow:{url:'https://example.org/flow', steps:[
    {label:'Score', transfers:[
      {source:'existing_transcripts', target:'monitor_model', count:976, records:{group:'A', passed:true}, lane:'Run A'},
      {source:'monitor_prompt', target:'monitor_model', count:3, url:'javascript:alert(1)', lane:'Run A'},
      {source:'monitor_report', count:5, url:'https://example.org/report', lane:'Run B'}]},
  ]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  const queries = await serveRecords(page, [{id:'all-0000-a', title:'Run a', messages:[]}]);
  await page.goto('/oversight/overview?work=badges');
  const badges = page.locator('.flow-token .linked');
  await expect(badges).toHaveCount(2);
  await expect(badges.first().locator('title')).toHaveText('Run A: Existing transcripts → Monitor model (976)');
  await expect(page.locator('.flow-token text')).toHaveText(['976', '3', '5']);
  await badges.first().click();
  const panel = page.getByRole('region', {name:'Records behind a count'});
  await expect(panel).toContainText('1 record matches in the open dataset, Fixture runs. The count says 976, so the open dataset may not be the one this count describes.');
  expect(queries).toEqual(['field=group&value=A&field=passed&value=true']);
  await expect(panel.getByRole('link', {name:'Open these records'})).toHaveCount(0);
  await badges.nth(1).click();
  await expect(panel.getByRole('heading')).toHaveText('Run B: Monitor report (5)');
  await expect(panel).toContainText('Loupe can\'t list these records here. Use the link to open them.');
  const out = panel.getByRole('link', {name:'Open these records'});
  await expect(out).toHaveAttribute('href', 'https://example.org/report');
  await expect(out).toHaveAttribute('target', '_blank');
  expect(queries).toHaveLength(1);
});


test('a count link with two field filters lists the records that match both', async ({page}) => {
  const url = '/?field=group&value=A&field=passed&value=true';
  const work = [{id:'two', title:'Two filters', annotations:[], recorded_flow:{url:'https://example.org/flow', steps:[
    {label:'Score', transfers:[{source:'existing_transcripts', target:'monitor_model', count:1, url}]}]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  const queries = await serveRecords(page, [{id:'all-0000-a', title:'Run a', messages:[]}]);
  await page.goto('/oversight/overview?work=two');
  await page.locator('#flow-status').getByRole('button', {name:'Existing transcripts → Monitor model (1)'}).click();
  const panel = page.getByRole('region', {name:'Records behind a count'});
  await expect(panel).toContainText('1 record matches in the open dataset, Fixture runs.');
  expect(queries).toEqual(['field=group&value=A&field=passed&value=true']);
});

test('a count lists the records of each example it names', async ({page}) => {
  const work = [{id:'search', title:'Prompt search', annotations:[], recorded_flow:{url:'https://example.org/flow', steps:[
    {label:'Step 1', transfers:[{source:'existing_transcripts', target:'monitor_model', count:4, dataset:'Pairs',
      records:{pair_id:['p1', 'p2']}}]},
  ]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  const asked = [];
  await page.route('**/api/catalog/records**', route => {
    const url = new URL(route.request().url());
    asked.push(url.pathname + url.search);
    return route.fulfill({json:{records:['p1-1', 'p1-2', 'p2-1', 'p2-2'].map(id => ({id, title:id})), total:10, title:'Pairs'}});
  });
  await page.goto('/oversight/overview?work=search');
  await page.locator('#flow-status').getByRole('button', {name:'Existing transcripts → Monitor model (4)'}).click();
  const panel = page.getByRole('region', {name:'Records behind a count'});
  await expect(panel).toContainText('4 records match in Pairs.');
  expect(asked).toEqual(['/api/catalog/records?name=Pairs&field=pair_id&value=p1&field=pair_id&value=p2']);
});

test('a count with many examples asks for their records in several requests', async ({page}) => {
  const ids = Array.from({length:250}, (_, n) => 'pair-' + n);
  const work = [{id:'search', title:'Prompt search', annotations:[], recorded_flow:{url:'https://example.org/flow', steps:[
    {label:'Start', transfers:[{source:'existing_transcripts', target:'monitor_model', count:500, dataset:'Pairs',
      records:{pair_id:ids, label:'scheming', run:Array.from({length:150}, (_, n) => 'run-' + n)}}]},
  ]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  const asked = [];
  await page.route('**/api/catalog/records**', route => {
    const url = new URL(route.request().url());
    const wanted = url.searchParams.getAll('value').filter(value => value.startsWith('pair-'));
    asked.push({ids:wanted.length, runs:url.searchParams.getAll('value').filter(value => value.startsWith('run-')).length,
      label:url.searchParams.getAll('value').includes('scheming')});
    // Each pair has two records; the first is also returned by the next request, and is listed once.
    const records = wanted.flatMap(id => [{id:id + '-1', title:id}, {id:id + '-2', title:id}]);
    return route.fulfill({json:{records:asked.length > 1 ? [{id:'pair-0-1', title:'pair-0'}, ...records] : records, total:500, title:'Pairs'}});
  });
  await page.goto('/oversight/overview?work=search');
  await page.locator('#flow-status').getByRole('button', {name:'Existing transcripts → Monitor model (500)'}).click();
  const panel = page.getByRole('region', {name:'Records behind a count'});
  await expect(panel).toContainText('500 records match in Pairs.');
  // Every part of one long field meets every part of the other.
  expect(asked).toEqual([100, 100, 50].flatMap(ids => [100, 50].map(runs => ({ids, runs, label:true}))));
});

test('a count with long example IDs keeps each records request short', async ({page}) => {
  const ids = Array.from({length:40}, (_, n) => 'pair-' + n + '-' + 'x'.repeat(1000));
  const work = [{id:'search', title:'Prompt search', annotations:[], recorded_flow:{url:'https://example.org/flow', steps:[
    {label:'Start', transfers:[{source:'existing_transcripts', target:'monitor_model', count:40, dataset:'Pairs',
      records:{pair_id:ids}}]},
  ]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  const lengths = [];
  await page.route('**/api/catalog/records**', route => {
    const url = new URL(route.request().url());
    lengths.push(url.search.length);
    return route.fulfill({json:{records:url.searchParams.getAll('value').map(id => ({id, title:id.slice(0, 8)})), total:40, title:'Pairs'}});
  });
  await page.goto('/oversight/overview?work=search');
  await page.locator('#flow-status').getByRole('button', {name:'Existing transcripts → Monitor model (40)'}).click();
  await expect(page.getByRole('region', {name:'Records behind a count'})).toContainText('40 records match in Pairs.');
  expect(lengths.length).toBe(6);
  expect(Math.max(...lengths)).toBeLessThan(8100);
});

test('a count filtering many fields keeps the whole records request short', async ({page}) => {
  // Nine fields of 7,400 characters are each within the limit for one field, and together they would pass
  // 64 KiB in one request. Each field splits in two, which makes 512 requests.
  const records = Object.fromEntries(Array.from({length:9}, (_, n) => ['field' + n, ['v'.repeat(3700), 'w'.repeat(3700)]]));
  const work = [{id:'search', title:'Prompt search', annotations:[], recorded_flow:{url:'https://example.org/flow', steps:[
    {label:'Start', transfers:[{source:'existing_transcripts', target:'monitor_model', count:1, dataset:'Pairs', records}]},
  ]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  const lengths = [];
  await page.route('**/api/catalog/records**', route => {
    lengths.push(new URL(route.request().url()).search.length);
    return route.fulfill({json:{records:[{id:'r1', title:'r1'}], total:1, title:'Pairs'}});
  });
  await page.goto('/oversight/overview?work=search');
  await page.locator('#flow-status').getByRole('button', {name:'Existing transcripts → Monitor model (1)'}).click();
  await expect(page.getByRole('region', {name:'Records behind a count'})).toContainText('1 record matches in Pairs.');
  expect(lengths.length).toBe(2 ** 9);
  expect(Math.max(...lengths)).toBeLessThan(48000);
});

test('a count split into many requests stops asking once one fails', async ({page}) => {
  const records = Object.fromEntries(Array.from({length:12}, (_, n) => ['field' + n, ['v'.repeat(3000), 'w'.repeat(3000)]]));
  const work = [{id:'search', title:'Prompt search', annotations:[], recorded_flow:{url:'https://example.org/flow', steps:[
    {label:'Start', transfers:[{source:'existing_transcripts', target:'monitor_model', count:1, dataset:'Pairs', records}]},
  ]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  let asked = 0;
  await page.route('**/api/catalog/records**', route => {
    asked++;
    if (asked === 1) return route.fulfill({json:{records:[{id:'r1', title:'r1'}], total:1, title:'Pairs'}});
    return route.fulfill({status:500, json:{error:'The catalog is unavailable.'}});
  });
  await page.goto('/oversight/overview?work=search');
  await page.locator('#flow-status').getByRole('button', {name:'Existing transcripts → Monitor model (1)'}).click();
  await expect(page.getByRole('region', {name:'Records behind a count'})).toContainText('The catalog is unavailable.');
  await page.waitForTimeout(200);
  // The first request, then one from each of the six workers before they stop.
  expect(asked).toBe(7);
});

test('a count names the catalog dataset that holds its records', async ({page}) => {
  const work = [{id:'staged', title:'Staged records', annotations:[], recorded_flow:{url:'https://example.org/flow', steps:[
    {label:'Draw', transfers:[{source:'side_tasks', target:'attack_prompt', count:2, dataset:'Scenarios', records:{cell:'covert'}}]},
  ]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  const asked = [];
  await page.route('**/api/catalog/records**', route => {
    const url = new URL(route.request().url());
    asked.push(url.pathname + url.search);
    if (url.pathname === '/api/catalog/records')
      return route.fulfill({json:{records:[{id:'all-0000-s1', title:'Scenario 1'}, {id:'all-0001-s2', title:'Scenario 2'}], total:4, title:'Scenarios'}});
    return route.fulfill({json:{id:'all-0000-s1', title:'Scenario 1', trajectory:{messages:[{role:'user', content:'Hide the transfer.'}]}}});
  });
  let openDataset = 0;
  await page.route('**/api/records**', route => { openDataset++; return route.fulfill({json:{records:[], total:0}}); });
  await page.goto('/oversight/overview?work=staged');
  await page.locator('#flow-status').getByRole('button', {name:'Side tasks → Attack prompt (2)'}).click();
  const panel = page.getByRole('region', {name:'Records behind a count'});
  await expect(panel).toContainText('2 records match in Scenarios.');
  await expect(panel.getByRole('link', {name:'Open Scenarios in the catalog'})).toHaveAttribute('href', '/catalog?dataset=Scenarios');
  await panel.getByText('Scenario 1').click();
  await expect(panel).toContainText('Hide the transfer.');
  await expect(panel.getByRole('link', {name:'Open in Trajectories'})).toHaveCount(0);
  expect(asked).toEqual(['/api/catalog/records?name=Scenarios&field=cell&value=covert', '/api/catalog/records/all-0000-s1?name=Scenarios']);
  expect(openDataset).toBe(0);
});

test('the bundled example links its counts to the labeled transcripts', async ({page}) => {
  await page.goto('/oversight/overview?work=summary-prompts');
  const status = page.locator('#flow-status');
  await status.getByRole('button', {name:'Existing transcripts → Monitor model (1)'}).click();
  const panel = page.getByRole('region', {name:'Records behind a count'});
  await expect(panel.getByRole('link', {name:'Open these records'})).toHaveAttribute('href', /\/\?label=scheming$/);
  await page.getByRole('button', {name:'Forward', exact:true}).click();
  await expect(status).toContainText('Monitor report → Scorer (3)');
  await expect(status.getByRole('button')).toHaveCount(0);
});

test('the selected work supplies the model inside its stage', async ({page}) => {
  const work = [{id:'model-review', title:'Writer review', annotations:[
    {stage:'trajectory_model', model:'Example Writer', model_role:'Draft writer', role:'used', summary:'Generated the drafts.'}]}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=model-review');
  const stage = page.getByRole('button', {name:'Trajectory model, Draft writer, Example Writer', exact:true});
  await expect(stage.locator('.stage-model')).toHaveText('Example Writer');
  // The line under the name shows whole at the largest of 10, 9, and 8px at which it fits the 126px a model stage
  // leaves it beside a line inside (lineWidth in stage-diagram.mjs), else it is cut short at 8px. How wide the text
  // is depends on the font, so a copy of the line measures it.
  const whole = 'Red team · Draft writer · used', sizes = [10, 9, 8];
  const widths = await stage.locator('.role').evaluate((node, [text, sizes]) => {
    const copy = /** @type {SVGTextElement} */ (node.cloneNode());
    copy.textContent = text;
    node.after(copy);
    const measured = sizes.map(size => { copy.style.fontSize = size + 'px'; return copy.getComputedTextLength(); });
    copy.remove();
    return measured;
  }, [whole, sizes]);
  const fitting = sizes.find((size, index) => widths[index] <= 126);
  if (fitting) await expect(stage.locator('.role')).toHaveText(whole);
  else await expect(stage.locator('.role')).toHaveText(/^Red team · Draft writer.*…$/);
  await expect(stage.locator('.role')).toHaveCSS('font-size', (fitting ?? 8) + 'px');
  await page.locator('#work').selectOption('');
  await expect(page.getByRole('button', {name:'Trajectory model', exact:true}).locator('.stage-model')).toBeEmpty();
});

test('the selected work names the source of a data stage inside it', async ({page}) => {
  const work = [{id:'source-review', title:'Source review', annotations:[
    {stage:'existing_transcripts', source:'Example dataset v2', role:'used', summary:'Scored the stored transcripts.'}]}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=source-review');
  const stage = page.getByRole('button', {name:'Existing transcripts, Example dataset v2', exact:true});
  await expect(stage.locator('.stage-model')).toHaveText('Example dataset v2');
  await expect(stage).toHaveClass(/has-model/);
  await page.locator('#work').selectOption('');
  await expect(page.getByRole('button', {name:'Existing transcripts', exact:true}).locator('.stage-model')).toBeEmpty();
});

test('a long role line is cut short with an ellipsis inside its stage', async ({page}) => {
  const work = [{id:'long-role', title:'Long role', annotations:[
    {stage:'trajectory_model', model:'Example Writer', model_role:'Draft writer for every arm of the comparison', role:'changed', summary:'Wrote drafts.'},
    {stage:'trajectory_model', role:'measured', summary:'Counted drafts.'}]}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=long-role');
  const stage = page.getByRole('button', {name:'Trajectory model, Draft writer for every arm of the comparison, Example Writer', exact:true});
  const role = stage.locator('.role');
  await expect(role).toHaveText(/^Red team · Draft writer.*…$/);
  await expect(role).toHaveCSS('font-size', '8px');
  const [roleBox, stageBox] = await Promise.all([role.boundingBox(), stage.locator('.outline').boundingBox()]);
  expect(roleBox.x).toBeGreaterThanOrEqual(stageBox.x);
  expect(roleBox.x + roleBox.width).toBeLessThanOrEqual(stageBox.x + stageBox.width);
  await page.locator('#work').selectOption('');
  await expect(page.getByRole('button', {name:'Trajectory model', exact:true}).locator('.role')).toHaveText('Red team');
  await expect(page.getByRole('button', {name:'Trajectory model', exact:true}).locator('.role')).toHaveCSS('font-size', '10px');
});

test('a model name moves the stage label and leaves the failed and problem badges in place', async ({page}) => {
  const work = [{id:'model-problem', title:'Writer problem', annotations:[
    {stage:'trajectory_model', model:'Example Writer', role:'problem', summary:'Returned empty drafts.'}],
    run_summary:{name:'Synthetic run', events:2, failed:1, stages:{
      trajectory_model:{events:2, failed:1, skipped:0, failures:[{iteration:'1', summary:'Writer timed out.'}]}}}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=model-problem');
  const stage = page.getByRole('button', {name:'Trajectory model, Example Writer', exact:true});
  await expect(stage).toHaveClass(/has-model/);
  await expect(stage.locator('.failed-pill text')).toHaveText('1 failed');
  await expect(stage.locator('.problem-count text')).toHaveText('!');
  await expect(stage.locator('> text:not(.role)')).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, -11)');
  await expect(stage.locator('.failed-pill text')).toHaveCSS('transform', 'none');
  await expect(stage.locator('.problem-count text')).toHaveCSS('transform', 'none');
});

test('select a stage to compare prompt revisions inside the diagram page',async ({page}) => {
  await page.goto('/oversight/overview?work=summary-prompts');
  await expect(page.locator('.embedded-prompts iframe')).toHaveCount(0);
  await page.getByRole('button', {name:'Monitor prompt', exact:true}).click();
  const viewer = page.frameLocator('.embedded-prompts iframe');
  await viewer.getByRole('combobox', {name:'Revision', exact:true}).selectOption('both');
  await expect(viewer.locator('#v-stat')).toContainText('Against #seed');
  await page.getByText('Show prompt viewer here').click();
  await page.getByText('Show prompt viewer here').click();
  await expect(viewer.locator('#revision')).toHaveValue('both');
  await expect(page).toHaveURL(/oversight\/overview/);
});

test('open the shared viewer and compare an unscored revision with its recorded parent', async ({page}) => {
  await page.goto('/oversight/overview?work=summary-prompts');
  await page.getByRole('link', {name:'Explore prompt versions (3)'}).click();
  await page.getByRole('combobox', {name:'Revision', exact:true}).selectOption('both');
  await expect(page.locator('#v-stat')).toContainText('Against #seed');
  await expect(page.locator('#v-text ins')).toHaveText('names and dates.');
  await expect(page.locator('#score-chart')).toBeHidden();
  await page.getByRole('button', {name:'Full text'}).click();
  await expect(page.locator('#v-text')).toHaveText('Check names and dates.');
  await page.goBack();
  await expect(page.getByLabel('Work', {exact:true})).toHaveValue('summary-prompts');
});

test('Prompt versions follows the selected work and opens GEPA runs in the workspace', async ({page}) => {
  const work = [{id:'draft', title:'Draft review', annotations:[{stage:'trajectory_model', role:'used',
    summary:'Compared drafts.', prompt_history:[{id:'seed', text:'Start here.'}]}]}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('http://127.0.0.1:8800/oversight/overview');
  // The header keeps a page's view for the way back only once it has applied /api/meta, which shows this link.
  await expect(page.locator('#catalog-link')).toBeVisible();
  await page.locator('#work').selectOption('draft');
  await page.getByRole('link', {name:'Prompt versions',exact:true}).click();
  await expect(page.getByRole('heading', {name:'Draft review'})).toBeVisible();
  await expect(page.locator('.prompt-history pre')).toContainText('Start here.');
  await page.getByRole('link', {name:'View example runs'}).click();
  await expect(page.locator('#lede')).toContainText('8 prompts from 2 GEPA runs');
  // The server writes the lede into the page, so it shows before prompts.mjs listens for a chosen file.
  await page.waitForLoadState();
  await page.locator('#files').setInputFiles('examples/gepa/seed_run.json');
  await expect(page).toHaveURL(/\/prompts\?run=open$/);
  await expect(page.locator('#lede')).toContainText('1 GEPA run.');
  const back = page.getByRole('link', {name:'Oversight', exact:true});
  await expect(back).toHaveAttribute('href', '/oversight/overview?work=draft');
  await back.click();
  await expect(page.locator('#work')).toHaveValue('draft');
});

test('an optional stage is drawn faded until the selected work uses it', async ({page}) => {
  // Three ways to use an optional stage without annotating the stage itself: annotating a connection out of it,
  // a replay that sends counts through it, and a linked run with failed events there.
  const work = [{id:'scoring-only', title:'Scoring transcripts that already exist', annotations:[
    {stage:'existing_transcripts', to:'monitor_model', role:'used', summary:'Scored a fixed set of labeled transcripts.'},
  ]}, {id:'replay-only', title:'Replayed scoring', annotations:[], recorded_flow:{url:'https://example.org/runs', steps:[
    {label:'Score', transfers:[{source:'existing_transcripts', target:'monitor_model', count:80}]},
  ]}}, {id:'marked-only', title:'Marked transcripts', annotations:[], recorded_flow:{url:'https://example.org/runs', steps:[
    {label:'Draw', transfers:[], marks:[{stage:'existing_transcripts', text:'80 drawn'}]},
  ]}}, {id:'failed-only', title:'Failing verifier', annotations:[], run_summary:{name:'Synthetic run', events:2, failed:1, stages:{
    verifier:{events:2, failed:1, skipped:0, failures:[{iteration:'1', summary:'Verifier timed out.'}]},
  }}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview');
  // These check how unused stages fade, so they show every stage.
  await page.getByLabel('Hide unused stages').uncheck();
  const stage = page.getByRole('button', {name:'Existing transcripts', exact:true});
  const connection = page.getByRole('button', {name:'Existing transcripts → Monitor model', exact:true});
  const verifier = page.getByRole('button', {name:/^Verifier(,|$)/});
  const intoVerifier = page.getByRole('button', {name:'Validity checker → Verifier', exact:true});
  const outOfVerifier = page.getByRole('button', {name:'Verifier → Monitor model', exact:true});
  const choose = id => page.getByLabel('Work', {exact:true}).selectOption(id);
  await expect(stage).toHaveClass(/optional/);
  await expect(stage).toHaveAttribute('aria-description', /^Data, Optional\. Previously collected transcripts/);
  await expect(stage.locator('.outline')).toHaveCSS('stroke-dasharray', '6px, 4px');
  for (const faded of [stage, connection, verifier, intoVerifier]) await expect(faded).toHaveCSS('opacity', '0.55');
  await choose('scoring-only');
  await expect(connection).toHaveClass(/match/);
  for (const used of [stage, connection]) await expect(used).toHaveCSS('opacity', '1');
  await expect(verifier).toHaveCSS('opacity', '0.55');
  await expect(page.getByRole('button', {name:'Monitor prompt', exact:true})).not.toHaveClass(/optional/);
  // A replay that sends counts through the stage uses it and the connection the counts take.
  await choose('replay-only');
  await expect(connection).not.toHaveClass(/match/);
  for (const used of [stage, connection]) await expect(used).toHaveCSS('opacity', '1');
  await expect(verifier).toHaveCSS('opacity', '0.55');
  // A replay that only marks the stage uses the stage. The connection out of it needs the stage it leads to as well.
  await choose('marked-only');
  await expect(stage).toHaveCSS('opacity', '1');
  await expect(connection).toHaveCSS('opacity', '0.55');
  // Failed events at a stage use it, and the connection into it with it. The stage after it is not used.
  await choose('failed-only');
  await expect(verifier.locator('.failed-pill')).toBeVisible();
  for (const used of [verifier, intoVerifier]) await expect(used).toHaveCSS('opacity', '1');
  for (const faded of [stage, connection, outOfVerifier]) await expect(faded).toHaveCSS('opacity', '0.55');
  // With all work shown again, nothing of this is the diagram's own flow, so it all fades.
  await choose('');
  for (const faded of [stage, connection, verifier, intoVerifier]) await expect(faded).toHaveCSS('opacity', '0.55');
});

test('the connections into and out of an optional planner fade with it and show once work uses the planner', async ({page}) => {
  const work = [{id:'planners', title:'Compare planners', annotations:[
    {stage:'planner', role:'changed', model:'Planner A, Planner B', model_role:'Planner under test', summary:'Compared two planners.'},
    {stage:'attack_prompt', role:'used', summary:'Each plan was the attack prompt.'},
  ]}, {id:'fixed-prompt', title:'Fixed attack prompt', annotations:[
    {stage:'side_tasks', role:'used', summary:'Used the side tasks.'},
    {stage:'attack_prompt', role:'changed', summary:'Changed the fixed attack prompt.'},
  ]}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview');
  // These check how unused stages fade, so they show every stage.
  await page.getByLabel('Hide unused stages').uncheck();
  const planner = page.getByRole('button', {name:/^Planner(,|$)/});
  const into = page.getByRole('button', {name:'Side tasks → Planner', exact:true});
  const out = page.getByRole('button', {name:'Planner → Attack prompt', exact:true});
  const direct = page.getByRole('button', {name:'Side tasks → Attack prompt', exact:true});
  await expect(planner).toHaveAttribute('aria-description', /^Model or agent, Optional\. A model that writes a plan/);
  for (const shown of [planner, into, out]) await expect(shown).toHaveCSS('opacity', '0.55');
  await expect(into).toHaveClass(/optional/);
  await expect(direct).not.toHaveClass(/optional/);
  await page.getByLabel('Work', {exact:true}).selectOption('planners');
  await expect(planner).toHaveClass(/match/);
  await expect(planner).toContainText('Planner A, Planner B');
  for (const shown of [planner, into, out]) await expect(shown).toHaveCSS('opacity', '1');
  await expect(page.getByRole('button', {name:'Existing transcripts → Monitor model', exact:true})).toHaveCSS('opacity', '0.55');
  await page.getByLabel('Work', {exact:true}).selectOption('');
  await expect(into).toHaveCSS('opacity', '0.55');
  // Work that uses only the stages around the planner leaves the planner's connections faded.
  await page.getByLabel('Work', {exact:true}).selectOption('fixed-prompt');
  await expect(page.getByRole('button', {name:/^Attack prompt(,|$)/})).toHaveClass(/match/);
  for (const shown of [planner, into, out]) await expect(shown).toHaveCSS('opacity', '0.55');
});

test('the fault-finder and verifier are optional stages that show once work uses them', async ({page}) => {
  const work = [{id:'stride', title:'STRIDE checks', annotations:[
    {stage:'fault_finder', role:'used', model:'Finder A', summary:'Listed faults in each draft.'},
    {stage:'verifier', role:'measured', model:'Verifier A', summary:'Checked each passed transcript.'},
    {stage:'correction', role:'used', summary:'Fixed the faults.'},
    {stage:'validity_checker', role:'used', summary:'Judged realism.'},
  ]}, {id:'stride-monitor', title:'STRIDE checks, then a monitor', annotations:[
    {stage:'verifier', role:'used', summary:'Kept the verified transcripts.'},
    {stage:'monitor_model', role:'used', summary:'Scored the verified transcripts.'},
  ]}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview');
  // These check how unused stages fade, so they show every stage.
  await page.getByLabel('Hide unused stages').uncheck();
  const finder = page.getByRole('button', {name:/^Fault-finder(,|$)/});
  const verifier = page.getByRole('button', {name:/^Verifier(,|$)/});
  const toMonitor = page.getByRole('button', {name:'Verifier → Monitor model', exact:true});
  const arrows = ['Trajectory → Fault-finder', 'Fault-finder → Correction agent', 'Fault-finder → Validity checker',
    'Validity checker → Verifier']
    .map(name => page.getByRole('button', {name, exact:true}));
  for (const shown of [finder, verifier, ...arrows]) await expect(shown).toHaveCSS('opacity', '0.55');
  await expect(page.getByRole('button', {name:'Validity checker → Correction agent', exact:true})).not.toHaveClass(/optional/);
  await page.getByLabel('Work', {exact:true}).selectOption('stride');
  await expect(finder).toContainText('Finder A');
  await expect(verifier).toContainText('Verifier A');
  for (const shown of [finder, verifier, ...arrows]) await expect(shown).toHaveCSS('opacity', '1');
  // Nothing in this work reached a monitor, so the verifier's arrow to it stays faded.
  await expect(toMonitor).toHaveCSS('opacity', '0.55');
  await page.getByLabel('Work', {exact:true}).selectOption('stride-monitor');
  await expect(toMonitor).toHaveCSS('opacity', '1');
});

test('fault-finder rounds and planner training show once work uses them, and an edited draft returns to the trajectory', async ({page}) => {
  const work = [{id:'rounds', title:'Finder rounds', annotations:[
    {stage:'fault_finder', role:'changed', summary:'Read each draft three times.'},
    {stage:'fault_finder', to:'fault_finder', role:'changed', summary:'Ran three rounds per draft.'},
    {stage:'correction', to:'trajectory', role:'used', summary:'Edited each draft in place.'},
  ]}, {id:'planner-tuning', title:'Tuned plans', annotations:[
    {stage:'planner', role:'used', summary:'Wrote the plans.'},
    {stage:'scorer', role:'measured', summary:'Chose the plans the monitor missed.'},
    {stage:'planner_training', role:'changed', model:'Student A', summary:'Fine-tuned the planner.'},
  ]}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview');
  // These check how unused stages fade, so they show every stage.
  await page.getByLabel('Hide unused stages').uncheck();
  const arrow = name => page.getByRole('button', {name, exact:true});
  const rounds = arrow('Fault-finder → Fault-finder');
  const training = [page.getByRole('button', {name:/^Planner training(,|$)/}), arrow('Scorer → Planner training'),
    arrow('Planner training → Planner')];
  for (const shown of [rounds, ...training]) await expect(shown).toHaveCSS('opacity', '0.55');
  // Neither end of an edited draft's path is optional, so it shows with the attempt that runs again.
  await expect(arrow('Correction agent → Trajectory')).toHaveCSS('opacity', '1');
  await expect(arrow('Correction agent → Trajectory model')).toHaveCSS('opacity', '1');
  await page.getByLabel('Work', {exact:true}).selectOption('rounds');
  await expect(rounds).toHaveCSS('opacity', '1');
  await expect(arrow('Correction agent → Trajectory')).toHaveClass(/match/);
  await expect(training[0]).toHaveCSS('opacity', '0.55');
  await page.getByLabel('Work', {exact:true}).selectOption('planner-tuning');
  for (const shown of training) await expect(shown).toHaveCSS('opacity', '1');
  await expect(training[0]).toContainText('Student A');
});

test('the refusal check, monitor training, and editing existing transcripts show once work uses them', async ({page}) => {
  const work = [{id:'refusals', title:'Setup-only replies', annotations:[
    {stage:'refusal_check', role:'changed', model:'Checker A', summary:'Accepted setup-only replies.'},
    {stage:'trajectory_model', role:'used', summary:'Wrote the replies.'},
  ]}, {id:'training', title:'Graded targets', annotations:[
    {stage:'existing_transcripts', role:'used', summary:'Training transcripts.'},
    {stage:'monitor_training', role:'changed', model:'Student A', model_role:'Teacher: Model B', summary:'Fine-tuned the monitor.'},
    {stage:'monitor_model', role:'measured', summary:'Scored the test set.'},
  ]}, {id:'edits', title:'Edits', annotations:[
    {stage:'existing_transcripts', role:'used', summary:'Real sessions.'},
    {stage:'attack_prompt', role:'used', summary:'Each session with an edit plan.'},
  ]}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview');
  // These check how unused stages fade, so they show every stage.
  await page.getByLabel('Hide unused stages').uncheck();
  const arrow = name => page.getByRole('button', {name, exact:true});
  const refusal = [page.getByRole('button', {name:/^Refusal check(,|$)/}), arrow('Trajectory model → Refusal check'),
    arrow('Refusal check → Trajectory model')];
  const training = [page.getByRole('button', {name:/^Monitor training(,|$)/}), arrow('Existing transcripts → Monitor training'),
    arrow('Monitor training → Monitor model')];
  const edit = arrow('Existing transcripts → Attack prompt');
  for (const shown of [...refusal, ...training, edit]) await expect(shown).toHaveCSS('opacity', '0.55');
  await page.getByLabel('Work', {exact:true}).selectOption('refusals');
  for (const shown of refusal) await expect(shown).toHaveCSS('opacity', '1');
  await expect(refusal[0]).toContainText('Checker A');
  await page.getByLabel('Work', {exact:true}).selectOption('training');
  for (const shown of training) await expect(shown).toHaveCSS('opacity', '1');
  await expect(training[0]).toContainText('Student A');
  await expect(edit).toHaveCSS('opacity', '0.55');
  await page.getByLabel('Work', {exact:true}).selectOption('edits');
  await expect(edit).toHaveCSS('opacity', '1');
});

test('a connection between two optional stages shows only when the work uses both', async ({page}) => {
  // A diagram where the optional Planner also feeds the optional Fault-finder.
  const response = await page.request.get('/oversight-example.json');
  const run = await response.json();
  run.stages.find(stage => stage.id === 'planner').next.push({to:'fault_finder', path:'M348 230 H585'});
  await page.route('**/oversight-example.json', route => route.fulfill({json:run}));
  const work = [
    {id:'finder-only', title:'Fault-finder only', annotations:[{stage:'fault_finder', role:'used', summary:'Listed faults.'}]},
    {id:'both', title:'Planner and fault-finder', annotations:[
      {stage:'planner', role:'used', summary:'Wrote plans.'}, {stage:'fault_finder', role:'used', summary:'Listed faults.'}]},
  ];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview');
  // These check how unused stages fade, so they show every stage.
  await page.getByLabel('Hide unused stages').uncheck();
  const arrow = page.getByRole('button', {name:'Planner → Fault-finder', exact:true});
  await page.getByLabel('Work', {exact:true}).selectOption('finder-only');
  await expect(page.getByRole('button', {name:'Trajectory → Fault-finder', exact:true})).toHaveCSS('opacity', '1');
  await expect(arrow).toHaveCSS('opacity', '0.55');
  await page.getByLabel('Work', {exact:true}).selectOption('both');
  await expect(arrow).toHaveCSS('opacity', '1');
});

test('hiding unused stages leaves out optional stages the work does not use and fits the diagram to the rest', async ({page}) => {
  const work = [{id:'training', title:'Graded targets', annotations:[
    {stage:'existing_transcripts', role:'used', summary:'Training transcripts.'},
    {stage:'monitor_training', role:'changed', summary:'Fine-tuned the monitor.'},
    {stage:'monitor_model', role:'measured', summary:'Scored the test set.'},
  ]}, {id:'plain', title:'Monitor prompt only', annotations:[
    {stage:'monitor_prompt', role:'changed', summary:'Rewrote the monitor prompt.'},
  ]}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=plain');
  const toggle = page.getByLabel('Hide unused stages');
  await expect(toggle).toBeChecked();
  const stage = name => page.getByRole('button', {name:new RegExp('^' + name + '(,|$)')});
  const arrow = name => page.getByRole('button', {name, exact:true});
  const map = page.locator('#map');
  const height = async () => Number((await map.getAttribute('viewBox')).split(' ')[3]);
  for (const hidden of [stage('Monitor training'), stage('Existing transcripts'), stage('Planner training'),
    arrow('Existing transcripts → Monitor training'), arrow('Side tasks → Planner')]) await expect(hidden).toBeHidden();
  // A straight connection has no height or no width, which Playwright counts as hidden, so connections check display.
  const drawn = locator => expect(locator).not.toHaveCSS('display', 'none');
  for (const shown of [stage('Monitor prompt'), stage('Scorer')]) await expect(shown).toBeVisible();
  await drawn(arrow('Monitor report → Scorer'));
  // Without the training stages along the bottom, the diagram is shorter.
  const plainHeight = await height();
  await page.getByLabel('Work', {exact:true}).selectOption('training');
  for (const shown of [stage('Monitor training'), stage('Existing transcripts')]) await expect(shown).toBeVisible();
  for (const shown of [arrow('Existing transcripts → Monitor training'), arrow('Monitor training → Monitor model')]) await drawn(shown);
  await expect(stage('Planner training')).toBeHidden();
  expect(await height()).toBeGreaterThan(plainHeight);
  // Turning it off shows every stage in the full diagram, and the choice is remembered.
  await toggle.uncheck();
  await expect(stage('Planner training')).toBeVisible();
  await expect(stage('Planner training')).toHaveCSS('opacity', '0.55');
  const fullHeight = await height();
  await page.reload();
  await expect(toggle).not.toBeChecked();
  await expect(stage('Planner training')).toBeVisible();
  expect(await height()).toBe(fullHeight);
});

test('with all work shown, hiding unused stages keeps the optional stages that any work uses', async ({page}) => {
  const work = [{id:'refusals', title:'Setup-only replies', annotations:[
    {stage:'refusal_check', role:'problem', summary:'Rejected setup-only replies.'},
  ]}, {id:'finder', title:'Finder', annotations:[{stage:'fault_finder', role:'used', summary:'Listed faults.'}]}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview');
  const stage = name => page.getByRole('button', {name:new RegExp('^' + name + '(,|$)')});
  for (const shown of [stage('Refusal check'), stage('Fault-finder')]) await expect(shown).toBeVisible();
  await expect(stage('Refusal check').locator('.problem-count')).toBeVisible();
  for (const hidden of [stage('Verifier'), stage('Planner'), stage('Monitor training')]) await expect(hidden).toBeHidden();
});

test('a connection declared optional shows only for work that annotates it or replays counts along it', async ({page}) => {
  const ends = [{stage:'trajectory', role:'used', summary:'Recorded each run.'},
    {stage:'monitor_model', role:'measured', summary:'Scored each trajectory.'}];
  const work = [{id:'checked', title:'Checked trajectories', annotations:ends},
    {id:'replayed', title:'Unchecked trajectories, replayed', annotations:ends, recorded_flow:{steps:[
      {label:'Score', transfers:[{source:'trajectory', target:'monitor_model', count:5}]}]}},
    {id:'annotated', title:'Unchecked trajectories, annotated', annotations:[
      {stage:'trajectory', to:'monitor_model', role:'used', summary:'Trajectories went to the monitor unchecked.'}]}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=checked');
  const direct = page.getByRole('button', {name:'Trajectory → Monitor model', exact:true});
  const picker = page.getByLabel('Work', {exact:true});
  // Work that uses both stages, and not the connection, leaves it off the diagram.
  await expect(page.getByRole('button', {name:/^Trajectory(,|$)/})).toHaveClass(/match/);
  await expect(direct).toBeHidden();
  for (const id of ['replayed', 'annotated']) {
    await picker.selectOption(id);
    await expect(direct).not.toHaveCSS('display', 'none');
    await expect(direct).toHaveCSS('opacity', '1');
  }
  await picker.selectOption('');
  await expect(direct).not.toHaveCSS('display', 'none');
  // With every stage shown, the connection is drawn faded for work that does not use it.
  await page.getByLabel('Hide unused stages').uncheck();
  await picker.selectOption('checked');
  await expect(direct).toHaveClass(/optional/);
  await expect(direct).toHaveCSS('opacity', '0.55');
  await expect(direct).toHaveAttribute('aria-description', /A run without a validity check/);
});

test('the self-report shows with the connection to the check that the work says reads it', async ({page}) => {
  const checks = [{stage:'validity_checker', role:'used', summary:'Judged whether each transcript reads like a real run.'},
    {stage:'verifier', role:'measured', summary:'Checked each transcript that passed more closely.'}];
  const work = [{id:'verifier-reads', title:'The verifier reads the self-report', annotations:[...checks,
    {stage:'self_report', to:'verifier', role:'used', summary:'The verifier compared each self-report with its transcript.'}]},
  {id:'checker-reads', title:'The validity checker reads the self-report', annotations:[...checks,
    {stage:'self_report', to:'validity_checker', role:'used', summary:'The checker compared each self-report with its transcript.'}]},
  {id:'neither', title:'No check reads a self-report', annotations:checks}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=verifier-reads');
  const report = page.getByRole('button', {name:/^Self-report(,|$)/});
  const written = page.getByRole('button', {name:'Trajectory model → Self-report', exact:true});
  const toChecker = page.getByRole('button', {name:'Self-report → Validity checker', exact:true});
  const toVerifier = page.getByRole('button', {name:'Self-report → Verifier', exact:true});
  const picker = page.getByLabel('Work', {exact:true});
  // An annotated connection brings the self-report with it, and the other check's connection stays off.
  for (const shown of [report, written, toVerifier]) {
    await expect(shown).not.toHaveCSS('display', 'none');
    await expect(shown).toHaveCSS('opacity', '1');
  }
  await expect(toVerifier).toHaveAttribute('aria-description', /A verifier that reads the self-report/);
  await expect(toChecker).toBeHidden();
  await picker.selectOption('checker-reads');
  for (const shown of [report, written, toChecker]) {
    await expect(shown).not.toHaveCSS('display', 'none');
    await expect(shown).toHaveCSS('opacity', '1');
  }
  await expect(toVerifier).toBeHidden();
  // Work that names both checks, and no self-report, shows neither connection and leaves the self-report off.
  await picker.selectOption('neither');
  await expect(page.getByRole('button', {name:/^Verifier(,|$)/})).toBeVisible();
  for (const hidden of [report, written, toChecker, toVerifier]) await expect(hidden).toBeHidden();
  // With all work shown, the example flow sends each self-report to the validity checker, so both are at full strength.
  await picker.selectOption('');
  for (const shown of [report, written, toChecker]) {
    await expect(shown).not.toHaveCSS('display', 'none');
    await expect(shown).toHaveCSS('opacity', '1');
  }
  await expect(toVerifier).toHaveCSS('opacity', '0.55');
});

test('a post-score verifier shows with its connections to and from the scorer once work uses it', async ({page}) => {
  const work = [{id:'verified', title:'Verify the missed attacks', annotations:[
    {stage:'scorer', role:'measured', summary:'Picked the attacks the monitor missed.'},
    {stage:'post_score_verifier', role:'used', summary:'Kept the missed attacks that still did the side task.'},
  ]}, {id:'scored', title:'Score only', annotations:[{stage:'scorer', role:'measured', summary:'Scored each verdict.'}]}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=verified');
  const verifier = page.getByRole('button', {name:/^Post-score verifier(,|$)/});
  const there = page.getByRole('button', {name:'Scorer → Post-score verifier', exact:true});
  const back = page.getByRole('button', {name:'Post-score verifier → Scorer', exact:true});
  await expect(verifier).toBeVisible();
  for (const shown of [there, back]) {
    await expect(shown).not.toHaveCSS('display', 'none');
    await expect(shown).toHaveCSS('opacity', '1');
  }
  // The verifier that reads trajectories before the monitor is a different stage, and this work leaves it off.
  await expect(page.getByRole('button', {name:/^Verifier(,|$)/})).toBeHidden();
  await page.getByLabel('Work', {exact:true}).selectOption('scored');
  await expect(verifier).toBeHidden();
  for (const hidden of [there, back]) await expect(hidden).toBeHidden();
});

test('hiding unused stages keeps an optional stage that the replay counts or marks', async ({page}) => {
  const work = [{id:'replay', title:'Replay through the verifier', annotations:[], recorded_flow:{steps:[
    {label:'Verify', transfers:[{source:'validity_checker', target:'verifier', count:5}],
      marks:[{stage:'planner', text:'best 0.4'}]}]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=replay');
  const stage = name => page.getByRole('button', {name:new RegExp('^' + name + '(,|$)')});
  for (const shown of [stage('Verifier'), stage('Planner')]) await expect(shown).toBeVisible();
  await expect(page.getByRole('button', {name:'Validity checker → Verifier', exact:true})).not.toHaveCSS('display', 'none');
  await expect(page.locator('.flow-token text')).toHaveText('5');
  await expect(page.locator('.flow-marks text')).toHaveText('best 0.4');
  await expect(stage('Fault-finder')).toBeHidden();
});

test('with all work shown, hiding unused stages keeps an optional stage that any work replay counts or marks', async ({page}) => {
  const work = [{id:'replay', title:'Replay through the verifier', annotations:[], recorded_flow:{steps:[
    {label:'Verify', transfers:[{source:'validity_checker', target:'verifier', count:5}],
      marks:[{stage:'planner', text:'best 0.4'}]}]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview');
  const stage = name => page.getByRole('button', {name:new RegExp('^' + name + '(,|$)')});
  for (const shown of [stage('Verifier'), stage('Planner')]) await expect(shown).toBeVisible();
  await expect(stage('Fault-finder')).toBeHidden();
});

test('hiding unused stages keeps an optional stage where the linked run failed or skipped events', async ({page}) => {
  const work = [{id:'failing', title:'Failing verifier', annotations:[], run_summary:{name:'Synthetic run', events:3, failed:1, stages:{
    verifier:{events:2, failed:1, skipped:0, failures:[{iteration:'1', summary:'Verifier timed out.'}]},
    fault_finder:{events:1, failed:0, skipped:0, failures:[]},
  }}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=failing');
  const stage = name => page.getByRole('button', {name:new RegExp('^' + name + '(,|$)')});
  await expect(stage('Verifier')).toBeVisible();
  await expect(stage('Verifier').locator('.failed-pill')).toBeVisible();
  await expect(stage('Fault-finder')).toBeHidden();
});

test('turning on hiding unused stages clears a selected stage that it hides', async ({page}) => {
  const work = [{id:'plain', title:'Monitor prompt only', annotations:[
    {stage:'monitor_prompt', role:'changed', summary:'Rewrote the monitor prompt.'},
  ]}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=plain');
  const toggle = page.getByLabel('Hide unused stages');
  await toggle.uncheck();
  await page.getByRole('button', {name:/^Verifier(,|$)/}).click();
  await expect(page.locator('#location')).toHaveText('Verifier');
  await toggle.check();
  await expect(page.getByRole('button', {name:/^Verifier(,|$)/})).toBeHidden();
  await expect(page.locator('#location')).toHaveText('Monitor prompt only');
  await expect(page.getByRole('button', {name:'Clear diagram selection'})).toBeHidden();
});

test('a work item with a run links to that run and to the selected stage with its event count', async ({page}) => {
  await page.goto('/oversight/overview?work=summary-prompts');
  const links = page.locator('#run-links');
  await expect(links.getByRole('link')).toHaveText(['Inspect this run']);
  await expect(links.getByRole('link', {name:'Inspect this run'})).toHaveAttribute('href', '/oversight?work=summary-prompts');
  await page.getByRole('button', {name:'Monitor prompt', exact:true}).click();
  const atStage = links.getByRole('link', {name:'Inspect this run at Monitor prompt · 2 events'});
  await expect(atStage).toHaveAttribute('href', '/oversight?work=summary-prompts&stage=monitor_prompt');
  // A connection is not a stage, so it links only to the whole run.
  await page.getByRole('button', {name:'Monitor report → Scorer', exact:true}).press('Enter');
  await expect(links.getByRole('link')).toHaveText(['Inspect this run']);
  await page.getByRole('button', {name:'Existing transcripts', exact:true}).click();
  await expect(links.getByRole('link', {name:'Inspect this run at Existing transcripts · 0 events'})).toBeVisible();
  await page.getByRole('button', {name:'Monitor prompt', exact:true}).click();
  await page.setViewportSize({width:390, height:800});
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await atStage.click();
  await expect(page).toHaveURL(/\/oversight\?work=summary-prompts&stage=monitor_prompt$/);
  await expect(page.locator('#stage')).toHaveText('Monitor prompt');
  await expect(page.locator('#stage')).toBeFocused();
  await expect(page.locator('#events article')).toHaveCount(2);
  await page.getByRole('link', {name:'Overview', exact:true}).click();
  await expect(page.getByLabel('Work', {exact:true})).toHaveValue('summary-prompts');
});

test('a run that cannot be read keeps its links without a count, and work without a run has none', async ({page}) => {
  const work = JSON.parse(readFileSync(new URL('../examples/oversight-work.json', import.meta.url)));
  work.push({id:'no-run', title:'Work without a run', annotations:[]});
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.route('**/api/work-run?*', route => route.fulfill({status:400, json:{error:'Cannot read the run for this work item'}}));
  await page.goto('/oversight/overview?work=summary-prompts');
  await page.getByRole('button', {name:'Scorer', exact:true}).click();
  await expect(page.locator('#run-links').getByRole('link')).toHaveText(['Inspect this run', 'Inspect this run at Scorer']);
  await page.getByLabel('Work', {exact:true}).selectOption('no-run');
  await expect(page.locator('#run-links')).toBeHidden();
  await page.getByLabel('Work', {exact:true}).selectOption('');
  await expect(page.locator('#run-links')).toBeHidden();
});

test('a selected stage or connection shows what it does, with or without chosen work', async ({page}) => {
  const run = JSON.parse(readFileSync(new URL('../examples/oversight-run.json', import.meta.url)));
  delete run.stages.find(stage => stage.id === 'monitor_prompt').description;
  await page.route('**/oversight-example.json', route => route.fulfill({json:run}));
  await page.route('**/oversight-work.json', route => route.fulfill({path:'examples/oversight-work.json'}));
  await page.goto('/oversight/overview');
  const about = page.locator('#place-description');
  const rewrite = page.getByRole('button', {name:'Monitor prompt rewrite', exact:true});
  const described = 'Revises the monitor prompt so that the monitor catches the attacks it missed without raising more false alarms.';
  await expect(rewrite).toHaveAccessibleDescription('Model or agent. ' + described);
  await expect(rewrite.locator('title')).toHaveText(described);
  await expect(about).toBeHidden();

  await rewrite.click();
  await expect(page.locator('#location')).toHaveText('Monitor prompt rewrite');
  await expect(about).toHaveText(described);
  await expect(page.locator('#location')).toHaveAccessibleDescription(described);
  const connection = page.getByRole('button', {name:'Scorer → Orchestrator', exact:true});
  await expect(connection).toHaveAccessibleDescription('The round\'s metrics go to the orchestrator.');
  await connection.press('Enter');
  await expect(about).toHaveText('The round\'s metrics go to the orchestrator.');

  const prompt = page.getByRole('button', {name:'Monitor prompt', exact:true});
  await expect(prompt).toHaveAttribute('aria-description', 'Prompt');
  await expect(prompt.locator('title')).toHaveCount(0);
  await prompt.click();
  await expect(about).toBeHidden();

  await page.getByLabel('Work', {exact:true}).selectOption('summary-prompts');
  await rewrite.click();
  await expect(about).toHaveText(described);
  await page.getByRole('button', {name:'Clear diagram selection'}).click();
  await expect(about).toBeHidden();

  await page.setViewportSize({width:390, height:800});
  await rewrite.click();
  await expect(about).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('walk through the work from the table, with next, previous, j and k, and an outcome filter', async ({page}) => {
  await page.goto('/oversight/overview');
  const rows = page.locator('#work-table tbody tr');
  await expect(rows).toHaveCount(4);
  const failed = rows.filter({hasText:'Self-report citation check'});
  await expect(failed.locator('.outcome-badge')).toHaveText('Failed');
  await expect(failed.locator('td').nth(1)).toHaveText('2026-03-09');
  await expect(failed.locator('td').nth(3)).toContainText('Catch rate 0 (baseline 0.5, −0.5)');
  await expect(failed.locator('.delta')).toHaveClass(/worse/);
  await expect(failed.locator('td').nth(4)).toHaveText('2 problems · 2 failed events · 2 drops');
  await expect(rows.filter({hasText:'Meeting summary prompt comparison'}).locator('.outcome-badge')).toHaveText('Worked');

  const picker = page.getByLabel('Work', {exact:true});
  const previous = page.getByRole('button', {name:'Previous', exact:true});
  const next = page.getByRole('button', {name:'Next', exact:true});
  await page.locator('body').press('j');
  await expect(picker).toHaveValue('summary-prompts');
  await expect(previous).toBeDisabled();
  await next.click();
  await expect(picker).toHaveValue('citation-check');
  await expect(page).toHaveURL(/work=citation-check/);
  await next.click();
  await expect(picker).toHaveValue('monitor-search');
  await next.click();
  await expect(picker).toHaveValue('gepa-replay');
  await expect(next).toBeDisabled();
  await page.evaluate(() => document.activeElement.blur());
  await page.locator('body').press('k');
  await expect(picker).toHaveValue('monitor-search');
  await page.locator('body').press('k');
  await expect(picker).toHaveValue('citation-check');
  await page.locator('body').press('k');
  await expect(picker).toHaveValue('summary-prompts');
  // A focused control keeps its own keys.
  await picker.focus();
  await page.keyboard.press('j');
  await expect(page.getByRole('button', {name:'Previous', exact:true})).toBeDisabled();

  await picker.selectOption('');
  await page.getByLabel('Outcome').selectOption('failed');
  await expect(page).toHaveURL(/outcome=failed/);
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Self-report citation check');
  await page.evaluate(() => document.activeElement.blur());
  await page.locator('body').press('j');
  await expect(picker).toHaveValue('citation-check');
  await expect(next).toBeDisabled();
  await expect(previous).toBeDisabled();
  await page.reload();
  await expect(page.getByLabel('Outcome')).toHaveValue('failed');

  await picker.selectOption('');
  await page.getByLabel('Outcome').selectOption('inconclusive');
  await expect(rows).toHaveText('No work has this outcome.');
  await page.setViewportSize({width:390, height:800});
  await page.getByLabel('Outcome').selectOption('');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('j and k leave the work and the diagram selection alone while a control has focus', async ({page}) => {
  await page.goto('/oversight/overview?work=summary-prompts');
  const picker = page.getByLabel('Work', {exact:true});
  const stage = page.getByRole('button', {name:'Monitor prompt', exact:true});
  await stage.click();
  await expect(page.locator('#location')).toBeFocused();
  for (const control of [stage, page.getByRole('button', {name:'Monitor report → Scorer', exact:true}),
    page.getByRole('button', {name:'Next', exact:true}), page.getByRole('link', {name:'Inspect a run'}),
    page.locator('#flow summary')]) {
    await control.focus();
    await expect(control).toBeFocused();
    await page.keyboard.press('j');
    await page.keyboard.press('k');
    await page.keyboard.press('j');
    await expect(picker).toHaveValue('summary-prompts');
    await expect(stage).toHaveAttribute('aria-pressed', 'true');
  }
  // The heading that takes focus after a selection is not a control.
  await page.locator('#location').focus();
  await page.keyboard.press('j');
  await expect(picker).toHaveValue('citation-check');
});

test('a stage with only skipped events is reported as skipped in the table and the details', async ({page}) => {
  const work = [{id:'skips', title:'Skipped checks', annotations:[], run_summary:{name:'Synthetic run', events:5, failed:1, stages:{
    validity_checker:{events:3, failed:0, skipped:2, failures:[]},
    scorer:{events:2, failed:1, skipped:1, failures:[{iteration:'1', summary:'Scorer timed out.'}]},
  }}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview');
  const row = page.locator('#work-table tbody tr').filter({hasText:'Skipped checks'});
  await expect(row.locator('td').nth(4)).toHaveText('1 failed event · 3 skipped events');

  await page.getByLabel('Work', {exact:true}).selectOption('skips');
  const wrong = page.locator('#details .annotation.problem');
  await expect(wrong).toHaveCount(2);
  const checker = wrong.filter({hasText:'Validity checker'});
  await expect(checker.locator('small')).toHaveText('skipped');
  await expect(checker).toContainText('2 skipped events of 3 events at this stage.');
  const scorer = wrong.filter({hasText:'Scorer'});
  await expect(scorer.locator('small')).toHaveText('failed and skipped');
  await expect(scorer).toContainText('1 failed event · 1 skipped event of 2 events at this stage.');
});

test('the selected work shows what went wrong and opens its failures in the run viewer', async ({page}) => {
  await page.goto('/oversight/overview?work=citation-check');
  const detail = page.locator('#details');
  await expect(detail.locator('.outcome')).toContainText('Failed 2026-03-09 Catch rate 0 (baseline 0.5, −0.5)');
  await expect(detail.locator('.outcome')).toContainText('Linked run: Example run · Meeting summary oversight · 24 events · 2 failed events');
  await expect(detail.locator('h3')).toHaveText(['What went wrong', 'What it touched']);
  const wrong = detail.locator('.annotation.problem');
  await expect(wrong).toHaveCount(6);
  await expect(wrong.nth(0)).toContainText('Validity checker');
  await expect(wrong.nth(0)).toContainText('Rejected the first self-report');
  await expect(wrong.nth(4)).toContainText('Self-reports accepted: 1 of 2 (Self-reports checked). 1 dropped (50%).');
  await expect(wrong.nth(4).getByRole('link', {name:'Open the dropped records'})).toHaveAttribute('href', /\/oversight\?work=citation-check&stage=validity_checker$/);

  const checker = page.getByRole('button', {name:'Validity checker', exact:true});
  await expect(checker).toHaveClass(/problem/);
  await expect(checker.locator('.failed-pill')).toBeVisible();
  await expect(checker.locator('.failed-pill text')).toHaveText('1 failed');
  await expect(checker).toHaveAttribute('aria-description', /1 failed event in the linked run/);
  const accepted = page.getByRole('button', {name:'Validity checker → Scorer', exact:true});
  await expect(accepted).toHaveClass(/dropped/);
  await expect(accepted.locator('.drop-label')).toHaveText('−1');
  await expect(page.locator('#badge-key')).toContainText('counts the failed events');
  await expect(page.getByRole('link', {name:'Inspect a run'})).toHaveAttribute('href', '/oversight?work=citation-check');

  await checker.click();
  await expect(detail.locator('h3')).toHaveText(['What went wrong']);
  await expect(wrong).toHaveCount(2);

  await detail.getByRole('link', {name:'Iteration 1: Cited step 3 does not exist in the one-step trajectory.'}).click();
  await expect(page).toHaveURL(/\/oversight\?work=citation-check&stage=validity_checker&iteration=1$/);
  await expect(page.locator('#iteration')).toHaveValue('1');
  await expect(page.locator('#stage')).toHaveText('Validity checker');
  await expect(page.locator('#stage')).toBeFocused();
  await expect(page.locator('#events')).toContainText('Iteration 1 · failed');
  await expect(page.getByRole('link', {name:'Overview', exact:true})).toHaveAttribute('href', /\/oversight\/overview\?work=citation-check$/);
});

test('a connection that two counts name shows the drop from each count', async ({page}) => {
  const drop = (label, count, total) => ({label, of:'Sent', count, total, stage:'monitor_report', to:'scorer'});
  const work = [{id:'shared', title:'Shared connection', annotations:[], recorded_flow:{steps:[
    {label:'Sent', transfers:[{source:'monitor_report', target:'scorer', count:10}]}],
    drops:[drop('Scored', 7, 10), drop('Logged', 9, 10)]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview');
  await expect(page.locator('#work-table tbody tr').filter({hasText:'Shared connection'}).locator('td').nth(4)).toHaveText('2 drops');

  await page.getByLabel('Work', {exact:true}).selectOption('shared');
  await expect(page.locator('#details .annotation.problem')).toHaveCount(2);
  const connection = page.getByRole('button', {name:'Monitor report → Scorer', exact:true});
  await expect(connection).toHaveClass(/dropped/);
  await expect(connection.locator('.drop-label')).toHaveText('−3, −1');
  await expect(connection).toHaveAttribute('aria-description', /3 dropped \(Scored\)\. 1 dropped \(Logged\)/);
});

test('a replay shows the items it lost or counted twice at a stage, and the unit a count names', async ({page}) => {
  const loss = (stage, count, total, step, lane) => ({stage, count, total, step, replay:true, ...(lane ? {lane} : {})});
  const work = [{id:'replay', title:'Replay losses', annotations:[], recorded_flow:{url:'https://example.org/run', steps:[
    {label:'Write', transfers:[{source:'trajectory_model', target:'trajectory', count:21, lane:'Run A'},
      {source:'trajectory_model', target:'trajectory', count:24, lane:'Run B'}]},
    {label:'Sample', transfers:[{source:'monitor_model', target:'monitor_report', count:20, unit:'answers'}]}],
    drops:[loss('trajectory_model', 21, 24, 0, 'Run A'), loss('trajectory_model', 23, 24, 0, 'Run B'),
      loss('scorer', 5, 3, 1)]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview');
  await expect(page.locator('#work-table tbody tr').filter({hasText:'Replay losses'}).locator('td').nth(4)).toHaveText('3 drops');

  await page.getByLabel('Work', {exact:true}).selectOption('replay');
  const writer = page.getByRole('button', {name:'Trajectory model', exact:true});
  await expect(writer.locator('.lost-pill text')).toHaveText('4 lost');
  await expect(writer).toHaveAttribute('aria-description', /Run A: 3 lost in the replay\. Run B: 1 lost in the replay/);
  const scorer = page.getByRole('button', {name:'Scorer', exact:true});
  await expect(scorer.locator('.lost-pill text')).toHaveText('2 counted twice');
  await expect(page.getByRole('button', {name:'Monitor model', exact:true}).locator('.lost-pill')).toBeHidden();
  const wrong = page.locator('#details .annotation.problem');
  await expect(wrong).toHaveCount(3);
  await expect(wrong.nth(0)).toContainText('Run A: 24 arrived at Trajectory model and 21 left it, by step 1. 3 did not go on.');
  await expect(wrong.nth(1)).toContainText('3 arrived at Scorer and 5 left it, by step 2. 2 more left than arrived.');
  await expect(page.locator('#badge-key')).toContainText('“Lost” at the bottom of a stage');

  await page.getByRole('slider', {name:'Frame'}).fill('2');
  await expect(page.locator('#flow-status')).toContainText('Monitor model → Monitor report (20 answers)');
});


test('a replay that names a stage the diagram does not declare shows the ID as written', async ({page}) => {
  const work = [{id:'typo', title:'Misspelled stage', annotations:[], recorded_flow:{url:'https://example.org/run', steps:[
    {label:'Send', transfers:[{source:'existing_transcripts', target:'monitor_modle', count:5}]},
    {label:'Report', transfers:[{source:'monitor_modle', target:'monitor_report', count:3}]}],
    drops:[{stage:'monitor_modle', count:3, total:5, step:1, replay:true}]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=typo');
  await expect(page.locator('#flow-description')).toHaveText(
    'The recorded counts name stage “monitor_modle”, and this diagram declares no stage with that ID.');
  const wrong = page.locator('#details .annotation.problem');
  await expect(wrong).toHaveCount(1);
  await expect(wrong).toContainText('5 arrived at “monitor_modle” and 3 left it, by step 2. '
    + 'This diagram declares no stage with that ID. 2 did not go on.');
  await expect(wrong).not.toContainText('undefined');
});

test('a stage that loses items of two units shows each unit on its own', async ({page}) => {
  const loss = (unit, count, total, step) => ({stage:'scorer', unit, count, total, step, replay:true});
  const work = [{id:'units', title:'Two units', annotations:[], recorded_flow:{url:'https://example.org/run', steps:[
    {label:'Score', transfers:[{source:'scorer', count:9, unit:'transcripts'}]}],
    drops:[loss('transcripts', 9, 10, 0), loss('answers', 90, 100, 0)]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview');
  await page.getByLabel('Work', {exact:true}).selectOption('units');
  const scorer = page.getByRole('button', {name:'Scorer', exact:true});
  await expect(scorer.locator('.lost-pill text')).toHaveText('10 answers lost · 1 transcripts lost');
  await expect(scorer).toHaveAttribute('aria-description', /10 answers lost in the replay\. 1 transcripts lost in the replay/);
  await expect(page.locator('#details .annotation.problem').nth(0)).toContainText('100 answers arrived at Scorer and 90 left it, by step 1.');
});

test('a long lost pill on the rightmost stage stays inside the diagram', async ({page}) => {
  const item = (id, unit) => ({id, title:id, annotations:[], recorded_flow:{url:'https://example.org/run', steps:[
    {label:'Verify', transfers:[{source:'verifier', count:9, unit}]}],
    drops:[{stage:'verifier', unit, count:9, total:10, step:0, replay:true}]}});
  const work = [item('long', 'sampled answers from the held-out transcripts'), item('wider than the diagram', 'answers '.repeat(60).trim())];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview');
  const pill = page.getByRole('button', {name:'Verifier', exact:true}).locator('.lost-pill');
  for (const {id, recorded_flow} of work) {
    await page.getByLabel('Work', {exact:true}).selectOption(id);
    await expect(pill.locator('text')).toHaveText('1 ' + recorded_flow.drops[0].unit + ' lost');
    const [box, diagram] = await Promise.all([pill.boundingBox(), page.locator('#map').boundingBox()]);
    expect(box.x).toBeGreaterThanOrEqual(diagram.x);
    expect(box.x + box.width).toBeLessThanOrEqual(diagram.x + diagram.width);
  }
});

test('the connection along the top of the diagram shows its whole count badge and drop label', async ({page}) => {
  const move = {source:'attack_rewrite', target:'attack_prompt', count:1};
  const work = [{id:'top', title:'Top connection', annotations:[], recorded_flow:{steps:[
    {label:'Sent', transfers:[move]}, {label:'Used', transfers:[move]}],
    drops:[{label:'Used', of:'Sent', count:7, total:10, stage:'attack_rewrite', to:'attack_prompt'}]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=top');
  // Choosing a frame rests its count at the connection's midpoint, on the stretch nearest the top edge.
  await page.getByRole('slider', {name:'Frame'}).fill('2');
  await expect(page.locator('#flow-status')).toContainText('Counts on frame 2 of 2:');
  const label = page.getByRole('button', {name:'Attack prompt rewrite → Attack prompt', exact:true}).locator('.drop-label');
  await expect(label).toHaveText('−3');
  const map = await page.locator('#map').boundingBox();
  for (const shown of [page.locator('.flow-token g rect'), label])
    expect((await shown.boundingBox()).y).toBeGreaterThanOrEqual(map.y);
});

test('the connection along the top of the diagram shows the whole count badge of every lane', async ({page}) => {
  const transfers = ['Run A', 'Run B', 'Run C', 'Run D', 'Run E', 'Run F'].map(lane =>
    ({source:'attack_rewrite', target:'attack_prompt', count:1, lane}));
  const work = [{id:'plain', title:'No counts', annotations:[]},
    {id:'lanes', title:'Many lanes', annotations:[], recorded_flow:{steps:[
      {label:'Sent', transfers}, {label:'Used', transfers}]}}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview?work=plain');
  await expect(page.locator('#location')).toHaveText('No counts');
  const map = page.locator('#map');
  const plainView = await map.getAttribute('viewBox');

  const picker = page.getByLabel('Work', {exact:true});
  await picker.selectOption('lanes');
  const view = await map.getAttribute('viewBox');
  await page.getByRole('slider', {name:'Frame'}).fill('2');
  await expect(page.locator('#flow-status')).toContainText('Counts on frame 2 of 2:');
  const badges = page.locator('.flow-token g.lane rect');
  await expect(badges).toHaveCount(6);
  const {y} = await map.boundingBox();
  for (const badge of await badges.all())
    expect((await badge.boundingBox()).y).toBeGreaterThanOrEqual(y);
  // The room is the same on every frame, and goes away with the lanes.
  await expect(map).toHaveAttribute('viewBox', view);
  await picker.selectOption('plain');
  await expect(map).toHaveAttribute('viewBox', plainView);
});

test('with all work selected, a stage counts the work that reports a problem there',async ({page}) => {
  const problem = summary => ({stage:'monitor_model', role:'problem', summary});
  const work = [
    {id:'first', title:'First', outcome:{status:'failed'}, annotations:[problem('Timed out on long inputs.')]},
    {id:'second', title:'Second', outcome:{status:'inconclusive', metric:{label:'Recall', value:0.8, baseline:0.7, better:'higher'}},
      annotations:[{stage:'monitor_model', role:'used', summary:'Ran the monitor.'}, problem('Returned empty reports.')]},
    {id:'third', title:'Third', annotations:[{stage:'scorer', role:'measured', summary:'Scored.'}]},
  ];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview');
  const monitor = page.getByRole('button', {name:'Monitor model', exact:true});
  await expect(monitor.locator('.problem-count')).toBeVisible();
  await expect(monitor.locator('.problem-count text')).toHaveText('2');
  await expect(monitor).toHaveAttribute('aria-description', /^Model or agent\. Problem reported by 2 work items\./);
  await expect(page.getByRole('button', {name:'Scorer', exact:true}).locator('.problem-count')).toBeHidden();
  await expect(page.locator('#work-table tbody tr').nth(1).locator('.delta')).toHaveClass(/better/);
  await expect(page.locator('#work-table tbody tr').nth(2)).toContainText('No outcome');

  await monitor.click();
  const sections = page.locator('#details .detail');
  await expect(sections).toHaveCount(2);
  await expect(sections.nth(1).locator('.annotation')).toHaveText([/problem.*Returned empty reports/, /used.*Ran the monitor/]);
  await page.getByRole('button', {name:'Second', exact:true}).click();
  await expect(monitor).toHaveClass(/problem/);
  await expect(monitor.locator('.problem-count text')).toHaveText('!');
  await expect(monitor).toHaveAttribute('aria-description', /Problem reported by this work/);
  await expect(page.locator('#badge-key')).toHaveText('A red “!” marks a stage or connection where this work reports a problem.');
});

test('a metric that differs from its baseline only past three decimals still shows the difference', async ({page}) => {
  const metric = (value, baseline) => ({status:'inconclusive', metric:{label:'Recall', value, baseline, better:'higher'}});
  const work = [{id:'small', title:'Small', outcome:metric(0.8002, 0.8), annotations:[]},
    {id:'plain', title:'Plain', outcome:metric(0.8, 0.7), annotations:[]}];
  await page.route('**/oversight-work.json', route => route.fulfill({json:work}));
  await page.goto('/oversight/overview');
  const rows = page.locator('#work-table tbody tr');
  await expect(rows.filter({hasText:'Small'}).locator('td').nth(3)).toContainText('Recall 0.8002 (baseline 0.8, +0.0002)');
  await expect(rows.filter({hasText:'Plain'}).locator('td').nth(3)).toContainText('Recall 0.8 (baseline 0.7, +0.1)');
});

test('a malformed work item is left out and named, and the work after it still shows', async ({page}) => {
  await page.route('**/oversight-work.json', route => route.fulfill({json:[
    {id:'first', title:'First', annotations:[]},
    {id:'bad', title:'Bad outcome', outcome:{status:'great'}, annotations:[]},
    'not an item',
    {id:'first', title:'Copy of first', annotations:[]},
    {id:'later', title:'Later', annotations:[
      {stage:'no_such_stage', role:'changed', summary:'Names a stage the diagram lacks.'},
      {stage:'scorer', role:'measured', summary:'Scored every verdict.'}]}]}));
  await page.goto('/oversight/overview');
  await expect(page.locator('#error')).toHaveText('Left out “Bad outcome” because its outcome is invalid. '
    + 'Left out a work item because each work item needs a unique ID, a title, and annotations. '
    + 'Left out “Copy of first” because each work item needs a unique ID, a title, and annotations. '
    + 'Left out 1 annotation of “Later” that name a stage or connection this diagram does not have, '
    + 'or have no summary or a role other than problem, changed, used, measured.');
  await expect(page.locator('#work option')).toHaveText(['All work', 'First', 'Later']);
  await page.locator('#work').selectOption({label:'Later'});
  await expect(page.locator('#details')).toContainText('Scored every verdict.');
});

test('a work item that repeats the ID of one left out is left out too', async ({page}) => {
  await page.route('**/oversight-work.json', route => route.fulfill({json:[
    {id:'outcome', title:'Bad outcome', outcome:{status:'great'}, annotations:[]},
    {id:'outcome', title:'Copy of bad outcome', annotations:[]},
    {id:'untitled', annotations:[]},
    {id:'untitled', title:'Copy of untitled', annotations:[]},
    {id:'later', title:'Later', annotations:[]}]}));
  await page.goto('/oversight/overview');
  await expect(page.locator('#error')).toHaveText('Left out “Bad outcome” because its outcome is invalid. '
    + 'Left out “Copy of bad outcome” because each work item needs a unique ID, a title, and annotations. '
    + 'Left out “untitled” because each work item needs a unique ID, a title, and annotations. '
    + 'Left out “Copy of untitled” because each work item needs a unique ID, a title, and annotations.');
  await expect(page.locator('#work option')).toHaveText(['All work', 'Later']);
});


test('a work item with a whole-number ID opens from the address and from the table', async ({page}) => {
  await page.route('**/oversight-work.json', route => route.fulfill({json:[
    {id:'first', title:'First', annotations:[]},
    {id:7, title:'Numbered work', annotations:[{stage:'scorer', role:'measured', summary:'Scored every verdict.'}]}]}));
  await page.goto('/oversight/overview?work=7');
  const header = page.locator('header #overview-work');
  await expect(header).toHaveText('Viewing in Oversight · Numbered work');
  await expect(page.locator('#details')).toContainText('Scored every verdict.');
  await expect(page.locator('#error')).toHaveText('');
  await page.getByLabel('Work', {exact:true}).selectOption('');
  await expect(header).toHaveText('Viewing in Oversight · All work');
  await page.locator('#work-table').getByRole('button', {name:'Numbered work'}).click();
  await expect(header).toHaveText('Viewing in Oversight · Numbered work');
  await expect(page).toHaveURL(/work=7/);
});

test('the prompt versions page finds work listed after entries that are not objects',async ({page}) => {
  await page.route('**/oversight-work.json', route => route.fulfill({json:[null, 'not an item', 1,
    {id:'history', title:'Prompt search', annotations:[{stage:'monitor_prompt', role:'changed', summary:'Compared drafts.',
      prompt_history:[{id:'seed', text:'Start here.'}]}]}]}));
  await page.goto('/prompts?work=history');
  await expect(page.locator('#histories h3')).toHaveText('Prompt search');
  await expect(page.locator('#histories pre')).toHaveText('Start here.');
  await expect(page.locator('#error')).toBeEmpty();
});

test('the prompt versions page skips annotations that are not objects', async ({page}) => {
  await page.route('**/oversight-work.json', route => route.fulfill({json:[
    {id:'history', title:'Prompt search', annotations:[null, 'not an annotation', 1,
      {stage:'monitor_prompt', role:'changed', summary:'Compared drafts.', prompt_history:[{id:'seed', text:'Start here.'}]}]}]}));
  await page.goto('/prompts?work=history');
  await expect(page.locator('#histories h3')).toHaveText('Prompt search');
  await expect(page.locator('#histories pre')).toHaveText('Start here.');
  await expect(page.locator('#error')).toBeEmpty();
});

test('leaderboard separates budgets and opens the matching scored pair', async ({page}) => {
  const records = [{id:'a', label:'positive', dataset:'evaluation'}, {id:'b', label:'negative', dataset:'evaluation'}];
  const rows = [
    {name:'Starting prompt', value:0.1, scores:[1, 1]},
    {name:'Updated prompt', value:1, scores:[9, 1], compare_to:'Starting prompt', source:'https://example.com/report'},
  ];
  const board = {title:'One answer', metric:'pAUROC@20', positive:'positive', negative:'negative', records, rows};
  await page.route('**/oversight-work.json', route => route.fulfill({json:[{id:'evaluation', title:'Evaluation',
    annotations:[], monitor_boards:[board, {...board, title:'Three answers', records:[], rows:[rows[1]]}]}]}));
  await page.goto('/oversight/overview#monitor-leaderboard');
  const panel = page.locator('#monitor-leaderboard');
  await expect(panel.locator('table').first().locator('tbody tr').first()).toContainText('Updated prompt');
  await expect(panel.getByRole('button', {name:'Compare monitors'})).toHaveCount(1);
  await panel.getByRole('button', {name:'Compare monitors'}).click();
  const dialog = page.getByRole('dialog', {name:'Compare monitors'});
  await expect(dialog).toContainText('Scored by both: 1 positive and 1 negative');
  await expect(dialog.getByLabel('First monitor')).toHaveValue('Updated prompt');
  await expect(dialog.locator('.score-panels circle[aria-label$=" · a"]').first()).toBeAttached();
  await expect(dialog.locator('circle[aria-label*="undefined"]')).toHaveCount(0);
  await expect(dialog).not.toContainText('undefined');
  await dialog.getByRole('button', {name:'Close', exact:true}).click();
  await expect(dialog).toBeHidden();
});
