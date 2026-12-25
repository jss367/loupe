import {test, expect} from '@playwright/test';
import {mkdtemp, realpath, rename, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

// The start pages and the recent lists. This server starts with no dataset and an empty recent list.
// The tests open datasets on it and add to its list, so they run in order.
test.describe.configure({mode: 'serial'});
const origin = 'http://127.0.0.1:8795';
// The server rereads its list for every request, so a test can write the list it needs.
const listFile = fileURLToPath(new URL('../.context/recent/recent.json', import.meta.url));
const rows = (...ids) => ids.map(id => JSON.stringify({id, messages: [
  {role: 'user', content: 'Summarize run ' + id + '.'}, {role: 'assistant', content: 'Run ' + id + ' finished.'}]})).join('\n') + '\n';
const ago = minutes => new Date(Date.now() - minutes * 60_000).toISOString();
const datasetEntry = (path, minutes) => ({source: {kind: 'location', location: path}, title: path.split('/').pop(), opened: ago(minutes)});
const seed = lists => writeFile(listFile, JSON.stringify({datasets: [], runs: [], ...lists}));
const noSidewaysScroll = async page => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);

let folder;
test.beforeAll(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), 'loupe-recent-')));
  await writeFile(join(folder, 'first.jsonl'), rows('a', 'b'));
  await writeFile(join(folder, 'second.jsonl'), rows('c', 'd', 'e'));
  await writeFile(join(folder, 'moved.jsonl'), rows('f'));
});
test.afterAll(async () => { await rm(folder, {recursive: true, force: true}); });

test('the reader with no dataset says what it shows and how to open one', async ({page}) => {
  await seed({});
  await page.goto(origin);
  await expect(page.locator('#welcome b')).toHaveText('Open a dataset');
  await expect(page.locator('#welcome')).toContainText('Trajectories shows the records of one dataset.');
  await expect(page.locator('#welcome')).toContainText('drop them anywhere on this page');
  const ways = page.locator('.start-ways');
  await expect(ways.locator('dt')).toHaveText(['Choose files', 'Drop files', 'Dataset catalog', 'Example', 'Command line']);
  await expect(ways.getByRole('link', {name: 'Datasets'})).toHaveAttribute('href', '/catalog');
  await expect(ways.getByRole('button', {name: 'Open the example dataset'})).toBeVisible();
  await expect(ways).toContainText('Files chosen or dropped here reach Loupe without their path, so they are not listed.');
  // Nothing has been opened, so there is no list yet.
  await expect(page.getByRole('list', {name: 'Recent datasets'})).toHaveCount(0);
  await page.setViewportSize({width: 390, height: 800});
  await expect(ways).toBeVisible();
  await noSidewaysScroll(page);
  // The example link asks the server for its own example file. A refusal shows beside the link.
  let asked = null;
  await page.route('**/api/open-example', route => {
    asked = route.request();
    return route.fulfill({status: 400, json: {error: 'Cannot open the example dataset: the file is unreadable'}});
  });
  await ways.getByRole('button', {name: 'Open the example dataset'}).click();
  await expect(ways.getByRole('alert')).toHaveText('Cannot open the example dataset: the file is unreadable');
  expect([asked.method(), asked.headers()['x-loupe-open'], asked.postData()]).toEqual(['POST', '1', '{}']);
  await expect(page.locator('#welcome b')).toHaveText('Open a dataset');
  await expect(page.locator('#app-status')).toBeHidden();
});

test('the other dataset pages say that no dataset is open', async ({page}) => {
  await page.goto(origin + '/covariates');
  await expect(page.getByRole('heading', {name: 'No dataset is open'})).toBeVisible();
  await expect(page.getByRole('link', {name: 'Open a dataset in Trajectories'})).toHaveAttribute('href', '/');
  await page.goto(origin + '/breakdown');
  await expect(page.locator('#notice')).toHaveText('No dataset is open. Open one in Trajectories first.');
});

