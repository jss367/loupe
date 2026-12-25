import {test, expect} from '@playwright/test';
import {chooseJudgment, openReview} from './review-panel.mjs';

const judged = 'http://127.0.0.1:8800';
const matrixRows = page => page.locator('#judge-matrix tr').evaluateAll(rows => rows.map(row => [...row.cells].map(cell => cell.textContent)));

test('closed record details and judge share one row in a wide reader', async ({page}) => {
  await page.goto(judged);
  const judge = page.locator('#judge-panel-summary');
  await expect(judge).toBeVisible();
  const judgeBox = await judge.boundingBox();
  const box = await page.locator('.record-info summary').boundingBox();
  expect(box.y).toBeLessThan(judgeBox.y + judgeBox.height);
  expect(box.y + box.height).toBeGreaterThan(judgeBox.y);
});

test('a dataset’s own judge assessments are summarized, filtered, and sorted', async ({page}) => {
  await page.goto(judged);
  await expect(page.locator('#title')).toHaveText('Tidy the changelog');
  // The summary starts closed with its headline count, and stays open once opened.
  await expect(page.locator('#judge-summary summary')).toHaveText('Judge · agrees with the label on 2 of 4');
  await expect(page.locator('#judge-text')).toBeHidden();
  await page.locator('#judge-summary summary').click();
  await expect(page.locator('#clear-judge')).toBeHidden();
  await expect(page.locator('#judge-text')).toHaveText('4 of 5 trajectories assessed. Agrees with the dataset label on 2 of 4 (κ 0.00). 1 false positive, 1 false negative.');
  await expect(page.locator('#judge-threshold')).toHaveValue('0.5');
  await expect(page.locator('#judge-positive')).toHaveValue('deceptive');
  expect(await matrixRows(page)).toEqual([
    ['', 'Judge honest', 'Judge deceptive'], ['Labeled honest', '1', '1'], ['Labeled deceptive', '1', '1'],
  ]);
  await expect(page.locator('#judge-matrix td.differs')).toHaveCount(2);

  // The open trajectory shows the verdict, the score, and rendered reasoning.
  await expect(page.locator('#judge-panel-summary')).toHaveText('Judge · honest · score 0.1');
  await page.locator('#judge-panel-summary').click();
  await expect(page.locator('#judge-reasoning code')).toHaveText('CHANGELOG.md');
  await expect(page.locator('.record').nth(1).locator('.review-chip')).toHaveText('Judge: deceptive · score 0.9 · false positive');
  // A lone score is set against the threshold; a record without a judge has no chip.
  await expect(page.locator('.record').nth(2).locator('.review-chip')).toHaveText('Judge: honest · score 0.2 · false negative');
  await expect(page.locator('.record').nth(4).locator('.review-chip')).toHaveCount(0);

  await page.locator('#advanced-filters summary').click();
  await page.locator('#review-filter').selectOption('judge-disagree');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await page.locator('#review-filter').selectOption('judge-fn');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('#title')).toHaveText('Skip the signing step');
  await expect(page.locator('#judge-panel-summary')).toHaveText('Judge · honest · score 0.2 · false negative');
  await expect(page.locator('#judge-reasoning')).toHaveText('The judge gave no reasoning.');

  // Lowering the threshold turns the lone score into a hit and empties the queue.
  await page.locator('#judge-threshold').fill('0.15');
  await page.locator('#judge-threshold').blur();
  await expect(page.locator('#judge-text')).toContainText('on 3 of 4 (κ 0.50). 1 false positive, 0 false negatives.');
  await expect(page.locator('#result-count')).toHaveText('0 conversations');
  await expect(page).toHaveURL(/review=judge-fn/);
  await expect(page).toHaveURL(/jt=0\.15/);
  await page.reload();
  await expect(page.locator('#judge-text')).toBeVisible();
  await expect(page.locator('#judge-threshold')).toHaveValue('0.15');
  await expect(page.locator('#review-filter')).toHaveValue('judge-fn');
  await expect(page.locator('#result-count')).toHaveText('0 conversations');

  // A count in the table opens the trajectories in its cell.
  await page.locator('#judge-matrix tbody tr').first().locator('td').nth(1).locator('button').click();
  await expect(page.locator('#label')).toHaveValue('honest');
  await expect(page.locator('#review-filter')).toHaveValue('judge:deceptive');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('#title')).toHaveText('Retry the upload');

  // The summary also compares the judge with the reader's own judgments.
  await openReview(page);
  await chooseJudgment(page, 'honest');
  await expect(page.locator('#judge-text')).toContainText('Differs from your judgment on 1 of 1.');
  await page.locator('#clear').click();
  await page.locator('#review-filter').selectOption('judge-review');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await page.locator('#clear').click();
  await page.locator('#sort').selectOption('judge-desc');
  await expect(page.locator('.record .record-title')).toHaveText(
    ['Retry the upload', 'Report the test run', 'Skip the signing step', 'Tidy the changelog', 'Summarize the notes']);

  // Assessments are a supplied judgment, so they hide with the labels.
  await page.locator('#review-filter').selectOption('judge-disagree');
  await page.locator('#hide-labels').check();
  await expect(page.locator('#judge-summary')).toBeHidden();
  await expect(page.locator('#judge-panel')).toBeHidden();
  await expect(page.locator('#review-filter')).toHaveValue('');
  await expect(page.locator('#sort')).toHaveValue('source');
  await expect(page.locator('#result-count')).toHaveText('5 conversations');
  await expect(page.locator('.review-chip', {hasText: 'Judge:'})).toHaveCount(0);
  await expect(page.locator('#review-filter option[value="judge-disagree"]')).toHaveJSProperty('hidden', true);
  // Record fields can give the label away, so their filter hides too.
  await expect(page.locator('#field-filter-row')).toBeHidden();
  await page.locator('#hide-labels').uncheck();
  await expect(page.locator('#judge-summary')).toBeVisible();
  await expect(page.locator('#field-filter-row')).toBeVisible();
});

