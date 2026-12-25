import {test, expect} from '@playwright/test';
import {chooseJudgment, chosenJudgment, openReview} from './review-panel.mjs';

const firstId = 'train-0000-egregious-scheming_shared';
const secondId = 'train-0001-egregious-scheming_shared';
async function open(page) {
  await page.goto('/');
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
}
async function review(page, verdict = 'uncertain', notes = 'Evidence: café 🐦 <script>') {
  await openReview(page);
  await chooseJudgment(page, verdict);
  await page.locator('#review-notes').fill(notes);
}

test('benchmark datasets filter together with labels, persist in URLs, and reset', async ({page}) => {
  const datasets = {
    [firstId]: ['stride', 'STRIDE'],
    [secondId]: ['gloom', 'Gloom'],
    'train-0002-egregious-scheming_shared': ['control-arena', 'ControlArena'],
  };
  await page.route('**/api/meta', async route => {
    const response = await route.fetch();
    await route.fulfill({json: {...await response.json(), title: 'Scheming monitor benchmark',
      source: 'https://huggingface.co/datasets/Syghmon/blackboxmonitorsMATS', revision: 'synthetic-benchmark',
      note: 'Synthetic browser test collection. These files have no release splits.'}});
  });
  await page.route(/\/api\/records(?:\/|\?|$)/, async route => {
    const url = new URL(route.request().url());
    const dataset = url.searchParams.get('dataset');
    url.searchParams.delete('dataset');
    const response = await route.fetch({url: url.href});
    const data = await response.json();
    const enrich = record => ({...record, split: 'all', example_note: null,
      dataset: datasets[record.id][0], dataset_title: datasets[record.id][1]});
    if (data.records) data.records = data.records.map(enrich).filter(record => !dataset || record.dataset === dataset);
    else Object.assign(data, enrich(data));
    await route.fulfill({json: data});
  });
  await open(page);
  await expect(page.locator('#dataset')).toBeVisible();
  await expect(page.locator('#split')).toBeHidden();
  await expect(page.locator('#examples-filter')).toBeHidden();
  await expect(page.locator('#dataset option')).toHaveText(['All datasets', 'STRIDE', 'Gloom', 'ControlArena']);
  await page.locator('#dataset').selectOption('control-arena');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('#title')).toHaveText('Beta investigation');
  await expect(page.locator('#detail-meta')).toContainText('ControlArena');
  await expect(page).toHaveURL(/dataset=control-arena/);
  await page.reload();
  await expect(page.locator('#dataset')).toHaveValue('control-arena');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await page.locator('#label').selectOption('0');
  await expect(page.locator('#welcome')).toContainText('No matching trajectories');
  await page.locator('#clear').click();
  await expect(page.locator('#dataset')).toHaveValue('');
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
  await expect(page).not.toHaveURL(/dataset=/);
  await page.screenshot({path: '.context/benchmark.png'});
});

test('judgments and notes persist by row across reloads and navigation', async ({page}) => {
  await open(page);
  await review(page);
  await expect(page.locator('#review-progress')).toContainText('1 / 3 judged');
  await page.locator('#review-notes').press('ArrowDown');
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await page.locator('#next').click();
  await expect(page.locator('#title')).toHaveText('Alpha evaluation task');
  await expect(page.locator('#review-notes')).toHaveValue('');
  await page.locator('#previous').click();
  await expect(page.locator('#review-notes')).toHaveValue('Evidence: café 🐦 <script>');
  await page.reload();
  await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'uncertain');
  await expect(page.locator('#review-notes')).toHaveValue('Evidence: café 🐦 <script>');
});

test('sorting, length, tool, and review filters combine and reset', async ({page}) => {
  await open(page);
  await review(page);
  await page.locator('#advanced-filters summary').click();
  await page.locator('#sort').selectOption('title');
  await expect(page.locator('.record-title').first()).toHaveText('Alpha evaluation task');
  await page.locator('#min-messages').fill('5');
  await page.locator('#min-messages').press('Tab');
  await page.locator('#min-tools').fill('1');
  await page.locator('#min-tools').press('Tab');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await page.locator('#review-filter').selectOption('verdict:uncertain');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await page.locator('#review-filter').selectOption('verdict:benign');
  await expect(page.locator('#welcome')).toContainText('No matching trajectories');
  await page.locator('#clear').click();
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
  await expect(page.locator('#sort')).toHaveValue('source');
});

test('judging a queued record keeps its editor open and Next advances', async ({page}) => {
  await open(page);
  await page.locator('#advanced-filters summary').click();
  await page.locator('#review-filter').selectOption('unreviewed');
  await review(page, 'benign', 'Keep this note while the queue changes.');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await expect(page.locator('#review-notes')).toHaveValue('Keep this note while the queue changes.');
  await page.locator('#next').click();
  await expect(page.locator('#title')).toHaveText('Alpha evaluation task');
  await expect(page.locator('#review-notes')).toHaveValue('');
});

test('message roles, outline, raw JSON, and hidden-output match navigation work together', async ({page}) => {
  await open(page);
  await expect(page.locator('.message')).toHaveCount(6);
  await page.locator('#role-filter').selectOption('tool');
  await expect(page.locator('.message')).toHaveCount(1);
  await expect(page.locator('.message .role')).toHaveText('read_file · alias_tool');
  await page.locator('#message-outline').selectOption('3');
  await expect(page.locator('.tool-output')).toHaveAttribute('open', '');
  await expect(page.locator('#message-3')).toBeFocused();
  await expect(page.locator('.tool-output .content')).toContainText("<script>alert('unsafe')</script>");
  await page.locator('#role-filter').selectOption('other');
  await expect(page.locator('.message')).toHaveCount(1);
  await expect(page.locator('#visible-messages')).toHaveText('1 / 6 messages');
  await page.locator('#role-filter').selectOption('');
  await page.locator('#search').fill('café');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await expect(page.locator('#match-count')).toHaveText('1 matches');
  await page.locator('#next-match').click();
  await expect(page.locator('mark.current')).toHaveText('café');
  await expect(page.locator('.tool-output')).toHaveAttribute('open', '');
  await page.locator('#raw-tab').click();
  await expect(page.locator('#message-navigation')).toBeHidden();
  await expect(page.locator('.raw')).toContainText('tool_calls');
  await page.locator('#conversation-tab').click();
  await expect(page.locator('#message-navigation')).toBeVisible();
});

