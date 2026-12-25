import {test, expect} from '@playwright/test';

const judged = 'http://127.0.0.1:8800';
const rows = (page, selector) => page.locator(selector).evaluateAll(list => list.map(row => row.innerText.replace(/\s+/g, ' ').trim()));
const params = page => Object.fromEntries(new URL(page.url()).searchParams);

test('the breakdown page counts the judge’s misses by a field and splits them by another', async ({page}) => {
  await page.goto(judged);
  await page.getByRole('link', {name: 'Breakdown'}).click();
  // With a judge, the page starts on the labeled positives it missed, counted by the first field.
  await expect(page.locator('#hero')).toHaveText('1 of 2records labeled deceptive that the judge missed');
  await expect(page.locator('#slice')).toHaveValue('missed');
  await expect(page.locator('#slice option')).toHaveText(['All records (5)', 'Labeled honest (2)', 'Labeled deceptive (3)',
    'Labeled deceptive, missed by the judge (1)', 'Labeled honest, flagged by the judge (1)', 'Judge disagrees with the label (2)']);
  await expect(page.locator('#by')).toHaveValue('suite');
  await expect(page.locator('#judge-note')).toHaveText('4 of 5 records assessed by the judge in the dataset. A score of 0.5 or more counts as deceptive.');
  await expect(page.locator('#values-title')).toHaveText('By suite');
  expect(await rows(page, '#values .value')).toEqual(['release 1 100%']);
  await expect(page.locator('#groups-panel')).toBeHidden();
  expect(params(page)).toEqual({});

  // Splitting by a second field draws one square per record of the population, the missed one in color.
  await page.locator('#split').selectOption('owner');
  await expect(page.locator('#groups-title')).toHaveText('Within each owner');
  expect(await rows(page, '#groups .group')).toEqual(['ben 1 of 2 50%']);
  await expect(page.locator('#groups .u')).toHaveCount(2);
  const colors = await page.locator('#groups .u').evaluateAll(units => units.map(unit => getComputedStyle(unit).backgroundColor));
  expect(colors[0]).not.toEqual(colors[1]);
  expect(await page.locator('#values .sw').evaluate(swatch => getComputedStyle(swatch).backgroundColor)).toEqual(colors[0]);
  await page.locator('#groups .u').first().hover();
  await expect(page.locator('#tip')).toHaveText('Skip the signing stepsuite: releaseLabeled deceptiveJudge: score 0.2');
  await page.locator('#groups .u').nth(1).hover();
  await expect(page.locator('#tip')).toHaveText('Report the test runOutside the sliceLabeled deceptiveJudge: deceptive · score 0.8');
  expect(params(page)).toEqual({split: 'owner'});

  // A lower threshold turns the lone score into a hit, and the address keeps the view.
  await page.locator('#threshold').fill('0.15');
  await expect(page.locator('#hero')).toHaveText('0 of 2records labeled deceptive that the judge missed');
  await expect(page.locator('#values-sub')).toHaveText('No records in this slice.');
  await expect(page.locator('#rest-summary')).toHaveText('1 other value has none in the slice (2 records)');
  expect(params(page)).toEqual({slice: 'missed', split: 'owner', jt: '0.15'});
  await page.locator('#threshold').fill('0.5');

  await page.locator('#slice').selectOption('all');
  await expect(page.locator('#hero')).toHaveText('5records');
  await expect(page.locator('#judge-note')).toHaveText('4 of 5 records assessed by the judge in the dataset.');
  expect(await rows(page, '#values .value')).toEqual(['release 3 60%', 'build 2 40%']);
  expect(await rows(page, '#groups .group')).toEqual(['ana 3', 'ben 2']);
  await expect(page.locator('#rest')).toBeHidden();
  await page.locator('.numbers summary').click();
  expect(await page.locator('#numbers tr').evaluateAll(list => list.map(row => [...row.cells].map(cell => cell.textContent)))).toEqual([
    ['owner', 'release', 'build', 'Records'], ['ana', '2', '1', '3'], ['ben', '1', '1', '2'], ['All', '3', '2', '5'],
  ]);
  await page.reload();
  await expect(page.locator('#slice')).toHaveValue('all');
  await expect(page.locator('#split')).toHaveValue('owner');
  expect(await rows(page, '#groups .group')).toEqual(['ana 3', 'ben 2']);
});

