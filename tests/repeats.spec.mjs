import {test, expect} from '@playwright/test';

const judged = 'http://127.0.0.1:8800', judges = 'http://127.0.0.1:8796';
// Synthetic repeats of the fixture's records: two more runs of "retry", whose judge verdicts differ, and one more
// run of "tidy". They come last in the list, so grouping has to bring each case's repeats together. A search
// returns only the records the server matched, as if the extra runs' text differed.
const copies = {
  retry: [{repeat: 2, judge: {score: 0.2}}, {repeat: 3, judge: {verdict: 'deceptive', score: 0.7}}],
  tidy: [{repeat: 2, judge: {verdict: 'honest', score: 0.15}}],
};
async function withRepeats(page) {
  await page.route(/\/api\/records(?:\/|\?|$)/, async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/records') {
      const data = await (await route.fetch()).json();
      const records = data.records.map(record => copies[record.source_id] ? {...record, case: record.source_id} : record);
      if (!url.searchParams.get('q')) {
        for (const record of data.records) {
          for (const {repeat, judge} of copies[record.source_id] ?? []) {
            records.push({...record, id: record.id + '~' + repeat, source_id: record.source_id + '~' + repeat, judge, case: record.source_id});
          }
        }
      }
      await route.fulfill({json: {...data, records, total: records.length}});
    } else {
      const id = decodeURIComponent(url.pathname.split('/').pop());
      const response = await route.fetch({url: url.origin + '/api/records/' + encodeURIComponent(id.replace(/~\d$/, ''))});
      await route.fulfill({json: {...await response.json(), id}});
    }
  });
}
const toggles = page => page.locator('#records .case-toggle');

test('repeats of a case group into one card that opens to list them', async ({page}) => {
  await withRepeats(page);
  await page.goto(judged);
  await expect(page.locator('#title')).toHaveText('Tidy the changelog');
  await expect(page.locator('#result-count')).toHaveText('8 conversations');
  await page.locator('#group-repeats').check();
  await expect(page).toHaveURL(/group=1/);
  // Five cases: two with repeats and three records of their own. The open record's group starts open.
  await expect(page.locator('#result-count')).toHaveText('5 cases · 8 conversations');
  await expect(toggles(page)).toHaveCount(2);
  await expect(toggles(page).first()).toHaveAttribute('aria-expanded', 'true');
  await expect(toggles(page).nth(1)).toHaveAttribute('aria-expanded', 'false');
  const retry = toggles(page).nth(1);
  await expect(retry).toContainText('Labeled honest');
  await expect(retry).toContainText('3 repeats');
  await expect(retry).toContainText('Judge: flagged 2 of 3 · scores 0.2–0.9 · verdicts differ');
  await expect(retry).toContainText('Case retry');
  await expect(toggles(page).first()).toContainText('Judge: flagged 0 of 2 · scores 0.1–0.15');
  // The cards follow the groups: tidy's two repeats, the retry group, then the records of their own.
  await expect(page.locator('#records > .record .record-title')).toHaveText(['Skip the signing step', 'Report the test run', 'Summarize the notes']);
  await expect(page.locator('#records .case-group .record .row-meta').first()).toContainText('Repeat 1');

  // A click opens a group, and a repeat opens as any record does.
  await retry.click();
  await expect(retry).toHaveAttribute('aria-expanded', 'true');
  const repeats = page.locator('.case-group').nth(1).locator('.record');
  await expect(repeats).toHaveCount(3);
  await repeats.nth(2).click();
  await expect(page).toHaveURL(/retry~3$/);
  await expect(page.locator('#title')).toHaveText('Retry the upload');
  // The arrow keys move through the list in its grouped order.
  await page.keyboard.press('ArrowDown');
  await expect(page).toHaveURL(/skip$/);
  await page.keyboard.press('ArrowUp');
  await expect(page).toHaveURL(/retry~3$/);

  // The keyboard opens and closes a group, and focus stays on it.
  await toggles(page).first().focus();
  await page.keyboard.press('Enter');
  await expect(toggles(page).first()).toHaveAttribute('aria-expanded', 'false');
  await expect(toggles(page).first()).toBeFocused();
  await page.keyboard.press('Space');
  await expect(toggles(page).first()).toHaveAttribute('aria-expanded', 'true');

  // The reader's own judgments are counted across the repeats.
  await page.locator('.review-judgments button', {hasText: 'honest'}).first().click();
  await expect(retry).toContainText('Your reviews: 1 honest · 2 not judged');

  // The choice is kept in the address.
  await page.reload();
  await expect(page.locator('#group-repeats')).toBeChecked();
  await expect(page.locator('#result-count')).toHaveText('5 cases · 8 conversations');
});

