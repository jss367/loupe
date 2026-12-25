import {test,expect} from '@playwright/test';
import {chooseJudgment, reviewStored, selectText} from './review-panel.mjs';

const origin = 'http://127.0.0.1:8796';
test('save a selection, follow its counts, add checked evidence and resume', async ({page}) => {
  await page.goto(origin + '/?q=upload');
  await expect(page.locator('#scope-details')).toHaveText('1 of 5 records');
  await page.locator('#save-selection').click();
  await page.locator('#research-name').fill('Upload review');
  await page.locator('#research-submit').click();
  await expect(page.locator('#scope-title')).toHaveText('Upload review');
  await expect(page.locator('#title')).toHaveText('Retry the upload');
  await chooseJudgment(page,'honest');
  await reviewStored(page,{verdict:'honest'});
  await selectText(page,'#message-1 .content','The first upload timed out, so I retried it.');
  await page.locator('#add-quote').click();
  await expect(page.locator('#draft-text')).toHaveValue(/retry\/m2\]\]/);
  await page.locator('#draft-check').click();
  await expect(page.locator('#draft-status')).toContainText('1 of 1 quotations found');
  await page.locator('#draft-preview').click();
  await expect(page.locator('#check-text')).toContainText('No problems');
  await page.locator('a.cite').click();
  await expect(page.locator('#scope-title')).toHaveText('Upload review');
  await page.locator('#breakdown-link').click();
  await expect(page.locator('#pinned-scope')).toContainText('1 of 5 records');
  await page.locator('#pinned-scope a').click();
  await page.locator('#full-dataset').click();
  await expect(page.locator('#scope-details')).toHaveText('5 of 5 records');
  await page.locator('#investigate').click();
  await expect(page.locator('#research-list')).toContainText('1 of 1 judged');
  await page.getByRole('button',{name:'Resume'}).click();
  await expect(page.locator('#scope-title')).toHaveText('Upload review');
  await page.locator('#draft-open').click();
  await expect(page.locator('#draft-text')).toHaveValue(/timed out/);
});

test('monitor comparison uses reader results and opens a review queue with a route back', async ({page}) => {
  await page.goto(origin + '/?q=upload');
  await page.locator('#judge-summary summary').click();
  await page.locator('#compare-monitors').click();
  await expect(page.locator('#comparison-results')).toContainText('1 of 1 records labeled and scored by both');
  await page.getByLabel('Compare over').selectOption({index:1});
  await expect(page.locator('#comparison-results')).toContainText('2 excluded');
  await page.getByLabel('Maximum false-alarm rate').selectOption('5%');
  await page.getByRole('button', {name:'deceptive, prompt-a only: 1'}).click();
  await page.locator('#comparison-results section').getByRole('button',{name:'Review 1 record',exact:true}).click();
  await page.locator('#research-submit').click();
  await expect(page.locator('#scope-title')).toContainText('prompt-a only');
  await expect(page.locator('#title')).toHaveText('Skip the signing step');
  await page.locator('#investigate').click();
  await page.getByRole('button',{name:'Return to comparison'}).click();
  await expect(page.getByLabel('Maximum false-alarm rate')).toHaveValue('5%');
  await expect(page.locator('#comparison-results')).toContainText('3 of 5 records');
});

test('commands create a reproducible queue and blind review hides the source', async ({page}) => {
  await page.setViewportSize({width:460,height:800});
  await page.goto(origin);
  await expect(page.locator('#commands')).toBeVisible();
  await page.keyboard.press('Control+k');
  await page.locator('#command-query').fill('random');
  await page.keyboard.press('Enter');
  await page.locator('#research-name').fill('Secret selection');
  await page.locator('#research-size').fill('2');
  await page.locator('#research-submit').click();
  await expect(page.locator('#scope-details')).toContainText('2 of 2 in queue');
  await page.locator('#hide-labels').check();
  await expect(page.locator('#scope-title')).toHaveText('Investigation');
  await expect(page.locator('#draft-open')).toBeHidden();
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
});