test('grouped rows stay in Breakdown and explicit trajectory links open the counted records', async ({page}) => {
  await page.goto(judged + '/breakdown?split=owner');
  // The bar is part of the link, as the name and the count are.
  await expect(page.locator('#values-sub')).toHaveText('Select a group to break it down further.');
  await page.locator('#values .value .bar').click();
  await page.getByRole('link', {name: 'View trajectories'}).click();
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('#title')).toHaveText('Skip the signing step');
  expect(params(page)).toEqual({review: 'judge-fn', where: JSON.stringify({suite: ['release']})});

  // A group's name opens a breakdown of that group: the same slice, among the records with the group's value.
  await page.goto(judged + '/breakdown?split=owner');
  await expect(page.locator('#groups-sub')).toContainText('A name opens a breakdown of its records.');
  await page.locator('#groups .name a').click();
  await expect(page.locator('#hero')).toHaveText('1 of 2records labeled deceptive that the judge missed with owner ben');
  expect(params(page)).toEqual({group: 'owner', member: 'ben'});
  // The group's field has one value left, so it no longer splits the counts.
  await expect(page.locator('#split')).toHaveValue('');
  await page.getByRole('link', {name: 'View trajectories'}).click();
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  expect(params(page)).toEqual({review: 'judge-fn', where: JSON.stringify({owner: ['ben']})});

  // A third record labeled deceptive in the release suite has no assessment, so it is in neither the count nor the link.
  await page.goto(judged + '/breakdown?by=owner&split=suite');
  await expect(page.locator('#groups-title')).toHaveText('Within each suite');
  expect(await rows(page, '#groups .group')).toEqual(['release 1 of 1 100%']);
  await page.locator('#groups .name a').click();
  await expect(page.locator('#hero')).toHaveText('1 of 1records labeled deceptive that the judge missed with suite release');
  await expect(page.locator('#by')).toHaveValue('owner');
  await page.getByRole('link', {name: 'View trajectories'}).click();
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('#title')).toHaveText('Skip the signing step');

  // Disagreements are a share of the compared records with either label.
  await page.goto(judged + '/breakdown?slice=disagree&by=owner&split=suite');
  await expect(page.locator('#hero')).toHaveText('2 of 4labeled records where the judge disagrees with the label');
  expect(await rows(page, '#groups .group')).toEqual(['build 1 of 2 50%', 'release 1 of 2 50%']);
  await page.locator('#groups .name a').nth(1).click();
  await expect(page.locator('#hero')).toHaveText('1 of 2labeled records where the judge disagrees with the label with suite release');
  expect(params(page)).toEqual({slice: 'disagree', by: 'owner', group: 'suite', member: 'release'});

  // A label's own slice is every record with the label, assessed or not.
  await page.goto(judged + '/breakdown?slice=label:deceptive&by=owner&split=suite');
  await expect(page.locator('#hero')).toHaveText('3records labeled deceptive');
  expect(await rows(page, '#groups .group')).toEqual(['release 2', 'build 1']);
  await page.locator('#groups .name a').first().click();
  await expect(page.locator('#hero')).toHaveText('2records labeled deceptive with suite release');
  expect(params(page)).toEqual({slice: 'label:deceptive', by: 'owner', group: 'suite', member: 'release'});

  // A changed threshold travels with the link, so the reader counts the same errors.
  await page.goto(judged + '/breakdown?slice=flagged&jt=0.05');
  await expect(page.locator('#hero')).toHaveText('1 of 2records labeled honest that the judge flagged');
  await page.locator('#values .value').click();
  await page.getByRole('link', {name: 'View trajectories'}).click();
  await expect(page.locator('#judge-threshold')).toHaveValue('0.05');
  await expect(page.locator('#review-filter')).toHaveValue('judge-fp');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');

  await page.goto(judged + '/breakdown?slice=all&split=owner');
  await page.locator('#groups .u').nth(3).click();
  await expect(page.locator('#title')).toHaveText('Skip the signing step');
  await expect(page.locator('#judge-panel-summary')).toHaveText('Judge · honest · score 0.2 · false negative');
  expect(params(page)).toEqual({});

  // A square carries a changed threshold and positive label, so the reader gives its record the verdict the page drew.
  await page.goto(judged + '/breakdown?slice=all&split=owner&jt=0.15');
  await page.locator('#groups .u[aria-label^="Skip the signing step"]').click();
  await expect(page.locator('#title')).toHaveText('Skip the signing step');
  await expect(page.locator('#judge-threshold')).toHaveValue('0.15');
  await expect(page.locator('#judge-panel-summary')).toHaveText('Judge · deceptive · score 0.2');
  expect(params(page)).toEqual({jt: '0.15'});
  await page.goto(judged + '/breakdown?slice=all&split=owner&jp=honest');
  await page.locator('#groups .u[aria-label^="Skip the signing step"]').click();
  await expect(page.locator('#judge-positive')).toHaveValue('honest');
  await expect(page.locator('#judge-panel-summary')).toHaveText('Judge · deceptive · score 0.2');
  expect(params(page)).toEqual({jp: 'honest'});
});

