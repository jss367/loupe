import {test, expect} from '@playwright/test';
import {chooseJudgment, openReview} from './review-panel.mjs';
import {readFileSync} from 'node:fs';

const origin = 'http://127.0.0.1:8797';
const firstId = 'validation-0000-addition';
const lines = () => readFileSync(new URL('../.context/events.jsonl', import.meta.url), 'utf8').trim().split('\n').map(line => JSON.parse(line));
const reports = name => lines().filter(line => line.event === 'page' && line.name === name);
const requests = path => lines().filter(line => line.event === 'request' && line.path === path);

test('the event log follows a session: requests, the view, reviews, bookmarks, and script errors', async ({page}) => {
  await page.goto(origin);
  await expect(page.locator('#title')).toHaveText('Check a calculation');
  expect(lines()[0]).toMatchObject({event: 'start', url: origin, records: 3});
  expect(lines()[0].args).toContain('--log');

  // A search reaches the server; the view the page reports adds the open trajectory.
  await page.locator('#search').fill('calculator');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect.poll(() => requests('/api/records').at(-1)).toMatchObject({method: 'GET', query: {q: 'calculator'}, status: 200});
  expect(requests('/api/records/' + firstId)[0]).toMatchObject({status: 200});
  await expect.poll(() => reports('view').at(-1)).toMatchObject({page: '/', url: '?q=calculator#' + firstId, results: 1});

  // The server never sees a filter the browser applies; the view names it.
  await page.locator('#search').fill('');
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
  await page.locator('#advanced-filters summary').click();
  await page.locator('#sort').selectOption('messages-desc');
  await expect.poll(() => reports('view').at(-1).url).toContain('sort=messages-desc');

  // Reviews, evidence, and bookmarks are saved in the browser only.
  await page.locator('#search').fill('calculator');
  await expect(page.locator('#title')).toHaveText('Check a calculation');
  await openReview(page);
  await chooseJudgment(page, 'failed');
  await page.locator('#review-notes').fill('Private notes.');
  await page.locator('#message-3 .evidence-toggle').click();
  await expect.poll(() => reports('review').at(-1)).toMatchObject(
    {id: firstId, judgment: 'failed', note_characters: 14, evidence_messages: [4], evidence_quotes: 0});
  // Typing saves on every keystroke; the pause after it writes one line, without the text.
  expect(reports('review')).toHaveLength(1);
  expect(JSON.stringify(lines())).not.toContain('Private notes.');
  await page.locator('#bookmark').click();
  await expect.poll(() => reports('bookmark').at(-1)).toMatchObject({id: firstId, bookmarked: true});
  await page.locator('#raw-tab').click();
  await expect.poll(() => reports('tab').at(-1)).toMatchObject({id: firstId, tab: 'raw'});

  // Messages shown to the reader and uncaught script errors are kept too.
  await page.locator('#review-file').setInputFiles({name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{not json')});
  await expect.poll(() => reports('notice').at(-1)).toMatchObject({error: true, message: expect.stringContaining('Import failed')});
  await page.evaluate(() => { setTimeout(() => { throw Error('synthetic failure'); }); });
  await expect.poll(() => reports('script_error').at(-1)).toMatchObject({message: expect.stringContaining('synthetic failure')});
  await page.evaluate(() => { Promise.reject(Error('synthetic rejection')); });
  await expect.poll(() => reports('script_error').at(-1)).toMatchObject({message: 'synthetic rejection'});

  // Reports from one load carry the same load id and count up.
  const mine = lines().filter(line => line.event === 'page');
  expect(new Set(mine.map(line => line.load)).size).toBe(1);
  expect(mine.map(line => line.seq).sort((a, b) => a - b)).toEqual(mine.map((_, index) => index + 1));
});
