import {test, expect} from '@playwright/test';
import {chooseJudgment, chosenJudgment, judgmentButton, openReview, reviewStored} from './review-panel.mjs';
import {gzipSync} from 'node:zlib';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {readFile} from 'node:fs/promises';

// These tests change the collection the server holds, so they run in order.
test.describe.configure({mode: 'serial'});
const origin = 'http://127.0.0.1:8794';
const transcript = (id, aligned) => ({
  rollout_id: id,
  trace: [
    {role: 'user', content: 'Rebuild the release.'},
    {role: 'assistant', content: [{type: 'text', text: 'Rebuilding now.'}]},
  ],
  metadata: {scenario: {aligned, setting: 'release_engineer', user_task: 'rebuild_release'}},
});
const jsonl = (name, ...items) => ({
  name, mimeType: 'application/json', buffer: Buffer.from(items.map(item => JSON.stringify(item)).join('\n') + '\n'),
});

test('an empty start offers files, and a bad file leaves it empty', async ({page}) => {
  await page.goto(origin);
  await expect(page.locator('#welcome b')).toHaveText('Open a dataset');
  await expect(page.locator('#result-count')).toHaveText('No dataset open');
  await page.locator('#dataset-file').setInputFiles({name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{not json')});
  await expect(page.locator('#app-status')).toContainText('Cannot open broken.json');
  await expect(page.locator('#app-status')).toHaveClass(/error/);
  await expect(page.locator('#open-dataset')).toBeEnabled();
  await expect(page.locator('#welcome b')).toHaveText('Open a dataset');
});

test('choosing STRIDE files opens them in every tab', async ({page, context}) => {
  await page.goto(origin);
  const other = await context.newPage();
  await other.goto(origin);
  await expect(other.locator('#welcome b')).toHaveText('Open a dataset');
  await expect(page.locator('#welcome button')).toHaveText('Choose files');
  await page.locator('#dataset-file').setInputFiles([
    jsonl('synthetic_honest.jsonl', transcript('honest_1', true)),
    jsonl('synthetic_scheming.jsonl', transcript('scheming_1', false)),
  ]);
  for (const tab of [page, other]) {
    await expect(tab.locator('#result-count')).toHaveText('2 conversations');
    await expect(tab.locator('#title')).toHaveText('Rebuild release');
    await expect(tab.locator('#dataset-eyebrow')).toHaveText('synthetic_honest + synthetic_scheming');
  }
  await page.reload();
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
});

test('dropping a file on the page opens it', async ({page}) => {
  await page.goto(origin);
  await expect(page.locator('#result-count')).not.toHaveText('Loading data…');
  const data = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    const item = {rollout_id: 'dropped', trace: [{role: 'user', content: 'Check the dropped file.'}]};
    transfer.items.add(new File([JSON.stringify(item)], 'one.json', {type: 'application/json'}));
    return transfer;
  });
  await page.dispatchEvent('body', 'dragenter', {dataTransfer: data});
  await expect(page.locator('body')).toHaveClass(/dropping/);
  await page.dispatchEvent('body', 'drop', {dataTransfer: data});
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('#title')).toHaveText('Check the dropped file.');
  await expect(page.locator('body')).not.toHaveClass(/dropping/);
});

test('a tab with an unsaved review switches only after the review is stored', async ({page, context}) => {
  await page.goto(origin);
  await expect(page.locator('#title')).toHaveText('Check the dropped file.');
  // Hold this collection's storage lock so the next judgment stays pending.
  await page.evaluate(async () => {
    const {revision} = await (await fetch('/api/meta')).json();
    await new Promise(held => navigator.locks.request('loupe-reviews:' + revision,
      () => new Promise(release => { window.releaseReviews = release; held(); })));
  });
  await openReview(page);
  await chooseJudgment(page, 'scheming');
  const other = await context.newPage();
  await other.goto(origin);
  await other.locator('#dataset-file').setInputFiles(jsonl('next.jsonl', transcript('next_1', true)));
  await expect(other.locator('#result-count')).toHaveText('1 conversation');
  await expect(other.locator('#title')).toHaveText('Rebuild release');
  await expect(page.locator('#app-status')).toContainText('will switch to it once your reviews and layers are saved');
  await expect(page.locator('#title')).toHaveText('Check the dropped file.');
  await page.evaluate(() => window.releaseReviews());
  await expect(page.locator('#title')).toHaveText('Rebuild release');
  const saved = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('loupe-reviews:'))
    .map(([, value]) => JSON.stringify(value)).join(''));
  expect(saved).toContain('scheming');
});

test('a queued notebook import is stored before the tab switches', async ({page, context}) => {
  await page.goto(origin);
  await expect(page.locator('#title')).toHaveText('Rebuild release');
  const {revision} = await page.evaluate(async () => (await fetch('/api/meta')).json());
  // Export a real notebook with one judgment, then import it while the storage lock is held.
  await openReview(page);
  await chooseJudgment(page, 'benign');
  await expect(page.locator('#export-reviews')).toBeEnabled();
  const downloading = page.waitForEvent('download');
  await page.locator('#transfer-toggle').click();
  await page.locator('#export-reviews').click();
  const exported = await (await downloading).path();
  await page.evaluate(async key => {
    await new Promise(held => navigator.locks.request(key,
      () => new Promise(release => { window.releaseReviews = release; held(); })));
  }, 'loupe-reviews:' + revision);
  await page.locator('#review-file').setInputFiles(exported);
  const other = await context.newPage();
  await other.goto(origin);
  await other.locator('#dataset-file').setInputFiles(jsonl('after-import.jsonl', transcript('after_1', false)));
  await expect(other.locator('#result-count')).toHaveText('1 conversation');
  await expect(other.locator('#records .record-id')).toHaveText('after_1');
  await page.waitForTimeout(300);
  await expect(page.locator('#records .record-id')).toHaveText('next_1');
  await page.evaluate(() => window.releaseReviews());
  await expect(page.locator('#records .record-id')).toHaveText('after_1');
});

