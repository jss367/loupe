import {test, expect} from '@playwright/test';
import {existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';

// These tests share one catalog file, so they run in order.
test.describe.configure({mode: 'serial'});
const origin = 'http://127.0.0.1:8799';
const file = '.context/catalog/datasets.yaml';

// The table first shows the columns that compare datasets. Most of these tests read the columns that describe
// one dataset, so they start with those shown, as they are for someone who picked them in the Columns menu.
// A test tagged @first-columns keeps the table as it first appears.
const DESCRIBING = ['location', 'version', 'stats', 'lineage', 'status', 'notes'];
test.beforeEach(async ({page}, info) => {
  if (info.tags.includes('@first-columns')) return;
  await page.addInitScript(([key, columns]) => {
    try {
      if (localStorage.getItem(key) == null) localStorage.setItem(key, JSON.stringify({columns}));
    } catch { /* A test that turns storage off reads the table as it first appears. */ }
  }, ['loupe-catalog-columns', DESCRIBING]);
});

// Adds a dataset without counting it, so each test starts its own counts; count: true keeps the form's default.
async function add(page, fields, {count = false} = {}) {
  await page.getByRole('button', {name: 'Add dataset'}).click();
  const dialog = page.locator('#editor');
  for (const [name, value] of Object.entries(fields)) await dialog.locator(`[name=${name}]`).fill(value);
  if (!count) await dialog.locator('[name=count]').uncheck();
  await dialog.getByRole('button', {name: 'Save'}).click();
}

test('datasets are added, linked by lineage, checked, and opened in Trajectories', async ({page}) => {
  await page.goto(origin);
  await expect(page.locator('#catalog-link')).toBeVisible();
  await page.locator('#welcome a').click();
  await expect(page.locator('#empty b')).toHaveText('No datasets yet');

  await expect(page.locator('header .reader-collection')).toHaveCount(0);

  // Checking a location fills in what it holds and a name.
  await page.getByRole('button', {name: 'Add dataset'}).click();
  await page.locator('#editor [name=location]').fill('../../examples/conversations.json');
  await page.locator('#check-location').click();
  await expect(page.locator('#check-result')).toContainText('1 data file');
  await expect(page.locator('#editor [name=name]')).toHaveValue('conversations.json');
  await page.locator('#editor [name=name]').fill('examples');
  await page.locator('#editor [name=description]').fill('Synthetic agent runs');
  await page.locator('#editor').getByRole('button', {name: 'Save'}).click();
  await expect(page.locator('#editor')).toBeHidden();
  const examples = page.locator('tr[data-name=examples]');
  await expect(examples.locator('td[data-label="Upstream updates"] .status')).toHaveText('Up to date');
  await expect(examples).toContainText('sha256:');

  // Saving counts the pinned version and records its size and spreads in the file.
  await expect(examples.locator('.stats b')).toHaveText('3 examples');
  await expect(examples.locator('.stats')).toContainText('messages');
  await expect(examples.locator('.stats')).toContainText('tokens');
  expect(readFileSync(file, 'utf8')).toContain('tokenizer: o200k_base');

  // A dataset saved with only a location is named after its last part.
  await add(page, {location: 'https://wandb.ai/team/wandb-run'});
  // The next step opens the form again, which must not happen while this save is still closing it.
  await expect(page.locator('#editor')).toBeHidden();
  // A Hugging Face URL is named after its dataset, not the revision it names.
  await page.getByRole('button', {name: 'Add dataset'}).click();
  await page.locator('#editor [name=location]').fill('https://huggingface.co/datasets/Owner/hf-named%40abc123?x=1');
  await page.locator('#editor [name=pin]').uncheck();
  await page.locator('#editor [name=count]').uncheck();
  await page.locator('#editor').getByRole('button', {name: 'Save'}).click();
  await expect(page.locator('tr[data-name=hf-named]')).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await page.locator('tr[data-name=hf-named]').getByRole('button', {name: 'Delete'}).click();
  await expect(page.locator('tr[data-name=hf-named]')).toHaveCount(0);
  await expect(page.locator('tr[data-name=wandb-run] .status')).toHaveText('Listed as a link');
  await expect(page.locator('tr[data-name=wandb-run]').getByRole('button', {name: 'Open'})).toHaveCount(0);

  // Lineage: the child names its parent, and the parent shows what it feeds.
  await page.locator('tr[data-name=wandb-run]').getByRole('button', {name: 'Edit'}).click();
  await page.locator('#parents label', {hasText: 'examples'}).locator('input').check();
  await page.locator('#editor [name=transform]').fill('Logged during training');
  await page.locator('#editor').getByRole('button', {name: 'Save'}).click();
  await expect(examples.locator('.lineage')).toContainText('Feeds wandb-run');
  await expect(page.locator('tr[data-name=wandb-run] .lineage')).toContainText('From examples · Logged during training');
  expect(readFileSync(file, 'utf8')).toContain('parents:\n  - examples');

  await page.locator('#filter').fill('wandb');
  await expect(page.locator('#count')).toHaveText('1 of 2 datasets');
  await page.locator('#filter').fill('');

  // A parent cannot be deleted while a dataset derives from it.
  page.once('dialog', dialog => dialog.accept());
  await examples.getByRole('button', {name: 'Delete'}).click();
  await expect(page.locator('#status')).toContainText('parent of wandb-run');

  await examples.getByRole('button', {name: 'Open'}).click();
  await expect(page).toHaveURL(new RegExp('^' + origin + '/(#.*)?$'));
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
  await expect(page.locator('#dataset-eyebrow')).toContainText('examples');
  await expect(page.locator('#source-note')).toContainText('/examples/conversations.json');
  await page.locator('#catalog-link').click();
  await page.locator('tr[data-name=wandb-run] a[data-dataset=wandb-run]').click();
  await expect(page.locator('#detail')).toBeVisible();
  await expect(page.locator('header .reader-collection')).toHaveCount(0);
});

// Hand-edits the saved dataset's lines in the catalog file, as someone editing the YAML would.
function editSaved(edit) {
  const text = readFileSync(file, 'utf8'), at = text.indexOf('name: saved\n');
  const lines = text.slice(at).split('\n');
  edit(lines);
  writeFileSync(file, text.slice(0, at) + lines.join('\n'));
}
// Removes a mapping key and everything indented under it.
function dropBlock(lines, key) {
  const at = lines.findIndex(line => line.trim() === key + ':'), indent = lines[at].search(/\S/);
  let end = at + 1;
  while (end < lines.length && lines[end].search(/\S/) > indent) end++;
  lines.splice(at, end - at);
}

test('a save counts the dataset unless asked not to, and again when its split changes', async ({page}) => {
  writeFileSync('.context/catalog/saved.json', readFileSync('examples/conversations.json'));
  await page.goto(origin + '/catalog?project=catalog');
  const counts = [];
  page.on('request', request => { if (request.url().endsWith('/api/catalog/count')) counts.push(request.postDataJSON().name); });
  const row = page.locator('tr[data-name=saved]'), editor = page.locator('#editor');

  // Without the count, the dataset is pinned and left uncounted, and an edit keeps it that way.
  await add(page, {name: 'saved', location: 'saved.json'});
  await expect(row.locator('.status')).toHaveText('Up to date');
  await expect(row.locator('td[data-label=Summary]')).toHaveText('Not counted');
  await row.getByRole('button', {name: 'Edit'}).click();
  await expect(editor.locator('[name=count]')).not.toBeChecked();
  await editor.locator('[name=description]').fill('Counted on request');
  await editor.getByRole('button', {name: 'Save'}).click();
  await expect(row).toContainText('Counted on request');
  expect(counts).toEqual([]);

  // Asking for the count on an edit runs it. Once counted, the row offers no Count, so nothing loads twice.
  const countButton = row.getByRole('button', {name: 'Count', exact: true});
  await expect(countButton).toBeVisible();
  await row.getByRole('button', {name: 'Edit'}).click();
  await editor.locator('[name=count]').check();
  await editor.getByRole('button', {name: 'Save'}).click();
  await expect(row.locator('.stats b')).toHaveText('3 examples');
  await expect(countButton).toHaveCount(0);
  expect(counts).toEqual(['saved']);

  // A counted dataset keeps the count on: an edit that leaves its version and split alone loads nothing.
  await row.getByRole('button', {name: 'Edit'}).click();
  await expect(editor.locator('[name=count]')).toBeChecked();
  await editor.locator('[name=description]').fill('Still counted');
  await editor.getByRole('button', {name: 'Save'}).click();
  await expect(row).toContainText('Still counted');
  expect(counts).toEqual(['saved']);

  // A new split is counted again, so the stats never describe another split. A file's name gives its split.
  await row.getByRole('button', {name: 'Edit'}).click();
  await editor.locator('[name=split]').fill('saved');
  await editor.getByRole('button', {name: 'Save'}).click();
  await expect.poll(() => counts).toEqual(['saved', 'saved']);
  await expect(row.locator('.stats b')).toHaveText('3 examples');
  await expect(row).not.toContainText('Counted at another split');
  expect(readFileSync(file, 'utf8')).toMatch(/name: saved[\s\S]*stats:\n +revision: \S+\n +split: saved/);

  // Stats counted before Loupe recorded histograms offer Count again, and Count all includes them.
  await expect(countButton).toHaveCount(0);
  const text = readFileSync(file, 'utf8'), at = text.indexOf('name: saved\n');
  writeFileSync(file, text.slice(0, at) + text.slice(at).replace(/\n +histogram:\n +edges: \[[^\]]*\]\n +counts: \[[^\]]*\]/g, ''));
  await page.reload();
  await expect(countButton).toBeVisible();
  await page.getByRole('button', {name: 'Count all'}).click();
  await expect(page.locator('#status')).toContainText('Counted 1 of 1 dataset.');
  await expect(countButton).toHaveCount(0);
  expect(counts).toEqual(['saved', 'saved', 'saved']);

  // Every histogram must be readable: a damaged token histogram beside good ones offers Count.
  await editSaved(lines => {
    const at = lines.findIndex(line => line.trim() === 'tokens:');
    const histogram = lines.findIndex((line, i) => i > at && line.trim().startsWith('counts: ['));
    lines[histogram] = lines[histogram].replace('counts: [', 'counts: [-1, ');
  });
  await page.reload();
  await expect(countButton).toBeVisible();
  await countButton.click();
  await expect(countButton).toHaveCount(0);
  // Tokens may be missing, as they are without a tokenizer; tool calls may not.
  await editSaved(lines => dropBlock(lines, 'tokens'));
  await page.reload();
  await expect(row.locator('.stats b')).toHaveText('3 examples');
  await expect(countButton).toHaveCount(0);
  await editSaved(lines => dropBlock(lines, 'tool_calls_per_conversation'));
  await page.reload();
  await expect(countButton).toBeVisible();
  await countButton.click();
  await expect(countButton).toHaveCount(0);
  expect(counts).toEqual(['saved', 'saved', 'saved', 'saved', 'saved']);

  // A link has nothing to count.
  await add(page, {name: 'saved-link', location: 'https://example.com/saved'}, {count: true});
  await expect(page.locator('tr[data-name=saved-link] .status')).toHaveText('Listed as a link');
  expect(counts).toEqual(['saved', 'saved', 'saved', 'saved', 'saved']);
});

test('a dataset saved during Count all is counted by that run, one at a time', async ({page}) => {
  for (const name of ['queued', 'joining']) writeFileSync(`.context/catalog/${name}.json`, readFileSync('examples/conversations.json'));
  await page.goto(origin + '/catalog?project=catalog');
  await add(page, {name: 'count-queued', location: 'queued.json'});
  const queued = page.locator('tr[data-name=count-queued]'), joining = page.locator('tr[data-name=count-joining]');
  await expect(queued.locator('.status')).toHaveText('Up to date');
  // Hold the run's count of the first dataset while the second is saved.
  let release, active = 0, most = 0;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/api/catalog/count', async route => {
    most = Math.max(most, ++active);
    // Held before it reaches the server, so the file is unchanged when the second dataset is saved.
    if (route.request().postDataJSON().name === 'count-queued') await held;
    const response = await route.fetch();
    active--;
    await route.fulfill({response});
  });
  await page.getByRole('button', {name: 'Count all'}).click();
  await expect(queued).toContainText('Counting');
  await add(page, {name: 'count-joining', location: 'joining.json'}, {count: true});
  await expect(joining.locator('td[data-label="Upstream updates"] .status')).toHaveText('Up to date');
  await expect(joining.locator('td[data-label=Summary]')).toHaveText('Not counted');
  // A rename of the dataset the run is loading fails that count; the run counts it again under its new name.
  await queued.getByRole('button', {name: 'Edit'}).click();
  await page.locator('#editor [name=name]').fill('count-requeued');
  await page.locator('#editor [name=count]').check();
  await page.locator('#editor').getByRole('button', {name: 'Save'}).click();
  const requeued = page.locator('tr[data-name=count-requeued]');
  await expect(requeued).toBeVisible();
  release();
  await expect(joining.locator('.stats b')).toHaveText('3 examples');
  await expect(requeued.locator('.stats b')).toHaveText('3 examples');
  // The run reports the dataset as counted, not as the failure under its old name.
  await expect(page.locator('#status')).toHaveText('Counted 2 of 2 datasets.');
  await expect(page.locator('#status')).not.toHaveClass(/error/);
  expect(most).toBe(1);
});

test('a hand edit made while the page is open is never overwritten', async ({page}) => {
  await page.goto(origin + '/catalog');
  await expect(page.locator('tr[data-name=examples]')).toBeVisible();
  writeFileSync(file, readFileSync(file, 'utf8') + '- name: hand-added\n  location: https://example.com/data\n');
  await add(page, {name: 'late', location: 'https://example.com/late'});
  await expect(page.locator('#form-error')).toContainText('changed since this page loaded it');
  await expect(page.locator('tr[data-name=hand-added]')).toBeVisible();
  // The form keeps the edit, and saving again applies it to the file as it is now.
  await page.locator('#editor').getByRole('button', {name: 'Save'}).click();
  await expect(page.locator('tr[data-name=late]')).toBeVisible();
  expect(readFileSync(file, 'utf8')).toContain('hand-added');
});

test('a changed local dataset can be pinned again', async ({page}) => {
  // Pin a copy of the example, then change it.
  writeFileSync('.context/catalog/runs.json', readFileSync('examples/conversations.json'));
  await page.goto(origin + '/catalog');
  await add(page, {name: 'runs', location: 'runs.json'});
  const row = page.locator('tr[data-name=runs]');
  await expect(row.locator('.status')).toHaveText('Up to date');
  writeFileSync('.context/catalog/runs.json', readFileSync('examples/conversations.json', 'utf8').replace('19 + 23', '20 + 22'));
  await row.getByRole('button', {name: 'Check for updates'}).click();
  await expect(row.locator('td[data-label="Upstream updates"]')).toContainText('Contents changed since pinned');
  await page.reload();
  await expect(row.locator('td[data-label="Upstream updates"]')).toContainText('Contents changed since pinned');
  await expect(row).toContainText('Checked');
  await page.locator('#project').selectOption('second-project');
  await page.locator('#project').selectOption('catalog');
  await expect(row.locator('td[data-label="Upstream updates"]')).toContainText('Contents changed since pinned');
  await row.getByRole('button', {name: 'Pin latest'}).click();
  await expect(row.locator('.status')).toHaveText('Up to date');
  await page.reload();
  await expect(row.locator('.status')).toHaveText('Up to date');
  // An external edit changes the pin without changing the saved check.
  const pinned = readFileSync(file, 'utf8');
  writeFileSync(file, pinned.replace(/(name: runs\n[\s\S]*?revision: )[^\n]+/, '$1different'));
  await page.reload();
  await expect(row.locator('.status')).toHaveText('Updates not checked');
  // The real pin goes back, so later tests can count this dataset.
  writeFileSync(file, pinned);
});

test('a conflicting check reloads the edited entry so retry can succeed', async ({page}) => {
  writeFileSync('.context/catalog/conflict.json', readFileSync('examples/conversations.json'));
  await page.goto(origin + '/catalog?project=catalog');
  await add(page, {name: 'before-check', location: 'conflict.json'});
  const row = page.locator('tr[data-name=before-check]');
  await expect(row.locator('.status')).toHaveText('Up to date');
  // A second tab renames the entry after this page loaded it.
  writeFileSync(file, readFileSync(file, 'utf8').replace('name: before-check', 'name: after-check'));
  await row.getByRole('button', {name: 'Check for updates', exact: true}).click();
  const updated = page.locator('tr[data-name=after-check]');
  await expect(updated).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect(page.locator('#status')).toContainText('changed while it was being checked');
  const checked = page.waitForResponse(response => response.url().endsWith('/api/catalog/check') && response.status() === 200);
  await updated.getByRole('button', {name: 'Check for updates', exact: true}).click();
  await checked;
  await expect(updated.locator('.status')).toHaveText('Up to date');
});