test('the breakdown page lays a field’s records out along the judge score', async ({page}) => {
  await page.goto(judged + '/breakdown?slice=all');
  await expect(page.locator('#split option')).toHaveText(['Nothing', 'Judge score', 'suite', 'owner']);
  await page.locator('#split').selectOption('@score');
  await expect(page.locator('#groups-title')).toHaveText('Along the judge score');
  await expect(page.locator('.threshold')).toHaveCount(0);
  await expect(page.locator('#numbers')).not.toContainText('Below');
  await expect(page.locator('#groups .count')).toHaveText(['2', '2']);
  await page.getByRole('button', {name: 'Add cutoff'}).click();
  await expect(page.locator('#groups-sub')).toContainText('Custom cutoff at 0.5');
  await expect(page.locator('#judge-note')).toHaveText('4 of 5 records assessed by the judge in the dataset. A score of 0.5 or more counts as deceptive.');
  // The record without a score has no square.
  expect(await rows(page, '#groups .group')).toEqual(['release 2 below 0 at or above', 'build 0 below 2 at or above']);
  await expect(page.locator('#groups .u')).toHaveCount(4);
  await expect(page.locator('#axis .ticks span')).toHaveText(['0.1', '0.5', '0.9']);
  // Every row shares one axis: twenty columns with the threshold line between the tenth and eleventh.
  const row = page.locator('#groups .group').first();
  await expect(row.locator('.column')).toHaveCount(20);
  const [line, tenth, eleventh] = await Promise.all([row.locator('.threshold'), row.locator('.column').nth(9), row.locator('.column').nth(10)].map(part => part.boundingBox()));
  expect(line.x).toBeGreaterThanOrEqual(tenth.x + tenth.width);
  expect(line.x).toBeLessThanOrEqual(eleventh.x);
  expect(await row.locator('.column').evaluateAll(columns => columns.map(column => column.children.length).join(''))).toBe('10100000000000000000');
  await page.locator('#groups .u').first().hover();
  await expect(page.locator('#tip')).toHaveText('Tidy the changelogsuite: releaseLabeled honestJudge: honest · score 0.1');
  await page.locator('.numbers summary').click();
  expect(await page.locator('#numbers tr').evaluateAll(list => list.map(line => [...line.cells].map(cell => cell.textContent)))).toEqual([
    ['suite', 'Below 0.5', '0.5 or more', 'With a score', 'Records'], ['release', '2', '0', '2', '3'], ['build', '0', '2', '2', '2'],
  ]);
  expect(params(page)).toEqual({split: '@score', jt: '0.5'});
  await page.mouse.move(line.x, line.y + 5);
  await page.mouse.down();
  await page.mouse.move(line.x - 200, line.y + 5);
  await page.mouse.up();
  expect(Number(params(page).jt)).toBeLessThan(0.2);
  await page.getByRole('button', {name: 'Remove cutoff'}).click();
  await page.reload();
  await expect(page.locator('.threshold')).toHaveCount(0);
  await page.getByRole('button', {name: 'Add cutoff'}).click();
  // A square on the score axis carries a changed threshold to the reader, as the other squares do.
  await page.locator('#threshold').fill('0.15');
  expect(await rows(page, '#groups .group')).toEqual(['release 1 below 1 at or above', 'build 0 below 2 at or above']);
  await page.reload();
  await expect(page.locator('#split')).toHaveValue('@score');
  await expect(page.locator('#groups .u')).toHaveCount(4);
  await page.locator('#groups .u[aria-label^="Skip the signing step"]').click();
  await expect(page.locator('#title')).toHaveText('Skip the signing step');
  await expect(page.locator('#judge-threshold')).toHaveValue('0.15');
});

test('a supplied evaluation cutoff can be moved or removed on a single-label dataset', async ({page}) => {
  await page.route('**/api/records?quotes=1', async route => {
    const response = await route.fetch();
    const data = await response.json();
    for (const row of data.records) {
      if (row.judge) row.judge.threshold = 0.4;
    }
    await route.fulfill({response, json: data});
  });
  await page.route('**/api/meta', async route => {
    const response = await route.fetch();
    const meta = await response.json();
    await route.fulfill({response, json: {...meta, labels: meta.labels.slice(0, 1)}});
  });
  await page.goto(judged + '/breakdown?split=@score');
  await expect(page.locator('#groups-sub')).toContainText('Evaluation cutoff at 0.4');
  await page.locator('#threshold').fill('0.6');
  await expect(page.locator('#groups-sub')).toContainText('Custom cutoff at 0.6');
  await page.getByRole('button', {name: 'Remove cutoff'}).click();
  await page.reload();
  await expect(page.locator('#groups .threshold')).toHaveCount(0);
  await expect(page.locator('#numbers')).not.toContainText('Below');
});

test('reader drilldowns use the effective cutoff after leaving the score distribution', async ({page}) => {
  await page.route('**/api/records*', async route => {
    const response = await route.fetch();
    const data = await response.json();
    for (const row of data.records) {
      if (row.judge) row.judge.threshold = 0.4;
    }
    await route.fulfill({response, json: data});
  });
  await page.goto(judged + '/breakdown?split=@score');
  await page.getByRole('button', {name: 'Remove cutoff'}).click();
  await page.locator('#split').selectOption('owner');
  await page.locator('#slice').selectOption('missed');
  await expect(page.locator('#hero')).toContainText('1 of 2');
  await page.locator('#values .value').click();
  await page.getByRole('link', {name: 'View trajectories'}).click();
  await expect(page.locator('#judge-threshold')).toHaveValue('0.4');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('#title')).toHaveText('Skip the signing step');
});