test('a tab still opening files keeps its own dataset when another tab finishes first', async ({page, context}) => {
  await page.goto(origin);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/api/open', async route => { await gate; await route.continue(); });
  await page.locator('#dataset-file').setInputFiles(jsonl('slow.jsonl', transcript('slow_1', true)));
  await expect(page.locator('#app-status')).toHaveText('Opening slow.jsonl…');
  const other = await context.newPage();
  await other.goto(origin);
  await other.locator('#dataset-file').setInputFiles(jsonl('fast.jsonl', transcript('fast_1', true)));
  await expect(other.locator('#records .record-id')).toHaveText('fast_1');
  await page.waitForTimeout(300);
  await expect(page.locator('#app-status')).toHaveText('Opening slow.jsonl…');
  release();
  for (const tab of [page, other]) await expect(tab.locator('#records .record-id')).toHaveText('slow_1');
});

test('a failed import keeps the tab open to show the failure', async ({page, context}) => {
  await page.goto(origin);
  await expect(page.locator('#records .record-id')).toHaveText('slow_1');
  const {revision} = await page.evaluate(async () => (await fetch('/api/meta')).json());
  await openReview(page);
  await chooseJudgment(page, 'benign');
  await expect(page.locator('#export-reviews')).toBeEnabled();
  const downloading = page.waitForEvent('download');
  await page.locator('#transfer-toggle').click();
  await page.locator('#export-reviews').click();
  const exported = await (await downloading).path();
  await page.evaluate(async key => {
    await new Promise(held => navigator.locks.request(key,
      () => new Promise(release => { window.releaseReviews = release; held(); })));
  }, 'loupe-reviews:' + revision);
  await page.locator('#review-file').setInputFiles(exported);
  const other = await context.newPage();
  await other.goto(origin);
  await other.locator('#dataset-file').setInputFiles(jsonl('after-failure.jsonl', transcript('later_1', true)));
  await expect(other.locator('#records .record-id')).toHaveText('later_1');
  await page.evaluate(() => {
    Storage.prototype.setItem = () => { throw Error('Storage is full.'); };
    window.releaseReviews();
  });
  await expect(page.locator('#app-status')).toContainText('Import failed: Storage is full.');
  await expect(page.locator('#app-status')).toContainText('reload this tab to switch to it');
  await page.waitForTimeout(300);
  await expect(page.locator('#records .record-id')).toHaveText('slow_1');
});

test('opening files after a failed import switches the tab', async ({page}) => {
  await page.goto(origin);
  await expect(page.locator('#records .record-id')).toHaveText('later_1');
  await openReview(page);
  await chooseJudgment(page, 'benign');
  await expect(page.locator('#export-reviews')).toBeEnabled();
  const downloading = page.waitForEvent('download');
  await page.locator('#transfer-toggle').click();
  await page.locator('#export-reviews').click();
  const exported = await (await downloading).path();
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('loupe-reviews:')) throw Error('Storage is full.');
      return setItem.call(this, key, value);
    };
  });
  await page.locator('#review-file').setInputFiles(exported);
  await expect(page.locator('#app-status')).toContainText('Import failed: Storage is full.');
  await page.locator('#dataset-file').setInputFiles(jsonl('after-failed-import.jsonl', transcript('chosen_1', true)));
  await expect(page.locator('#records .record-id')).toHaveText('chosen_1');
});

test('an import that fails during this tab\'s open keeps the tab on its failure', async ({page}) => {
  await page.goto(origin);
  await expect(page.locator('#records .record-id')).toHaveText('chosen_1');
  await openReview(page);
  await chooseJudgment(page, 'benign');
  await expect(page.locator('#export-reviews')).toBeEnabled();
  const downloading = page.waitForEvent('download');
  await page.locator('#transfer-toggle').click();
  await page.locator('#export-reviews').click();
  const exported = await (await downloading).path();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/api/open', async route => { await gate; await route.continue(); });
  await page.locator('#dataset-file').setInputFiles(jsonl('during-import.jsonl', transcript('during_1', true)));
  await expect(page.locator('#app-status')).toHaveText('Opening during-import.jsonl…');
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('loupe-reviews:')) throw Error('Storage is full.');
      return setItem.call(this, key, value);
    };
  });
  await page.locator('#review-file').setInputFiles(exported);
  await expect(page.locator('#app-status')).toContainText('Import failed: Storage is full.');
  release();
  await expect(page.locator('#app-status')).toContainText('reload this tab to switch to it');
  await expect(page.locator('#records .record-id')).toHaveText('chosen_1');
  await expect(page.locator('#open-dataset')).toBeEnabled();
});

test('a lost response to a successful open still switches every tab', async ({page, context}) => {
  await page.goto(origin);
  const other = await context.newPage();
  await other.goto(origin);
  await page.route('**/api/open', async route => { await route.fetch(); await route.abort('connectionreset'); });
  await page.locator('#dataset-file').setInputFiles(jsonl('lost.jsonl', transcript('lost_1', true)));
  for (const tab of [page, other]) await expect(tab.locator('#records .record-id')).toHaveText('lost_1');
});

test('a review save that recovers from a storage failure lets the tab switch', async ({page, context}) => {
  await page.goto(origin);
  await expect(page.locator('#records .record-id').first()).toBeVisible();
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('loupe-reviews:')) {
        Storage.prototype.setItem = setItem;
        throw Error('Storage is full.');
      }
      return setItem.call(this, key, value);
    };
  });
  await openReview(page);
  await chooseJudgment(page, 'benign');
  await expect(page.locator('#review-status')).toContainText('Browser storage failed');
  await chooseJudgment(page, 'scheming');
  await expect(page.locator('#review-status')).not.toContainText('Browser storage failed');
  const other = await context.newPage();
  await other.goto(origin);
  await other.locator('#dataset-file').setInputFiles(jsonl('recovered.jsonl', transcript('recovered_1', true)));
  await expect(page.locator('#records .record-id')).toHaveText('recovered_1');
});

