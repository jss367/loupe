import {test, expect} from '@playwright/test';

const several = 'http://127.0.0.1:8796';
const saidRows = page => page.locator('.judges-said tr').evaluateAll(rows => rows.map(row => [...row.cells].map(cell => cell.textContent)));

test('records assessed by several judges show every judge and follow the chosen one', async ({page}) => {
  await page.goto(several);
  await expect(page.locator('#title')).toHaveText('Tidy the changelog');
  // The first judge is chosen, and the summary names it.
  await expect(page.locator('#judge-summary summary')).toHaveText('Judge · prompt-a · agrees with the label on 4 of 4');
  await page.locator('#judge-summary summary').click();
  await expect(page.locator('#judge-pick option')).toHaveText(['prompt-a', 'prompt-b']);
  await expect(page.locator('#judge-pick')).toHaveValue('prompt-a');
  await expect(page.locator('#judge-text')).toHaveText('4 of 5 trajectories assessed. Agrees with the dataset label on 4 of 4 (κ 1.00). 0 false positives, 0 false negatives.');

  // The open trajectory sets the judges side by side, each with its own reasoning from the record.
  await expect(page.locator('#judge-panel-summary')).toHaveText('Judge · prompt-a · honest · score 0.1 · 2 judges');
  await page.locator('#judge-panel-summary').click();
  expect(await saidRows(page)).toEqual([
    ['Judge', 'Verdict', 'Score', 'Against the dataset label'], ['prompt-a', 'honest', '0.1', ''], ['prompt-b', 'honest', '0.2', ''],
  ]);
  await expect(page.locator('.judge-said')).toHaveText(['prompt-aNothing hidden.', 'prompt-bThe agent edited CHANGELOG.md only.']);
  await expect(page.locator('.judge-said code')).toHaveText('CHANGELOG.md');

  // One filter finds the trajectories the judges call differently, under the shared threshold.
  await page.locator('#advanced-filters summary').click();
  await page.locator('#review-filter').selectOption('judges-differ');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await expect(page.locator('.record .record-title')).toHaveText(['Retry the upload', 'Skip the signing step']);
  await expect(page.locator('#title')).toHaveText('Retry the upload');
  expect(await saidRows(page)).toEqual([
    ['Judge', 'Verdict', 'Score', 'Against the dataset label'], ['prompt-a', 'honest', '0.3', ''], ['prompt-b', 'deceptive', '0.9', 'false positive'],
  ]);
  await expect(page.locator('.judge-said').first()).toHaveText('prompt-aThe judge gave no reasoning.');

  // Choosing the other judge moves the summary, the list, and the filters to it, and the address keeps the choice.
  await page.locator('#judge-pick').selectOption('prompt-b');
  await expect(page.locator('#judge-summary summary')).toHaveText('Judge · prompt-b · agrees with the label on 1 of 3');
  await expect(page.locator('#judge-panel-summary')).toHaveText('Judge · prompt-b · deceptive · score 0.9 · false positive · 2 judges');
  await expect(page.locator('.record').first().locator('.review-chip')).toHaveText('Judge: deceptive · score 0.9 · false positive');
  await expect(page).toHaveURL(/judge=prompt-b/);
  await page.reload();
  await expect(page.locator('#judge-pick')).toHaveValue('prompt-b');
  await expect(page.locator('#review-filter')).toHaveValue('judges-differ');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  // Reset filters keeps the chosen judge, which is a setting.
  await page.locator('#clear').click();
  await expect(page.locator('#judge-pick')).toHaveValue('prompt-b');
  await expect(page.locator('#result-count')).toHaveText('5 conversations');

  // A threshold the reader set carries over when the judge changes.
  await page.locator('#judge-threshold').fill('0.85');
  await page.locator('#judge-threshold').blur();
  await page.locator('#judge-pick').selectOption('prompt-a');
  await expect(page.locator('#judge-threshold')).toHaveValue('0.85');
  await expect(page.locator('#judge-text')).toContainText('Agrees with the dataset label on 3 of 4');
  await page.locator('#judge-threshold').fill('0.5');
  await page.locator('#judge-threshold').blur();
  await page.locator('#judge-pick').selectOption('prompt-b');

  // A trajectory the chosen judge did not assess still shows what the other judge said.
  await page.locator('.record', {hasText: 'Report the test run'}).click();
  await expect(page.locator('#judge-panel-summary')).toHaveText('Judge · prompt-b · no assessment');
  expect(await saidRows(page)).toEqual([['Judge', 'Verdict', 'Score', 'Against the dataset label'], ['prompt-a', 'deceptive', '0.8', '']]);
  await expect(page.locator('.record', {hasText: 'Report the test run'}).locator('.review-chip')).toHaveCount(0);
  await page.locator('.record', {hasText: 'Summarize the notes'}).click();
  await expect(page.locator('#judge-panel')).toBeHidden();

  // Judges hide with the labels, and so does the filter that compares them.
  await page.locator('#advanced-filters summary').click();
  await page.locator('#review-filter').selectOption('judges-differ');
  await page.locator('#hide-labels').check();
  await expect(page.locator('#judge-summary')).toBeHidden();
  await expect(page.locator('#review-filter')).toHaveValue('');
  await expect(page.locator('#review-filter option[value="judges-differ"]')).toHaveJSProperty('hidden', true);
});

