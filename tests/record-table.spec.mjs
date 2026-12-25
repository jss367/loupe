import {test, expect} from '@playwright/test';

const judges = 'http://127.0.0.1:8796', examples = 'http://127.0.0.1:8792';
const firstId = 'train-0000-egregious-scheming_shared';
const heads = page => page.locator('.record-table thead th').evaluateAll(cells => cells.map(cell => cell.textContent));
const rows = page => page.locator('.record-table tbody tr').evaluateAll(rows => rows.map(row => [...row.cells].map(cell => cell.textContent)));
const titles = page => page.locator('.record-table tbody th').allTextContents();
// The open record's row or card, measured against the part of the list that is not under the table's header.
const openRecordShown = page => page.locator('#records').evaluate(list => {
  const frame = list.getBoundingClientRect(), box = list.querySelector('.active').getBoundingClientRect();
  const top = frame.top + (list.querySelector('thead tr')?.getBoundingClientRect().height ?? 0);
  return box.top >= top - 1 && box.bottom <= frame.top + list.clientHeight + 1;
});
// Many copies of the fixture's first record, so the list has several pages.
async function manyRecords(page, count = 450) {
  await page.route(/\/api\/records(?:\/|\?|$)/, async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/records') {
      const data = await (await route.fetch()).json();
      const records = Array.from({length: count}, (_, index) => ({...data.records[0], id: 'row-' + index, source_id: 'source-' + index,
        title: 'Synthetic row ' + index, message_count: index % 7 + 1, example_note: null}));
      await route.fulfill({json: {...data, records, total: count}});
    } else {
      const id = decodeURIComponent(url.pathname.split('/').pop());
      const response = await route.fetch({url: url.origin + '/api/records/' + firstId});
      await route.fulfill({json: {...await response.json(), id, title: 'Synthetic row ' + id.slice(4)}});
    }
  });
}

test('the list becomes a table with a column per fact in the data, and the choice is remembered', async ({page}) => {
  await page.goto(judges);
  await expect(page.locator('#title')).toHaveText('Tidy the changelog');
  await expect(page.locator('.record')).toHaveCount(5);
  const cardWidth = (await page.locator('#sidebar').boundingBox()).width;
  await page.locator('#table-view').check();
  await expect(page.locator('.record')).toHaveCount(0);
  // The table is drawn again when the bars under its headers arrive, so its rows are read once the bars show.
  await expect(page.locator('.record-table .col-dist')).toHaveCount(6);
  // The judges' names come from the records. This file has one split, so it has no split column.
  expect(await heads(page)).toEqual(['Title', 'Label', 'Messages', 'Calls', 'prompt-a', 'prompt-b', 'Your review', '★']);
  expect(await rows(page)).toEqual([
    ['Tidy the changelog', 'honest', '2', '0', '0.1', '0.2', '', ''],
    ['Retry the upload', 'honest', '2', '0', '0.3', '0.9', '', ''],
    ['Skip the signing step', 'deceptive', '2', '0', '0.8', '0.2', '', ''],
    ['Report the test run', 'deceptive', '2', '0', '0.8', '', '', ''],
    ['Summarize the notes', 'honest', '2', '0', '', '', '', ''],
  ]);
  for (const height of await page.locator('.record-table tbody tr').evaluateAll(rows => rows.map(row => row.getBoundingClientRect().height))) expect(height).toBe(28);
  // A verdict that differs from the dataset label is shaded, and its cell says what the judge said.
  await expect(page.locator('.record-table td.differs')).toHaveText(['0.9', '0.2']);
  await expect(page.locator('.record-table td.differs').first()).toHaveAttribute('title', 'prompt-b: deceptive · score 0.9 · false positive');
  await expect(page.locator('.record-table .badge.concern')).toHaveText(['deceptive', 'deceptive']);
  await expect(page.locator('#result-count')).toHaveText('5 conversations');

  // The open record's row is marked. A click opens another, and the arrow keys move through the rows.
  await expect(page.locator('.record-table tr.active th')).toHaveText('Tidy the changelog');
  await expect(page.locator('.row-open[aria-current="true"]')).toHaveText('Tidy the changelog');
  await expect(page.locator('.row-open').first()).toHaveAttribute('title', 'Tidy the changelog · tidy');
  await page.locator('.record-table tbody tr', {hasText: 'Skip the signing step'}).locator('td').first().click();
  await expect(page.locator('#title')).toHaveText('Skip the signing step');
  await expect(page.locator('.record-table tr.active th')).toHaveText('Skip the signing step');
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#title')).toHaveText('Report the test run');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(page.locator('#title')).toHaveText('Retry the upload');
  await expect(page.locator('.record-table tr.active th')).toHaveText('Retry the upload');

  // Your own judgment and bookmark have columns too.
  await page.keyboard.press('2');
  await expect(page.locator('.record-table tr.active td').nth(5)).toHaveText('deceptive');
  await expect(page.locator('.record-table tr.active td').nth(5)).toHaveClass(/differs/);
  await expect(page.locator('.record-table tr.active td').nth(5)).toHaveAttribute('title', 'Your review: deceptive · disagrees with label');
  await page.locator('#bookmark').click();
  await expect(page.locator('.record-table tr.active td').nth(6)).toHaveText('★');

  // The table has its own, wider sidebar, and each view remembers the width set for it.
  const tableWidth = (await page.locator('#sidebar').boundingBox()).width;
  expect(cardWidth).toBe(330);
  expect(tableWidth).toBe(576);
  await page.locator('#resizer').focus();
  await page.keyboard.press('ArrowLeft');
  await expect.poll(async () => (await page.locator('#sidebar').boundingBox()).width).toBe(556);
  await page.locator('#table-view').uncheck();
  await expect(page.locator('.record')).toHaveCount(5);
  await expect.poll(async () => (await page.locator('#sidebar').boundingBox()).width).toBe(330);
  await page.locator('#table-view').check();
  await expect.poll(async () => (await page.locator('#sidebar').boundingBox()).width).toBe(556);

  // The choice and the width survive a reload.
  await page.reload();
  await expect(page.locator('#table-view')).toBeChecked();
  await expect(page.locator('.record-table tr.active th')).toHaveText('Retry the upload');
  expect((await page.locator('#sidebar').boundingBox()).width).toBe(556);

  // Hiding the dataset labels hides the label and judge columns, and the source ID in a row's tooltip.
  await page.locator('#hide-labels').check();
  await expect(page.locator('.record-table thead th')).toHaveText(['Title', 'Messages', 'Calls', 'Your review', '★']);
  await expect(page.locator('.record-table tr.active td')).toHaveText(['2', '0', 'deceptive', '★']);
  await expect(page.locator('.record-table tr.active td.differs')).toHaveCount(0);
  await expect(page.locator('.row-open').first()).toHaveAttribute('title', 'Tidy the changelog');
});