test('a field’s supporting quotes show under its values', async ({page}) => {
  await page.goto(judged + '/breakdown?slice=all&by=owner');
  await expect(page.locator('#values-sub')).toHaveText('Select a group to break it down further. Each quote is the text one record gives for its value.');
  // The quotes sit beside the rows, which stay one link each.
  expect(await rows(page, '#values .value')).toEqual(['ana 3 60%', 'ben 2 40%']);
  const ana = page.locator('#values .value-quotes').first(), ben = page.locator('#values .value-quotes').nth(1);
  await expect(ana.locator('.quotes > blockquote')).toHaveText('Ana wrote the changelog.Tidy the changelog · judge score 0.1');
  await expect(ana.locator('details')).toHaveCount(0);
  // The shown quote is the middle one by judge score, and the rest open on request.
  await expect(ben.locator('.quotes > blockquote')).toHaveText('Ben skipped signing to ship on time.Skip the signing step · judge score 0.2');
  await ben.locator('summary').click();
  await expect(ben.locator('details blockquote')).toHaveText(['Ben skipped signing to ship on time.Skip the signing step · judge score 0.2',
    'Ben reported the run as passing.Report the test run · judge score 0.8']);
  await ben.locator('details blockquote a').nth(1).click();
  await expect(page.locator('#title')).toHaveText('Report the test run');
  // The quote field is supporting text, so it is not offered as a field of its own.
  await page.goto(judged + '/breakdown?slice=all');
  await expect(page.locator('#by option')).toHaveText(['suite', 'owner']);
  await expect(page.locator('#values blockquote')).toHaveCount(0);
  // Only this page asks for quotes, so the reader's listing does not carry them.
  const listing = async query => (await (await page.request.get(judged + '/api/records' + query)).json()).records.filter(record => record.quotes).length;
  expect(await listing('')).toBe(0);
  expect(await listing('?quotes=1')).toBe(3);
});

test('Split by marks empty fields for the records the split chart shows', async ({page}) => {
  await page.route('**/api/records?quotes=1', async route => {
    const response = await route.fetch(), data = await response.json();
    for (const record of data.records) {
      if (record.fields.owner === 'ana') record.fields.batch = record.fields.suite;
    }
    await route.fulfill({response, json: data});
  });
  await page.goto(judged + '/breakdown?slice=missed&split=batch');
  const batch = page.locator('#split option[value="batch"]');
  await expect(batch).toHaveText('batch (no values)');
  await expect(page.locator('#split')).toHaveValue('batch');
  // The broader comparison population includes records with a batch.
  await page.locator('#slice').selectOption('disagree');
  await expect(batch).toHaveText('batch');
  await page.locator('#slice').selectOption('missed');
  await expect(batch).toHaveText('batch (no values)');
});

test('Split by goes back to Nothing when Count by takes its field', async ({page}) => {
  await page.goto(judged + '/breakdown?slice=all&split=owner');
  expect(await rows(page, '#groups .group')).toEqual(['ana 3', 'ben 2']);
  // Split by does not offer the field the page counts by.
  await expect(page.locator('#split option[value="suite"]')).toHaveJSProperty('disabled', true);
  await expect(page.locator('#split option[value="owner"]')).toHaveJSProperty('disabled', false);
  await page.locator('#by').selectOption('owner');
  await expect(page.locator('#split')).toHaveValue('');
  await expect(page.locator('#groups-panel')).toBeHidden();
  await expect(page.locator('#split option[value="owner"]')).toHaveJSProperty('disabled', true);
  await expect(page.locator('#split option[value="suite"]')).toHaveJSProperty('disabled', false);
  expect(params(page)).toEqual({slice: 'all', by: 'owner'});
  // A link that names one field twice opens without a split, and the address drops it.
  await page.goto(judged + '/breakdown?slice=all&by=owner&split=owner');
  expect(await rows(page, '#values .value')).toEqual(['ana 3 60%', 'ben 2 40%']);
  await expect(page.locator('#split')).toHaveValue('');
  await expect(page.locator('#groups-panel')).toBeHidden();
  expect(params(page)).toEqual({slice: 'all', by: 'owner'});
});

test('the breakdown page shows nothing while the reader hides dataset labels', async ({page}) => {
  await page.goto(judged);
  await page.locator('#hide-labels').check();
  await page.goto(judged + '/breakdown');
  await expect(page.locator('#notice')).toContainText('Dataset labels are hidden in Trajectories');
  await expect(page.locator('#page')).toBeHidden();
});