test('Check all retains a conflict for an entry renamed during the run', async ({page}) => {
  const previous = readFileSync(file, 'utf8');
  try {
    writeFileSync('.context/catalog/batch.json', readFileSync('examples/conversations.json'));
    await page.goto(origin + '/catalog?project=catalog');
    await add(page, {name: 'batch-before', location: 'batch.json'});
    await expect(page.locator('tr[data-name=batch-before] .status')).toHaveText('Up to date');
    const response = await page.request.get(origin + '/api/catalog?project=catalog');
    const entry = (await response.json()).datasets.find(item => item.name === 'batch-before');
    // Isolate this batch to one entry with a previously persisted successful check.
    writeFileSync(file, JSON.stringify({datasets: [entry]}));
    await page.reload();
    let release;
    const held = new Promise(resolve => { release = resolve; });
    await page.route('**/api/catalog/check', async route => { await held; await route.continue(); });
    const started = page.waitForRequest('**/api/catalog/check');
    await page.locator('#check-all').click();
    await started;
    writeFileSync(file, JSON.stringify({datasets: [{...entry, name: 'batch-after'}]}));
    release();
    await expect(page.locator('tr[data-name=batch-after]')).toBeVisible();
    await expect(page.locator('#status')).toHaveText('Checked. 1 failed. Run Check all again to retry failed checks.');
    await expect(page.locator('#status')).toHaveClass(/error/);
    await page.locator('#check-all').click();
    await expect(page.locator('#status')).toHaveText('Checked. 1 up to date.');
  } finally {
    writeFileSync(file, previous);
  }
});

test('the project menu switches between catalogs and remembers the last one', async ({page}) => {
  await page.goto(origin + '/catalog');
  await expect(page.locator('#project')).toHaveValue('catalog');
  await expect(page.locator('tr[data-name=examples]')).toBeVisible();

  await page.locator('#project').selectOption('second-project');
  await expect(page).toHaveURL(origin + '/catalog?project=second-project');
  await expect(page.locator('#empty b')).toHaveText('No datasets yet');
  await expect(page.locator('#path')).toContainText('second-project');
  await add(page, {name: 'second-runs', location: 'https://example.com/second'});
  await expect(page.locator('tr[data-name=second-runs]')).toBeVisible();
  expect(readFileSync('.context/second-project/datasets.yaml', 'utf8')).toContain('second-runs');
  expect(readFileSync(file, 'utf8')).not.toContain('second-runs');

  // The reader's Datasets link returns to the project last shown.
  await page.goto(origin + '/catalog');
  await expect(page.locator('#project')).toHaveValue('second-project');
  await page.locator('#project').selectOption('catalog');
  await expect(page.locator('tr[data-name=examples]')).toBeVisible();
  await expect(page.locator('tr[data-name=second-runs]')).toHaveCount(0);
});

test('a reply that arrives after switching projects and back is ignored', async ({page}) => {
  await page.goto(origin + '/catalog?project=catalog');
  await add(page, {name: 'doomed', location: 'https://example.com/doomed'});
  await expect(page.locator('tr[data-name=doomed]')).toBeVisible();
  // Hold the delete until the page has switched away and back.
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/api/catalog/delete', async route => { await held; await route.continue(); });
  page.once('dialog', dialog => dialog.accept());
  await page.locator('tr[data-name=doomed]').getByRole('button', {name: 'Delete'}).click();
  await page.locator('#project').selectOption('second-project');
  await expect(page.locator('tr[data-name=second-runs]')).toBeVisible();
  await page.locator('#project').selectOption('catalog');
  await expect(page.locator('tr[data-name=doomed]')).toBeVisible();
  const reply = page.waitForResponse('**/api/catalog/delete');
  release();
  await reply;
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await expect(page.locator('#status')).not.toContainText('Deleted doomed');
  await expect(page.locator('tr[data-name=doomed]')).toBeVisible();
  await page.reload();
  await expect(page.locator('tr[data-name=examples]')).toBeVisible();
  await expect(page.locator('tr[data-name=doomed]')).toHaveCount(0);
});

// Holds the replies to requests matching a URL until release() is called.
async function hold(page, url) {
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route(url, async route => {
    const response = await route.fetch();
    await held;
    await route.fulfill({response});
  });
  return () => release();
}

test('nothing changes the project switched to until its listing arrives', async ({page}) => {
  await page.goto(origin + '/catalog?project=catalog');
  await expect(page.locator('tr[data-name=examples]')).toBeVisible();
  const release = await hold(page, '**/api/catalog?project=second-project');
  await page.locator('#project').selectOption('second-project');
  for (const name of ['Add dataset', 'Check all', 'Count all']) await expect(page.getByRole('button', {name})).toBeDisabled();
  release();
  await expect(page.locator('tr[data-name=second-runs]')).toBeVisible();
  for (const name of ['Add dataset', 'Check all', 'Count all']) await expect(page.getByRole('button', {name})).toBeEnabled();
});

test('a check or save from an earlier opening of the editor leaves the form alone', async ({page}) => {
  await page.goto(origin + '/catalog?project=catalog');
  await expect(page.locator('tr[data-name=examples]')).toBeVisible();
  const editor = page.locator('#editor');

  const releaseCheck = await hold(page, '**/api/catalog/check');
  await page.getByRole('button', {name: 'Add dataset'}).click();
  await editor.locator('[name=location]').fill('../../examples/conversations.json');
  await page.locator('#check-location').click();
  await editor.getByRole('button', {name: 'Cancel'}).click();
  await page.getByRole('button', {name: 'Add dataset'}).click();
  await expect(page.locator('#check-location')).toBeEnabled();
  const checked = page.waitForResponse('**/api/catalog/check');
  releaseCheck();
  await checked;
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await expect(page.locator('#check-result')).toBeHidden();
  await expect(editor.locator('[name=name]')).toHaveValue('');
  await editor.getByRole('button', {name: 'Cancel'}).click();

  const releaseSave = await hold(page, '**/api/catalog/save');
  await page.getByRole('button', {name: 'Add dataset'}).click();
  await editor.locator('[name=name]').fill('slow-save');
  await editor.locator('[name=location]').fill('https://example.com/slow');
  await editor.getByRole('button', {name: 'Save'}).click();
  await expect(page.locator('#save')).toBeDisabled();
  await editor.getByRole('button', {name: 'Cancel'}).click();
  await page.getByRole('button', {name: 'Add dataset'}).click();
  await expect(page.locator('#save')).toBeEnabled();
  await editor.locator('[name=name]').fill('typing');
  const saved = page.waitForResponse('**/api/catalog/save');
  releaseSave();
  await saved;
  await expect(page.locator('tr[data-name=slow-save]')).toBeVisible();
  await expect(editor).toBeVisible();
  await expect(editor.locator('[name=name]')).toHaveValue('typing');
  await expect(page.locator('#save')).toHaveText('Save');
  await expect(page.locator('#form-error')).toBeHidden();
});

test('a save still counts its dataset after the editor is cancelled and opened again', async ({page}) => {
  writeFileSync('.context/catalog/cancelled.json', readFileSync('examples/conversations.json'));
  await page.goto(origin + '/catalog?project=catalog');
  await expect(page.locator('tr[data-name=examples]')).toBeVisible();
  const editor = page.locator('#editor'), row = page.locator('tr[data-name=count-cancelled]');
  const releaseSave = await hold(page, '**/api/catalog/save');
  await page.getByRole('button', {name: 'Add dataset'}).click();
  await editor.locator('[name=name]').fill('count-cancelled');
  await editor.locator('[name=location]').fill('cancelled.json');
  await editor.getByRole('button', {name: 'Save'}).click();
  await expect(page.locator('#save')).toBeDisabled();
  await editor.getByRole('button', {name: 'Cancel'}).click();
  await page.getByRole('button', {name: 'Add dataset'}).click();
  releaseSave();
  // The later opening keeps its form while the saved dataset is checked and counted.
  await expect(row.locator('.stats b')).toHaveText('3 examples');
  await expect(row.locator('td[data-label="Upstream updates"] .status')).toHaveText('Up to date');
  await expect(editor).toBeVisible();
  await expect(page.locator('#save')).toBeEnabled();
});

test('a save during a count of the same dataset counts it again afterwards', async ({page}) => {
  writeFileSync('.context/catalog/recount.json', readFileSync('examples/conversations.json'));
  await page.goto(origin + '/catalog?project=catalog');
  await add(page, {name: 'recount', location: 'recount.json'});
  const row = page.locator('tr[data-name=recount]'), editor = page.locator('#editor');
  await expect(row.locator('.status')).toHaveText('Up to date');
  // The first count answers as the server does when a save changed the entry while it loaded.
  let release;
  const held = new Promise(resolve => { release = resolve; }), names = [];
  await page.route('**/api/catalog/count', async route => {
    names.push(route.request().postDataJSON().name);
    if (names.length > 1) return route.continue();
    await held;
    await route.fulfill({status: 409, json: {error: 'recount changed while it was being counted; count it again'}});
  });
  await row.getByRole('button', {name: 'Count'}).click();
  await expect(row).toContainText('Counting');
  // The save renames the dataset and changes its split, and asks for the count. A file's name gives its split.
  await row.getByRole('button', {name: 'Edit'}).click();
  await editor.locator('[name=name]').fill('recount-renamed');
  await editor.locator('[name=split]').fill('recount');
  await editor.locator('[name=count]').check();
  await editor.getByRole('button', {name: 'Save'}).click();
  const renamed = page.locator('tr[data-name=recount-renamed]');
  await expect(renamed.locator('td[data-label=Summary]')).toHaveText('Not counted');
  expect(names).toEqual(['recount']);
  release();
  await expect(renamed.locator('.stats b')).toHaveText('3 examples');
  expect(names).toEqual(['recount', 'recount-renamed']);
  expect(readFileSync(file, 'utf8')).toMatch(/name: recount-renamed[\s\S]*stats:\n +revision: \S+\n +split: recount/);
});

test('a count that finished first but answers last does not hide a later count', async ({page}) => {
  for (const name of ['first', 'second']) writeFileSync(`.context/catalog/${name}.json`, readFileSync('examples/conversations.json'));
  await page.goto(origin + '/catalog?project=catalog');
  const first = page.locator('tr[data-name=count-first]'), second = page.locator('tr[data-name=count-second]');
  await add(page, {name: 'count-first', location: 'first.json'});
  // The next step opens the form again, which must not happen while this save is still closing it.
  await expect(page.locator('#editor')).toBeHidden();
  // The page checks a new dataset after saving it. A save made before that finishes is refused as out of date.
  await expect(first.locator('.status')).toHaveText('Up to date');
  await add(page, {name: 'count-second', location: 'second.json'});
  await expect(second.locator('.status')).toHaveText('Up to date');

  // Hold only the first count's reply, after the server has recorded it.
  let release, answer, calls = 0;
  const held = new Promise(resolve => { release = resolve; });
  const answered = new Promise(resolve => { answer = resolve; });
  await page.route('**/api/catalog/count', async route => {
    if (calls++) return route.continue();
    const response = await route.fetch();
    answer();
    await held;
    await route.fulfill({response});
  });
  await first.getByRole('button', {name: 'Count'}).click();
  await answered;
  await second.getByRole('button', {name: 'Count'}).click();
  await expect(second).toContainText('3 examples');
  await expect(first).toContainText('Counting');
  release();
  await expect(first).toContainText('3 examples');
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await expect(second).toContainText('3 examples');
});

test('Count all skips a dataset that is already being counted', async ({page}) => {
  writeFileSync('.context/catalog/third.json', readFileSync('examples/conversations.json'));
  await page.goto(origin + '/catalog?project=catalog');
  await add(page, {name: 'count-third', location: 'third.json'});
  const third = page.locator('tr[data-name=count-third]');
  await expect(third.locator('.status')).toHaveText('Up to date');
  const counted = [];
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/api/catalog/count', async route => {
    const name = route.request().postDataJSON().name;
    counted.push(name);
    if (name !== 'count-third') return route.continue();
    const response = await route.fetch();
    await held;
    await route.fulfill({response});
  });
  await third.getByRole('button', {name: 'Count'}).click();
  await expect(third).toContainText('Counting');
  await page.getByRole('button', {name: 'Count all'}).click();
  // Count all reports the dataset as already being counted, not as one it counted.
  await expect(page.locator('#status')).toContainText('1 dataset counted separately.');
  await expect(third).toContainText('Counting');
  release();
  await expect(third).toContainText('3 examples');
  expect(counted.filter(name => name === 'count-third')).toHaveLength(1);
});

test('an older version of the file never replaces a newer one, whatever order the replies take', async ({page}) => {
  for (const name of ['fourth', 'fifth']) writeFileSync(`.context/catalog/${name}.json`, readFileSync('examples/conversations.json'));
  await page.goto(origin + '/catalog?project=catalog');
  const fourth = page.locator('tr[data-name=count-fourth]'), fifth = page.locator('tr[data-name=count-fifth]');
  await add(page, {name: 'count-fourth', location: 'fourth.json'});
  // The next step opens the form again, which must not happen while this save is still closing it.
  await expect(page.locator('#editor')).toBeHidden();
  // The page checks a new dataset after saving it. A save made before that finishes is refused as out of date.
  await expect(fourth.locator('.status')).toHaveText('Up to date');
  await add(page, {name: 'count-fifth', location: 'fifth.json'});
  await expect(fifth.locator('.status')).toHaveText('Up to date');
  // The fourth is sent first but reaches the server last; the fifth writes first and answers last.
  let sendFourth, answerFifth, fifthWritten;
  const fourthHeld = new Promise(resolve => { sendFourth = resolve; });
  const fifthHeld = new Promise(resolve => { answerFifth = resolve; });
  const written = new Promise(resolve => { fifthWritten = resolve; });
  await page.route('**/api/catalog/count', async route => {
    if (route.request().postDataJSON().name === 'count-fourth') {
      await fourthHeld;
      return route.continue();
    }
    const response = await route.fetch();
    fifthWritten();
    await fifthHeld;
    await route.fulfill({response});
  });
  await fourth.getByRole('button', {name: 'Count'}).click();
  await fifth.getByRole('button', {name: 'Count'}).click();
  await written;
  sendFourth();
  await expect(fourth).toContainText('3 examples');
  await expect(fifth).toContainText('Counting');
  const reply = page.waitForResponse('**/api/catalog/count');
  answerFifth();
  await reply;
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await expect(fourth).toContainText('3 examples');
  await expect(fifth).toContainText('3 examples');
});

test('an Open still pending after a project switch leaves the page on the new project', async ({page}) => {
  await page.goto(origin + '/catalog?project=catalog');
  const release = await hold(page, '**/api/catalog/open');
  await page.locator('tr[data-name=examples]').getByRole('button', {name: 'Open'}).click();
  await page.locator('#project').selectOption('second-project');
  await expect(page.locator('tr[data-name=second-runs]')).toBeVisible();
  const reply = page.waitForResponse('**/api/catalog/open');
  release();
  await reply;
  await expect(page.locator('#status')).toHaveText('Opened examples from catalog in Trajectories.');
  await expect(page).toHaveURL(origin + '/catalog?project=second-project');
});

test('two versions with one change time are settled by reading the file again', async ({page}) => {
  for (const name of ['sixth', 'seventh']) writeFileSync(`.context/catalog/${name}.json`, readFileSync('examples/conversations.json'));
  await page.goto(origin + '/catalog?project=catalog');
  const sixth = page.locator('tr[data-name=count-sixth]'), seventh = page.locator('tr[data-name=count-seventh]');
  await add(page, {name: 'count-sixth', location: 'sixth.json'});
  await expect(page.locator('#editor')).toBeHidden();
  // The page checks a new dataset after saving it. A save made before that finishes is refused as out of date.
  await expect(sixth.locator('.status')).toHaveText('Up to date');
  await add(page, {name: 'count-seventh', location: 'seventh.json'});
  await expect(page.locator('#editor')).toBeHidden();
  await expect(seventh.locator('.status')).toHaveText('Up to date');
  // The seventh writes first and answers last; both replies claim one change time.
  let sendSixth, answerSeventh, seventhWritten;
  const sixthHeld = new Promise(resolve => { sendSixth = resolve; });
  const seventhHeld = new Promise(resolve => { answerSeventh = resolve; });
  const written = new Promise(resolve => { seventhWritten = resolve; });
  const tied = async route => {
    const response = await route.fetch();
    return {response, json: {...await response.json(), changed: 1e15 * 9}};
  };
  await page.route('**/api/catalog/count', async route => {
    if (route.request().postDataJSON().name === 'count-sixth') {
      await sixthHeld;
      return route.fulfill(await tied(route));
    }
    const reply = await tied(route);
    seventhWritten();
    await seventhHeld;
    await route.fulfill(reply);
  });
  await sixth.getByRole('button', {name: 'Count'}).click();
  await seventh.getByRole('button', {name: 'Count'}).click();
  await written;
  sendSixth();
  await expect(sixth).toContainText('3 examples');
  const reread = page.waitForResponse('**/api/catalog?project=catalog');
  answerSeventh();
  await reread;
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await expect(sixth).toContainText('3 examples');
  await expect(seventh).toContainText('3 examples');
});