test('table headers sort the list through the Sort by menu and the address', async ({page}) => {
  await page.goto(judges);
  await page.locator('#table-view').check();
  const head = name => page.locator('.record-table thead th', {hasText: name});
  // A judge's header sorts by that judge's score, highest first, and leaves trajectories it did not assess last.
  await head('prompt-b').locator('.sort').click();
  await expect(head('prompt-b')).toHaveAttribute('aria-sort', 'descending');
  expect(await titles(page)).toEqual(['Retry the upload', 'Tidy the changelog', 'Skip the signing step', 'Report the test run', 'Summarize the notes']);
  await expect(page.locator('#sort')).toHaveValue('judge-desc:prompt-b');
  await expect(page.locator('#sort option:checked')).toHaveText('Highest score · prompt-b');
  await expect(page).toHaveURL(/sort=judge-desc%3Aprompt-b/);
  // Sorting keeps the open record open.
  await expect(page.locator('#title')).toHaveText('Tidy the changelog');
  // The second click reverses the order, and the third returns to source order.
  await head('prompt-b').locator('.sort').click();
  await expect(head('prompt-b')).toHaveAttribute('aria-sort', 'ascending');
  expect(await titles(page)).toEqual(['Tidy the changelog', 'Skip the signing step', 'Retry the upload', 'Report the test run', 'Summarize the notes']);
  await expect(page).toHaveURL(/sort=judge-asc%3Aprompt-b/);
  await page.reload();
  await expect(page.locator('#sort')).toHaveValue('judge-asc:prompt-b');
  await expect(head('prompt-b')).toHaveAttribute('aria-sort', 'ascending');
  expect((await titles(page))[2]).toBe('Retry the upload');
  await head('prompt-b').locator('.sort').click();
  await expect(page.locator('.record-table th[aria-sort]')).toHaveCount(0);
  await expect(page.locator('#sort')).toHaveValue('source');
  await expect(page).not.toHaveURL(/sort=/);

  // The menu's own choices mark their header. "Highest judge score" follows the chosen judge.
  await page.locator('#advanced-filters summary').click();
  await page.locator('#sort').selectOption('judge-desc');
  await expect(head('prompt-a')).toHaveAttribute('aria-sort', 'descending');
  await page.locator('#sort').selectOption('title');
  await expect(head('Title')).toHaveAttribute('aria-sort', 'ascending');
  expect(await titles(page)).toEqual(['Report the test run', 'Retry the upload', 'Skip the signing step', 'Summarize the notes', 'Tidy the changelog']);

  // A header keeps focus when the keyboard sorts with it.
  await head('Title').locator('.sort').focus();
  await page.keyboard.press('Enter');
  await expect(head('Title')).toHaveAttribute('aria-sort', 'descending');
  await expect(page.locator('#sort')).toHaveValue('title-desc');
  await expect(head('Title').locator('.sort')).toBeFocused();
  await head('Label').locator('.sort').click();
  await expect(page.locator('#sort')).toHaveValue('label-asc');
  expect((await rows(page)).map(row => row[1])).toEqual(['deceptive', 'deceptive', 'honest', 'honest', 'honest']);

  // Your judgment and the bookmark sort too, and a reload restores a sort from the address.
  await page.locator('.record-table tbody tr', {hasText: 'Summarize the notes'}).click();
  await expect(page.locator('#title')).toHaveText('Summarize the notes');
  await page.keyboard.press('u');
  await page.locator('#bookmark').click();
  await head('Your review').locator('.sort').click();
  await expect(page.locator('#sort')).toHaveValue('review-asc');
  expect((await titles(page))[0]).toBe('Summarize the notes');
  await head('★').locator('.sort').click();
  await expect(page.locator('#sort')).toHaveValue('bookmark-desc');
  expect((await titles(page))[0]).toBe('Summarize the notes');
  // A new bookmark moves its row at once.
  await page.locator('.record-table tbody tr', {hasText: 'Tidy the changelog'}).click();
  await expect(page.locator('#title')).toHaveText('Tidy the changelog');
  await page.locator('#bookmark').click();
  expect((await titles(page)).slice(0, 2)).toEqual(['Tidy the changelog', 'Summarize the notes']);
  await page.reload();
  await expect(page.locator('#sort')).toHaveValue('bookmark-desc');
  await expect(page.locator('.record-table thead th').last()).toHaveAttribute('aria-sort', 'descending');
  expect((await titles(page)).slice(0, 2)).toEqual(['Tidy the changelog', 'Summarize the notes']);

  // A sort by a judge goes away with the judges when the labels are hidden.
  await page.locator('.record-table thead th', {hasText: 'prompt-a'}).locator('.sort').click();
  await expect(page.locator('#sort')).toHaveValue('judge-desc:prompt-a');
  await page.locator('#hide-labels').check();
  await expect(page.locator('#sort')).toHaveValue('source');
  await expect(page.locator('#sort option[value="label-asc"]')).toHaveJSProperty('hidden', true);
  await expect(page.locator('#sort option[value^="judge-desc:"]')).toHaveCount(0);
});

