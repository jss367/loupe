import {test, expect} from '@playwright/test';

test('tool argument search highlights the canonical JSON punctuation', async ({page}) => {
  await page.goto('/?q=' + encodeURIComponent('role:assistant :'));
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await expect(page.locator('#match-count')).toHaveText('1 matches');
  await page.locator('#next-match').click();
  await expect(page.locator('.call pre mark')).toHaveText(':');
  await expect(page.locator('.call')).toHaveAttribute('open', '');
});

test('long tool names and argument keys fit a narrow reader without interpreting HTML', async ({page}) => {
  await page.setViewportSize({width: 390, height: 900});
  const key = 'untrusted_' + 'k'.repeat(160), name = 'tool_' + 'n'.repeat(120);
  const payload = '<img src=x onerror=window.__argumentInjected=true>';
  await page.route('**/api/records/*', async route => {
    const response = await route.fetch(), data = await response.json();
    data.trajectory.messages[2].tool_calls[0].function = {name, arguments: {[key]: payload, code: 'line1\nline2'}};
    await route.fulfill({json: data});
  });
  await page.goto('/');
  const call = page.locator('.call');
  await expect(call.locator('.call-name')).toHaveText(name);
  await call.locator('summary').click();
  await expect(call.locator('dt')).toHaveText([key, 'code']);
  await expect(call.locator('dd.block')).toHaveText('line1\nline2');
  await expect(call.locator('img')).toHaveCount(0);
  expect(await page.evaluate(() => Boolean(window.__argumentInjected))).toBe(false);
  const bounds = await call.evaluate(element => {
    const right = element.getBoundingClientRect().right;
    return {overflow: element.scrollWidth - element.clientWidth,
      outside: [...element.querySelectorAll('dt,dd,.call-name')].some(child => child.getBoundingClientRect().right > right + 1)};
  });
  expect(bounds.overflow).toBeLessThanOrEqual(1);
  expect(bounds.outside).toBe(false);
  await call.locator('summary').focus();
  for (let index = 0; index < 6; index++) await page.keyboard.press('Enter');
  await expect(call).toHaveAttribute('open', '');
});

test('code fields and fenced code are colored by language', async ({page}) => {
  await page.route('**/api/records/*', async route => {
    const response = await route.fetch(), data = await response.json();
    data.trajectory.messages[2].tool_calls[0].function = {name: 'python', arguments: {code: 'import os\nprint("hi")  # done', timeout: 30, note: 'if in doubt'}};
    await route.fulfill({json: data});
  });
  await page.goto('/');
  const call = page.locator('.call');
  await call.locator('summary').click();
  await expect(call.locator('dd.block .tok-keyword')).toHaveText('import');
  await expect(call.locator('dd.block .tok-string')).toHaveText('"hi"');
  await expect(call.locator('dd.block .tok-comment')).toHaveText('# done');
  await expect(call.locator('dd:not(.block) span')).toHaveCount(0);
  await expect(page.locator('#message-4 pre.code')).toHaveText('print("**fenced**")');
  await expect(page.locator('#message-4 pre.code .tok-string')).toHaveText('"**fenced**"');
});

test('a search match across syntax tokens stays one mark', async ({page}) => {
  await page.goto('/');
  await page.locator('#search').fill('report');
  await expect(page.locator('.call pre mark .tok-string')).toHaveText('report');
  await page.locator('#regex').check();
  await page.locator('#search').fill('path\\W+rep');
  await expect(page.locator('#match-count')).toHaveText('1 matches');
  const mark = page.locator('.call pre mark');
  await expect(mark).toHaveText('path": "rep');
  await expect(mark.locator('.tok-key')).toHaveText('path"');
  await expect(mark.locator('.tok-string')).toHaveText('"rep');
  await page.locator('#search').fill('fenced\\W+\\)');
  await expect(page.locator('#message-4 pre.code mark')).toHaveText('fenced**")');
  await expect(page.locator('#message-4 pre.code mark .tok-string')).toHaveText('fenced**"');
});

test('an explicit unsupported language stays plain even on a python tool', async ({page}) => {
  await page.route('**/api/records/*', async route => {
    const response = await route.fetch(), data = await response.json();
    data.trajectory.messages[2].tool_calls[0].function = {name: 'python', arguments: {language: 'javascript', code: 'if (true) return 123;'}};
    await route.fulfill({json: data});
  });
  await page.goto('/');
  await expect(page.locator('.call dd')).toContainText(['javascript', 'if (true) return 123;']);
  await expect(page.locator('.call dd [class^="tok-"]')).toHaveCount(0);
});