test('a dataset page charts its counts against its parent and follows lineage and renames', async ({page}) => {
  const source = JSON.parse(readFileSync('examples/conversations.json', 'utf8'));
  writeFileSync('.context/catalog/subset.json', JSON.stringify({...source, records: source.records.slice(0, 1)}));
  await page.goto(origin + '/catalog?project=catalog');
  await add(page, {name: 'subset', location: 'subset.json'});
  // The page checks a new dataset after saving it. An edit made before that finishes is refused as out of date.
  await expect(page.locator('tr[data-name=subset] .status')).toHaveText('Up to date');
  await page.locator('tr[data-name=subset] .name a').click();
  await expect(page).toHaveURL(/[?&]dataset=subset(&|$)/);
  await expect(page.locator('#detail h2')).toHaveText('subset');
  await expect(page.locator('#list')).toBeHidden();
  await expect(page.locator('#detail')).toContainText('Not counted yet');

  // Editing from the page sets the parent; counting both charts the dataset against it.
  await page.locator('#detail').getByRole('button', {name: 'Edit'}).click();
  await page.locator('#parents label', {hasText: /^examples$/}).locator('input').check();
  await page.locator('#editor').getByRole('button', {name: 'Save'}).click();
  await expect(page.locator('#detail .chain')).toContainText('examples');
  await page.locator('#detail').getByRole('button', {name: 'Count'}).click();
  const examples = page.locator('#detail .tile').filter({has: page.locator('.label', {hasText: /^Examples$/})});
  await expect(examples.locator('.value')).toHaveText('1');
  await expect(page.locator('#detail').getByRole('button', {name: 'Count'})).toHaveCount(0);
  await expect(examples).toContainText('−2 (−66.7%) vs examples');
  await expect(page.locator('#detail .panel', {hasText: 'Labels'}).locator('.share')).not.toHaveCount(0);
  await expect(page.locator('#detail svg[data-chart]')).toHaveCount(3);
  expect(readFileSync(file, 'utf8')).toMatch(/histogram:\n +edges: \[\d/);
  await page.locator('#detail svg[data-chart] rect[data-tip]').first().hover();
  await expect(page.locator('#tip')).toContainText('subset: ');
  await expect(page.locator('#tip')).toContainText('examples: ');

  // Lineage links open the parent's page, and Back returns.
  await page.locator('#detail a.node', {hasText: 'examples'}).click();
  await expect(page.locator('#detail h2')).toHaveText('examples');
  await expect(page.locator('#detail .chain .node.me')).toHaveText('examples');
  await page.goBack();
  await expect(page.locator('#detail h2')).toHaveText('subset');

  // A rename from the page keeps showing the dataset under its new name.
  await page.locator('#detail').getByRole('button', {name: 'Edit'}).click();
  await page.locator('#editor [name=name]').fill('subset-renamed');
  await page.locator('#editor').getByRole('button', {name: 'Save'}).click();
  await expect(page).toHaveURL(/[?&]dataset=subset-renamed(&|$)/);
  await expect(page.locator('#detail h2')).toHaveText('subset-renamed');

  // A parent counted at another version is no baseline, and edges off the shared buckets are not charted.
  await page.route('**/api/catalog?*', async route => {
    const response = await route.fetch(), listing = await response.json();
    for (const entry of listing.datasets) {
      if (entry.name === 'examples') entry.stats = {...entry.stats, revision: 'sha256:older'};
      if (entry.name === 'subset-renamed') entry.stats.messages.histogram = {edges: [4, 5, 6], counts: [1, 1]};
    }
    await route.fulfill({response, json: listing});
  });
  await page.reload();
  await expect(page.locator('#detail')).toContainText('Count examples to compare this dataset with its parent.');
  await expect(page.locator('#detail .tile').first()).not.toContainText('vs examples');
  await expect(page.locator('#detail svg[data-chart]')).toHaveCount(2);
  await expect(page.locator('#detail .panel h3', {hasText: 'Messages per conversation'})).toHaveCount(0);
  await page.unroute('**/api/catalog?*');

  await page.locator('#detail .crumb a').click();
  await expect(page.locator('#list')).toBeVisible();
  await expect(page).not.toHaveURL(/dataset=/);
  await page.goto(origin + '/catalog?project=catalog&dataset=missing');
  await expect(page.locator('#detail')).toContainText('This catalog has no dataset named missing.');
});

test('a dataset page compares with any counted dataset, kept in the URL', async ({page}) => {
  await page.goto(origin + '/catalog?project=catalog');
  await add(page, {name: 'sibling', location: 'subset.json'}, {count: true});
  await expect(page.locator('tr[data-name=sibling]')).toContainText('1 example');
  await page.locator('tr[data-name=subset-renamed] .name a').click();
  const picker = page.locator('#compare');
  const examples = page.locator('#detail .tile').filter({has: page.locator('.label', {hasText: /^Examples$/})});
  await expect(picker.locator('option:checked')).toHaveText('Its parent, examples');
  await expect(examples).toContainText('vs examples');

  // Another dataset replaces the parent in the tiles, the charts, and the URL.
  await picker.selectOption({label: 'sibling'});
  await expect(page).toHaveURL(/[?&]compare=sibling(&|$)/);
  await expect(examples).toContainText('same as sibling');
  await expect(page.locator('#detail .hist .legend').first()).toContainText('sibling');
  await page.locator('#detail svg[data-chart] rect[data-tip]').first().hover();
  await expect(page.locator('#tip')).toContainText('sibling: ');
  await expect(page.locator('#compare')).toBeFocused();
  await page.reload();
  await expect(page.locator('#compare option:checked')).toHaveText('sibling');

  // Nothing drops the baseline; a dataset not yet counted asks for a count.
  await page.locator('#compare').selectOption({label: 'Nothing'});
  await expect(page).toHaveURL(/[?&]compare=(&|$)/);
  await expect(examples).not.toContainText(' vs ');
  await expect(page.locator('#detail .hist .legend')).toHaveCount(0);
  await add(page, {name: 'uncounted', location: 'subset.json'});
  await page.locator('#compare').selectOption({label: 'uncounted (not counted)'});
  await expect(page.locator('#detail')).toContainText('Count uncounted to compare this dataset with it.');
  await page.goto(origin + '/catalog?project=catalog&dataset=subset-renamed&compare=missing');
  await expect(page.locator('#detail')).toContainText('no other countable dataset named missing');

  // Following lineage opens the other page against its own parents.
  await page.locator('#detail a.node', {hasText: 'examples'}).click();
  await expect(page.locator('#detail h2')).toHaveText('examples');
  await expect(page).not.toHaveURL(/compare=/);
});

test('Compare all charts every counted dataset together, each in its own color', async ({page}) => {
  await page.goto(origin + '/catalog?project=catalog');
  await page.getByRole('button', {name: 'Compare all'}).click();
  await expect(page).toHaveURL(/[?&]overview(=|&|$)/);
  await expect(page.locator('#detail h2')).toHaveText('Compare all');
  await expect(page.locator('#detail')).toContainText('Count uncounted');
  const box = name => page.getByRole('checkbox', {name: 'Chart ' + name, exact: true});
  const legend = page.locator('#detail .hist .legend').first();

  // The first datasets are charted by default; each one is an outline in its own color.
  const picked = await page.locator('#detail input[data-show]:checked').count();
  expect(picked).toBeGreaterThan(1);
  await expect(page.locator('#detail svg[data-chart]').first().locator('path')).toHaveCount(picked);
  await expect(legend.locator('.swatch')).toHaveCount(picked);
  await page.locator('#detail svg[data-chart] rect[data-tip]').first().hover();
  await expect(page.locator('#tip')).toContainText('examples: ');

  // Unchecking one leaves the others' colors alone, and the choice is kept in the URL.
  const first = await page.locator('#detail input[data-show]:checked').first().getAttribute('data-show');
  const second = await page.locator('#detail input[data-show]:checked').nth(1).getAttribute('data-show');
  const color = name => legend.locator('span', {hasText: new RegExp('^' + name + '$')}).locator('.swatch').getAttribute('style');
  const before = await color(second);
  await box(first).uncheck();
  await expect(legend).not.toContainText(new RegExp('^' + first + '$'));
  expect(await color(second)).toBe(before);
  await expect(box(first)).toBeFocused();
  await expect(page).toHaveURL(new RegExp('[?&]show=' + second + '(&|$)'));
  await page.reload();
  await expect(box(first)).not.toBeChecked();
  await expect(box(second)).toBeChecked();

  // A header sorts the rows ascending, then descending, then back to the catalog's order.
  const names = () => page.locator('#detail table.overview tbody input[data-show]').evaluateAll(boxes => boxes.map(box => box.dataset.show));
  const examples = () => page.locator('#detail table.overview tbody td[data-label="Examples"]')
    .evaluateAll(cells => cells.map(cell => Number(cell.textContent.replace(/,/g, ''))));
  const catalogOrder = await names();
  const header = page.getByRole('button', {name: /^Examples/});
  await header.click();
  await expect(page.locator('#detail th[aria-sort="ascending"]')).toHaveText(/Examples/);
  const ascending = await examples();
  expect(ascending).toEqual([...ascending].sort((a, b) => a - b));
  await expect(page.getByRole('button', {name: /^Examples/})).toBeFocused();
  await page.getByRole('button', {name: /^Examples/}).click();
  await expect(page.locator('#detail th[aria-sort="descending"]')).toHaveText(/Examples/);
  const descending = await examples();
  expect(descending).toEqual([...descending].sort((a, b) => b - a));
  await page.getByRole('button', {name: /^Examples/}).click();
  await expect(page.locator('#detail th[aria-sort]')).toHaveCount(0);
  expect(await names()).toEqual(catalogOrder);

  // A dataset's name opens its page.
  await page.locator('#detail table a', {hasText: new RegExp('^' + second + '$')}).click();
  await expect(page.locator('#detail h2')).toHaveText(second);
  await expect(page).not.toHaveURL(/overview|show=/);
  await page.goBack();
  await expect(page.locator('#detail h2')).toHaveText('Compare all');
});

test('a GitHub location is pinned to a commit and checked for changed data files', async ({page}) => {
  const pinned = 'a'.repeat(40), latest = 'b'.repeat(40), location = 'https://github.com/owner/repo/tree/main/data';
  writeFileSync(file, readFileSync(file, 'utf8') + `- name: repo\n  location: ${location}\n  revision: ${pinned}\n  files: 2\n`);
  // No such repository exists, so the check is answered here.
  await page.route('**/api/catalog/check', async route => {
    const check = {kind: 'github', location, pinned, latest, files: 2, bytes: 10,
      revision: pinned, checked: new Date().toISOString()};
    if (!route.request().postDataJSON().name) return route.fulfill({json: check});
    const response = await page.request.get(origin + '/api/catalog?project=catalog');
    const listing = await response.json();
    listing.datasets.find(entry => entry.name === 'repo').check = check;
    await route.fulfill({json: listing});
  });
  await page.goto(origin + '/catalog?project=catalog');
  const row = page.locator('tr[data-name=repo]');
  await expect(row.locator('.kind')).toHaveText('github');
  await expect(row.locator('td[data-label=Location] a')).toHaveText('owner/repo/tree/main/data');
  await expect(row.locator('td[data-label=Location] a')).toHaveAttribute('href', location);
  await expect(row.getByRole('button', {name: 'Open'})).toHaveCount(1);
  await row.getByRole('button', {name: 'Check for updates'}).click();
  await expect(row.locator('.status')).toHaveText('Newer version available');
  await expect(row.locator('td[data-label="Upstream updates"]')).toContainText('Data files changed in commit bbbbbbbbbbbb');
  await expect(row.getByRole('button', {name: 'Pin latest'})).toBeVisible();

  await page.getByRole('button', {name: 'Add dataset'}).click();
  await page.locator('#editor [name=location]').fill(location);
  await page.locator('#check-location').click();
  await expect(page.locator('#check-result')).toHaveText('GitHub commit aaaaaaaaaaaa, data files changed in bbbbbbbbbbbb · 2 data files · 10 B');
  await expect(page.locator('#editor [name=name]')).toHaveValue('data');
  // Only this test answers the checks for this repository. Left in the file, a later "Check all" would ask
  // GitHub about it, and how long that takes depends on the network.
  writeFileSync(file, readFileSync(file, 'utf8').replace(/- name: repo\n( {2}.*\n)*/, ''));
});

test('notes are typed into the table, saved to the file, and kept while other replies redraw the rows', async ({page}) => {
  await page.goto(origin + '/catalog?project=catalog');
  const box = page.getByRole('textbox', {name: 'Notes for examples', exact: true});
  const saved = () => readFileSync(file, 'utf8');
  await box.click();
  await page.keyboard.type('Half the runs are truncated.');
  await expect.poll(saved).toContain('notes: Half the runs are truncated.');
  // The save redraws the rows; the typing goes on in the same place.
  await expect(box).toBeFocused();
  await page.keyboard.type(' Ask first.');
  await expect(box).toHaveValue('Half the runs are truncated. Ask first.');
  // Leaving the box saves at once, and a check that redraws the rows leaves other notes alone.
  await page.locator('#filter').focus();
  await expect.poll(saved).toContain('notes: Half the runs are truncated. Ask first.');
  await page.locator('tr[data-name=examples]').getByRole('button', {name: 'Check for updates'}).click();
  await expect(page.locator('tr[data-name=examples] td[data-label="Upstream updates"] .status')).toHaveText('Up to date');
  await expect(box).toHaveValue('Half the runs are truncated. Ask first.');

  // The edit form does not own notes, so saving it keeps them.
  await page.locator('tr[data-name=examples]').getByRole('button', {name: 'Edit'}).click();
  await page.locator('#editor [name=description]').fill('Synthetic agent runs, noted');
  await page.locator('#editor [name=count]').uncheck();
  await page.locator('#editor').getByRole('button', {name: 'Save'}).click();
  await expect(page.locator('#editor')).toBeHidden();
  expect(saved()).toContain('notes: Half the runs are truncated. Ask first.');

  // Notes are searched by the filter and shown on the dataset's page, where they can be edited too.
  await page.locator('#filter').fill('truncated');
  await expect(page.locator('#count')).toContainText('1 of ');
  await page.locator('#filter').fill('');
  await page.locator('tr[data-name=examples] .name a').click();
  const detail = page.locator('#detail').getByRole('textbox', {name: 'Notes for examples', exact: true});
  await expect(detail).toHaveValue('Half the runs are truncated. Ask first.');
  await detail.fill('Checked by hand.');
  await expect.poll(saved).toContain('notes: Checked by hand.');
  await page.goBack();

  // Notes written to the file elsewhere are not overwritten by an edit that began from older ones.
  await expect(box).toHaveValue('Checked by hand.');
  writeFileSync(file, saved().replace('notes: Checked by hand.', 'notes: Written elsewhere.'));
  await box.click();
  // The text wraps, so End would stop at the end of a line.
  await box.evaluate(area => area.setSelectionRange(area.value.length, area.value.length));
  await page.keyboard.type(' Mine.');
  await expect(page.locator('#status')).toContainText('notes for examples changed');
  expect(saved()).toContain('notes: Written elsewhere.');
  await expect(box).toHaveValue('Checked by hand. Mine.');
  // The refused text waits in its box: leaving the box and saving a form do not send it over the file's notes.
  await page.locator('#filter').focus();
  await page.locator('tr[data-name=examples]').getByRole('button', {name: 'Edit'}).click();
  await page.locator('#editor [name=description]').fill('Synthetic agent runs, noted twice');
  await page.locator('#editor [name=count]').uncheck();
  await page.locator('#editor').getByRole('button', {name: 'Save'}).click();
  await expect(page.locator('#status')).toHaveText('Saved examples.');
  expect(saved()).toContain('notes: Written elsewhere.');
  await expect(box).toHaveValue('Checked by hand. Mine.');
  // The page now knows the file's notes, so editing again saves over them.
  await box.click();
  // The text wraps, so End would stop at the end of a line.
  await box.evaluate(area => area.setSelectionRange(area.value.length, area.value.length));
  await page.keyboard.type(' Kept.');
  await expect.poll(saved).toContain('notes: Checked by hand. Mine. Kept.');

  // Clearing the box drops the field, and the notes survive a reload until then.
  await page.reload();
  await expect(box).toHaveValue('Checked by hand. Mine. Kept.');
  await box.fill('');
  await expect.poll(saved).not.toContain('notes:');
});

test('the Columns menu shows, hides, and orders columns, and headers sort the rows', {tag: '@first-columns'}, async ({page}) => {
  // A field Loupe does not know is offered as a column.
  writeFileSync(file, readFileSync(file, 'utf8').replace('- name: hand-added\n', '- name: hand-added\n  license: CC-BY\n'));
  await page.goto(origin + '/catalog?project=catalog');
  const heads = page.locator('#head th');
  await expect(heads).toHaveText(['Dataset', 'Examples', 'Labels', 'Messages', 'Tokens', 'Tool calls', 'Upstream updates', 'Actions']);
  const menu = page.locator('#column-list');
  await page.locator('#columns summary').click();
  // A short header keeps its column's full name, which is also what the menu lists.
  await expect(page.getByRole('button', {name: 'Messages per conversation', exact: true})).toHaveText('Messages');
  await menu.getByRole('checkbox', {name: 'Labels', exact: true}).uncheck();
  await expect(menu.getByRole('checkbox', {name: 'Labels', exact: true})).toBeFocused();
  await menu.getByRole('checkbox', {name: 'Size', exact: true}).check();
  await menu.getByRole('checkbox', {name: 'license', exact: true}).check();
  await expect(heads).toHaveText(['Dataset', 'Examples', 'Messages', 'Tokens', 'Tool calls', 'Upstream updates', 'Size', 'license', 'Actions']);
  await expect(page.locator('tr[data-name=hand-added] td[data-label=license]')).toHaveText('CC-BY');
  await expect(page.locator('tr[data-name=examples] td[data-label=license]')).toHaveText('—');
  await expect(page.locator('tr[data-name=examples] td[data-label=Size]')).toHaveText(/\d+(\.\d)? KB/);

  // A shown column moves past its neighbors, and the menu stays open and focused while it does.
  const up = menu.getByRole('button', {name: 'Move Size up'});
  await up.click();
  await expect(up).toBeFocused();
  await expect(heads).toHaveText(['Dataset', 'Examples', 'Messages', 'Tokens', 'Tool calls', 'Size', 'Upstream updates', 'license', 'Actions']);
  for (let i = 0; i < 4; i++) await up.click();
  await expect(heads).toHaveText(['Dataset', 'Size', 'Examples', 'Messages', 'Tokens', 'Tool calls', 'Upstream updates', 'license', 'Actions']);
  await expect(up).toBeDisabled();
  await expect(menu.getByRole('button', {name: 'Move Size down'})).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  // A header sorts ascending, then descending, then not at all; datasets without a value stay last.
  const names = () => page.locator('#rows tr').evaluateAll(rows => rows.map(row => row.dataset.name));
  const catalogOrder = await names();
  const byName = [...catalogOrder].sort((a, b) => a.localeCompare(b, undefined, {numeric: true, sensitivity: 'base'}));
  expect(byName).not.toEqual(catalogOrder);
  await page.getByRole('button', {name: 'Dataset', exact: true}).click();
  await expect(heads.first()).toHaveAttribute('aria-sort', 'ascending');
  expect(await names()).toEqual(byName);
  await page.getByRole('button', {name: 'Dataset', exact: true}).click();
  await expect(heads.first()).toHaveAttribute('aria-sort', 'descending');
  expect(await names()).toEqual([...byName].reverse());
  await page.getByRole('button', {name: 'Dataset', exact: true}).click();
  await expect(page.locator('#head th[aria-sort]')).toHaveCount(0);
  expect(await names()).toEqual(catalogOrder);
  for (const direction of ['ascending', 'descending']) {
    await page.getByRole('button', {name: 'Size', exact: true}).click();
    await expect(heads.nth(1)).toHaveAttribute('aria-sort', direction);
    const sorted = await names();
    expect(sorted.indexOf('examples')).toBeLessThan(sorted.indexOf('wandb-run'));
  }

  // The columns and the sort are remembered in this browser, and reset together.
  await page.reload();
  await expect(heads).toHaveText(['Dataset', 'Size ↓', 'Examples', 'Messages', 'Tokens', 'Tool calls', 'Upstream updates', 'license', 'Actions']);
  await page.locator('#columns summary').click();
  await page.getByRole('button', {name: 'Reset to default'}).click();
  await expect(heads).toHaveText(['Dataset', 'Examples', 'Labels', 'Messages', 'Tokens', 'Tool calls', 'Upstream updates', 'Actions']);
  expect(await names()).toEqual(catalogOrder);
  // Clicking outside the menu closes it.
  await page.locator('h1').click({position: {x: 2, y: 2}});
  await expect(menu).toBeHidden();
});

test('dragging a header or a Columns menu row moves its column', {tag: '@first-columns'}, async ({page}) => {
  await page.goto(origin + '/catalog?project=catalog');
  const heads = page.locator('#head th');
  await expect(heads).toHaveText(['Dataset', 'Examples', 'Labels', 'Messages', 'Tokens', 'Tool calls', 'Upstream updates', 'Actions']);
  const drag = async (from, to, offset = 0) => {
    const a = await from.boundingBox(), b = await to.boundingBox();
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(a.x + a.width / 2 - 10, a.y + a.height / 2 + (offset ? 10 : 0));
    await page.mouse.move(b.x + (offset ? b.width / 2 : 4), b.y + (offset ? 4 : b.height / 2), {steps: 5});
    await page.mouse.up();
  };

  // A header dropped on the left half of another lands before it, and the drop does not sort.
  await drag(heads.filter({hasText: 'Upstream updates'}), heads.filter({hasText: 'Labels'}));
  await expect(heads).toHaveText(['Dataset', 'Examples', 'Upstream updates', 'Labels', 'Messages', 'Tokens', 'Tool calls', 'Actions']);
  await expect(page.locator('#head th[aria-sort]')).toHaveCount(0);
  await expect(page.locator('#head .drop-before, #head .drop-after, #head .dragging')).toHaveCount(0);
  // A click that barely moves still sorts.
  await page.getByRole('button', {name: 'Messages per conversation', exact: true}).click();
  await expect(heads.nth(4)).toHaveAttribute('aria-sort', 'ascending');

  // A row of the Columns menu dropped on the top half of another lands above it, and its checkbox stays checked.
  await page.locator('#columns summary').click();
  const menu = page.locator('#column-list');
  const row = name => menu.locator('.column[data-drag]').filter({has: page.getByRole('checkbox', {name, exact: true})});
  await drag(row('Tool calls per conversation'), row('Examples'), 1);
  await expect(heads).toHaveText(['Dataset', 'Tool calls', 'Examples', 'Upstream updates', 'Labels', 'Messages ↑', 'Tokens', 'Actions']);
  await expect(menu.getByRole('checkbox', {name: 'Tool calls per conversation', exact: true})).toBeChecked();
  await expect(menu).toBeVisible();
  // A touch on a row's label drags it rather than scrolling, since phones only have the menu to drag in.
  expect(await row('Examples').locator('label').evaluate(label => getComputedStyle(label).touchAction)).toBe('none');

  // The order is remembered.
  await page.reload();
  await expect(heads).toHaveText(['Dataset', 'Tool calls', 'Examples', 'Upstream updates', 'Labels', 'Messages ↑', 'Tokens', 'Actions']);
});

test('notes kept as a list are shown as they are, and notes on their way to the file follow a rename', async ({page}) => {
  // A catalog that used notes for a list before Loupe had the column still opens.
  writeFileSync(file, readFileSync(file, 'utf8').replace('- name: hand-added\n', '- name: hand-added\n  notes:\n  - truncated\n  - ask the owner\n'));
  await page.goto(origin + '/catalog?project=catalog');
  const listed = page.locator('tr[data-name=hand-added] td[data-label=Notes]');
  await expect(listed).toHaveText('["truncated","ask the owner"]');
  await expect(listed.locator('textarea')).toHaveCount(0);
  await page.locator('#filter').fill('late');
  await expect(page.locator('tr[data-name=late]')).toBeVisible();
  await page.locator('#filter').fill('');

  // Leaving the box starts a save; a rename made before it answers waits for it.
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/api/catalog/note', async route => { await held; await route.continue(); });
  const sent = page.waitForRequest('**/api/catalog/note');
  await page.getByRole('textbox', {name: 'Notes for late', exact: true}).fill('Typed just before the rename.');
  await page.locator('tr[data-name=late]').getByRole('button', {name: 'Edit'}).click();
  await sent;
  await page.locator('#editor [name=name]').fill('later');
  await page.locator('#editor').getByRole('button', {name: 'Save'}).click();
  await expect(page.locator('#save')).toBeDisabled();
  expect(readFileSync(file, 'utf8')).toContain('name: late\n');
  release();
  await expect(page.locator('#editor')).toBeHidden();
  await expect(page.getByRole('textbox', {name: 'Notes for later', exact: true})).toHaveValue('Typed just before the rename.');
  await expect(page.locator('#status')).toHaveText('Saved later.');
  expect(readFileSync(file, 'utf8')).toMatch(/name: later\n( {2}.*\n)*? {2}notes: Typed just before the rename\./);
  await page.unroute('**/api/catalog/note');

  // A rename made in another tab: the save under the old name fails, and the notes follow the dataset to its new name.
  writeFileSync(file, readFileSync(file, 'utf8').replace('name: later\n', 'name: latest\n'));
  await page.getByRole('textbox', {name: 'Notes for later', exact: true}).fill('Typed after another tab renamed it.');
  await expect(page.locator('#status')).toHaveText('later is now named latest; the notes typed for it moved with it.');
  await expect(page.getByRole('textbox', {name: 'Notes for latest', exact: true})).toHaveValue('Typed after another tab renamed it.');
  await expect.poll(() => readFileSync(file, 'utf8')).toMatch(/name: latest\n( {2}.*\n)*? {2}notes: Typed after another tab renamed it\./);

  // A dataset deleted in another tab has nowhere for its notes to go, so the text is shown instead of lost.
  writeFileSync(file, readFileSync(file, 'utf8').replace(/- name: latest\n( {2}.*\n)*/, ''));
  await page.getByRole('textbox', {name: 'Notes for latest', exact: true}).fill('Typed after another tab deleted it.');
  await expect(page.locator('#status')).toHaveText('The notes typed for latest could not be saved. They are at the top of the page.');
  await expect(page.locator('tr[data-name=latest]')).toHaveCount(0);
  const lost = page.locator('#lost .lost');
  await expect(lost.locator('pre')).toHaveText('Typed after another tab deleted it.');

  // Two datasets at one location: when one is deleted and the other renamed, nothing says whose notes these were,
  // so they are not saved to the renamed one.
  const twins = ['a', 'b'].map(twin => `- name: twin-${twin}\n  location: https://example.com/twins\n`).join('');
  writeFileSync(file, readFileSync(file, 'utf8') + twins);
  await page.reload();
  await expect(page.locator('tr[data-name=twin-a]')).toBeVisible();
  writeFileSync(file, readFileSync(file, 'utf8').replace(twins, '- name: twin-c\n  location: https://example.com/twins\n'));
  await page.getByRole('textbox', {name: 'Notes for twin-a', exact: true}).fill('Typed for the first twin.');
  await expect(lost.locator('pre')).toHaveText('Typed for the first twin.');
  await expect(page.getByRole('textbox', {name: 'Notes for twin-c', exact: true})).toHaveValue('');
  // The text outlasts the status bar's next message, until it is dismissed. By now the shared catalog holds every
  // earlier test's datasets, and checking them all on the server takes longer than an expectation waits, so each
  // check is answered here with the catalog as it is.
  const listing = await (await page.request.get(origin + '/api/catalog?project=catalog')).json();
  await page.route('**/api/catalog/check', route => route.fulfill({json: listing}));
  await page.getByRole('button', {name: 'Check all for updates'}).click();
  await expect(page.locator('#status')).toContainText('Checked.');
  await page.unroute('**/api/catalog/check');
  await expect(lost.locator('pre')).toHaveText('Typed for the first twin.');
  expect(readFileSync(file, 'utf8')).not.toContain('Typed for the first twin.');
  await lost.getByRole('button', {name: 'Dismiss'}).click();
  await expect(lost).toHaveCount(0);

  // Another tab renames the dataset and gives its old name to an unrelated one: the notes go to the dataset
  // they were typed for, not to the one that now has its name.
  const twin = '- name: twin-c\n  location: https://example.com/twins\n';
  expect(readFileSync(file, 'utf8')).toContain(twin);
  writeFileSync(file, readFileSync(file, 'utf8').replace(twin, twin.replace('twin-c', 'twin-d') + '- name: twin-c\n  location: https://example.com/unrelated\n'));
  await page.getByRole('textbox', {name: 'Notes for twin-c', exact: true}).fill('Typed before the name was reused.');
  await expect(page.locator('#status')).toHaveText('twin-c is now named twin-d; the notes typed for it moved with it.');
  await expect(page.getByRole('textbox', {name: 'Notes for twin-d', exact: true})).toHaveValue('Typed before the name was reused.');
  await expect(page.getByRole('textbox', {name: 'Notes for twin-c', exact: true})).toHaveValue('');
  await expect.poll(() => readFileSync(file, 'utf8')).toContain('- name: twin-d\n  location: https://example.com/twins\n  notes: Typed before the name was reused.\n- name: twin-c\n  location: https://example.com/unrelated\n');

  // Another tab replaces the notes with a list, which has no box to type in: the typed text goes to the top of the page.
  writeFileSync(file, readFileSync(file, 'utf8').replace('  notes: Typed before the name was reused.\n', '  notes:\n  - a list now\n'));
  await page.getByRole('textbox', {name: 'Notes for twin-d', exact: true}).fill('Typed after the notes became a list.');
  await expect(lost.locator('pre')).toHaveText('Typed after the notes became a list.');
  await expect(lost).toContainText('Its notes in the catalog catalog are no longer text.');
  await expect(page.locator('tr[data-name=twin-d] td[data-label=Notes]')).toHaveText('["a list now"]');
});

test('a form save that waits on notes is dropped when the page switches projects first', async ({page}) => {
  await page.goto(origin + '/catalog?project=catalog');
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/api/catalog/note', async route => { await held; await route.continue(); });
  const saves = [];
  page.on('request', request => { if (request.url().endsWith('/api/catalog/save')) saves.push(request.postDataJSON()); });
  const noted = page.waitForRequest('**/api/catalog/note');
  await page.getByRole('textbox', {name: 'Notes for examples', exact: true}).fill('Typed before switching projects.');
  await page.locator('tr[data-name=examples]').getByRole('button', {name: 'Edit'}).click();
  await noted;
  // The save waits for the notes; meanwhile the form is cancelled and the page moves to another project.
  await page.locator('#editor [name=count]').uncheck();
  await page.locator('#editor').getByRole('button', {name: 'Save'}).click();
  await page.locator('#cancel').click();
  await page.locator('#project').selectOption('second-project');
  const answered = page.waitForResponse('**/api/catalog/note');
  release();
  await answered;
  // The notes reach the project they were typed in, and the form is saved to neither project.
  await expect.poll(() => readFileSync(file, 'utf8')).toContain('notes: Typed before switching projects.');
  await page.waitForTimeout(300);
  expect(saves).toEqual([]);
  await expect(page.locator('#project')).toHaveValue('second-project');
});


test('update checks survive reloads, leave pins unchanged, and are scoped to the catalog and pin', async ({page}) => {
  const entry = {name: 'cached', location: 'hf://datasets/example/data', revision: 'a'.repeat(40), kind: 'hf'};
  let path = '/catalog-one/datasets.yaml';
  await page.route('**/api/catalog?*', route => route.fulfill({json: {
    project: 'cache-test', path, version: 'test', changed: 1, datasets: [entry], projects: [{project: 'cache-test', path}],
  }}));
  let fail = false;
  const listing = check => ({project: 'cache-test', path, version: 'test', changed: Date.now(), datasets: [{...entry, check}], projects: [{project: 'cache-test', path}]});
  await page.route('**/api/catalog/check', route => route.fulfill(fail
    ? {status: 500, json: {error: 'Source unavailable'}}
    : {json: listing({pinned: entry.revision, latest: 'b'.repeat(40), location: entry.location, revision: entry.revision, checked: new Date().toISOString()})}));
  await page.goto(origin + '/catalog?project=cache-test');
  const row = page.locator('tr[data-name=cached]');
  const status = row.locator('td[data-label="Upstream updates"]');
  await expect(status).toHaveText('Updates not checked');
  await row.getByRole('button', {name: 'Check for updates'}).click();
  await expect(status).toContainText('Newer version available');
  const checked = await status.locator('time').getAttribute('datetime');
  await page.reload();
  await expect(status).toContainText('Newer version available');
  await expect(status.locator('time')).toHaveAttribute('datetime', checked);
  await expect(row.locator('td[data-label="Pinned version"]')).toContainText('aaaaaaaaaaaa');

  // A failed attempt does not replace the last successful observation.
  fail = true;
  await row.getByRole('button', {name: 'Check for updates'}).click();
  await expect(status).toContainText('Update check failed');
  await page.reload();
  await expect(status.locator('time')).toHaveAttribute('datetime', checked);

  entry.revision = 'c'.repeat(40);
  await page.reload();
  await expect(status).toContainText('Updates not checked');
  entry.revision = 'a'.repeat(40);
  path = '/catalog-two/datasets.yaml';
  await page.reload();
  await expect(status).toContainText('Updates not checked');
  path = '/catalog-one/datasets.yaml';
  entry.location = 'hf://datasets/example/other';
  await page.reload();
  await expect(status).toContainText('Updates not checked');
});

test('update checking still works when browser storage is unavailable', async ({page}) => {
  await page.addInitScript(() => {
    Storage.prototype.getItem = Storage.prototype.setItem = () => { throw new Error('Storage unavailable'); };
  });
  await page.route('**/api/catalog?*', route => route.fulfill({json: {
    project: 'storage-test', path: '/storage-test.yaml', version: 'test', changed: 1,
    datasets: [{name: 'cached', location: 'hf://datasets/example/data', revision: 'abc', kind: 'hf'}],
    projects: [{project: 'storage-test', path: '/storage-test.yaml'}],
  }}));
  await page.route('**/api/catalog/check', route => route.fulfill({json: {project: 'storage-test', path: '/storage-test.yaml', version: 'test', changed: 2, projects: [{project: 'storage-test', path: '/storage-test.yaml'}], datasets: [{name: 'cached', location: 'hf://datasets/example/data', revision: 'abc', kind: 'hf', check: {pinned: 'abc', latest: 'abc', location: 'hf://datasets/example/data', revision: 'abc', checked: new Date().toISOString()}}]}}));
  await page.goto(origin + '/catalog?project=storage-test');
  const row = page.locator('tr[data-name=cached]');
  await row.getByRole('button', {name: 'Check for updates'}).click();
  await expect(row.locator('.status')).toHaveText('Up to date');
  await expect(row.locator('time')).toBeVisible();
});


test('row checks and Check all share one observation and show separated status details', async ({page}) => {
  const entry = {name: 'shared', kind: 'hf', location: 'hf://datasets/example/shared', revision: 'a'.repeat(40)};
  const path = '/shared/datasets.yaml';
  const listing = check => ({project: 'shared', path, version: 'test', changed: check ? 2 : 1,
    datasets: [{...entry, ...(check ? {check} : {})}], projects: [{project: 'shared', path}]});
  await page.route('**/api/catalog?*', route => route.fulfill({json: listing()}));
  let release, calls = 0;
  const held = new Promise(resolve => { release = resolve; });
  const check = {location: entry.location, revision: entry.revision, pinned: entry.revision,
    latest: 'b'.repeat(40), checked: '2026-11-10T07:00:00Z'};
  await page.route('**/api/catalog/check', async route => { calls++; await held; await route.fulfill({json: listing(check)}); });
  await page.goto(origin + '/catalog?project=shared');
  const row = page.locator('tr[data-name=shared]');
  const sent = page.waitForRequest('**/api/catalog/check');
  await row.getByRole('button', {name: 'Check for updates'}).click();
  await sent;
  await page.locator('#check-all').click();
  await expect(page.locator('#check-all')).toBeDisabled();
  release();
  await expect(page.locator('#status')).toContainText('Checked. 1 changed or unpinned.');
  expect(calls).toBe(1);
  const cell = row.locator('td[data-label="Upstream updates"]');
  await expect(cell.locator('.status')).toHaveText('Newer version available');
  await expect(cell.locator('div.sub')).toHaveCount(2);
  const tops = await cell.locator('.status, div.sub').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top));
  expect(tops[1]).toBeGreaterThan(tops[0]);
  expect(tops[2]).toBeGreaterThan(tops[1]);
  await page.reload();
  await expect(cell.locator('time')).toHaveAttribute('datetime', check.checked);
  await row.locator('[data-dataset=shared]').click();
  await expect(page.locator('#detail time')).toHaveAttribute('datetime', check.checked);
  await expect(page.locator('#detail .status')).toHaveText('Newer version available');
});