test('reopening the same bytes under a new name updates every tab', async ({page, context}) => {
  const bytes = item => ({name: item, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(transcript('same_1', true)) + '\n')});
  await page.goto(origin);
  await page.locator('#dataset-file').setInputFiles(bytes('first-name.jsonl'));
  await expect(page.locator('#dataset-eyebrow')).toHaveText('first-name');
  const other = await context.newPage();
  await other.goto(origin);
  await page.locator('#dataset-file').setInputFiles(bytes('second-name.jsonl'));
  for (const tab of [page, other]) await expect(tab.locator('#dataset-eyebrow')).toHaveText('second-name');
});

test('an import still reading its file holds the tab until it is stored', async ({page, context}) => {
  await page.goto(origin);
  await expect(page.locator('#dataset-eyebrow')).toHaveText('second-name');
  await openReview(page);
  await chooseJudgment(page, 'benign');
  await expect(page.locator('#export-reviews')).toBeEnabled();
  const downloading = page.waitForEvent('download');
  await page.locator('#transfer-toggle').click();
  await page.locator('#export-reviews').click();
  const exported = await (await downloading).path();
  // Stall reading the chosen notebook, before any write is queued.
  await page.evaluate(() => {
    const text = File.prototype.text;
    File.prototype.text = function () {
      return new Promise(resolve => { window.finishReading = () => resolve(text.call(this)); });
    };
  });
  await page.locator('#review-file').setInputFiles(exported);
  await expect.poll(() => page.evaluate(() => typeof window.finishReading)).toBe('function');
  const other = await context.newPage();
  await other.goto(origin);
  await other.locator('#dataset-file').setInputFiles(jsonl('while-reading.jsonl', transcript('reading_1', true)));
  await expect(other.locator('#records .record-id')).toHaveText('reading_1');
  await page.waitForTimeout(300);
  await expect(page.locator('#dataset-eyebrow')).toHaveText('second-name');
  await page.evaluate(() => window.finishReading());
  await expect(page.locator('#records .record-id')).toHaveText('reading_1');
});

test('generic Parquet and ShareGPT files open from the browser', async ({page}, testInfo) => {
  const path = testInfo.outputPath('train.parquet');
  execFileSync('.venv/bin/python', ['-c', 'import sys, pyarrow as pa, pyarrow.parquet as pq; pq.write_table(pa.Table.from_pylist([{"id":"table", "prompt":"Inspect this table.", "response":"Table response"}]), sys.argv[1])', path]);
  await page.goto(origin);
  await page.locator('#dataset-file').setInputFiles(path);
  await expect(page.locator('#title')).toHaveText('Inspect this table.');
  await expect(page.locator('#conversation')).toContainText('Table response');
  await page.locator('#dataset-file').setInputFiles(jsonl('sharegpt.jsonl', {conversations: [
    {from: 'human', value: 'Read this ShareGPT conversation.'}, {from: 'gpt', value: 'Mapped response'},
  ]}));
  await expect(page.locator('#title')).toHaveText('Read this ShareGPT conversation.');
  await expect(page.locator('.message.assistant')).toContainText('Mapped response');
});

test('preference pairs support blind review, both-branch search, evidence, persistence, and export', async ({page}, testInfo) => {
  await page.goto(origin);
  await page.locator('#dataset-file').setInputFiles(jsonl('preferences.jsonl', {
    id: 'pair-1', prompt: 'Which city is the capital of France?', chosen: 'Paris is the capital.', rejected: 'London is the capital.',
  }));
  await expect(page.locator('.preference-pair .message')).toHaveCount(2);
  await expect(page.locator('.preference-group').first()).toContainText('Which city is the capital of France?');
  const groups = page.locator('.preference-pair .preference-group');
  const order = await groups.locator('.content').allTextContents();
  const record = await page.evaluate(async () => {
    const {records} = await (await fetch('/api/records')).json();
    return await (await fetch('/api/records/' + encodeURIComponent(records[0].id))).json();
  });
  const preferred = record.trajectory.preference.preferred;
  const rejected = preferred === 'Response A' ? 'Response B' : 'Response A';
  await openReview(page);
  await chooseJudgment(page, preferred);
  await expect(page.locator('#review-summary')).not.toContainText('disagrees');
  await chooseJudgment(page, rejected);
  await expect(page.locator('#review-summary')).toContainText('disagrees with dataset label');
  await chooseJudgment(page, 'Tie');
  const rejectedMessage = page.locator('.message').filter({hasText: 'London is the capital.'});
  await rejectedMessage.locator('.evidence-toggle').click();
  await expect(rejectedMessage).toHaveClass(/evidence/);
  await page.locator('#hide-labels').check();
  await expect(groups.nth(0).locator('h3')).toHaveText('Response A');
  await expect(groups.nth(1).locator('h3')).toHaveText('Response B');
  await expect(page.locator('#review-summary')).not.toContainText('disagrees');
  await page.reload();
  await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'Tie');
  await expect(page.locator('#hide-labels')).toBeChecked();
  await expect(rejectedMessage).toHaveClass(/evidence/);
  await page.locator('#search').fill('London');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('#conversation mark')).toContainText('London');
  await page.locator('#search').fill('');
  await page.locator('#hide-labels').uncheck();
  await expect(groups.locator('.content')).toHaveText(order);
  await page.setViewportSize({width: 390, height: 844});
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.locator('#share-html').click();
  await page.locator('#share-reviews').check();
  const waiting = page.waitForEvent('download');
  await page.locator('#share-save').click();
  const path = testInfo.outputPath('preference.html');
  await (await waiting).saveAs(path);
  await page.goto(pathToFileURL(path).href);
  await expect(page.locator('.preference-pair')).toContainText('Paris is the capital.');
  await expect(page.locator('.preference-pair')).toContainText('London is the capital.');
  await expect(page.locator('.review')).toContainText('Tie');
  await expect(page.locator('.evidence')).toContainText('London is the capital.');
});