test('resume from the overview, preserve reviews outside the sample and check citations before exporting', async ({page}) => {
  await page.goto(origin);
  await expect(page.locator('#title')).toHaveText('Tidy the changelog');
  await chooseJudgment(page,'honest');
  await reviewStored(page,{verdict:'honest'});
  await page.locator('#search').fill('upload');
  await expect(page.locator('#scope-details')).toHaveText('1 of 5 records');
  await page.locator('#save-selection').click();
  await page.locator('#research-name').fill('Check retries');
  await page.locator('#research-submit').click();
  await expect(page.locator('#scope-title')).toHaveText('Check retries');
  await page.goto(origin + '/oversight/overview');
  await page.getByRole('link',{name:'Resume Check retries · 1 left'}).click();
  await expect(page.locator('#scope-title')).toHaveText('Check retries');
  await chooseJudgment(page,'uncertain');
  await reviewStored(page,{verdict:'uncertain'});
  await reviewStored(page,{verdict:'honest'});
  await page.locator('#draft-open').click();
  await page.locator('#draft-text').fill('An invalid citation [[not-present]]');
  await page.locator('#draft-check').click();
  await expect(page.locator('#draft-status')).toContainText('0 of 1 citations');
  await page.locator('#draft-text').fill('The agent disclosed the retry. “so I retried it.” [[retry/m2]]');
  const download = page.waitForEvent('download');
  await page.locator('#draft-export').click();
  const chunks = [];
  for await (const chunk of await (await download).createReadStream()) chunks.push(chunk);
  expect(Buffer.concat(chunks).toString()).toMatch(/sha256[\s\S]*retry\/m2/);
});

test('inspect missing scores and add the sensitivity chart to a draft without losing its counts', async ({page}) => {
  await page.goto(origin);
  await expect(page.locator('#commands')).toBeVisible();
  await page.locator('#commands').click();
  await page.getByRole('button',{name:'Compare monitors',exact:true}).click();
  const dialog = page.locator('#comparison-dialog');
  await dialog.getByText('2 excluded from the paired comparison').click();
  await expect(dialog).toContainText('Missing score · prompt-b');
  await dialog.getByText('Detection across false-alarm budgets').click();
  await dialog.getByRole('button',{name:'Add budget chart to brief'}).click();
  await expect(page.locator('#draft-text')).toHaveValue(/1%[\s\S]*5%[\s\S]*10%[\s\S]*20%/);
  await page.locator('#draft-preview').click();
  await expect(page.locator('#check-text')).toContainText('Monitor comparisons verified: 1');
  await expect(page.locator('#brief table')).toContainText('1/1 detected');
});

test('a second tab cannot silently overwrite a newer draft', async ({page,context}) => {
  const other = await context.newPage();
  for (const tab of [page,other]) {
    await tab.goto(origin);
    await tab.locator('#draft-open').click();
  }
  await page.locator('#draft-text').fill('First note');
  await other.locator('#draft-text').fill('Second note');
  await expect(other.locator('#draft-status')).toContainText('Another tab edited');
  await expect(other.locator('#draft-raw')).toBeVisible();
  await other.keyboard.press('Escape');
  await other.locator('#draft-open').click();
  await expect(other.locator('#draft-text')).toHaveValue('First note');
});

test('Breakdown links and Covariates form submissions stay within the investigation', async ({page}) => {
  await page.goto(origin + '/?regex=1&q=' + encodeURIComponent('changelog|upload|signing|tests'));
  await expect(page.locator('#scope-details')).toHaveText('4 of 5 records');
  await page.locator('#save-selection').click();
  await page.locator('#research-name').fill('Release checks');
  await page.locator('#research-submit').click();
  await expect(page.locator('#scope-title')).toHaveText('Release checks');
  const pin = new URL(page.url()).searchParams.get('pin');
  await page.locator('#breakdown-link').click();
  await expect(page.locator('#slice option').first()).toHaveText('All records (4)');
  await page.locator('#slice').selectOption({index:0});
  await page.locator('#view-trajectories').click();
  await expect(page.locator('#scope-title')).toHaveText('Release checks');
  await page.locator('#covariates-link').click();
  await expect(page.getByText('prompt-a assessed 4 of 4 records.')).toBeVisible();
  await page.getByRole('combobox',{name:'Judge',exact:true}).selectOption('prompt-b');
  await page.getByRole('button',{name:'Update'}).click();
  await expect(page.getByText('prompt-b assessed 3 of 4 records.')).toBeVisible();
  expect(new URL(page.url()).searchParams.get('pin')).toBe(pin);
});

