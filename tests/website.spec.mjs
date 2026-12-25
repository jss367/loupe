import {test, expect} from '@playwright/test';

const site = new URL('../docs/index.html', import.meta.url);

test('Loupe website links to full screenshots and copies the example setup', async ({page}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {writeText: async text => { window.copied = text; }},
    });
  });
  await page.goto(site.href);
  await expect(page.locator('.shot')).toHaveCount(2);
  for (const shot of await page.locator('.shot').all()) {
    const image = shot.locator('img');
    await image.scrollIntoViewIfNeeded();
    await expect(image).toHaveJSProperty('src', new URL(await shot.getAttribute('href'), site).href);
    await expect(image).toHaveJSProperty('naturalWidth', Number(await image.getAttribute('width')));
  }

  await page.getByRole('link', {name: 'Install Loupe'}).click();
  await expect(page).toHaveURL(new URL('#install', site).href);
  await page.getByRole('button', {name: 'Copy commands'}).click();
  const copied = await page.evaluate(() => window.copied);
  expect(copied).toBe(await page.locator('pre code').textContent());
  expect(copied).toContain('git clone https://github.com/jss367/loupe.git');
  expect(copied).toContain('server.py --conversations examples/conversations.json');
});

test('the website fits a narrow viewport', async ({page}) => {
  await page.setViewportSize({width: 320, height: 700});
  await page.goto(site.href);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('magnifying the right edge keeps the handle on screen', async ({page}) => {
  await page.goto(site.href);
  const screenshot = page.locator('.hero .shot');
  const bounds = await screenshot.boundingBox();
  await screenshot.hover({position: {x: bounds.width - 2, y: bounds.height / 2}});
  await expect(page.locator('#lens')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize().width);
});