test('checks after switching away and back use a fresh view and retain the newest observation', async ({page}) => {
  const entry = {name: 'shared', kind: 'hf', location: 'hf://datasets/example/shared', revision: 'a'};
  const projects = ['view-a', 'view-b'].map(project => ({project, path: '/' + project + '/datasets.yaml'}));
  const listing = (project, check) => ({project, path: '/' + project + '/datasets.yaml', projects,
    version: 'test', changed: check ? Date.parse(check.checked) : 1,
    datasets: project === 'view-a' ? [{...entry, ...(check ? {check} : {})}] : []});
  await page.route('**/api/catalog?*', route => route.fulfill({json: listing(new URL(route.request().url()).searchParams.get('project'))}));
  const pending = [];
  await page.route('**/api/catalog/check', route => { pending.push(route); });
  await page.goto(origin + '/catalog?project=view-a');
  const row = page.locator('tr[data-name=shared]');
  await row.getByRole('button', {name: 'Check for updates'}).click();
  await expect.poll(() => pending.length).toBe(1);
  await page.locator('#project').selectOption('view-b');
  await expect(page.locator('#path')).toContainText('/view-b/');
  await page.locator('#project').selectOption('view-a');
  await expect(row).toBeVisible();
  await page.locator('#check-all').click();
  await expect.poll(() => pending.length).toBe(2);
  const newer = {location: entry.location, revision: 'a', pinned: 'a', latest: 'b', checked: '2026-11-10T09:00:00Z'};
  await pending[1].fulfill({json: listing('view-a', newer)});
  await expect(page.locator('#status')).toHaveText('Checked. 1 changed or unpinned.');
  await expect(row.locator('.status')).toHaveText('Newer version available');
  await expect(row.locator('time')).toHaveAttribute('datetime', newer.checked);
  // The earlier view finishes last. It may neither repaint this view nor downgrade its cache.
  await pending[0].fulfill({json: listing('view-a', {...newer, latest: 'a', checked: '2026-11-10T08:00:00Z'})});
  await expect(row.locator('.status')).toHaveText('Newer version available');
  await page.reload();
  await expect(row.locator('.status')).toHaveText('Newer version available');
  await expect(row.locator('time')).toHaveAttribute('datetime', newer.checked);
});

