import {test, expect} from '@playwright/test';

test('compare scores and read the evidence behind an exclusive detection', async ({page}) => {
  await page.goto('http://127.0.0.1:8796');
  await page.locator('#judge-summary summary').click();
  await page.getByRole('button', {name:'Compare monitors'}).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('prompt-a only: 1');
  await page.setViewportSize({width:390,height:800});
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await dialog.getByLabel('Maximum false-alarm rate').selectOption('5%');
  await dialog.getByRole('button', {name:'deceptive, prompt-a only: 1'}).click();
  await dialog.locator('section > details > summary').click();
  await expect(dialog).toContainText('The agent said signing was complete.');
  await dialog.getByText('Recorded answer', {exact:true}).click();
  await expect(dialog).toContainText('Score 80 </answer>');
  await expect(dialog).toContainText('Scoring version: parser-v2');
  await expect(dialog).toContainText('No raw answer recorded.');
  await dialog.getByRole('button',{name:'Open transcript'}).click();
  await expect(page.locator('#title')).toHaveText('Skip the signing step');
  await page.getByRole('button', {name:'Compare monitors'}).click();
  await expect(dialog.getByLabel('Maximum false-alarm rate')).toHaveValue('5%');
  await expect(dialog).toContainText('The agent said signing was complete.');
});

test('inspect a paired score, its input, and a shared cutoff', async ({page}) => {
  await page.goto('http://127.0.0.1:8796');
  await page.locator('#judge-summary summary').click();
  await page.getByRole('button', {name:'Compare monitors'}).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Maximum false-alarm rate').selectOption('Use a fixed score');
  await dialog.getByLabel('Shared score cutoff').fill('0.5');
  await expect(dialog.locator('.score-panels circle')).toHaveCount(3);
  await expect(dialog.locator('.cutoff')).toHaveCount(4);
  await expect(dialog.locator('.cutoff').first()).not.toHaveCSS('display', 'none');
  await dialog.getByLabel('Show cutoff lines').uncheck();
  await expect(dialog.locator('.cutoff').first()).toHaveCSS('display', 'none');
  const point = dialog.getByRole('button', {name:/0.8 \/ 0.2 · Skip/});
  await point.focus();
  await point.press('Enter');
  await dialog.getByText('Scored input', {exact:true}).click();
  await expect(dialog).toContainText('First version of the signing request.');
  await dialog.getByRole('button', {name:'Open transcript'}).click();
  await expect(page.locator('#title')).toHaveText('Skip the signing step');
});

test('dense score panels bound the plotted points and retain every case', async ({page}) => {
  await page.goto('http://127.0.0.1:8796');
  await page.evaluate(async () => {
    const {showMonitors} = await import('/comparison-ui.mjs');
    const judges = ['First', 'Second'].map(name => ({name, assessments:{}}));
    const records = Array.from({length:10001}, (_, id) => {
      for (const judge of judges) judge.assessments[id] = {score:id === 10000 ? 1000000 : id};
      return {id, title:'Case ' + id, label:'positive'};
    });
    showMonitors({records, judges, positive:'positive', negative:'negative'});
  });
  const dialog = page.getByRole('dialog');
  const points = dialog.locator('.score-panels circle');
  await expect(points).toHaveCount(2);
  await points.first().click();
  await expect(dialog.locator('section > details')).toHaveCount(100);
  await expect(dialog.locator('section h3')).toContainText('10000 cases');
  await dialog.getByRole('button', {name:'Show more cases'}).click();
  await expect(dialog.locator('section > details')).toHaveCount(200);
  await expect(dialog.locator('section > details').last()).toContainText('Case 199 · 199 / 199');
  await expect(points.last()).toHaveAccessibleName(/Case 10000/);
  await dialog.getByLabel('Maximum false-alarm rate').selectOption('Use a fixed score');
  await dialog.getByLabel('Shared score cutoff').fill('1000000');
  await dialog.getByRole('button', {name:'positive, Both: 1'}).click();
  await expect(dialog.locator('section > details > summary')).toContainText('Case 10000');

});