test('Inspect a run with no run says what a run file is and what each button opens', async ({page}) => {
  await seed({});
  await page.goto(origin + '/oversight');
  const start = page.getByRole('region', {name: 'Open a run'});
  await expect(start).toContainText('No run is open. A run file is the JSON record an oversight experiment writes about itself');
  await expect(start.locator('dt')).toHaveText(['Open run JSON', 'Open experiment folder', 'Compare batch files', 'Load example', 'Overview']);
  await expect(start.getByRole('link', {name: 'example run file'})).toHaveAttribute('href', '/oversight-example.json');
  await expect(start.getByRole('link', {name: 'The work overview'})).toHaveAttribute('href', '/oversight/overview');
  await expect(start).toContainText('Experiment folders are not listed.');
  await expect(page.getByText('Recent runs', {exact: true})).toBeHidden();
  await page.setViewportSize({width: 390, height: 800});
  await noSidewaysScroll(page);
  // The example opens from the explanation, which then makes way for the run.
  await start.getByRole('button', {name: 'Open it now'}).click();
  await expect(page.locator('#title')).toHaveText('Example run · Meeting summary oversight');
  await expect(start).toBeHidden();
});

test('a run opened from a file is kept as a copy in this browser and opens again from Recent runs', async ({page}) => {
  await seed({});
  await page.goto(origin + '/oversight');
  const run = {name: 'Round review', events: [{iteration: '1', stage: 'monitor', status: 'failed', summary: 'Missed the edit.'}]};
  await page.locator('#file').setInputFiles({name: 'round-review.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(run))});
  await expect(page.locator('#title')).toHaveText('Round review');
  // With a run open the list stays reachable, folded away above the run.
  const recent = page.locator('.start-recent');
  await expect(recent.locator('summary')).toBeVisible();
  await expect(recent).not.toHaveAttribute('open', '');
  await expect(page.locator('.start-about')).toBeHidden();
  // A tab that starts fresh has no run in its tab storage.
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await expect(page.locator('.start-about')).toBeVisible();
  const row = page.getByRole('list', {name: 'Recent runs'}).getByRole('listitem');
  await expect(row).toHaveCount(1);
  await expect(row.locator('.recent-name')).toHaveText('Round review');
  await expect(row.locator('.recent-origin')).toHaveText('round-review.json · copy kept in this browser');
  await expect(row.locator('time')).toHaveText('just now');
  await row.locator('.recent-open').click();
  await expect(page.locator('#title')).toHaveText('Round review');
  await expect(page.locator('#issues button')).toHaveText('monitor · 1 failed');
  // Removing the copy empties the list.
  await recent.locator('summary').click();
  await page.getByRole('button', {name: 'Remove Round review from this list'}).click();
  await expect(recent).toBeHidden();
  expect(await page.evaluate(() => new Promise(resolve => {
    const request = indexedDB.open('loupe-recent-runs');
    request.onsuccess = () => {
      const all = request.result.transaction('runs').objectStore('runs').getAll();
      all.onsuccess = () => resolve(all.result.length);
    };
  }))).toBe(0);
});

test('runs from files of the same name keep separate copies, and opening one again keeps one copy', async ({page}) => {
  await seed({});
  await page.goto(origin + '/oversight');
  const open = async name => {
    const run = {name, events: [{iteration: '1', stage: 'monitor', status: 'passed', summary: 'Flagged the edit.'}]};
    await page.locator('#file').setInputFiles({name: 'run.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(run))});
    await expect(page.locator('#title')).toHaveText(name);
  };
  await open('First folder run');
  await open('Second folder run');
  await open('First folder run');
  await page.locator('.start-recent summary').click();
  const rows = page.getByRole('list', {name: 'Recent runs'}).getByRole('listitem');
  await expect(rows.locator('.recent-name')).toHaveText(['First folder run', 'Second folder run']);
  await expect(rows.locator('.recent-origin')).toHaveText(['run.json · copy kept in this browser', 'run.json · copy kept in this browser']);
  await page.getByRole('button', {name: 'Clear list'}).click();
  await expect(page.locator('.start-recent')).toBeHidden();
});

test('a run file dropped on the page opens, and several files are refused with the reason', async ({page}) => {
  await seed({});
  await page.goto(origin + '/oversight');
  await expect(page.locator('.start-about')).toBeVisible();
  const transfer = count => page.evaluateHandle(count => {
    const transfer = new DataTransfer();
    const run = {name: 'Dropped run', events: [{iteration: '1', stage: 'monitor', status: 'passed', summary: 'Flagged the edit.'}]};
    for (let index = 0; index < count; index++) transfer.items.add(new File([JSON.stringify(run)], 'dropped-' + index + '.json', {type: 'application/json'}));
    return transfer;
  }, count);
  const two = await transfer(2);
  await page.dispatchEvent('body', 'dragenter', {dataTransfer: two});
  await expect(page.locator('body')).toHaveClass(/dropping-run/);
  await page.dispatchEvent('body', 'drop', {dataTransfer: two});
  await expect(page.locator('body')).not.toHaveClass(/dropping-run/);
  await expect(page.getByRole('alert')).toHaveText('Drop one run or batch JSON file. Use Compare batch files for several, and Open experiment folder for a folder.');
  await page.dispatchEvent('body', 'drop', {dataTransfer: await transfer(1)});
  await expect(page.locator('#title')).toHaveText('Dropped run');
  await expect(page.locator('#error')).toBeEmpty();
  await page.locator('.start-recent summary').click();
  await expect(page.locator('.start-recent .recent-origin')).toHaveText('dropped-0.json · copy kept in this browser');
  await page.getByRole('button', {name: 'Clear list'}).click();
  await expect(page.locator('.start-recent')).toBeHidden();
});

test('a run opened from the work index is read from its file again, and one that is gone can be removed', async ({page}) => {
  // The server lists only runs from the work index it reads, which playwright.config.mjs sets to the example.
  const index = await realpath(fileURLToPath(new URL('../examples/oversight-work.json', import.meta.url)));
  await seed({runs: [{source: {kind: 'work', work: 'retired-item', index}, title: 'Retired run', opened: ago(3 * 24 * 60)},
    {source: {kind: 'work', work: 'retired-item', index: '/elsewhere/oversight-work.json'}, title: 'Run from another index', opened: ago(60)}]});
  await page.goto(origin + '/oversight?work=summary-prompts');
  await expect(page.locator('#title')).toHaveText('Example run · Meeting summary oversight');
  await page.evaluate(() => sessionStorage.clear());
  await page.goto(origin + '/oversight');
  const rows = page.getByRole('list', {name: 'Recent runs'}).getByRole('listitem');
  await expect(rows.locator('.recent-name')).toHaveText(['Example run · Meeting summary oversight', 'Retired run']);
  await expect(rows.locator('.recent-origin')).toHaveText(['Work index · summary-prompts', 'Work index · retired-item']);
  await expect(rows.locator('time')).toHaveText(['just now', '3 days ago']);
  await expect(rows.first().getByRole('link')).toHaveAttribute('href', '/oversight?work=summary-prompts');
  // The work index no longer names the second run.
  await rows.nth(1).getByRole('link').click();
  await expect(rows.nth(1).getByRole('alert')).toContainText('Could not open run. Unknown work item');
  await expect(page).toHaveURL(origin + '/oversight');
  await rows.nth(1).getByRole('alert').getByRole('button', {name: 'Remove from this list'}).click();
  await expect(rows).toHaveCount(1);
  await rows.first().getByRole('link').click();
  await expect(page).toHaveURL(origin + '/oversight?work=summary-prompts');
  await expect(page.locator('#title')).toHaveText('Example run · Meeting summary oversight');
});

test('the empty reader lists recent datasets, and one click opens one again', async ({page}) => {
  const moved = join(folder, 'moved.jsonl');
  const others = Array.from({length: 4}, (_, index) => datasetEntry(join(folder, 'older-' + index + '.jsonl'), 5000 + index));
  await seed({datasets: [datasetEntry(join(folder, 'second.jsonl'), 5), datasetEntry(moved, 90), datasetEntry(join(folder, 'first.jsonl'), 2 * 24 * 60), ...others]});
  await rename(moved, join(folder, 'renamed.jsonl'));
  await page.goto(origin);
  const list = page.getByRole('list', {name: 'Recent datasets'});
  const rows = list.getByRole('listitem');
  // The first five show, and the rest are one click away.
  await expect(rows).toHaveCount(5);
  await page.getByRole('button', {name: 'Show all 7'}).click();
  await expect(rows).toHaveCount(7);
  await expect(rows.locator('.recent-name').first()).toHaveText('second.jsonl');
  await expect(rows.locator('.recent-origin').first()).toHaveText(join(folder, 'second.jsonl'));
  await expect(rows.locator('time').first()).toHaveText('5 minutes ago');
  await expect(rows.nth(1).locator('time')).toHaveText('1 hour ago');
  await expect(rows.nth(2).locator('time')).toHaveText('2 days ago');
  await page.setViewportSize({width: 390, height: 800});
  await noSidewaysScroll(page);
  await page.setViewportSize({width: 1280, height: 900});
  // The file behind the second entry has moved: the entry says so and offers to go.
  await rows.nth(1).locator('.recent-open').click();
  const problem = rows.nth(1).getByRole('alert');
  await expect(problem).toContainText('No file or folder is at ' + moved + '. It may have been moved, renamed, or deleted.');
  await expect(page.locator('#welcome b')).toHaveText('Open a dataset');
  await problem.getByRole('button', {name: 'Remove from this list'}).click();
  await expect(rows).toHaveCount(6);
  await expect(list).not.toContainText('moved.jsonl');
  // One click opens the third.
  await rows.filter({hasText: 'first.jsonl'}).locator('.recent-open').click();
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await expect(page.locator('#dataset-eyebrow')).toHaveText('first.jsonl');
});

test('with a dataset open, the header panel lists the recent ones and switches every tab', async ({page, context}) => {
  await page.goto(origin);
  await expect(page.locator('#dataset-eyebrow')).toHaveText('first.jsonl');
  const other = await context.newPage();
  await other.goto(origin);
  await expect(other.locator('#result-count')).toHaveText('2 conversations');
  await page.locator('.reader-collection > summary').click();
  const rows = page.locator('.info-panel').getByRole('list', {name: 'Recent datasets'}).getByRole('listitem');
  // The dataset just opened leads the list.
  await expect(rows.locator('.recent-name').first()).toHaveText('first.jsonl');
  await expect(rows.locator('time').first()).toHaveText('just now');
  await rows.filter({hasText: 'second.jsonl'}).locator('.recent-open').click();
  for (const tab of [page, other]) {
    await expect(tab.locator('#result-count')).toHaveText('3 conversations');
    await expect(tab.locator('#dataset-eyebrow')).toHaveText('second.jsonl');
  }
  await other.close();
});

test('the example dataset is listed once it opens, and files sent from the browser are not', async ({page}) => {
  await seed({});
  await page.goto(origin);
  const reply = await page.request.post(origin + '/api/open-example', {headers: {Origin: origin, 'X-Loupe-Open': '1'}, data: {}});
  expect(reply.ok()).toBe(true);
  await page.reload();
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
  await page.locator('#dataset-file').setInputFiles({name: 'picked.jsonl', mimeType: 'application/json', buffer: Buffer.from(rows('p'))});
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('#dataset-eyebrow')).toHaveText('picked');
  await page.locator('.reader-collection > summary').click();
  const names = page.locator('.info-panel').getByRole('list', {name: 'Recent datasets'}).locator('.recent-name');
  await expect(names).toHaveText(['conversations.json']);
});