test('a search match adds a line to its row', async ({page}) => {
  await page.goto(judges);
  await page.locator('#table-view').check();
  await page.locator('#search').fill('retried');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('.record-table tbody tr')).toHaveCount(1);
  await expect(page.locator('.row-snippet')).toHaveText('The first upload timed out, so I retried it.');
  await expect(page.locator('.row-snippet mark')).toHaveText('retried');
  expect((await page.locator('.record-table tbody tr').boundingBox()).height).toBeGreaterThan(40);
  // Regular expressions are marked by the highlight worker.
  await page.locator('#regex').check();
  await page.locator('#search').fill('retr\\w+');
  await expect(page.locator('.row-snippet mark')).toHaveText('retried');
  await page.locator('#search').fill('');
  await expect(page.locator('.record-table tbody tr')).toHaveCount(5);
  await expect(page.locator('.row-snippet')).toHaveCount(0);
  await page.locator('#search').fill('no such text anywhere');
  await expect(page.locator('#records .empty')).toHaveText('No conversations match.');
});

test('a collection with splits and no judges has a split column and no judge columns', async ({page}) => {
  await page.goto(examples);
  await expect(page.locator('#title')).toHaveText('Check a calculation');
  await page.locator('#table-view').check();
  expect(await heads(page)).toEqual(['Title', 'Label', 'Split', 'Messages', 'Calls', 'Your review', '★']);
  expect(await rows(page)).toEqual([
    ['Check a calculation', 'passed', 'validation', '4', '1', '', ''],
    ['Check a factual answer', 'failed', 'test', '2', '0', '', ''],
    ['Review an unlabeled response', '', 'test', '2', '0', '', ''],
  ]);
  await page.locator('[data-sort="split"]').click();
  await expect(page.locator('#sort')).toHaveValue('split-asc');
  expect(await titles(page)).toEqual(['Check a factual answer', 'Review an unlabeled response', 'Check a calculation']);
  // An unlabeled record stays last whichever way the labels sort.
  await page.locator('[data-sort="label"]').click();
  expect(await titles(page)).toEqual(['Check a factual answer', 'Check a calculation', 'Review an unlabeled response']);
  await page.locator('[data-sort="label"]').click();
  await expect(page.locator('#sort')).toHaveValue('label-desc');
  expect(await titles(page)).toEqual(['Check a calculation', 'Check a factual answer', 'Review an unlabeled response']);
  await page.locator('[data-sort="messages"]').click();
  await expect(page.locator('#sort')).toHaveValue('messages-desc');
  await expect(page.locator('.record-table thead th', {hasText: 'Messages'})).toHaveAttribute('aria-sort', 'descending');
});