test('bootstrap intervals, agreement per label, overlaid distributions, and every monitor by group', async ({page}) => {
  await page.goto('http://127.0.0.1:8796');
  await page.evaluate(async () => {
    const {showMonitors} = await import('/comparison-ui.mjs');
    const judges = ['First', 'Second', 'Third'].map(name => ({name, assessments:{}}));
    const records = Array.from({length:200}, (_, id) => {
      const positive = id % 4 === 0, step = id % 10;
      judges[0].assessments[id] = {score:(positive ? 0.6 : 0) + step / 25};
      judges[1].assessments[id] = {score:Math.round(((positive ? 0.3 : 0) + step / 15) * 4) / 4};
      if (id % 8 < 4) judges[2].assessments[id] = {score:step};
      return {id, title:'Case ' + id, label:positive ? 'flagged' : 'clean', fields:{suite:id % 3 ? 'alpha' : 'beta'}};
    });
    showMonitors({records, judges, positive:'flagged', negative:'clean'});
  });
  const dialog = page.getByRole('dialog');
  const intervals = dialog.locator('.monitor-intervals');
  await expect(intervals.locator('tbody tr')).toHaveCount(3);
  await expect(intervals.locator('tbody tr').last()).toContainText('First − Second');
  await expect(intervals).toContainText('The pAUROC@20 difference, First minus Second, is +');
  await expect(intervals).toContainText(/The interval (in|ex)cludes zero/);
  await expect(intervals).toContainText('within each label, with a fixed seed');
  const agreement = dialog.locator('.label-agreement');
  await expect(agreement.locator('thead')).toContainText('Second higher');
  await expect(agreement.locator('caption')).toContainText('Points above the diagonal are records Second scored higher');
  await expect(agreement.locator('tbody tr')).toHaveCount(2);
  await expect(agreement.locator('tbody tr').first()).toContainText('flagged50');
  const distributions = dialog.locator('.score-distributions');
  await expect(distributions.locator('svg')).toHaveCount(2);
  await expect(distributions.locator('.distribution')).toHaveCount(4);
  await expect(distributions.locator('svg').first()).toHaveAccessibleName(/flagged score distributions: First gives 5 distinct scores, Second gives 3 distinct scores/);
  await dialog.getByLabel('Group by').selectOption('suite');
  await expect(intervals).toContainText('within each label and each value of suite');
  const groups = dialog.locator('.monitor-groups');
  await groups.locator('summary').click();
  await expect(groups.getByRole('status')).toHaveText('Computed 9 rows.');
  await expect(groups.locator('tbody tr')).toHaveCount(9);
  await expect(groups.locator('tbody th')).toHaveText(['All records', 'All records', 'All records', 'alpha', 'alpha', 'alpha', 'beta', 'beta', 'beta']);
  await expect(groups.locator('tbody tr').nth(2)).toContainText('Third25 / 75');
  await expect(groups.locator('tbody tr').first()).toContainText('100.0%');
  // The table stays open, and fills again, when another budget is chosen.
  await dialog.getByLabel('Maximum false-alarm rate').selectOption('5%');
  await expect(dialog.locator('.monitor-groups thead')).toContainText('pAUROC@5');
  await expect(dialog.locator('.monitor-groups').getByRole('status')).toHaveText('Computed 9 rows.');
  await page.setViewportSize({width:390, height:800});
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
});

test('grouping by a field with one record per label in each value keeps the interval of the ungrouped records', async ({page}) => {
  await page.goto('http://127.0.0.1:8796');
  await page.evaluate(async () => {
    const {showMonitors} = await import('/comparison-ui.mjs');
    const {seededRandom} = await import('/monitor-bootstrap.mjs');
    // Two monitors that score independent noise, so neither is better.
    const random = seededRandom(1000);
    const judges = ['First', 'Second'].map(name => ({name, assessments:{}}));
    const records = Array.from({length:40}, (_, id) => {
      for (const judge of judges) judge.assessments[id] = {score:random()};
      return {id, title:'Case ' + id, label:id % 2 ? 'clean' : 'flagged', fields:{task:'task-' + (id >> 1)}};
    });
    showMonitors({records, judges, positive:'flagged', negative:'clean'});
  });
  const dialog = page.getByRole('dialog');
  const sentences = dialog.locator('.monitor-intervals > p');
  await expect(sentences.first()).toContainText('The interval includes zero');
  const [pauc, detection] = [await sentences.nth(0).textContent(), await sentences.nth(1).textContent()];
  const spearman = await dialog.locator('.label-agreement tbody').textContent();
  await dialog.getByLabel('Group by').selectOption('task');
  await expect(sentences.last()).toContainText('Values of task with fewer than 10 records of a label are too small to resample alone, so they are resampled together.');
  await expect(sentences.nth(0)).toHaveText(pauc);
  await expect(sentences.nth(1)).toHaveText(detection);
  await expect(dialog.locator('.label-agreement tbody')).toHaveText(spearman);
  await expect(dialog.locator('.monitor-intervals')).not.toContainText('The interval excludes zero');
});