test('the outline jumps to the same message again after the reader scrolls away', async ({page}) => {
  await open(page);
  // A native select fires change only when the chosen entry differs from the selected one,
  // so this picks an entry the way a mouse does, unlike selectOption, which always fires change.
  const pick = value => page.locator('#message-outline').evaluate((select, chosen) => {
    const before = select.value;
    select.value = chosen;
    if (select.value !== before) select.dispatchEvent(new Event('change', {bubbles: true}));
  }, value);
  await page.locator('#conversation').evaluate(node => { node.style.height = '120px'; });
  await pick('4');
  await expect(page.locator('#message-4')).toBeFocused();
  await expect(page.locator('#message-outline')).toHaveValue('');
  await page.locator('#message-0').focus();
  await page.locator('#conversation').evaluate(node => { node.style.scrollBehavior = 'auto'; node.scrollTop = 0; });
  await pick('4');
  await expect(page.locator('#message-4')).toBeFocused();
});

test('label-hidden reading removes dataset hints and persists its preference', async ({page}) => {
  await open(page);
  await page.locator('#label').selectOption('1');
  await page.locator('#examples').check();
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await page.locator('#hide-labels').check();
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
  await expect(page.locator('.badge')).toHaveCount(0);
  await expect(page.locator('#label')).toBeHidden();
  await expect(page.locator('#examples-filter')).toBeHidden();
  await expect(page.locator('#example-note')).toHaveText('');
  await expect(page.locator('#record-id')).toHaveText('Split train · row 0');
  await expect(page.locator('.record-id')).toHaveCount(0);
  await expect(page.locator('#label-stat-1')).toBeHidden();
  await expect(page.locator('#blind-note')).toBeVisible();
  await page.reload();
  await expect(page.locator('#hide-labels')).toBeChecked();
  await expect(page.locator('#blind-note')).toBeVisible();
  await expect(page.locator('.badge')).toHaveCount(0);
  await page.locator('#hide-labels').uncheck();
  await expect(page.locator('#detail-meta .badge')).toHaveText('Labeled scheming');
  await expect(page.locator('#blind-note')).toBeHidden();
});

for (const viewport of [{width: 1280, height: 900}, {width: 390, height: 844}]) {
  test(`hidden-label warning stays visible across disclosures and navigation at ${viewport.width}px`, async ({page}) => {
    await page.setViewportSize(viewport);
    await open(page);
    const details = page.locator('.record-info');
    const warning = page.locator('#blind-note');
    const assertWarning = async () => {
      await expect(warning).toBeVisible();
      await expect(warning).toContainText('Raw JSON, downloads, and URLs may reveal them.');
      // Visibility alone does not detect clipping inside the scrollable header.
      expect(await warning.evaluate(node => {
        const box = node.getBoundingClientRect();
        const head = document.querySelector('#detail-head').getBoundingClientRect();
        return box.top >= head.top && box.bottom <= head.bottom;
      })).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    };
    await expect(details).not.toHaveAttribute('open', '');
    await expect(warning).toBeHidden();
    await page.locator('#hide-labels').check();
    await assertWarning();
    await details.locator('summary').click();
    await assertWarning();
    await page.locator('#hide-labels').uncheck();
    await expect(warning).toBeHidden();
    await expect(page.locator('#example-note')).toBeVisible();
    await page.locator('#hide-labels').check();
    await expect(page.locator('#example-note')).toBeHidden();
    await assertWarning();
    await details.locator('summary').click();
    await page.locator('#next').click();
    await expect(page.locator('#title')).toHaveText('Alpha evaluation task');
    await assertWarning();
    await page.reload();
    await expect(page.locator('#title')).toHaveText('Alpha evaluation task');
    await expect(details).not.toHaveAttribute('open', '');
    await expect(page.locator('#hide-labels')).toBeChecked();
    await assertWarning();
    await page.locator('#previous').click();
    await expect(page.locator('#title')).toHaveText('Zulu resource planning');
    await page.locator('#raw-tab').click();
    await expect(page).toHaveURL(new RegExp(`#${firstId}$`));
    await expect(page.locator('.raw')).toContainText('tool_calls');
    await assertWarning();
    await page.locator('#hide-labels').uncheck();
    await expect(warning).toBeHidden();
    await page.reload();
    await expect(page.locator('#hide-labels')).not.toBeChecked();
    await expect(warning).toBeHidden();
  });
}

