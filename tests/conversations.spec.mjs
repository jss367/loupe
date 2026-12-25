import {test, expect} from '@playwright/test';
import {chooseJudgment, chosenJudgment, openReview} from './review-panel.mjs';

const origin = 'http://127.0.0.1:8792';
const firstId = 'validation-0000-addition';
async function open(page) {
  await page.goto(origin);
  await expect(page.locator('#title')).toHaveText('Check a calculation');
}

test('generic files supply their labels, splits, review choices, and tool calls', async ({page}) => {
  await open(page);
  await expect(page.locator('#dataset-eyebrow')).toHaveText('Example agent evaluations');
  await expect(page.locator('#label option')).toHaveText(['All labels', 'passed', 'failed']);
  await expect(page.locator('#split option')).toHaveText(['All splits', 'validation', 'test']);
  await expect(page.locator('#review-judgments .judgment-name')).toHaveText(['passed', 'failed', 'needs review', 'Uncertain']);
  await expect(page.locator('#examples-filter')).toBeHidden();
  await expect(page.locator('#dataset')).toBeHidden();
  // A file that declares no positive label shows how many records are labeled and how many labels they use.
  await expect(page.locator('#label-stat-1')).toHaveText('2');
  await expect(page.locator('#label-stat-1 + span')).toHaveText('Labeled records');
  await expect(page.locator('#label-stat-2')).toHaveText('2');
  await expect(page.locator('#label-stat-2 + span')).toHaveText('Distinct labels');
  await expect(page.locator('.call .call-name')).toHaveText('calculator');
  await expect(page.locator('.call .call-args')).toHaveText('expression: 19 + 23');
  await expect(page.locator('.call dt')).toHaveText('expression');
  await expect(page.locator('.call dd')).toHaveText('19 + 23');
  await page.locator('#label').selectOption('failed');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('#title')).toHaveText('Check a factual answer');
  await page.reload();
  await expect(page.locator('#label')).toHaveValue('failed');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await page.locator('#clear').click();
  await page.locator('#split').selectOption('test');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
});

test('custom judgments persist, filter, export, import, and compare', async ({page, request}) => {
  await open(page);
  await page.locator('body').click({position: {x: 400, y: 50}});
  await page.keyboard.press('2');
  await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'failed');
  await page.locator('#review-notes').fill('The calculation should be checked.');
  await page.locator('#message-3 .evidence-toggle').click();
  await expect.poll(() => page.evaluate(() => {
    const key = Object.keys(localStorage).find(key => key.startsWith('loupe-reviews:'));
    return key ? JSON.parse(localStorage.getItem(key)).reviews[0]?.evidence : [];
  })).toEqual([3]);
  await expect(page.locator('#agreement')).toContainText('disagree with the dataset label on 1 of 1');
  await page.reload();
  await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'failed');
  await expect(page.locator('#review-notes')).toHaveValue('The calculation should be checked.');
  await page.locator('#advanced-filters summary').click();
  await page.locator('#review-filter').selectOption('verdict:failed');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await page.reload();
  await expect(page.locator('#review-filter')).toHaveValue('verdict:failed');

  const downloading = page.waitForEvent('download');
  await page.locator('#transfer-toggle').click();
  await page.locator('#export-reviews').click();
  const stream = await (await downloading).createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const notebook = JSON.parse(Buffer.concat(chunks).toString());
  expect(notebook.reviews[0]).toMatchObject({id: firstId, verdict: 'failed', evidence: [3]});
  await page.evaluate(() => localStorage.clear());
  await page.goto(origin);
  await expect(page.locator('#review-progress')).toContainText('0 / 3 judged');
  await page.locator('#review-file').setInputFiles({name: 'reviews.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(notebook))});
  await expect(page.locator('#app-status')).toContainText('Imported 1 reviews');
  await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'failed');

  const meta = await (await request.get(origin + '/api/meta')).json();
  await page.locator('#transfer-toggle').click();
  await page.locator('#compare-reviews').click();
  await page.locator('#review-file').setInputFiles({name: 'other.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
    format: 'loupe-reviews', version: 1, source: meta.source, revision: meta.revision,
    reviews: [{...notebook.reviews[0], verdict: 'passed'}],
  }))});
  await expect(page.locator('#other-verdict')).toContainText('passed');
  await expect(page.locator('#compare-text')).toContainText('0 / 1 shared judgments agree');
  await page.locator('#clear-comparison').click();
  const csvDownloading = page.waitForEvent('download');
  await page.locator('#transfer-toggle').click();
  await page.locator('#export-csv').click();
  const csvStream = await (await csvDownloading).createReadStream();
  const csvChunks = [];
  for await (const chunk of csvStream) csvChunks.push(chunk);
  expect(Buffer.concat(csvChunks).toString()).toContain('"passed","failed","false","4"');
});

