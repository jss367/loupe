import {test, expect} from '@playwright/test';
import {chooseJudgment, chosenJudgment, openReview} from './review-panel.mjs';

const firstId = 'train-0000-egregious-scheming_shared';
const secondId = 'train-0001-egregious-scheming_shared';
async function open(page) {
  await page.goto('/');
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
}
async function edit(page, verdict, notes) {
  await openReview(page);
  await chooseJudgment(page, verdict);
  await page.locator('#review-notes').fill(notes);
}
const stored = page => page.evaluate(() => {
  const key = Object.keys(localStorage).find(key => key.startsWith('loupe-reviews:'));
  return key ? JSON.parse(localStorage.getItem(key)).reviews : [];
});
const unloadWarning = page => page.evaluate(() => {
  const event = new Event('beforeunload', {cancelable: true});
  window.dispatchEvent(event);
  return event.defaultPrevented;
});
async function exported(page) {
  const pending = page.waitForEvent('download');
  await page.locator('#transfer-toggle').click();
  await page.locator('#export-reviews').click();
  const chunks = [];
  for await (const chunk of await (await pending).createReadStream()) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString());
}

test('categories merged from another subset remain selected during a later notes edit', async ({page, context}) => {
  const other = await context.newPage();
  for (const [tab, choices] of [[page, ['accepted', 'uncertain']], [other, ['accepted', 'new-category', 'queued-category', 'uncertain']]]) {
    await tab.route('**/api/meta', async route => {
      const response = await route.fetch(), meta = await response.json();
      await route.fulfill({json: {...meta, source: 'loupe.conversations.v1', audit_examples: false, review_labels: choices}});
    });
    await open(tab);
  }
  await other.locator('#next').click();
  await edit(other, 'new-category', 'Saved from larger subset');
  await expect.poll(async () => (await stored(other)).find(entry => entry.id === secondId)?.notes).toBe('Saved from larger subset');
  await edit(page, 'accepted', 'Save merges latest categories');
  await expect.poll(async () => (await stored(page)).find(entry => entry.id === firstId)?.notes).toBe('Save merges latest categories');
  await page.locator('#next').click();
  await expect(page.locator('#review-notes')).toHaveValue('Saved from larger subset');
  await page.locator('#review-notes').fill('Notes edited after cross-tab merge');
  await expect.poll(async () => (await stored(page)).find(entry => entry.id === secondId)?.notes).toBe('Notes edited after cross-tab merge');
  expect((await stored(page)).find(entry => entry.id === secondId)?.verdict).toBe('new-category');
  await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'new-category');
  // A delayed save can finish after the user navigates to another record.
  await edit(other, 'queued-category', 'Newer category while another tab navigates');
  await expect.poll(async () => (await stored(other)).find(entry => entry.id === secondId)?.verdict).toBe('queued-category');
  await page.locator('#previous').click();
  await page.evaluate(async () => {
    const meta = await (await fetch('/api/meta')).json();
    await new Promise(resolve => navigator.locks.request('loupe-reviews:' + meta.revision,
      () => new Promise(release => { window.releaseReviewLock = release; resolve(); })));
  });
  await edit(page, 'accepted', 'Queued first record update');
  await page.locator('#next').click();
  await page.evaluate(() => window.releaseReviewLock());
  await expect.poll(async () => (await stored(page)).find(entry => entry.id === firstId)?.notes).toBe('Queued first record update');
  await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'queued-category');
  await expect(page.locator('#review-notes')).toHaveValue('Newer category while another tab navigates');
});