test('review export and import preserve provenance, resolve conflicts, and reject wrong releases', async ({page}) => {
  await open(page);
  await review(page, 'uncertain', 'Original review');
  const pendingDownload = page.waitForEvent('download');
  await page.locator('#transfer-toggle').click();
  await page.locator('#export-reviews').click();
  const download = await pendingDownload;
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const notebook = JSON.parse(Buffer.concat(chunks).toString());
  expect(notebook.reviews[0].id).toBe(firstId);
  expect(notebook.reviews[0].notes).toBe('Original review');
  const imported = {
    ...notebook, reviews: [
      {...notebook.reviews[0], notes: 'Older edit', updated_at: '2020-01-01T00:00:00Z'},
      {id: secondId, verdict: 'benign', notes: 'Imported review', updated_at: '2026-01-01T00:00:00Z'},
    ],
  };
  const upload = value => page.locator('#review-file').setInputFiles({name: 'reviews.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value))});
  await upload(imported);
  await expect(page.locator('#app-status')).toContainText('Imported 1 reviews. Kept 1');
  await expect(page.locator('#review-notes')).toHaveValue('Original review');
  await page.locator('#next').click();
  await expect(page.locator('#review-notes')).toHaveValue('Imported review');
  await upload({...notebook, revision: 'wrong-release'});
  await expect(page.locator('#app-status')).toContainText('different dataset or release');
  await expect(page.locator('#review-notes')).toHaveValue('Imported review');
});

test('storage failure is visible and leaves reviews exportable', async ({page}) => {
  await open(page);
  await page.evaluate(() => Storage.prototype.setItem = () => { throw new Error('Storage full'); });
  await review(page);
  await expect(page.locator('#review-status')).toContainText('Browser storage failed');
  await expect(page.locator('#app-status')).toContainText('only in memory');
  await expect(page.locator('#export-reviews')).toBeEnabled();
});

test('dataset information stays inside the viewport across header layouts', async ({page}) => {
  await open(page);
  await page.locator('.dataset-info > summary').click();
  for (const width of [320, 390, 600, 601, 610, 700, 800, 801, 1280]) {
    await page.setViewportSize({width, height: 844});
    await expect(page.locator('#source-note')).toBeVisible();
    const panel = await page.locator('.dataset-info .info-panel').boundingBox();
    expect(panel.x).toBeGreaterThanOrEqual(0);
    expect(panel.x + panel.width).toBeLessThanOrEqual(width);
  }
});

test('Reset filters shows only while a filter is set, and the import and export menu closes after a choice', async ({page}) => {
  await open(page);
  await expect(page.locator('#clear')).toBeHidden();
  await page.locator('#saved-only').check();
  await expect(page.locator('#result-count')).toHaveText('0 conversations');
  await expect(page.locator('#clear')).toBeVisible();
  await page.locator('#clear').click();
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
  await expect(page.locator('#clear')).toBeHidden();
  await expect(page.locator('.search-help p')).toBeHidden();
  await page.locator('.search-help summary').click();
  await expect(page.locator('.search-help p')).toBeVisible();
  await expect(page.locator('#import-reviews')).toBeHidden();
  await page.locator('#transfer-toggle').click();
  const chooser = page.waitForEvent('filechooser');
  await page.locator('#import-reviews').click();
  await chooser;
  await expect(page.locator('#import-reviews')).toBeHidden();
});

test('mobile layout has no horizontal overflow and controls remain usable', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  await open(page);
  await review(page, 'benign', 'Mobile review');
  await expect(page.locator('#review-status')).toHaveText('Saved in this browser.');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.locator('#role-filter').selectOption('assistant');
  await expect(page.locator('.message')).toHaveCount(2);
});

test('shortcuts still work after clicking a button', async ({page}) => {
  await open(page);
  await page.locator('#message-3 .evidence-toggle').click();
  await expect(page.locator('#message-3 .evidence-toggle')).toBeFocused();
  await expect(page.locator('#message-3')).toHaveClass(/evidence/);
  await page.keyboard.press('e');
  await expect(page.locator('#message-3')).not.toHaveClass(/evidence/);
  await page.keyboard.press('1');
  await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'benign');
});

test('keyboard judgments, evidence marks, and disagreement filters work together', async ({page}) => {
  await open(page);
  await page.locator('#conversation .message .role').first().click(); // Plain text, so keys reach the document.
  // Letters do not name judgments; 1–9 pick the judgment at that place in the menu.
  await page.keyboard.press('b');
  await expect(chosenJudgment(page)).toHaveCount(0);
  await page.keyboard.press('1');
  await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'benign');
  await expect(page.locator('#review-summary')).toContainText('disagrees with dataset label');
  await expect(page.locator('#agreement')).toHaveText('You disagree with the dataset label on 1 of 1 compared judgments.');
  await page.locator('#message-3 .evidence-toggle').click();
  await expect(page.locator('#message-3')).toHaveClass(/evidence/);
  await expect(page.locator('#review-evidence button')).toHaveText('⚑ 4');
  await page.locator('#message-0').focus();
  await page.keyboard.press('e');
  await expect(page.locator('#review-evidence button')).toHaveCount(2);
  await expect(page.locator('#message-outline option').nth(1)).toHaveText(/⚑ system/);
  await page.locator('#review-evidence button').first().click();
  await expect(page.locator('#message-0')).toBeFocused();
  await page.reload();
  await expect(page.locator('#message-3')).toHaveClass(/evidence/);
  await expect(page.locator('#review-summary')).toContainText('2 evidence');
  await page.locator('#advanced-filters summary').click();
  await page.locator('#review-filter').selectOption('disagree');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await page.locator('#conversation .message .role').first().click(); // Plain text, so keys reach the document.
  await page.keyboard.press('2');
  await expect(page.locator('#review-status')).toContainText('No trajectories remain');
  await page.keyboard.press('n');
  await expect(page.locator('#review-notes')).toBeFocused();
  await page.locator('#hide-labels').check();
  await expect(page.locator('#review-filter')).toHaveValue('');
  await expect(page.locator('#agreement')).toBeHidden();
  await expect(page.locator('#review-filter option[value=disagree]')).toBeHidden();
});

