import {test, expect} from '@playwright/test';

test('Update Loupe waits for the new server and reloads the current view', async ({page}) => {
  let instance = 'old';
  let checks = 0;
  let updates = 0;
  await page.route('**/api/meta', async route => {
    const response = await route.fetch();
    const meta = await response.json();
    await route.fulfill({response, json: {...meta, can_update: true,
      ...(instance === 'new' ? {update_notice: 'Loupe updated.'} : {})}});
  });
  await page.route('**/api/update', async route => {
    if (route.request().method() === 'POST') {
      expect(route.request().headers()['x-loupe-open']).toBe('1');
      updates++;
      return route.fulfill({json: {updated: true, instance}});
    }
    checks++;
    if (checks === 2) return route.abort();
    if (checks === 3) instance = 'new';
    return route.fulfill({json: {instance}});
  });
  await page.goto('/?sort=title');
  await expect(page).toHaveURL(/\?sort=title#.+$/);
  const url = page.url();
  const update = page.locator('#update-loupe');
  await expect(update).toBeHidden();
  await page.getByRole('button', {name: 'Settings', exact: true}).click();
  await update.click();
  await expect(update).toBeDisabled();
  await expect(page.getByRole('status').filter({hasText: 'Restarting Loupe…'})).toBeVisible();
  await expect(page.getByRole('status').filter({hasText: 'Loupe updated.'})).toBeVisible();
  await expect(page).toHaveURL(url);
  expect(updates).toBe(1);
  expect(checks).toBe(3);
});