test('same-record cross-tab conflicts keep the last queued edit', async ({page, context}) => {
  await open(page);
  const other = await context.newPage(); await open(other);
  await page.evaluate(async () => {
    const meta = await (await fetch('/api/meta')).json();
    await new Promise(resolve => navigator.locks.request('loupe-reviews:' + meta.revision,
      () => new Promise(release => { window.releaseReviewLock = release; resolve(); })));
  });
  await edit(page, 'benign', 'First queued tab');
  await edit(other, 'scheming', 'Last queued tab');
  expect(await unloadWarning(page)).toBe(true);
  expect(await unloadWarning(other)).toBe(true);
  await page.evaluate(() => window.releaseReviewLock());
  await expect.poll(async () => (await stored(page)).find(entry => entry.id === firstId)?.notes).toBe('Last queued tab');
  await expect.poll(() => unloadWarning(page)).toBe(false);
  await page.reload();
  await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'scheming');
  await expect(page.locator('#review-notes')).toHaveValue('Last queued tab');
});

test('failed local saves export and retry without losing another tabs review', async ({page, context}) => {
  await open(page);
  const other = await context.newPage(); await open(other); await other.locator('#next').click();
  await page.evaluate(() => {
    window.originalSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = () => { throw Error('synthetic failure'); };
  });
  await edit(page, 'benign', 'Pending local draft');
  await expect(page.locator('#review-status')).toContainText('Browser storage failed');
  expect(await unloadWarning(page)).toBe(true);
  expect((await exported(page)).reviews.find(entry => entry.id === firstId)?.notes).toBe('Pending local draft');
  await edit(other, 'scheming', 'Other tab retained');
  await expect.poll(async () => (await stored(other)).find(entry => entry.id === secondId)?.notes).toBe('Other tab retained');
  await page.evaluate(() => Storage.prototype.setItem = window.originalSetItem);
  await page.locator('#review-notes').fill('Retried local draft');
  await expect.poll(async () => (await stored(page)).find(entry => entry.id === firstId)?.notes).toBe('Retried local draft');
  expect(await unloadWarning(page)).toBe(false);
  expect((await exported(page)).reviews.map(entry => entry.notes).sort()).toEqual(['Other tab retained', 'Retried local draft']);
});

test('no-Web-Locks fallback retains repeated edits and navigation for export', async ({page}) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'locks', {value: undefined}));
  await open(page);
  await edit(page, 'benign', 'First in-memory draft');
  await expect(page.locator('#review-status')).toContainText('Browser storage failed');
  await page.locator('#next').click(); await edit(page, 'scheming', 'Second in-memory draft');
  await page.locator('#previous').click();
  await expect(page.locator('#review-notes')).toHaveValue('First in-memory draft');
  await page.locator('#review-notes').fill('Latest in-memory draft');
  expect(await stored(page)).toEqual([]);
  expect(await unloadWarning(page)).toBe(true);
  expect((await exported(page)).reviews.map(entry => entry.notes).sort()).toEqual(['Latest in-memory draft', 'Second in-memory draft']);
});

test('a failed import preserves existing work and can be retried', async ({page}) => {
  await open(page); await edit(page, 'benign', 'Existing local work');
  await expect.poll(async () => (await stored(page)).find(entry => entry.id === firstId)?.notes).toBe('Existing local work');
  const meta = await page.evaluate(async () => (await fetch('/api/meta')).json());
  const file = {name: 'synthetic-reviews.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
    format: 'loupe-reviews', version: 1, source: meta.source, revision: meta.revision,
    reviews: [{id: secondId, verdict: 'scheming', notes: 'Imported after retry', evidence: [], updated_at: new Date().toISOString()}],
  }))};
  await page.evaluate(() => {
    window.originalSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = () => { throw Error('synthetic import failure'); };
  });
  await page.locator('#review-file').setInputFiles(file);
  await expect(page.locator('#app-status')).toContainText('Import failed');
  expect((await exported(page)).reviews.map(entry => entry.notes)).toEqual(['Existing local work']);
  await page.evaluate(() => Storage.prototype.setItem = window.originalSetItem);
  await page.locator('#review-file').setInputFiles(file);
  await expect(page.locator('#app-status')).toContainText('Imported 1 reviews');
  expect((await exported(page)).reviews.map(entry => entry.notes).sort()).toEqual(['Existing local work', 'Imported after retry']);
});
