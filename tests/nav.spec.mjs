import {test, expect} from '@playwright/test';

const judged = 'http://127.0.0.1:8800';
const pages = {'Prompt versions': '/prompts', Trajectories: '/', Datasets: '/catalog', Breakdown: '/breakdown', Covariates: '/covariates', Brief: '/brief', Oversight: '/oversight/overview'};

test('every page has the same links in its header and marks the open page', async ({page}) => {
  const {title} = await (await page.request.get(judged + '/api/meta')).json();
  for (const [name, path] of Object.entries(pages)) {
    await page.goto(judged + path);
    const collection = page.locator('header .reader-collection');
    if (name === 'Trajectories') await expect(collection).toContainText('Open dataset · ' + title);
    else await expect(collection).toHaveCount(0);
    const links = page.locator('header .site-nav a');
    await expect(links).toHaveText(['Oversight', 'Prompt versions', 'Datasets', 'Trajectories', 'Breakdown', 'Covariates', 'Brief']);
    const current = page.locator('header .site-nav [aria-current=page]');
    await expect(current).toHaveText(name);
    // The open page is a mark and not a link, so a stray click cannot reload it and lose the view.
    await expect(current).not.toHaveAttribute('href');
    // Every other page is a link to its path, with the view it was left at when it has one.
    for (const other of Object.keys(pages)) {
      if (other !== name) await expect(links.filter({hasText: other})).toHaveAttribute('href', new RegExp('^' + pages[other] + '([?#].*)?$'));
    }
    await expect(page.locator('#catalog-link')).toBeVisible();
  }
  // The links sit at the same place on every page.
  const places = [];
  for (const path of Object.values(pages)) {
    await page.goto(judged + path);
    places.push(await page.locator('header .site-nav').boundingBox());
  }
  for (const place of places) expect(place).toEqual(places[0]);
});

test('each link reopens its page where it was left', async ({page}) => {
  await page.goto(judged);
  await page.locator('#search').fill('upload');
  await page.locator('.record', {hasText: 'Retry the upload'}).click();
  await expect(page).toHaveURL(judged + '/?q=upload#all-0001-retry');
  await expect(page.locator('#detail-head h2')).toHaveText('Retry the upload');

  await page.locator('header .site-nav a', {hasText: 'Breakdown'}).click();
  await expect(page).toHaveURL(judged + '/breakdown');
  await page.locator('#split').selectOption('owner');
  await expect(page).toHaveURL(judged + '/breakdown?split=owner');

  // The reader comes back with its search and its record.
  const reader = page.locator('header .site-nav a', {hasText: 'Trajectories'});
  await expect(reader).toHaveAttribute('href', '/?q=upload#all-0001-retry');
  await reader.click();
  await expect(page).toHaveURL(judged + '/?q=upload#all-0001-retry');
  await expect(page.locator('#search')).toHaveValue('upload');
  await expect(page.locator('#detail-head h2')).toHaveText('Retry the upload');

  // The breakdown comes back with its split.
  const breakdown = page.locator('header .site-nav a', {hasText: 'Breakdown'});
  await expect(breakdown).toHaveAttribute('href', '/breakdown?split=owner');
  await breakdown.click();
  await expect(page.locator('#split')).toHaveValue('owner');
});

test('a page reached with Back links to the views kept since it was left', async ({page}) => {
  await page.goto(judged);
  await expect(page).toHaveURL(judged + '/#all-0000-tidy');
  await expect(page.locator('header .site-nav a', {hasText: 'Breakdown'})).toHaveAttribute('href', '/breakdown');
  await page.locator('header .site-nav a', {hasText: 'Breakdown'}).click();
  await expect(page).toHaveURL(judged + '/breakdown');
  await page.locator('#split').selectOption('owner');
  await expect(page).toHaveURL(judged + '/breakdown?split=owner');

  // The reader may come back from the back-forward cache, without running its scripts again.
  await page.goBack();
  await expect(page).toHaveURL(judged + '/#all-0000-tidy');
  await expect(page.locator('header .site-nav a', {hasText: 'Breakdown'})).toHaveAttribute('href', '/breakdown?split=owner');
});

