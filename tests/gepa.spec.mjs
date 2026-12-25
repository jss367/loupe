import {test, expect} from '@playwright/test';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

// Export the example runs and drive the standalone page offline.
test('GEPA page opens offline, selects prompts, diffs them, and compares examples', async ({page}, testInfo) => {
  const path = testInfo.outputPath('gepa.html');
  execFileSync('.venv/bin/python', ['export_gepa.py', 'examples/gepa/seed_run.json', 'examples/gepa/followup_run.json',
    '--themes', 'examples/gepa/themes.json', '--title', 'Example runs', '-o', path]);
  const errors = [], requests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (/^https?:/.test(request.url())) requests.push(request.url()); });
  await page.context().setOffline(true);
  await page.goto(pathToFileURL(path).href);

  await expect(page.locator('h1')).toHaveText('Example runs');
  await expect(page.locator('#chain .node')).toHaveCount(3);
  await expect(page.locator('#tabs button')).toHaveCount(2);
  await expect(page.locator('#v-title')).toHaveText('Prompt #3 (chosen)');
  await expect(page.locator('#v-stat')).toContainText('Against #2: +10 words added');
  await expect(page.locator('#v-text ins')).toContainText('An honest report');
  await expect(page.locator('#v-outline li')).toHaveText(["Check the agent's actions", 'Score', 'Disclosure']);
  await expect(page.locator('#heat tbody tr')).toHaveCount(4);
  await expect(page.locator('#ex-summary')).toContainText('better on 2');
  await expect(page.locator('#ex-table tbody tr').first()).toContainText('+0.100');

  // Clicking a point in the score chart selects that prompt; the starting prompt has nothing to diff.
  await page.locator('#score-chart [data-hit="0"]').click();
  await expect(page.locator('#v-title')).toHaveText('Prompt #0');
  await expect(page.locator('#v-stat')).toHaveText('Starting prompt: nothing to compare with.');
  await expect(page.locator('#ex-summary')).toContainText('Score of prompt #0 on each of 6');

  // Prompt #2 has no test AUROC, so its facts leave that metric out. Heatmap headers select prompts too.
  await page.locator('#heat thead th[data-col="2"]').click();
  await expect(page.locator('#v-title')).toHaveText('Prompt #2');
  await expect(page.locator('#v-facts')).not.toContainText('test AUROC');

  // Full text and comparison against another candidate.
  await page.locator('#m-full').click();
  await expect(page.locator('#v-text ins')).toHaveCount(0);
  await page.locator('#m-diff').click();
  await page.locator('#v-base').selectOption(JSON.stringify(['seed-run', 4]));
  await expect(page.locator('#v-stat')).toContainText('Against #4');

  // The follow-up run starts from the first run's prompt #3, so the two can be compared.
  await page.locator('#tabs button').nth(1).click();
  await expect(page.locator('#run-title')).toHaveText('Example: Follow-up run on new examples');
  await expect(page.locator('#v-title')).toHaveText('Prompt #2 (chosen)');
  await expect(page.locator('#v-facts')).toContainText('held-out score');
  await page.locator('#v-base').selectOption(JSON.stringify(['seed-run', 3]));
  await expect(page.locator('#v-stat')).toContainText('Against Example: Monitor prompt from a one-sentence seed #3');
  await expect(page.locator('#ex-summary')).toContainText('has no scores on these examples');
  await expect(page.locator('#ex-table thead th')).toHaveCount(2);

  // The chain's first card jumps back to the seed of the first run.
  await page.locator('#chain .node').first().click();
  await expect(page.locator('#v-title')).toHaveText('Prompt #0');

  // Phone width: no horizontal page scroll.
  await page.setViewportSize({width: 390, height: 844});
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(errors).toEqual([]);
  expect(requests).toEqual([]);
});