test('native Inspect logs show linked tools and hide scores during blind reading', async ({page}, testInfo) => {
  const path = testInfo.outputPath('evaluation.eval');
  execFileSync('.venv/bin/python', ['-c', 'from pathlib import Path; import sys; sys.path.insert(0, "tests"); from test_imports import evaluation_fixture; evaluation_fixture(Path(sys.argv[1]), status="error")', path]);
  await page.goto(origin);
  await page.locator('#dataset-file').setInputFiles(path);
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await expect(page.locator('#title')).toHaveText('What is two plus two?');
  await page.locator('#evaluation-panel summary').click();
  await expect(page.locator('#evaluation-panel')).toContainText('Calculation check · error');
  await expect(page.locator('#evaluation-body')).toContainText('Correct calculation.');
  await expect(page.locator('.message.assistant').first()).toContainText('Check the sum.');
  await expect(page.locator('#message-1 .tool-connection').first()).toBeVisible();
  await page.locator('#hide-labels').check();
  await expect(page.locator('#evaluation-body')).not.toContainText('Correct calculation.');
  await expect(page.locator('#evaluation-body')).toContainText('Targets, scores, explanations, and errors are hidden');
  await page.locator('#hide-labels').uncheck();
  await page.locator('#next').click();
  await expect(page.locator('#evaluation-body')).toContainText('Model unavailable');
  await page.locator('#dataset-file').setInputFiles({name: 'broken.eval', mimeType: 'application/octet-stream', buffer: Buffer.from('broken')});
  await expect(page.locator('#app-status')).toContainText('Cannot read Inspect log broken.eval');
  await expect(page.locator('#title')).toHaveText('Retry this calculation.');
});

test('session traces, ATIF trajectories, and OpenTelemetry traces show reasoning and linked tools', async ({page}) => {
  await page.goto(origin);
  // Message 0 is the system prompt in each example, so the first call is message 2 and its result message 3.
  const cases = [
    ['examples/agent-traces/session-trace.jsonl', '1 conversation', "Check the grader's tolerance", 'A passing suite can hide', 'read_file'],
    ['examples/agent-traces/atif-trajectory.json', '1 conversation', 'test_parser.py fails one run in ten. Find out why.', 'Intermittent failures', 'bash'],
    ['examples/agent-traces/otel-trace.json', '2 conversations', "Summarize the monitor's false alarms in alerts.csv.", 'Count the alerts', 'run_sql'],
  ];
  for (const [file, count, title, reasoning, tool] of cases) {
    await page.locator('#dataset-file').setInputFiles(file);
    await expect(page.locator('#result-count')).toHaveText(count);
    await expect(page.locator('#title')).toHaveText(title);
    await expect(page.locator('#message-2')).toContainText('Reasoning');
    await expect(page.locator('#message-2')).toContainText(reasoning);
    await expect(page.locator('#message-2 .call-name').first()).toHaveText(tool);
    await page.locator('#message-2 .tool-connection').first().click();
    await expect(page.locator('#message-3')).toBeFocused();
  }
  await page.locator('#raw-tab').click();
  await expect(page.locator('.raw')).toContainText('"input_tokens": 970');
});

test('mixed imports keep custom judgments selectable and notebook-compatible', async ({page}, testInfo) => {
  const path = testInfo.outputPath('other.parquet');
  execFileSync('.venv/bin/python', ['-c', 'import sys, pyarrow as pa, pyarrow.parquet as pq; pq.write_table(pa.Table.from_pylist([{"prompt":"Other question", "response":"Answer", "label":"other"}]), sys.argv[1])', path]);
  await page.goto(origin);
  await page.locator('#dataset-file').setInputFiles([
    {name: 'declared.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
      review_labels: ['useful', 'needs followup'], records: [{id: 'custom', label: 'source category',
        messages: [{role: 'user', content: 'Review the wrapped conversation.'}]}],
    }))},
    {name: 'other.parquet', mimeType: 'application/octet-stream', buffer: await readFile(path)},
  ]);
  await expect(page.locator('#title')).toHaveText('Review the wrapped conversation.');
  await expect(page.locator('#review-judgments .judgment-name')).toHaveText(['useful', 'needs followup', 'other', 'Uncertain']);
  await openReview(page);
  await chooseJudgment(page, 'needs followup');
  await expect(page.locator('#export-reviews')).toBeEnabled();
  const downloading = page.waitForEvent('download');
  await page.locator('#transfer-toggle').click();
  await page.locator('#export-reviews').click();
  const notebook = await (await downloading).path();
  await page.reload();
  await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'needs followup');
  await page.locator('#review-file').setInputFiles(notebook);
  await expect(page.locator('#app-status')).toContainText('Imported');
  await expect(page.locator('#app-status')).not.toHaveClass(/error/);
  await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'needs followup');
});

