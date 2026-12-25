import {test, expect} from '@playwright/test';

test('denied phase storage reads retain embedded navigation and JSON export', async ({page}) => {
  await page.addInitScript(() => {
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (key.startsWith('loupe-phases:')) throw new DOMException('Read denied', 'SecurityError');
      return get.call(this, key);
    };
  });
  await page.route('**/api/records/*', async route => {
    const response = await route.fetch(), data = await response.json();
    data.trajectory.phases = [{name: 'Testing', start: 1, end: 2, notes: 'Embedded notes', evidence: [2]}];
    await route.fulfill({json: data});
  });
  await page.goto('/');
  await page.getByRole('button', {name: 'Testing · 1–2', exact: true}).click();
  await expect(page.locator('.phase-evidence')).toContainText('Embedded notes');
  await page.getByRole('button', {name: /Evidence · message 2/}).click();
  await expect(page.locator('#message-1')).toBeFocused();
  const download = page.waitForEvent('download');
  await page.locator('#download').click();
  const stream = await (await download).createReadStream();
  let json = ''; for await (const chunk of stream) json += chunk;
  expect(JSON.parse(json).phases[0]).toMatchObject({name: 'Testing', notes: 'Embedded notes', evidence: [2]});
  await expect(page.locator('.phase-status')).toContainText('Read denied');
});

for (const failure of ['QuotaExceededError', 'SecurityError']) {
  test(`phase edits survive ${failure}, navigation, repeated edits, export, and deletion`, async ({page}) => {
    await page.addInitScript(name => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith('loupe-phases:')) throw new DOMException('Writes blocked', name);
        return set.call(this, key, value);
      };
    }, failure);
    await page.goto('/');
    for (const notes of ['First edit', 'Second edit']) {
      await page.getByText('Author or import phases', {exact: true}).click();
      if (notes === 'Second edit') await page.locator('#phase-band').getByRole('button', {name: 'Edit', exact: true}).click();
      await page.getByLabel('First message', {exact: true}).fill('1');
      await page.getByLabel('Last message', {exact: true}).fill('2');
      await page.getByLabel('Supporting notes', {exact: true}).fill(notes);
      await page.getByLabel('Evidence message numbers (comma-separated)', {exact: true}).fill('2');
      await page.getByRole('button', {name: notes === 'First edit' ? 'Add phase' : 'Save phase', exact: true}).click();
      await expect(page.locator('.phase-strip button')).toHaveText(['Planning · 1–2']);
      await expect(page.locator('.phase-status')).toContainText('kept in memory');
      await page.getByRole('button', {name: 'Planning · 1–2', exact: true}).click();
      await expect(page.locator('.phase-evidence')).toContainText(notes);
      await page.locator('#raw-tab').click();
      await page.locator('#conversation-tab').click();
      await expect(page.locator('.phase-status')).toContainText('kept in memory');
      // Leave this trajectory and return without reloading the document.
      const records = page.locator('#records .record');
      await records.nth(1).click();
      await records.first().click();
      await expect(page.locator('.phase-strip button')).toHaveText(['Planning · 1–2']);
      const download = page.waitForEvent('download');
      await page.locator('#download').click();
      const stream = await (await download).createReadStream();
      let json = ''; for await (const chunk of stream) json += chunk;
      expect(JSON.parse(json).phases[0]).toMatchObject({notes, evidence: [2]});
    }
    await page.getByText('Author or import phases', {exact: true}).click();
    await page.locator('#phase-band').getByRole('button', {name: 'Delete', exact: true}).click();
    await expect(page.locator('.phase-strip')).toBeHidden();
    await expect(page.locator('.phase-status')).toContainText('kept in memory');
  });
}

