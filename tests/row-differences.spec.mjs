import {test, expect} from '@playwright/test';
import {spawn} from 'node:child_process';
import {mkdtemp, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// Synthetic records in three parts. The train and holdout parts have the same mix of topics, the test part leans the
// other way and has a topic of its own, and two test records have no topic. The test starts its own server on a free port.
const group = (part, topic, tool, count) => Array.from({length: count}, () => ({part, tool, ...(topic ? {topic} : {})}));
const records = [
  ...group('train', 'files', 'shell', 6), ...group('train', 'files', 'editor', 3), ...group('train', 'network', 'editor', 3),
  ...group('test', 'files', 'shell', 2), ...group('test', 'network', 'shell', 4), ...group('test', 'network', 'editor', 2),
  ...group('test', 'mail', 'editor', 2), ...group('test', '', 'editor', 2),
  ...group('holdout', 'files', 'shell', 3), ...group('holdout', 'network', 'shell', 1),
].map((fields, index) => ({id: 'r' + index, title: 'Record ' + index, ...fields, messages: [{role: 'user', content: 'Do the task.'}]}));

let folder, server, origin;
test.beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), 'loupe-differences-')));
  await writeFile(join(folder, 'parts.json'), JSON.stringify({title: 'Parts', records}));
  server = spawn('.venv/bin/python', ['server.py', '--conversations', join(folder, 'parts.json'), '--port', '0'], {
    env: {...process.env, LOUPE_RECENT: join(folder, 'recent.json'), LOUPE_DATA_DIR: join(folder, 'data')},
  });
  origin = await new Promise((resolve, reject) => {
    let output = '';
    server.stdout.on('data', chunk => {
      output += chunk;
      const found = output.match(/Loupe: (http:\/\/127\.0\.0\.1:\d+)/);
      if (found) resolve(found[1]);
    });
    server.on('exit', code => reject(Error('The server stopped with code ' + code + ': ' + output)));
  });
});
test.afterEach(async () => {
  server.kill();
  await rm(folder, {recursive: true, force: true});
});

const lines = (page, id) => page.locator(id + ' tr:not(.hidden)').evaluateAll(rows => rows.map(row => [...row.cells].map(cell => cell.textContent)));
const params = page => Object.fromEntries(new URL(page.url()).searchParams);

test('the heatmap’s rows are compared on their mix of values, value by value and field by field', async ({page}) => {
  await page.goto(origin + '/breakdown?by=part&split=topic');
  // The differences belong to the heatmap, whose rows they compare.
  await expect(page.locator('#groups-panel')).toBeVisible();
  await expect(page.locator('#spread-panel')).toBeHidden();
  await expect(page.locator('#fields-panel')).toBeHidden();
  await page.locator('#view').selectOption('heatmap');
  await expect(page.locator('#spread-title')).toHaveText('How the mix of topic differs between part values');
  // Every pair of rows, furthest apart first. The holdout part has four records, so its differences are marked.
  expect(await lines(page, '#spread-pairs')).toEqual([['part values', 'Records with a topic', 'Difference'],
    ['test and train', '10 and 12', '55%'], ['test and holdout', '10 and 4', '55% (few)'], ['train and holdout', '12 and 4', '0% (few)']]);
  await expect(page.locator('#spread-pairs-more')).toBeHidden();
  await expect(page.locator('#spread-left')).toHaveText('Left out for having no topic: 2 of 12 in test.');
  expect(await lines(page, '#spread-values')).toEqual([['topic', 'Largest gap', 'test', 'train', 'holdout'],
    ['files', '55 pts', '20%', '75%', '75%'], ['network', '35 pts', '60%', '25%', '25%'], ['mail', '20 pts', '20%', 'none', 'none']]);
  await expect(page.locator('#spread-missing')).toHaveText('topic values with no records: 1 of 3 in train, 1 of 3 in holdout.');
  // The mark follows Thin below.
  await page.locator('#thin').fill('4');
  expect((await lines(page, '#spread-pairs')).map(line => line[2])).toEqual(['Difference', '55%', '55%', '0%']);
  await page.locator('#thin').fill('10');

  // Every other field gets the same difference for each pair of rows, and the field that differs most comes first.
  await expect(page.locator('#fields-title')).toHaveText('How every field differs between part values');
  expect(await lines(page, '#field-spread')).toEqual([['Field', 'Values', 'Records with a value', 'test and train', 'test and holdout', 'train and holdout'],
    ['topic', '3', '26', '55%', '55% (few)', '0% (few)'], ['tool', '2', '28', '0%', '50% (few)', '50% (few)']]);
  await expect(page.locator('#field-spread th[aria-current]')).toHaveText('topic');
  // A field's name shows that field in the heatmap and the tables above.
  await page.locator('#field-spread').getByRole('link', {name: 'tool'}).click();
  await expect(page.locator('#split')).toHaveValue('tool');
  await expect(page.locator('#heatmap-title')).toHaveText('By part and tool');
  await expect(page.locator('#spread-title')).toHaveText('How the mix of tool differs between part values');
  await expect(page.locator('#spread-title')).toBeFocused();
  await expect(page.locator('#spread-missing')).toHaveText('tool values with no records: 1 of 2 in holdout.');
  expect(params(page)).toMatchObject({split: 'tool', view: 'heatmap'});

  // A share opens a breakdown of the records with the row's value and the column's.
  await expect(page.locator('#spread-values-sub')).toContainText('A share opens a breakdown of its records.');
  await page.locator('#spread-values').getByRole('link', {name: '100%'}).click();
  await expect(page.locator('#hero')).toHaveText('4records with part holdout with tool shell');
  await expect(page.locator('#by')).toHaveValue('topic');
  await page.getByRole('link', {name: 'View trajectories'}).click();
  await expect(page.locator('#result-count')).toHaveText('4 conversations');
  expect(params(page)).toEqual({where: JSON.stringify({part: ['holdout'], tool: ['shell']})});
  // These records have no labels, and the reader still keeps the field values a Breakdown link names.
  await page.goto(origin + '/?where=' + encodeURIComponent(JSON.stringify({part: ['holdout'], topic: ['files']})));
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
});