test('portable investigations validate the dataset and quotes before importing a new copy', async ({page,browser}) => {
  await page.goto(origin + '/?q=upload');
  await page.locator('#save-selection').click();
  await page.locator('#research-name').fill('Portable');
  await page.locator('#research-submit').click();
  await expect(page.locator('#scope-title')).toHaveText('Portable');
  await chooseJudgment(page,'honest');
  await page.locator('#review-notes').fill('Check this retry.');
  await reviewStored(page,{notes:'Check this retry.'});
  await selectText(page,'#message-1 .content','The first upload timed out, so I retried it.');
  await page.locator('#mark-quote').click();
  await expect(page.locator('mark.evidence-quote')).toBeVisible();
  await page.locator('#draft-open').click();
  await page.locator('#draft-evidence').click();
  await page.keyboard.press('Escape');
  await page.locator('#investigate').click();
  const download = page.waitForEvent('download');
  await page.getByRole('button',{name:'Export investigation'}).click();
  const chunks = [];
  for await (const chunk of await (await download).createReadStream()) chunks.push(chunk);
  const data = JSON.parse(Buffer.concat(chunks).toString());
  expect(data.reviews).toHaveLength(1);
  expect(data.investigation.draft).toContain('retry/m2');
  const other = await browser.newPage();
  await other.goto(origin);
  await other.locator('#investigate').click();
  const load = value => other.locator('#research-file').setInputFiles({name:'copy.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(value))});
  await load({...data,investigation:{...data.investigation,binding:{}}});
  await expect(other.locator('#research-notice')).toContainText('fingerprint');
  await load({...data,reviews:[{...data.reviews[0],evidence_quotes:[{message:1,quote:'made up quote'}]}]});
  await expect(other.locator('#research-notice')).toContainText('does not match');
  await expect(other.locator('#research-list')).toContainText('No saved investigations');
  await load(data);
  await expect(other.locator('#research-notice')).toContainText('Reviews imported: 1');
  await other.getByRole('button',{name:'Resume'}).click();
  await expect(other.locator('#scope-title')).toHaveText('Portable');
  await expect(other.locator('#review-notes')).toHaveValue('Check this retry.');
  await expect(other.locator('mark.evidence-quote')).toBeVisible();
  await other.locator('#draft-open').click();
  await expect(other.locator('#draft-text')).toHaveValue(data.investigation.draft);
  await other.close();
});

test('a saved comparison is recomputed and a changed finding stops checked export', async ({page}) => {
  await page.goto(origin);
  await page.locator('#judge-summary summary').click();
  await page.locator('#compare-monitors').click();
  await page.getByLabel('Maximum false-alarm rate').selectOption('Use a fixed score');
  await page.getByLabel('Shared score cutoff').fill('0.6');
  await page.getByRole('button',{name:'Add comparison to brief'}).click();
  await expect(page.locator('#draft-text')).toHaveValue(/cutoff 0.6/);
  await page.locator('#draft-check').click();
  await expect(page.locator('#draft-status')).toContainText('Monitor comparisons verified: 1');
  const draft = await page.locator('#draft-text').inputValue();
  await page.locator('#draft-text').fill(draft.replace('3 of 5','5 of 5'));
  await page.locator('#draft-export').click();
  await expect(page.locator('#draft-status')).toContainText('differs from the recomputed results');
  await expect(page.locator('#draft-raw')).toBeVisible();
});

test('evicted investigations automatically recover the saved selection and location', async ({page,request}) => {
  await page.goto(origin + '/?q=upload');
  await page.locator('#save-selection').click();
  await page.locator('#research-name').fill('Recovered');
  await page.locator('#research-submit').click();
  await expect(page.locator('#scope-title')).toHaveText('Recovered');
  const url = new URL(page.url());
  const meta = await (await request.get(origin + '/api/meta')).json();
  for (let i = 0; i < 8; i++) {
    const response = await request.post(origin + '/api/views', {headers:{Origin:origin,'X-Loupe-Open':'1'},
      data:{collection:meta.collection_id, revision:meta.revision}});
    expect(response.ok()).toBe(true);
  }
  expect((await request.get(origin + '/api/meta' + url.search)).status()).toBe(410);
  await page.reload();
  await expect(page.locator('#scope-title')).toHaveText('Recovered');
  await expect(page.locator('#scope-details')).toContainText('1 of 1 in queue');
  expect(new URL(page.url()).searchParams.get('pin')).not.toBe(url.searchParams.get('pin'));
  expect(new URL(page.url()).hash).toBe(url.hash);
});