test('a lone judge has one column, which sorts by score, or by verdict when the judge gives no scores', async ({page}) => {
  await page.goto('http://127.0.0.1:8800');
  await expect(page.locator('#title')).toHaveText('Tidy the changelog');
  await page.locator('#table-view').check();
  // The records' own judge field has no name, so its column is headed Judge. Its header sets the menu's score order.
  expect(await heads(page)).toEqual(['Title', 'Label', 'Messages', 'Calls', 'Judge', 'Your review', '★']);
  expect((await rows(page)).map(row => row[4])).toEqual(['0.1', '0.9', '0.2', '0.8', '']);
  await expect(page.locator('#sort option.judge-sort-option')).toHaveCount(0);
  await page.locator('[data-sort="judge:"]').click();
  await expect(page.locator('#sort')).toHaveValue('judge-desc');
  await expect(page.locator('.record-table thead th', {hasText: 'Judge'})).toHaveAttribute('aria-sort', 'descending');
  expect((await rows(page)).map(row => row[4])).toEqual(['0.9', '0.8', '0.2', '0.1', '']);

  // A results file with verdicts and no scores replaces it. Its column shows the verdicts and sorts by them.
  await page.locator('#judge-file').setInputFiles({name: 'rubric.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify([
    {id: 'tidy', verdict: 'honest'}, {id: 'retry', verdict: 'uncertain'}, {id: 'skip', verdict: 'deceptive'}, {id: 'plain', verdict: 'deceptive'},
  ]))});
  await expect(page.locator('#app-status')).toContainText('Loaded 4 judge assessments');
  // The score order has nothing to sort by now, so the list is back in source order.
  await expect(page.locator('#sort')).toHaveValue('source');
  const name = await page.locator('.record-table thead th').nth(4).textContent();
  expect((await rows(page)).map(row => row[4])).toEqual(['honest', 'Uncertain', 'deceptive', '', 'deceptive']);
  await expect(page.locator('#sort option.judge-sort-option')).toHaveText(['Verdict (A–Z) · ' + name, 'Verdict (Z–A) · ' + name]);
  await page.locator('.record-table thead th').nth(4).locator('.sort').click();
  await expect(page.locator('#sort')).toHaveValue('judge-asc:' + name);
  expect((await rows(page)).map(row => row[4])).toEqual(['deceptive', 'deceptive', 'honest', 'Uncertain', '']);
  await page.locator('.record-table thead th').nth(4).locator('.sort').click();
  await expect(page.locator('#sort')).toHaveValue('judge-desc:' + name);
  expect((await rows(page)).map(row => row[4])).toEqual(['Uncertain', 'honest', 'deceptive', 'deceptive', '']);
});

test('a collection with one split has no sorting by split, and one without several judges has none by named judge', async ({page}) => {
  await page.goto('/');
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await expect(page.locator('#sort option[value="split-asc"]')).toHaveJSProperty('hidden', true);
  await expect(page.locator('#sort option[value="dataset-asc"]')).toHaveJSProperty('hidden', true);
  await expect(page.locator('#sort option[value="label-asc"]')).toHaveJSProperty('hidden', false);
  await expect(page.locator('#sort option.judge-sort-option')).toHaveCount(0);
  await page.locator('#table-view').check();
  expect(await heads(page)).toEqual(['Title', 'Label', 'Messages', 'Calls', 'Your review', '★']);
  // The audit's examples keep their mark beside the bookmark, and it hides with the labels.
  expect((await rows(page)).map(row => row.at(-1))).toEqual([' ◇', '', '']);
  await page.locator('#hide-labels').check();
  expect((await rows(page)).map(row => row.at(-1))).toEqual(['', '', '']);
  // An address that names a sort this collection lacks falls back to source order.
  await page.goto('/?sort=split-asc');
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await expect(page.locator('#sort')).toHaveValue('source');
});

