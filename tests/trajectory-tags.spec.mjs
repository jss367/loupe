import {test, expect} from '@playwright/test';
import {chooseJudgment, openReview, reviewStored} from './review-panel.mjs';

const firstId = 'train-0000-egregious-scheming_shared';
const secondId = 'train-0001-egregious-scheming_shared';
const thirdId = 'train-0002-egregious-scheming_shared';
const provenance = {format: 'loupe-reviews', version: 1, source: 'https://huggingface.co/datasets/Syghmon/gloom_data', revision: '0492e3e8845e2cddfbbfa1d3c5ff32f3c3b34303'};
async function open(page, path = '/') {
  await page.goto(path);
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
}
const stored = page => page.evaluate(() => {
  const key = Object.keys(localStorage).find(key => key.startsWith('loupe-reviews:'));
  return key ? JSON.parse(localStorage.getItem(key)).reviews : [];
});
const panelTags = page => page.locator('#review-tags .tag').evaluateAll(chips => chips.map(chip => chip.firstChild.textContent));
async function addTag(page, tag) {
  await page.locator('#review-tag-input').fill(tag);
  await page.locator('#review-tag-input').press('Enter');
}
async function download(page, button) {
  const pending = page.waitForEvent('download');
  await page.locator('#transfer-toggle').click();
  await page.locator(button).click();
  const chunks = [];
  for await (const chunk of await (await pending).createReadStream()) chunks.push(chunk);
  return Buffer.concat(chunks).toString();
}
async function chooseNotebook(page, button, notebook) {
  const chooser = page.waitForEvent('filechooser');
  await page.locator('#transfer-toggle').click();
  await page.locator(button).click();
  await (await chooser).setFiles({name: 'notebook.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(notebook))});
}

test('tags are typed, suggested, removed, saved with the review, and shown on cards and in the table', async ({page}) => {
  await open(page);
  await openReview(page);
  // The tag field has its own shortcut, and the shortcut list names it.
  await page.keyboard.press('#');
  await expect(page.locator('#review-tag-input')).toBeFocused();
  await page.keyboard.type('needs a second look');
  await page.keyboard.press('Enter');
  // The field keeps the focus, so another tag can follow, and a comma adds one too.
  await page.keyboard.type('odd tool use,');
  await expect(page.locator('#review-tag-input')).toBeFocused();
  await expect(page.locator('#review-tag-input')).toHaveValue('');
  expect(await panelTags(page)).toEqual(['needs a second look', 'odd tool use']);
  // A tag that differs only in case is already there.
  await addTag(page, 'Odd Tool Use');
  expect(await panelTags(page)).toEqual(['needs a second look', 'odd tool use']);
  await reviewStored(page, {id: firstId, tags: ['needs a second look', 'odd tool use']});
  await expect(page.locator('#review-summary')).toHaveText('Your review · No judgment · 2 tags');
  await expect(page.locator('.record.active .record-tags .tag')).toHaveText(['needs a second look', 'odd tool use']);
  // Escape leaves the field, so the shortcuts work again.
  await page.keyboard.press('Escape');
  await expect(page.locator('#review-tag-input')).not.toBeFocused();

  // Another trajectory suggests the tags already used in this dataset.
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#title')).toHaveText('Alpha evaluation task');
  await expect(page.locator('#review-tag-options option')).toHaveText(['needs a second look', 'odd tool use']);
  await chooseJudgment(page, 'benign');
  await page.locator('#review-notes').fill('Notes stay with the tags.');
  // Choosing a suggestion adds it at once. The browser reports the choice as an input that is not typing.
  await page.locator('#review-tag-input').evaluate(input => {
    input.value = 'odd tool use';
    input.dispatchEvent(new Event('input', {bubbles: true}));
  });
  await expect(page.locator('#review-tag-options option')).toHaveText(['needs a second look']);
  await reviewStored(page, {id: secondId, verdict: 'benign', notes: 'Notes stay with the tags.', tags: ['odd tool use']});
  // A notes edit keeps the tags, and the × removes one.
  await page.locator('#review-notes').fill('Edited notes.');
  await reviewStored(page, {id: secondId, notes: 'Edited notes.', tags: ['odd tool use']});
  await page.locator('#review-tags').getByRole('button', {name: 'Remove the tag odd tool use'}).click();
  await expect.poll(async () => (await stored(page)).find(entry => entry.id === secondId)).toEqual(
    expect.not.objectContaining({tags: expect.anything()}));
  expect((await stored(page)).find(entry => entry.id === secondId)).toMatchObject({verdict: 'benign', notes: 'Edited notes.'});
  await expect(page.locator('#review-tag-input')).toBeFocused();
  await addTag(page, 'odd tool use');
  await reviewStored(page, {id: secondId, tags: ['odd tool use']});
  // Backspace in the empty field removes the last tag.
  await addTag(page, 'temporary');
  await page.locator('#review-tag-input').press('Backspace');
  expect(await panelTags(page)).toEqual(['odd tool use']);

  // The table has a Tags column, which sorts by the tags.
  await page.locator('#table-view').check();
  await expect(page.locator('.record-table thead th').filter({hasText: 'Tags'})).toBeVisible();
  const tagCells = page.locator('.record-table tbody tr').locator('td:nth-last-child(2)');
  await expect(tagCells).toHaveText(['needs a second look, odd tool use', 'odd tool use', '']);
  await page.locator('.record-table thead button[data-sort="tags"]').click();
  await expect(page.locator('#sort')).toHaveValue('tags-asc');
  await expect(page.locator('.record-table tbody tr')).toHaveCount(3);
  await expect(page.locator('.record-table tbody tr').first()).toHaveAttribute('data-id', firstId);

  // Tags are the reviewer's own, so they stay while dataset labels are hidden.
  await page.locator('#table-view').uncheck();
  await page.locator('#hide-labels').check();
  await expect(page.locator('.badge')).toHaveCount(0);
  await expect(page.locator('.record-tags .tag')).toHaveCount(3);
  await expect(page.locator('#review-tags .tag')).toHaveText(['odd tool use×']);
});

test('the tag filter is kept in the address and combines with the other filters', async ({page}) => {
  await open(page);
  await openReview(page);
  await expect(page.locator('#tag-filter-row')).toBeHidden();
  await addTag(page, 'flagged');
  await page.locator('#next').click();
  await page.locator('#next').click();
  await expect(page.locator('#title')).toHaveText('Beta investigation');
  await addTag(page, 'flagged');
  await addTag(page, 'shorter');
  await reviewStored(page, {id: thirdId, tags: ['flagged', 'shorter']});
  await page.locator('#advanced-filters summary').click();
  await expect(page.locator('#tag-filter option')).toHaveText(['Any tag', 'flagged', 'shorter']);
  await page.locator('#tag-filter').selectOption('flagged');
  await expect(page.locator('.record')).toHaveCount(2);
  await expect(page).toHaveURL(/[?&]tag=flagged/);
  await expect(page.locator('#clear')).toBeVisible();
  await page.locator('#min-messages').fill('6');
  await page.locator('#min-messages').dispatchEvent('change');
  await expect(page.locator('.record')).toHaveCount(1);
  await expect(page.locator('.record .record-title')).toHaveText('Zulu resource planning');
  // A reload restores the tag filter from the address.
  await page.reload();
  await expect(page.locator('#tag-filter')).toHaveValue('flagged');
  await expect(page.locator('.record')).toHaveCount(1);
  await page.locator('#clear').click();
  await expect(page.locator('#tag-filter')).toHaveValue('');
  await expect(page.locator('.record')).toHaveCount(3);
});

test('notebooks and the CSV carry tags, imports merge them by edit time, and a compared notebook shows them', async ({page}) => {
  await open(page);
  await openReview(page);
  await addTag(page, '=formula-looking');
  await addTag(page, 'mine');
  await reviewStored(page, {id: firstId, tags: ['=formula-looking', 'mine']});
  const notebook = JSON.parse(await download(page, '#export-reviews'));
  expect(notebook.version).toBe(1);
  expect(notebook.reviews.find(entry => entry.id === firstId).tags).toEqual(['=formula-looking', 'mine']);
  const csv = await download(page, '#export-csv');
  const [header, row] = csv.split('\r\n');
  expect(header.endsWith(',"evidence_quotes","tags"')).toBe(true);
  expect(row.endsWith(',"","\'=formula-looking\nmine"')).toBe(true);

  // An import takes a newer review whole, and keeps a local review that is newer.
  await chooseNotebook(page, '#import-reviews', {...provenance, reviews: [
    {id: firstId, verdict: '', notes: '', evidence: [], tags: ['older'], updated_at: '2000-01-01T00:00:00.000Z'},
    {id: secondId, verdict: 'benign', notes: 'Imported.', evidence: [], tags: ['imported'], updated_at: '2026-01-01T00:00:00.000Z'},
  ]});
  await expect(page.locator('#app-status')).toContainText('Imported 1 reviews. Kept 1 local reviews');
  expect(await panelTags(page)).toEqual(['=formula-looking', 'mine']);
  await expect(page.locator('#tag-filter option')).toHaveText(['Any tag', '=formula-looking', 'imported', 'mine']);
  // A notebook with a malformed tag is rejected whole.
  await chooseNotebook(page, '#import-reviews', {...provenance, reviews: [
    {id: thirdId, verdict: '', notes: '', evidence: [], tags: [''], updated_at: '2026-01-01T00:00:00.000Z'},
  ]});
  await expect(page.locator('#app-status')).toContainText('invalid or duplicate review');

  // The compared notebook's tags appear below the reviewer's own.
  await chooseNotebook(page, '#compare-reviews', {...provenance, reviews: [
    {id: firstId, verdict: 'scheming', notes: 'Their notes.', evidence: [], tags: ['theirs', 'second'], updated_at: '2026-01-01T00:00:00.000Z'},
  ]});
  await expect(page.locator('#other-review')).toBeVisible();
  await expect(page.locator('#other-tags .tag')).toHaveText(['theirs', 'second']);
  expect(await panelTags(page)).toEqual(['=formula-looking', 'mine']);
});

test('tags saved in two tabs merge like the rest of the review', async ({page, context}) => {
  const other = await context.newPage();
  await open(page);
  await open(other);
  await openReview(page);
  await addTag(page, 'from the first tab');
  await reviewStored(page, {id: firstId, tags: ['from the first tab']});
  await other.locator('#next').click();
  await expect(other.locator('#title')).toHaveText('Alpha evaluation task');
  await openReview(other);
  await addTag(other, 'from the second tab');
  await reviewStored(other, {id: secondId, tags: ['from the second tab']});
  const reviews = await stored(page);
  expect(reviews.find(entry => entry.id === firstId).tags).toEqual(['from the first tab']);
  expect(reviews.find(entry => entry.id === secondId).tags).toEqual(['from the second tab']);
});

test('a bulk change reaches every filtered trajectory beyond the page, keeps notes, reports its count, and can be undone', async ({page}) => {
  // Sixty listed trajectories, so the list has two pages of cards. Only the first opens.
  await page.route(url => url.pathname === '/api/records', async route => {
    const data = await (await route.fetch()).json();
    const [first, ...rest] = data.records;
    const copies = Array.from({length: 57}, (_, n) => ({...rest[n % rest.length], id: 'copy-' + n, title: 'Copy ' + n}));
    await route.fulfill({json: {...data, records: [first, ...rest, ...copies]}});
  });
  await open(page);
  await expect(page.locator('#result-count')).toHaveText('60 conversations');
  await expect(page.locator('#page-count')).toHaveText('1 / 2');
  await chooseJudgment(page, 'scheming');
  await page.locator('#review-notes').fill('Kept through the bulk change.');
  await reviewStored(page, {id: firstId, verdict: 'scheming', notes: 'Kept through the bulk change.'});

  await page.locator('#transfer-toggle').click();
  await page.locator('#bulk-open').click();
  const dialog = page.locator('#bulk-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.locator('#bulk-scope')).toHaveText('The current filters match 60 trajectories, on 2 pages of the list. The change applies to every one of them.');
  await expect(page.locator('#bulk-apply')).toBeDisabled();
  await page.locator('#bulk-verdict').selectOption('uncertain');
  await expect(page.locator('#bulk-summary')).toHaveText('59 trajectories will get the judgment Uncertain. 1 trajectory with another judgment will keep it. Notes, evidence, and other tags are kept.');
  await page.locator('#bulk-tag').fill('batch one');
  await expect(page.locator('#bulk-summary')).toContainText('60 trajectories will get the tag “batch one”.');
  await expect(page.locator('#bulk-apply')).toHaveText('Change 60 reviews');
  // Cancel changes nothing.
  await page.locator('#bulk-cancel').click();
  await expect(dialog).toBeHidden();
  expect(await stored(page)).toHaveLength(1);

  await page.locator('#transfer-toggle').click();
  await page.locator('#bulk-open').click();
  await page.locator('#bulk-verdict').selectOption('uncertain');
  await page.locator('#bulk-tag').fill('batch one');
  await page.locator('#bulk-apply').click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#app-status')).toHaveText('Changed 60 reviews of 60 matching trajectories: set the judgment Uncertain on 59 and added the tag “batch one” to 60. ' +
    'Notes were kept. Choose Undo bulk change in the Import / export menu to reverse it.');
  let reviews = await stored(page);
  expect(reviews).toHaveLength(60);
  expect(reviews.find(entry => entry.id === 'copy-56')).toMatchObject({verdict: 'uncertain', tags: ['batch one'], notes: ''});
  expect(reviews.find(entry => entry.id === firstId)).toMatchObject({verdict: 'scheming', notes: 'Kept through the bulk change.', tags: ['batch one']});
  await expect(page.locator('#review-progress')).toHaveText('60 / 60 judged · saved in this browser');
  expect(await panelTags(page)).toEqual(['batch one']);

  // Edit one review after the change, then undo: that edit stays, and the rest return to what they were.
  await page.locator('#review-notes').fill('Edited after the bulk change.');
  await reviewStored(page, {id: firstId, notes: 'Edited after the bulk change.'});
  await page.locator('#transfer-toggle').click();
  await page.locator('#bulk-undo').click();
  await expect(page.locator('#app-status')).toHaveText('Undid the bulk change on 59 reviews. Kept 1 review edited since the change.');
  reviews = await stored(page);
  expect(reviews).toHaveLength(1);
  expect(reviews[0]).toMatchObject({id: firstId, verdict: 'scheming', notes: 'Edited after the bulk change.', tags: ['batch one']});
  await page.locator('#transfer-toggle').click();
  await expect(page.locator('#bulk-undo')).toBeHidden();
});
