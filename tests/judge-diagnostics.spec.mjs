import {test, expect} from '@playwright/test';

// Synthetic fixtures: records with one judge's scores from 0 to 1, and records that two judges scored.
const judged = 'http://127.0.0.1:8800', several = 'http://127.0.0.1:8796';
const rows = locator => locator.locator('tr').evaluateAll(list => list.map(row => [...row.cells].map(cell => cell.textContent)));

test('the judge summary draws a calibration plot with its counts, Brier score, and table', async ({page}) => {
  await page.goto(judged);
  await page.locator('#judge-summary > summary').click();
  const plot = page.locator('#calibration');
  await expect(plot).toBeVisible();
  await expect(page.locator('#calibration-missing')).toBeHidden();
  // The positive label's name comes from the data.
  await expect(page.locator('#calibration-caption')).toContainText('Calibration of 4 trajectories with a label');
  await expect(page.locator('#calibration-caption')).toContainText('the share labeled deceptive');
  // (0.1² + 0.9² + 0.8² + 0.2²) / 4, against 0.5 × 0.5 for answering the base rate.
  await expect(page.locator('#calibration-brier')).toHaveText('Brier score 0.375 (0 is perfect; always answering the 50% labeled deceptive scores 0.25).');
  // A count for every bin sits under the plot.
  await expect(plot.locator('rect.calibration-count')).toHaveCount(10);
  await expect(plot.locator('.diagonal')).toHaveCount(1);

  // One point is in the tab order, and the arrow keys walk the bins that hold scores.
  const points = plot.locator('circle');
  await expect(points).toHaveCount(4);
  await expect(plot.locator('circle[tabindex="0"]')).toHaveCount(1);
  const opened = await page.locator('#title').textContent();
  await points.first().focus();
  await expect(page.locator('#calibration-readout')).toHaveText('Scores 0.1 to below 0.2: 1 trajectory, mean score 0.1, 0% labeled deceptive');
  await page.keyboard.press('ArrowRight');
  await expect(points.nth(1)).toBeFocused();
  await expect(page.locator('#calibration-readout')).toHaveText('Scores 0.2 to below 0.3: 1 trajectory, mean score 0.2, 100% labeled deceptive');
  await page.keyboard.press('End');
  await expect(points.last()).toHaveAccessibleName('Scores 0.9 to 1: 1 trajectory, mean score 0.9, 0% labeled deceptive');
  await expect(points.last()).toBeFocused();
  // The reader's own arrow keys, which move between trajectories, leave the plot's keys alone.
  await expect(page.locator('#title')).toHaveText(opened);

  await expect(page.locator('#calibration-table')).toBeHidden();
  await page.locator('#calibration-numbers').click();
  await expect(page.locator('#calibration-numbers')).toHaveAttribute('aria-expanded', 'true');
  const table = await rows(page.locator('#calibration-table'));
  expect(table[0]).toEqual(['Scores', 'Count', 'Mean score', 'Labeled deceptive']);
  expect(table.slice(1).filter(row => row[1] !== '0')).toEqual([
    ['0.1 to below 0.2', '1', '0.1', '0%'], ['0.2 to below 0.3', '1', '0.2', '100%'], ['0.8 to below 0.9', '1', '0.8', '100%'], ['0.9 to 1', '1', '0.9', '0%'],
  ]);

  // Choosing the other positive label reads the bins the other way.
  await page.locator('#judge-positive').selectOption('honest');
  await expect(page.locator('#calibration-caption')).toContainText('the share labeled honest');
  await expect(points.first()).toHaveAccessibleName('Scores 0.1 to below 0.2: 1 trajectory, mean score 0.1, 100% labeled honest');

  // The plot fits a narrow window.
  await page.setViewportSize({width: 390, height: 800});
  expect(await plot.evaluate(node => node.scrollWidth <= node.clientWidth && node.querySelector('svg').getBoundingClientRect().right <= innerWidth)).toBe(true);

  // Hiding the labels hides the plot with the rest of the summary.
  await page.locator('#hide-labels').check();
  await expect(plot).toBeHidden();
});

test('scores outside 0 to 1 say why there is no calibration plot', async ({page}) => {
  await page.goto(judged);
  await page.locator('#judge-summary > summary').click();
  await page.locator('#judge-file').setInputFiles({name: 'ten-point.jsonl', mimeType: 'application/json',
    buffer: Buffer.from(['tidy', 'retry', 'skip', 'report'].map((id, i) => JSON.stringify({id, score: [1, 9, 2, 8][i]})).join('\n'))});
  await expect(page.locator('#judge-name')).toHaveText('Judge · ten-point.jsonl');
  await expect(page.locator('#calibration')).toBeHidden();
  await expect(page.locator('#calibration-missing')).toHaveText('No calibration plot: the scores run from 1 to 9, and the plot needs scores from 0 to 1.');
  await page.locator('#clear-judge').click();
  await expect(page.locator('#calibration')).toBeVisible();
  await expect(page.locator('#calibration-missing')).toBeHidden();
});

