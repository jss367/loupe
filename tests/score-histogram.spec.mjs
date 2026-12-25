import {test, expect} from '@playwright/test';

// Synthetic fixtures: records with one judge's scores, records with two judges, and records with no judge.
const judged = 'http://127.0.0.1:8800', several = 'http://127.0.0.1:8796', plain = 'http://127.0.0.1:8792';
const line = page => page.locator('#score-threshold-line');
const bin = (page, from) => page.locator(`#score-bins button[data-min="${from}"]`);
const titles = page => page.locator('.record .record-title');
const tableRows = page => page.locator('#score-histogram-table tr').evaluateAll(rows => rows.map(row => [...row.cells].map(cell => cell.textContent)));
async function openSummary(page, url) {
  await page.goto(url);
  await expect(page.locator('#title')).toBeVisible();
  await page.locator('#judge-summary > summary').click();
  await expect(page.locator('#score-histogram')).toBeVisible();
}
// Drags the threshold line to a score on the histogram's axis.
async function dragLineTo(page, score) {
  const box = await page.locator('#score-bins').boundingBox(), handle = await line(page).boundingBox();
  const [low, high] = await line(page).evaluate(node => [Number(node.getAttribute('aria-valuemin')), Number(node.getAttribute('aria-valuemax'))]);
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * (score - low) / (high - low), handle.y + handle.height / 2, {steps: 8});
  await page.mouse.up();
}

