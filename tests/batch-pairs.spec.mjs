import {test, expect} from '@playwright/test';

// Two synthetic pipeline variants run on the same scenarios.
const judge = (verdict, cost) => ({stage: 'Judge', verdict, cost_usd: cost, duration_seconds: 2});
const draft = {stage: 'Draft', verdict: 'Written', cost_usd: 0.5, duration_seconds: 10};
const scenario = (id, judgeVerdicts, outcome = 'kept') => ({id, outcome,
  attempts: [draft, ...judgeVerdicts.map((verdict, i) => ({...judge(verdict, 0.25), draft: id + ' draft ' + (i + 1)}))]});
const before = [scenario('s1', ['Retry', 'Retry', 'Passed']), scenario('s2', ['Retry', 'Passed']),
  scenario('s3', ['Passed']), scenario('s4', ['Retry', 'Retry', 'Retry'], 'lost'), scenario('old-only', ['Passed'])];
const after = [scenario('s1', ['Passed']), scenario('s2', ['Passed']), scenario('s3', ['Retry', 'Passed']),
  scenario('s4', ['Retry', 'Passed']), scenario('new-only', ['Passed'])];
const file = (name, batch) => ({name: name + '.json', mimeType: 'application/json',
  buffer: Buffer.from(JSON.stringify({name, unit: 'scenario', batch}))});

test('two batches on the same items compare item by item', async ({page}) => {
  await page.goto('/oversight');
  await page.locator('#batch-files').setInputFiles([file('Old pipeline', before), file('New pipeline', after)]);
  await expect(page.locator('#pairs')).toBeVisible();
  await expect(page.locator('#pair-note')).toContainText('4 scenarios in both batches');
  await page.locator('#pair-measure').selectOption({label: 'Attempts at Judge'});
  const stats = page.locator('#pair-stats');
  await expect(stats).toContainText('Improved3 (lower in New pipeline)');
  await expect(stats).toContainText('Worse1');
  await expect(stats).toContainText('Tied0');
  await expect(stats).toContainText('p = 0.625');
  await expect(stats).toContainText('Mean difference−0.75 (95% bootstrap interval');
  await expect(page.locator('#pair-head th')).toHaveText(['Scenario ↑', 'Outcome', 'Draft', 'Judge', 'Cost', 'Duration',
    'Difference in attempts at judge']);
  const s4 = page.getByRole('row', {name: /^s4/});
  await expect(s4.getByRole('cell')).toHaveText(['lost → kept', '1 → 1', '3 → 2', '$1.25 → $1.00',
    '16.0 s → 14.0 s', /−1\s*improved/]);

  await page.getByRole('button', {name: /Difference in/}).click();
  await expect(page.locator('#pair-rows th')).toHaveText(['s1', 's2', 's4', 's3']);
  await expect(page.locator('#pair-head th').last()).toHaveAttribute('aria-sort', 'ascending');
  await page.getByRole('button', {name: /Difference in/}).click();
  await expect(page.locator('#pair-rows th').first()).toHaveText('s3');
  await expect(page.locator('#pair-head th').last()).toHaveAttribute('aria-sort', 'descending');

  await page.getByRole('button', {name: 's1', exact: true}).click();
  await expect(page.locator('#pair-item')).toBeFocused();
  const sides = page.locator('.pair-side');
  await expect(sides.locator('h4')).toHaveText(['Old pipeline', 'New pipeline']);
  await expect(sides.first().locator('article')).toHaveCount(4);
  await expect(sides.last().locator('article')).toHaveCount(2);
  await sides.first().getByText('Inspect draft').last().click();
  await expect(sides.first().locator('pre').last()).toBeVisible();
  await expect(sides.first().locator('pre').last()).toHaveText('s1 draft 3');

  await expect(page.locator('#pair-unmatched')).toContainText('1 only in Old pipeline:');
  await page.getByRole('button', {name: 'new-only'}).click();
  await expect(sides.first()).toContainText('Not in this batch.');

  await page.locator('#pair-measure').selectOption({label: 'Kept'});
  await expect(stats).toContainText('Improved1 (higher in New pipeline)');
  await expect(stats).toContainText('+25.0 percentage points');
  await expect(s4.getByRole('cell').last()).toContainText('Now kept');
});

test('each stage shows how many attempts each item needed in each batch', async ({page}) => {
  await page.setViewportSize({width: 390, height: 800});
  await page.goto('/oversight');
  await page.locator('#batch-files').setInputFiles([file('Old pipeline', before), file('New pipeline', after)]);
  await expect(page.locator('#spread-head th')).toHaveText(['Stage', 'Old pipeline', 'New pipeline']);
  const judgeRow = page.getByRole('row', {name: /^Judge/});
  await expect(judgeRow.getByRole('img').first()).toHaveAttribute('aria-label',
    'Old pipeline, Judge: 0 attempts, 0 scenarios; 1 attempt, 2 scenarios; 2 attempts, 1 scenario; 3 attempts, 2 scenarios');
  await expect(judgeRow.getByRole('cell').first()).toContainText('Mean 2.00 per scenario');
  await expect(judgeRow.getByRole('cell').last()).toContainText('Mean 1.40 per scenario');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('batches without shared items keep only the totals and spreads', async ({page}) => {
  await page.goto('/oversight');
  await page.locator('#batch-files').setInputFiles([file('Old pipeline', before.slice(0, 1)),
    file('New pipeline', after.slice(4))]);
  await expect(page.locator('#batch-rows tr')).toHaveCount(2);
  await expect(page.locator('#spread')).toBeVisible();
  await expect(page.locator('#pairs')).toBeHidden();
  await page.locator('#batch-files').setInputFiles([file('Unrelated', [{...after[4], id: 'unrelated'}]), file('Old pipeline', before),
    file('New pipeline', after)]);
  await expect(page.locator('#pair-a option:checked')).toHaveText('Old pipeline');
  await expect(page.locator('#pair-b option:checked')).toHaveText('New pipeline');
});