test('a view kept for another collection is not reopened', async ({page}) => {
  await page.addInitScript(() => sessionStorage.setItem('loupe.views', JSON.stringify({collection: 'another', views: {reader: '?q=upload#retry'}})));
  await page.goto(judged + '/breakdown');
  await expect(page.locator('#page')).toBeVisible();
  await expect(page.locator('header .site-nav a', {hasText: 'Trajectories'})).toHaveAttribute('href', '/');
});

test('the open dataset name fits a narrow Trajectories window', async ({page}) => {
  const title = 'long-dataset-name-'.repeat(8);
  await page.route('**/api/meta', async route => {
    const response = await route.fetch();
    await route.fulfill({json: {...await response.json(), title}});
  });
  await page.setViewportSize({width: 320, height: 844});
  await page.goto(judged);
  const label = page.locator('header .reader-collection summary');
  await expect(label).toContainText(title);
  const box = await label.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(320);
  expect(await label.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('the installed app opens the Oversight overview', async ({page}) => {
  const response = await page.request.get('/manifest.webmanifest');
  const manifest = await response.json();
  await page.goto(manifest.start_url);
  await expect(page.getByRole('heading', {name: 'Oversight overview'})).toBeVisible();
  await expect(page.locator('.site-nav a').first()).toHaveAttribute('aria-current', 'page');
});

test('a page whose modules fail to load says why instead of loading forever', async ({page}) => {
  // A server started before the checkout gained a module answers 404 for it.
  await page.route('**/reader-start.mjs', route => route.fulfill({status: 404, body: 'Not found'}));
  await page.goto(judged);
  const note = page.locator('.load-failure[role=alert]');
  await expect(note).toContainText('Part of this page did not load');
  await expect(note).toContainText('service.py install');
  // This server is not the background service, so it cannot restart itself.
  await expect(note.getByRole('button', {name: 'Update Loupe'})).toHaveCount(0);
  await expect(note).toHaveCount(1);
});

test('the load failure note offers Update Loupe when the server can restart itself', async ({page}) => {
  await page.route('**/breakdown.mjs', route => route.fulfill({status: 404, body: 'Not found'}));
  await page.route('**/api/meta', async route => {
    const response = await route.fetch();
    await route.fulfill({response, json: {...await response.json(), can_update: true}});
  });
  let posted = 0;
  await page.route('**/api/update', route => {
    if (route.request().method() !== 'POST') return route.fallback();
    posted++;
    return route.fulfill({json: {updated: false}});
  });
  await page.goto(judged + '/breakdown');
  const note = page.locator('.load-failure');
  await note.getByRole('button', {name: 'Update Loupe'}).click();
  await expect(note).toContainText('already running the current code');
  expect(posted).toBe(1);
});

test('pages that load normally show no load failure note', async ({page}) => {
  for (const path of Object.values(pages)) {
    await page.goto(judged + path);
    await expect(page.locator('.site-nav a').first()).toBeVisible();
  }
  await expect(page.locator('.load-failure')).toHaveCount(0);
});

test('the load failure note scrolls away and leaves the header links uncovered', async ({page}) => {
  await page.route('**/breakdown.mjs', route => route.fulfill({status: 404, body: 'Not found'}));
  await page.setViewportSize({width: 420, height: 400});
  await page.goto(judged + '/breakdown');
  const note = page.locator('.load-failure');
  await expect(note).toBeVisible();
  await page.evaluate(() => document.body.append(Object.assign(document.createElement('div'), {style: 'height: 3000px'})));
  await page.mouse.wheel(0, 1500);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
  // The header's first link is the topmost element at its own position, so the note does not cover it.
  const link = page.locator('header .site-nav a').first();
  const box = await link.boundingBox();
  const covered = await page.evaluate(({x, y}) => !document.elementFromPoint(x, y)?.closest('header'), {x: box.x + box.width / 2, y: box.y + box.height / 2});
  expect(covered).toBe(false);
});
