import {test,expect} from '@playwright/test';

test('inspect a gap across splits, draw another transcript, and check validation errors', async ({page}) => {
  // Use the real fixture server and its transcript detail endpoint. Only the split assignments are synthetic.
  await page.route('**/api/records?quotes=1', async route => {
    const response = await route.fetch(), data = await response.json();
    const cohorts = {tidy:'a', retry:'c', skip:'b', report:'b', plain:'a'};
    for (const record of data.records) record.fields.cohort = cohorts[record.source_id];
    await route.fulfill({json:data});
  });
  await page.setViewportSize({width:430,height:850});
  await page.goto('http://127.0.0.1:8800/breakdown');
  await page.getByText('Split coverage and examples', {exact:true}).click();
  const panel = page.locator('#split-coverage');
  await panel.getByLabel('Split field').selectOption('cohort');
  for (const [label, value] of [['Training value','a'],['Validation value','b'],['Test value','c'],
    ['Category','suite'],['Second field','owner']]) await panel.getByRole('combobox',{name:label,exact:true}).selectOption(value);
  await expect(panel).toContainText('a 2 / 2 · b 2 / 2 · c 1 / 1');
  await panel.getByLabel('Explore').selectOption({label:'Training coverage'});
  await panel.getByRole('button',{name:'c, minimum 1, 0%',exact:true}).click();
  await expect(panel).toContainText('c combinations with fewer than 1 training records');
  await panel.getByLabel('Explore').selectOption({label:'Test precedents'});
  await panel.getByText('Neither · 1 test record (100%)',{exact:true}).click();
  await panel.getByRole('button',{name:'Inspect',exact:true}).click();
  await expect(panel.locator('article').last().getByRole('link')).toHaveText('Retry the upload');
  await expect(panel.locator('article').last().locator('.messages strong').first()).toHaveText('user');
  await panel.getByRole('combobox',{name:'suite',exact:true}).selectOption('release');
  const cards = panel.locator('article');
  await expect(cards.first().getByRole('link')).toHaveText('Tidy the changelog');
  await panel.getByRole('button',{name:'Next sample'}).click();
  await expect(cards.first().getByRole('link')).toHaveText('Summarize the notes');
  await page.reload();
  await expect(cards.first().getByRole('link')).toHaveText('Summarize the notes');
  await panel.getByLabel('Explore').selectOption({label:'Validation misses'});
  await panel.getByRole('button',{name:'100%',exact:true}).click();
  await expect(panel).toContainText('1 of 1 missed · 95% interval');
  await page.locator('#threshold').fill('0.15');
  await expect(panel.getByRole('button',{name:'100%',exact:true})).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('matched examples show structured tool results and images', async ({page}) => {
  await page.route('**/api/records?quotes=1', async route => {
    const response = await route.fetch(), data = await response.json();
    const cohorts = {tidy:'a', retry:'c', skip:'b', report:'b', plain:'a'};
    for (const record of data.records) record.fields.cohort = cohorts[record.source_id];
    await route.fulfill({json:data});
  });
  await page.route('**/api/records/*', route => route.fulfill({json:{display_messages:[
    {role:'assistant', content:'', content_parts:[{kind:'call', index:0}], tool_calls:[{name:'lookup', args:{q:'x'}}]},
    {role:'tool', content:'', content_parts:[{kind:'result', index:0}], tool_results:[{content:'synthetic output'}]},
    {role:'user', content:'', content_parts:[{kind:'image', alt:'chart'}]},
  ]}}));
  await page.goto('http://127.0.0.1:8800/breakdown');
  await page.getByText('Split coverage and examples', {exact:true}).click();
  const panel = page.locator('#split-coverage');
  await panel.getByLabel('Split field').selectOption('cohort');
  for (const [label, value] of [['Training value','a'],['Validation value','b'],['Test value','c'],
    ['Category','suite'],['Second field','owner']]) await panel.getByRole('combobox',{name:label,exact:true}).selectOption(value);
  await panel.getByLabel('Explore').selectOption({label:'Matched examples'});
  await panel.getByRole('combobox',{name:'suite',exact:true}).selectOption('release');
  const messages = panel.locator('article').first().locator('.messages');
  await expect(messages).toContainText('synthetic output');
  await expect(messages).toContainText('Tool result');
  await expect(messages).toContainText('Image: chart');
  await expect(messages).toContainText('lookup');
});

test('the support map sizes target pairs, colors training support, and opens their examples', async ({page}) => {
  // Synthetic splits and taxonomy over the judged fixture. The report record has no owner.
  const assign = {tidy:['train','release','ana'], plain:['train','build','ben'], skip:['val','release','ben'],
    retry:['test','build','ana'], report:['test','release',null]};
  await page.route('**/api/records?quotes=1', async route => {
    const response = await route.fetch(), data = await response.json();
    for (const record of data.records) {
      const [cohort, suite, owner] = assign[record.source_id];
      record.fields = {cohort, suite, ...(owner ? {owner} : {})};
    }
    await route.fulfill({json:data});
  });
  await page.setViewportSize({width:430,height:850});
  await page.goto('http://127.0.0.1:8800/breakdown');
  await page.getByText('Split coverage and examples', {exact:true}).click();
  const panel = page.locator('#split-coverage');
  await panel.getByLabel('Split field').selectOption('cohort');
  for (const [label, value] of [['Training value','train'],['Validation value','val'],['Test value','test'],
    ['Category','suite'],['Second field','owner']]) await panel.getByRole('combobox',{name:label,exact:true}).selectOption(value);
  await expect(panel.getByLabel('Explore')).toHaveValue('Support map');
  await expect(panel.getByLabel('Target split')).toHaveValue('test');
  await expect(panel.locator('.support-headline')).toHaveText('1 of 1 record in test with both fields (100%) fall in pairs with ' +
    'fewer than 10 train records. The largest is build × ana, with 1 record in test and 0 in train.');
  await expect(panel).toContainText('Both fields present · test 1 / 2 · train 2 / 2');
  const gap = panel.getByRole('button',{name:'build, ana: 1 record in test (50%), 0 records in train',exact:true});
  await expect(gap.locator('.square')).toHaveClass(/band-0/);
  await expect(gap).toContainText('1');
  await expect(panel.locator('td.thin')).toHaveCount(1);
  await expect(panel.getByRole('button',{name:'release, No value: 1 record in test (50%), 0 records in train',exact:true})
    .locator('.square')).toHaveClass(/none/);
  await expect(panel.getByRole('button',{name:'release, ana: 0 records in test (0%), 1 record in train',exact:true})
    .locator('.ring')).toHaveCount(1);
  // The threshold moves the headline and outlines, and leaves the counts and colors alone.
  await panel.getByLabel('Thin below').fill('1');
  await expect(panel.locator('.support-headline')).toContainText('fewer than 1 train records');
  await expect(gap.locator('.square')).toHaveClass(/band-0/);
  await panel.getByLabel('Cells show').selectOption('share');
  await expect(gap).toContainText('50%');
  await page.reload();
  await expect(panel.getByLabel('Thin below')).toHaveValue('1');
  await expect(gap).toContainText('50%');
  await gap.click();
  await expect(panel.getByLabel('Explore')).toHaveValue('Matched examples');
  const training = panel.locator('article').first();
  await expect(training).toContainText('No matching transcript.');
  await expect(training).toContainText('Same suite (build) · 1 record · Summarize the notes');
  await expect(training).toContainText('Same owner (ana) · 1 record · Tidy the changelog');
  await panel.getByLabel('Explore').selectOption({label:'Support map'});
  await panel.getByRole('button',{name:/^release, No value/}).click();
  await expect(panel.locator('article').last().getByRole('link')).toHaveText('Report the test run');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