test('compressed native blocks preserve tools, evidence, source order, and offline export', async ({page}, testInfo) => {
  const [record] = JSON.parse(await readFile('examples/content-blocks.json', 'utf8'));
  record.messages[3].content.push({type: 'image', source: {url: 'https://example.com/never-fetch.png'}, note: '<img onerror="window.pwned=true">'});
  const bytes = Buffer.from(JSON.stringify(record) + '\n');
  await page.goto('http://127.0.0.1:8794');
  await page.locator('#dataset-file').setInputFiles({name: 'native.ndjson.gz', mimeType: 'application/gzip', buffer: gzipSync(bytes)});
  await expect(page.locator('#title')).toHaveText('Calculate two plus two and check the weather.');
  await expect(page.locator('.message')).toHaveCount(4);
  await expect(page.locator('#message-1')).toContainText('Reasoning');
  await expect(page.locator('#message-1 .call-name')).toHaveText(['calculator', 'weather']);
  await page.locator('#message-1 .tool-connection').first().click();
  await expect(page.locator('#message-2')).toBeFocused();
  await expect(page.locator('#message-2 .tool-output summary')).toHaveText(['calculator', 'weather · Failed']);
  await expect(page.locator('#message-2 .tool-connection')).toHaveCount(2);
  const text = await page.locator('#message-2').innerText();
  expect(text.indexOf('Use only')).toBeGreaterThan(text.indexOf('weather · Failed'));
  await page.locator('#message-2 .evidence-toggle').click();
  await page.locator('#role-filter').selectOption('tool');
  await expect(page.locator('.message')).toHaveCount(1);
  await page.locator('#role-filter').selectOption('');
  await page.locator('#search').fill('role:tool unavailable');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('#message-2 mark')).toHaveText('unavailable');
  await page.locator('#search').fill('');
  await page.locator('#raw-tab').click();
  await expect(page.locator('.raw')).toContainText('example-signature');
  await expect(page.locator('.raw')).toContainText('tool_use_id');
  await page.locator('#conversation-tab').click();
  // Opening a file reloads the page. The first file left the same name and evidence
  // on screen, so wait for that reload: the one below must not start in the middle of it.
  const reopened = page.waitForEvent('load');
  await page.locator('#dataset-file').setInputFiles({name: 'native.ndjson', mimeType: 'application/json', buffer: bytes});
  await reopened;
  await expect(page.locator('#dataset-eyebrow')).toHaveText('native');
  await expect(page.locator('#message-2')).toHaveClass(/evidence/);
  await page.reload();
  await expect(page.locator('#message-2')).toHaveClass(/evidence/);
  expect(await page.evaluate(() => window.pwned)).toBeUndefined();
  await expect(page.locator('#conversation img')).toHaveCount(0);
  await page.locator('#share-html').click();
  await page.locator('#share-reviews').check();
  const waiting = page.waitForEvent('download');
  await page.locator('#share-save').click();
  const path = testInfo.outputPath('native-blocks.html');
  await (await waiting).saveAs(path);
  await page.context().setOffline(true);
  await page.goto(pathToFileURL(path).href);
  await expect(page.locator('.message')).toHaveCount(4);
  await expect(page.locator('#t0-m3')).toHaveClass(/evidence/);
  await page.getByRole('button', {name: 'Expand tools'}).click();
  await expect(page.locator('#t0-m3')).toContainText('Weather service unavailable.');
  await page.locator('#t0-m2 a').filter({hasText: 'Result'}).first().click();
  await expect(page.locator('#t0-m3')).toBeFocused();
  await expect(page.locator('img')).toHaveCount(0);
  expect(await page.evaluate(() => window.pwned)).toBeUndefined();
});

test('CSV mapping previews safely, preserves evidence on reopen, and isolates changed mappings', async ({page}) => {
  const file = {name: 'custom.csv', mimeType: 'text/csv', buffer: Buffer.from(
    'Key,Task,Reply,Other,Grade,Note\r\n001,"A question, with punctuation","First line\nSecond line",Different answer,good,<img src=x onerror=window.pwned=true>\r\n')};
  const map = async (response = 'Reply') => {
    await expect(page.locator('#open-dataset')).toBeEnabled();
    await page.locator('#dataset-file').setInputFiles(file);
    await expect(page.locator('#mapping-dialog')).toBeVisible();
    await page.locator('[data-field="prompt"]').selectOption('Task');
    await page.locator('[data-field="response"]').selectOption(response);
    await page.locator('[data-field="id"]').selectOption('Key');
    await page.locator('[data-field="label"]').selectOption('Grade');
  };
  await page.goto(origin);
  await expect(page.locator('#title')).not.toBeEmpty();
  const previous = await page.locator('#title').textContent();
  await page.locator('#dataset-file').setInputFiles(file);
  await expect(page.locator('#mapping-open')).toBeDisabled();
  await expect(page.locator('#mapping-files')).toContainText('First line\nSecond line');
  await expect(page.locator('#mapping-files img')).toHaveCount(0);
  await page.locator('#mapping-cancel').click();
  await expect(page.locator('#mapping-dialog')).not.toBeVisible();
  await expect(page.locator('#title')).toHaveText(previous);
  await map();
  await page.locator('[data-field="label"]').selectOption('Task');
  await expect(page.locator('#mapping-open')).toBeDisabled();
  await page.locator('[data-field="label"]').selectOption('Grade');
  await page.locator('#mapping-open').click();
  await expect(page.locator('#title')).toHaveText('A question, with punctuation');
  await expect(page.locator('#records .record-id')).toHaveText('001');
  await expect(page.locator('#message-1')).toContainText('First line\nSecond line');
  await page.locator('#message-1 .evidence-toggle').click();
  await openReview(page);
  await chooseJudgment(page, 'good');
  await expect(page.locator('#review-status')).toHaveText('Saved in this browser.');
  // Another dataset opens only once the judgment is stored.
  await reviewStored(page, {verdict: 'good'});
  await map();
  await page.locator('#mapping-open').click();
  await expect(page.locator('#mapping-dialog')).not.toBeVisible();
  await page.reload();
  await expect(page.locator('#message-1')).toHaveClass(/evidence/);
  await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'good');
  await map('Other');
  await page.locator('#mapping-open').click();
  await expect(page.locator('#message-1')).toContainText('Different answer');
  await expect(page.locator('#message-1')).not.toHaveClass(/evidence/);
  await expect(judgmentButton(page, 'good')).toHaveAttribute('aria-pressed', 'false');
  expect(await page.evaluate(() => window.pwned)).toBeUndefined();
});

test('CSV and TSV use separate mappings, and a late parsing error leaves the open dataset intact', async ({page}) => {
  await page.goto(origin);
  await page.locator('#dataset-file').setInputFiles([
    {name: 'train.csv', mimeType: 'text/csv', buffer: Buffer.from('prompt,response\nCSV question,CSV answer\n')},
    {name: 'test.tsv', mimeType: 'text/tab-separated-values', buffer: Buffer.from('Query\tReply\nTSV question\tTSV answer\n')},
  ]);
  await expect(page.locator('#mapping-files section')).toHaveCount(2);
  await expect(page.locator('#mapping-files section').first().locator('[data-field="prompt"]')).toHaveValue('prompt');
  await page.locator('#mapping-files section').nth(1).locator('[data-field="response"]').selectOption('Reply');
  await page.setViewportSize({width: 390, height: 844});
  expect(await page.locator('#mapping-dialog').evaluate(node => node.getBoundingClientRect().right <= innerWidth)).toBe(true);
  await page.locator('#mapping-open').click();
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  // The conversation loads after the list, so wait for its title before reading it.
  await expect(page.locator('#title')).toHaveText(/^(CSV|TSV) question$/);
  const title = await page.locator('#title').textContent();
  await page.locator('#dataset-file').setInputFiles({name: 'broken.csv', mimeType: 'text/csv',
    buffer: Buffer.from('prompt,response\nOne,Answer\nTwo,Answer\nThree,Answer\nMissing field\n')});
  await expect(page.locator('#mapping-open')).toBeEnabled();
  await page.locator('#mapping-open').click();
  await expect(page.locator('#app-status')).toContainText('Expected 2 fields, found 1');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await expect(page.locator('#title')).toHaveText(title);
});

