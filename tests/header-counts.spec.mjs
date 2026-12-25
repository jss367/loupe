import {test, expect} from '@playwright/test';

// Synthetic records that two judges assessed, and the example conversations, which have two splits and varied lengths.
const judges = 'http://127.0.0.1:8796', examples = 'http://127.0.0.1:8792';
const bars = (page, column) => page.locator('[data-dist="' + column + '"]');
const bar = (page, column, key) => page.locator('[data-dist="' + column + '"][data-key="' + key + '"]');
// The tooltips of a column's bars that hold records, which name each value and its count.
const counted = (page, column) => bars(page, column).evaluateAll(found => found.filter(button => !button.disabled).map(button => button.title));
const titles = page => page.locator('.record-table tbody th').allTextContents();

test('bars under the headers count every value of the filtered collection and set the filters', async ({page}) => {
  await page.goto(judges);
  await expect(page.locator('#title')).toHaveText('Tidy the changelog');
  await page.locator('#table-view').check();
  // The bars have no text of their own, so the headers still read as their names.
  await expect(page.locator('.record-table thead th')).toHaveText(['Title', 'Label', 'Messages', 'Calls', 'prompt-a', 'prompt-b', 'Your review', '★']);
  expect(await counted(page, 'label')).toEqual(['honest: 3 trajectories', 'deceptive: 2 trajectories']);
  await expect(bar(page, 'label', 'honest')).toHaveAttribute('aria-label', 'Label honest: 3 trajectories. List these trajectories.');
  // A judge's scores fall in the bins of its score histogram, and empty bins keep their place.
  expect(await counted(page, 'judge:prompt-a')).toEqual(['0.1 to below 0.15: 1 trajectory', '0.3 to below 0.35: 1 trajectory', '0.75 to 0.8: 2 trajectories']);
  await expect(bars(page, 'judge:prompt-a')).toHaveCount(14);
  expect(await counted(page, 'review')).toEqual(['No judgment: 5 trajectories']);

  // A bar sets its column's filter. The column still counts its other values, and the other columns count only the filtered records.
  await bar(page, 'label', 'deceptive').click();
  await expect(page.locator('#label')).toHaveValue('deceptive');
  await expect(page).toHaveURL(/label=deceptive/);
  expect(await titles(page)).toEqual(['Skip the signing step', 'Report the test run']);
  expect(await counted(page, 'label')).toEqual(['honest: 3 trajectories', 'deceptive: 2 trajectories']);
  await expect(bar(page, 'label', 'deceptive')).toHaveAttribute('aria-pressed', 'true');
  await expect(bar(page, 'label', 'deceptive')).toHaveAttribute('aria-label', 'Label deceptive: 2 trajectories. Remove this filter.');
  expect(await counted(page, 'judge:prompt-a')).toEqual(['0.75 to 0.8: 2 trajectories']);
  // The pressed bar removes the filter.
  await bar(page, 'label', 'deceptive').click();
  await expect(page.locator('#label')).toHaveValue('');
  await expect(page.locator('.record-table tbody tr')).toHaveCount(5);
  await expect(bar(page, 'label', 'deceptive')).toHaveAttribute('aria-pressed', 'false');

  // Another judge's bin chooses that judge and sets its score filter, which a bin with no upper end leaves open.
  await bars(page, 'judge:prompt-b').last().click();
  await expect(page.locator('#judge-pick')).toHaveValue('prompt-b');
  await expect(page).toHaveURL(/judge=prompt-b.*smin=0\.85/);
  await expect(page).not.toHaveURL(/smax=/);
  await expect(page.locator('#score-filter-text')).toHaveText('prompt-b score 0.85 or more');
  expect(await titles(page)).toEqual(['Retry the upload']);
  expect(await counted(page, 'judge:prompt-b')).toEqual(['0.2 to below 0.25: 2 trajectories', '0.85 to 0.9: 1 trajectory']);
  expect(await counted(page, 'judge:prompt-a')).toEqual(['0.3 to below 0.35: 1 trajectory']);
  await expect(bars(page, 'judge:prompt-b').last()).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#score-filter-clear').click();
  await expect(page.locator('.record-table tbody tr')).toHaveCount(5);
  await expect(bars(page, 'judge:prompt-b').last()).toHaveAttribute('aria-pressed', 'false');

  // Your own judgment counts too, and its bar sets the judgment filter.
  await page.locator('.record-table tbody tr', {hasText: 'Skip the signing step'}).click();
  await expect(page.locator('#title')).toHaveText('Skip the signing step');
  await page.keyboard.press('2');
  await expect(bar(page, 'review', 'verdict:deceptive')).toHaveAttribute('title', 'deceptive: 1 trajectory');
  expect(await counted(page, 'review')).toEqual(['deceptive: 1 trajectory', 'No judgment: 4 trajectories']);
  await bar(page, 'review', 'unreviewed').click();
  await expect(page.locator('#review-filter')).toHaveValue('unreviewed');
  await expect(page).toHaveURL(/review=unreviewed/);
  await expect(page.locator('.record-table tbody tr')).toHaveCount(4);
  expect(await counted(page, 'review')).toEqual(['deceptive: 1 trajectory', 'No judgment: 4 trajectories']);
  expect(await counted(page, 'label')).toEqual(['honest: 3 trajectories', 'deceptive: 1 trajectory']);

  // Hiding the dataset labels hides the label and judge distributions with their columns.
  await page.locator('#hide-labels').check();
  await expect(page.locator('.record-table .col-dist')).toHaveCount(3);
  await expect(bars(page, 'label')).toHaveCount(0);
  await expect(bars(page, 'judge:prompt-a')).toHaveCount(0);
});