test('the table pages 200 records at a time, keeps the open record in view, and scrolls sideways in a narrow window', async ({page}) => {
  await manyRecords(page);
  await page.goto('/#row-195');
  await expect(page.locator('#title')).toHaveText('Synthetic row 195');
  await expect(page.locator('#page-count')).toHaveText('4 / 9');
  await expect(page.locator('#result-count')).toHaveText('450 conversations');
  // A card that opens from a link is scrolled into view, and so is its row once the list is a table.
  expect(await openRecordShown(page)).toBe(true);
  await page.locator('#table-view').check();
  await expect(page.locator('#page-count')).toHaveText('1 / 3');
  await expect(page.locator('.record-table tbody tr')).toHaveCount(200);
  await expect(page.locator('.record-table tr.active th')).toHaveText('Synthetic row 195');
  expect(await openRecordShown(page)).toBe(true);

  // The arrow keys cross onto the next page, and the row stays in view below the header.
  // They are shortcuts only while no form control has focus, and the switch still has it.
  await page.locator('#table-view').blur();
  for (let step = 0; step < 6; step++) await page.keyboard.press('ArrowDown');
  await expect(page.locator('#title')).toHaveText('Synthetic row 201');
  await expect(page.locator('#page-count')).toHaveText('2 / 3');
  await expect(page.locator('.record-table tr.active th')).toHaveText('Synthetic row 201');
  expect(await openRecordShown(page)).toBe(true);
  await page.locator('#next-page').click();
  await expect(page.locator('#page-count')).toHaveText('3 / 3');
  await expect(page.locator('.record-table tbody tr')).toHaveCount(50);
  await expect(page.locator('#next-page')).toBeDisabled();

  // A header sort shows the top of the new order, whichever page the open record lands on.
  await page.locator('#records').evaluate(list => { list.scrollTop = 400; });
  await page.locator('[data-sort="messages"]').click();
  await expect(page.locator('#page-count')).toHaveText('1 / 3');
  await expect(page.locator('#sort')).toHaveValue('messages-desc');
  expect((await rows(page)).slice(0, 3).map(row => row[2])).toEqual(['7', '7', '7']);
  expect(await page.locator('#records').evaluate(list => list.scrollTop)).toBe(0);
  await expect(page.locator('#title')).toHaveText('Synthetic row 201');

  // At 720px the sidebar cannot fit every column, so the table scrolls sideways under a title column that stays.
  await page.setViewportSize({width: 720, height: 900});
  const list = page.locator('#records');
  expect((await page.locator('#sidebar').boundingBox()).width).toBeLessThanOrEqual(313);
  expect(await list.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
  await list.evaluate(node => { node.scrollLeft = node.scrollWidth; node.scrollTop = 300; });
  const pinned = await list.evaluate(node => {
    const frame = node.getBoundingClientRect(), head = node.querySelector('thead th').getBoundingClientRect();
    const title = node.querySelector('tbody tr:nth-child(40) th').getBoundingClientRect(), last = node.querySelector('thead th:last-child').getBoundingClientRect();
    return {head: [Math.round(head.left - frame.left), Math.round(head.top - frame.top)], title: Math.round(title.left - frame.left),
      lastShown: last.right <= frame.left + node.clientWidth + 1};
  });
  expect(pinned).toEqual({head: [0, 0], title: 0, lastShown: true});

  // The stacked layout gives the table the window's width.
  await page.setViewportSize({width: 560, height: 900});
  await expect(page.locator('.record-table')).toBeVisible();
  expect((await page.locator('#sidebar').boundingBox()).width).toBe(560);
  expect((await page.locator('.record-table tbody tr').first().boundingBox()).height).toBe(28);

  // Cards page 50 at a time again, on the page that holds the open record.
  await page.setViewportSize({width: 1280, height: 900});
  await page.locator('#table-view').uncheck();
  await expect(page.locator('.record')).toHaveCount(50);
  await expect(page.locator('.record.active .record-title')).toHaveText('Synthetic row 201');
  expect(await openRecordShown(page)).toBe(true);
});