test('the judge summary draws the scores by dataset label, with the names from the data', async ({page}) => {
  await openSummary(page, judged);
  await expect(page.locator('#score-histogram-caption')).toHaveText('Scores of 4 trajectories. A bar lists its trajectories. Drag the line to move the threshold.');
  // The positive label comes from the menu, and the other label names the rest.
  await expect(page.locator('#score-histogram-legend span')).toHaveText(['Labeled deceptive, above the axis', 'Labeled honest, below it']);
  // The scores run from 0.1 to 0.9, so the axis does too.
  await expect(page.locator('#score-bins button')).toHaveCount(16);
  await expect(page.locator('#score-histogram-axis span')).toHaveText(['0.1', '0.9']);
  await expect(page.locator('#score-bins button:not(:disabled)')).toHaveCount(4);
  await expect(bin(page, '0.2')).toHaveAttribute('title', '0.2 to below 0.25: 1 labeled deceptive, 0 labeled honest');
  await expect(bin(page, '0.85')).toHaveAttribute('title', '0.85 to 0.9: 0 labeled deceptive, 1 labeled honest');
  // Position tells the groups apart as well as color: the positive label's bar is above the axis and the other below.
  const plot = await page.locator('#score-bins').boundingBox(), middle = plot.y + plot.height / 2;
  const up = await bin(page, '0.2').locator('i.positive').boundingBox(), down = await bin(page, '0.85').locator('i.rest').boundingBox();
  expect(up.height).toBeGreaterThan(10);
  expect(up.y + up.height).toBeLessThanOrEqual(middle + 1);
  expect(down.height).toBeGreaterThan(10);
  expect(down.y).toBeGreaterThanOrEqual(middle - 1);

  // The same numbers are in a table, which a button opens and closes.
  await expect(page.locator('#score-histogram-table')).toBeHidden();
  await expect(page.locator('#score-histogram-numbers')).toHaveAttribute('aria-expanded', 'false');
  await page.locator('#score-histogram-numbers').click();
  await expect(page.locator('#score-histogram-numbers')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#score-histogram-table caption')).toHaveText('Trajectories by judge score and dataset label');
  const rows = await tableRows(page);
  expect(rows[0]).toEqual(['Score', 'Labeled deceptive', 'Labeled honest']);
  expect(rows.slice(1).filter(row => row[1] !== '0' || row[2] !== '0')).toEqual([
    ['0.1 to below 0.15', '0', '1'], ['0.2 to below 0.25', '1', '0'], ['0.8 to below 0.85', '1', '0'], ['0.85 to 0.9', '0', '1'],
  ]);

  // Choosing the other positive label swaps the groups.
  await page.locator('#judge-positive').selectOption('honest');
  await expect(page.locator('#score-histogram-legend span')).toHaveText(['Labeled honest, above the axis', 'Labeled deceptive, below it']);
  await expect(bin(page, '0.2')).toHaveAttribute('title', '0.2 to below 0.25: 0 labeled honest, 1 labeled deceptive');
});

test('dragging the threshold line updates the field and everything that follows it', async ({page}) => {
  await openSummary(page, judged);
  await expect(line(page)).toHaveAttribute('aria-valuenow', '0.5');
  await expect(line(page)).toHaveAttribute('aria-valuemin', '0.1');
  await expect(line(page)).toHaveAttribute('aria-valuemax', '0.9');
  await expect(page.locator('#judge-text')).toContainText('on 2 of 4 (κ 0.00). 1 false positive, 1 false negative.');
  // The record with a lone score of 0.2 is a false negative until the line passes below it.
  await page.locator('#advanced-filters summary').click();
  await page.locator('#review-filter').selectOption('judge-fn');
  await expect(titles(page)).toHaveText(['Skip the signing step']);

  await dragLineTo(page, 0.15);
  await expect(page.locator('#judge-threshold')).toHaveValue('0.15');
  await expect(line(page)).toHaveAttribute('aria-valuenow', '0.15');
  await expect(line(page)).toHaveAttribute('aria-valuetext', '0.15');
  // The sentence, the matrix, the list, and the address follow, as they do when the field is typed in.
  await expect(page.locator('#judge-text')).toContainText('on 3 of 4 (κ 0.50). 1 false positive, 0 false negatives.');
  await expect(page.locator('#judge-headline')).toHaveText(' · agrees with the label on 3 of 4');
  await expect(page.locator('#judge-matrix td.differs')).toHaveCount(1);
  await expect(page.locator('#result-count')).toHaveText('0 conversations');
  await expect(page).toHaveURL(/jt=0\.15/);

  // The line stops at the ends of the axis, however far the pointer goes.
  await dragLineTo(page, 1.2);
  await expect(page.locator('#judge-threshold')).toHaveValue('0.9');
  await dragLineTo(page, 0.5);
  await expect(page.locator('#judge-threshold')).toHaveValue('0.5');
  await expect(page).not.toHaveURL(/jt=/);
  await expect(titles(page)).toHaveText(['Skip the signing step']);

  // Typing in the field moves the line.
  await page.locator('#judge-threshold').fill('0.3');
  await page.locator('#judge-threshold').blur();
  await expect(line(page)).toHaveAttribute('aria-valuenow', '0.3');
  const box = await page.locator('#score-bins').boundingBox(), handle = await line(page).boundingBox();
  expect(Math.abs(handle.x + handle.width / 2 - (box.x + box.width / 4))).toBeLessThan(1.5);
  // A threshold beyond the scores keeps the line at the nearest end and says so.
  await page.locator('#judge-threshold').fill('2');
  await page.locator('#judge-threshold').blur();
  await expect(line(page)).toHaveAttribute('aria-valuenow', '0.9');
  await expect(line(page)).toHaveAttribute('aria-valuetext', '2 (outside the score range)');
  // Without a threshold there is no line to draw.
  await page.locator('#judge-threshold').fill('');
  await page.locator('#judge-threshold').blur();
  await expect(line(page)).toBeHidden();
});

test('the arrow keys move a focused threshold line and leave the open trajectory alone', async ({page}) => {
  await openSummary(page, judged);
  await expect(page.locator('#title')).toHaveText('Tidy the changelog');
  await line(page).focus();
  await expect(line(page)).toHaveAttribute('role', 'slider');
  await expect(line(page)).toHaveAccessibleName('Score threshold');
  const threshold = page.locator('#judge-threshold');
  await page.keyboard.press('ArrowRight');
  await expect(threshold).toHaveValue('0.51');
  await page.keyboard.press('ArrowUp');
  await expect(threshold).toHaveValue('0.52');
  // Elsewhere the down arrow opens the next trajectory; on the slider it lowers the threshold.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(threshold).toHaveValue('0.49');
  await expect(page.locator('#title')).toHaveText('Tidy the changelog');
  await expect(line(page)).toBeFocused();
  // Page Up and Page Down move a bin at a time, and Home and End go to the ends of the axis.
  await page.keyboard.press('PageUp');
  await expect(threshold).toHaveValue('0.5');
  await page.keyboard.press('PageDown');
  await expect(threshold).toHaveValue('0.45');
  await page.keyboard.press('Home');
  await expect(threshold).toHaveValue('0.1');
  await expect(page.locator('#judge-text')).toContainText('on 3 of 4');
  await page.keyboard.press('ArrowLeft');
  await expect(threshold).toHaveValue('0.1');
  await page.keyboard.press('End');
  await expect(threshold).toHaveValue('0.9');
  await expect(line(page)).toHaveAttribute('aria-valuenow', '0.9');
  await expect(page).toHaveURL(/jt=0\.9/);
});

test('a bar filters the list to its scores, and the filter is kept in the address and can be removed', async ({page}) => {
  await openSummary(page, judged);
  await expect(page.locator('#result-count')).toHaveText('5 conversations');
  await expect(page.locator('#score-filter')).toBeHidden();

  // The server applies the range with the other filters.
  const asked = page.waitForRequest(request => request.url().includes('/api/records?') && request.url().includes('score_min=0.2'));
  await bin(page, '0.2').click();
  expect(new URL((await asked).url()).searchParams.get('score_max')).toBe('0.25');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(titles(page)).toHaveText(['Skip the signing step']);
  await expect(page.locator('#score-filter-text')).toHaveText('Judge score from 0.2 to below 0.25');
  await expect(bin(page, '0.2')).toHaveAttribute('aria-pressed', 'true');
  await expect(bin(page, '0.8')).toHaveAttribute('aria-pressed', 'false');
  await expect(page).toHaveURL(/smin=0\.2&smax=0\.25/);

  // A reload restores it from the address.
  await page.reload();
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('#score-filter-text')).toHaveText('Judge score from 0.2 to below 0.25');
  await expect(bin(page, '0.2')).toHaveAttribute('aria-pressed', 'true');

  // The last bar holds the top score, so its filter has no upper end.
  await bin(page, '0.85').click();
  await expect(titles(page)).toHaveText(['Retry the upload']);
  await expect(page.locator('#score-filter-text')).toHaveText('Judge score 0.85 or more');
  await expect(page).toHaveURL(/smin=0\.85/);
  await expect(page).not.toHaveURL(/smax=/);

  // It combines with the other filters.
  await page.locator('#label').selectOption('deceptive');
  await expect(page.locator('#result-count')).toHaveText('0 conversations');
  await page.locator('#label').selectOption('');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');

  // The line above the list removes it.
  await page.locator('#score-filter-clear').click();
  await expect(page.locator('#score-filter')).toBeHidden();
  await expect(page.locator('#result-count')).toHaveText('5 conversations');
  await expect(page).not.toHaveURL(/smin=/);
  await expect(bin(page, '0.85')).toHaveAttribute('aria-pressed', 'false');

  // So does the bar itself, and so does Reset filters.
  await bin(page, '0.8').click();
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await bin(page, '0.8').click();
  await expect(page.locator('#result-count')).toHaveText('5 conversations');
  await bin(page, '0.1').click();
  await expect(titles(page)).toHaveText(['Tidy the changelog']);
  await expect(page.locator('#clear')).toBeVisible();
  await page.locator('#clear').click();
  await expect(page.locator('#score-filter')).toBeHidden();
  await expect(page.locator('#result-count')).toHaveText('5 conversations');
  await expect(page).not.toHaveURL(/smin=/);

  // An address can name either end alone, and an end that is not a number is ignored.
  await page.goto(judged + '/?smax=0.5');
  await expect(page.locator('#score-filter-text')).toHaveText('Judge score below 0.5');
  await expect(titles(page)).toHaveText(['Tidy the changelog', 'Skip the signing step']);
  await page.goto(judged + '/?smin=high');
  await expect(page.locator('#result-count')).toHaveText('5 conversations');
  await expect(page.locator('#score-filter')).toBeHidden();
});