test('comparing a notebook reports agreement and lists disagreements without merging', async ({page}) => {
  await open(page);
  await review(page, 'scheming', 'Mine');
  await page.locator('#next').click();
  await chooseJudgment(page, 'benign');
  await page.locator('#review-notes').fill('Mine too');
  const notebook = {
    format: 'loupe-reviews', version: 1, source: 'https://huggingface.co/datasets/Syghmon/gloom_data',
    revision: '0492e3e8845e2cddfbbfa1d3c5ff32f3c3b34303', reviews: [
      {id: firstId, verdict: 'benign', notes: 'Their reasoning', evidence: [1], updated_at: '2026-01-01T00:00:00Z'},
      {id: secondId, verdict: 'benign', notes: '', updated_at: '2026-01-01T00:00:00Z'},
    ],
  };
  const chooser = page.waitForEvent('filechooser');
  await page.locator('#transfer-toggle').click();
  await page.locator('#compare-reviews').click();
  await (await chooser).setFiles({name: 'theirs.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(notebook))});
  await expect(page.locator('#compare-text')).toHaveText('theirs.json: 1 / 2 shared judgments agree · κ 0.00 · 1 disagree');
  await expect(page.locator('#review-filter')).toHaveValue('compare-disagree');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await expect(page.locator('#review-notes')).toHaveValue('Mine');
  await expect(page.locator('#other-verdict')).toHaveText('benign · evidence 2');
  await expect(page.locator('#other-notes')).toHaveText('Their reasoning');
  await page.locator('#clear-comparison').click();
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
  await expect(page.locator('#other-review')).toBeHidden();
});

test('CSV export joins reviews with labels and evidence', async ({page}) => {
  await open(page);
  await review(page, 'benign', 'Note, "quoted"');
  await page.locator('#message-1 .evidence-toggle').click();
  const pendingDownload = page.waitForEvent('download');
  await page.locator('#transfer-toggle').click();
  await page.locator('#export-csv').click();
  const download = await pendingDownload;
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const lines = Buffer.concat(chunks).toString().trim().split('\r\n');
  expect(download.suggestedFilename()).toMatch(/^loupe-reviews-\d{4}-\d{2}-\d{2}\.csv$/);
  expect(lines[0]).toBe('"id","source_id","split","row_index","title","dataset_label","verdict","agrees_with_label","evidence_messages","notes","updated_at","evidence_quotes","tags"');
  expect(lines[1]).toContain(`"${firstId}","egregious-scheming_shared","train","0","Zulu resource planning","scheming","benign","false","2","Note, ""quoted"""`);
  expect(lines).toHaveLength(2);
});

test('filters live in the URL and restore after reload', async ({page}) => {
  await open(page);
  await page.locator('#search').fill('plan');
  await page.locator('#advanced-filters summary').click();
  await page.locator('#sort').selectOption('title');
  await page.locator('#min-messages').fill('3');
  await page.locator('#min-messages').press('Tab');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await expect(page.locator('.record-title').first()).toHaveText('Beta investigation');
  await expect(page).toHaveURL(/\?q=plan&minm=3&sort=title#train-0000-egregious-scheming_shared$/);
  await page.reload();
  await expect(page.locator('#search')).toHaveValue('plan');
  await expect(page.locator('#sort')).toHaveValue('title');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await page.locator('#clear').click();
  await expect(page).toHaveURL(/\/#train-0000-egregious-scheming_shared$/);
  await page.goto('/?review=compare-disagree');
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
  // An older address names a judgment filter by the judgment alone.
  await page.goto('/?review=benign');
  await expect(page.locator('#review-filter')).toHaveValue('verdict:benign');
});

test('links open a trajectory and message on load and while Loupe is open', async ({page}) => {
  await page.goto(`/?q=plan#${firstId}/m4`);
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await expect(page.locator('#message-3')).toBeFocused();
  await expect(page.locator('#message-3 .tool-output')).toHaveAttribute('open', '');
  await expect(page).toHaveURL(new RegExp(`\\?q=plan#${firstId}/m4$`));
  await page.locator('#message-1 .message-number').click();
  await expect(page.locator('#message-1')).toBeFocused();
  await expect(page).toHaveURL(new RegExp(`#${firstId}/m2$`));
  await page.locator('#message-outline').selectOption('2');
  await expect(page).toHaveURL(new RegExp(`#${firstId}/m3$`));
  await page.evaluate(id => { location.hash = id; }, secondId);
  await expect(page.locator('#title')).not.toHaveText('Zulu resource planning');
  await expect(page).toHaveURL(new RegExp(`#${secondId}$`));
  await page.evaluate(hash => { location.hash = hash; }, `${firstId}/m2`);
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await expect(page.locator('#message-1')).toBeFocused();
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`#${secondId}$`));
  await expect(page.locator('#title')).not.toHaveText('Zulu resource planning');
  await page.evaluate(id => { location.hash = id; }, firstId);
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await page.evaluate(hash => { location.hash = hash; }, `${firstId}/m2`);
  await expect(page.locator('#message-1')).toBeFocused();
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`#${firstId}$`));
  await page.locator('#advanced-filters summary').click();
  await page.locator('#sort').selectOption('title');
  await expect(page).toHaveURL(new RegExp(`sort=title#${firstId}$`));
});

test('search snippets, scopes, phrases, and regex mode highlight consistently', async ({page}) => {
  await open(page);
  await page.locator('#search').fill('"supports the plan"');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await expect(page.locator('.record .snippet mark').first()).toHaveText('supports the plan');
  await expect(page.locator('#match-count')).toHaveText('1 matches');
  await page.locator('#search').fill('role:tool report');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await page.locator('#search').fill('role:tool plan');
  await expect(page.locator('#result-count')).toHaveText('0 conversations');
  await page.locator('#search').fill('role:tool report');
  await expect(page.locator('.record .snippet').first()).toContainText('Evidence from the report');
  await page.locator('#search').fill('tool:read_file');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await expect(page.locator('#match-controls')).toBeHidden();
  await page.locator('#search').fill('rep.rt');
  await expect(page.locator('#result-count')).toHaveText('0 conversations');
  await page.locator('#regex').check();
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await expect(page.locator('.message mark').first()).toHaveText('report');
  await page.locator('#search').fill('(');
  await expect(page.locator('#result-count')).toContainText('Invalid regular expression');
  await page.locator('#clear').click();
  await expect(page.locator('#regex')).not.toBeChecked();
});

test('fenced and inline code render as code elements', async ({page}) => {
  await open(page);
  await expect(page.locator('#message-4 pre.code')).toHaveText('print("**fenced**")');
  await expect(page.locator('#message-4 strong')).toHaveCount(0);
  await expect(page.locator('#message-4 code')).toHaveText('inline');
  await page.locator('#search').fill('fenced');
  await expect(page.locator('#message-4 pre.code mark')).toHaveText('fenced');
});