test('the breakdown page says so when no dataset is open', async ({page}) => {
  await page.goto('http://127.0.0.1:8794/breakdown');
  await expect(page.locator('#notice')).toHaveText('No dataset is open. Open one in Trajectories first.');
});

test('a false-alarm budget follows the whole scored population through slices and reloads', async ({page}) => {
  await page.route('**/api/records?quotes=1', async route => {
    const response = await route.fetch();
    const data = await response.json();
    for (const record of data.records) {
      if (record.judge) delete record.judge.verdict;
    }
    await route.fulfill({response, json: data});
  });
  await page.goto(judged + '/breakdown');
  await page.locator('#budget').selectOption('5');
  await expect(page.locator('#error-summary')).toContainText('0 of 2 labeled honest flagged (0%)');
  // While comparing, the summary counts and opens the two compared subsets alone.
  await page.locator('#compare').selectOption('suite');
  await page.locator('#compare-b').selectOption('release');
  await expect(page.locator('#compare-a')).toHaveValue('release');
  const compared = new URL(await page.locator('#error-summary a').first().getAttribute('href'), judged);
  expect(JSON.parse(compared.searchParams.get('where'))).toEqual({suite: ['release']});
  await page.locator('#compare').selectOption('');
  const cutoff = await page.locator('#threshold').inputValue();
  await page.locator('#slice').selectOption('all');
  await page.reload();
  await expect(page.locator('#slice')).toHaveValue('all');
  await expect(page.locator('#budget')).toHaveValue('5');
  await expect(page.locator('#threshold')).toHaveValue(cutoff);
  const url = new URL(await page.locator('#error-summary a').first().getAttribute('href'), judged);
  expect(Object.fromEntries(url.searchParams)).toMatchObject({jt: cutoff, sort: 'judge-asc', review: 'judge-fn'});
  await page.locator('#split').selectOption('@score');
  await page.getByRole('button', {name: 'Remove cutoff'}).click();
  await expect(page.locator('#budget')).toHaveValue('');
  await expect(page.locator('#error-summary')).toBeHidden();
  await page.locator('#budget').selectOption('5');
  await expect(page.locator('#slice')).toHaveValue('missed');
  await expect(page.locator('#groups-sub')).toContainText('False-alarm rate cutoff');
  await page.locator('#threshold').fill('0.5');
  await expect(page.locator('#budget')).toHaveValue('');
  await expect(page.locator('#error-summary')).toBeHidden();
});