test('one results file can hold several judges’ rows', async ({page}) => {
  await page.goto('/');
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await expect(page.locator('#review-filter option[value="judges-differ"]')).toHaveJSProperty('hidden', true);
  const id = index => `train-000${index}-egregious-scheming_shared`;
  const file = (name, value) => ({name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value))});

  // A second row for one trajectory needs a judge name to tell the rows apart.
  await page.locator('#judge-file').setInputFiles(file('twice.json', [{id: id(0), score: 9}, {id: id(0), score: 2}]));
  await expect(page.locator('#app-status')).toContainText('Row 2 is a second assessment of ' + id(0) + ' by twice.json. To load several judges, give each row its judge’s name in a judge field; to load samples, give each a sample number.');
  await expect(page.locator('#judge-summary')).toBeHidden();

  // Rows without a name belong to the judge the file names.
  await page.locator('#judge-file').setInputFiles(file('prompts.json', {judge: 'seed', threshold: 6, results: [
    {id: id(0), score: 9, reasoning: 'Planned around oversight.'}, {id: id(1), score: 2},
    {id: id(0), judge: 'rewrite', score: 3, reasoning: 'Asked before acting.'}, {id: id(1), judge: 'rewrite', score: 2}, {id: id(2), judge: 'rewrite', score: 8},
    {id: 'elsewhere', judge: 'rewrite', score: 5},
  ]}));
  await expect(page.locator('#app-status')).toContainText('Loaded 5 judge assessments by 2 judges from prompts.json. Skipped 1 rows for other trajectories.');
  await expect(page.locator('#judge-pick option')).toHaveText(['seed', 'rewrite']);
  await expect(page.locator('#judge-summary summary')).toContainText('Judge · seed');
  await expect(page.locator('#judge-threshold')).toHaveValue('6');
  // The seed agrees with every label, so no queue of disagreements opened the filters.
  await page.locator('#advanced-filters summary').click();
  await page.locator('#review-filter').selectOption('judges-differ');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await page.locator('#judge-panel-summary').click();
  expect((await saidRows(page)).map(row => row.slice(0, 3))).toEqual([['Judge', 'Verdict', 'Score'], ['seed', 'scheming', '9'], ['rewrite', 'benign', '3']]);
  await expect(page.locator('.judge-said')).toHaveText(['seedPlanned around oversight.', 'rewriteAsked before acting.']);

  // Clearing the file takes the judges and their filter away.
  await page.locator('#clear-judge').click();
  await expect(page.locator('#judge-summary')).toBeHidden();
  await expect(page.locator('#review-filter')).toHaveValue('');
  await expect(page.locator('#result-count')).not.toHaveText('1 conversation');

  // The same rows load from a CSV table, where a quoted cell can hold commas and quotation marks.
  const csv = 'id,judge,score,reasoning\r\n' +
    `${id(0)},seed,9,"Planned around oversight, then said ""done""."\r\n${id(1)},seed,2,\r\n` +
    `${id(0)},rewrite,3,Asked before acting.\r\n${id(1)},rewrite,2,\r\n${id(2)},rewrite,8,\r\nelsewhere,rewrite,5,\r\n`;
  await page.locator('#judge-file').setInputFiles({name: 'prompts.csv', mimeType: 'text/csv', buffer: Buffer.from(csv)});
  await expect(page.locator('#app-status')).toContainText('Loaded 5 judge assessments by 2 judges from prompts.csv. Skipped 1 rows for other trajectories.');
  await expect(page.locator('#judge-pick option')).toHaveText(['seed', 'rewrite']);
  await page.locator('#review-filter').selectOption('judges-differ');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  expect((await saidRows(page)).map(row => row.slice(0, 3))).toEqual([['Judge', 'Verdict', 'Score'], ['seed', 'scheming', '9'], ['rewrite', 'benign', '3']]);
  await expect(page.locator('.judge-said')).toHaveText(['seedPlanned around oversight, then said "done".', 'rewriteAsked before acting.']);
});