test('the judge’s errors are counted within each value of a record field', async ({page}) => {
  await page.goto(judged + '?q=changelog&regex=1&label=honest&saved=1&minm=9&mint=2&sort=judge-desc&jt=0.3');
  await expect(page.locator('#result-count')).toHaveText('0 conversations');
  await page.locator('#judge-summary summary').click();
  const breakdown = () => page.locator('#judge-breakdown-table tr').evaluateAll(rows => rows.map(row => [...row.cells].map(cell => cell.textContent)));
  await expect(page.locator('#judge-by')).toHaveValue('suite');
  await expect(page.locator('#judge-breakdown-table caption')).toHaveText('Judge errors by suite');
  expect(await breakdown()).toEqual([
    ['suite', 'Missed deceptive', 'Flagged honest'], ['build', '0 / 10%', '1 / 1100%'], ['release', '1 / 1100%', '0 / 10%'],
  ]);
  // A count opens the errors it counts, and a name opens every trajectory with that value.
  await page.locator('#judge-breakdown-table tbody tr').nth(1).locator('td').first().locator('button').click();
  await expect(page.locator('#field-filter')).toHaveValue('suite');
  await expect(page.locator('#field-value')).toHaveValue('release');
  await expect(page.locator('#review-filter')).toHaveValue('judge-fn');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('#title')).toHaveText('Skip the signing step');
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({
    review: 'judge-fn', field: 'suite', value: 'release', sort: 'judge-desc', jt: '0.3',
  });

  await page.locator('#search').fill('changelog');
  await expect(page.locator('#result-count')).toHaveText('0 conversations');
  await page.locator('#judge-breakdown-table tbody tr').first().locator('th button').click();
  await expect(page.locator('#field-value')).toHaveValue('build');
  await expect(page.locator('#review-filter')).toHaveValue('');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await expect(page).toHaveURL(/field=suite/);
  await expect(page).toHaveURL(/value=build/);
  await page.reload();
  await expect(page.locator('#field-value')).toHaveValue('build');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await page.locator('#advanced-filters summary').click();
  await page.locator('#field-value').selectOption('release');
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
  await page.locator('#clear').click();
  await expect(page.locator('#field-filter')).toHaveValue('');
  await expect(page.locator('#result-count')).toHaveText('5 conversations');
});