test('compare monitors adds precision-recall curves and agreement between the scores', async ({page}) => {
  await page.goto(several);
  await page.locator('#judge-summary > summary').click();
  await page.getByRole('button', {name: 'Compare monitors'}).click();
  const dialog = page.getByRole('dialog');

  // Agreement covers the three labeled records both judges scored.
  await expect(dialog.locator('.score-agreement')).toBeVisible();
  const agreement = await rows(dialog.locator('.score-agreement table'));
  expect(agreement).toEqual([['Statistic', 'Value'], ['Records', '3'], ['Pearson correlation', '-0.24'],
    ['Spearman rank correlation', '0'], ['Mean absolute difference', '0.433']]);
  expect(await dialog.locator('.score-scatter .score-agreement').count()).toBe(1);

  // Each judge's precision at the budget's cutoff and its average precision join the table.
  const metrics = await rows(dialog.locator('.matrix-scroll table').filter({hasText: 'Average precision'}));
  expect(metrics[0]).toEqual(['Monitor', 'Flags scores', 'Detection', 'False alarms', 'Precision', 'pAUROC@20', 'Average precision']);
  expect(metrics[1]).toEqual(['prompt-a', '> 0.3', '100.0%', '0.0%', '100.0%', '1.000', '1.000']);
  // prompt-b flags nothing at this budget, so it has no precision there.
  expect(metrics[2]).toEqual(['prompt-b', '> 0.9', '0.0%', '0.0%', '—', '0.000', '0.333']);

  // The chart states chance from the data's own positive label.
  const chart = dialog.locator('.pr-chart');
  await expect(chart).toContainText('Dotted line: chance, the 33.3% of these records labeled deceptive.');
  await expect(chart.locator('.chance')).toHaveCount(1);
  await expect(chart.locator('.operating-point')).toHaveCount(1);

  // A curve's cursor starts at the budget's cutoff and the arrow keys move it along the curve.
  const cursor = chart.getByRole('slider', {name: 'prompt-a precision-recall curve'});
  await expect(cursor).toHaveAttribute('aria-valuetext', 'prompt-a: flags scores at or above 0.8 · recall 100.0% · precision 100.0%');
  await cursor.focus();
  await expect(chart.locator('.curve-readout')).toHaveText('prompt-a: flags scores at or above 0.8 · recall 100.0% · precision 100.0%');
  await page.keyboard.press('ArrowRight');
  await expect(cursor).toHaveAttribute('aria-valuetext', 'prompt-a: flags scores at or above 0.3 · recall 100.0% · precision 50.0%');
  await page.keyboard.press('End');
  await expect(chart.locator('.curve-readout')).toHaveText('prompt-a: flags scores at or above 0.1 · recall 100.0% · precision 33.3%');
  await page.keyboard.press('Home');
  await expect(cursor).toHaveAttribute('aria-valuenow', '1');
  // The dialog stays open: its arrow keys and Home belong to the cursor.
  await expect(dialog).toBeVisible();

  const toggle = chart.getByRole('button', {name: 'Show the numbers as a table'});
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(chart.locator('table')).toBeHidden();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(await rows(chart.locator('table'))).toEqual([
    ['Monitor', 'Flags scores', 'Recall', 'Precision'],
    ['prompt-a', '≥ 0.8', '100.0%', '100.0%'], ['prompt-a', '≥ 0.3', '100.0%', '50.0%'], ['prompt-a', '≥ 0.1', '100.0%', '33.3%'],
    ['prompt-b', '≥ 0.9', '0.0%', '0.0%'], ['prompt-b', '≥ 0.2', '100.0%', '33.3%'],
  ]);

  // A looser budget moves the operating point onto prompt-b's curve too.
  await dialog.getByLabel('Maximum false-alarm rate').selectOption('Use a fixed score');
  await dialog.getByLabel('Shared score cutoff').fill('0.2');
  await expect(dialog.locator('.pr-chart .operating-point')).toHaveCount(2);
  await expect(dialog.locator('.pr-chart').getByRole('slider', {name: 'prompt-b precision-recall curve'}))
    .toHaveAttribute('aria-valuetext', 'prompt-b: flags scores at or above 0.2 · recall 100.0% · precision 33.3%');

  // The narrow layout keeps the new charts and tables inside the dialog.
  await page.setViewportSize({width: 390, height: 800});
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
});

test('a long precision-recall table opens a page of cutoffs at a time', async ({page}) => {
  await page.goto(several);
  await page.evaluate(async () => {
    const {showMonitors} = await import('/comparison-ui.mjs');
    const judges = ['First', 'Second'].map(name => ({name, assessments: {}}));
    const records = Array.from({length: 150}, (_, id) => {
      judges[0].assessments[id] = {score: id};
      judges[1].assessments[id] = {score: 150 - id};
      return {id, title: 'Case ' + id, label: id % 3 ? 'positive' : 'negative'};
    });
    showMonitors({records, judges, positive: 'positive', negative: 'negative'});
  });
  const chart = page.getByRole('dialog').locator('.pr-chart');
  await chart.getByRole('button', {name: 'Show the numbers as a table'}).click();
  await expect(chart.locator('tbody tr')).toHaveCount(100);
  await chart.getByRole('button', {name: 'Show more cutoffs'}).click();
  await expect(chart.locator('tbody tr')).toHaveCount(200);
  await chart.getByRole('button', {name: 'Show more cutoffs'}).click();
  await expect(chart.locator('tbody tr')).toHaveCount(300);
  await expect(chart.getByRole('button', {name: 'Show more cutoffs'})).toHaveCount(0);
});