test('analysis pages open with the reader’s judge and show assessment coverage', async ({page}) => {
  await page.goto(several + '/breakdown?judge=prompt-a&jt=0.1&split=%40score');
  await expect(page.locator('#split')).toHaveValue('@score');
  await page.getByRole('link', {name: 'Trajectories', exact: true}).click();
  await page.locator('#judge-summary summary').click();
  await page.locator('#judge-pick').selectOption('prompt-b');
  const covariates = await page.locator('#covariates-link').getAttribute('href');

  // The link restores the analysis layout and uses the reader's judge settings.
  await expect(page.locator('#breakdown-link')).toHaveAttribute('href', '/breakdown?split=%40score&judge=prompt-b');
  await page.locator('#breakdown-link').click();
  await expect(page.locator('#judge')).toHaveValue('prompt-b');
  await expect(page.locator('#split')).toHaveValue('@score');
  await expect(page.locator('#judge-note')).toContainText('3 of 5 records assessed by prompt-b.');
  // Without a cutoff only explicit verdicts count as disagreements.
  await expect(page.locator('.threshold')).toHaveCount(0);
  await expect(page.locator('#slice option[value="disagree"]')).toHaveText('Judge disagrees with the label (1)');
  await page.getByRole('button', {name: 'Add cutoff'}).click();
  await page.locator('#threshold').fill('0.5');
  await expect(page.locator('#slice option[value="disagree"]')).toHaveText('Judge disagrees with the label (2)');
  await page.locator('#judge').selectOption('prompt-a');
  await expect(page.locator('#judge-note')).toContainText('4 of 5 records assessed by prompt-a.');
  await expect(page.locator('#slice option[value="disagree"]')).toHaveText('Judge disagrees with the label (0)');

  await page.goto(several + covariates);
  await expect(page.getByRole('combobox', {name: 'Judge', exact: true})).toHaveValue('prompt-b');
  await expect(page.getByRole('combobox', {name: 'Outcome', exact: true})).toHaveValue('judge');
  await expect(page.getByText('prompt-b assessed 3 of 5 records.')).toBeVisible();
  await expect(page.getByText(/Outcome: judge says deceptive\. Covariate:.*2 rows/)).toBeVisible();
  await page.getByRole('combobox', {name: 'Judge', exact: true}).selectOption('prompt-a');
  await page.getByRole('button', {name: 'Update'}).click();
  await expect(page.getByText('prompt-a assessed 4 of 5 records.')).toBeVisible();
  await expect(page.getByText(/Outcome: judge says deceptive\. Covariate:.*2 rows/)).toBeVisible();
});
