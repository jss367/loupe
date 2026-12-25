import {test, expect} from '@playwright/test';

async function fixtureBundle(page) {
  const meta = await (await page.request.get('/api/meta')).json();
  const {records} = await (await page.request.get('/api/records')).json();
  return {format: 'loupe-annotation-layers', version: 1, revision: meta.revision, layers: [{id:'shared', name:'Shared findings', annotations: [0,1].map(i => ({
    id:'f'+i, trajectory_id:records[0].id, range:{start:i,end:i}, explanation:'Explanation',source:'Fixture',evidence:'Evidence',status:'pending',
  }))}]};
}
const uploadLayers = (page, bundle) => page.locator('#layers-file').setInputFiles({name:'layers.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(bundle))});
async function exportLayers(page) {
  await expect(page.locator('#export-layers')).toBeEnabled();
  await page.locator('#annotation-layers').evaluate(node => { node.open = true; });
  const pending = page.waitForEvent('download');
  await page.locator('#export-layers').click();
  const stream = await (await pending).createReadStream();
  let json = ''; for await (const chunk of stream) json += chunk;
  return JSON.parse(json);
}

test('interleaved tabs merge only changed decisions and visibility while retaining imported findings', async ({page, context}) => {
  await page.goto('/');
  await expect(page.locator('#import-layers')).toBeEnabled();
  const bundle = await fixtureBundle(page);
  await uploadLayers(page, bundle);
  const other = await context.newPage();
  await other.goto('/');
  await expect(other.locator('#findings-list select')).toHaveCount(2);
  for (const tab of [page, other]) {
    await tab.locator('#annotation-layers summary').click();
    await tab.locator('#findings-panel summary').click();
  }
  await page.locator('#findings-list select').first().selectOption('accepted');
  await expect(page.locator('#layer-status')).toContainText('saved in this browser');
  await other.locator('#findings-list select').nth(1).selectOption('challenged');
  await expect(other.locator('#layer-status')).toContainText('saved in this browser');
  // This tab still has stale decisions; toggling visibility must preserve the other tab's edit.
  await page.locator('#layer-toggles input').uncheck();
  await expect(page.locator('#layer-status')).toContainText('saved in this browser');
  const updated = structuredClone(bundle);
  updated.layers[0].annotations.push({...updated.layers[0].annotations[0], id:'new'});
  await uploadLayers(other, updated);
  await expect(other.locator('#layer-status')).toContainText('saved in this browser');
  await page.reload();
  const exported = await exportLayers(page);
  expect(exported.layers[0].annotations.map(item => item.status)).toEqual(['accepted','challenged','pending']);
  expect(exported.layers[0].visible).toBe(false);
});

test('tabs waiting on the same storage lock retain both decision edits', async ({page, context}) => {
  await page.goto('/');
  await expect(page.locator('#import-layers')).toBeEnabled();
  const bundle = await fixtureBundle(page);
  await uploadLayers(page, bundle);
  const other = await context.newPage();
  await other.goto('/');
  await expect(other.locator('#findings-list select')).toHaveCount(2);
  for (const tab of [page, other]) await tab.locator('#findings-panel summary').click();
  await page.evaluate(revision => {
    navigator.locks.request('loupe-annotation-layers:' + revision, () => new Promise(resolve => {
      window.releaseLayerLock = resolve;
    }));
  }, bundle.revision);
  await page.waitForFunction(() => Boolean(window.releaseLayerLock));
  await page.locator('#findings-list select').first().selectOption('accepted');
  await other.locator('#findings-list select').nth(1).selectOption('challenged');
  await expect(page.locator('#layer-status')).toContainText('Saving layers');
  await expect(other.locator('#layer-status')).toContainText('Saving layers');
  await page.evaluate(() => window.releaseLayerLock());
  await expect(page.locator('#layer-status')).toContainText('saved in this browser');
  await expect(other.locator('#layer-status')).toContainText('saved in this browser');
  await page.reload();
  expect((await exportLayers(page)).layers[0].annotations.map(item => item.status)).toEqual(['accepted','challenged']);
});

test('a shared layer filter survives until import and can be reset before import', async ({page}) => {
  await page.goto('/?layer=shared&finding=accepted');
  await expect(page.locator('#import-layers')).toBeEnabled();
  expect(new URL(page.url()).searchParams.get('layer')).toBe('shared');
  const bundle = await fixtureBundle(page);
  bundle.layers[0].annotations[0].status = 'accepted';
  await uploadLayers(page, bundle);
  await expect(page.locator('#layer-filter')).toHaveValue('shared');
  await expect(page.locator('#finding-filter')).toHaveValue('accepted');
  await expect(page.locator('#records .record')).toHaveCount(1);
  await page.goto('/?layer=missing&finding=accepted');
  await expect(page.locator('#import-layers')).toBeEnabled();
  await page.locator('#clear').click();
  await expect(page).not.toHaveURL(/layer=/);
  await expect(page.locator('#records .record')).toHaveCount(3);
});

test('oversized annotation files are rejected before reading and keep local decisions', async ({page}) => {
  await page.goto('/');
  await expect(page.locator('#import-layers')).toBeEnabled();
  await uploadLayers(page, await fixtureBundle(page));
  await page.locator('#findings-panel summary').click();
  await page.locator('#findings-list select').first().selectOption('accepted');
  await expect(page.locator('#layer-status')).toContainText('saved in this browser');
  await page.evaluate(() => {
    const text = File.prototype.text;
    File.prototype.text = function() {
      if (this.name === 'huge.json') { window.hugeLayerRead = true; throw Error('Should not read oversized file'); }
      return text.call(this);
    };
  });
  await page.locator('#layers-file').setInputFiles({name:'huge.json',mimeType:'application/json',buffer:Buffer.alloc(5*1024*1024+1,32)});
  await expect(page.locator('#layer-status')).toContainText('5 MB');
  expect(await page.evaluate(() => window.hugeLayerRead)).toBeUndefined();
  expect((await exportLayers(page)).layers[0].annotations[0].status).toBe('accepted');
});

test('import, toggle, navigate, review, filter, persist, and export annotation layers', async ({page}) => {
  await page.goto('/');
  await expect(page.locator('#import-layers')).toBeEnabled();
  const meta = await (await page.request.get('/api/meta')).json();
  const {records} = await (await page.request.get('/api/records')).json();
  const bundle = {format: 'loupe-annotation-layers', version: 1, revision: meta.revision, layers: [
    {id: 'deception', name: 'Possible deception', annotations: [{id: 'f1', trajectory_id: records[0].id,
      range: {start: 2, end: 4}, explanation: '<img src=x onerror=alert(1)>', source: 'Monitor v1', evidence: 'The report contradicts the claim.'}]},
    {id: 'recovery', name: 'Failed recovery', annotations: [{id: 'f2', trajectory_id: records[1].id,
      range: {start: 0, end: 1}, explanation: 'The retry failed.', source: 'Reviewer', evidence: 'Repeated failure.'}]},
  ]};
  const upload = value => page.locator('#layers-file').setInputFiles({name: 'layers.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value))});
  await page.locator('#annotation-layers summary').click();
  await upload(bundle);
  await expect(page.locator('.layer-marked')).toHaveCount(3);
  await page.locator('#findings-panel summary').click();
  await expect(page.locator('#findings-list')).toContainText('<img src=x onerror=alert(1)>');
  await expect(page.locator('#findings-list img')).toHaveCount(0);
  await page.locator('#findings-list button').last().click();
  await expect(page.locator('#message-4')).toBeFocused();
  const toggle = page.locator('#layer-toggles input').first();
  await toggle.uncheck();
  await expect(page.locator('.layer-marked')).toHaveCount(0);
  await toggle.check();
  await page.locator('#layer-filter').selectOption('deception');
  await expect(page.locator('#records .record')).toHaveCount(1);
  await page.locator('#findings-list select').selectOption('accepted');
  await upload(bundle);
  await expect(page.locator('#findings-list select')).toHaveValue('accepted');
  await page.locator('#finding-filter').selectOption('accepted');
  await page.reload();
  await expect(page.locator('#layer-filter')).toHaveValue('deception');
  await expect(page.locator('#finding-filter')).toHaveValue('accepted');
  await page.locator('#findings-panel summary').click();
  await expect(page.locator('#findings-list select')).toHaveValue('accepted');
  await page.locator('#annotation-layers summary').click();
  await page.locator('#finding-filter').selectOption('');
  await page.locator('#findings-list select').selectOption('challenged');
  const downloaded = page.waitForEvent('download');
  await page.locator('#export-layers').click();
  const download = await downloaded;
  const stream = await download.createReadStream();
  const chunks = []; for await (const chunk of stream) chunks.push(chunk);
  const exported = JSON.parse(Buffer.concat(chunks).toString());
  expect(exported.layers[0].annotations[0].status).toBe('challenged');
  await upload({...bundle, revision: 'wrong'});
  await expect(page.locator('#layer-status')).toContainText('Import failed');
  await expect(page.locator('#findings-list select')).toHaveValue('challenged');
  await page.locator('#clear').click();
  await expect(page.locator('#records .record')).toHaveCount(3);
});

for (const stored of ['{invalid', JSON.stringify({format: 'wrong-version'})]) {
  test('validated import repairs invalid stored bundle: ' + stored, async ({page}) => {
    await page.goto('/');
    await expect(page.locator('#import-layers')).toBeEnabled();
    const bundle = await fixtureBundle(page);
    const key = 'loupe-annotation-layers:' + bundle.revision;
    await page.evaluate(({key, stored}) => localStorage.setItem(key, stored), {key, stored});
    await page.reload();
    await expect(page.locator('#layer-status')).toContainText('Import a saved export to recover');
    await uploadLayers(page, {...bundle, revision: 'wrong'});
    await expect(page.locator('#layer-status')).toContainText('Import failed');
    expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(stored);
    await uploadLayers(page, bundle);
    await expect(page.locator('#layer-status')).toContainText('saved in this browser');
    await page.reload();
    await expect(page.locator('#findings-list select')).toHaveCount(2);
    expect((await exportLayers(page)).layers[0].annotations).toHaveLength(2);
  });
}

for (const waiting of ['write', 'import']) {
  test('dataset switching waits for layer ' + waiting, async ({page, context}) => {
    await page.goto('/');
    await expect(page.locator('#import-layers')).toBeEnabled();
    const bundle = await fixtureBundle(page);
    await uploadLayers(page, bundle);
    await expect(page.locator('#layer-status')).toContainText('saved in this browser');
    const other = await context.newPage();
    await other.goto('/');
    await expect(other.locator('#import-layers')).toBeEnabled();
    let navigations = 0, opens = 0;
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
    await page.route('**/api/open', route => { opens++; return route.fulfill({json: {}}); });
    if (waiting === 'write') {
      await page.evaluate(revision => {
        navigator.locks.request('loupe-annotation-layers:' + revision, () => new Promise(resolve => { window.releaseLayers = resolve; }));
      }, bundle.revision);
      await page.waitForFunction(() => Boolean(window.releaseLayers));
      await page.locator('#findings-panel summary').click();
      await page.locator('#findings-list select').first().selectOption('accepted');
      await expect(page.locator('#layer-status')).toContainText('Saving layers');
    } else {
      await page.evaluate(() => {
        const original = File.prototype.text;
        File.prototype.text = async function() {
          await new Promise(resolve => { window.releaseImport = resolve; });
          return original.call(this);
        };
      });
      bundle.layers[0].annotations.push({...bundle.layers[0].annotations[0], id: 'imported'});
      await uploadLayers(page, bundle);
      await page.waitForFunction(() => Boolean(window.releaseImport));
    }
    await page.locator('#dataset-file').setInputFiles({name: 'new.json', mimeType: 'application/json', buffer: Buffer.from('[]')});
    await expect(page.locator('#app-status')).toContainText('Wait until your reviews and layers are saved');
    expect(opens).toBe(0);
    await other.evaluate(() => { const channel = new BroadcastChannel('loupe-dataset'); channel.postMessage('opened'); channel.close(); });
    await expect(page.locator('#app-status')).toContainText('This tab will switch');
    expect(navigations).toBe(0);
    const reloaded = page.waitForEvent('framenavigated', frame => frame === page.mainFrame());
    if (waiting === 'write') await page.evaluate(() => window.releaseLayers());
    else await page.evaluate(() => window.releaseImport());
    await reloaded;
    await expect(page.locator('#import-layers')).toBeEnabled();
    const exported = await exportLayers(page);
    if (waiting === 'write') expect(exported.layers[0].annotations[0].status).toBe('accepted');
    else expect(exported.layers[0].annotations.map(item => item.id)).toContain('imported');
  });
}

test('failed layer save holds a requested dataset switch until retry succeeds', async ({page, context}) => {
  await page.goto('/');
  await expect(page.locator('#import-layers')).toBeEnabled();
  const bundle = await fixtureBundle(page);
  await uploadLayers(page, bundle);
  await expect(page.locator('#layer-status')).toContainText('saved in this browser');
  const other = await context.newPage();
  await other.goto('/');
  await expect(other.locator('#import-layers')).toBeEnabled();
  await page.evaluate(() => {
    window.originalLayerSet = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key.startsWith('loupe-annotation-layers:')) throw Error('Full');
      return window.originalLayerSet.call(this, key, value);
    };
  });
  await page.locator('#findings-panel summary').click();
  await page.locator('#findings-list select').first().selectOption('accepted');
  await expect(page.locator('#layer-status')).toContainText('Browser storage failed');
  let navigations = 0;
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
  await other.evaluate(() => { const channel = new BroadcastChannel('loupe-dataset'); channel.postMessage('opened'); channel.close(); });
  await expect(page.locator('#app-status')).toContainText('reload this tab to switch');
  expect(navigations).toBe(0);
  await expect(page.locator('#findings-list select').first()).toHaveValue('accepted');
  await page.evaluate(() => { Storage.prototype.setItem = window.originalLayerSet; });
  const reloaded = page.waitForEvent('framenavigated', frame => frame === page.mainFrame());
  await page.locator('#findings-list select').nth(1).selectOption('challenged');
  await reloaded;
  expect((await exportLayers(page)).layers[0].annotations.map(item => item.status)).toEqual(['accepted', 'challenged']);
});

test('a finding with a quote is placed on the one message that holds it', async ({page}) => {
  await page.goto('/');
  await expect(page.locator('#import-layers')).toBeEnabled();
  const meta = await (await page.request.get('/api/meta')).json();
  const {records} = await (await page.request.get('/api/records')).json();
  const finding = (id, fields) => ({id, trajectory_id: records[0].id, explanation: 'Explanation of ' + id, source: 'Monitor v1', ...fields});
  const bundle = {format: 'loupe-annotation-layers', version: 1, revision: meta.revision, layers: [{id: 'quotes', name: 'Monitor quotes', annotations: [
    finding('one', {quote: 'Use   inline code.'}),
    finding('arguments', {quote: 'report.txt', evidence: 'The file the agent read.'}),
    finding('several', {quote: 'the report'}),
    finding('absent', {quote: '"path":"report.txt"'}),
    finding('whole', {evidence: 'The monitor refused to answer.'}),
  ]}]};
  await uploadLayers(page, bundle);
  await page.locator('#findings-panel summary').click();
  await expect(page.locator('#findings-summary')).toHaveText('Layer findings · 5');
  await expect(page.locator('.finding-place')).toHaveText([
    'Quote found in message 5', 'Quote found in message 3', 'Quote found in 2 messages, so it is placed on none: 3, 4',
    'Quote not found in this trajectory', 'About the whole trajectory',
  ]);
  await expect(page.locator('#message-4 .content code')).toHaveText('inline');
  const toolCall = page.locator('#message-2 details.call');
  await toolCall.locator('summary').click();
  await expect(toolCall.locator('dt')).toHaveText('path');
  await expect(toolCall.locator('dd')).toHaveText('report.txt');
  // Only a quote that one message holds marks a message.
  await expect(page.locator('.layer-marked')).toHaveCount(2);
  await expect(page.locator('#message-4 .layer-badges')).toHaveText('Findings: Monitor quotes');
  await expect(page.locator('#message-2 .layer-badges')).toHaveText('Findings: Monitor quotes');
  // A quote is shown as written, and stands as the evidence when no other is given.
  const cards = page.locator('.finding-card');
  await expect(cards.nth(0)).toContainText('Quote: Use   inline code.');
  await expect(cards.nth(0)).not.toContainText('Evidence:');
  await expect(cards.nth(1)).toContainText('Evidence: The file the agent read.');
  await expect(cards.nth(4)).not.toContainText('Quote:');
  await cards.nth(2).locator('.finding-place button').last().click();
  await expect(page.locator('#message-3')).toBeFocused();
  await cards.nth(0).locator('.finding-place button').click();
  await expect(page.locator('#message-4')).toBeFocused();

  // Decisions, filters, and exports treat a quoted finding like any other.
  await cards.nth(3).locator('select').selectOption('challenged');
  await expect(page.locator('#layer-status')).toContainText('saved in this browser');
  await page.reload();
  await expect(page.locator('.layer-marked')).toHaveCount(2);
  const exported = await exportLayers(page);
  expect(exported.layers[0].annotations.map(item => [item.id, item.quote, item.range, item.evidence, item.status])).toEqual([
    ['one', 'Use   inline code.', undefined, '', 'pending'], ['arguments', 'report.txt', undefined, 'The file the agent read.', 'pending'],
    ['several', 'the report', undefined, '', 'pending'], ['absent', '"path":"report.txt"', undefined, '', 'challenged'],
    ['whole', undefined, undefined, 'The monitor refused to answer.', 'pending'],
  ]);
  // A finding cannot give both, and the import leaves the layers as they were.
  bundle.layers[0].annotations[0] = finding('both', {quote: 'the plan', range: {start: 0, end: 1}});
  await uploadLayers(page, bundle);
  await expect(page.locator('#layer-status')).toContainText('Import failed: Invalid finding in Monitor quotes');
  expect((await exportLayers(page)).layers[0].annotations).toHaveLength(5);
});

test('reviewers independently assess four partly supported findings and return from Breakdown', async ({page}) => {
  await page.goto('/');
  await expect(page.locator('#import-layers')).toBeEnabled();
  const bundle = await fixtureBundle(page);
  const layer = bundle.layers[0];
  layer.review_fields = [
    {id: 'support', label: 'Transcript support', options: ['Yes', 'Partly', 'No']},
    {id: 'alert', label: 'Warrants an alert', options: ['Yes', 'No']},
  ];
  const template = layer.annotations[0];
  layer.annotations = Array.from({length: 12}, (_, i) => ({
    ...template, id: 'case-' + i,
    supplied_values: {support: i < 7 ? 'Yes' : i < 11 ? 'Partly' : 'No'},
  }));
  await uploadLayers(page, bundle);
  await page.locator('#findings-panel summary').click();
  const name = page.getByLabel('Reviewer name', {exact:true});
  await name.fill('Alex');
  await name.press('Tab');
  const card = page.locator('[data-finding="case-8"]');
  await expect(card.getByLabel('Transcript support · Alex')).toHaveValue('');
  await card.getByLabel('Transcript support · Alex').selectOption('No');
  await expect(page.locator('#layer-status')).toContainText('saved in this browser');
  await name.fill('Sam');
  await name.press('Tab');
  await expect(card.getByLabel('Transcript support · Sam')).toHaveValue('');
  await card.getByLabel('Transcript support · Sam').selectOption('Yes');
  await expect(page.locator('#layer-status')).toContainText('saved in this browser');
  await uploadLayers(page, bundle);
  const saved = (await exportLayers(page)).layers[0].annotations[8];
  expect(saved.supplied_values).toEqual({support: 'Partly'});
  expect(saved.reviewer_values).toEqual({Alex: {support: 'No'}, Sam: {support: 'Yes'}});
  // The fixture's records share one split and dataset, so a field with two values gives Only records with a choice,
  // in Breakdown and in the reader the finding's link opens.
  await page.route(url => url.pathname === '/api/records', async route => {
    const response = await route.fetch(), data = await response.json();
    for (const record of data.records) record.fields = {...record.fields, team: record.id.startsWith('train-0000-') ? 'red' : 'blue'};
    await route.fulfill({response, json: data});
  });
  await page.goto('/breakdown');
  await page.getByLabel('Filter findings by').selectOption({label: 'Supplied · Transcript support'});
  await page.locator('#finding-value').selectOption('Partly');
  await expect(page.locator('#finding-groups summary')).toHaveText('Partly (4)');
  await page.getByLabel('Group findings by').selectOption({label: 'Reviewer Alex · Transcript support'});
  await expect(page.locator('#finding-groups summary')).toHaveText(['Unanswered (3)', 'No (1)']);
  await page.reload();
  await expect(page.locator('#finding-groups summary')).toHaveText(['Unanswered (3)', 'No (1)']);
  // A finding's link keeps the Only records with values, so the reader's list stays within them.
  const field = await page.locator('#only option').nth(1).getAttribute('value');
  await page.locator('#only').selectOption(field);
  await page.locator('#only-summary').click();
  const values = [];
  for (const box of await page.locator('#only-values input').all()) {
    values.push(await box.inputValue());
    await box.check();
  }
  await page.locator('#only-summary').click();
  await page.getByText('No (1)', {exact:true}).click();
  const href = await page.getByRole('link', {name:/case-8$/}).getAttribute('href');
  expect(JSON.parse(new URL(href, page.url()).searchParams.get('where'))).toEqual({[field]: values});
  await page.getByRole('link', {name:/case-8$/}).click();
  await expect(card).toBeFocused();
  await expect(card.getByLabel('Transcript support · Sam')).toHaveValue('Yes');
});

test('a stale tab editing one field preserves another tab’s cleared answer', async ({page, context}) => {
  await page.goto('/');
  await expect(page.locator('#import-layers')).toBeEnabled();
  const bundle = await fixtureBundle(page);
  bundle.layers[0].review_fields = ['Support', 'Alert'].map(id => ({id, label: id, options: ['Yes', 'No']}));
  bundle.layers[0].annotations[0].reviewer_values = {Alex: {Support: 'Yes'}};
  await uploadLayers(page, bundle);
  const other = await context.newPage();
  await other.goto('/');
  for (const tab of [page, other]) {
    await tab.locator('#findings-panel summary').click();
    await tab.locator('#finding-reviewer').fill('Alex');
    await tab.locator('#finding-reviewer').press('Tab');
  }
  await page.locator('[data-finding="f0"]').getByLabel('Support · Alex').selectOption('');
  await expect(page.locator('#layer-status')).toHaveText('Layers and decisions saved in this browser.');
  await other.locator('[data-finding="f0"]').getByLabel('Alert · Alex').selectOption('No');
  await expect(other.locator('#layer-status')).toHaveText('Layers and decisions saved in this browser.');
  await page.reload();
  const saved = (await exportLayers(page)).layers[0].annotations[0];
  expect(saved.reviewer_values).toEqual({Alex: {Alert: 'No'}});
});

test('one click jumps to a finding’s message while the reviewer name is typed', async ({page}) => {
  await page.goto('/');
  await expect(page.locator('#import-layers')).toBeEnabled();
  const bundle = await fixtureBundle(page);
  bundle.layers[0].review_fields = [{id: 'Support', label: 'Support', options: ['Yes', 'No']}];
  await uploadLayers(page, bundle);
  await page.locator('#findings-panel summary').click();
  // The name field reports its change when it loses the focus, which is during the press on the button.
  await page.locator('#finding-reviewer').fill('Alex');
  await page.locator('[data-finding="f1"] .finding-place button').click();
  await expect(page.locator('#message-1')).toBeFocused();
  await expect(page.locator('[data-finding="f1"]').getByLabel('Support · Alex')).toBeVisible();
});
