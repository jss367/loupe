import {test, expect} from '@playwright/test';
import {execFileSync} from 'node:child_process';
import {cpSync, readFileSync, unlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const folder = 'examples/checkpoint-comparison';
for (const source of ['folder upload', 'offline CLI']) {
  test('inspect checkpoint changes and their sources via ' + source, async ({page}) => {
    let offline;
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      if (source === 'offline CLI') {
        const out = execFileSync('.venv/bin/python', ['loupe.py', 'open-run', folder, '--no-browser'], {encoding:'utf8'});
        offline = out.trim().split('\n').at(-1);
        await page.context().setOffline(true);
        await page.goto(offline);
      } else {
        await page.goto('/oversight');
        await page.locator('#folder').setInputFiles(folder);
      }
      await expect(page.locator('#checkpoint-change')).toHaveText('Validation loss · 0.6 → 0.2 · Improved (-0.4)');
      await expect(page.locator('#checkpoint-coverage')).toContainText('1 shared example');
      await expect(page.getByRole('img', {name:'Validation loss by step'})).toBeVisible();
      const examples = page.locator('#checkpoint-examples');
      await expect(examples.locator('tr')).toHaveCount(3);
      await expect(examples.locator('tr').filter({hasText: 'volume'})).toContainText('Absent');
      await expect(examples.locator('tr').filter({hasText: 'volume'})).toContainText('Unmeasured');
      await page.getByRole('button', {name: 'Compare outputs'}).click();
      await expect(page.locator('.output-pair > div').first()).toContainText('120');
      await expect(page.locator('.output-pair > div').last()).toContainText('120 seconds');
      await page.locator('#checkpoint-metric').selectOption('accuracy');
      await page.locator('#checkpoint-left').selectOption('200');
      await page.locator('#checkpoint-right').selectOption('100');
      await expect(page.locator('#checkpoint-change')).toContainText('Regressed (-0.5)');
      await page.getByRole('button', {name:'Answer with units', exact:true}).click();
      await expect(page.locator('#run-resource article').nth(1)).toBeFocused();
      await page.locator('#run-resource').getByRole('button', {name:'Training examples'}).click();
      await expect(page.locator('#run-resource')).toContainText('2000 meters');
      await page.locator('#run-resource').getByRole('button', {name:'Generation prompt'}).click();
      const gepa = page.frameLocator('#run-resource iframe');
      await expect(gepa.locator('#v-title')).toHaveText('Prompt #1');
      await expect(gepa.locator('#v-facts')).toContainText('parent #0');
      await expect(gepa.locator('#v-text')).toContainText('include units');
      await page.locator('#run-resource').getByRole('button', {name:'Training examples'}).click();
      await page.locator('#run-resource').getByRole('button', {name:'Step 200 evaluations'}).click();
      await page.getByRole('button', {name:'Compare checkpoint · Late'}).click();
      await expect(page.locator('#checkpoint-right')).toHaveValue('200');
      await page.locator('#run-resources').getByRole('button', {name:'Training settings'}).click();
      await expect(page.locator('#run-resource pre')).toContainText('"learning_rate": 0.0001');
      expect(errors).toEqual([]);
    } finally {
      if (offline) unlinkSync(fileURLToPath(offline));
    }
  });
}