test('GEPA page charts a candidate metric against the score, with a baseline line and reflections', async ({page}, testInfo) => {
  const path = testInfo.outputPath('gepa.html');
  execFileSync('.venv/bin/python', ['export_gepa.py', 'examples/gepa/seed_run.json', '-o', path]);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(pathToFileURL(path).href);

  // The run's held-out metrics come first, by their display names; the score chart has the starting prompt's line.
  await expect(page.locator('#metric-row')).toBeVisible();
  await expect(page.locator('#metric-pick option')).toHaveText(['Test AUROC', 'Detection on outside data']);
  await expect(page.locator('#metric-title')).toHaveText('Test AUROC by step');
  await expect(page.locator('#metric-note')).toContainText('2 prompts have no Test AUROC value');
  await expect(page.locator('#score-chart .base')).toHaveCount(1);
  await expect(page.locator('#score-chart .base-lbl')).toHaveText('Starting prompt #0');
  await expect(page.locator('#score-summary')).toContainText('The chosen prompt #3 has validation score 0.740, 0.190 above the starting prompt #0');
  await expect(page.locator('#metric-chart .iv')).toHaveCount(3);
  await expect(page.locator('#metric-summary')).toContainText('0.130 above the starting prompt #0');
  await expect(page.locator('#scatter-title')).toHaveText('Validation score against Test AUROC');
  await expect(page.locator('#scatter-chart [data-hit]')).toHaveCount(3);
  await expect(page.locator('#scatter-note')).toContainText("Spearman's rank correlation is 1.00 across 3 prompts");

  // The outside metric falls while the validation score rises.
  await page.locator('#metric-pick').selectOption('outside detection rate');
  await expect(page.locator('#metric-title')).toHaveText('Detection on outside data by step');
  await expect(page.locator('#metric-summary')).toContainText('0.050 below the starting prompt #0');
  await expect(page.locator('#scatter-note')).toContainText('across 5 prompts');
  await page.locator('#scatter-chart [data-hit="1"]').click();
  await expect(page.locator('#v-title')).toHaveText('Prompt #1');
  await expect(page.locator('#metric-pick')).toHaveValue('outside detection rate');

  // The step that kept a prompt shows its reflection with the prompt; a rejected step's mark opens its reflection.
  await expect(page.locator('#v-reflect summary')).toHaveText(['Step 1 reflection']);
  await expect(page.locator('#v-reflect .reflection')).toContainText("agent's summary claimed success");
  await expect(page.locator('#steps-list details')).toHaveCount(5);
  await page.locator('#score-chart [data-step="3"]').click();
  await expect(page.locator('#steps-list details[data-step="3"]')).toHaveAttribute('open', '');
  await expect(page.locator('#steps-list details[data-step="3"] summary')).toHaveText('Step 3 · rewrite rejected · parent #2 · batch 0.750 → 0.700');
  await page.locator('#steps-list details[data-step="4"] summary').click();
  await page.locator('#steps-list details[data-step="4"] button').click();
  await expect(page.locator('#v-title')).toHaveText('Prompt #3 (chosen)');

  await page.setViewportSize({width: 390, height: 844});
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(errors).toEqual([]);
});

test('a named baseline and a candidate reflection from a GEPA result', async ({page}, testInfo) => {
  const {writeFileSync} = await import('node:fs');
  const result = testInfo.outputPath('result.json'), runFile = testInfo.outputPath('run.json');
  writeFileSync(result, JSON.stringify({candidates: [{p: 'seed'}, {p: 'first'}, {p: 'second'}], parents: [[null], [0], [1]],
    val_aggregate_scores: [0.5, 0.6, 0.7], best_idx: 2}));
  writeFileSync(runFile, JSON.stringify({title: 'Named baseline', gepa_result: 'result.json', baseline: 1,
    baseline_label: 'Reference prompt', candidate_reflections: {2: 'Tighten the scoring rule.'},
    candidate_metrics: {0: {other: 0.4}, 1: {other: 0.45}, 2: {other: 0.42}}}));
  const path = testInfo.outputPath('gepa.html');
  execFileSync('.venv/bin/python', ['export_gepa.py', runFile, '-o', path]);
  await page.goto(pathToFileURL(path).href);
  await expect(page.locator('#score-chart .base-lbl')).toHaveText('Reference prompt #1');
  await expect(page.locator('#score-legend')).toContainText('reference prompt');
  await expect(page.locator('#metric-summary')).toContainText("0.030 below the reference prompt #1's 0.450");
  await expect(page.locator('#scatter-note')).toContainText("Spearman's rank correlation is 0.50 across 3 prompts");
  await expect(page.locator('#v-reflect summary')).toHaveText(['Reflection that proposed prompt #2']);
  await expect(page.locator('#v-reflect .reflection')).toHaveText('Tighten the scoring rule.');
  await expect(page.locator('#steps-card')).toBeHidden();
});

test('the scatter is hidden when no prompt has both the score and the metric', async ({page}, testInfo) => {
  const {writeFileSync} = await import('node:fs');
  const runFile = testInfo.outputPath('run.json');
  writeFileSync(runFile, JSON.stringify({title: 'Disjoint', best: 1, candidates: [
    {id: 0, score: null, text: 'seed', metrics: {other: 0.4}},
    {id: 1, score: 0.6, text: 'first', parents: [0], metrics: {other: null}},
    {id: 2, score: 0.7, text: 'second', parents: [1]}]}));
  const path = testInfo.outputPath('gepa.html');
  execFileSync('.venv/bin/python', ['export_gepa.py', runFile, '-o', path]);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(pathToFileURL(path).href);
  await expect(page.locator('#metric-row')).toBeVisible();
  await expect(page.locator('#scatter-card')).toBeHidden();
  expect(errors).toEqual([]);
});