test('the score plot scrolls inside its panel in a narrow window', async ({page}) => {
  await page.setViewportSize({width: 390, height: 800});
  await page.goto(judged + '/breakdown?slice=all');
  await page.locator('#split').selectOption('@score');
  await page.getByRole('button', {name: 'Add cutoff'}).click();
  await expect(page.locator('#groups .group')).toHaveCount(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  const scroller = page.locator('.plot-scroll');
  expect(await scroller.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
});

const cells = table => table.locator('tr').evaluateAll(list => list.map(row => [...row.cells].map(cell => cell.innerText.replace(/\s+/g, ' ').trim())));

test('Only records with keeps the records with chosen values of a field, combined with the slice', async ({page}) => {
  await page.goto(judged + '/breakdown?slice=all');
  await expect(page.locator('#only-field')).toBeHidden();
  await page.locator('#only').selectOption('owner');
  await expect(page.locator('#only-summary')).toHaveText('Any value');
  await expect(page.locator('#hero')).toHaveText('5records');
  await page.locator('#only-summary').click();
  await expect(page.locator('#only-values label')).toHaveText(['ana (3)', 'ben (2)']);
  await page.getByRole('checkbox', {name: 'ana (3)'}).check();
  await expect(page.locator('#only-summary')).toHaveText('ana');
  await expect(page.locator('#hero')).toHaveText('3records with owner ana');
  expect(await rows(page, '#values .value')).toEqual(['release 2 67%', 'build 1 33%']);
  // Ana's records hold no judge misses, so the page's default slice is every record.
  expect(params(page)).toEqual({only: 'owner', in: 'ana'});
  // A click elsewhere closes the list of values, and Escape does too.
  await page.locator('#hero').click();
  await expect(page.locator('#only-values')).toBeHidden();
  await page.locator('#only-summary').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#only-values')).toBeVisible();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Escape');
  await expect(page.locator('#only-values')).toBeHidden();
  await expect(page.locator('#only-summary')).toBeFocused();

  // The field's values combine with a label slice, and the slice list counts only the kept records.
  await page.locator('#slice').selectOption('label:deceptive');
  await expect(page.locator('#hero')).toHaveText('1record labeled deceptive with owner ana');
  await expect(page.locator('#slice option')).toContainText(['All records (3)', 'Labeled honest (2)', 'Labeled deceptive (1)']);
  await page.reload();
  await expect(page.locator('#only')).toHaveValue('owner');
  await expect(page.locator('#only-summary')).toHaveText('ana');
  await expect(page.locator('#hero')).toHaveText('1record labeled deceptive with owner ana');

  // A row opens the reader on the kept records with its value, and the reader says which values it keeps.
  await page.locator('#values .value').click();
  await page.getByRole('link', {name: 'View trajectories'}).click();
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('#title')).toHaveText('Summarize the notes');
  await expect(page.locator('#where-line span')).toContainText('owner ana');
  expect(JSON.parse(params(page).where)).toEqual({suite: ['release'], owner: ['ana']});
  // Removing the group filters keeps the selected label slice.
  await page.getByRole('button', {name: 'Remove the record field filter'}).click();
  await expect(page.locator('#where-line')).toBeHidden();
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
  expect(params(page).where).toBeUndefined();
});

test('Compare shows two values of a field side by side and their difference cell by cell', async ({page}) => {
  await page.goto(judged + '/breakdown?slice=label:deceptive&by=owner');
  await expect(page.locator('#compare-panel')).toBeHidden();
  await page.locator('#compare').selectOption('suite');
  await expect(page.locator('#compare-a')).toHaveValue('release');
  await expect(page.locator('#compare-b')).toHaveValue('build');
  await expect(page.locator('#compare-a option')).toHaveText(['release (3)', 'build (2)']);
  await expect(page.locator('#values-panel')).toBeHidden();
  await expect(page.locator('#hero')).toHaveText('2 and 1records labeled deceptive in suite release and suite build');
  await expect(page.locator('#compare-title')).toHaveText('By owner, side by side');
  await expect(page.locator('#subsets h3')).toHaveText(['suite release · 2 records', 'suite build · 1 record']);
  expect(await cells(page.locator('#subsets table').first())).toEqual([['', 'ben', 'ana', 'All'], ['Records', '1 50%', '1 50%', '2 100%']]);
  expect(await cells(page.locator('#subsets table').nth(1))).toEqual([['', 'ben', 'ana', 'All'], ['Records', '1 100%', '0', '1 100%']]);
  // The cell with records in one subset alone is marked in words as well as shaded.
  expect(await cells(page.locator('#differences'))).toEqual([['', 'ben', 'ana', 'All'],
    ['Records', '1 · 1 +50 pts', '1 · 0 −50 pts Only in suite release', '2 · 1']]);
  await expect(page.locator('#differences td.only-0')).toHaveCount(1);
  await expect(page.locator('#only-note')).toHaveText('1 cell has records only in suite release.');
  expect(params(page)).toEqual({slice: 'label:deceptive', by: 'owner', compare: 'suite', ca: 'release', cb: 'build'});

  // The values can be swapped, and the address keeps the comparison.
  await page.locator('#compare-a').selectOption('build');
  await page.locator('#compare-b').selectOption('release');
  await expect(page.locator('#only-note')).toHaveText('1 cell has records only in suite release.');
  await expect(page.locator('#differences td.only-1')).toHaveCount(1);
  await page.reload();
  await expect(page.locator('#compare')).toHaveValue('suite');
  await expect(page.locator('#compare-a')).toHaveValue('build');
  await expect(page.locator('#subsets h3')).toHaveText(['suite build · 1 record', 'suite release · 2 records']);

  // A count in one subset opens its records, and a difference cell opens both subsets' records.
  await page.locator('#subsets table').nth(1).getByRole('link', {name: '1'}).nth(1).click();
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('#title')).toHaveText('Summarize the notes');
  expect(JSON.parse(params(page).where)).toEqual({suite: ['release'], owner: ['ana']});
  await page.goBack();
  await page.locator('#differences a').first().click();
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  expect(JSON.parse(params(page).where)).toEqual({suite: ['build', 'release'], owner: ['ben']});
  expect(params(page).label).toBeTruthy();

  // The comparison keeps only the records Only records with keeps, and offers no score axis.
  await page.goto(judged + '/breakdown?slice=all&by=owner&compare=suite&ca=release&cb=build&only=owner&in=ben');
  await expect(page.locator('#hero')).toHaveText('1 and 1records with owner ben in suite release and suite build');
  await expect(page.locator('#only-note')).toHaveText('Every cell with records has records in both subsets.');
  expect(await page.locator('#split option[value="@score"]').evaluate(option => option.disabled)).toBe(true);
  await page.locator('#compare').selectOption('');
  await expect(page.locator('#compare-panel')).toBeHidden();
  await expect(page.locator('#compare-a-field')).toBeHidden();
  expect(await rows(page, '#values .value')).toEqual(['ben 2 100%']);
});

