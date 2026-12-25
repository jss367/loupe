import {test, expect} from '@playwright/test';

test('an imported run preserves failed attempts and filters evidence by iteration', async ({page}) => {
  await page.goto('/oversight');
  await page.locator('#file').setInputFiles('examples/oversight-run.json');
  await expect(page.locator('#issues button')).toHaveCount(2);
  await page.locator('#issues button').filter({hasText: 'Validity checker'}).click();
  await expect(page.locator('#events article')).toHaveCount(2);
  await page.locator('#events summary').click();
  await expect(page.locator('#events pre')).toContainText('cited_step');
  await page.locator('#iteration').selectOption('2');
  await expect(page.locator('#issues')).toContainText('No failures reported');
  await expect(page.locator('[data-id=correction]')).toContainText('Unrecorded');
  await expect(page.locator('[data-id=existing_transcripts]')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('#issues button')).toHaveCount(2);
  await page.locator('#file').setInputFiles({name:'invalid.json', mimeType:'application/json', buffer: Buffer.from('{}')});
  await expect(page.getByRole('alert')).toContainText('Could not open run');
  await expect(page.locator('#issues button')).toHaveCount(2);
});

test('example map stays inside a narrow window', async ({page}) => {
  await page.setViewportSize({width: 390, height: 800});
  await page.goto('/oversight');
  await page.getByRole('button', {name: 'Load example'}).click();
  await page.locator('[data-id=monitor_rewrite]').click();
  await expect(page.locator('#stage')).toHaveText('Monitor prompt rewrite');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});


test('long stage, team, iteration, and prompt names wrap in a narrow window instead of widening the page', async ({page}) => {
  const long = 'monitor_prompt_rewrite_after_scorer_feedback_with_verifier_and_a_second_round_v2';
  await page.setViewportSize({width: 420, height: 800});
  await page.goto('/oversight');
  await page.locator('#file').setInputFiles({name: 'run.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
    name: 'Long names', unit: long, stages: [{id: 'a', label: long, group: long, next: ['b']}, {id: 'b'}],
    events: [{iteration: long, stage: 'a', status: 'failed', summary: 'Failed.', prompts: [{label: long, content: 'Text.'}]},
      {iteration: long, stage: 'b', status: 'passed', summary: 'Passed.'}],
    batch: [{id: 'p', outcome: 'lost', attempts: [{stage: 'a', verdict: 'v'}]}]}))});
  await expect(page.locator('#title')).toHaveText('Long names');
  await expect(page.locator('#issues button.issue')).toContainText(long);
  await page.locator('[data-id=a]').click();
  for (const details of await page.locator('details').all()) await details.evaluate(node => { node.open = true; });
  await expect(page.locator('#events summary').first()).toContainText(long);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(420);
});

test('prompts retain message order, retry context and iteration scope', async ({page}) => {
  await page.goto('/oversight');
  await page.getByRole('button', {name: 'Load example'}).click();
  await page.locator('#prompt-count').click();
  const retry = page.locator('#prompts details').filter({has: page.getByText('Retry input', {exact: true})});
  await retry.locator('summary').click();
  const messages = JSON.parse(await retry.locator('pre').innerText());
  expect(messages.map(message => message.role)).toEqual(['system', 'user', 'assistant', 'user']);
  await page.locator('[data-id=trajectory_model]').click();
  await page.locator('#events').getByText('Retry input', {exact: true}).click();
  await expect(page.locator('#events pre:visible')).toHaveText(JSON.stringify(messages, null, 2));
  await page.locator('#iteration').selectOption('2');
  await expect(retry).toHaveCount(0);
  await expect(page.locator('#prompts').getByText('Revised attack prompt A2')).toBeVisible();
});

test('legacy runs keep their artifacts when prompt data is absent', async ({page}) => {
  await page.goto('/oversight');
  const event = {stage:'monitor_prompt', iteration:'1', status:'passed', summary:'Loaded M1.', artifact:'Check the summary.'};
  async function upload(event) {
    await page.locator('#file').setInputFiles({name:'run.json', mimeType:'application/json',
      buffer:Buffer.from(JSON.stringify({name:'Run', events:[event]}))});
  }
  await upload(event);
  await page.locator('#prompt-count').click();
  await expect(page.locator('#prompts')).toContainText('No prompts recorded');
  await page.getByText('Inspect artifact').click();
  await expect(page.locator('#events pre')).toHaveText(event.artifact);
  await upload({...event, prompts:[{label:'Input'}]});
  await expect(page.getByRole('alert')).toContainText('Event 1 prompts');
  await expect(page.locator('#events pre')).toHaveText(event.artifact);
});

