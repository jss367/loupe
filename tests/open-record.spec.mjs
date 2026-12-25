import {test, expect} from '@playwright/test';
import {openReview, reviewStored} from './review-panel.mjs';

// Which record the reader has open: a filter, a reload, or a redraw of the list must not swap it for another one,
// and a click on a record must open it.
const firstId = 'train-0000-egregious-scheming_shared';
const secondId = 'train-0001-egregious-scheming_shared';
const thirdId = 'train-0002-egregious-scheming_shared';
const judged = 'http://127.0.0.1:8800';
const title = page => page.locator('#title');
const card = (page, text) => page.locator('#records .record', {hasText: text});

// Holds the detail of one record until `release` is called, as a long trajectory holds it, and lists every detail
// the page asked for.
async function holdDetail(page, id) {
  const asked = [];
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/api/records/*', async route => {
    const name = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop());
    asked.push(name);
    if (name === id) await held;
    await route.continue();
  });
  return {asked, release};
}

test('a sort or a search changed while a record loads keeps that record', async ({page}) => {
  await page.goto('/');
  await expect(title(page)).toHaveText('Zulu resource planning');
  await page.locator('#advanced-filters > summary').click();
  const {asked, release} = await holdDetail(page, thirdId);
  await card(page, 'Beta investigation').click();
  await expect(page.locator('#welcome')).toContainText('Loading trajectory');
  // The new order puts another record first, and the list still holds the one being opened.
  await page.locator('#sort').selectOption('title');
  await expect(page.locator('#records .record .record-title')).toHaveText(['Alpha evaluation task', 'Beta investigation', 'Zulu resource planning']);
  await page.locator('#search').fill('evidence');
  await expect(page).toHaveURL(/q=evidence.*sort=title|sort=title.*q=evidence/);
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
  await expect(card(page, 'Beta investigation')).toHaveAttribute('aria-pressed', 'true');
  release();
  await expect(title(page)).toHaveText('Beta investigation');
  await expect(page).toHaveURL(new RegExp('#' + thirdId + '$'));
  // The record was asked for once, and no other record was opened in its place.
  expect(asked).toEqual([thirdId]);
});

test('a record whose detail arrives after another was opened is dropped', async ({page}) => {
  await page.goto('/');
  await expect(title(page)).toHaveText('Zulu resource planning');
  await page.locator('#advanced-filters > summary').click();
  const {release} = await holdDetail(page, thirdId);
  await card(page, 'Beta investigation').click();
  await page.locator('#sort').selectOption('title');
  await card(page, 'Alpha evaluation task').click();
  await expect(title(page)).toHaveText('Alpha evaluation task');
  release();
  await page.locator('#sort').selectOption('source');
  await expect(page.locator('#records .record .record-title').first()).toHaveText('Zulu resource planning');
  await expect(title(page)).toHaveText('Alpha evaluation task');
  await expect(page).toHaveURL(new RegExp('#' + secondId + '$'));
});

test('a record that failed to load is fetched again when the list is filtered, not replaced by the first one', async ({page}) => {
  await page.goto('/');
  await expect(title(page)).toHaveText('Zulu resource planning');
  await page.locator('#advanced-filters > summary').click();
  let fail = true;
  await page.route('**/api/records/' + thirdId, route => fail ? route.fulfill({status: 500, json: {error: 'Synthetic failure.'}}) : route.continue());
  await card(page, 'Beta investigation').click();
  await expect(page.locator('#welcome')).toContainText('Synthetic failure.');
  fail = false;
  await page.locator('#sort').selectOption('title');
  await expect(title(page)).toHaveText('Beta investigation');
});

test('a linked record that the address’s filters leave out stays open across a reload', async ({page}) => {
  await page.goto('/?review=unreviewed#' + secondId);
  await expect(title(page)).toHaveText('Alpha evaluation task');
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
  // The judgment takes the record out of the queue the address filters to. It stays open.
  await page.keyboard.press('1');
  await expect(page.locator('#review-status')).toContainText('no longer matches your filters');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await reviewStored(page, {id: secondId});
  await page.reload();
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await expect(title(page)).toHaveText('Alpha evaluation task');
  await expect(page).toHaveURL(new RegExp('\\?review=unreviewed#' + secondId + '$'));
  await expect(page.locator('#records .record[aria-pressed=true]')).toHaveCount(0);
  // Next opens the first record of the queue, as it did before the reload.
  await page.locator('#next').click();
  await expect(title(page)).toHaveText('Zulu resource planning');

  // A search the linked record does not match keeps it open too.
  await page.goto('/?q=investigation-only-term#' + thirdId);
  await expect(page.locator('#result-count')).toHaveText('0 conversations');
  await expect(title(page)).toHaveText('Beta investigation');
  await expect(page).toHaveURL(new RegExp('#' + thirdId + '$'));
  // A link to a record that does not exist opens the first record of the list, as before.
  await page.goto('/?review=unreviewed#no-such-record');
  await expect(title(page)).toHaveText('Zulu resource planning');
  await expect(page).toHaveURL(new RegExp('\\?review=unreviewed#' + firstId + '$'));
});