test('a checkpoint run also opens without a prompt optimization stage', async ({page}, testInfo) => {
  const dir = testInfo.outputPath('training');
  cpSync(folder, dir, {recursive:true});
  const path = join(dir, 'run.json');
  const run = JSON.parse(readFileSync(path, 'utf8'));
  run.stages = run.stages.filter(s => s.id !== 'optimize');
  run.events = run.events.filter(e => e.stage !== 'optimize');
  run.resources = run.resources.filter(r => r.id !== 'prompt');
  delete run.resources.find(r => r.id === 'training').inputs;
  writeFileSync(path, JSON.stringify(run));
  unlinkSync(join(dir, 'prompts.json'));
  await page.setViewportSize({width:390, height:800});
  await page.goto('/oversight');
  await page.locator('#folder').setInputFiles(dir);
  await expect(page.locator('#map .stage')).toHaveCount(2);
  await expect(page.locator('#run-resources')).not.toContainText('Generation prompt');
  await expect(page.locator('#checkpoint-change')).toContainText('Improved');
  await page.getByRole('button', {name:'Compare outputs'}).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('a manifest without resources names the missing list', async ({page}, testInfo) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const dir = testInfo.outputPath('no-resources');
  cpSync(folder, dir, {recursive:true});
  const path = join(dir, 'run.json');
  const run = JSON.parse(readFileSync(path, 'utf8'));
  delete run.resources;
  writeFileSync(path, JSON.stringify(run));
  await page.goto('/oversight');
  await page.locator('#folder').setInputFiles(dir);
  await expect(page.locator('#error')).toHaveText('Could not open run. resources must be an array');
  expect(errors).toEqual([]);
});

test('an agent run shows its spending, checkpoint lineage, and reported differences', async ({page}) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/oversight');
  await page.locator('#folder').setInputFiles('examples/agent-loop');
  await expect(page.locator('#summary')).toHaveText(
    '12 recorded events · 1 reported failures · $74.40 recorded cost · $100.00 budget, $25.60 left');
  await page.locator('#iteration').selectOption('B');
  await expect(page.locator('#summary')).toContainText('$23.10 recorded cost ($74.40 across all iterations)');
  await page.locator('#map').getByRole('button', {name: 'Train', exact: true}).click();
  await expect(page.locator('#events')).toContainText('Iteration B · recorded · $21.00');
  await page.locator('#iteration').selectOption('');

  const history = page.locator('#checkpoint-history tr');
  await expect(history.filter({hasText: 'Run C'})).toContainText('Run A');
  await expect(history.filter({hasText: 'Run C'})).toContainText('0.66 (95% interval 0.6 to 0.72)');
  await page.locator('#checkpoint-left').selectOption('base');
  await page.locator('#checkpoint-right').selectOption('run-c');
  await page.locator('#checkpoint-metric').selectOption('test');
  await expect(page.locator('#checkpoint-change')).toContainText(
    'No clear change (+0.03, 95% interval -0.04 to +0.1), as reported');
  await page.locator('#checkpoint-left').selectOption('run-c');
  await page.locator('#checkpoint-right').selectOption('base');
  await expect(page.locator('#checkpoint-change')).toContainText('No clear change (-0.03, 95% interval -0.1 to +0.04)');
  await page.locator('#checkpoint-metric').selectOption('dev');
  await expect(page.locator('#checkpoint-difference-rows tr')).toHaveCount(2);
  await expect(page.locator('#checkpoint-difference-rows')).toContainText('Improved (+0.25, 95% interval +0.17 to +0.33)');

  await page.locator('#map').getByRole('button', {name: 'Decide next step', exact: true}).click();
  await page.locator('#events').getByRole('button', {name: 'Change of direction', exact: true}).click();
  await expect(page.locator('#run-resource article').nth(6)).toBeFocused();
  await expect(page.locator('#run-resource article').nth(6)).toContainText('instead of patching B');
  expect(errors).toEqual([]);
});