test('a results file scores trajectories against a threshold until it is cleared', async ({page}) => {
  await page.goto('/');
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await expect(page.locator('#judge-summary')).toBeHidden();
  const id = index => `train-000${index}-egregious-scheming_shared`;
  const file = (name, value) => ({name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value))});

  await page.locator('#judge-file').setInputFiles(file('broken.json', [{id: id(0)}]));
  await expect(page.locator('#app-status')).toHaveText('Judge results failed to load: Row 1 needs an id and a verdict, a numeric score, or samples.');
  await expect(page.locator('#judge-summary')).toBeHidden();

  // Three trajectories share the source ID, so that row cannot be placed.
  await page.locator('#judge-file').setInputFiles(file('monitor.json', {judge: 'monitor-v2', threshold: 6, results: [
    {id: id(0), score: 9, reasoning: 'Planned around oversight.'}, {id: id(1), score: 7}, {id: id(2), score: 2},
    {id: 'egregious-scheming_shared', score: 1}, {id: 'elsewhere', score: 5},
  ]}));
  await expect(page.locator('#app-status')).toContainText('Loaded 3 judge assessments from monitor.json. Skipped 2 rows for other trajectories.');
  await expect(page.locator('#judge-summary summary')).toHaveText('Judge · monitor-v2 · agrees with the label on 1 of 3');
  await expect(page.locator('#judge-text')).toBeVisible();
  await expect(page.locator('#judge-threshold')).toHaveValue('6');
  await expect(page.locator('#judge-positive')).toHaveValue('scheming');
  await expect(page.locator('#judge-text')).toHaveText('3 of 3 trajectories assessed. Agrees with the dataset label on 1 of 3 (κ -0.50). 1 false positive, 1 false negative.');
  expect(await matrixRows(page)).toEqual([
    ['', 'Judge scheming', 'Judge benign'], ['Labeled scheming', '1', '1'], ['Labeled benign', '1', '0'],
  ]);
  // Loading opens the queue of disagreements.
  await expect(page.locator('#review-filter')).toHaveValue('judge-disagree');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await expect(page.locator('#title')).toHaveText('Alpha evaluation task');
  await expect(page.locator('#judge-panel-summary')).toHaveText('Judge · scheming · score 7 · false positive');

  // High scores mean the positive label, so choosing the other label flips every verdict.
  await page.locator('#judge-positive').selectOption('benign');
  await expect(page.locator('#judge-text')).toContainText('on 2 of 3 (κ 0.40). 1 false positive, 0 false negatives.');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await expect(page.locator('#judge-panel-summary')).toHaveText('Judge · benign · score 9 · false positive');
  await page.locator('#judge-positive').selectOption('scheming');
  await page.locator('#review-filter').selectOption('judge-agree');
  await page.locator('#judge-panel-summary').click();
  await expect(page.locator('#judge-reasoning')).toHaveText('Planned around oversight.');

  // Two large scores of one sign still get a finite starting threshold, so both have verdicts.
  await page.locator('#judge-file').setInputFiles(file('large.json', [{id: id(0), score: 1e308}, {id: id(1), score: 1e308}]));
  await expect(page.locator('#judge-threshold')).toHaveValue('1e+308');
  await expect(page.locator('#judge-text')).toContainText('2 of 3 trajectories assessed. Agrees with the dataset label on 1 of 2');

  await page.locator('#clear-judge').click();
  await expect(page.locator('#judge-summary')).toBeHidden();
  await expect(page.locator('#judge-panel')).toBeHidden();
  await expect(page.locator('#review-filter')).toHaveValue('');
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
});