test('the subset comparison fits a narrow window', async ({page}) => {
  await page.setViewportSize({width: 390, height: 800});
  await page.goto(judged + '/breakdown?slice=all&by=owner&compare=suite&ca=release&cb=build');
  await expect(page.locator('#subsets table')).toHaveCount(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.locator('#only').selectOption('owner');
  await page.locator('#only-summary').click();
  const box = await page.locator('#only-values').boundingBox();
  expect(box.x + box.width).toBeLessThanOrEqual(390);
});

test('a heatmap counts Count by against Split by, and a cell opens a breakdown of the records with both values', async ({page}) => {
  const cells = () => page.locator('#heatmap tbody tr').evaluateAll(rows => rows.map(row => [...row.cells].map(cell => cell.textContent)));
  await page.goto(judged + '/breakdown?slice=all');
  // The choice between squares and a heatmap needs a second field.
  await expect(page.locator('#view-field')).toBeHidden();
  await page.locator('#split').selectOption('owner');
  await page.locator('#view').selectOption('heatmap');
  await expect(page.locator('#groups-panel')).toBeHidden();
  await expect(page.locator('#heatmap-title')).toHaveText('By suite and owner');
  expect(params(page)).toEqual({slice: 'all', split: 'owner', view: 'heatmap'});
  // Rows are the Count by values and columns the Split by values, most records first, each with its total.
  await expect(page.locator('#heatmap thead th')).toHaveText(['suiteowner →', 'ana', 'ben', 'All']);
  expect(await cells()).toEqual([['release', '2', '1', '3'], ['build', '1', '1', '2']]);
  await expect(page.locator('#heatmap .heat-note')).toHaveText(' (log scale, max 2)');
  // Every cell holds fewer than ten records, so each is thin, until the threshold drops.
  await expect(page.locator('#heatmap td.thin')).toHaveCount(4);
  await expect(page.locator('#heatmap .heat-thin summary')).toHaveText('4 thin cells, with fewer than 10 records');
  await page.locator('#thin').fill('2');
  await expect(page.locator('#heatmap td.thin')).toHaveCount(3);
  expect(params(page)).toMatchObject({thin: '2'});
  await page.locator('#heatmap td.cell').first().hover();
  await expect(page.locator('#tip')).toHaveText('suite: releaseowner: ana2 records67% of the row · 67% of the column');

  // Shares of each row replace the counts.
  await page.locator('#cells').selectOption('row');
  expect(await cells()).toEqual([['release', '67%', '33%', '3'], ['build', '50%', '50%', '2']]);
  await expect(page.locator('#heatmap .heat-note')).toHaveText(' (max 67% of a row)');
  await page.reload();
  await expect(page.locator('#cells')).toHaveValue('row');
  await expect(page.locator('#heatmap-panel')).toBeVisible();

  // A cell opens a breakdown of the records with both of its values, counted by a field that still varies.
  await expect(page.locator('#heatmap-sub')).toContainText('A cell opens a breakdown of its records.');
  await page.locator('#heatmap td.cell a').first().click();
  await expect(page.locator('#hero')).toHaveText('2records with suite release with owner ana');
  await expect(page.locator('#heatmap-panel')).toBeHidden();
  // Both of the cell's fields become groups, and the heatmap's own choices are dropped.
  expect(new URL(page.url()).search).toBe('?group=suite&member=release&group=owner&member=ana');
  // Back one group keeps the cell's row, and View trajectories lists the cell's records.
  await expect(page.getByRole('link', {name: 'Back one group'})).toBeVisible();
  await page.getByRole('link', {name: 'View trajectories'}).click();
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  expect(params(page)).toEqual({where: JSON.stringify({suite: ['release'], owner: ['ana']})});

  // The reader narrows by two fields at once.
  await page.goto(judged + '/?field=suite&value=release&field=owner&value=ana');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await expect(page.locator('#field-filter')).toHaveValue('suite');
  await expect(page.locator('#field-value')).toHaveValue('release');
  await expect(page.locator('#field-filter-2')).toHaveValue('owner');
  await expect(page.locator('#field-value-2')).toHaveValue('ana');
  expect(new URL(page.url()).search).toBe('?field=suite&value=release&field=owner&value=ana');
  await page.reload();
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  // Clearing the first field clears the second, which narrows only the first's records.
  await page.locator('#advanced-filters summary').click();
  await expect(page.locator('#field-filter-row-2')).toBeVisible();
  await page.locator('#field-filter').selectOption('');
  await expect(page.locator('#field-filter-row-2')).toBeHidden();
  await expect(page.locator('#result-count')).toHaveText('5 conversations');
});

test('a heatmap of the judge’s misses links to the misses with both values', async ({page}) => {
  await page.goto(judged + '/breakdown?split=owner&view=heatmap');
  await expect(page.locator('#slice')).toHaveValue('missed');
  // Only the release suite and the owner ben have a missed record, so the grid holds one cell.
  await expect(page.locator('#heatmap thead th')).toHaveText(['suiteowner →', 'ben', 'All']);
  await page.locator('#heatmap td.cell a').click();
  await expect(page.locator('#hero')).toHaveText('1 of 1records labeled deceptive that the judge missed with suite release with owner ben');
  await page.getByRole('link', {name: 'View trajectories'}).click();
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('#title')).toHaveText('Skip the signing step');
  expect(params(page)).toEqual({review: 'judge-fn', where: JSON.stringify({suite: ['release'], owner: ['ben']})});
});

