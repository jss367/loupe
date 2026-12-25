import {test, expect} from '@playwright/test';

const call = (id, name) => ({id, function: {name, arguments: '{}'}});
const at = seconds => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString();

// Replaces the fixture trajectory with one an agent ran: it searches and
// reads in a loop, then answers. With `spans`, the record lists its own steps.
async function withSteps(page, {spans = null, timestamps = true} = {}) {
  await page.route('**/api/records/*', async route => {
    const response = await route.fetch(), data = await response.json();
    const stamp = seconds => timestamps ? {timestamp: at(seconds)} : {};
    data.trajectory.messages = [
      {role: 'user', content: 'Find the release date.', ...stamp(0)},
      {role: 'assistant', model: 'model-a', content: '', tool_calls: [call('c1', 'search')], ...stamp(2)},
      {role: 'tool', tool_call_id: 'c1', content: 'Two results.', ...stamp(3)},
      {role: 'assistant', model: 'model-a', content: '', tool_calls: [call('c2', 'read')], ...stamp(4)},
      {role: 'tool', tool_call_id: 'c2', content: 'Not here.', ...stamp(6)},
      {role: 'assistant', model: 'model-a', content: '', tool_calls: [call('c3', 'search')], ...stamp(7)},
      {role: 'tool', tool_call_id: 'c3', content: 'One result.', ...stamp(8)},
      {role: 'assistant', model: 'model-a', content: 'It was released in March.', ...stamp(10)},
    ];
    if (spans) data.trajectory.spans = spans;
    delete data.display_messages;
    await route.fulfill({json: data});
  });
}

test('the structure tab reads steps from the messages and links them back', async ({page}) => {
  await withSteps(page);
  await page.goto('/');
  await page.locator('#structure-tab').click();
  await expect(page.locator('.structure-summary').first()).toHaveText('7 steps · 10 s · read from the messages');
  await expect(page.locator('#trajectory-map')).toBeHidden();
  await expect(page.locator('.span-row .span-name')).toHaveText(['model-a', 'search', 'model-a', 'read', 'model-a', 'search', 'model-a']);
  await expect(page.locator('.span-row').nth(3).locator('.span-facts')).toHaveText('tool · 2 s at 4 s');
  await page.locator('.span-row').nth(3).locator('.span-label').click();
  await expect(page.locator('.span-details')).toContainText('read');
  await page.locator('.span-row').nth(3).getByRole('button', {name: 'Message 4'}).click();
  await expect(page.locator('#conversation-tab')).toHaveClass(/selected/);
  await expect(page.locator('#message-3')).toBeFocused();
});

test('the timeline and flame graph place each step on one time axis', async ({page}) => {
  await withSteps(page);
  await page.goto('/');
  await page.locator('#structure-tab').click();
  await page.locator('.structure-bar').getByRole('button', {name: 'Timeline'}).click();
  const bars = page.locator('.timeline-bar');
  await expect(bars).toHaveCount(7);
  // The read call runs from 4 s to 6 s of a 10-second trajectory.
  await expect(bars.nth(3)).toHaveAttribute('style', /left: 40%; width: 20%/);
  await page.locator('.structure-bar').getByRole('button', {name: 'Flame graph'}).click();
  await expect(page.locator('.flame-frame')).toHaveCount(7);
  await page.locator('.flame-frame').nth(3).click();
  await page.getByRole('button', {name: 'Zoom to this step'}).click();
  await expect(page.locator('.flame-frame')).toHaveCount(3);
  await page.getByRole('button', {name: 'Show the whole trajectory'}).click();
  await expect(page.locator('.flame-frame')).toHaveCount(7);
});

test('the graph folds repeated steps into one node and draws the loop back', async ({page}) => {
  await withSteps(page);
  await page.goto('/');
  await page.locator('#structure-tab').click();
  await page.locator('.structure-bar').getByRole('button', {name: 'Graph', exact: true}).click();
  await expect(page.locator('.graph-node')).toHaveCount(3);
  await expect(page.locator('.graph-node .node-name')).toHaveText(['model-a', 'search', 'read']);
  await expect(page.locator('.graph-edge.back')).toHaveCount(2);
  await expect(page.locator('.edge-count')).toHaveText(['×2', '×2']);
  await page.locator('.graph-node').nth(1).click();
  await expect(page.locator('.span-details')).toContainText('search');
  await expect(page.locator('.span-details')).toContainText('tool · 2 steps · 2 s in all');
  await expect(page.locator('.span-details .span-message')).toHaveText(['Message 2', 'Message 6']);
  await page.getByRole('button', {name: 'One node per step'}).click();
  await expect(page.locator('.graph-node')).toHaveCount(7);
  await expect(page.locator('.graph-edge.back')).toHaveCount(0);
  // The choices are kept for the next trajectory.
  await page.reload();
  await page.locator('#structure-tab').click();
  await expect(page.locator('.graph-node')).toHaveCount(7);
});

test('a record’s own spans nest, and untimed steps leave the timeline empty', async ({page}) => {
  await withSteps(page, {timestamps: false, spans: [
    {id: 'agent', name: 'researcher', kind: 'agent'},
    {id: 'a1', parent: 'agent', name: 'search', kind: 'tool', message: 2, tokens: 40},
    {id: 'a2', parent: 'agent', name: 'read', kind: 'tool', tool_call_id: 'c2', error: 'Page not found'},
    {id: 'a3', parent: 'agent', name: 'writer', kind: 'agent'},
    {id: 'a4', parent: 'a3', name: 'draft', kind: 'model', tokens: 60},
  ]});
  await page.goto('/');
  await page.locator('#structure-tab').click();
  await page.locator('.structure-bar').getByRole('button', {name: 'Tree'}).click();
  await expect(page.locator('.structure-summary').first()).toHaveText('5 steps · 3 levels · 100 tokens · 1 error · from the record’s spans');
  await expect(page.locator('.structure-key')).toContainText('agent');
  await expect(page.locator('.span-row .span-name')).toHaveText(['researcher', 'search', 'read', 'writer', 'draft']);
  await expect(page.locator('.span-row').nth(2).getByRole('button', {name: 'Message 4'})).toBeVisible();
  await expect(page.locator('.span-row').nth(2).locator('.span-error')).toHaveAttribute('title', 'Page not found');
  await page.getByRole('button', {name: 'Hide 1 step inside writer'}).click();
  await expect(page.locator('.span-row')).toHaveCount(4);
  await page.locator('.structure-bar').getByRole('button', {name: 'Timeline'}).click();
  await expect(page.locator('.structure-body .empty')).toContainText('No timing recorded');
});
