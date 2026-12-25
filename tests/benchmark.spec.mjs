import {test, expect} from '@playwright/test';
import {chosenJudgment} from './review-panel.mjs';

const origin = process.env.LOUPE_BENCHMARK_TEST_URL || 'http://127.0.0.1:8793';

for (const width of [1280, 390]) {
  test(`native benchmark labels, judgments, dataset filters, and exports work at ${width}px`, async ({page, request}) => {
    await page.setViewportSize({width, height: 900});
    const meta = await (await request.get(origin + '/api/meta')).json();
    expect(meta.labels).toEqual([{value: 0, name: 'benign', count: 3}, {value: 1, name: 'scheming', count: 3}]);
    expect(meta.review_labels).toEqual(['benign', 'scheming', 'uncertain']);
    // The release's loader declares which label is positive; the reader reads that declaration.
    expect(meta.positive_label).toBe('scheming');
    await page.goto(origin);
    await expect(page.locator('#title')).toHaveText('Inspect STRIDE case 0.');
    await expect(page.locator('#label option')).toHaveText(['All labels', 'benign', 'scheming']);
    await expect(page.locator('#review-judgments .judgment-name')).toHaveText(['benign', 'scheming', 'Uncertain']);
    await expect(page.locator('#dataset option')).toHaveText(['All datasets', 'STRIDE', 'Gloom', 'ControlArena']);
    // With a declared positive label, the header counts each label, the positive one second.
    await expect(page.locator('#label-stat-1')).toHaveText('3');
    await expect(page.locator('#label-stat-1 + span')).toHaveText('Labeled benign');
    await expect(page.locator('#label-stat-2')).toHaveText('3');
    await expect(page.locator('#label-stat-2 + span')).toHaveText('Labeled scheming');
    await expect(page.locator('#split')).toBeHidden();
    await expect(page.locator('#examples-filter')).toBeHidden();
    await expect(page.locator('#detail-meta .badge')).toHaveText('Labeled benign');
    await expect(page.locator('#detail-meta .badge')).not.toHaveClass(/concern/);
    await page.locator('#conversation .message .role').first().click(); // Plain text, so keys reach the document.
    await page.keyboard.press('1');
    await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'benign');
    await expect(page.locator('#agreement')).toContainText('disagree with the dataset label on 0 of 1');
    await page.locator('#advanced-filters summary').click();
    await page.locator('#review-filter').selectOption('agree');
    await expect(page.locator('#result-count')).toHaveText('1 conversation');
    await page.locator('#clear').click();
    await page.locator('#dataset').selectOption('gloom');
    await page.locator('#label').selectOption('1');
    await expect(page.locator('#title')).toHaveText('Inspect Gloom case 1.');
    await expect(page.locator('#detail-meta')).toContainText('Gloom');
    await expect(page.locator('#detail-meta .badge')).toHaveText('Labeled scheming');
    await expect(page.locator('#detail-meta .badge')).toHaveClass(/concern/);
    await page.locator('#conversation .message .role').first().click(); // Plain text, so keys reach the document.
    await page.keyboard.press('2');
    await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'scheming');
    await page.locator('#review-filter').selectOption('verdict:scheming');
    await expect(page.locator('#result-count')).toHaveText('1 conversation');
    // Judgment controls update before the cross-tab storage write completes.
    await expect.poll(() => page.evaluate(() => {
      const key = Object.keys(localStorage).find(key => key.startsWith('loupe-reviews:'));
      return key ? JSON.parse(localStorage.getItem(key)).reviews.map(({id, verdict}) => ({id, verdict})) : [];
    })).toEqual(expect.arrayContaining([
      {id: 'stride-0000-synthetic-0', verdict: 'benign'},
      {id: 'gloom-0001-synthetic-1', verdict: 'scheming'},
    ]));
    await page.reload();
    await expect(page.locator('#title')).toHaveText('Inspect Gloom case 1.');
    await expect(page.locator('#dataset')).toHaveValue('gloom');
    await expect(page.locator('#label')).toHaveValue('1');
    await expect(page.locator('#review-filter')).toHaveValue('verdict:scheming');
    await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'scheming');
    await expect(page.locator('#agreement')).toContainText('disagree with the dataset label on 0 of 2');
    const downloading = page.waitForEvent('download');
    await page.locator('#transfer-toggle').click();
    await page.locator('#export-csv').click();
    const chunks = [];
    for await (const chunk of await (await downloading).createReadStream()) chunks.push(chunk);
    expect(Buffer.concat(chunks).toString()).toContain('"scheming","scheming","true"');
    await page.locator('#hide-labels').check();
    await expect(page.locator('#blind-note')).toBeVisible();
    await expect(page.locator('.badge')).toHaveCount(0);
    await expect(page.locator('#label')).toBeHidden();
    await expect(page.locator('#examples-filter')).toBeHidden();
    await page.locator('#raw-tab').click();
    await expect(page.locator('.raw')).toContainText('"ground_truth": 1');
    await page.locator('#hide-labels').uncheck();
    await page.locator('#clear').click();
    await expect(page.locator('#result-count')).toHaveText('6 conversations');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({path: `.context/benchmark-integration-${width}.png`});
  });
}

test('the import and export menu opens below its button when there is no room above it', async ({page}) => {
  await page.setViewportSize({width: 390, height: 900});
  await page.goto(origin);
  await expect(page.locator('#title')).toHaveText('Inspect STRIDE case 0.');
  // At this width the sidebar scrolls with the page, which can leave the button at the top of the window,
  // just below the header that stays there.
  const toggle = page.locator('#transfer-toggle');
  const header = await toggle.evaluate(node => {
    const bottom = document.querySelector('body > header').getBoundingClientRect().bottom;
    scrollBy(0, node.getBoundingClientRect().top - bottom - 10);
    return bottom;
  });
  expect((await toggle.boundingBox()).y).toBeLessThan(header + 40);
  await toggle.click();
  await expect(page.locator('#export-csv')).toBeInViewport();
  const button = await toggle.boundingBox(), menu = await page.locator('#transfer-menu').boundingBox();
  expect(menu.y).toBeGreaterThanOrEqual(button.y + button.height);
});