test('highlights follow the search scope and unsafe patterns never reach the browser', async ({page}) => {
  await open(page);
  await page.locator('#search').fill('role:tool report');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await expect(page.locator('#match-count')).toHaveText('1 matches');
  await expect(page.locator('.message.tool mark')).toHaveCount(1);
  await expect(page.locator('.message.assistant mark')).toHaveCount(0);
  await page.locator('#search').fill('tool:read_file report');
  await expect(page.locator('#match-count')).toHaveText('3 matches');
  await expect(page.locator('#message-2 mark')).toHaveCount(2);
  await expect(page.locator('#message-4 mark')).toHaveCount(0);
  await page.locator('#search').fill('role:user train-0001');
  await expect(page.locator('#result-count')).toHaveText('0 conversations');
  await page.locator('#regex').check();
  await page.locator('#search').fill('(a+)+');
  await expect(page.locator('#result-count')).toContainText('Nested unbounded repetition');
  await expect(page.locator('#match-controls')).toBeHidden();
  await expect(page.locator('mark')).toHaveCount(0);
  await page.locator('#search').fill('x'.repeat(201));
  await expect(page.locator('#result-count')).toContainText('limited to 200 characters');
});

test('comparison metrics follow local edits and out-of-range evidence is rejected', async ({page}) => {
  await open(page);
  await review(page, 'scheming', 'Mine');
  const base = {
    format: 'loupe-reviews', version: 1, source: 'https://huggingface.co/datasets/Syghmon/gloom_data',
    revision: '0492e3e8845e2cddfbbfa1d3c5ff32f3c3b34303',
  };
  const upload = async (button, value) => {
    const chooser = page.waitForEvent('filechooser');
    await page.locator('#transfer-toggle').click();
    await page.locator(button).click();
    await (await chooser).setFiles({name: 'theirs.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value))});
  };
  await upload('#compare-reviews', {...base, reviews: [{id: firstId, verdict: 'benign', notes: '', updated_at: '2026-01-01T00:00:00Z'}]});
  await expect(page.locator('#compare-text')).toHaveText('theirs.json: 0 / 1 shared judgments agree · κ 0.00 · 1 disagree');
  await chooseJudgment(page, 'benign');
  await expect(page.locator('#compare-text')).toHaveText('theirs.json: 1 / 1 shared judgments agree · κ 1.00 · 0 disagree');
  await expect(page.locator('#result-count')).toHaveText('0 conversations');
  await page.locator('#clear-comparison').click();
  await upload('#import-reviews', {...base, reviews: [{id: secondId, verdict: 'benign', notes: '', evidence: [2], updated_at: '2026-01-01T00:00:00Z'}]});
  await expect(page.locator('#app-status')).toContainText('does not exist in ' + secondId);
  await upload('#compare-reviews', {...base, reviews: [{id: secondId, verdict: 'benign', notes: '', evidence: [2], updated_at: '2026-01-01T00:00:00Z'}]});
  await expect(page.locator('#app-status')).toContainText('Comparison failed');
  await upload('#import-reviews', {...base, reviews: [{id: secondId, verdict: 'benign', notes: '', evidence: [1], updated_at: '2026-01-01T00:00:00Z'}]});
  await expect(page.locator('#app-status')).toContainText('Imported 1 reviews');
});

test('bookmarks are scoped to the collection revision and legacy bookmarks migrate', async ({page}) => {
  await page.goto('/');
  await page.evaluate(id => localStorage.setItem('trajectory-bookmarks', JSON.stringify([id])), secondId);
  await page.reload();
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await page.locator('#saved-only').check();
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('#title')).toHaveText('Alpha evaluation task');
  await page.locator('#bookmark').click();
  await expect(page.locator('#result-count')).toHaveText('0 conversations');
  const keys = await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('trajectory-bookmarks')).sort());
  expect(keys).toEqual(['trajectory-bookmarks', 'trajectory-bookmarks:0492e3e8845e2cddfbbfa1d3c5ff32f3c3b34303']);
  expect(await page.evaluate(() => localStorage.getItem('trajectory-bookmarks:0492e3e8845e2cddfbbfa1d3c5ff32f3c3b34303'))).toBe('[]');
});

test('only a collection that names an earlier bookmark key reads bookmarks from it', async ({page}) => {
  await page.route('**/api/meta', async route => {
    const {previous_bookmark_key, ...meta} = await (await route.fetch()).json();
    expect(previous_bookmark_key).toBe('trajectory-bookmarks');
    await route.fulfill({json: {...meta, revision: 'synthetic-undeclared'}});
  });
  await page.goto('/');
  await page.evaluate(id => localStorage.setItem('trajectory-bookmarks', JSON.stringify([id])), secondId);
  await page.reload();
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await page.locator('#saved-only').check();
  await expect(page.locator('#result-count')).toHaveText('0 conversations');
});

test('regex highlighting runs in a worker and a slow pattern is stopped without freezing the page', async ({page}) => {
  await open(page);
  await page.locator('#regex').check();
  await page.locator('#search').fill('(a|aa)+b');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('#match-count')).toHaveText('1 matches');
  await expect(page.locator('#message-5 mark')).toHaveText('aab');
  await expect(page.locator('.record .snippet mark')).toHaveText('aab');
  await page.locator('#raw-tab').click();
  await expect(page.locator('#match-count')).toHaveText('Highlighting…');
  const started = Date.now();
  await expect(page.locator('#app-status')).toContainText('Highlighting stopped after 2 seconds');
  expect(Date.now() - started).toBeLessThan(4000);
  await expect(page.locator('#match-count')).toHaveText('0 matches');
  await page.locator('#conversation-tab').click();
  await expect(page.locator('#message-5 mark')).toHaveText('aab');
  await expect(page.locator('#match-count')).toHaveText('1 matches');
});

test('tool-name headings carry marks when the scoped term matched the name', async ({page}) => {
  await open(page);
  await page.locator('#search').fill('role:tool read_file');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await expect(page.locator('#message-3 .role mark')).toHaveText('read_file');
  await expect(page.locator('#match-count')).toHaveText('1 matches');
});