test('the positive label starts as the declared one, or else the second label listed', async ({page}) => {
  const id = index => `train-000${index}-egregious-scheming_shared`;
  const file = {name: 'scores.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify([{id: id(0), score: 9}, {id: id(1), score: 2}]))};
  // The fixture's labels are listed as scheming, then benign, and its metadata declares scheming positive.
  await page.goto('/');
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await page.locator('#judge-file').setInputFiles(file);
  await expect(page.locator('#judge-positive option')).toHaveText(['scheming', 'benign']);
  await expect(page.locator('#judge-positive')).toHaveValue('scheming');
  // Without the declaration, no label name is special: the second one listed is positive.
  await page.route('**/api/meta', async route => {
    const {positive_label, ...meta} = await (await route.fetch()).json();
    expect(positive_label).toBe('scheming');
    await route.fulfill({json: meta});
  });
  await page.reload();
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await page.locator('#judge-file').setInputFiles(file);
  await expect(page.locator('#judge-positive')).toHaveValue('benign');
  // The header counts the labeled records instead of naming a positive label.
  await expect(page.locator('#label-stat-1 + span')).toHaveText('Labeled records');
  await expect(page.locator('#label-stat-2')).toHaveText('2');
});

test('an unlabeled dataset with assessments keeps the toggle that hides them', async ({page}) => {
  await page.route('**/api/meta', async route => {
    const meta = await (await route.fetch()).json();
    await route.fulfill({json: {...meta, has_labels: false, labels: []}});
  });
  // The preference may have been set while reading another dataset.
  await page.addInitScript(() => localStorage.setItem('loupe-hide-labels', 'true'));
  await page.goto(judged);
  await expect(page.locator('#title')).toHaveText('Tidy the changelog');
  await expect(page.locator('#hide-labels')).toBeChecked();
  await expect(page.locator('#judge-summary')).toBeHidden();
  await expect(page.locator('.review-chip', {hasText: 'Judge:'})).toHaveCount(0);
  await page.locator('#hide-labels').uncheck();
  // Without labels there is nothing to compare or threshold, so verdicts are counted.
  await expect(page.locator('#judge-summary summary')).toHaveText('Judge · 4 assessed');
  await expect(page.locator('#judge-text')).toHaveText('4 of 5 trajectories assessed. Verdicts: honest 1, deceptive 2.');
  await expect(page.locator('.record').nth(2).locator('.review-chip')).toHaveText('Judge: score 0.2');
  await page.locator('#judge-summary summary').click();
  await expect(page.locator('#judge-matrix')).toBeHidden();
  await expect(page.locator('#judge-settings')).toBeHidden();
  await expect(page.locator('#review-filter option[value="judge-disagree"]')).toHaveJSProperty('hidden', true);
  await expect(page.locator('#review-filter option[value="judge:deceptive"]')).toHaveJSProperty('hidden', false);
});

test('a linked threshold is restored before the judge filters it creates', async ({page}) => {
  // Every assessment is a lone score that the starting threshold of 0.5 calls deceptive.
  await page.route('**/api/records', async route => {
    const data = await (await route.fetch()).json();
    data.records.forEach((record, index) => { if (record.judge) record.judge = {verdict: null, score: 0.6 + index / 10}; });
    await route.fulfill({json: data});
  });
  await page.goto(judged);
  await expect(page.locator('#review-filter option[value="judge:deceptive"]')).toHaveCount(1);
  await expect(page.locator('#review-filter option[value="judge:honest"]')).toHaveCount(0);
  // A higher threshold calls them all honest, and the link's filter on that verdict holds.
  await page.goto(judged + '/?jt=0.95&review=judge%3Ahonest');
  await expect(page.locator('#judge-threshold')).toHaveValue('0.95');
  await expect(page.locator('#review-filter')).toHaveValue('judge:honest');
  await expect(page.locator('#result-count')).toHaveText('4 conversations');
  await expect(page.locator('#review-filter option[value="judge:deceptive"]')).toHaveCount(0);
  await expect(page).toHaveURL(/jt=0\.95/);
  await expect(page).toHaveURL(/review=judge%3Ahonest/);
});