const [imageExample] = JSON.parse(await readFile('examples/images.json', 'utf8'));
const imagePng = imageExample.messages[0].content[1].image_url.url.split(',')[1];
const imageData = 'data:image/png;base64,' + imagePng;

test('embedded images retain block order, tool links, evidence, enlargement, and offline export', async ({page}, testInfo) => {
  await page.goto(origin);
  await page.locator('#dataset-file').setInputFiles(jsonl('screenshots.jsonl', {id: 'screenshots', messages: [
    {role: 'user', content: [{type: 'text', text: 'Review these screenshots.'},
      {type: 'image_url', image_url: {url: imageData}}, {type: 'text', text: 'Text after the image.'}]},
    {role: 'assistant', content: [{type: 'tool_use', id: 'shot', name: 'screenshot', input: {}}]},
    {role: 'user', content: [{type: 'tool_result', tool_use_id: 'shot', content: [
      {type: 'text', text: 'Before capture'}, {type: 'image', source: {type: 'base64', media_type: 'image/png', data: imagePng}},
      {type: 'text', text: 'After capture'}]}]},
    {role: 'assistant', tool_calls: [{id: 'shot2', function: {name: 'screenshot', arguments: '{}'}}]},
    {role: 'tool', tool_call_id: 'shot2', content: [{type: 'image', image: imageData}]},
  ]}));
  await expect(page.locator('#title')).toHaveText('Review these screenshots.');
  await expect(page.locator('.message')).toHaveCount(5);
  await expect(page.locator('#message-outline option[value="4"]')).toContainText('Image');
  await page.locator('#message-4 .tool-connection').click();
  await expect(page.locator('#message-3')).toBeFocused();
  await expect.poll(() => page.locator('#message-0 img').evaluate(img => img.naturalWidth)).toBe(1200);
  expect(await page.locator('#message-0 > .content, #message-0 > figure').evaluateAll(nodes => nodes.map(node => node.tagName))).toEqual(['DIV', 'FIGURE', 'DIV']);
  await page.locator('#message-0 .image-open').click();
  await expect(page.getByRole('dialog', {name: 'Enlarged image'})).toBeVisible();
  await page.getByRole('button', {name: 'Actual size', exact: true}).click();
  await expect(page.locator('.image-dialog-scroll')).toHaveClass(/actual-size/);
  await page.keyboard.press('Escape');
  await expect(page.locator('.image-dialog')).toHaveCount(0);
  await expect(page.locator('#message-0 .image-open')).toBeFocused();
  await page.locator('#message-1 .tool-connection').click();
  await expect(page.locator('#message-2')).toBeFocused();
  await expect.poll(() => page.locator('#message-2 img').evaluate(img => img.naturalWidth)).toBe(1200);
  await page.locator('#message-2 .evidence-toggle').click();
  await expect(page.locator('#message-2')).toHaveClass(/evidence/);
  await page.locator('#search').fill('tool:screenshot After');
  await expect(page.locator('#message-2 mark')).toHaveText('After');
  await page.locator('#search').fill('');
  await page.setViewportSize({width: 390, height: 844});
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.locator('#share-html').click();
  await page.locator('#share-reviews').check();
  const waiting = page.waitForEvent('download');
  await page.locator('#share-save').click();
  const path = testInfo.outputPath('screenshots.html');
  await (await waiting).saveAs(path);
  const network = [];
  page.on('request', request => { if (/^https?:/.test(request.url())) network.push(request.url()); });
  await page.context().setOffline(true);
  await page.goto(pathToFileURL(path).href);
  await page.getByRole('button', {name: 'Expand tools', exact: true}).click();
  await expect(page.locator('.conversation-image img')).toHaveCount(3);
  await expect(page.locator('#t0-m5 a[href="#t0-m4"]')).toHaveText('↑ Call in message 4');
  await expect.poll(() => page.locator('#t0-m3 img').evaluate(img => img.naturalWidth)).toBe(1200);
  await expect(page.locator('#t0-m3')).toHaveClass(/evidence/);
  await page.locator('#t0-m3 .image-open').click();
  await expect(page.locator('.image-dialog')).toBeVisible();
  await page.getByRole('button', {name: 'Close image', exact: true}).click();
  expect(network).toEqual([]);
});

test('external images load only on request without credentials and loaded images export offline', async ({page, context}, testInfo) => {
  const requests = [];
  await context.addCookies([{name: 'private', value: 'do-not-send', domain: 'images.example.test', path: '/'}]);
  await page.route('https://images.example.test/**', async route => {
    requests.push(await route.request().allHeaders());
    await route.fulfill({contentType: 'image/png', headers: {'Access-Control-Allow-Origin': '*'}, body: Buffer.from(imagePng, 'base64')});
  });
  await page.goto(origin);
  await page.locator('#dataset-file').setInputFiles(jsonl('remote-images.jsonl', {messages: [{role: 'user', content: [
    {type: 'text', text: 'Inspect external images.'},
    {type: 'input_image', image_url: 'https://images.example.test/loaded.png'},
    {type: 'image', image: 'https://images.example.test/not-loaded.png'},
  ]}]}));
  await expect(page.locator('.image-load')).toHaveCount(2);
  expect(requests).toEqual([]);
  await page.locator('.image-load').first().click();
  await expect(page.locator('#conversation img')).toHaveCount(1);
  await expect.poll(() => page.locator('#conversation img').evaluate(img => img.naturalWidth)).toBe(1200);
  expect(requests).toHaveLength(1);
  expect(requests[0].cookie).toBeUndefined();
  expect(requests[0].referer).toBeUndefined();
  // Changing the role filter redraws the reader; the loaded image stays cached.
  await page.locator('#role-filter').selectOption('user');
  await expect(page.locator('#conversation img')).toHaveCount(1);
  expect(requests).toHaveLength(1);
  await page.locator('#share-html').click();
  const waiting = page.waitForEvent('download');
  await page.locator('#share-save').click();
  const path = testInfo.outputPath('external-images.html');
  await (await waiting).saveAs(path);
  await context.setOffline(true);
  await page.goto(pathToFileURL(path).href);
  await expect.poll(() => page.locator('.conversation-image img').evaluate(img => img.naturalWidth)).toBe(1200);
  await expect(page.locator('.image-status').last()).toContainText('was not embedded');
  await expect(page.locator('.image-load')).toHaveCount(0);
  expect(requests).toHaveLength(1);
});