test('unlabeled collections and arbitrary category text render safely', async ({page}) => {
  const unusual = '<img src=x onerror="window.categoryInjected=true">';
  await page.route('**/api/meta', async route => {
    const response = await route.fetch();
    const meta = await response.json();
    await route.fulfill({json: {...meta, has_labels: false, labels: [], review_labels: ['notes', '__proto__', unusual, 'uncertain']}});
  });
  await open(page);
  await expect(page.locator('#label')).toBeHidden();
  await expect(page.locator('#hide-labels')).toBeHidden();
  await expect(page.locator('#label-stat-1')).toBeHidden();
  await openReview(page);
  await chooseJudgment(page, unusual);
  await expect(page.locator('.review-chip')).toContainText(unusual);
  await expect(page.locator('.review-chip img')).toHaveCount(0);
  expect(await page.evaluate(() => window.categoryInjected)).toBeUndefined();
  await chooseJudgment(page, '__proto__');
  await expect(page.locator('#review-summary')).toContainText('__proto__');
  await chooseJudgment(page, 'notes');
  await page.locator('#advanced-filters summary').click();
  await page.locator('#review-filter').selectOption('verdict:notes');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await page.reload();
  await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'notes');
  await expect(page.locator('#agreement')).toBeHidden();
});

test('reviews saved with a choice the file no longer offers remain accessible', async ({page, request}) => {
  const meta = await (await request.get(origin + '/api/meta')).json();
  await page.addInitScript(({meta, firstId}) => {
    localStorage.setItem('loupe-reviews:' + meta.revision, JSON.stringify({
      format: 'loupe-reviews', version: 1, source: meta.source, revision: meta.revision,
      reviews: [{id: firstId, verdict: 'retired choice', notes: 'An existing review.', updated_at: '2026-10-28T12:00:00Z'}],
    }));
  }, {meta, firstId});
  await open(page);
  await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'retired choice');
  await expect(page.locator('#review-notes')).toHaveValue('An existing review.');
  await expect(page.locator('#app-status')).toBeHidden();
  await page.locator('#advanced-filters summary').click();
  await page.locator('#review-filter').selectOption('verdict:retired choice');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
});

test('saved generic abstentions remain available without entering agreement or CSV comparisons', async ({page, request}) => {
  const meta = await (await request.get(origin + '/api/meta')).json();
  await page.addInitScript(({meta, firstId}) => {
    localStorage.setItem('loupe-reviews:' + meta.revision, JSON.stringify({
      format: 'loupe-reviews', version: 1, source: meta.source, revision: meta.revision,
      reviews: [{id: firstId, verdict: 'uncertain', notes: 'An existing abstention.', updated_at: '2026-10-28T12:00:00Z'}],
    }));
  }, {meta, firstId});
  await open(page);
  await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'uncertain');
  await expect(page.locator('#review-notes')).toHaveValue('An existing abstention.');
  await expect(page.locator('#agreement')).toBeHidden();
  await expect(page.locator('#app-status')).toBeHidden();
  await page.locator('#advanced-filters summary').click();
  await page.locator('#review-filter').selectOption('agree');
  await expect(page.locator('#result-count')).toHaveText('0 conversations');
  await page.locator('#review-filter').selectOption('disagree');
  await expect(page.locator('#result-count')).toHaveText('0 conversations');
  await page.locator('#review-filter').selectOption('verdict:uncertain');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  const downloading = page.waitForEvent('download');
  await page.locator('#transfer-toggle').click();
  await page.locator('#export-csv').click();
  const chunks = [];
  for await (const chunk of await (await downloading).createReadStream()) chunks.push(chunk);
  expect(Buffer.concat(chunks).toString()).toContain('"passed","uncertain",""');
});