test('the heatmap leaves out the records without a value, so a row’s shares cover the records with both fields', async ({page}) => {
  const cells = () => page.locator('#heatmap tbody tr').evaluateAll(rows => rows.map(row => [...row.cells].map(cell => cell.textContent)));
  await page.goto(origin + '/breakdown?by=part&split=topic&view=heatmap&cells=row');
  await expect(page.locator('#heatmap thead th')).toHaveText(['parttopic →', 'files', 'network', 'mail', 'No value', 'All']);
  expect(await cells()).toEqual([['test', '17%', '50%', '17%', '17%', '12'], ['train', '75%', '25%', '', '', '12'], ['holdout', '75%', '25%', '', '', '4']]);
  await page.locator('#missing').selectOption('out');
  await expect(page.locator('#heatmap thead th')).toHaveText(['parttopic →', 'files', 'network', 'mail', 'All']);
  expect(await cells()).toEqual([['train', '75%', '25%', '', '12'], ['test', '20%', '60%', '20%', '10'], ['holdout', '75%', '25%', '', '4']]);
  await expect(page.locator('#heatmap-sub')).toContainText('2 records that lack one of the two fields are left out.');
  expect(params(page)).toMatchObject({nv: 'out'});
  await page.reload();
  await expect(page.locator('#missing')).toHaveValue('out');
  await expect(page.locator('#heatmap thead th')).toHaveCount(5);
});

test('the difference tables fit a narrow window, and hide with the heatmap', async ({page}) => {
  await page.setViewportSize({width: 390, height: 800});
  // The three topics are the rows, and the records without a topic are in none of them.
  await page.goto(origin + '/breakdown?by=topic&split=part&view=heatmap');
  await expect(page.locator('#spread-title')).toHaveText('How the mix of part differs between topic values');
  expect((await lines(page, '#spread-pairs')).length).toBe(4);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  // Switching to a subset comparison hides the differences with the heatmap.
  await page.locator('#compare').selectOption('tool');
  await expect(page.locator('#spread-panel')).toBeHidden();
  await expect(page.locator('#fields-panel')).toBeHidden();
});

test('compare distributions keeps its shared mix on reload and opens an example', async ({page}) => {
  await page.setViewportSize({width: 390, height: 800});
  await page.goto(origin + '/breakdown?by=part&split=topic');
  await page.getByLabel('Show as').selectOption('mix');
  await page.getByLabel('Hold constant').selectOption('tool');
  await expect(page.locator('#mix-shares thead')).toContainText('10 / 12 labeled');
  await expect(page.locator('#mix-shares thead')).toContainText('6 on shared support');
  await page.reload();
  await expect(page.getByLabel('Hold constant')).toHaveValue('tool');
  await page.getByRole('button', {name:'network', exact:true}).click();
  await expect(page.locator('#mix-detail-title')).toHaveText('network by tool');
  await expect(page.locator('#mix-detail')).toContainText('Outside shared support');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  const example = page.locator('#mix-detail a').first();
  const href = new URL(await example.getAttribute('href'), origin).href;
  await example.click();
  await expect(page).toHaveURL(href);
});