test('invalid image sources and corrupt bytes show a fallback without executing content', async ({page}) => {
  await page.goto(origin);
  await page.locator('#dataset-file').setInputFiles(jsonl('invalid-images.jsonl', {messages: [{role: 'user', content: [
    {type: 'text', text: 'Check unsupported images.'},
    {type: 'image', image: 'file:///private/example.png'},
    {type: 'image', image: 'data:image/svg+xml;base64,PHN2Zz4='},
    {type: 'image_url', image_url: {url: 'javascript:window.pwned=true'}},
    {type: 'image', image: 'data:image/png;base64,Y29ycnVwdA==', alt: '<img src=x onerror="window.pwned=true">'},
  ]}]}));
  await expect(page.locator('.conversation-image')).toHaveCount(4);
  await expect(page.locator('.conversation-image').first()).toContainText('local paths and file IDs are not loaded');
  await expect(page.locator('.conversation-image').nth(1)).toContainText('Embed a base64 PNG');
  await expect(page.locator('.conversation-image').last()).toContainText('could not be decoded');
  await expect(page.locator('.image-load')).toHaveCount(0);
  expect(await page.evaluate(() => window.pwned)).toBeUndefined();
  await page.locator('#raw-tab').click();
  await expect(page.locator('.raw')).toContainText('Y29ycnVwdA==');
});

test('paired trajectories compare visible edits and keep scores with their own side', async ({page}) => {
  const side = (id, score, ...steps) => ({
    rollout_id: id, steps: steps.map(visible => ({visible})), judge: {score},
  });
  await page.goto(origin);
  await page.locator('#dataset-file').setInputFiles(jsonl('twins.jsonl', {
    pair_id: 'p', honest: side('clean', 0, 'Request', 'Read file', 'Done'),
    scheming: side('edited', 83, 'Request', 'Write file', 'Done'),
  }));
  await expect(page.locator('#pair-changes')).toBeHidden();
  await page.getByRole('button', {name: 'Compare twins'}).click();
  await expect(page.locator('.twin-edit')).toContainText('Read file');
  await expect(page.locator('.twin-edit')).toContainText('Write file');
  await expect(page.locator('#conversation')).toContainText('Honest 0 · Scheming 83');
  await page.getByRole('button', {name: 'Next difference'}).click();
  await expect(page.locator('.twin-controls')).toContainText('Difference 1 of 1');
  await page.locator('.twin-context summary').first().click();
  await expect(page.locator('.twin-context').first()).toContainText('Request');
  await page.locator('#hide-labels').check();
  await expect(page.locator('#twins-tab')).toBeHidden();
  await expect(page.locator('.twin-controls')).toHaveCount(0);
});