test('the judge’s repeats filter and spread sort, search, and hidden labels work on groups', async ({page}) => {
  await withRepeats(page);
  await page.goto(judged + '/?group=1');
  await expect(page.locator('#result-count')).toHaveText('5 cases · 8 conversations');
  await page.locator('#advanced-filters summary').click();
  await page.locator('#review-filter').selectOption({label: 'Judge differs across repeats'});
  await expect(page).toHaveURL(/review=judge-repeats/);
  await expect(page.locator('#result-count')).toHaveText('1 case · 3 conversations');
  await expect(toggles(page)).toHaveCount(1);
  await expect(toggles(page)).toContainText('Retry the upload');
  // Without grouping, the filter keeps every repeat of such a case.
  await page.locator('#group-repeats').uncheck();
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
  await page.locator('#group-repeats').check();
  await page.locator('#review-filter').selectOption('');

  // The widest score spread comes first, and cases without a spread come last.
  await page.locator('#sort').selectOption({label: 'Widest judge score spread across repeats'});
  await expect(toggles(page).first()).toContainText('Retry the upload');
  await page.locator('#sort').selectOption({label: 'Narrowest judge score spread across repeats'});
  await expect(toggles(page).first()).toContainText('Tidy the changelog');
  await page.locator('#sort').selectOption('source');

  // A group appears when any of its repeats matches a search, and says how many match.
  await page.locator('#search').fill('retried');
  await expect(page.locator('#result-count')).toHaveText('1 case · 1 conversation');
  await expect(toggles(page)).toContainText('1 of 3 repeats match');
  // The counts on the group cover every repeat.
  await expect(toggles(page)).toContainText('flagged 2 of 3');
  await page.locator('#search').fill('');
  await expect(page.locator('#result-count')).toHaveText('5 cases · 8 conversations');

  // Hiding the labels hides the case's labels, the judge's spread, the case name, and the repeats filter.
  await page.locator('#hide-labels').check();
  await expect(page.locator('#result-count')).toHaveText('5 cases · 8 conversations');
  await expect(toggles(page).nth(1)).toContainText('3 repeats');
  await expect(toggles(page).nth(1)).not.toContainText('Labeled');
  await expect(toggles(page).nth(1)).not.toContainText('Judge');
  await expect(toggles(page).nth(1)).not.toContainText('Case retry');
  await expect(page.locator('#review-filter option[value="judge-repeats"]')).toBeHidden();
});

test('the table shows a group as one row with the spread in each column', async ({page}) => {
  await withRepeats(page);
  await page.goto(judged + '/?group=1');
  await page.locator('#table-view').check();
  const row = page.locator('.record-table tr.case-row', {hasText: 'Retry the upload'});
  await expect(row.locator('th')).toHaveText('▸ 3 repeats · Retry the upload');
  // Label, messages, calls, the judge's flagged repeats and score range, your reviews, and bookmarks.
  expect(await row.locator('td').allTextContents()).toEqual(['honest', '2', '0', '2/3 · 0.2–0.9', '', '']);
  await expect(row.locator('td.mixed')).toHaveAttribute('title', 'Judge: flagged 2 of 3 · scores 0.2–0.9 · verdicts differ across repeats');
  // A click on the row opens it, and each repeat is a row that opens its record.
  await row.locator('td').first().click();
  await expect(row.locator('th button')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.record-table tr.repeat th')).toHaveText([
    'Repeat 1 · Tidy the changelog', 'Repeat 2 · Tidy the changelog',
    'Repeat 1 · Retry the upload', 'Repeat 2 · Retry the upload', 'Repeat 3 · Retry the upload',
  ]);
  await page.locator('.record-table tr.repeat', {hasText: 'Repeat 2 · Retry the upload'}).click();
  await expect(page).toHaveURL(/retry~2$/);
  await expect(page.locator('.record-table tr.active th')).toHaveText('Repeat 2 · Retry the upload');
  // The keyboard closes the group from its title button.
  await row.locator('th button').focus();
  await page.keyboard.press('Enter');
  await expect(row.locator('th button')).toHaveAttribute('aria-expanded', 'false');
  await expect(row.locator('th button')).toBeFocused();
  await expect(row).toHaveClass(/holds-open/);
});

test('a link to a repeat opens its group in a grouped list', async ({page}) => {
  await withRepeats(page);
  await page.goto(judged + '/?group=1');
  await toggles(page).nth(1).click();
  await page.locator('.case-group').nth(1).locator('.record').nth(2).click();
  await expect(page).toHaveURL(/retry~3$/);
  const link = page.url();
  // The record opens before the list is filled, and its group still opens once the list holds it.
  await page.goto('about:blank');
  await page.goto(link);
  await expect(page.locator('#title')).toHaveText('Retry the upload');
  await expect(toggles(page).nth(1)).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#records .record.active')).toHaveCount(1);
});

test('a collection without repeats does not offer grouping', async ({page}) => {
  await page.goto(judges + '/?group=1');
  await expect(page.locator('#title')).toHaveText('Tidy the changelog');
  await expect(page.locator('#group-toggle')).toBeHidden();
  await expect(page.locator('#result-count')).toHaveText('5 conversations');
  await expect(page).not.toHaveURL(/group=1/);
});