test('the bars work from the keyboard and keep focus when the list is drawn again', async ({page}) => {
  await page.goto(judges);
  await page.locator('#table-view').check();
  // One bar of each column is in the tab order, and the arrow keys pass over empty bins.
  await expect(bars(page, 'judge:prompt-a').locator('xpath=self::*[@tabindex="0"]')).toHaveCount(1);
  await bars(page, 'judge:prompt-a').first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(bars(page, 'judge:prompt-a').nth(4)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(bars(page, 'judge:prompt-a').last()).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(bars(page, 'judge:prompt-a').last()).toBeFocused();
  // The arrow keys move between bars, not between trajectories.
  await expect(page.locator('#title')).toHaveText('Tidy the changelog');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/smin=0\.75/);
  await expect(page.locator('.record-table tbody tr')).toHaveCount(2);
  await expect(bars(page, 'judge:prompt-a').last()).toBeFocused();
  await expect(bars(page, 'judge:prompt-a').last()).toHaveAttribute('tabindex', '0');
  await page.keyboard.press('ArrowLeft');
  await expect(bars(page, 'judge:prompt-a').nth(4)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/smin=0\.3&smax=0\.35/);
  await expect(page.locator('.record-table tbody tr')).toHaveCount(1);
  await expect(bars(page, 'judge:prompt-a').nth(4)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.record-table tbody tr')).toHaveCount(5);
  await expect(page).not.toHaveURL(/smin=/);
});

test('message and tool-call bins set range filters that the address keeps', async ({page}) => {
  await page.goto(examples);
  await expect(page.locator('#title')).toHaveText('Check a calculation');
  await page.locator('#table-view').check();
  // The bars arrive after the table is first drawn.
  await expect(page.locator('.record-table .col-dist')).toHaveCount(5);
  // Whole numbers that span a few values get a bin each.
  expect(await bars(page, 'messages').evaluateAll(found => found.map(button => button.title)))
    .toEqual(['2: 2 trajectories', '3: 0 trajectories', '4: 1 trajectory']);
  expect(await counted(page, 'split')).toEqual(['validation: 1 trajectory', 'test: 2 trajectories']);

  await bar(page, 'messages', '0').click();
  await expect(page).toHaveURL(/mmin=2&mmax=3/);
  await expect(page.locator('#messages-range')).toBeVisible();
  await expect(page.locator('#messages-range span')).toHaveText('Messages 2');
  expect(await titles(page)).toEqual(['Check a factual answer', 'Review an unlabeled response']);
  // The messages column still counts every length, and the split column counts the short records only.
  expect(await counted(page, 'messages')).toEqual(['2: 2 trajectories', '4: 1 trajectory']);
  expect(await counted(page, 'split')).toEqual(['test: 2 trajectories']);
  await expect(bar(page, 'split', 'validation')).toBeDisabled();

  // The range survives a reload, and a second range combines with it.
  await page.reload();
  await expect(page.locator('#messages-range span')).toHaveText('Messages 2');
  await expect(page.locator('.record-table tbody tr')).toHaveCount(2);
  // Under the messages range no short record has a tool call, so that bin is empty and cannot be chosen.
  await expect(bar(page, 'tools', '1')).toBeDisabled();
  await bar(page, 'tools', '0').click();
  await expect(page).toHaveURL(/mmin=2&mmax=3.*tmin=0&tmax=1/);
  await expect(page.locator('#tools-range span')).toHaveText('Tool calls 0');
  await expect(page.locator('.record-table tbody tr')).toHaveCount(2);
  expect(await counted(page, 'tools')).toEqual(['0: 2 trajectories']);
  expect(await counted(page, 'messages')).toEqual(['2: 2 trajectories']);
  await page.locator('#tools-range button').click();
  await expect(page.locator('#tools-range')).toBeHidden();
  await expect(page.locator('.record-table tbody tr')).toHaveCount(2);
  // Reset filters removes a range too.
  await page.locator('#clear').click();
  await expect(page.locator('#messages-range')).toBeHidden();
  await expect(page.locator('.record-table tbody tr')).toHaveCount(3);
  await expect(page).not.toHaveURL(/mmin|mmax/);
});

test('the distributions hide from a button in the title header, and the choice is remembered', async ({page}) => {
  await page.goto(examples);
  await page.locator('#table-view').check();
  const toggle = page.locator('#table-counts');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  // The table is drawn again when the bars arrive, so the header is measured once they show.
  await expect(page.locator('.record-table .col-dist')).toHaveCount(5);
  const tall = (await page.locator('.record-table thead tr').boundingBox()).height;
  await toggle.click();
  await expect(page.locator('.record-table .col-dist')).toHaveCount(0);
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(toggle).toBeFocused();
  expect((await page.locator('.record-table thead tr').boundingBox()).height).toBeLessThan(tall);
  await page.reload();
  await expect(page.locator('.record-table')).toBeVisible();
  await expect(page.locator('.record-table .col-dist')).toHaveCount(0);
  await page.locator('#table-counts').click();
  await expect(page.locator('.record-table .col-dist')).toHaveCount(5);

  // In a narrow window the header, bars included, stays in place while the table scrolls both ways.
  await page.setViewportSize({width: 400, height: 700});
  const list = page.locator('#records');
  await expect.poll(() => list.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await list.evaluate(node => { node.scrollLeft = node.scrollWidth; });
  const placed = await list.evaluate(node => {
    const frame = node.getBoundingClientRect(), title = node.querySelector('thead th').getBoundingClientRect();
    const bars = node.querySelector('thead th:last-child').previousElementSibling.querySelector('.col-dist').getBoundingClientRect();
    return {title: Math.round(title.left - frame.left), barsShown: bars.right <= frame.left + node.clientWidth + 1 && bars.left >= title.right - 1};
  });
  expect(placed).toEqual({title: 0, barsShown: true});
});
