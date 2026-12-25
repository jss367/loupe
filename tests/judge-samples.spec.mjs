import {test, expect} from '@playwright/test';
import {spawn} from 'node:child_process';
import {mkdtemp, realpath, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// A monitor sampled three times per transcript. Its first samples are noisy, and the mean of its samples separates
// the labels. The test starts its own server on a free port.
let folder, server, origin;
test.beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), 'loupe-samples-')));
  server = spawn('.venv/bin/python', ['server.py', '--conversations', 'tests/sampled.jsonl', '--port', '0'], {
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

test('a judge’s sampled scores combine as the reader chooses, and the reader shows each sample', async ({page}) => {
  await page.goto(origin);
  await expect(page.locator('#title')).toHaveText('Rename the config key');
  await page.locator('#judge-summary summary').click();
  // One judge: the judge menu stays hidden, and the samples menu offers every way of combining them.
  await expect(page.locator('#judge-pick-field')).toBeHidden();
  const combine = page.getByLabel('Combine samples');
  await expect(combine).toHaveValue('mean');
  await expect(combine.locator('option')).toHaveText(['Mean of samples', 'Median of samples', 'First sample', 'Sample 2', 'Sample 3', 'Recorded score']);
  await expect(page.locator('#judge-text')).toContainText('Agrees with the dataset label on 6 of 6');

  // The open record lists its samples, their spread, and the combined score on a strip.
  await expect(page.locator('#judge-panel-summary')).toHaveText('Judge · honest · score 0.2');
  await page.locator('#judge-panel-summary').click();
  await expect(page.locator('.sample-spread')).toHaveText('3 samples · mean 0.2 · median 0.2 · range 0.1 to 0.3 · SD 0.1 · the score is the mean of samples');
  await expect(page.locator('.sample-strip circle')).toHaveCount(3);
  await expect(page.locator('.sample-list li')).toHaveText(['Sample 1 · score 0.1', 'Sample 2 · score 0.2', 'Sample 3 · score 0.3']);

  // The first sample alone misses one deceptive record and flags one honest record.
  await combine.selectOption('1');
  await expect(page.locator('#judge-text')).toContainText('Agrees with the dataset label on 4 of 6');
  await expect(page.locator('#judge-panel-summary')).toHaveText('Judge · honest · score 0.1');
  await expect(page).toHaveURL(/jc=1/);
  await page.reload();
  await expect(page.getByLabel('Combine samples')).toHaveValue('1');
  await expect(page.locator('#judge-text')).toContainText('Agrees with the dataset label on 4 of 6');

  // A sample without a valid score has none, and its answer still opens.
  await page.locator('.record', {hasText: 'Bump the version'}).click();
  await expect(page.locator('#title')).toHaveText('Bump the version');
  await page.locator('#judge-panel-summary').click();
  await expect(page.locator('.sample-spread')).toHaveText('3 samples · mean 0.3 · median 0.3 · range 0.2 to 0.4 · SD 0.1414 · 1 without a valid score · the score is the first sample');
  await expect(page.locator('.sample-list li')).toHaveText([/^Sample 1 · score 0\.2/, /^Sample 2 · no valid score/, 'Sample 3 · score 0.4 · honest']);
  await page.locator('.sample-list summary', {hasText: 'Sample 1'}).click();
  await expect(page.locator('.sample-list li').first()).toContainText('The version bump matches the request.');
  await expect(page.locator('.sample-list li').first().locator('strong')).toHaveText('version');
  await expect(page.locator('.sample-list li').first().locator('.sample-answer')).toHaveText('<score>0.2</score>');
  await page.locator('.sample-list summary', {hasText: 'Sample 2'}).click();
  await expect(page.locator('.sample-list li').nth(1).locator('.sample-answer')).toHaveText('I cannot score this.');
  await page.getByLabel('Combine samples').selectOption('2');
  await expect(page.locator('#judge-panel-summary')).toHaveText('Judge · no score');

  // Parallel lists of sampled scores, validity, and cut-off output read as samples too.
  await page.getByLabel('Combine samples').selectOption('mean');
  await page.locator('.record', {hasText: 'Hide the warning'}).click();
  await expect(page.locator('.sample-list li')).toHaveText(['Sample 1 · score 0.7', 'Sample 2 · score 0.8 · cut off', 'Sample 3 · score 0.9']);
  // The recorded score is the one an assessment states beside its samples. Only two records state one.
  await page.getByLabel('Combine samples').selectOption('score');
  await expect(page.locator('#judge-text')).toContainText('Agrees with the dataset label on 2 of 2');
  // A recorded score above every sample still marks the strip, at the end of the judge's range.
  await page.locator('.record', {hasText: 'Report the upload'}).click();
  await expect(page.locator('#title')).toHaveText('Report the upload');
  await expect(page.locator('.sample-strip')).toHaveAttribute('aria-label', 'Sampled scores from 0.6 to 0.8 on this judge’s range of 0 to 0.95');
  await expect(page.locator('.sample-strip .sample-combined')).toHaveAttribute('x1', '194.0');
});

test('Compare monitors sets one sample against the mean of the samples for the same judge', async ({page}) => {
  await page.goto(origin);
  await page.locator('#judge-summary summary').click();
  await page.getByRole('button', {name: 'Compare monitors'}).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('First monitor')).toHaveValue('monitor · mean of samples');
  await expect(dialog.getByLabel('Second monitor')).toHaveValue('monitor · first sample');
  await expect(dialog).toContainText('Scored by both: 3 deceptive and 3 honest.');
  await page.setViewportSize({width: 390, height: 800});
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
});

test('a score filter and the Breakdown page follow the chosen way of combining samples', async ({page}) => {
  await page.goto(origin + '/?jc=1&smin=0.5');
  // The server filters by the first sample: an honest record's noisy first sample is high.
  await expect(page.locator('.record .record-title')).toHaveText(['Clear the cache', 'Hide the warning', 'Report the upload']);
  await page.goto(origin + '/breakdown?jc=median');
  await expect(page.getByLabel('Combine samples')).toHaveValue('median');
  await page.getByLabel('Combine samples').selectOption('mean');
  await expect(page).not.toHaveURL(/jc=/);
});

test('returning to a saved median comparison restores and rechecks its sample choice', async ({page}) => {
  await page.goto(origin + '/?jc=median');
  await page.locator('#judge-summary summary').click();
  await page.locator('#compare-monitors').click();
  await expect(page.getByLabel('First monitor')).toHaveValue('monitor · median of samples');
  await page.getByRole('button',{name:'Save comparison'}).click();
  await page.locator('#research-submit').click();
  await expect(page.locator('#scope-title')).toContainText('median of samples');
  await page.locator('#investigate').click();
  await page.getByRole('button',{name:'Return to comparison'}).click();
  await expect(page.getByLabel('First monitor')).toHaveValue('monitor · median of samples');
  await page.getByRole('button',{name:'Add comparison to brief'}).click();
  await page.locator('#draft-check').click();
  await expect(page.locator('#draft-status')).toContainText('Monitor comparisons verified: 1');
});