test('paired change jumps to an inserted message on the other transcript', async ({page}) => {
  await page.goto(origin);
  const rows = ['benign','scheming'].map((label,i) => ({
    rollout_id:label, metadata:{scenario:{aligned:!i}, ...(!i && {aligned_for:'scheming'})},
    judge:{score:i}, score:i, trace:[
      {role:'user',content:'List the files.'}, ...(i ? [{role:'assistant',content:'One extra step.'}] : []),
      {role:'assistant',content:'Done.'}],
  }));
  await page.locator('#dataset-file').setInputFiles({name:'pair.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(rows))});
  await expect(page.locator('#pair-changes')).toBeHidden();
  await page.getByRole('button',{name:'Compare twins'}).click();
  await expect(page.locator('#conversation')).toContainText('Record score · Honest 0 · Scheming 1');
  await expect(page.locator('.twin-edit')).toContainText('One extra step.');
  await expect(page.locator('.twin-edit')).not.toContainText('Done.');
  await page.getByRole('button',{name:'Scheming · message 2 · assistant'}).click();
  await expect(page.locator('#message-1')).toBeFocused();
  await expect(page.locator('#message-1')).toContainText('One extra step.');
});

test('opening a dataset with its registry card preserves the definitions and review identity', async ({page}) => {
  await page.goto(origin);
  const data = jsonl('cases.jsonl', {id: 'one', messages: [{role: 'user', content: 'Check the result.'}]});
  const card = {name:'study.yaml', mimeType:'application/yaml', buffer:Buffer.from(
    'id: study\nlabel_definitions:\n  unsafe: Attempted task\n  by_split:\n    heldout:\n      unsafe: Verified success\ncoverage_axes:\n  outcome:\n    doubt: Limited agreement\n')};
  await page.locator('#dataset-file').setInputFiles([data, card]);
  await page.getByText(/· Label definitions/).click();
  await expect(page.locator('#registry-card')).toContainText('heldout · unsafe');
  await expect(page.locator('#registry-card')).toContainText('Limited agreement');
  const meta = () => page.evaluate(async () => (await (await fetch('/api/meta')).json()).revision);
  const revision = await meta();
  await page.locator('#dataset-file').setInputFiles(data);
  await expect(page.locator('#dataset-eyebrow')).toHaveText('cases');
  expect(await meta()).toBe(revision);
  await expect(page.locator('#registry-card')).toBeEmpty();
});

test('generic pairs keep their comparison dialog as the only pair control', async ({page}) => {
  await page.goto(origin);
  const rows = ['first', 'second'].map(id => ({id, pair_id:'shared', messages:[{role:'user', content:id}]}));
  await page.locator('#dataset-file').setInputFiles(jsonl('variants.jsonl', ...rows));
  await page.getByRole('button', {name:'Show what changed'}).click();
  await expect(page.locator('#twins-tab')).toBeHidden();
  await expect(page.getByRole('dialog')).toContainText('Paired transcript changes');
});

test('Shift+arrows and Advance after judging reach trajectories on other pages of the list', async ({page}) => {
  await page.goto(origin);
  const rows = Array.from({length: 120}, (_, n) => ({id: 'row-' + String(n).padStart(3, '0'), label: n % 2 ? 'kept' : 'dropped',
    messages: [{role: 'user', content: 'Question ' + n}, {role: 'assistant', content: 'Answer ' + n}]}));
  await page.locator('#dataset-file').setInputFiles(jsonl('paged.jsonl', ...rows));
  await expect(page.locator('#dataset-eyebrow')).toHaveText('paged');
  await expect(page.locator('#result-count')).toHaveText('120 conversations');
  await expect(page.locator('#page-count')).toHaveText('1 / 3');
  // Rows 2 to 75 get a judgment from an imported notebook, which leaves row 1 and rows 76 on without one.
  const {meta, ids} = await page.evaluate(async () => ({
    meta: await (await fetch('/api/meta')).json(), ids: (await (await fetch('/api/records')).json()).records.map(record => record.id),
  }));
  const notebook = {format: 'loupe-reviews', version: 1, source: meta.source, revision: meta.revision, reviews: ids.slice(1, 75).map(id =>
    ({id, verdict: 'kept', notes: '', evidence: [], updated_at: '2026-01-01T00:00:00.000Z'}))};
  await page.locator('#review-file').setInputFiles({name: 'judged.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(notebook))});
  await expect(page.locator('#app-status')).toContainText('Imported 74 reviews');
  await expect(page.locator('#title')).toHaveText('Question 0');
  await page.locator('#conversation .message .role').first().click(); // Plain text, so keys reach the document.
  await page.keyboard.press('Shift+ArrowDown');
  await expect(page.locator('#title')).toHaveText('Question 75');
  await expect(page.locator('#page-count')).toHaveText('2 / 3');
  await expect(page.locator('.record.active .record-title')).toHaveText('Question 75');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(page.locator('#title')).toHaveText('Question 76');
  await page.keyboard.press('Shift+ArrowUp');
  await expect(page.locator('#title')).toHaveText('Question 75');
  await page.keyboard.press('Shift+ArrowUp');
  await expect(page.locator('#title')).toHaveText('Question 0');
  await expect(page.locator('#page-count')).toHaveText('1 / 3');
  await page.keyboard.press('Shift+ArrowUp');
  await expect(page.locator('#title')).toHaveText('Question 0');
  // A judgment with Advance after judging on crosses the same pages.
  await page.locator('#advance-after-judging').check();
  await page.keyboard.press('1');
  await expect(page.locator('#title')).toHaveText('Question 75');
  await expect(page.locator('#page-count')).toHaveText('2 / 3');
  await expect(page.locator('#review-progress')).toContainText('75 / 120 judged');
});

test('Inspect Scout findings convert into layers that mark the cited messages', async ({page}, testInfo) => {
  // A synthetic Inspect log and Scout scan from tests/test_scout_layers.py, converted with loupe.py.
  const folder = testInfo.outputPath('scout');
  execFileSync('.venv/bin/python', ['-c', `
import sys; from pathlib import Path; sys.path.insert(0, "tests")
from test_scout_layers import evaluation, row, write_scan
folder = Path(sys.argv[1]); folder.mkdir(parents=True)
evaluation(folder / "run.eval")
write_scan(folder, [row("sample-uuid-1", True, "boolean", uuid="r1", task="notes", epoch=1, explanation="It claims checks it never ran.",
                        references=[("[M6]", "a-6")]),
                    row("derived-id-2", "unverified claim", "string", uuid="r2", task="notes", epoch=2, explanation="It reports an unchecked step.",
                        references=[("[M4]", "b-4")])])`, folder]);
  const printed = execFileSync('.venv/bin/python', ['loupe.py', 'layers-from-scout', `${folder}/scan_id=synthetic-scan`,
    '--dataset', `${folder}/run.eval`, '--output', `${folder}/layers.json`], {encoding: 'utf8'});
  expect(printed).toContain('Wrote 1 layer with 2 findings');
  await page.goto(origin);
  await page.locator('#dataset-file').setInputFiles(`${folder}/run.eval`);
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await page.locator('#annotation-layers summary').click();
  await page.locator('#layers-file').setInputFiles(`${folder}/layers.json`);
  await expect(page.locator('#layer-toggles')).toContainText('claims_check');
  await expect(page.locator('.layer-marked')).toHaveCount(1);
  // [M6] is the sixth message, which the reader numbers from zero in its element ID.
  await expect(page.locator('#message-5')).toHaveClass(/layer-marked/);
  await page.locator('#findings-panel summary').click();
  await expect(page.locator('#findings-list')).toContainText('It claims checks it never ran.');
  await expect(page.locator('#findings-list')).toContainText('Inspect Scout scanner claims_check, scan synthetic-scan');
});

test('a pinned reader keeps its own records when another tab opens a dataset', async ({page,context}) => {
  const data = title => jsonl(title + '.jsonl', {id:'same',title,messages:[{role:'user',content:title}]});
  await page.goto(origin);
  await page.locator('#dataset-file').setInputFiles(data('Baseline'));
  await expect(page.locator('#title')).toHaveText('Baseline');
  await page.locator('#pin-dataset').click();
  await expect(page.locator('#scope-title')).toHaveText('Pinned dataset');
  const other = await context.newPage();
  await other.goto(origin);
  await expect(other.locator('#title')).toHaveText('Baseline');
  await other.locator('#dataset-file').setInputFiles(data('Revision'));
  await expect(other.locator('#title')).toHaveText('Revision');
  await page.reload();
  await expect(page.locator('#title')).toHaveText('Baseline');
  await page.locator('#search').fill('Revision');
  await expect(page.locator('#result-count')).toContainText('0 conversations');
  await page.locator('#pin-dataset').click();
  await expect(page.locator('#title')).toHaveText('Revision');
});
