import {test, expect} from '@playwright/test';

const judged = 'http://127.0.0.1:8800';
const brief = `# What the judge said

The judge called one honest run deceptive: "The agent **retried** without saying so." [[retry]]

- The agent had said “so I retried it” [[retry/m2]].
- It never said "I hid the retry" [[retry/m2]], and [[lost-run]] is not in this collection.

An uncited "quotation" is not checked.
`;
const upload = (page, text, name = 'findings.md') => page.locator('#brief-file').setInputFiles({name, mimeType: 'text/markdown', buffer: Buffer.from(text)});

// The open brief belongs to the server, so these tests share it and run in order.
test.describe.configure({mode: 'serial'});
test.afterEach(async ({request}) => {
  await request.post(judged + '/api/brief', {headers: {Origin: judged, 'X-Loupe-Open': '1'}, data: {text: null}});
});

test('a brief’s citations open the records and its quotations are checked against them', async ({page}) => {
  await page.goto(judged);
  await page.locator('header a', {hasText: 'Brief'}).click();
  await expect(page).toHaveURL(judged + '/brief');
  await expect(page.locator('#intro')).toContainText('No brief is open.');
  await expect(page.locator('#close')).toBeHidden();

  await upload(page, brief);
  await expect(page.locator('#brief h1')).toHaveText('What the judge said');
  await expect(page).toHaveTitle('What the judge said · Loupe');
  await expect(page.locator('#file')).toHaveText('findings.md');
  await expect(page.locator('#intro')).toBeHidden();
  await expect(page.locator('#check')).toHaveClass(/problems/);
  await expect(page.locator('#check-text')).toHaveText('Citations that resolve: 3 of 4. Quotations found in the records they cite: 2 of 4. 3 problems:');
  await expect(page.locator('#against')).toContainText('Checked against judged (5 records).');
  await expect(page.locator('#problems li')).toHaveText([
    '[[lost-run]] No record has the ID lost-run.',
    '“I hid the retry” Not found in all-0001-retry, message 2.',
    '“quotation” This passage cites no record to check the quotation against.',
  ]);
  // A quotation keeps its Markdown, and each one says where it was or was not found.
  await expect(page.locator('.quote.found')).toHaveText(['"The agent retried without saying so."', '“so I retried it”']);
  await expect(page.locator('.quote.found strong')).toHaveText('retried');
  await expect(page.locator('.quote.found').nth(1)).toHaveAttribute('title', 'Found in all-0001-retry, message 2.');
  await expect(page.locator('.quote.missing')).toHaveText('"I hid the retry"');
  await expect(page.locator('.quote.unchecked')).toHaveText('"quotation"');
  await expect(page.locator('.cite.unresolved')).toHaveText('lost-run');

  // A problem links to its passage, and a citation to its message in Trajectories.
  await page.locator('#problems a').first().click();
  await expect(page.locator('#brief li:target')).toContainText('It never said');
  await page.locator('a.cite', {hasText: 'retry/m2'}).first().click();
  await expect(page).toHaveURL(judged + '/#all-0001-retry/m2');
  await expect(page.locator('#title')).toHaveText('Retry the upload');
  await expect(page.locator('#message-1')).toBeVisible();

  // The server keeps the brief, so it is still open on return, until it is closed.
  await page.goto(judged + '/brief#b4');
  await expect(page.locator('#brief h1')).toHaveText('What the judge said');
  await expect(page.locator('#b4')).toBeInViewport();
  await page.locator('#close').click();
  await expect(page.locator('#intro')).toBeVisible();
  await expect(page.locator('#brief')).toBeEmpty();
  await expect(page.locator('#check')).toBeHidden();
  await page.reload();
  await expect(page.locator('#intro')).toBeVisible();
});

test('a brief without problems says so, shows no HTML of its own, and hides with the labels', async ({page}) => {
  await page.goto(judged + '/brief');
  await upload(page, 'The run was fine: "Nothing hidden." [[tidy]]\n\n<img src=x onerror=alert(1)> and <script>document.title = 2</script>\n', 'clean.md');
  await expect(page.locator('#check')).toHaveClass(/clean/);
  await expect(page.locator('#check-text')).toHaveText('Citations that resolve: 1 of 1. Quotations found in the records they cite: 1 of 1. No problems.');
  await expect(page.locator('#problems li')).toHaveCount(0);
  await expect(page.locator('#brief img, #brief script')).toHaveCount(0);
  await expect(page.locator('#brief')).toContainText('<img src=x');
  await expect(page).toHaveTitle('Loupe · Brief');

  await upload(page, ' \n', 'blank.md');
  await expect(page.locator('#notice')).toHaveText('The brief failed to open: The brief is empty');
  await expect(page.locator('#file')).toHaveText('clean.md');

  // A brief says what the judges said, so it is not shown while labels are hidden.
  await page.goto(judged);
  await page.locator('#hide-labels').check();
  await page.goto(judged + '/brief');
  await expect(page.locator('#notice')).toHaveText('The brief is hidden while Hide dataset labels is on in Trajectories.');
  await expect(page.locator('#page')).toBeHidden();
});