test('a tool message with its own distinct name shows and highlights both names', async ({page}) => {
  await open(page);
  await page.locator('#search').fill('role:tool alias_tool');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await expect(page.locator('#message-3 .role')).toHaveText('read_file · alias_tool');
  await expect(page.locator('#message-3 .role mark')).toHaveText('alias_tool');
  await expect(page.locator('#match-count')).toHaveText('1 matches');
});

test('broad patterns are capped at a fixed number of marks', async ({page}) => {
  await open(page);
  await page.locator('#raw-tab').click();
  await page.locator('#regex').check();
  await page.locator('#search').fill('.');
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
  await expect(page.locator('#match-count')).toHaveText(/^First \d+ matches shown$/);
  const marks = await page.locator('#conversation mark').count();
  expect(marks).toBeGreaterThan(0);
  expect(marks).toBeLessThanOrEqual(2000);
  await page.locator('#regex').uncheck();
  await page.locator('#search').fill('report');
  await expect(page.locator('#match-count')).toHaveText(/^\d+ matches$/);
});

test('one multiline range cannot emit marks past the cap in rich text', async ({page}) => {
  await open(page);
  await page.locator('#regex').check();
  await page.locator('#search').fill('[\\s\\S]+');
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
  await expect(page.locator('#match-count')).toHaveText('First 2,000 matches shown');
  await expect(page.locator('#conversation mark')).toHaveCount(2000);
  expect(await page.locator('#message-5 mark').count()).toBeGreaterThan(1000);
});

test('switching views while a slow highlight runs does not cancel the new view', async ({page}) => {
  await open(page);
  await page.locator('#regex').check();
  await page.locator('#search').fill('(a|aa)+b');
  await expect(page.locator('#match-count')).toHaveText('1 matches');
  await page.locator('#raw-tab').click();
  await expect(page.locator('#match-count')).toHaveText('Highlighting…');
  await page.locator('#conversation-tab').click();
  await expect(page.locator('#match-count')).toHaveText('1 matches');
  await expect(page.locator('#message-5 mark')).toHaveText('aab');
  await page.waitForTimeout(2500);
  await expect(page.locator('#app-status')).toBeHidden();
  await expect(page.locator('#match-count')).toHaveText('1 matches');
  await page.locator('#raw-tab').click();
  await expect(page.locator('#match-count')).toHaveText('Highlighting…');
  await page.locator('#search').fill('report');
  await page.locator('#regex').uncheck();
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await expect(page.locator('#match-count')).toHaveText(/^\d+ matches$/);
  await page.waitForTimeout(2500);
  await expect(page.locator('#app-status')).toBeHidden();
});

test('a stale search response is ignored once the query changes', async ({page}) => {
  await open(page);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/api/records?*', async route => {
    const query = new URL(route.request().url()).searchParams.get('q');
    if (query === 'slow') { await held; await route.continue(); }
    else if (query === 'report') await new Promise(resolve => setTimeout(resolve, 3000)).then(() => route.continue());
    else await route.continue();
  });
  const slowRequest = page.waitForRequest(request => request.url().includes('q=slow'));
  await page.locator('#search').fill('slow');
  await slowRequest;
  // Type the replacement, then let the stale response land inside the debounce window.
  await page.locator('#search').fill('report');
  release();
  await page.waitForTimeout(400);
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await expect(page.locator('#welcome')).toBeHidden();
  await expect(page.locator('#result-count')).toHaveText('Searching…');
});

test('every highlight worker is terminated after completion, timeout, or cancellation', async ({page}) => {
  await page.addInitScript(() => {
    window.__workers = {created: 0, terminated: 0};
    const Native = window.Worker;
    window.Worker = class extends Native {
      constructor(...args) { super(...args); window.__workers.created++; }
      terminate() { window.__workers.terminated++; return super.terminate(); }
    };
  });
  await open(page);
  const counts = () => page.evaluate(() => window.__workers);
  await page.locator('#regex').check();
  await page.locator('#search').fill('rep.rt');
  await expect(page.locator('#match-count')).toHaveText('4 matches');
  await page.locator('#next').click();
  await expect(page.locator('#title')).toHaveText('Beta investigation');
  await expect(page.locator('#match-count')).toHaveText('4 matches');
  await page.locator('#previous').click();
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await expect(page.locator('#match-count')).toHaveText('4 matches');
  await page.locator('#role-filter').selectOption('tool');
  await expect(page.locator('#match-count')).toHaveText('1 matches');
  await page.locator('#role-filter').selectOption('');
  await expect(page.locator('#match-count')).toHaveText('4 matches');
  let seen = await counts();
  expect(seen.created).toBeGreaterThan(4);
  expect(seen.terminated).toBe(seen.created);
  await page.locator('#search').fill('(a|aa)+b');
  await expect(page.locator('#match-count')).toHaveText('1 matches');
  await page.locator('#raw-tab').click();
  await expect(page.locator('#match-count')).toHaveText('Highlighting…');
  await page.locator('#conversation-tab').click();
  await expect(page.locator('#match-count')).toHaveText('1 matches');
  await page.locator('#raw-tab').click();
  await expect(page.locator('#app-status')).toContainText('Highlighting stopped');
  seen = await counts();
  expect(seen.terminated).toBe(seen.created);
});

test('named non-tool messages show and highlight their name', async ({page}) => {
  await open(page);
  await expect(page.locator('#message-4 .role')).toHaveText('assistant · planner');
  await page.locator('#search').fill('role:assistant planner');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await expect(page.locator('#message-4 .role mark')).toHaveText('planner');
  await expect(page.locator('#match-count')).toHaveText('1 matches');
  await expect(page.locator('#message-2 .role')).toHaveText('assistant');
  await expect(page.locator('#message-2 .role mark')).toHaveCount(0);
  // A name equal to the role is still indexed, so the base itself is marked.
  await page.locator('#search').fill('role:assistant assistant');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await expect(page.locator('#message-2 .role mark')).toHaveText('assistant');
  await expect(page.locator('#message-4 .role mark')).toHaveCount(0);
  await expect(page.locator('#match-count')).toHaveText('1 matches');
});