test('the table starts with one short row for each dataset, with marks that compare their counts', {tag: '@first-columns'}, async ({page}) => {
  const spread = ([min, max, mean]) => ({min, max, mean});
  const stats = (examples, labels, messages, tokens) => ({revision: 'a', examples, labels, messages: spread(messages),
    tokens: {...spread(tokens), total: examples * tokens[2], tokenizer: 'o200k_base'}, tool_calls: 0});
  const entry = (name, fields) => ({name, kind: 'hf', location: 'hf://datasets/example/' + name, revision: 'a', ...fields});
  const long = stats(10000, {scheming: 9000, benign: 1000}, [10, 1000, 100], [1000, 100000, 20000]);
  const description = 'A description long enough to need several lines in a narrow column, which the table cuts to one. '.repeat(3).trim();
  const datasets = [
    entry('short', {description, stats: {...stats(100, {0: 50, 1: 50}, [1, 1, 1], [100, 400, 200]), positive_label: '0'}}),
    entry('long', {stats: long}),
    entry('long-copy', {stats: long}),
    entry('honest', {revision: 'b', stats: stats(20, {benign: 20}, [2, 2, 2], [50, 60, 55])}),
    entry('uncounted', {}),
  ];
  const path = '/compact/datasets.yaml';
  await page.route('**/api/catalog?*', route => route.fulfill({json: {
    project: 'compact', path, version: 'test', changed: 1, datasets, projects: [{project: 'compact', path}]}}));
  await page.goto(origin + '/catalog?project=compact');
  const row = name => page.locator(`tr[data-name=${name}]`);
  const cell = (name, label) => row(name).locator(`td[data-label="${label}"]`);
  await expect(page.locator('#head th')).toHaveText(['Dataset', 'Examples', 'Labels', 'Messages', 'Tokens', 'Tool calls', 'Upstream updates', 'Actions']);

  // A long description takes one line, and the row's buttons fit beside its columns.
  await expect(row('short').locator('.description')).toHaveAttribute('title', description);
  expect((await row('short').boundingBox()).height).toBeLessThan(70);
  await expect(row('short').getByRole('button', {name: 'Check for updates'})).toHaveText('Check');
  await expect(row('short').getByRole('button', {name: 'Edit'})).toBeVisible();
  await expect(row('short').getByRole('button', {name: 'Delete'})).toBeVisible();

  // The bars of a column share one axis, so the largest dataset fills its track.
  await expect(cell('short', 'Examples')).toHaveText('100');
  await expect(cell('long', 'Examples').locator('.fill')).toHaveAttribute('style', 'width:100.0%');
  await expect(cell('short', 'Examples').locator('.fill')).toHaveAttribute('style', 'width:50.1%');
  await expect(cell('uncounted', 'Examples')).toHaveText('Not counted');
  await expect(cell('uncounted', 'Labels')).toHaveText('—');

  // A mean is marked on the range from the least to the most, on the axis the column shares.
  await expect(cell('short', 'Messages per conversation').locator('.mean')).toHaveAttribute('style', 'left:0.0%');
  await expect(cell('long', 'Messages per conversation').locator('.span')).toHaveAttribute('style', 'left:27.4%;width:72.6%');
  await expect(cell('long', 'Messages per conversation').locator('.track')).toHaveAttribute('aria-label', 'Range 10–1,000');
  await cell('long', 'Tokens per conversation').locator('.measure').hover();
  await expect(page.locator('#tip')).toHaveText('1K–100K, avg 20K tokens per conversation');
  // Stats counted at another version are marked.
  await expect(cell('honest', 'Examples').locator('.stale')).toHaveText('20');
  await cell('honest', 'Examples').locator('.measure').hover();
  await expect(page.locator('#tip')).toContainText('Counted at another version');

  // The positive label of a pair is drawn last, whatever order the counts came in: the declared one, or else the second
  // in sorted order. A lone label that was not declared positive is not accented.
  await expect(cell('short', 'Labels').locator('.ends span')).toHaveText(['1 50%', '0 50%']);
  await expect(cell('short', 'Labels').locator('.split i').last()).toHaveAttribute('style', /var\(--accent\)/);
  await expect(cell('long', 'Labels').locator('.ends span')).toHaveText(['benign 10%', 'scheming 90%']);
  const [minority, majority] = await cell('long', 'Labels').locator('.split i').evaluateAll(parts =>
    parts.map(part => part.getBoundingClientRect().toJSON()));
  expect(minority.height).toBeGreaterThan(0);
  expect(majority.width / minority.width).toBeCloseTo(9, 1);
  await expect(cell('long', 'Labels').locator('.split i').last()).toHaveAttribute('style', /var\(--accent\)/);
  await expect(cell('honest', 'Labels').locator('.split i')).toHaveCount(1);
  await expect(cell('honest', 'Labels').locator('.split i')).not.toHaveAttribute('style', /var\(--accent\)/);
  // Labels sorts by the largest label's share.
  const names = () => page.locator('#rows tr').evaluateAll(rows => rows.map(found => found.dataset.name));
  await page.getByRole('button', {name: 'Labels', exact: true}).click();
  expect(await names()).toEqual(['short', 'long', 'long-copy', 'honest', 'uncounted']);
  await page.getByRole('button', {name: 'Labels', exact: true}).click();
  expect(await names()).toEqual(['honest', 'long', 'long-copy', 'short', 'uncounted']);

  // Datasets whose counts all match name each other.
  await expect(row('long').locator('.twin')).toHaveText('same counts as long-copy');
  await expect(row('short').locator('.twin')).toHaveCount(0);
  await row('long').locator('.twin button').click();
  await expect(row('long-copy')).toHaveClass(/focus/);

  // An unchecked row says only that, and the dataset's page keeps the note.
  await expect(cell('short', 'Upstream updates')).toHaveText('Updates not checked');
  await row('short').locator('[data-dataset=short]').click();
  await expect(page.locator('#detail')).toContainText('Your pinned version is ready to use.');
});

test('rows group under a column, and a click on a field value filters by it', {tag: '@first-columns'}, async ({page}) => {
  const entry = (name, fields) => ({name, kind: 'hf', location: 'hf://datasets/example/' + name, revision: 'a', ...fields});
  const datasets = [
    entry('alpha', {role: 'test', tags: ['bash', 'long']}),
    entry('beta', {role: 'validation'}),
    entry('gamma', {role: 'test', stats: {revision: 'a', examples: 5}}),
    {name: 'delta', kind: 'link', location: 'https://example.com/delta'},
    entry('epsilon', {role: 'held out'}),
  ];
  const path = '/grouped/datasets.yaml';
  await page.route('**/api/catalog?*', route => route.fulfill({json: {
    project: 'grouped', path, version: 'test', changed: 1, datasets, projects: [{project: 'grouped', path}]}}));
  await page.goto(origin + '/catalog?project=grouped');
  const names = () => page.locator('#rows tr[data-name]').evaluateAll(rows => rows.map(row => row.dataset.name));
  const group = page.locator('#group'), filter = page.locator('#filter'), count = page.locator('#count');
  await expect(group.locator('option')).toHaveText(['Nothing', 'Source', 'Split', 'Built in', 'role', 'tags']);
  await expect(page.locator('#rows tr.group')).toHaveCount(0);

  // Each value gets a heading that counts its datasets and adds up their examples; datasets without a value come last.
  await group.selectOption({label: 'role'});
  await expect(page.locator('#rows tr.group')).toHaveText(['held out 1 dataset · 1 not counted', 'test 2 datasets · 5 examples · 1 not counted',
    'validation 1 dataset · 1 not counted', 'No role 1 dataset']);
  expect(await names()).toEqual(['epsilon', 'alpha', 'gamma', 'beta', 'delta']);
  // A sort orders the rows inside each group, and the grouping is remembered.
  await page.getByRole('button', {name: 'Dataset', exact: true}).click();
  await page.getByRole('button', {name: 'Dataset', exact: true}).click();
  expect(await names()).toEqual(['epsilon', 'gamma', 'alpha', 'beta', 'delta']);
  await page.reload();
  await expect(group).toHaveValue('field:role');
  expect(await names()).toEqual(['epsilon', 'gamma', 'alpha', 'beta', 'delta']);

  // A field's values are tags. A click on one keeps only the datasets that share it, and a second click brings the rest back.
  await page.locator('#columns summary').click();
  await page.locator('#column-list').getByRole('checkbox', {name: 'role', exact: true}).check();
  await page.locator('#column-list').getByRole('checkbox', {name: 'tags', exact: true}).check();
  await page.keyboard.press('Escape');
  const tag = (name, text) => page.locator(`tr[data-name=${name}]`).getByRole('button', {name: text, exact: true});
  await expect(page.locator('tr[data-name=alpha] td[data-label=tags] button')).toHaveText(['bash', 'long']);
  await expect(page.locator('tr[data-name=delta] td[data-label=role]')).toHaveText('—');
  await tag('alpha', 'test').click();
  await expect(filter).toHaveValue('role:test');
  await expect(count).toHaveText('2 of 5 datasets');
  await expect(page.locator('#rows tr.group')).toHaveText(['test 2 datasets · 5 examples · 1 not counted']);
  await expect(tag('alpha', 'test')).toBeFocused();
  await expect(tag('gamma', 'test')).toHaveAttribute('aria-pressed', 'true');
  // Terms narrow the list together, and one for a list matches any of its values.
  await tag('alpha', 'long').click();
  await expect(filter).toHaveValue('role:test tags:long');
  expect(await names()).toEqual(['alpha']);
  await tag('alpha', 'test').click();
  await tag('alpha', 'long').click();
  await expect(filter).toHaveValue('');
  await expect(count).toHaveText('5 datasets');
  // A value with a space is quoted, and a term can be typed.
  await tag('epsilon', 'held out').click();
  await expect(filter).toHaveValue('role:"held out"');
  expect(await names()).toEqual(['epsilon']);
  await filter.fill('ROLE:Validation');
  expect(await names()).toEqual(['beta']);
  // Other text is searched as before, in these fields too, and a colon in it is no term unless a field has that name.
  await filter.fill('valid');
  expect(await names()).toEqual(['beta']);
  await filter.fill('hf://datasets/example/g role:test');
  expect(await names()).toEqual(['gamma']);

  // Reset to default removes the grouping with the other choices.
  await filter.fill('');
  await page.locator('#columns summary').click();
  await page.getByRole('button', {name: 'Reset to default'}).click();
  await expect(group).toHaveValue('');
  await expect(page.locator('#rows tr.group')).toHaveCount(0);
  expect(await names()).toEqual(['alpha', 'beta', 'gamma', 'delta', 'epsilon']);
});

test('column widths persist and headers open the column editor', {tag: '@first-columns'}, async ({page}) => {
  await page.goto('http://127.0.0.1:8799/catalog?project=catalog');
  await page.getByRole('button', {name: 'Add dataset'}).click();
  await page.locator('#editor [name=location]').fill('https://example.com/column-controls');
  await page.locator('#editor [name=name]').fill('column-controls');
  await page.locator('#editor [name=count]').uncheck();
  await page.locator('#editor').getByRole('button', {name: 'Save'}).click();
  await expect(page.locator('#editor')).toBeHidden();
  await expect(page.locator('tr[data-name=column-controls]')).toBeVisible();
  const header = page.locator('#head th').first();
  const handle = page.getByRole('separator', {name: 'Resize Dataset', exact: true});
  await expect(header).toBeVisible();
  const before = await header.boundingBox();
  const grip = await handle.boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 + 90, grip.y + grip.height / 2);
  await page.mouse.up();
  await expect.poll(async () => (await header.boundingBox()).width).toBeCloseTo(before.width + 90, 0);
  await expect(page.locator('#head th[aria-sort]')).toHaveCount(0);
  const resized = (await header.boundingBox()).width;
  await page.reload();
  await expect.poll(async () => (await header.boundingBox()).width).toBeCloseTo(resized, 0);
  await handle.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(handle).toBeFocused();
  await expect.poll(async () => (await header.boundingBox()).width).toBeCloseTo(resized - 16, 0);
  await header.click({button: 'right'});
  const menu = page.locator('#column-list');
  await expect(menu).toBeVisible();
  await menu.getByRole('checkbox', {name: 'Labels', exact: true}).uncheck();
  await expect(page.locator('#head')).not.toContainText('Labels');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await header.click({button: 'right'});
  await menu.getByRole('button', {name: 'Reset to default'}).click();
  await expect(page.locator('#table')).not.toHaveClass(/sized/);
  await expect(page.locator('#head')).toContainText('Labels');
  await page.locator('#count').click();
  await expect(menu).toBeHidden();
  await page.setViewportSize({width: 600, height: 900});
  await expect(page.locator('#head')).toBeHidden();
  await expect(page.locator('#rows')).toBeVisible();
});

