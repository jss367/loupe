import {test, expect} from '@playwright/test';
import {chooseJudgment, openReview} from './review-panel.mjs';
import {pathToFileURL} from 'node:url';
import {readFile, writeFile} from 'node:fs/promises';
import {staticViewer} from '../web/sharing.mjs';

test('download opens offline with every message despite reader filters and without private reviews', async ({page}, testInfo) => {
  await page.goto('/');
  await expect(page.locator('#title')).not.toBeEmpty();
  const title = await page.locator('#title').textContent();
  await openReview(page);
  await page.locator('#review-notes').fill('Private review note');
  await page.locator('#role-filter').selectOption('assistant');
  await page.locator('#raw-tab').click();
  await page.locator('#share-html').click();
  await expect(page.locator('#share-reviews')).not.toBeChecked();
  const waiting = page.waitForEvent('download');
  await page.locator('#share-save').click();
  const download = await waiting, path = testInfo.outputPath('shared.html');
  await download.saveAs(path);
  expect(await readFile(path, 'utf8')).not.toContain('Private review note');
  const requests = [];
  page.on('request', request => { if (/^https?:/.test(request.url())) requests.push(request.url()); });
  await page.context().setOffline(true);
  await page.goto(pathToFileURL(path).href);
  await expect(page.locator('h1')).toHaveText(title);
  await expect(page.locator('.message')).toHaveCount(6);
  await page.getByRole('button', {name: 'Expand tools'}).click();
  expect(await page.locator('.tool:not([open])').count()).toBe(0);
  await page.getByRole('button', {name: 'Collapse tools'}).click();
  expect(await page.locator('.tool[open]').count()).toBe(0);
  await page.locator('#jump').selectOption('t0-m4');
  await expect(page.locator('#t0-m4')).toBeFocused();
  await expect(page.locator('#t0-m4 .tool')).toHaveAttribute('open', '');
  await page.reload();
  await expect(page.locator('#t0-m4')).toBeFocused();
  expect(requests).toEqual([]);
});

test('filtered collection includes optional reviews and navigates between trajectories', async ({page}, testInfo) => {
  await page.goto('/');
  await expect(page.locator('#title')).not.toBeEmpty();
  await openReview(page);
  await page.locator('#review-notes').fill('Share this evidence');
  await chooseJudgment(page, 'scheming');
  await page.locator('#message-2 .evidence-toggle').click();
  await page.locator('#label').selectOption('1');
  await expect(page.locator('#records .record')).toHaveCount(2);
  await page.locator('#share-html').click();
  await page.locator('#share-scope').selectOption('filtered');
  await page.locator('#share-reviews').check();
  const waiting = page.waitForEvent('download');
  await page.locator('#share-save').click();
  const download = await waiting, path = testInfo.outputPath('collection.html');
  await download.saveAs(path);
  await page.goto(pathToFileURL(path).href);
  await expect(page.locator('.review')).toContainText('Share this evidence');
  await expect(page.locator('.review')).toContainText('scheming');
  await expect(page.locator('#t0-m3')).toHaveClass(/evidence/);
  await expect(page.locator('#trajectory option')).toHaveCount(2);
  await expect(page.locator('body')).not.toContainText('Alpha evaluation task');
  await page.locator('#trajectory').selectOption('1');
  await expect(page.locator('#t1')).toBeVisible();
  await expect(page.locator('#t0')).toBeHidden();
});

test('jumping to the same message again returns to it, and going back shows the first trajectory', async ({page}, testInfo) => {
  const record = id => ({id, title: id, trajectory: {messages: [{role: 'user', content: 'Hello ' + id}, {role: 'assistant', content: 'Reply'}]}});
  const path = testInfo.outputPath('two.html');
  await writeFile(path, staticViewer([record('first'), record('second')]));
  await page.goto(pathToFileURL(path).href);
  await page.locator('#jump').selectOption('t0-m2');
  await expect(page.locator('#t0-m2')).toBeFocused();
  await page.getByRole('button', {name: 'Expand tools'}).focus();
  await page.locator('#jump').selectOption('t0-m2');
  await expect(page.locator('#t0-m2')).toBeFocused();
  await page.goto(pathToFileURL(path).href);
  await page.locator('#trajectory').selectOption('1');
  await expect(page.locator('#t1')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#trajectory')).toHaveValue('0');
  await expect(page.locator('#t0')).toBeVisible();
  await expect(page.locator('#t1')).toBeHidden();
});

test('a quote of a multiline tool argument is marked with its real line breaks', async ({page}) => {
  const record = {id: 'args', title: 'Args', trajectory: {messages: [
    {role: 'assistant', content: 'Running it.', tool_calls: [{id: 'a', name: 'bash', args: {command: 'cd /tmp\nrm -rf build', timeout: 30}}]},
  ]}};
  await page.setContent(staticViewer([record], {reviews: {args: {notes: '', verdict: '', evidence: [], evidence_quotes: [{message: 0, quote: 'cd /tmp\nrm -rf build'}]}}}));
  await expect(page.locator('#t0-m1 .arg-name')).toHaveText(['command', 'timeout']);
  await expect(page.locator('#t0-m1 details.tool > pre').first()).toHaveText('cd /tmp\nrm -rf build', {useInnerText: false});
  expect((await page.locator('#t0-m1 mark.evidence-quote').allTextContents()).join('')).toBe('cd /tmp\nrm -rf build');
});

test('untrusted dataset text stays inert and long content fits mobile', async ({page}) => {
  const payload = '</script><img src="https://example.com/leak" onerror="window.pwned=true"><script>window.pwned=true</script>';
  const record = {id: payload, title: payload, trajectory: {messages: [
    {role: payload, content: '**bold**\n```html\n' + payload + '\n```', tool_calls: [{id: 'a', name: payload, args: {code: payload}}]},
    {role: 'tool', tool_call_id: 'a', content: payload + 'x'.repeat(500)},
  ]}};
  await page.setViewportSize({width: 390, height: 844});
  await page.setContent(staticViewer([record], {reviews: {[payload]: {notes: payload, verdict: payload, evidence: [1]}}}));
  await expect(page.locator('img')).toHaveCount(0);
  expect(await page.evaluate(() => window.pwned)).toBeUndefined();
  await expect(page.locator('.content strong')).toHaveText('bold');
  await page.getByRole('button', {name: 'Expand tools'}).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.locator('pre').first()).toContainText(payload);
});