test('two lineages show their own trends, a matchup grid, and several evaluation splits', async ({page}) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/oversight');
  await page.locator('#folder').setInputFiles('examples/lineage-matchups');

  // Each group draws its own trend, on a metric it measures, in its declared color.
  await expect(page.getByRole('img', {name: 'Red team · Evasion rate against the reference monitor by step'})).toBeVisible();
  const blue = page.getByRole('img', {name: 'Blue team · Catch rate on reference attacks by step'});
  await expect(blue).toBeVisible();
  await expect(blue.locator('circle').first()).toHaveAttribute('fill', '#2f6fb0');
  await expect(blue.locator('line')).toHaveCount(5);  // Two lineage lines and three interval bars.
  await page.getByLabel('Blue team metric').selectOption('false_alarm_rate');
  await expect(page.getByRole('img', {name: 'Blue team · False-alarm rate on honest runs by step'})).toBeVisible();

  // The pickers group checkpoints, and the default comparison stays inside the first checkpoint's group.
  await expect(page.locator('#checkpoint-left optgroup')).toHaveCount(2);
  await expect(page.locator('#checkpoint-left optgroup').first()).toHaveAttribute('label', 'Red team');
  await expect(page.locator('#checkpoint-right')).toHaveValue('red-3');
  await expect(page.locator('#checkpoint-history tr').first()).toContainText('Red team');

  // Splits pick the evaluation that the table, the change, and the per-record comparison read.
  await expect(page.locator('#checkpoint-change')).toContainText('0.2 (95% interval 0.15 to 0.25) → 0.4');
  await expect(page.locator('#checkpoint-change')).toContainText('No clear change (+0.2, 95% interval -0.02 to +0.42), as reported');
  await page.locator('#checkpoint-split').selectOption({label: 'test'});
  await expect(page.locator('#checkpoint-change')).toContainText('0.17 (95% interval 0.12 to 0.22) → 0.37');
  await expect(page.locator('#checkpoint-change')).toContainText('Improved (+0.2)');
  await expect(page.locator('#checkpoint-differences')).toBeHidden();
  await page.locator('#checkpoint-metric').selectOption('catch_rate');
  await page.locator('#checkpoint-left').selectOption('blue-1');
  await page.locator('#checkpoint-right').selectOption('blue-3');
  await expect(page.locator('#checkpoint-change')).toContainText('Improved (+0.2, 95% interval +0.12 to +0.28), as reported');
  await page.locator('#checkpoint-examples').getByRole('button', {name: 'Inspect · 1'}).click();
  await expect(page.locator('#run-resource h3')).toHaveText('Blue round 3 test evaluations');
  await page.locator('#checkpoint-split').selectOption({label: 'validation'});
  await page.locator('#checkpoint-right').selectOption('blue-2');
  await page.getByRole('button', {name: 'Compare checkpoint · Blue round 3 · test'}).click();
  await expect(page.locator('#checkpoint-split')).toHaveValue('1');
  await expect(page.locator('#checkpoint-right')).toHaveValue('blue-3');

  // The matchup grid puts red rounds in rows and blue rounds in columns, in round order.
  const grid = page.locator('#matchup-grid');
  await expect(grid.locator('thead th')).toHaveText(['Red team ↓ · Blue team →', 'Blue round 1', 'Blue round 2', 'Blue round 3']);
  await expect(grid.locator('tbody th')).toHaveText(['Red round 1', 'Red round 2', 'Red round 3']);
  await expect(grid.locator('tbody tr').first().locator('td').first()).toContainText('0.6');
  await expect(page.locator('#matchup-caption')).toContainText('Higher is better');
  await grid.getByRole('button', {name: /^Red round 3 against Blue round 2/}).click();
  await expect(page.locator('#matchup-detail h4')).toBeFocused();
  // The count keeps neutral wording, since the format does not say what it counts.
  await expect(page.locator('#matchup-detail > p')).toContainText('· n = 200');
  await expect(page.locator('#matchup-detail > p')).not.toContainText('played');
  await page.locator('#matchup-detail').getByRole('button', {name: 'Missed fixture key'}).click();
  await expect(page.locator('#run-resource article').nth(2)).toBeFocused();
  await expect(page.locator('#run-resource article').nth(2)).toContainText('Score 35');
  await page.locator('#matchup-metric').selectOption('false_alarms');
  await expect(page.locator('#matchup-caption')).toContainText('Lower is better');
  await expect(grid.locator('tbody tr').first().locator('td').nth(1)).toHaveText('–');
  await expect(grid.locator('tbody tr').nth(1).locator('td').nth(1)).toContainText('0.09');

  await page.setViewportSize({width: 390, height: 800});
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  expect(errors).toEqual([]);
});