test('syntax spans share a view budget independently of regex search marks', async ({page}) => {
  await page.route('**/api/records/*', async route => {
    const response = await route.fetch(), data = await response.json(), code = '1 '.repeat(10000);
    data.trajectory.messages[1].content = '```python\n' + '1 '.repeat(750) + '\n```';
    data.trajectory.messages[2].content = '```python\n' + code + '\n```';
    data.trajectory.messages[2].tool_calls[0].function = {name: 'python', arguments: {code, script: code}};
    await route.fulfill({json: data});
  });
  await page.goto('/');
  const colors = page.locator('#conversation [class^="tok-"]');
  await expect(colors.first()).toBeAttached();
  expect(await colors.count()).toBeLessThanOrEqual(2000);
  await page.locator('#regex').check();
  await page.locator('#search').fill('role:assistant .');
  await expect(page.locator('#match-count')).toHaveText(/^First \d+ matches shown$/);
  expect(await colors.count()).toBeLessThanOrEqual(2000);
  const marks = await page.locator('#conversation mark').count();
  expect(marks).toBeGreaterThan(0);
  expect(marks).toBeLessThanOrEqual(2000);
  await expect(page.locator('#message-1 mark')).toHaveCount(0);
  expect(await page.locator('#message-1 [class^="tok-"]').count()).toBeGreaterThan(0);
});

test('colored fences escape HTML, skip large payloads, and survive repeated view changes', async ({page}) => {
  const code = 'value = "<img src=x onerror=window.__codeInjected=true>"\n# </span><script>inert</script>';
  await page.route('**/api/records/*', async route => {
    const response = await route.fetch(), data = await response.json();
    data.trajectory.messages[4].content = '```py\n' + code + '\n```\n```python\n' + '1 '.repeat(25001) + '\n```';
    await route.fulfill({json: data});
  });
  await page.goto('/');
  const blocks = page.locator('#message-4 pre.code');
  await expect(blocks.first()).toHaveText(code);
  await expect(blocks.first().locator('.tok-string')).toContainText('<img');
  await expect(blocks.nth(1).locator('[class^="tok-"]')).toHaveCount(0);
  await expect(blocks.locator('img,script')).toHaveCount(0);
  for (let index = 0; index < 6; index++) {
    await page.locator('#raw-tab').click();
    await page.locator('#conversation-tab').click();
  }
  await expect(blocks.first()).toHaveText(code);
  expect(await page.evaluate(() => Boolean(window.__codeInjected))).toBe(false);
});

test('theme follows the system until overridden and carries between workspace pages', async ({page}) => {
  await page.emulateMedia({colorScheme: 'dark'});
  await page.goto('http://127.0.0.1:8799');
  const theme = page.getByRole('combobox', {name: 'Theme', exact: true});
  const body = page.locator('body');
  await page.getByRole('button', {name: 'Settings', exact: true}).click();
  await expect(theme).toHaveValue('system');
  const background = () => body.evaluate(el => getComputedStyle(el).backgroundColor);
  const dark = await background();
  await page.emulateMedia({colorScheme: 'light'});
  const light = await background();
  expect(light).not.toBe(dark);
  await theme.selectOption('dark');
  await expect(body).toHaveCSS('background-color', dark);
  await page.keyboard.press('Escape');
  await page.locator('#catalog-link').click();
  await page.getByRole('button', {name: 'Settings', exact: true}).click();
  await expect(theme).toHaveValue('dark');
  await expect(body).toHaveCSS('background-color', dark);
  await theme.selectOption('light');
  await page.emulateMedia({colorScheme: 'dark'});
  await page.reload();
  await page.getByRole('button', {name: 'Settings', exact: true}).click();
  await expect(theme).toHaveValue('light');
  await expect(body).toHaveCSS('background-color', light);
  await page.goto('http://127.0.0.1:8799/covariates');
  await page.getByRole('button', {name: 'Settings', exact: true}).click();
  await expect(theme).toHaveValue('light');
  await expect(body).toHaveCSS('background-color', light);
  await theme.selectOption('system');
  await expect(body).toHaveCSS('background-color', dark);
});