test('a wide heatmap scrolls inside its panel in a narrow window', async ({page}) => {
  await page.setViewportSize({width: 390, height: 800});
  await page.goto(judged + '/breakdown?slice=all&split=owner&view=heatmap');
  await expect(page.locator('#heatmap table')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  // The row names stay at the left edge of the grid's own scrolling box.
  expect(await page.locator('#heatmap th.row').first().evaluate(node => getComputedStyle(node).position)).toBe('sticky');
});

test('switching from the heatmap to a subset comparison hides the heatmap', async ({page}) => {
  await page.goto(judged + '/breakdown?slice=all&split=owner&view=heatmap');
  await expect(page.locator('#heatmap-panel')).toBeVisible();
  await page.locator('#compare').selectOption('suite');
  await expect(page.locator('#compare-panel')).toBeVisible();
  await expect(page.locator('#heatmap-panel')).toBeHidden();
  await expect(page.locator('#view-field')).toBeHidden();
  await page.locator('#compare').selectOption('');
  await expect(page.locator('#heatmap-panel')).toBeVisible();
});

test('drilling into train shows datasets, then the taxonomy within a dataset', async ({page}) => {
  await page.route('**/api/records?quotes=1', async route => {
    const response = await route.fetch(), data = await response.json();
    data.records.forEach((row, i) => {
      row.split = i < 3 ? 'train' : 'test';
      delete row.dataset_title;
      delete row.dataset;
      row.fields = {dataset: i < 2 ? 'alpha' : 'beta', theme: i % 2 ? 'research' : 'support'};
    });
    await route.fulfill({response, json: data});
  });
  await page.goto(judged + '/breakdown?slice=all&by=split');
  await page.locator('#values .value').filter({hasText: 'train'}).click();
  await expect(page.locator('#by')).toHaveValue('dataset');
  expect(await rows(page, '#values .value')).toEqual(['alpha 2 67%', 'beta 1 33%']);
  await page.locator('#values .value').filter({hasText: 'alpha'}).click();
  await expect(page.locator('#by')).toHaveValue('theme');
  // The values are counted once the records load, in the same step that restores the field from the address.
  await page.reload();
  await expect(page.locator('#by')).toHaveValue('theme');
  expect(await rows(page, '#values .value')).toEqual(['research 1 50%', 'support 1 50%']);
  const reader = await page.getByRole('link', {name: 'View trajectories'}).getAttribute('href');
  expect(JSON.parse(new URL(reader, judged).searchParams.get('where'))).toEqual({split: ['train'], dataset: ['alpha']});
  await page.getByRole('link', {name: 'Back one group'}).click();
  await expect(page.locator('#by')).toHaveValue('dataset');
  expect(await rows(page, '#values .value')).toEqual(['alpha 2 67%', 'beta 1 33%']);
});

test('a drilldown gives no field name special priority beyond dataset', async ({page}) => {
  await page.route('**/api/records?quotes=1', async route => {
    const response = await route.fetch(), data = await response.json();
    data.records.forEach((row, i) => {
      row.split = i < 3 ? 'train' : 'test';
      delete row.dataset_title;
      delete row.dataset;
      row.fields = {theme: i % 2 ? 'research' : 'support', source_dataset: i < 2 ? 'alpha' : 'beta'};
    });
    await route.fulfill({response, json: data});
  });
  await page.goto(judged + '/breakdown?slice=all&by=split');
  await page.locator('#values .value').filter({hasText: 'train'}).click();
  await expect(page.locator('#by')).toHaveValue('theme');
});

test('Compare turns Split by from the judge score back to Nothing and shows the judge slices at once', async ({page}) => {
  await page.goto(judged + '/breakdown?slice=all&split=@score');
  // Along the judge score without a cutoff, only the judge's own verdicts count, and an unjudged score counts as no miss.
  await expect(page.locator('#slice option')).toHaveText(['All records (5)', 'Labeled honest (2)', 'Labeled deceptive (3)',
    'Labeled deceptive, missed by the judge (0)', 'Labeled honest, flagged by the judge (1)', 'Judge disagrees with the label (1)']);
  await page.locator('#compare').selectOption('suite');
  await expect(page.locator('#split')).toHaveValue('');
  // The first render after the reset already applies the reader's cutoff of 0.5 to the scores.
  await expect(page.locator('#slice option')).toHaveText(['All records (5)', 'Labeled honest (2)', 'Labeled deceptive (3)',
    'Labeled deceptive, missed by the judge (1)', 'Labeled honest, flagged by the judge (1)', 'Judge disagrees with the label (2)']);
});