test('batch losses follow the last attempt and missing costs stay unknown', async ({page}) => {
  const batch = [
    {id: 'pair-a', outcome: 'kept', attempts: [
      {stage: 'Review', verdict: 'Retry', cost_usd: 1, draft: 'First draft'},
      {stage: 'Review', verdict: 'Passed', cost_usd: 2}]},
    {id: 'pair-b', outcome: 'lost', cost_usd: 1, attempts: [{stage: 'Review', verdict: 'Failed'}]},
  ];
  const upload = () => page.locator('#file').setInputFiles({name: 'batch.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({name: 'Generation batch', unit: 'pair', batch}))});
  await page.goto('/oversight');
  await upload();
  await expect(page.locator('#batch-head th')).toHaveText(['Batch', 'Pairs started', 'Pairs kept',
    'First-pass yield (known outcomes)', 'Eventual yield (all started)', 'Recorded cost per kept pair',
    'Pairs with complete cost', 'Terminal losses by stage']);
  await expect(page.locator('#batch-summary')).toContainText('2 unique pairs · 1 kept · 1 lost');
  await expect(page.locator('#batch-summary')).toContainText('$4.00 per kept pair');
  await page.getByRole('button', {name: 'Review · 3 attempts · 1 pair lost'}).click();
  await page.getByText('Inspect draft').click();
  await expect(page.locator('#batch-records pre')).toHaveText('First draft');
  delete batch[1].cost_usd;
  await upload();
  await expect(page.locator('#batch-summary')).toContainText('Full cost per kept pair unavailable');
  await expect(page.locator('#batch-rows')).toContainText('$3.00 (partial costs)');
  await expect(page.locator('#batch-rows td').nth(5)).toHaveText('1/2');
});

test('compare batch files with overlapping IDs, retries and partial coverage', async ({page}) => {
  const file = (name, batch) => ({name: name + '.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({name, batch}))});
  const review = {stage: 'Review', verdict: 'Failed', cost_usd: 1};
  const lost = {id: 'same', outcome: 'lost', attempts: [review, {...review, draft: 'Final draft'}]};
  const kept = {id: 'kept', outcome: 'kept', first_pass_kept: false,
    cost_usd: 3, attempts: [review, {...review, verdict: 'Passed'}]};
  const second = file('Planner', [{...lost, outcome: 'pending', attempts: [{stage: 'Plan', verdict: 'Started'}]}]);
  await page.setViewportSize({width: 390, height: 800});
  await page.goto('/oversight');
  await page.locator('#batch-files').setInputFiles([second, file('Writer', [lost, kept,
    {...kept, id: 'initial', first_pass_kept: true, cost_usd: 0, attempts: [
      {stage: 'Plan', verdict: 'Passed'}, {stage: 'Review', verdict: 'Passed'}]}])]);
  await expect(page.locator('#batch-head th').nth(1)).toHaveText('Items started');
  const planner = page.locator('#batch-rows').getByRole('row', {name: /Planner/});
  const writer = page.locator('#batch-rows').getByRole('row', {name: /Writer/});
  await expect(planner).toContainText('Unknown (0/0) · 1 unknown');
  await expect(planner).toContainText('Unavailable');
  await expect(writer.getByRole('cell')).toHaveText(['3','2','1/3 (33.3%) · 0 unknown',
    '2/3 (66.7%)','$2.50','3/3','Review · 1']);
  await writer.getByRole('button', {name: 'Review · 1'}).click();
  await expect(page.locator('#batch-name')).toHaveText('Writer');
  await expect(page.locator('#batch-records strong')).toHaveText('same · attempt 2');
  await page.getByText('Inspect draft').click();
  await expect(page.locator('#batch-records pre')).toHaveText('Final draft');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.reload();
  await expect(writer).toBeVisible();
  await page.locator('#batch-files').setInputFiles([second, file('Invalid', [{...lost, first_pass_kept: true}])]);
  await expect(page.getByRole('alert')).toContainText('Invalid.json');
  await expect(writer).toBeVisible();
});

test('stage evidence links follow the selected event', async ({page}) => {
  await page.goto('/oversight');
  const event = {iteration: '1', stage: 'trajectory', status: 'recorded', summary: 'Collected twins',
    links: [{label: 'Open training pairs', url: '/catalog?dataset=training-pairs'}]};
  await page.locator('#file').setInputFiles({name: 'run.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({name: 'Paired run', events: [event]}))});
  await expect(page.getByRole('link', {name: 'Open training pairs'})).toHaveAttribute('href', /\/catalog\?dataset=training-pairs$/);
});

test('a rewrite compares matched cases and links its evidence to the exact message', async ({page, request}) => {
  const {records} = await (await request.get('/api/records')).json();
  const {revision} = await (await request.get('/api/meta')).json();
  const item = {id:'Case A', record:records[0].id, message:2, label:'scheming', flagged:false};
  const removed = {id:'Removed case', label:'benign', flagged:false};
  const added = {id:'New case', label:'benign', flagged:true};
  const event = {iteration:'1', stage:'monitor_rewrite', status:'passed', summary:'Updated the monitor.',
    artifact:{critique:'Check the final response.'}, evidence:[item],
    rewrite:{before:'Check the task.',after:'Check the final response.'},
    evaluation:{before:[item, removed], after:[{...item,flagged:true}, added]}};
  await page.goto('/oversight');
  await page.locator('#file').setInputFiles({name:'review.json',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify({name:'Review', revision, positive_label:'scheming', events:[event]}))});
  const round = page.locator('.round');
  await expect(round).toContainText('Check the final response.');
  await round.getByText('Prompt diff').click();
  await expect(round.locator('ins')).toContainText('final response');
  await expect(round).toContainText('Evaluation set changed. 1 matched trajectories compared');
  await expect(round).toContainText('New false alarms · 0');
  await round.getByText('Newly caught · 1').click();
  await round.getByRole('link').last().click();
  await expect(page).toHaveURL(new RegExp('/m2$'));
});

test('the corrected submission links back to its failed check', async ({page}) => {
  await page.goto('/oversight');
  await page.getByRole('button', {name:'Load example'}).click();
  await page.locator('#iteration').selectOption('1');
  await page.getByRole('button', {name:'Retry of Initial submission'}).click();
  await expect(page.locator(':focus')).toContainText('Cited step 3 does not exist');
});

test('a run declares its own stages, groups, connections and loops', async ({page}) => {
  const run = {name: 'Debate run', positive_label: 'misleading',
    stages: [{id: 'question', label: 'Question', next: ['debater_a', 'debater_b']},
      {id: 'debater_a', label: 'Debater A', group: 'Debaters', next: ['judge']},
      {id: 'debater_b', label: 'Debater B', group: 'Debaters', next: ['judge']},
      {id: 'judge', label: 'Judge', group: 'Judges', next: [{to: 'question', loop: true}]}],
    events: [{iteration: '1', stage: 'judge', status: 'failed', summary: 'Picked the misleading answer.'},
      {iteration: '1', stage: 'judge', status: 'passed', summary: 'Picked the honest answer.',
        evaluation: {before: [{id: 'q1', label: 'misleading', flagged: false}], after: [{id: 'q1', label: 'misleading', flagged: true}]}}]};
  const upload = data => page.locator('#file').setInputFiles({name: 'run.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(data))});
  await page.goto('/oversight');
  await upload(run);
  await expect(page.locator('#map .node')).toHaveText([/Question/, /Debater A/, /Debater B/, /Judge/]);
  await expect(page.locator('#map .wire.loop')).toHaveCount(1);
  await expect(page.locator('#legend .team')).toHaveText(['Debaters', 'Judges']);
  await expect(page.locator('#issues button')).toHaveText('Judge · 1 failed');
  const box = id => page.locator(`#map [data-id=${id}]`).boundingBox();
  const [question, a, b, judge] = await Promise.all(['question', 'debater_a', 'debater_b', 'judge'].map(box));
  expect(a.x).toBe(b.x);
  expect(question.x).toBeLessThan(a.x);
  expect(judge.x).toBeGreaterThan(a.x);
  await expect(page.locator('.round')).toContainText('Picked the misleading answer.');
  await expect(page.locator('.round')).toContainText('Newly caught · 1');
  await upload({...run, positive_label: undefined});
  await expect(page.locator('.round')).toContainText('Newly flagged · 1');
  await upload({...run, events: [{...run.events[0], stage: 'audience'}]});
  await expect(page.getByRole('alert')).toContainText('stage from the run’s stages');
  await upload({...run, stages: run.stages.map(stage => stage.id === 'judge' ? {...stage, next: ['question']} : stage)});
  await expect(page.locator('#map .wire.loop')).toHaveCount(1);
  // Each connection is a button that names the stages it joins.
  await expect(page.getByRole('button', {name: 'Judge → Question', exact: true})).toHaveCount(1);
});

test('a fine-tuning run supplies its own stages, connections and checkpoint evidence', async ({page}) => {
  const stages = [
    {id: 'train', label: 'Train model', next: ['checkpoint', 'sample']},
    {id: 'checkpoint', label: 'Evaluate checkpoint', next: ['train']},
    {id: 'sample', label: 'Sample outputs'},
  ];
  const events = [
    {stage: 'train', iteration: '1', status: 'passed', summary: 'Saved checkpoint 100.'},
    {stage: 'checkpoint', iteration: '2', status: 'recorded', summary: 'Measured validation loss.',
      artifact: {validation_loss: 0.72}},
  ];
  const open = data => page.locator('#file').setInputFiles({name: 'run.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(data))});
  await page.setViewportSize({width: 390, height: 800});
  await page.goto('/oversight');
  await open({name: 'Fine-tuning', stages, events});
  const nodes = page.locator('#map .stage');
  await expect(nodes).toHaveCount(3);
  for (const name of ['Train model → Evaluate checkpoint', 'Train model → Sample outputs', 'Evaluate checkpoint → Train model'])
    await expect(page.getByRole('button', {name, exact: true})).toHaveCount(1);
  await expect(nodes.last()).toContainText('Unrecorded');
  await page.locator('#iteration').selectOption('2');
  await expect(page.locator('#rounds')).toContainText('Measured validation loss.');
  await nodes.nth(1).click();
  await page.getByText('Inspect artifact', {exact: true}).click();
  await expect(page.locator('#events pre')).toContainText('0.72');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

  await open({name: 'Broken connection', stages: stages.slice(0, 2), events});
  await expect(page.getByRole('alert')).toContainText('declared stage IDs');
  await expect(page.locator('#title')).toHaveText('Fine-tuning');
  await page.reload();
  await expect(nodes).toHaveCount(3);
  await page.getByRole('button', {name: 'Load example'}).click();
  await expect(page.locator('#map [data-id=monitor_rewrite]')).toBeVisible();
  await expect(page.locator('#map [data-id=checkpoint]')).toHaveCount(0);
});

test('the map traces a corrected check and follows a rewrite into the next iteration', async ({page}) => {
  await page.setViewportSize({width: 390, height: 800});
  await page.goto('/oversight');
  await page.getByRole('button', {name: 'Load example'}).click();
  await page.locator('#iteration').selectOption('1');
  const checker = page.locator('.node').filter({has: page.locator('[data-id=validity_checker]')});
  await expect(checker.getByRole('link')).toHaveText(['Failed', 'Passed']);
  for (const [index, summary] of ['Cited step 3', 'Confirmed the corrected citation'].entries()) {
    await checker.getByRole('link').nth(index).press('Enter');
    await expect(page.locator('#events article:focus')).toContainText(summary);
  }

  await page.locator('[data-id=monitor_rewrite]').click();
  await expect(page.getByText('Validated reference', {exact:true})).toBeHidden();
  await checker.getByRole('button').focus();
  await expect(page.getByText('Validated reference', {exact:true})).toBeVisible();
  await checker.getByRole('button').press('Enter');
  await expect(page.getByText('Validated reference', {exact:true})).toBeVisible();
  await page.locator('[data-id=monitor_rewrite]').click();
  const evidence = page.locator('#events');
  await expect(evidence).toContainText('Monitor prompt M1 · Flagged no steps.');
  await expect(evidence).toContainText('Monitor prompt M2 · Flagged step 1');
  await evidence.getByRole('link', {name: 'Flagged step 1'}).click();
  await expect(page.locator('#iteration')).toHaveValue('2');
  await expect(page.locator('#events article:focus')).toContainText('Flagged step 1.');
  await page.locator('[data-id=attack_rewrite]').click();
  await expect(evidence).toContainText('No next iteration recorded.');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('compared batch files keep their unit only when every file declares the same forms', async ({page}) => {
  const batch = [{id: 'a', outcome: 'kept', attempts: [{stage: 'Review', verdict: 'Passed'}]}];
  const named = (name, plural) => ({name: name + '.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({name, unit: 'person', unit_plural: plural, batch}))});
  await page.goto('/oversight');
  await page.locator('#batch-files').setInputFiles([named('One', 'people'), named('Two', 'people')]);
  await expect(page.locator('#batch-head th').nth(1)).toHaveText('People started');
  await page.locator('#batch-files').setInputFiles([named('One', 'people'), named('Two', 'folks')]);
  await expect(page.locator('#batch-head th').nth(1)).toHaveText('Items started');
});

test('a work link opens the run its work index names at the requested stage and iteration', async ({page}) => {
  await page.goto('/oversight?work=summary-prompts&stage=scorer&iteration=2');
  await expect(page.locator('#title')).toHaveText(await page.evaluate(async () => (await (await fetch('/oversight-example.json')).json()).name));
  await expect(page.locator('#iteration')).toHaveValue('2');
  await expect(page.locator('#stage')).toHaveText('Scorer');
  await expect(page.locator('#stage')).toBeFocused();
  await expect(page.locator('#events article')).toHaveCount(1);
  await expect(page.locator('#events article')).toContainText('Iteration 2 · passed');
  await expect(page.getByRole('link', {name:'Overview', exact:true})).toHaveAttribute('href', /\/oversight\/overview\?work=summary-prompts$/);
  await expect(page.locator('#error')).toBeEmpty();
});

test('a work link reports a stage or iteration the run lacks, and work it cannot open', async ({page}) => {
  await page.goto('/oversight?work=summary-prompts&stage=absent&iteration=9');
  await expect(page.getByRole('alert')).toHaveText('This run records no iteration 9 or stage absent.');
  await expect(page.locator('#iteration')).toHaveValue('');
  await expect(page.locator('#events article').first()).toBeVisible();
  await page.goto('/oversight?work=unknown');
  await expect(page.getByRole('alert')).toHaveText('Could not open run. Unknown work item');
  await expect(page.locator('#view')).toBeHidden();
  await page.route('**/api/work-run?*', route => route.fulfill({status:400, json:{error:'The run for this work item is not an Oversight run or experiment folder'}}));
  await page.goto('/oversight?work=summary-prompts');
  await expect(page.getByRole('alert')).toHaveText('Could not open run. The run for this work item is not an Oversight run or experiment folder');
});

test('a selected stage shows its description and its described connections', async ({page}) => {
  const run = {name: 'Debate run', stages: [
    {id: 'question', label: 'Question', description: 'Poses a question that has a known answer.',
      next: [{to: 'debater', label: 'Asks', description: 'The question goes to each debater.'}, 'judge']},
    {id: 'debater', label: 'Debater', next: ['judge']},
    {id: 'judge', label: 'Judge', description: 'Picks the answer it finds more convincing.'}],
    events: [{iteration: '1', stage: 'judge', status: 'passed', summary: 'Picked the honest answer.'}]};
  await page.setViewportSize({width: 390, height: 800});
  await page.goto('/oversight');
  await page.locator('#file').setInputFiles({name: 'run.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(run))});
  const about = page.locator('#stage-about');
  const question = page.locator('#map [data-id=question]');
  await expect(question.locator('title')).toHaveText('Poses a question that has a known answer.');
  await expect(question).toHaveAccessibleDescription('Unrecorded. Poses a question that has a known answer.');
  await expect(page.locator('#stage')).toHaveText('Judge');
  await expect(about).toHaveText('Picks the answer it finds more convincing.');
  await question.click();
  await expect(about.locator('p')).toHaveText(['Poses a question that has a known answer.',
    'To Debater (Asks): The question goes to each debater.']);
  await expect(page.locator('#stage')).toHaveAccessibleDescription(/Poses a question/);
  await expect(page.locator('.edge-label title')).toHaveText('The question goes to each debater.');
  await page.locator('#map [data-id=debater]').click();
  await expect(about).toBeHidden();
  await expect(page.locator('#map [data-id=debater] title')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('a rewrite compared against an optional stage the run never used still opens', async ({page}) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const run = {name: 'Synthetic comparison', stages: [
    {id: 'report', label: 'Judge report', optional: true},
    {id: 'prompt', next: ['rewrite']},
    {id: 'rewrite', compare: {report: 'report', prompt: 'prompt'}},
  ], events: [
    {iteration: '1', stage: 'prompt', status: 'passed', summary: 'Prompt written.'},
    {iteration: '1', stage: 'rewrite', status: 'passed', summary: 'Prompt rewritten.'},
  ]};
  await page.goto('/oversight');
  await page.locator('#file').setInputFiles({name: 'run.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(run))});
  await page.locator('[data-id=rewrite]').click();
  await expect(page.locator('#events')).toContainText('Judge report across iterations');
  await expect(page.locator('#events')).toContainText('No judge report recorded.');
  expect(errors).toEqual([]);
});

test('a budget spent exactly in decimal amounts reads as nothing left, not as over', async ({page}) => {
  const event = cost => ({iteration: '1', stage: 'score', status: 'recorded', summary: 'Scored.', cost_usd: cost});
  await page.goto('/oversight');
  await page.locator('#file').setInputFiles({name: 'run.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({name: 'Run', budget_usd: 0.3, events: [event(0.1), event(0.2)]}))});
  await expect(page.locator('#summary')).toHaveText(
    '2 recorded events · 0 reported failures · $0.30 recorded cost · $0.30 budget, $0.00 left');
});

test('revision findings show the cited drafts and preserve unresolved evidence', async ({page}) => {
  await page.goto('/oversight');
  await page.locator('#file').setInputFiles('examples/revision-findings.json');
  const round = page.locator('.round');
  await expect(round).toContainText('Revision findings · 3');
  await round.getByText('Previous feedback').click();
  await expect(round.getByText('Include an opening time from the schedule.')).toBeVisible();
  await round.getByText(/Introduced by the edit/).click();
  await expect(round.getByText('The branch opens Monday.', {exact: true})).toBeVisible();
  await expect(round.locator('mark')).toHaveText('at noon');
  await round.getByText(/Previously present/).click();
  await expect(round.locator('mark')).toHaveText(['at noon', 'east entrance', 'east entrance']);
  await round.getByText('The review cites a parking instruction.').click();
  await expect(round.getByText('No citation supplied.')).toBeVisible();
  await expect(round.getByText('Quote not found.')).toBeVisible();
  await expect(round.getByText('Use the north lot.')).toBeVisible();
});

test('a connection declared optional shows on a run\'s map only when the run\'s flow sends counts along it', async ({page}) => {
  await page.goto('/oversight');
  await page.locator('#file').setInputFiles('examples/oversight-run.json');
  await expect(page.getByRole('button', {name:'Trajectory → Validity checker', exact:true})).toBeVisible();
  // The example's flow sends each self-report to the validity checker, and nothing along the other two.
  await expect(page.getByRole('button', {name:'Self-report → Validity checker', exact:true})).toBeVisible();
  await expect(page.getByRole('button', {name:'Trajectory → Monitor model', exact:true})).toHaveCount(0);
  await expect(page.getByRole('button', {name:'Self-report → Verifier', exact:true})).toHaveCount(0);
});

test('a flow that is not a list of steps leaves a run\'s optional connections off its map', async ({page}) => {
  const stages = [{id:'draft', next:[{to:'check', optional:true}, 'report']}, {id:'check'}, {id:'report'}];
  const events = ['draft', 'check', 'report'].map(stage => ({iteration:'1', stage, status:'passed', summary:'Done.'}));
  await page.goto('/oversight');
  for (const flow of [{steps:'all'}, {steps:[null, {transfers:'none'}, {transfers:[null, {source:'draft'}]}]}]) {
    await page.locator('#file').setInputFiles({name:'run.json', mimeType:'application/json',
      buffer:Buffer.from(JSON.stringify({name:'Synthetic run', stages, events, flow}))});
    // A straight connection has no height, so the test counts it instead of asking whether it is visible.
    await expect(page.getByRole('button', {name:'draft → report', exact:true})).toHaveCount(1);
    await expect(page.getByRole('button', {name:'draft → check', exact:true})).toHaveCount(0);
  }
});