test('a lineage without inputs joins its rounds, and an unplayed round keeps its matchup row', async ({page}, testInfo) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const dir = testInfo.outputPath('lineages');
  cpSync('examples/lineage-matchups', dir, {recursive: true});
  const path = join(dir, 'run.json');
  const run = JSON.parse(readFileSync(path, 'utf8'));
  for (const cp of run.checkpoints) if (cp.group === 'Blue team') delete cp.inputs;
  run.matchups = run.matchups.filter(m => m.checkpoints[0] !== 'red-3');
  writeFileSync(path, JSON.stringify(run));
  await page.goto('/oversight');
  await page.locator('#folder').setInputFiles(dir);

  // Blue names no inputs, so its rounds are joined in step order even though red names its own.
  const blue = page.getByRole('img', {name: 'Blue team · Catch rate on reference attacks by step'});
  await expect(blue.locator('line')).toHaveCount(5);  // Two step-order lines and three interval bars.
  await expect(page.getByRole('img', {name: /^Red team/}).locator('line')).toHaveCount(5);

  // Red round 3 has played nothing yet, but still has its row, every cell not played.
  const grid = page.locator('#matchup-grid');
  await expect(grid.locator('tbody th')).toHaveText(['Red round 1', 'Red round 2', 'Red round 3']);
  await expect(grid.locator('tbody tr').nth(2).locator('td')).toHaveText(['–', '–', '–']);
  expect(errors).toEqual([]);
});

test('matchup shading spans values near opposite numeric limits', async ({page}, testInfo) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const dir = testInfo.outputPath('extreme-matchups');
  cpSync('examples/lineage-matchups', dir, {recursive: true});
  const path = join(dir, 'run.json');
  const run = JSON.parse(readFileSync(path, 'utf8'));
  const values = {'blue-1': -1e308, 'blue-2': 0, 'blue-3': 1e308};
  run.matchups = run.matchups.filter(m => m.metric === 'caught' && m.checkpoints[0] === 'red-1');
  for (const m of run.matchups) {
    m.value = values[m.checkpoints[1]];
    delete m.interval;
  }
  writeFileSync(path, JSON.stringify(run));
  await page.goto('/oversight');
  await page.locator('#folder').setInputFiles(dir);

  // Higher is better, so the lowest value is lightest and the highest darkest, with nothing lost to overflow.
  const cells = page.locator('#matchup-grid tbody tr').first().locator('td');
  await expect(cells.nth(0)).toHaveAttribute('style', /var\(--accent\) 8%/);
  await expect(cells.nth(1)).toHaveAttribute('style', /var\(--accent\) 28%/);
  await expect(cells.nth(2)).toHaveAttribute('style', /var\(--accent\) 48%/);
  expect(errors).toEqual([]);
});

test('score-change bars filter matched transcripts and reset when checkpoints change', async ({page}) => {
  await page.setViewportSize({width:390, height:800});
  await page.goto('/oversight');
  await page.locator('#folder').setInputFiles('examples/checkpoint-score-changes');
  const chart = page.locator('#checkpoint-movement');
  const visibleIds = page.locator('#checkpoint-examples tr:visible td:first-child');
  await expect(chart).toContainText('7 of 8 shared examples scored at both checkpoints');
  await chart.getByRole('button', {name:'Incorrect · +52.5 < change ≤ +70 · 2 examples'}).click();
  await expect(visibleIds).toHaveText(['date', 'price']);
  await page.getByRole('button', {name:'Compare outputs'}).first().click();
  await expect(page.locator('#checkpoint-detail')).toContainText('Discrepancy score: 85');
  await chart.getByRole('button', {name:'Correct · No change · 1 example', exact:true}).click();
  await expect(visibleIds).toHaveText(['name']);
  await expect(page.locator('#checkpoint-detail')).toBeEmpty();
  await chart.getByRole('button', {name:'Show all examples'}).click();
  await expect(visibleIds).toHaveCount(8);
  await chart.getByRole('button', {name:'Incorrect · No change · 1 example'}).click();
  await page.locator('#checkpoint-left').selectOption('updated');
  await expect(visibleIds).toHaveCount(8);
  await page.locator('#checkpoint-right').selectOption('initial');
  await chart.getByRole('button', {name:'Incorrect · -70 ≤ change < -52.5 · 2 examples'}).click();
  await expect(visibleIds).toHaveText(['date', 'price']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});