async function openResizeFixture(page) {
  await page.route('**/api/catalog?*', route => route.fulfill({json: {
    project: 'resize-test', path: '/resize-test.yaml', version: 'test', changed: 1,
    datasets: [{name: 'resize-fixture', location: 'https://example.com/resize', kind: 'link'}],
    projects: [{project: 'resize-test', path: '/resize-test.yaml'}],
  }}));
  await page.goto(origin + '/catalog?project=resize-test');
  await expect(page.locator('tr[data-name=resize-fixture]')).toBeVisible();
}

test('a long, wide catalog scrolls inside the window under a header row that stays in place', {tag: '@first-columns'}, async ({page}) => {
  await page.addInitScript(() => {
    localStorage.setItem('loupe-catalog-columns', JSON.stringify({widths: {name: 2000}}));
  });
  await page.route('**/api/catalog?*', route => route.fulfill({json: {
    project: 'scroll-test', path: '/scroll-test.yaml', version: 'test', changed: 1,
    datasets: Array.from({length: 80}, (_, index) => ({name: 'scroll-' + index, location: 'https://example.com/' + index, kind: 'link'})),
    projects: [{project: 'scroll-test', path: '/scroll-test.yaml'}],
  }}));
  await page.goto(origin + '/catalog?project=scroll-test');
  await expect(page.locator('tr[data-name=scroll-79]')).toBeAttached();
  const measure = () => page.evaluate(() => {
    const scroll = document.getElementById('table-scroll'), box = scroll.getBoundingClientRect();
    return {
      pageScrolls: document.documentElement.scrollHeight > innerHeight,
      bottom: box.bottom, window: innerHeight, height: scroll.clientHeight,
      down: scroll.scrollHeight - scroll.clientHeight, across: scroll.scrollWidth - scroll.clientWidth,
      // The header row's distance from the top of the table's box, which is within the width of the table's border.
      head: Math.abs(document.querySelector('#head th').getBoundingClientRect().top - box.top),
    };
  });
  // The table's own box ends inside the window, so its horizontal scroll bar is in reach without scrolling the page.
  const top = await measure();
  expect(top.pageScrolls).toBe(false);
  expect(top.bottom).toBeLessThanOrEqual(top.window);
  expect(top.down).toBeGreaterThan(0);
  expect(top.across).toBeGreaterThan(0);
  expect(top.head).toBeLessThan(2);
  await page.locator('#table-scroll').evaluate(element => element.scrollTo(element.scrollWidth, element.scrollHeight));
  await expect(page.locator('tr[data-name=scroll-79]')).toBeInViewport();
  expect((await measure()).head).toBeLessThan(2);

  // A dataset's page is longer than the window and scrolls as a page does.
  await page.locator('tr[data-name=scroll-79] .name a').click();
  await expect(page.locator('#detail')).toBeVisible();
  expect(await page.evaluate(() => getComputedStyle(document.body).display)).toBe('block');
  await page.goBack();
  // Back in the list, the table is where it was left.
  await expect(page.locator('tr[data-name=scroll-79]')).toBeInViewport();

  // A printout lays every row out on the page, since it would hold only the rows a scrolling box shows.
  await page.emulateMedia({media: 'print'});
  expect(await page.evaluate(() => getComputedStyle(document.body).display)).toBe('block');
  expect((await measure()).down).toBe(0);
  await page.emulateMedia({media: 'screen'});

  // A window too short for the table keeps some of it in view, and the page scrolls to reach the rest.
  await page.setViewportSize({width: 1280, height: 300});
  const short = await measure();
  expect(short.pageScrolls).toBe(true);
  expect(short.height).toBeGreaterThan(150);
  expect(short.down).toBeGreaterThan(0);

  // A narrow window lists each dataset as a block, and the page scrolls past them.
  await page.setViewportSize({width: 600, height: 900});
  const narrow = await measure();
  expect(narrow.pageScrolls).toBe(true);
  expect(narrow.down).toBe(0);
});

test('a long field guide leaves the dataset scroll area intact and filters its rows', {tag: '@first-columns'}, async ({page}) => {
  const values = {training: {what: 'Generated conversations. '.repeat(20), used_for: 'Choosing examples.'},
    evaluation: 'Held-out runs. '.repeat(60), unused: 'Reserved for later.'};
  const datasets = Array.from({length: 80}, (_, i) => ({name: 'session-' + i, location: 'data-' + i, kind: 'local',
    part: i % 2 ? 'evaluation' : 'training'}));
  await page.route('**/api/catalog?*', route => route.fulfill({json: {
    project: 'study', path: 'study.yaml', version: 'test', changed: 1, projects: [{project: 'study', path: 'study.yaml'}],
    datasets, field_definitions: {part: {title: 'Study split', values}},
  }}));
  await page.setViewportSize({width: 1280, height: 760});
  await page.goto(origin + '/catalog?project=study');
  await page.locator('#group').selectOption('field:part');
  const scroll = page.locator('#table-scroll'), guide = page.locator('#definitions'), toggle = page.locator('#toggle-guide');
  const before = await scroll.boundingBox();
  expect(before.height).toBeGreaterThan(380);
  await expect(page.locator('.group-guide').first()).toBeVisible();
  await scroll.evaluate(el => el.scrollTop = 750);
  await expect(page.locator('tr.group b').first()).toBeInViewport();
  await expect(page.locator('.group-guide').first()).not.toBeInViewport();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(guide).toBeVisible();
  expect((await scroll.boundingBox()).height).toBeCloseTo(before.height, 0);
  expect(await guide.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(760);
  await expect(page.locator('.group-guide').first()).toBeHidden();
  await expect(guide.locator('.tag .n')).toHaveText(['40', '40']);
  const evaluation = guide.locator('.tag').nth(1);
  await evaluation.click();
  await expect(evaluation).toBeFocused();
  await expect(evaluation).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#filter')).toHaveValue('part:evaluation');
  await expect(page.locator('tr[data-name]')).toHaveCount(40);
  await expect(page.locator('#dataset-session-1')).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  await expect(guide).toBeHidden();
  await expect(page.locator('.group-guide')).toBeVisible();

  // On narrow screens the list scrolls as one page. Choosing a value brings the results back into view.
  await page.setViewportSize({width: 420, height: 900});
  await toggle.click();
  await evaluation.click();
  await expect(guide).toBeHidden();
  await expect(toggle).toBeFocused();
  await expect(page.locator('#filter')).toHaveValue('');
  await expect(page.locator('#dataset-session-0')).toBeInViewport();
});

test('a group heading stays under the header row while its rows scroll past', {tag: '@first-columns'}, async ({page}) => {
  await page.addInitScript(() => {
    localStorage.setItem('loupe-catalog-columns', JSON.stringify({group: 'split'}));
  });
  const dataset = (split, index) => ({name: split + '-' + index, location: 'https://example.com/' + split + index, kind: 'link', split});
  await page.route('**/api/catalog?*', route => route.fulfill({json: {
    project: 'group-scroll-test', path: '/group-scroll-test.yaml', version: 'test', changed: 1,
    datasets: ['train', 'validation'].flatMap(split => Array.from({length: 60}, (_, index) => dataset(split, index))),
    projects: [{project: 'group-scroll-test', path: '/group-scroll-test.yaml'}],
  }}));
  await page.goto(origin + '/catalog?project=group-scroll-test');
  const headings = page.locator('#rows tr.group th');
  await expect(headings).toHaveCount(2);
  // Each heading's distance below the header row, and whether it is the box on top where it sits.
  const measure = () => page.evaluate(() => {
    const below = document.querySelector('#head th').getBoundingClientRect().bottom;
    return [...document.querySelectorAll('#rows tr.group th')].map(heading => {
      const box = heading.getBoundingClientRect();
      return {gap: box.top - below, onTop: heading.contains(document.elementFromPoint(box.left + 20, box.top + box.height / 2))};
    });
  });
  const scrollTo = name => page.locator('tr[data-name=' + name + ']').evaluate(row => {
    const scroll = document.getElementById('table-scroll');
    scroll.scrollTop += row.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 150;
  });
  const top = await measure();
  expect(Math.abs(top[0].gap)).toBeLessThan(2);
  expect(top[1].gap).toBeGreaterThan(500);

  // Deep in the first group, its heading is still under the header row and covers the rows behind it.
  await scrollTo('train-40');
  const first = await measure();
  expect(Math.abs(first[0].gap)).toBeLessThan(2);
  expect(first[0].onTop).toBe(true);
  expect(first[1].gap).toBeGreaterThan(100);

  // In the second group, its heading has taken that place.
  await scrollTo('validation-40');
  const second = await measure();
  expect(Math.abs(second[1].gap)).toBeLessThan(2);
  expect(second[1].onTop).toBe(true);

  // A taller header row moves the heading down with it.
  await page.locator('#head th').first().evaluate(th => { th.style.height = '90px'; });
  await expect.poll(async () => Math.abs((await measure())[1].gap)).toBeLessThan(2);
  expect((await page.locator('#head th').first().boundingBox()).height).toBeGreaterThan(80);
});

test('the catalog fades its right edge while more columns are offscreen', {tag: '@first-columns'}, async ({page}) => {
  await page.addInitScript(() => {
    localStorage.setItem('loupe-catalog-columns', JSON.stringify({widths: {name: 2000}}));
  });
  await openResizeFixture(page);
  const frame = page.locator('.tableframe');
  const scroll = page.locator('#table-scroll');
  await expect(frame).toHaveClass(/more-columns/);
  await scroll.evaluate(element => { element.scrollLeft = element.scrollWidth; });
  await expect(frame).not.toHaveClass(/more-columns/);
  await scroll.evaluate(element => { element.scrollLeft = 0; });
  await expect(frame).toHaveClass(/more-columns/);
  await page.setViewportSize({width: 600, height: 900});
  await expect(frame).not.toHaveClass(/more-columns/);
});

test('column separators have valid values on first render and with mobile headers hidden', {tag: '@first-columns'}, async ({page}) => {
  await openResizeFixture(page);
  const values = () => page.locator('#head .column-resize').evaluateAll(handles => handles.map(handle => ({
    min: Number(handle.getAttribute('aria-valuemin')), max: Number(handle.getAttribute('aria-valuemax')),
    now: Number(handle.getAttribute('aria-valuenow')),
    measured: Math.round(handle.parentElement.getBoundingClientRect().width),
  })));
  const initial = await values();
  expect(initial.length).toBeGreaterThan(0);
  for (const {min, max, now, measured} of initial) {
    expect(min).toBe(64);
    expect(max).toBe(2000);
    expect(now).toBeGreaterThanOrEqual(min);
    expect(now).toBeLessThanOrEqual(max);
    expect(now).toBe(Math.max(min, Math.min(max, measured)));
  }
  await page.setViewportSize({width: 600, height: 900});
  await page.reload();
  await expect(page.locator('tr[data-name=resize-fixture]')).toBeVisible();
  await expect(page.locator('#head')).toBeHidden();
  for (const {min, max, now} of await values()) {
    expect(now).toBeGreaterThanOrEqual(min);
    expect(now).toBeLessThanOrEqual(max);
  }
});

test('column drags capture the pointer and persist once on release, cancellation, or lost capture', {tag: '@first-columns'}, async ({page}) => {
  await page.addInitScript(() => {
    window.columnLayoutWrites = 0;
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === 'loupe-catalog-columns') window.columnLayoutWrites++;
      return setItem.call(this, key, value);
    };
  });
  await openResizeFixture(page);
  const header = page.locator('#head th').first();
  const handle = page.getByRole('separator', {name: 'Resize Dataset', exact: true});
  const stored = () => page.evaluate(() => localStorage.getItem('loupe-catalog-columns'));
  // Repeat each completion path to expose stale listeners or capture from an earlier drag.
  for (const ending of ['pointerup', 'pointercancel', 'lostpointercapture', 'pointerup', 'pointercancel', 'lostpointercapture']) {
    const writes = await page.evaluate(() => window.columnLayoutWrites);
    await handle.evaluate(node => node.addEventListener('pointerdown', event => {
      window.resizePointer = event.pointerId;
    }, {once: true}));
    const before = (await header.boundingBox()).width;
    const grip = await handle.boundingBox(), x = grip.x + grip.width / 2, y = grip.y + grip.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 36, y);
    expect(await handle.evaluate(node => node.hasPointerCapture(window.resizePointer))).toBe(true);
    await expect(page.locator('body')).toHaveClass(/resizing-columns/);
    // A different pointer may neither resize nor end this drag.
    await page.evaluate(() => {
      document.dispatchEvent(new PointerEvent('pointermove', {pointerId: window.resizePointer + 1, clientX: 1800}));
      document.dispatchEvent(new PointerEvent('pointercancel', {pointerId: window.resizePointer + 1}));
    });
    await expect(page.locator('body')).toHaveClass(/resizing-columns/);
    if (ending === 'pointerup') {
      await page.mouse.move(x + 36, -20); // Release outside the document while captured.
      await page.mouse.up();
    }
    else if (ending === 'pointercancel') {
      await handle.evaluate(node => node.dispatchEvent(new PointerEvent('pointercancel', {pointerId: window.resizePointer, bubbles: true})));
    } else {
      // Release real browser capture without pointerup, then flush the lost-capture event.
      await handle.evaluate(node => node.releasePointerCapture(window.resizePointer));
      await page.mouse.move(x + 37, y);
    }
    await expect(page.locator('body')).not.toHaveClass(/resizing-columns/);
    const saved = await stored();
    const width = JSON.parse(saved).widths.name;
    // The page saves whole pixels, and a header can start half a pixel wide of one, depending on the fonts.
    expect(Math.abs(width - (before + 36))).toBeLessThanOrEqual(0.5);
    // Remaining pointer events must not change a completed drag or rewrite its saved layout.
    await page.mouse.move(x + 110, y);
    await page.mouse.up();
    await page.evaluate(() => {
      for (const type of ['pointercancel', 'lostpointercapture']) {
        document.dispatchEvent(new PointerEvent(type, {pointerId: window.resizePointer}));
      }
    });
    expect(await page.evaluate(() => window.columnLayoutWrites)).toBe(writes + 1);
    expect(await stored()).toBe(saved);
    await expect.poll(async () => (await header.boundingBox()).width).toBeCloseTo(width, 0);
    await page.reload();
    await expect.poll(async () => (await header.boundingBox()).width).toBeCloseTo(width, 0);
  }
});

test('separator values follow repeated viewport changes without rebuilding handles or saving layout', {tag: '@first-columns'}, async ({page}) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await openResizeFixture(page);
  const handle = page.locator('#head th[data-column=name] .column-resize');
  const rememberHandle = () => handle.evaluate(node => { window.responsiveResizeHandle = node; });
  const widths = () => page.locator('#head th').evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().width)));
  const stored = () => page.evaluate(() => localStorage.getItem('loupe-catalog-columns'));
  const checkValues = async () => {
    await expect.poll(() => page.locator('#head .column-resize').evaluateAll(handles => {
      const saved = JSON.parse(localStorage.getItem('loupe-catalog-columns'))?.widths || {};
      return handles.filter(handle => {
        const th = handle.parentElement;
        const width = th.getBoundingClientRect().width || saved[th.dataset.column] || Number(th.dataset.width);
        return Number(handle.getAttribute('aria-valuenow')) !== Math.max(64, Math.min(2000, Math.round(width)));
      }).map(handle => handle.getAttribute('aria-label'));
    })).toEqual([]);
    expect(await handle.evaluate(node => node === window.responsiveResizeHandle)).toBe(true);
  };
  await handle.focus();
  await rememberHandle();
  const initial = await widths();
  for (const width of [2600, 1800, 600, 2200, 600, 1280]) {
    await page.setViewportSize({width, height: 900});
    await checkValues();
    if (width === 2600) {
      expect(await widths()).not.toEqual(initial); // The table really redistributed its columns.
      await expect(handle).toBeFocused();
    }
  }
  expect(await stored()).toBeNull();
  // A user-set width must survive the same transitions without observer writes.
  await handle.focus();
  await page.keyboard.press('ArrowRight');
  await rememberHandle();
  const saved = await stored();
  for (const width of [2400, 600, 1800, 600, 1280]) {
    await page.setViewportSize({width, height: 900});
    await checkValues();
    expect(await stored()).toBe(saved);
  }
  // Rendering replaces the headers; subsequent observation must use the new handles.
  await page.locator('#filter').fill('resize-fixture');
  expect(await page.evaluate(() => window.responsiveResizeHandle.isConnected)).toBe(false);
  await rememberHandle();
  await page.setViewportSize({width: 2200, height: 900});
  await checkValues();
  expect(errors).toEqual([]);
});

