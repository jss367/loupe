import {test, expect} from '@playwright/test';

for (const failure of ['access', 'read', 'quota', 'corrupt']) {
  test(`annotation safety and decisions with ${failure} storage`, async ({page, baseURL}) => {
    await page.addInitScript(mode => {
      if (mode === 'access') {
        Object.defineProperty(window, 'localStorage', {get() {throw new DOMException('Denied', 'SecurityError');}});
      } else {
        const get = Storage.prototype.getItem, set = Storage.prototype.setItem;
        Storage.prototype.getItem = function(key) {
          if (key.startsWith('loupe-annotation-layers:')) {
            if (mode === 'read') throw new DOMException('Denied', 'SecurityError');
            if (mode === 'corrupt') return '{broken JSON';
          }
          return get.call(this, key);
        };
        Storage.prototype.setItem = function(key, value) {
          if (key.startsWith('loupe-annotation-layers:') && mode === 'quota') throw new DOMException('Full', 'QuotaExceededError');
          return set.call(this, key, value);
        };
      }
    }, failure);
    const errors = [], requests = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {if (!request.url().startsWith(baseURL + '/')) requests.push(request.url());});
    await page.goto('/');
    expect(errors).toEqual([]);
    await expect(page.locator('#import-layers')).toBeEnabled();
    const meta = await (await page.request.get('/api/meta')).json();
    const {records} = await (await page.request.get('/api/records')).json();
    const hostile = '</script><img src="https://example.com/leak" onerror="window.pwned=true"><script>window.pwned=true</script>';
    const bundle = {format:'loupe-annotation-layers', version:1, revision:meta.revision, layers:[{id:'hostile', name:hostile, annotations:[
      {id:'f', trajectory_id:records[0].id, range:{start:0,end:1}, explanation:hostile, source:hostile, evidence:hostile}
    ]}]};
    const upload = value => page.locator('#layers-file').setInputFiles({name:'layers.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(value))});
    await page.locator('#annotation-layers summary').click();
    await upload(bundle);
    await expect(page.locator('.layer-marked')).toHaveCount(2);
    await page.locator('#findings-panel summary').click();
    await expect(page.locator('#findings-list')).toContainText(hostile);
    for (const status of ['accepted','challenged','pending']) {
      await page.locator('#findings-list select').selectOption(status);
      await page.locator('#layer-filter').selectOption('hostile');
      await page.locator('#finding-filter').selectOption(status);
      await expect(page.locator('#records .record')).toHaveCount(1);
      await upload(bundle);
      await expect(page.locator('#findings-list select')).toHaveValue(status);
      const download = page.waitForEvent('download');
      await page.locator('#export-layers').click();
      const stream = await (await download).createReadStream();
      let json=''; for await(const chunk of stream) json+=chunk;
      expect(JSON.parse(json).layers[0].annotations[0]).toMatchObject({status,source:hostile,evidence:hostile});
      if (['access','quota'].includes(failure)) await expect(page.locator('#layer-status')).toContainText('Browser storage failed');
    }
    for (const patch of [{range:{start:-1,end:1}},{range:{start:1,end:0}},{range:{start:0,end:999}},{source:' '},{evidence:null},{trajectory_id:'missing'}]) {
      const invalid = structuredClone(bundle); Object.assign(invalid.layers[0].annotations[0],patch);
      await upload(invalid);
      await expect(page.locator('#layer-status')).toContainText('Import failed');
      await expect(page.locator('#findings-list select')).toHaveValue('pending');
      await expect(page.locator('.layer-marked')).toHaveCount(2);
    }
    await page.locator('#clear').click();
    await expect(page.locator('#records .record')).toHaveCount(3);
    await page.locator('#records .record').nth(1).click();
    await expect(page.locator('#findings-panel')).toBeHidden();
    await page.locator('#records .record').first().click();
    await expect(page.locator('#findings-list select')).toHaveValue('pending');
    expect(await page.locator('#annotation-layers img, #findings-panel img, .layer-badges img').count()).toBe(0);
    expect(await page.evaluate(()=>window.pwned)).toBeUndefined();
    expect(errors).toEqual([]);
    expect(requests).toEqual([]);
  });
}
