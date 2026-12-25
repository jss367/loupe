import {test, expect} from '@playwright/test';
import {chooseJudgment, openReview} from './review-panel.mjs';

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
const reviews = page => page.evaluate(() => {
  const key = Object.keys(localStorage).find(key => key.startsWith('loupe-reviews:'));
  return key ? JSON.parse(localStorage.getItem(key)).reviews : [];
});
async function holdLock(page) {
  await page.evaluate(async () => {
    const meta = await (await fetch('/api/meta')).json();
    await new Promise(resolve => navigator.locks.request('loupe-reviews:' + meta.revision,
      () => new Promise(release => { window.releaseReviewLock = release; resolve(); })));
  });
}

test('a merged review updates the unreviewed queue without leaving the editor', async ({page, context}) => {
  await open(page);
  const other = await context.newPage(); await open(other);
  await page.locator('#advanced-filters summary').click();
  await page.locator('#review-filter').selectOption('unreviewed');
  await other.locator('#next').click();
  await edit(other, 'scheming', 'Other tab reviewed B');
  await expect.poll(async () => (await reviews(other)).find(entry => entry.id === secondId)?.notes).toBe('Other tab reviewed B');
  await holdLock(page);
  await edit(page, 'benign', 'Current draft remains visible');
  await page.evaluate(() => window.releaseReviewLock());
  await expect.poll(async () => (await reviews(page)).find(entry => entry.id === firstId)?.notes).toBe('Current draft remains visible');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await expect(page.locator('#review-notes')).toHaveValue('Current draft remains visible');
  await expect(page.locator('#review-status')).toContainText('Next opens the remaining queue');
  await page.locator('#next').click();
  await expect(page.locator('#title')).toHaveText('Beta investigation');
});

test('a delayed merge reconciles evidence in place after navigation', async ({page, context}) => {
  await open(page); await page.locator('#next').click();
  const other = await context.newPage(); await open(other);
  await edit(other, 'benign', 'Other tab evidence');
  await other.locator('#message-2 .evidence-toggle').click();
  await expect.poll(async () => (await reviews(other)).find(entry => entry.id === firstId)?.evidence).toEqual([2]);
  await holdLock(page);
  await edit(page, 'scheming', 'Draft B survives');
  await page.locator('#previous').click();
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await page.locator('.call summary').click();
  const reading = await page.evaluate(() => {
    const content = document.querySelector('#message-2 .content');
    const range = document.createRange(); range.setStart(content.firstChild, 0); range.setEnd(content.firstChild, 6);
    const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
    const conversation = document.querySelector('#conversation'); conversation.style.scrollBehavior = 'auto'; conversation.scrollTop = 200;
    return {text: selection.toString(), scroll: conversation.scrollTop};
  });
  await page.evaluate(() => window.releaseReviewLock());
  await expect.poll(async () => (await reviews(page)).find(entry => entry.id === secondId)?.notes).toBe('Draft B survives');
  await expect(page.locator('#message-2 .evidence-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#message-2')).toHaveClass(/evidence/);
  await expect(page.locator('#message-outline option[value="2"]')).toContainText('⚑');
  await expect(page.locator('#review-notes')).toHaveValue('Other tab evidence');
  await expect(page.locator('.call')).toHaveAttribute('open', '');
  expect(await page.evaluate(() => getSelection().toString())).toBe(reading.text);
  expect(await page.locator('#conversation').evaluate(node => node.scrollTop)).toBe(reading.scroll);
  await page.locator('#message-2 .evidence-toggle').click();
  await expect.poll(async () => (await reviews(page)).find(entry => entry.id === firstId)?.evidence).toEqual([]);
});