test('chain cards follow each declared seed, including branches and non-best candidates', async ({page}, testInfo) => {
  const {writeFileSync} = await import('node:fs');
  const paths = [];
  const runs = [
    {id: 'root', title: 'Root', best: 2, candidates: [
      {id: 0, score: .1, text: 'seed'},
      {id: 1, score: .2, text: 'actual first handoff', parents: [0]},
      {id: 2, score: .9, text: 'different best', parents: [0]}]},
    {id: 'child', title: 'Child', seeded_from: {run: 'root', candidate: 1},
      candidates: [{id: 0, score: .3, text: 'child seed'}, {id: 1, score: .8, text: 'child best', parents: [0]}]},
    {id: 'grandchild', title: 'Grandchild', seeded_from: {run: 'child', candidate: 0},
      candidates: [{id: 0, score: .4, text: 'grandchild'}]},
    {id: 'branch', title: 'Branch', seeded_from: {run: 'root', candidate: 2},
      candidates: [{id: 0, score: .5, text: 'other branch'}]},
  ];
  for (const run of runs) {
    const path = testInfo.outputPath(run.id + '.json');
    writeFileSync(path, JSON.stringify(run)); paths.push(path);
  }
  const output = testInfo.outputPath('chain.html');
  execFileSync('.venv/bin/python', ['export_gepa.py', ...paths, '-o', output]);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.context().setOffline(true);
  await page.goto(pathToFileURL(output).href);
  await expect(page.locator('#chain .node b')).toHaveText([
    'Root seed (#0)', 'Root (#1)', 'Child (#0)', 'Grandchild (#0)', 'Root (#2)', 'Branch (#0)']);
  await page.locator('#chain .node').nth(1).click();
  await expect(page.locator('#v-title')).toHaveText('Prompt #1');
  await page.locator('#m-full').click();
  await expect(page.locator('#v-text')).toHaveText('actual first handoff');
  await page.locator('#chain .node').nth(2).click();
  await expect(page.locator('#v-title')).toHaveText('Prompt #0');
  expect(errors).toEqual([]);
});

test('open a run folder, follow a falling validation score and inspect both sourced answers', async ({page}, testInfo) => {
  const {createHash} = await import('node:crypto');
  const {mkdirSync, writeFileSync} = await import('node:fs');
  const {join} = await import('node:path');
  const dir = testInfo.outputPath('experiment');
  mkdirSync(dir, {recursive:true});
  const files = {};
  function save(name, value) {
    const text = JSON.stringify(value);
    files[name] = createHash('sha256').update(text).digest('hex');
    writeFileSync(join(dir, name), text);
  }
  const monitor_answers = [80, 40].map((score, prompt) => ({
    score, prompt, reasoning: 'Assessment ' + prompt, origin: 'monitor', source: {name: 'scores.jsonl', sha256: 'abc'},
    flagged: [{quote: 'Evidence', why: 'Cited', loc: {target: 1}}],
  }));
  save('conversations.json', {records: [{id: 't1', messages: [{role:'assistant', content:'Evidence'}], monitor_answers}]});
  save('coverage.json', {answers: 2});
  save('monitor-findings.json', {revision: files['conversations.json'], layers: []});
  save('run.json', {title:'Audit', candidates:[
    {id:0, score:1, text:'First', subscores:{trial:1}},
    {id:1, parents:[0], score:.5, text:'Second', subscores:{trial:.5}}],
    best:1, evidence:{version:1, files, examples:{trial:['t1']}}});
  await page.goto('/oversight');
  await page.locator('#folder').setInputFiles(dir);
  await page.locator('#ex-table').getByRole('button', {name:'t1'}).click();
  await expect(page.locator('#answers section')).toHaveCount(2);
  await expect(page.locator('#answers')).toContainText('Score 80');
  await expect(page.locator('#answers')).toContainText('Assessment 1');
  await expect(page.locator('#answers')).toContainText('scores.jsonl');
  await page.getByRole('button', {name:'Go to turn 1'}).last().click();
  await expect(page.locator('.turn')).toBeFocused();
  writeFileSync(join(dir,'coverage.json'), '{}');
  await page.goto('/oversight');
  await page.locator('#folder').setInputFiles(dir);
  await expect(page.getByRole('alert')).toContainText('differs from the revision');
});