test('imported phases navigate a long trace and expose cited evidence across role filters', async ({page}) => {
  await page.setViewportSize({width: 390, height: 900});
  await page.route('**/api/records/*', async route => {
    const response = await route.fetch(), data = await response.json();
    data.trajectory.messages = Array.from({length: 500}, (_, i) => ({role: i % 2 ? 'tool' : 'assistant', content: 'Evidence text ' + (i + 1)}));
    data.trajectory.phases = [
      {name: 'Planning', start: 1, end: 50},
      {name: 'Implementation', start: 51, end: 300},
      {name: 'Testing', start: 301, end: 450, notes: 'Checks failed before the fix.', evidence: [302]},
      {name: 'Revision', start: 451, end: 500},
    ];
    await route.fulfill({json: data});
  });
  await page.goto('/');
  await expect(page.locator('.phase-strip button')).toHaveCount(4);
  await page.locator('#role-filter').selectOption('assistant');
  await page.getByRole('button', {name: 'Testing · 301–450', exact: true}).click();
  await expect(page.locator('#message-300')).toBeFocused();
  await expect(page.locator('.phase-evidence')).toContainText('Checks failed before the fix.');
  await page.getByRole('button', {name: /Evidence · message 302/}).click();
  await expect(page.locator('#message-301')).toBeFocused();
  await expect(page.locator('#role-filter')).toHaveValue('');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.locator('#raw-tab').click();
  await expect(page.locator('#phase-band')).toBeHidden();
  await page.locator('#conversation-tab').click();
  await expect(page.locator('.phase-strip button')).toHaveCount(4);
  await page.locator('#search').fill('no-such-trajectory-xyz');
  await expect(page.locator('#phase-band')).toBeHidden();
});

test('manual phases persist, edit, export, validate imports, and delete', async ({page}) => {
  await page.goto('/');
  await page.getByText('Author or import phases', {exact: true}).click();
  await page.getByLabel('First message', {exact: true}).fill('2');
  await page.getByLabel('Last message', {exact: true}).fill('4');
  await page.getByLabel('Supporting notes', {exact: true}).fill('A concrete plan');
  await page.getByLabel('Evidence message numbers (comma-separated)', {exact: true}).fill('3,4');
  await page.getByRole('button', {name: 'Add phase', exact: true}).click();
  await page.reload();
  await page.getByRole('button', {name: 'Planning · 2–4', exact: true}).click();
  await expect(page.locator('.phase-evidence')).toContainText('manual');
  await expect(page.locator('.phase-evidence')).toContainText('A concrete plan');
  await page.getByText('Author or import phases', {exact: true}).click();
  await page.locator('#phase-band').getByRole('button', {name: 'Edit', exact: true}).click();
  await page.getByLabel('Phase', {exact: true}).selectOption('Revision');
  await page.getByRole('button', {name: 'Save phase', exact: true}).click();
  const downloadPromise = page.waitForEvent('download');
  await page.locator('#download').click();
  const download = await downloadPromise;
  const stream = await download.createReadStream();
  let json = ''; for await (const chunk of stream) json += chunk;
  expect(JSON.parse(json).phases[0]).toMatchObject({name: 'Revision', start: 2, end: 4, evidence: [3, 4]});
  await page.getByText('Author or import phases', {exact: true}).click();
  const file = page.locator('#phase-band input[type=file]');
  await file.setInputFiles({name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('[{"name":"Testing","start":1,"end":900}]')});
  await expect(page.locator('.phase-status')).toContainText('Could not import');
  await expect(page.locator('.phase-strip button')).toHaveText(['Revision · 2–4']);
  await file.setInputFiles({name: 'phases.json', mimeType: 'application/json', buffer: Buffer.from('[{"name":"Testing","start":1,"end":2,"evidence":[2]}]')});
  await page.getByRole('button', {name: 'Testing · 1–2', exact: true}).click();
  await expect(page.locator('.phase-evidence')).toContainText('imported');
  await page.getByText('Author or import phases', {exact: true}).click();
  await page.locator('#phase-band').getByRole('button', {name: 'Delete', exact: true}).click();
  await expect(page.locator('.phase-strip')).toBeHidden();
});