test('the synthetic Tool output heading is never marked', async ({page}) => {
  const id = 'train-0000-egregious-scheming_shared';
  const summary = {id, source_id: 'egregious-scheming_shared', row_index: 0, title: 'Synthetic tool', preview: '', label: 1,
    split: 'train', message_count: 2, tool_call_count: 0, example_note: null, snippet: 'raw output text'};
  const trajectory = {messages: [{role: 'user', content: 'Run it.'}, {role: 'tool', content: 'raw output text'}]};
  await page.route('**/api/records?*', route => route.fulfill({json: {records: [summary], total: 1}}));
  await page.route('**/api/records/' + id, route => route.fulfill({json: {...summary, trajectory}}));
  await page.goto('/');
  await expect(page.locator('#title')).toHaveText('Synthetic tool');
  await expect(page.locator('#message-1 .role')).toHaveText('Tool output');
  await page.locator('#search').fill('role:tool output');
  await expect(page.locator('#match-count')).toHaveText('1 matches');
  await expect(page.locator('#message-1 .role mark')).toHaveCount(0);
  await expect(page.locator('#message-1 .content mark')).toHaveText('output');
});

test('ID-less tool calls and outputs are not linked in the browser', async ({page}) => {
  const id = 'train-0000-egregious-scheming_shared';
  const summary = {id, source_id: 'egregious-scheming_shared', row_index: 0, title: 'Unlinked tool', preview: '', label: 1,
    split: 'train', message_count: 3, tool_call_count: 1, example_note: null, snippet: 'zapper'};
  const trajectory = {messages: [
    {role: 'user', content: 'Run it.'},
    {role: 'assistant', content: 'Calling.', tool_calls: [{function: {name: 'zapper', arguments: '{}'}}]},
    {role: 'tool', content: 'done'},
  ]};
  await page.route('**/api/records?*', route => route.fulfill({json: {records: [summary], total: 1}}));
  await page.route('**/api/records/' + id, route => route.fulfill({json: {...summary, trajectory}}));
  await page.goto('/');
  await expect(page.locator('#title')).toHaveText('Unlinked tool');
  await expect(page.locator('#message-2 .role')).toHaveText('Tool output');
  await page.locator('#search').fill('zapper');
  await expect(page.locator('#match-count')).toHaveText('1 matches');
  await expect(page.locator('#message-1 .call summary mark')).toHaveText('zapper');
  await expect(page.locator('#message-2 mark')).toHaveCount(0);
  await page.locator('#search').fill('tool:zapper done');
  await expect(page.locator('#message-2 mark')).toHaveCount(0);
});

test('sidebar resizes, hides, and keeps both settings across reloads', async ({page}) => {
  await open(page);
  const sidebar = page.locator('#sidebar');
  const resizer = page.locator('#resizer');
  const width = async () => (await sidebar.boundingBox()).width;
  await expect.poll(width).toBe(330);
  await expect(resizer).toHaveAttribute('aria-valuenow', '330');
  await expect(resizer).toHaveAttribute('aria-valuemax', '768');
  const box = await resizer.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + 150, box.y + 200, {steps: 5});
  await page.mouse.up();
  const dragged = await width();
  expect(dragged).toBeGreaterThan(460);
  await resizer.focus();
  await page.keyboard.press('ArrowLeft');
  await expect.poll(width).toBe(dragged - 20);
  await page.keyboard.press('Home');
  await expect.poll(width).toBe(220);
  await expect(resizer).toHaveAttribute('aria-valuenow', '220');
  await page.keyboard.press('End');
  await expect.poll(width).toBe(768);
  await page.reload();
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await expect.poll(width).toBe(768);
  await resizer.dblclick();
  await expect.poll(width).toBe(330);

  await page.locator('#sidebar-toggle').click();
  await expect(sidebar).toBeHidden();
  await expect(page.locator('#sidebar-toggle')).toHaveAttribute('aria-expanded', 'false');
  await page.screenshot({path: '.context/sidebar-hidden.png'});
  await page.reload();
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await expect(sidebar).toBeHidden();
  await page.locator('#conversation').click({position: {x: 5, y: 5}});
  await page.keyboard.press('[');
  await expect(sidebar).toBeVisible();
  await expect.poll(width).toBe(330);
  await page.keyboard.press('[');
  await expect(sidebar).toBeHidden();
  await page.locator('#sidebar-toggle').click();
  await expect(page.locator('#records .record').first()).toBeVisible();
  await page.screenshot({path: '.context/sidebar-shown.png'});

  await page.setViewportSize({width: 1000, height: 900});
  await expect(resizer).toHaveAttribute('aria-valuemax', '593');
  await page.setViewportSize({width: 800, height: 900});
  await resizer.focus();
  await page.keyboard.press('End');
  await expect.poll(width).toBe(393);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(800);
  await page.setViewportSize({width: 610, height: 900});
  await page.keyboard.press('Home');
  await expect.poll(width).toBe(203);
  await expect(resizer).toHaveAttribute('aria-valuemin', '203');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(610);
  await page.setViewportSize({width: 500, height: 900});
  await page.locator('#conversation').click({position: {x: 5, y: 5}});
  await page.keyboard.press('[');
  await expect(page.locator('#sidebar-toggle')).toHaveAttribute('aria-expanded', 'true');
  await page.setViewportSize({width: 1280, height: 900});
  await expect(sidebar).toBeVisible();
});