test('one click opens another record while a tag is being typed', async ({page}) => {
  await page.goto('/');
  await expect(title(page)).toHaveText('Zulu resource planning');
  await openReview(page);
  await page.locator('#review-tag-input').click();
  await page.keyboard.type('needs a second look');
  // Leaving the field saves the tag and redraws the list. The click that left it still opens the record.
  await card(page, 'Alpha evaluation task').click();
  await expect(title(page)).toHaveText('Alpha evaluation task');
  await reviewStored(page, {id: firstId, tags: ['needs a second look']});
  await expect(card(page, 'Zulu resource planning').locator('.record-tags .tag')).toHaveText(['needs a second look']);
  await expect(card(page, 'Alpha evaluation task').locator('.record-tags .tag')).toHaveCount(0);
  await expect(page.locator('#review-tags .tag')).toHaveCount(0);
});

test('one click opens another record after a number filter is typed', async ({page}) => {
  await page.goto('/');
  await expect(title(page)).toHaveText('Zulu resource planning');
  await page.locator('#advanced-filters > summary').click();
  // A number field reports its change when it loses the focus, which is during the press on the card.
  await page.locator('#min-messages').click();
  await page.locator('#min-messages').fill('1');
  await card(page, 'Alpha evaluation task').click();
  await expect(title(page)).toHaveText('Alpha evaluation task');
  await expect(page).toHaveURL(/minm=1/);
  await page.locator('#min-tools').click();
  await page.locator('#min-tools').fill('1');
  await card(page, 'Beta investigation').click();
  await expect(title(page)).toHaveText('Beta investigation');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  // The row of a table opens on one click as a card does.
  await page.locator('#table-view').check();
  await page.locator('#min-messages').click();
  await page.locator('#min-messages').fill('2');
  await page.locator('#records tr[data-id="' + firstId + '"] .row-open').click();
  await expect(title(page)).toHaveText('Zulu resource planning');
  await expect(page).toHaveURL(/minm=2/);
});

test('one click opens another record after a judge threshold is typed', async ({page}) => {
  await page.goto(judged + '/');
  await expect(title(page)).toHaveText('Tidy the changelog');
  if (!await page.locator('#judge-threshold').isVisible()) await page.locator('#judge-summary > summary').click();
  await page.locator('#judge-threshold').click();
  await page.locator('#judge-threshold').fill('0.3');
  await card(page, 'Retry the upload').click();
  await expect(title(page)).toHaveText('Retry the upload');
  await expect(page).toHaveURL(/jt=0\.3/);
});

// Leaving a field also redraws the review panel, the judge summary, the conversation, and the layer findings. A click
// that ends the edit lands on what the reader pressed, as it does on the list.
test('one click removes a tag or jumps to evidence while another tag is being typed', async ({page}) => {
  await page.goto('/');
  await expect(title(page)).toHaveText('Zulu resource planning');
  await openReview(page);
  await page.locator('#review-tag-input').fill('first look');
  await page.locator('#review-tag-input').press('Enter');
  await page.locator('#review-tag-input').fill('second look');
  await page.locator('#review-tags .tag', {hasText: 'first look'}).getByRole('button').click();
  await reviewStored(page, {id: firstId, tags: ['second look']});
  await expect(page.locator('#review-tags .tag')).toHaveText(['second look×']);
  await page.locator('#message-3 .evidence-toggle').click();
  await page.locator('#message-0').focus();
  await page.locator('#review-tag-input').fill('third look');
  await page.locator('#review-evidence button', {hasText: '⚑ 4'}).click();
  await expect(page.locator('#message-3')).toBeFocused();
  await reviewStored(page, {id: firstId, tags: ['second look', 'third look']});
});

test('one click opens a judge matrix count while a judge threshold is typed', async ({page}) => {
  await page.goto(judged + '/');
  await expect(title(page)).toHaveText('Tidy the changelog');
  if (!await page.locator('#judge-threshold').isVisible()) await page.locator('#judge-summary > summary').click();
  await page.locator('#judge-threshold').fill('0.3');
  await page.locator('#judge-matrix tbody button').first().click();
  await expect(page.locator('#advanced-filters')).toHaveAttribute('open', '');
  await expect(page.locator('#review-filter')).toHaveValue(/^judge:/);
  await expect(page).toHaveURL(/jt=0\.3/);
});

test('one click marks evidence in the conversation after a number filter is typed', async ({page}) => {
  await page.goto('/');
  await expect(title(page)).toHaveText('Zulu resource planning');
  await page.locator('#advanced-filters > summary').click();
  await page.locator('#min-messages').fill('1');
  await page.locator('#message-3 .evidence-toggle').click();
  await expect(page.locator('#message-3 .evidence-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(/minm=1/);
});

test('one click picks a histogram bar while a judge threshold is typed', async ({page}) => {
  await page.goto(judged + '/');
  await expect(title(page)).toHaveText('Tidy the changelog');
  if (!await page.locator('#judge-threshold').isVisible()) await page.locator('#judge-summary > summary').click();
  await page.locator('#judge-threshold').fill('0.3');
  const bar = page.locator('#score-bins button:not([disabled])').first();
  await bar.locator('i').last().click();
  await expect(bar).toHaveAttribute('aria-pressed', 'true');
});