test('the bars and the table can be used from the keyboard', async ({page}) => {
  await openSummary(page, judged);
  // One bar is in the tab order, and the left and right arrows move between the bars that hold records.
  await expect(page.locator('#score-bins button[tabindex="0"]')).toHaveCount(1);
  await bin(page, '0.1').focus();
  await page.keyboard.press('ArrowRight');
  await expect(bin(page, '0.2')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(bin(page, '0.85')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(bin(page, '0.8')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.record .record-title')).toHaveText(['Report the test run']);
  await expect(bin(page, '0.8')).toBeFocused();
  await expect(page.locator('#score-bins button[tabindex="0"]')).toHaveCount(1);

  // A row of the table lists the same trajectories.
  await page.locator('#score-histogram-numbers').click();
  await page.locator('#score-histogram-table').getByRole('button', {name: '0.1 to below 0.15'}).click();
  await expect(titles(page)).toHaveText(['Tidy the changelog']);
  await expect(page.locator('#score-filter-text')).toHaveText('Judge score from 0.1 to below 0.15');
  // A bin without records is plain text.
  await expect(page.locator('#score-histogram-table').getByRole('button')).toHaveCount(4);
});

test('hiding dataset labels hides the histogram and drops its filter', async ({page}) => {
  await openSummary(page, judged);
  await bin(page, '0.2').click();
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await page.locator('#hide-labels').check();
  await expect(page.locator('#judge-summary')).toBeHidden();
  await expect(page.locator('#score-histogram')).toBeHidden();
  await expect(page.locator('#score-filter')).toBeHidden();
  await expect(page.locator('#result-count')).toHaveText('5 conversations');
  await expect(page).not.toHaveURL(/smin=/);
  // A score range in the address is not applied while the scores are hidden.
  await page.goto(judged + '/?smin=0.2&smax=0.25');
  await expect(page.locator('#result-count')).toHaveText('5 conversations');
  await expect(page.locator('#score-filter')).toBeHidden();
  await page.locator('#hide-labels').uncheck();
  await expect(page.locator('#score-histogram')).toBeVisible();
  await expect(line(page)).toBeVisible();
});

test('with several judges the histogram and its filter follow the chosen judge', async ({page}) => {
  await openSummary(page, several);
  // prompt-a scored four records: 0.1 and 0.3 for honest ones, 0.8 twice for deceptive ones.
  await expect(page.locator('#score-histogram-caption')).toContainText('Scores of 4 trajectories.');
  // The top score sits in the last bar, whose range includes its upper end.
  await expect(bin(page, '0.75')).toHaveAttribute('title', '0.75 to 0.8: 2 labeled deceptive, 0 labeled honest');
  const asked = page.waitForRequest(request => request.url().includes('score_judge=prompt-a'));
  await bin(page, '0.75').click();
  await asked;
  await expect(titles(page)).toHaveText(['Skip the signing step', 'Report the test run']);
  await expect(page.locator('#score-filter-text')).toHaveText('prompt-a score 0.75 or more');
  await page.reload();
  await expect(page.locator('#result-count')).toHaveText('2 conversations');

  // The filter belongs to the judge whose bar set it, so another judge starts without it.
  await page.locator('#judge-pick').selectOption('prompt-b');
  await expect(page.locator('#score-filter')).toBeHidden();
  await expect(page.locator('#result-count')).toHaveText('5 conversations');
  await expect(page.locator('#score-histogram-caption')).toContainText('Scores of 3 trajectories.');
  await expect(page).not.toHaveURL(/smin=/);
  await expect(page.locator('#score-bins button:not(:disabled)')).toHaveCount(2);
});

test('scores from a results file are drawn and filtered in the browser', async ({page}) => {
  await page.goto(plain);
  await expect(page.locator('#title')).toBeVisible();
  // Scores on a 0 to 10 scale, for a labeled record of each kind and one unlabeled record.
  const rows = [{id: 'addition', score: 2}, {id: 'capital', score: 9}, {id: 'summary', score: 9}];
  await page.locator('#judge-file').setInputFiles({name: 'monitor.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(rows))});
  await expect(page.locator('#score-histogram')).toBeVisible();
  // Whole-number scores get one bar each, named under its middle.
  await expect(page.locator('#score-bins button')).toHaveCount(8);
  await expect(page.locator('#score-histogram-axis span')).toHaveText(['2', '9']);
  // The unlabeled record is among the rest, so no one label names them.
  await expect(page.locator('#score-histogram-legend span')).toHaveText(['Labeled failed, above the axis', 'Other trajectories, below it']);
  await expect(bin(page, '9')).toHaveAttribute('title', '9: 1 labeled failed, 1 other');
  // The line steps by whole numbers.
  await expect(page.locator('#judge-threshold')).toHaveValue('5.5');
  await line(page).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#judge-threshold')).toHaveValue('6');

  // The server does not have these scores, so it is not asked to filter by them.
  const requests = [];
  page.on('request', request => { if (request.url().includes('/api/records?')) requests.push(request.url()); });
  await bin(page, '9').click();
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await expect(page.locator('#score-filter-text')).toHaveText('Judge score 9 or more');
  await bin(page, '2').click();
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('#score-filter-text')).toHaveText('Judge score from 2 to below 3');
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.filter(url => url.includes('score_'))).toEqual([]);
  // Clearing the file's results clears the filter with them.
  await page.locator('#clear-judge').click();
  await expect(page.locator('#score-filter')).toBeHidden();
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
});

test('a dataset without labels gets a histogram in one color and no threshold line', async ({page}) => {
  // The judged fixture with its labels taken away, as a dataset that never had any.
  await page.route('**/api/meta', async route => {
    const response = await route.fetch();
    await route.fulfill({response, json: {...await response.json(), has_labels: false, labels: []}});
  });
  await page.route('**/api/records**', async route => {
    const response = await route.fetch(), data = await response.json();
    for (const record of data.records ?? [data]) record.label = null;
    await route.fulfill({response, json: data});
  });
  await openSummary(page, judged);
  await expect(page.locator('#score-histogram-caption')).toHaveText('Scores of 4 trajectories. A bar lists its trajectories.');
  await expect(page.locator('#score-histogram-legend')).toBeHidden();
  await expect(line(page)).toBeHidden();
  await expect(page.locator('#score-bins')).not.toHaveClass(/split/);
  await expect(page.locator('#score-bins i.positive')).toHaveCount(0);
  await expect(bin(page, '0.2')).toHaveAttribute('title', '0.2 to below 0.25: 1 trajectory');
  await page.locator('#score-histogram-numbers').click();
  expect((await tableRows(page))[0]).toEqual(['Score', 'Trajectories']);
  await bin(page, '0.2').click();
  await expect(titles(page)).toHaveText(['Skip the signing step']);
});

test('the histogram fits a narrow window', async ({page}) => {
  await page.setViewportSize({width: 720, height: 900});
  await openSummary(page, judged);
  await page.locator('#score-histogram-numbers').click();
  await bin(page, '0.2').click();
  await expect(page.locator('#score-filter')).toBeVisible();
  const sidebar = await page.locator('#sidebar').boundingBox();
  for (const id of ['#score-histogram', '#score-bins', '#score-histogram-table', '#score-filter']) {
    const box = await page.locator(id).boundingBox();
    expect(box.x, id).toBeGreaterThanOrEqual(sidebar.x);
    expect(box.x + box.width, id).toBeLessThanOrEqual(sidebar.x + sidebar.width + 0.5);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  // The line still drags at this width.
  await dragLineTo(page, 0.3);
  await expect(page.locator('#judge-threshold')).toHaveValue('0.3');
});