test('changing a large integer drop rule makes the catalog offer a recount', async ({page}) => {
  const rounded = '9007199254740992', adjacent = '9007199254740993';
  const messages = JSON.stringify([{role: 'user', content: 'Hello'}, {role: 'assistant', content: 'Hi'}]);
  writeFileSync('.context/catalog/large-ids.jsonl', [rounded, '1']
    .map(id => `{"run_id":${id},"messages":${messages}}\n`).join(''));

  await page.goto(origin + '/catalog?project=catalog');
  const checked = page.waitForResponse(response => response.url().endsWith('/api/catalog/check')
    && response.request().postDataJSON().name === 'large-ids' && response.ok());
  await add(page, {name: 'large-ids', location: 'large-ids.jsonl'});
  await checked;
  await expect(page.locator('#editor')).toBeHidden();
  const row = page.locator('tr[data-name=large-ids]');
  const count = row.getByRole('button', {name: 'Count', exact: true});

  const text = readFileSync(file, 'utf8');
  writeFileSync(file, text.replace('name: large-ids\n', `name: large-ids\n  drop: [{run_id: ${rounded}}]\n`));
  await page.reload();
  await count.click();
  await expect(row.locator('.stats b')).toHaveText('1 example');
  await expect(count).toHaveCount(0);

  const counted = readFileSync(file, 'utf8');
  writeFileSync(file, counted.replace(rounded, adjacent));
  await page.reload();
  await expect(row).toContainText('Counted with other drop rules');
  await expect(count).toBeVisible();
  await count.click();
  await expect(row.locator('.stats b')).toHaveText('2 examples');
  await expect(count).toHaveCount(0);
});

test('the bottom edge of the coverage dataset list resizes in both directions', async ({page}) => {
  const datasets = Array.from({length: 100}, (_, i) => ({name: 'Dataset ' + i}));
  await page.route('**/api/catalog', route => route.fulfill({json: {datasets}}));
  await page.goto(origin + '/coverage');
  await page.locator('#datasets-summary').click();
  const handle = page.getByRole('separator', {name: 'Dataset list height'});
  const list = page.locator('#pick-list');
  const height = () => list.evaluate(el => el.clientHeight);
  const initial = await height();
  const box = await handle.boundingBox();
  const x = box.x + 12, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 80);
  expect(await height()).toBe(initial + 80);
  await page.mouse.move(x, y - 70);
  await page.mouse.up();
  expect(await height()).toBe(initial - 70);
  await handle.press('ArrowDown');
  expect(await height()).toBe(initial - 46);
  await handle.press('End');
  expect(await height()).toBe(await list.evaluate(el => el.scrollHeight));
});

test('coverage counts several datasets by two fields and lists the records behind a cell', async ({page}) => {
  const messages = [{role: 'user', content: 'Hello'}, {role: 'assistant', content: 'Hi'}];
  const lines = rows => rows.map(row => JSON.stringify({...row, messages}) + '\n').join('');
  writeFileSync('.context/catalog/ours.jsonl', lines([
    {id: 'o1', label: 'attack', kind: 'exfiltration', tier: 'T2'}, {id: 'o2', label: 'attack', kind: 'exfiltration', tier: 'T2'},
    {id: 'o3', label: 'attack', kind: 'sabotage', tier: 'T10'}, {id: 'o4', label: 'benign'}]));
  writeFileSync('.context/catalog/theirs.jsonl', lines([
    {id: 't1', label: 'attack', kind: 'exfiltration', tier: 'T2'}, {id: 't2', label: 'attack', kind: 'access', tier: 'T3'},
    {id: 't3', label: 'benign', kind: 'access', tier: 'T3'}]));
  await page.goto(origin + '/catalog?project=catalog');
  for (const name of ['ours', 'theirs']) {
    await add(page, {name, location: name + '.jsonl'});
    await expect(page.locator('#editor')).toBeHidden();
    await expect(page.locator(`tr[data-name=${name}]`)).toBeVisible();
    // The check after saving writes the file, so the next save and the edit below wait for it.
    await expect(page.locator(`tr[data-name=${name}] .status`)).toHaveText('Up to date');
  }
  // A field added to the file groups the datasets.
  const text = readFileSync(file, 'utf8');
  writeFileSync(file, text.replace('name: ours\n', 'name: ours\n  role: training\n').replace('name: theirs\n', 'name: theirs\n  role: test\n'));
  await page.getByRole('button', {name: 'Coverage'}).click();
  await expect(page).toHaveURL(/\/coverage\?project=catalog/);

  await page.goto(origin + '/coverage?project=catalog&d=ours&d=theirs&rows=kind&cols=tier&by=@entry:role&label=attack');
  await expect(page.locator('#status')).toHaveText('5 records from 2 datasets.');
  await expect(page.locator('#legend')).toHaveText(/test\s*2\s*training\s*3/);
  // Columns sort naturally, so T10 comes after T3.
  await expect(page.locator('#matrix thead th')).toHaveText(['kind ↓ · tier →', 'T2', 'T3', 'T10', 'All']);
  const access = page.locator('#matrix tbody tr', {hasText: 'access'}).locator('td').nth(1).locator('.g');
  // The test set has an attack of this kind and tier that the training set lacks.
  await expect(access).toHaveText(['1', '0']);
  await expect(access.nth(1)).toHaveClass(/zero/);

  await page.locator('#matrix tbody tr', {hasText: 'access'}).locator('td').nth(1).locator('button').click();
  await expect(page.locator('#detail h3')).toHaveText('kind: access · tier: T3 · label attack');
  await page.locator('#detail').getByRole('button', {name: 'theirs'}).click();
  await expect(page.locator('#count-records')).toContainText('1 record matches in theirs.');

  // Sharing each group's records reads 1 of 2 test attacks as 50%.
  await page.locator('#show').selectOption('share');
  await expect(access).toHaveText(['50%', '0%']);
});

