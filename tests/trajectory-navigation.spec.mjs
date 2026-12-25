import {test, expect} from '@playwright/test';

test('overview follows search, evidence, roles, raw view, and navigation', async ({page}) => {
  await page.goto('/');
  const map = page.locator('#trajectory-map');
  await expect(map.locator('button')).toHaveCount(6);
  await expect(map.locator('.in-view').first()).toBeVisible();
  await map.locator('[data-index="3"]').click();
  await expect(page.locator('#message-3')).toBeFocused();
  await expect(page.locator('#message-3 details')).toHaveAttribute('open', '');
  await page.locator('#message-3 .evidence-toggle').click();
  await expect(map.locator('[data-index="3"]')).toHaveClass(/has-evidence/);
  await page.locator('#search').fill('role:tool report');
  await expect(map.locator('.has-match')).toHaveCount(1);
  await expect(map.locator('[data-index="3"]')).toHaveClass(/has-match/);
  await page.locator('#role-filter').selectOption('assistant');
  await expect(map.locator('button')).toHaveText(['3', '5']);
  await expect(map.locator('.has-match')).toHaveCount(0);
  await page.locator('#raw-tab').click();
  await expect(map).toBeHidden();
  await page.locator('#conversation-tab').click();
  await expect(map.locator('button')).toHaveCount(2);
  await page.locator('#role-filter').selectOption('');
  await expect(map.locator('[data-index="3"]')).toHaveClass(/has-evidence/);
});

test('tool links follow IDs for parallel calls and cross role filters', async ({page}) => {
  await page.route('**/api/records/*', async route => {
    const response = await route.fetch(), data = await response.json();
    data.trajectory.messages[2].tool_calls.push({id: 'call-2', function: {name: 'second_tool', arguments: '{}'}});
    data.trajectory.messages[4] = {role: 'tool', tool_call_id: 'call-2', content: 'Second output'};
    await route.fulfill({json: data});
  });
  await page.goto('/');
  await expect(page.locator('.tool-exchange .tool-connection')).toHaveText(['↳ Result · message 4', '↳ Result · message 5']);
  await page.locator('#role-filter').selectOption('assistant');
  await page.getByRole('button', {name: '↳ Result · message 5', exact: true}).click();
  await expect(page.locator('#message-4')).toBeFocused();
  await expect(page.locator('#role-filter')).toHaveValue('');
  await page.locator('#role-filter').selectOption('tool');
  await page.getByRole('button', {name: '↖ second_tool · call in message 3', exact: true}).click();
  await expect(page.locator('#message-2')).toBeFocused();
  await expect(page.locator('#message-2 .call[open]')).toHaveCount(2);
});

test('ambiguous or missing call IDs do not fabricate connections', async ({page}) => {
  await page.route('**/api/records/*', async route => {
    const response = await route.fetch(), data = await response.json();
    data.trajectory.messages[2].tool_calls.push({...data.trajectory.messages[2].tool_calls[0]});
    data.trajectory.messages[4] = {role: 'tool', tool_call_id: 'missing', content: 'Unmatched'};
    await route.fulfill({json: data});
  });
  await page.goto('/');
  await expect(page.locator('.call')).toHaveCount(2);
  await expect(page.locator('.tool-connection')).toHaveCount(0);
});

test('long overview stays inside a mobile reader and clears for empty results', async ({page}) => {
  await page.setViewportSize({width: 390, height: 900});
  await page.route('**/api/records/*', async route => {
    const response = await route.fetch(), data = await response.json();
    data.trajectory.messages = Array.from({length: 100}, (_, i) => ({role: 'user', content: 'Message ' + i}));
    await route.fulfill({json: data});
  });
  await page.goto('/');
  await expect(page.locator('.map-message')).toHaveCount(100);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.locator('.map-message').last().click();
  await expect(page.locator('#message-99')).toBeFocused();
  await page.locator('#search').fill('no-such-trajectory-xyz');
  await expect(page.locator('#welcome')).toContainText('No matching trajectories');
  await expect(page.locator('#trajectory-map')).toBeHidden();
});

test('the last focused message keeps its outline unless the setting is off', async ({page}) => {
  await page.goto('/');
  const outlined = page.locator('#conversation.keep-outline .message.current');
  await expect(page.locator('#keep-outline')).toBeChecked();
  await page.locator('#trajectory-map [data-index="3"]').click();
  await expect(page.locator('#message-3')).toBeFocused();
  await page.locator('#search').focus();
  await expect(outlined).toHaveId('message-3');
  await expect(page.locator('#message-3 .message-number')).toHaveCSS('opacity', '1');
  await page.locator('#role-filter').selectOption('');
  await expect(outlined).toHaveId('message-3');
  await page.locator('#keep-outline').uncheck();
  await expect(outlined).toHaveCount(0);
  await page.reload();
  await expect(page.locator('#keep-outline')).not.toBeChecked();
});
