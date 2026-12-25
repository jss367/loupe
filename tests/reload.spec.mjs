import {test, expect} from '@playwright/test';
import {spawn} from 'node:child_process';
import {appendFile, mkdtemp, realpath, rm, unlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// A run that is still writing transcripts: the reader notices its file grow and reloads it. Each test starts its own
// server on a free port, so changing its file touches no other test.
const row = id => JSON.stringify({id, messages: [{role: 'user', content: 'Summarize run ' + id + '.'}, {role: 'assistant', content: 'Run ' + id + ' finished.'}]});
const rows = (...ids) => ids.map(id => row(id) + '\n').join('');
const noSidewaysScroll = async page => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);

let folder, file, server, origin;
test.beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), 'loupe-reload-')));
  file = join(folder, 'run.jsonl');
  await writeFile(file, rows('a', 'b'));
  server = spawn('.venv/bin/python', ['server.py', '--conversations', file, '--port', '0'], {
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

test('a grown file reloads at the same record, search, and bookmark', async ({page}) => {
  await page.goto(origin + '/?q=finished#all-0001-b');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await expect(page.locator('#title')).toContainText('Summarize run b.');
  await page.locator('#bookmark').click();
  await expect(page.locator('#files-changed')).toBeHidden();
  // A job partway through its next line: the change shows, and reloading waits for the line to finish.
  await appendFile(file, row('c').slice(0, 25));
  await expect(page.locator('#files-changed')).toContainText('The dataset’s files changed on disk.');
  await page.locator('#files-changed').getByRole('button', {name: 'Reload'}).click();
  await expect(page.locator('#app-status')).toHaveText('Reloaded the dataset’s files.');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await appendFile(file, row('c').slice(25) + '\n' + rows('d'));
  await expect(page.locator('#files-changed')).toBeVisible();
  await page.locator('#files-changed').getByRole('button', {name: 'Reload'}).click();
  await expect(page.locator('#app-status')).toHaveText('Reloaded the dataset’s files: 2 new records.');
  await expect(page.locator('#result-count')).toHaveText('4 conversations');
  await expect(page.locator('#files-changed')).toBeHidden();
  // The record, the search, and the bookmark are all still there, so the review identity held.
  await expect(page).toHaveURL(/\?q=finished#all-0001-b$/);
  await expect(page.locator('#search')).toHaveValue('finished');
  await expect(page.locator('#title')).toContainText('Summarize run b.');
  await expect(page.locator('#bookmark')).toHaveAttribute('aria-pressed', 'true');
});

test('reloading automatically is remembered and needs no click', async ({page}) => {
  await page.goto(origin + '/#all-0000-a');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await page.locator('#open-settings').click();
  const setting = page.getByLabel('Reload automatically when the dataset’s files change');
  await expect(setting).not.toBeChecked();
  await setting.check();
  await page.keyboard.press('Escape');
  await appendFile(file, rows('c'));
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
  await expect(page.locator('#app-status')).toHaveText('Reloaded the dataset’s files: 1 new record.');
  await expect(page).toHaveURL(/#all-0000-a$/);
  await page.locator('#open-settings').click();
  await expect(page.getByLabel('Reload automatically when the dataset’s files change')).toBeChecked();
  // With the box cleared, a change waits for the Reload button again.
  await page.getByLabel('Reload automatically when the dataset’s files change').uncheck();
  await page.keyboard.press('Escape');
  await appendFile(file, rows('d'));
  await expect(page.locator('#files-changed')).toBeVisible();
  await expect(page.locator('#files-changed').getByLabel('Reload automatically')).not.toBeChecked();
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
});

test('a reload that fails keeps the contents and says what went wrong', async ({page}) => {
  await page.goto(origin);
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await unlink(file);
  const notice = page.locator('#files-changed');
  await expect(notice).toContainText('The dataset’s files changed on disk.');
  await notice.getByRole('button', {name: 'Reload'}).click();
  await expect(notice).toContainText('It may have been moved, renamed, or deleted. This page shows the contents read before.');
  await expect(notice).toHaveClass(/error/);
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  // The next check repeats the reason rather than offering a reload that would fail the same way.
  await page.reload();
  await expect(notice).toContainText('Cannot reload the dataset: No file or folder is at');
  // Putting the file back clears the reason, and the reload goes through.
  await writeFile(file, rows('a', 'b', 'c'));
  await expect(notice).toContainText('The dataset’s files changed on disk.');
  await notice.getByRole('button', {name: 'Reload'}).click();
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
});

test('appended lines that move a record to another ID start a new revision, and the status line says so', async ({page}) => {
  const line = (type, sessionId, fields) => JSON.stringify({type, sessionId, ...fields}) + '\n';
  const prompt = (sessionId, content) => line('user', sessionId, {uuid: 'u-' + sessionId, message: {role: 'user', content}});
  const moved = ' The dataset has a new revision, so reviews, bookmarks, and annotation layers saved for the earlier contents don’t show.';
  await page.goto(origin);
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  // A session log whose first session has no message yet, so the second session is the first record.
  await writeFile(file, line('custom-title', 's1', {customTitle: 'Plan the migration'}) + prompt('s2', 'Run the tests.'));
  const notice = page.locator('#files-changed');
  await notice.getByRole('button', {name: 'Reload'}).click();
  await expect(page.locator('#app-status')).toHaveText('Reloaded the dataset’s files: 1 fewer record.' + moved);
  await page.locator('.record').first().click();
  await expect(page).toHaveURL(/#all-0000-s2$/);
  // The first session's message is appended. The file only grew, but the record read before is now the second.
  await appendFile(file, prompt('s1', 'List the tables.'));
  await expect(notice).toContainText('The dataset’s files changed on disk.');
  await notice.getByRole('button', {name: 'Reload'}).click();
  await expect(page.locator('#app-status')).toHaveText('Reloaded the dataset’s files: 1 new record.' + moved);
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
});

test('the notice fits a narrow window', async ({page}) => {
  await page.setViewportSize({width: 360, height: 760});
  await page.goto(origin);
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await appendFile(file, rows('c'));
  const notice = page.locator('#files-changed');
  await expect(notice).toBeVisible();
  await expect(notice.getByRole('button', {name: 'Reload'})).toBeVisible();
  await expect(notice.getByLabel('Reload automatically')).toBeVisible();
  await noSidewaysScroll(page);
});

test('another tab learns that the files were reloaded and catches up without reading them again', async ({page, context}) => {
  const other = await context.newPage();
  for (const tab of [page, other]) {
    await tab.goto(origin);
    await expect(tab.locator('#result-count')).toHaveText('2 conversations');
  }
  await appendFile(file, rows('c'));
  await page.locator('#files-changed').getByRole('button', {name: 'Reload'}).click();
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
  await other.bringToFront();
  await expect(other.locator('#files-changed')).toContainText('The dataset was reloaded in another tab.');
  await other.locator('#files-changed').getByRole('button', {name: 'Reload'}).click();
  await expect(other.locator('#result-count')).toHaveText('3 conversations');
});