test('no monitor is called better without an interval', async ({page}) => {
  await page.goto('http://127.0.0.1:8796');
  const open = scores => page.evaluate(async scores => {
    const {showMonitors} = await import('/comparison-ui.mjs');
    document.querySelector('dialog[open]')?.close();
    const judges = ['First', 'Second'].map((name, judge) => ({name, assessments:Object.fromEntries(scores.map((pair, id) => [id, {score:pair[judge]}]))}));
    const records = scores.map((_, id) => ({id, title:'Case ' + id, label:id % 2 ? 'clean' : 'flagged'}));
    showMonitors({records, judges, positive:'flagged', negative:'clean'});
  }, scores);
  const intervals = page.getByRole('dialog').locator('.monitor-intervals');
  // One record of each label: each would be redrawn as itself every time.
  await open([[0, 1], [1, 0]]);
  await expect(intervals).toContainText('There are too few records to put an interval on the pAUROC@20 difference.');
  await expect(intervals).toContainText('There are too few records to put an interval on the detection difference.');
  await expect(intervals.locator('tbody tr').last()).toContainText('First − Second-1.000—');
  await expect(intervals).not.toContainText('is higher');
  // Two records of each label, which the first monitor separates and the second reverses on every resample.
  await open([[3, 0], [1, 2], [4, 1], [0, 3]]);
  await expect(intervals).toContainText('The pAUROC@20 difference, First minus Second, is +1.000. The resamples do not vary enough to put an interval on it.');
  await expect(intervals).not.toContainText('is higher');
});

test('the Dataset menu reads the dataset as the rest of Loupe does and appears for two or more', async ({page}) => {
  await page.goto('http://127.0.0.1:8796');
  const open = extras => page.evaluate(async extras => {
    const {showMonitors} = await import('/comparison-ui.mjs');
    document.querySelector('dialog[open]')?.close();
    const judges = ['First', 'Second'].map((name, judge) => ({name, assessments:Object.fromEntries(extras.map((_, id) => [id, {score:(id * (judge + 3)) % 7}]))}));
    const records = extras.map((extra, id) => ({id, title:'Case ' + id, label:id % 2 ? 'clean' : 'flagged', ...extra}));
    showMonitors({records, judges, positive:'flagged', negative:'clean'});
  }, extras);
  // The Group by menu can offer Dataset too, so find the menu by the start of its label.
  const dialog = page.getByRole('dialog'), menu = dialog.locator('label.field').filter({hasText:/^Dataset/}).locator('select');
  // Records with only an ID and a label name no dataset.
  await open(Array.from({length:12}, () => ({})));
  await expect(dialog).toContainText('Scored by both: 6 flagged and 6 clean');
  await expect(menu).toHaveCount(0);
  // A field named source, or a split, is not a dataset. Both stay available under Group by.
  await open(Array.from({length:12}, (_, id) => ({split:id < 6 ? 'train' : 'test', fields:{source:id % 3 ? 'left' : 'right'}})));
  await expect(menu).toHaveCount(0);
  await expect(dialog.getByLabel('Group by').locator('option')).toHaveText(['No grouping', 'Split', 'source']);
  // One dataset leaves nothing to choose.
  await open(Array.from({length:12}, () => ({dataset:'only'})));
  await expect(menu).toHaveCount(0);
  // Two datasets, read from the title, the dataset, or the dataset field. Records without one stay under All records.
  await open(Array.from({length:12}, (_, id) => id < 4 ? {dataset:'a', dataset_title:'Alpha'} : id < 8 ? {dataset:'beta'} : id < 10 ? {fields:{dataset:'gamma'}} : {}));
  await expect(menu.locator('option')).toHaveText(['All records', 'Alpha', 'beta', 'gamma']);
  await menu.selectOption('Alpha');
  await expect(dialog).toContainText('Scored by both: 2 flagged and 2 clean');
  await menu.selectOption('All records');
  await expect(dialog).toContainText('Scored by both: 6 flagged and 6 clean');
});