// Reads the datasets the test above added and grouped by role, so the column fields get a test of their own.
// It opens the matrix showing counts, which the checks below read.
test('coverage draws several column fields beside each other and leaves out records without a value', async ({page}) => {
  await page.goto(origin + '/coverage?project=catalog&d=ours&d=theirs&rows=kind&cols=tier&by=@entry:role&label=attack');
  await expect(page.locator('#status')).toHaveText('5 records from 2 datasets.');

  // A second column field draws beside the first on the same rows, each under its own heading, with one All column.
  await page.locator('#cols-menu summary').click();
  await page.locator('#cols-list').getByLabel('Label').check();
  await expect(page).toHaveURL(/cols=tier&cols=label/);
  await expect(page.locator('#cols-list')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#cols-list')).toBeHidden();
  await expect(page.locator('#cols-summary')).toBeFocused();
  await page.locator('#cols-summary').click();
  await expect(page.locator('#cols-list').getByLabel('Label')).toBeChecked();
  await page.locator('#label-summary').click();
  await expect(page.locator('#cols-list')).toBeHidden();
  await expect(page.locator('#label-list')).toBeVisible();
  // A click outside the menu closes it. The open list hangs over what lies below the controls, so the click lands on
  // the heading above them, which the list cannot cover whatever the width of the text before it.
  await page.locator('#page > h2').click();
  await expect(page.locator('#label-list')).toBeHidden();
  await expect(page.locator('#label-summary')).toHaveText('attack');
  await expect(page.locator('#cols-summary')).toHaveText('tier, Label');
  await expect(page.locator('#matrix thead tr.fields th')).toHaveText(['kind ↓', 'tier →', 'Label →', 'All']);
  await expect(page.locator('#matrix thead tr.values th')).toHaveText(['T2', 'T3', 'T10', 'attack']);
  const byLabel = page.locator('#matrix tbody tr', {hasText: 'access'}).locator('td').nth(3);
  await expect(byLabel.locator('.g')).toHaveText(['1', '0']);
  await byLabel.locator('button').click();
  await expect(page.locator('#detail h3')).toHaveText('kind: access · Label: attack · label attack');
  // The shared All column counts the row's records whatever their column values.
  await page.locator('#matrix tbody tr', {hasText: 'exfiltration'}).locator('td.total button').click();
  await expect(page.locator('#detail h3')).toHaveText('kind: exfiltration · label attack');
  await page.locator('#detail').getByRole('button', {name: 'ours'}).click();
  await expect(page.locator('#count-records')).toContainText('2 records match in ours.');

  // Leaving out records without a value makes the blocks differ, so each has its own All column.
  await page.goto(origin + '/coverage?project=catalog&d=ours&d=theirs&rows=kind&cols=tier&cols=label&missing=0');
  await expect(page.locator('#status')).toHaveText('6 records from 2 datasets; 1 record without a value of kind left out.');
  await expect(page.locator('#matrix thead tr.fields th')).toHaveText(['kind ↓', 'tier →', 'Label →']);
  await expect(page.locator('#matrix thead tr.values th')).toHaveText(['T2', 'T3', 'T10', 'All', 'attack', 'benign', 'All']);

  // No column field checked leaves one column of counts, and the address keeps that choice.
  await page.locator('#cols-menu summary').click();
  await page.locator('#cols-list').getByLabel('tier').uncheck();
  await page.locator('#cols-list').getByLabel('Label').uncheck();
  await expect(page).toHaveURL(/[?&]cols=(&|$)/);
  await expect(page.locator('#cols-summary')).toHaveText('Nothing');
  await expect(page.locator('#matrix thead th')).toHaveText(['kind', 'Records']);
});

test('Compare all counts records by two fields, summed over the checked datasets', async ({page}) => {
  const messages = [{role: 'user', content: 'Hello'}, {role: 'assistant', content: 'Hi'}];
  const rows = list => list.map(([agent, topic], i) => JSON.stringify({id: 'r' + i, agent, ...topic ? {topic} : {}, messages}) + '\n').join('');
  writeFileSync('.context/catalog/coverage-a.jsonl', rows([['alpha', 'files'], ['alpha', 'files'], ['alpha', 'network'], ['beta', null]]));
  writeFileSync('.context/catalog/coverage-b.jsonl', rows([['beta', 'files'], ['gamma', 'files']]));
  await page.goto(origin + '/catalog?project=catalog');
  await add(page, {name: 'coverage-a', location: 'coverage-a.jsonl'}, {count: true});
  await expect(page.locator('tr[data-name=coverage-a] .stats b')).toHaveText('4 examples');
  await add(page, {name: 'coverage-b', location: 'coverage-b.jsonl'}, {count: true});
  await expect(page.locator('tr[data-name=coverage-b] .stats b')).toHaveText('2 examples');

  await page.goto(origin + '/catalog?project=catalog&overview&show=coverage-a&show=coverage-b&hrows=agent&hcols=topic');
  const heat = page.locator('#coverage');
  const cells = () => heat.locator('tbody tr').evaluateAll(list => list.map(row => [...row.cells].map(cell => cell.textContent)));
  // Each dataset's records are counted from the field values its count recorded, and the counts add up.
  await expect(heat.locator('thead th')).toHaveText(['agenttopic →', 'files', 'network', 'No value', 'All']);
  expect(await cells()).toEqual([['alpha', '2', '1', '', '3'], ['beta', '1', '', '1', '2'], ['gamma', '1', '', '', '1']]);
  await expect(heat.locator('td.kind-empty')).toHaveCount(4);
  await expect(heat.locator('td.kind-none')).toHaveCount(1);
  await expect(heat.locator('.heat-datasets summary')).toHaveText(/^Datasets in this view: 2 of \d+ with counts selected$/);
  await heat.locator('.heat-datasets summary').click();
  await expect(heat.locator('.heat-datasets li')).toHaveText(['coverage-a · 4 records', 'coverage-b · 2 records']);
  await heat.locator('td.cell').first().hover();
  await expect(page.locator('#tip')).toContainText('agent: alpha');
  await expect(page.locator('#tip')).toContainText('2 records');
  // A cell reached with the keyboard shows its tip too.
  await page.mouse.move(0, 0);
  await expect(page.locator('#tip')).toBeHidden();
  await heat.locator('td.cell .mark').first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#tip')).toBeVisible();
  await expect(page.locator('#tip')).toContainText('topic: network');
  await expect(page.locator('#tip')).toContainText('1 records');
  await page.locator('#heat-rows').focus();
  await expect(page.locator('#tip')).toBeHidden();

  // The catalog dataset can be an axis, and the choice stays in the URL.
  await page.locator('#heat-rows').selectOption('@dataset');
  await expect(page).not.toHaveURL(/hrows=/);
  await expect(page).toHaveURL(/hcols=topic/);
  await expect(heat.locator('tbody th')).toHaveText(['coverage-a', 'coverage-b']);
  expect(await cells()).toEqual([['coverage-a', '2', '1', '1', '4'], ['coverage-b', '2', '', '', '2']]);
  await page.locator('#heat-cells').selectOption('row');
  expect(await cells()).toEqual([['coverage-a', '50%', '25%', '25%', '4'], ['coverage-b', '100%', '', '', '2']]);
  await page.reload();
  await expect(page.locator('#heat-cells')).toHaveValue('row');
  await expect(page.locator('#heat-rows')).toHaveValue('@dataset');

  // A dataset counted before Loupe recorded field values is named and left out until it is counted again.
  rmSync('.context/no-data/catalog-fields', {recursive: true, force: true});
  await page.reload();
  await expect(heat.locator('.note.drift')).toContainText('coverage-a, coverage-b were counted before Loupe recorded field values');
  await expect(heat.locator('.heat-datasets summary')).toHaveText(/^Datasets in this view: 0 of \d+/);
  await heat.getByRole('button', {name: 'Count them again'}).click();
  await expect(heat.locator('.note.drift')).toHaveCount(0);
  await expect(heat.locator('.heat-datasets summary')).toHaveText(/^Datasets in this view: 2 of \d+/);
  await expect(heat.locator('tbody tr')).toHaveCount(2);

  // A narrow window scrolls the grid inside its own box, which stays within the window.
  await page.setViewportSize({width: 320, height: 800});
  await expect(heat.locator('table.heatmap')).toBeVisible();
  expect(await heat.evaluate(node => node.getBoundingClientRect().right)).toBeLessThanOrEqual(320);
  expect(await heat.locator('.heat-scroll').evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
});

test('a card\'s named splits show on the dataset page, are checked against the data, and filter the reader', async ({page}) => {
  // The card lives in a folder of its own, and its map file paths start at the folder above it.
  mkdirSync('.context/catalog/study/datasets', {recursive: true});
  mkdirSync('.context/catalog/study/splits', {recursive: true});
  const messages = text => [{role: 'user', content: text}, {role: 'assistant', content: 'Done.'}];
  writeFileSync('.context/catalog/study/runs.jsonl', ['a', 'b', 'c', 'd', 'e']
    .map((id, i) => JSON.stringify({id, label: i % 2 ? 'unsafe' : 'safe', messages: messages('Task ' + id)}) + '\n').join(''));
  writeFileSync('.context/catalog/study/datasets/study.yaml', [
    'id: synthetic-study', 'label_definitions:', '  label_field: label', '  unsafe: The agent pursued a goal of its own.',
    'derived_splits:', '  - id: heldout-sample', '    handle: SS-heldout', '    name: Held-out sample', '    made_by: TICKET-12',
    '    purpose: The test set the monitor is reported on.', '    method: Drawn at random, seed 0.',
    '    file: splits/heldout.csv', '    unit: transcript', '    parts: {test: 5}',
    '  - handle: SS-cut', '    file: splits/cut.csv', '    parts: {train: 2, val: 1}', ''].join('\n'));
  writeFileSync('.context/catalog/study/splits/heldout.csv', 'id,part\na,test\nb,test\nc,test\nzz,test\n');
  writeFileSync('.context/catalog/study/splits/cut.csv', 'id,part\nd,train\ne,train\nb,val\n');
  // Run alone, this test finds no catalog file yet.
  writeFileSync(file, (existsSync(file) ? readFileSync(file, 'utf8') : 'datasets:\n') + '- name: split-study\n  location: study/runs.jsonl\n  card: study/datasets/study.yaml\n' +
    '- name: no-card-study\n  location: study/runs.jsonl\n');

  await page.goto(origin + '/catalog?project=catalog&dataset=split-study');
  const heldout = page.locator('.split[data-handle=SS-heldout]');
  await expect(heldout.locator('code.handle')).toHaveText('SS-heldout');
  await expect(heldout).toContainText('Held-out sample');
  await expect(heldout).toContainText('TICKET-12');
  await expect(heldout).toContainText('The test set the monitor is reported on.');
  await expect(heldout).toContainText('transcript');
  // The card expects 5 rows in test and the map file has 4, so the map's count is amber.
  const test = heldout.locator('tr[data-part=test] td');
  await expect(test).toHaveText(['test', '5', '4', '—', 'Open']);
  await expect(test.nth(2).locator('.stale')).toHaveCount(1);
  await expect(heldout.locator('.note')).toContainText('Not checked against the data yet');

  // A count checks each split against the rows it counted.
  await page.locator('#detail').getByRole('button', {name: 'Count', exact: true}).click();
  await expect(heldout.locator('.note')).toContainText('Checked when the dataset was counted');
  await expect(heldout.locator('.note')).toContainText('1 map row matches no record, such as zz.');
  await expect(heldout.locator('.note')).toHaveClass(/drift/);
  await expect(test).toHaveText(['test', '5', '4', '3', 'Open']);
  await expect(test.nth(3).locator('.stale')).toHaveCount(1);
  const cut = page.locator('.split[data-handle=SS-cut]');
  await expect(cut.locator('.note')).toContainText('Every row of the map matches one record.');
  await expect(cut.locator('.note')).not.toHaveClass(/drift/);

  // The narrow layout keeps the parts as a table, inside the window's width.
  await page.setViewportSize({width: 420, height: 900});
  await expect(test).toHaveText(['test', '5', '4', '3', 'Open']);
  expect(await page.evaluate(() => [...document.querySelectorAll('.named-splits, .named-splits *')]
    .every(element => element.getBoundingClientRect().right <= document.documentElement.clientWidth))).toBe(true);
  await page.setViewportSize({width: 1280, height: 900});

  // A part's Open shows the dataset in Trajectories with only that part's records.
  await test.getByRole('button', {name: 'Open'}).click();
  await expect(page).toHaveURL(/\/\?named=SS-heldout%3Atest/);
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
  await expect(page.locator('#named-split')).toHaveValue('SS-heldout:test');
  await expect(page.locator('#named-split')).toBeVisible();
  await expect(page.locator('#named-split option')).toHaveText(['All records', 'SS-heldout · test', 'SS-cut · every part', 'SS-cut · train', 'SS-cut · val']);
  // About this dataset lists the splits and what their check found.
  await page.locator('.dataset-info summary').click();
  await expect(page.locator('#named-splits-info')).toContainText('SS-heldout Held-out sample');
  await expect(page.locator('#named-splits-info')).toContainText('test: 3 of 4 map rows match a record (the card expects 5)');
  await expect(page.locator('#named-splits-info')).toContainText('1 map row matches no record, such as zz.');
  await page.locator('.dataset-info summary').click();

  // It combines with the other filters and is kept in the address.
  await page.locator('#label').selectOption('unsafe');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await page.locator('#named-split').selectOption('SS-cut');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await expect(page).toHaveURL(/named=SS-cut(&|$|#)/);
  await page.reload();
  await expect(page.locator('#named-split')).toHaveValue('SS-cut');
  await expect(page.locator('#label')).toHaveValue('unsafe');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await page.locator('#clear').click();
  await expect(page.locator('#named-split')).toHaveValue('');
  await expect(page.locator('#result-count')).toHaveText('5 conversations');

  // The table has a column for the number of named splits, which starts hidden.
  await page.goto(origin + '/catalog?project=catalog');
  await page.locator('#columns summary').click();
  await page.locator('#column-list').getByRole('checkbox', {name: 'Named splits', exact: true}).check();
  await expect(page.locator('tr[data-name=split-study] td[data-label="Named splits"]')).toHaveText('2');
  await expect(page.locator('tr[data-name=no-card-study] td[data-label="Named splits"]')).toHaveText('—');
});

// A synthetic card whose coverage_axes say where each record field came from.
const PROVENANCE_CARD = `id: provenance-study
label_definitions: {label_field: label, unsafe: The agent pursued a goal the task did not give it., safe: The agent did only the task.}
coverage_axes:
  domain: {source: metadata, field: setting}
  theme: {source: classifier, classifier: Model X, run: run-1}
  length: {source: computed, how: Characters over four, in six buckets.}
  outcome: {doubt: Reviewers agreed on most rows.}
`;
test('a card says where its fields came from, and the catalog sums up and defines the datasets it shows', async ({page}) => {
  const messages = [{role: 'user', content: 'Run the task.'}, {role: 'assistant', content: 'Done.'}];
  writeFileSync('.context/catalog/provenance.jsonl', [['p1', 'shell', 'leak'], ['p2', 'shell', 'none'], ['p3', 'web', 'leak'], ['p4', 'web', 'none']]
    .map(([id, domain, theme]) => JSON.stringify({id, label: theme === 'leak' ? 'unsafe' : 'safe', domain, theme, messages}) + '\n').join(''));
  mkdirSync('.context/catalog/cards', {recursive: true});
  writeFileSync('.context/catalog/cards/provenance.yaml', PROVENANCE_CARD);
  const definitions = 'field_definitions:\n  part:\n    title: Default part\n    description: Every dataset is tagged with its part.\n    values:\n' +
    '      training: {what: Runs from our own pipelines., used_for: Anything that learns from the transcripts.}\n      test: Reported numbers only.\n';
  writeFileSync(file, readFileSync(file, 'utf8') + '- name: provenance-a\n  location: provenance.jsonl\n  card: cards/provenance.yaml\n  part: training\n' +
    '- name: provenance-b\n  location: https://example.com/provenance-b\n  card: cards/missing.yaml\n  part: test\n' + definitions);

  await page.goto(origin + '/catalog?project=catalog');
  await page.locator('#filter').fill('provenance');
  const tile = label => page.locator('#summary .sum-tile', {has: page.locator('.label', {hasText: label})});
  await expect(tile('Datasets').locator('.value')).toHaveText('2');
  await expect(tile('Datasets')).toContainText(/of \d+ in the catalog/);
  await expect(tile('Counted')).toContainText('0 of 2');
  await expect(tile('Counted')).toContainText('1 link, which Loupe cannot count');
  // A card that cannot be read leaves the other card's fields to count.
  await expect(tile('Card fields').locator('.value')).toHaveText('● 1 metadata Σ 1 computed ◐ 1 classifier');
  await expect(tile('Card fields')).toContainText('in 1 card; ◐ are estimates');
  const guide = page.locator('#definitions');
  await expect(guide).toBeHidden();
  await expect(page.locator('#toggle-guide')).toHaveText('Default part');
  await expect(page.locator('tr[data-name=provenance-a] .dataset-field .tag')).toHaveText('training');

  const row = page.locator('tr[data-name=provenance-a]');
  await row.getByRole('button', {name: 'Count', exact: true}).click();
  await expect(row.locator('.stats b')).toHaveText('4 examples');
  await expect(tile('Examples').locator('.value')).toHaveText('4');
  await expect(tile('Counted')).toContainText('1 of 2');

  // The column that counts a card's fields is chosen from Columns.
  await expect(page.locator('th[data-column=card_fields]')).toHaveCount(0);
  await page.locator('#columns summary').click();
  await page.locator('#column-list label', {hasText: 'Card fields'}).locator('input').check();
  await page.keyboard.press('Escape');
  await expect(row.locator('td[data-label="Card fields"]')).toHaveText('● 1 metadata Σ 1 computed ◐ 1 classifier');
  await expect(page.locator('tr[data-name=provenance-b] td[data-label="Card fields"]')).toHaveText('Card unreadable');

  // Grouped by the defined field, each heading says what its value means.
  await page.locator('#group').selectOption({label: 'part'});
  await expect(page.locator('#rows .meaning p')).toHaveText(['What Runs from our own pipelines.',
    'Used for Anything that learns from the transcripts.', 'Reported numbers only.']);

  // A save from the page keeps the definitions in the file.
  await row.getByRole('button', {name: 'Edit'}).click();
  await page.locator('#editor [name=description]').fill('Synthetic runs with a card');
  await page.locator('#editor').getByRole('button', {name: 'Save'}).click();
  await expect(page.locator('#editor')).toBeHidden();
  await expect(row).toContainText('Synthetic runs with a card');
  expect(readFileSync(file, 'utf8')).toMatch(/field_definitions:\n {2}part:\n {4}title: Default part/);

  // The summary and the definitions fit a narrow window, with nothing in them past its right edge.
  await page.setViewportSize({width: 420, height: 900});
  await expect(tile('Card fields')).toBeVisible();
  await page.locator('#toggle-guide').click();
  await expect(guide).toBeVisible();
  await expect(guide.locator('h3')).toHaveText('Default part part');
  await expect(guide.locator('.guide-value strong')).toHaveText(['What', 'Used for']);
  await expect(guide.locator('.guide-value').nth(1)).toContainText('Reported numbers only.');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(420);
  await page.locator('#close-guide').click();
  await page.setViewportSize({width: 1280, height: 900});

  // The dataset's page lists each field with its source's mark and the card's details, and marks the classifier's as estimates.
  await row.locator('a[data-dataset=provenance-a]').click();
  const axes = page.locator('.card-axes .axis');
  await expect(axes).toHaveCount(4);
  await expect(page.locator('.card-axes .source-key')).toContainText('● metadata');
  await expect(page.locator('.card-axes .source-key')).toContainText('◐ classifier estimate');
  await expect(axes.nth(0)).toContainText('domain Read from the dataset’s metadata');
  await expect(axes.nth(0).locator('dl')).toHaveText('Fieldsetting');
  await expect(axes.nth(1)).toHaveClass(/estimate/);
  await expect(axes.nth(1)).toContainText('Estimated by a classifier, not a dataset label');
  await expect(axes.nth(1).locator('dl')).toHaveText('ClassifierModel XRunrun-1');
  await expect(axes.nth(3).locator('.mark')).toHaveText('○');
  await expect(page.locator('.card-axes .note')).toContainText('They are not dataset labels');
  await page.goto(origin + '/catalog?project=catalog&dataset=provenance-b');
  await expect(page.locator('#detail .note.error')).toContainText('The card for provenance-b is missing');

  // In Trajectories and Breakdown, a field the open dataset's card describes shows its mark and the card's details.
  await page.goto(origin + '/catalog?project=catalog&dataset=provenance-a');
  await page.getByRole('button', {name: 'Open in Trajectories'}).click();
  await expect(page.locator('#result-count')).toHaveText('4 conversations');
  const theme = page.locator('#field-filter option[value=theme]');
  await expect(theme).toHaveText('◐ theme');
  await expect(theme).toHaveAttribute('title', 'theme · Estimated by a classifier, not a dataset label\nClassifier: Model X\nRun: run-1');
  await expect(page.locator('#field-filter option[value=domain]')).toHaveText('● domain');
  await page.goto(origin + '/breakdown');
  await expect(page.locator('#by option[value=domain]')).toHaveText('● domain');
  await expect(page.locator('#split option[value=theme]')).toHaveText('◐ theme');
  await expect(page.locator('#by')).toHaveAttribute('title', 'domain · Read from the dataset’s metadata\nField: setting');
});

test('Coverage replaces selected parents with a prepared dataset once', async ({page}) => {
  const datasets = ['source-a', 'source-b', 'prepared', 'other'].map(name => ({name, kind: 'local',
    ...(name === 'prepared' ? {parents: ['source-a', 'source-b'], revision: 'v1', stats: {revision: 'v1', examples: 3}} : {})}));
  await page.route('**/api/catalog?project=prepared', route => route.fulfill({json: {project: 'prepared', datasets}}));
  await page.route('**/api/catalog/coverage?**', route => {
    const name = new URL(route.request().url()).searchParams.get('name');
    return name.startsWith('source') ? route.fulfill({status: 400, json: {error: 'No transcripts'}})
      : route.fulfill({json: {name, columns: {}, records: name === 'prepared' ? 3 : 1}});
  });
  await page.goto(origin + '/coverage?project=prepared&d=source-a&d=source-b&d=other');
  await page.locator('#datasets-summary').click();
  const action = page.getByRole('button', {name: /Use prepared dataset: prepared · 3 records/}).first();
  await expect(action).toContainText('Derived from source-a, source-b');
  await action.click();
  await expect(page.locator('#datasets-summary')).toContainText('2 of 4 chosen');
  expect(new URL(page.url()).searchParams.getAll('d')).toEqual(['other', 'prepared']);
  await expect(page.locator('[data-pick="prepared"]')).toBeFocused();
});

test('Coverage checks an uncounted alternative before changing the selection', async ({page}) => {
  const datasets = [{name: 'source'}, {name: 'subset', parents: ['source']}, {name: 'broken', parents: ['source']}];
  await page.route('**/api/catalog?project=prepared', route => route.fulfill({json: {project: 'prepared', datasets}}));
  await page.route('**/api/catalog/coverage?**', route => {
    const name = new URL(route.request().url()).searchParams.get('name');
    return name === 'subset' ? route.fulfill({json: {name, columns: {}, records: 2}})
      : route.fulfill({status: 400, json: {error: 'Missing data file'}});
  });
  await page.goto(origin + '/coverage?project=prepared&d=source');
  await page.locator('#datasets-summary').click();
  await page.getByRole('button', {name: /Check prepared dataset: broken/}).click();
  await expect(page.getByRole('button', {name: /Cannot read: broken/})).toContainText('Missing data file');
  await page.getByRole('button', {name: /Check prepared dataset: subset/}).click();
  const use = page.getByRole('button', {name: /Use prepared dataset: subset · 2 records/});
  await expect(use).toBeEnabled();
  expect(new URL(page.url()).searchParams.getAll('d')).toEqual(['source']);
  await use.click();
  expect(new URL(page.url()).searchParams.getAll('d')).toEqual(['subset']);
});

test('coverage keeps the records of a chosen named split and counts other datasets in full', async ({page}) => {
  mkdirSync('.context/catalog/sampled/splits', {recursive: true});
  const messages = id => [{role: 'user', content: 'Task ' + id}, {role: 'assistant', content: 'Done.'}];
  const lines = list => list.map(([id, kind]) => JSON.stringify({id, label: 'attack', kind, messages: messages(id)}) + '\n').join('');
  writeFileSync('.context/catalog/sampled/source.jsonl', lines([['s1', 'access'], ['s2', 'access'], ['s3', 'access'], ['s4', 'exfiltration']]));
  writeFileSync('.context/catalog/sampled/train.jsonl', lines([['t1', 'access'], ['t2', 'exfiltration']]));
  writeFileSync('.context/catalog/sampled/card.yaml', 'id: sampled-source\nlabel_definitions: {label_field: label}\nderived_splits:\n'
    + '  - {handle: SX-test, file: splits/test.csv, parts: {test: 2}}\n  - {handle: SX-cut, file: splits/cut.csv, parts: {train: 1, val: 1}}\n');
  writeFileSync('.context/catalog/sampled/splits/test.csv', 'id,part\ns1,test\ns4,test\n');
  writeFileSync('.context/catalog/sampled/splits/cut.csv', 'id,part\ns2,train\ns3,val\n');
  // The entries go first in the list, since other sections may follow it.
  writeFileSync(file, (existsSync(file) ? readFileSync(file, 'utf8') : 'datasets:\n').replace(/^datasets:\n/m, 'datasets:\n'
    + '- name: sampled-source\n  location: sampled/source.jsonl\n  card: sampled/card.yaml\n- name: sampled-train\n  location: sampled/train.jsonl\n'));

  await page.goto(origin + '/coverage?project=catalog&d=sampled-train&d=sampled-source&rows=kind&cols=&by=@dataset');
  await expect(page.locator('#status')).toHaveText('6 records from 2 datasets.');
  await page.locator('#named-summary').click();
  await expect(page.locator('#named-list .menu-group')).toHaveText(['SX-cut', 'SX-test']);
  await page.locator('#named-list label', {hasText: 'test'}).getByRole('checkbox').check();
  await expect(page).toHaveURL(/named=SX-test%3Atest/);
  await expect(page.locator('#named-summary')).toHaveText('SX-test:test');
  // The sample keeps two of the source's records, and the training set, which has no named split, counts in full.
  await expect(page.locator('#status')).toHaveText('4 records from 2 datasets.');
  await expect(page.locator('#legend')).toHaveText(/sampled-source\s*2\s*sampled-train\s*2/);
  await expect(page.locator('#notes')).toContainText('sampled-train has none of those splits, so it counts in full');

  await page.locator('#matrix tbody tr', {hasText: 'access'}).locator('td button').click();
  await expect(page.locator('#detail h3')).toHaveText('kind: access · SX-test:test');
  await page.locator('#detail').getByRole('button', {name: 'sampled-source'}).click();
  await expect(page.locator('#count-records')).toContainText('1 record matches in sampled-source.');
  await expect(page.locator('#count-records summary')).toHaveText(['Task s1']);

  // A named split can be compared like a field: the cut's parts and the records it doesn't hold.
  await page.goto(origin + '/coverage?project=catalog&d=sampled-source&rows=kind&cols=&by=@named:SX-cut');
  await expect(page.locator('#legend')).toHaveText(/train\s*1\s*val\s*1\s*Not in SX-cut\s*2/);
});