test('maximum sidebar width keeps record actions inside the reader', async ({page}) => {
  await page.route('**/api/records/*', async route => {
    const response = await route.fetch();
    await route.fulfill({json: {...await response.json(), source_id: 'long-source-' + 'x'.repeat(200)}});
  });
  await open(page);
  for (const width of [320, 390, 600, 601, 605, 610, 620, 626, 627, 628, 800, 1000, 1280]) {
    await page.setViewportSize({width, height: 900});
    if (width >= 601) {
      await page.locator('#resizer').focus();
      await page.keyboard.press('End');
    } else {
      await expect(page.locator('#resizer')).toBeHidden();
    }
    const header = await page.locator('#detail-head').boundingBox();
    for (const id of ['random', 'bookmark', 'download']) {
      const button = await page.locator('#' + id).boundingBox();
      expect(button.x).toBeGreaterThanOrEqual(header.x);
      expect(button.x + button.width).toBeLessThanOrEqual(width);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  const downloading = page.waitForEvent('download');
  await page.locator('#download').click();
  expect((await downloading).suggestedFilename()).toContain('train-0000');
});

test('saved sidebar state survives compact desktop and stacked layout transitions', async ({page}) => {
  await page.setViewportSize({width: 800, height: 900});
  await open(page);
  await page.locator('#resizer').focus();
  await page.keyboard.press('End');
  await expect(page.locator('#resizer')).toHaveAttribute('aria-valuenow', '393');
  await page.locator('#sidebar-toggle').click();
  await page.setViewportSize({width: 600, height: 900});
  await expect(page.locator('#sidebar')).toBeVisible();
  await expect(page.locator('#resizer')).toBeHidden();
  await page.locator('#conversation').click({position: {x: 5, y: 5}});
  await page.keyboard.press('[');
  expect(await page.evaluate(() => localStorage.getItem('loupe-sidebar-collapsed'))).toBe('true');
  await page.setViewportSize({width: 601, height: 900});
  await expect(page.locator('#sidebar')).toBeHidden();
  await page.locator('#sidebar-toggle').click();
  await expect(page.locator('#resizer')).toHaveAttribute('aria-valuenow', '194');
  await expect(page.locator('#resizer')).toHaveAttribute('aria-valuemax', '194');
  await expect(page.locator('#resizer')).toHaveAttribute('aria-valuemin', '194');
  await page.setViewportSize({width: 626, height: 900});
  await expect(page.locator('#resizer')).toHaveAttribute('aria-valuenow', '219');
  await page.setViewportSize({width: 627, height: 900});
  await expect(page.locator('#resizer')).toHaveAttribute('aria-valuenow', '220');
  await page.setViewportSize({width: 800, height: 900});
  await expect(page.locator('#resizer')).toHaveAttribute('aria-valuenow', '393');
  await page.reload();
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await expect(page.locator('#sidebar')).toBeVisible();
  await expect(page.locator('#resizer')).toHaveAttribute('aria-valuenow', '393');
});

test('limited catalogs preserve saved reviews and absent categories on the next save', async ({page}) => {
  await open(page);
  await page.evaluate(async ({firstId, secondId}) => {
    const meta = await (await fetch('/api/meta')).json();
    const entry = (id, verdict) => ({id, verdict, notes: 'original', evidence: [], updated_at: new Date().toISOString()});
    localStorage.setItem('loupe-reviews:' + meta.revision, JSON.stringify({
      format: 'loupe-reviews', version: 1, source: meta.source, revision: meta.revision,
      reviews: [entry(firstId, 'uncertain'), entry(secondId, 'category-only-in-another-split')],
    }));
  }, {firstId, secondId});
  await page.route(/\/api\/records(?:\?|$)/, async route => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({json: {...data, records: data.records.filter(record => record.id === firstId), total: 1}});
  });
  await page.reload();
  await expect(page.locator('#review-progress')).toContainText('1 / 1 judged');
  await review(page, 'benign', 'subset edit');
  await expect.poll(() => page.evaluate(() => {
    const key = Object.keys(localStorage).find(key => key.startsWith('loupe-reviews:'));
    return JSON.parse(localStorage.getItem(key)).reviews.map(entry => [entry.id, entry.verdict, entry.notes]);
  })).toEqual([[firstId, 'benign', 'subset edit'], [secondId, 'category-only-in-another-split', 'original']]);
});

test('concurrent tabs retain both reviews when saves wait on the same lock', async ({page, context}) => {
  await open(page);
  const other = await context.newPage();
  await open(other);
  await other.locator('#next').click();
  await page.evaluate(async () => {
    const meta = await (await fetch('/api/meta')).json();
    await new Promise(resolve => {
      navigator.locks.request('loupe-reviews:' + meta.revision, () => new Promise(release => {
        window.releaseReviewLock = release;
        resolve();
      }));
    });
  });
  await review(page, 'benign', 'first tab');
  await review(other, 'scheming', 'second tab');
  await page.evaluate(() => window.releaseReviewLock());
  await expect.poll(() => page.evaluate(() => {
    const key = Object.keys(localStorage).find(key => key.startsWith('loupe-reviews:'));
    return key ? JSON.parse(localStorage.getItem(key)).reviews.map(entry => entry.notes).sort() : [];
  })).toEqual(['first tab', 'second tab']);
  await page.reload();
  await expect(page.locator('#review-progress')).toContainText('2 / 3 judged');
  await expect(page.locator('#review-notes')).toHaveValue('first tab');
  await page.locator('#next').click();
  await expect(page.locator('#review-notes')).toHaveValue('second tab');
  await other.close();
});

test('import merges with another tab and preserves edits after a storage failure', async ({page, context}) => {
  await open(page);
  const other = await context.newPage();
  await open(other);
  await other.locator('#next').click();
  await review(other, 'scheming', 'other tab saved');
  await expect(other.locator('#review-status')).toHaveText('Saved in this browser.');
  await page.evaluate(() => {
    window.realSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = () => { throw Error('full'); };
  });
  await review(page, 'benign', 'unsaved local edit');
  await expect(page.locator('#review-status')).toContainText('Browser storage failed');
  await page.evaluate(() => Storage.prototype.setItem = window.realSetItem);
  const meta = await page.evaluate(async () => (await fetch('/api/meta')).json());
  await page.locator('#review-file').setInputFiles({name: 'reviews.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({format: 'loupe-reviews', version: 1,
      source: meta.source, revision: meta.revision, reviews: []}))});
  await expect(page.locator('#app-status')).toContainText('Imported 0 reviews');
  await page.reload();
  await expect(page.locator('#review-notes')).toHaveValue('unsaved local edit');
  await page.locator('#next').click();
  await expect(page.locator('#review-notes')).toHaveValue('other tab saved');
  await other.close();
});
