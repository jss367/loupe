import {test, expect} from '@playwright/test';
import {pathToFileURL} from 'node:url';
import {chooseJudgment, reviewStored, selectText} from './review-panel.mjs';

const firstId = 'train-0000-egregious-scheming_shared';
const secondId = 'train-0001-egregious-scheming_shared';
const provenance = {format: 'loupe-reviews', version: 1, source: 'https://huggingface.co/datasets/Syghmon/gloom_data', revision: '0492e3e8845e2cddfbbfa1d3c5ff32f3c3b34303'};
async function open(page) {
  await page.goto('/');
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
}
const quoteMarks = (page, message) => page.locator('#message-' + message + ' mark.evidence-quote');
// Read in one step, because a redraw replaces the mark elements.
const markedTexts = (page, message) => page.locator('#message-' + message).evaluate(node => [...node.querySelectorAll('mark.evidence-quote')].map(mark => mark.textContent));
const markedText = async (page, message) => (await markedTexts(page, message)).join('');
const stored = page => page.evaluate(() => {
  const key = Object.keys(localStorage).find(key => key.startsWith('loupe-reviews:'));
  return key ? JSON.parse(localStorage.getItem(key)).reviews : [];
});
async function download(page, button) {
  const pending = page.waitForEvent('download');
  await page.locator('#transfer-toggle').click();
  await page.locator(button).click();
  const chunks = [];
  for await (const chunk of await (await pending).createReadStream()) chunks.push(chunk);
  return Buffer.concat(chunks).toString();
}
async function chooseNotebook(page, button, notebook) {
  const chooser = page.waitForEvent('filechooser');
  await page.locator('#transfer-toggle').click();
  await page.locator(button).click();
  await (await chooser).setFiles({name: 'notebook.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(notebook))});
}

test('e marks selected text as a quote, and marks the whole message when nothing is selected', async ({page}) => {
  await open(page);
  // The selection crosses inline code, so it is not one run of the message source.
  await selectText(page, '#message-4 .content', 'Use inline code');
  await page.keyboard.press('e');
  await expect(quoteMarks(page, 4)).toHaveCount(3);
  expect(await markedText(page, 4)).toBe('Use inline code');
  await expect(page.locator('#message-4 .content code mark.evidence-quote')).toHaveText('inline');
  expect(await page.evaluate(() => getSelection().isCollapsed)).toBe(true);
  // The quote flags its message everywhere a whole-message mark does, but the message's own button stays unpressed.
  await expect(page.locator('#message-4')).toHaveClass(/evidence/);
  await expect(page.locator('#message-4 .evidence-toggle')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.map-message[data-index="4"]')).toHaveClass(/has-evidence/);
  await expect(page.locator('#message-outline option[value="4"]')).toContainText('⚑');
  await expect(page.locator('#review-summary')).toHaveText('Your review · No judgment · 1 evidence');
  await expect(page.locator('.record.active .review-chip')).toHaveText('Your review: No judgment · 1 evidence');
  await expect(page.locator('#review-evidence .quote-jump')).toHaveText('❝ 5 · Use inline code');
  await reviewStored(page, {id: firstId});
  expect((await stored(page))[0]).toMatchObject({evidence: [], evidence_quotes: [{message: 4, quote: 'Use inline code'}]});
  // With nothing selected, e marks the focused message whole, as before.
  await page.locator('#message-2 .role').click();
  await page.keyboard.press('e');
  await expect(page.locator('#message-2 .evidence-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#review-summary')).toHaveText('Your review · No judgment · 2 evidence');
  await expect(page.locator('#review-evidence > button')).toHaveText('⚑ 3');
  expect(await markedText(page, 4)).toBe('Use inline code');
  // The marks come back after a reload and after the conversation is drawn again.
  await reviewStored(page, {evidence: [2]});
  await page.reload();
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  expect(await markedText(page, 4)).toBe('Use inline code');
  await page.locator('#role-filter').selectOption('assistant');
  await expect(page.locator('.message')).toHaveCount(2);
  expect(await markedText(page, 4)).toBe('Use inline code');
  await page.locator('#role-filter').selectOption('user');
  await expect(page.locator('.message')).toHaveCount(1);
  await page.locator('#raw-tab').click();
  await expect(page.locator('mark.evidence-quote')).toHaveCount(0);
  // The chip jumps to the quote, across the role filter and the tab.
  await page.locator('#review-evidence .quote-jump').click();
  await expect(page.locator('#conversation-tab')).toHaveClass(/selected/);
  await expect(page.locator('#message-4')).toBeFocused();
  await expect(quoteMarks(page, 4).first()).toBeInViewport();
  await expect(quoteMarks(page, 4).first()).toHaveClass(/current/);
  // Removing the quote leaves the whole-message mark alone.
  await page.locator('#review-evidence .quote-remove').click();
  await expect(page.locator('mark.evidence-quote')).toHaveCount(0);
  await expect(page.locator('#message-4')).not.toHaveClass(/evidence/);
  await expect(page.locator('#message-4 .content')).toHaveText(/Use inline code\.$/);
  await expect(page.locator('#review-evidence .quote-chip')).toHaveCount(0);
  await expect(page.locator('#review-summary')).toHaveText('Your review · No judgment · 1 evidence');
  // A review without quotes is stored without the field, as it was before quotes existed.
  await expect.poll(async () => Object.keys((await stored(page))[0])).toEqual(['id', 'verdict', 'notes', 'evidence', 'updated_at']);
});

test('a control beside the selection marks it, and a selection that is not one message’s text is refused', async ({page}) => {
  await open(page);
  const control = page.locator('#quote-control');
  await expect(control).toBeHidden();
  await selectText(page, '#message-1 .content', 'the plan');
  await expect(page.locator('#mark-quote')).toBeVisible();
  await expect(page.locator('#mark-quote')).toHaveText('⚑ Mark as evidence');
  const [button, quote] = [await page.locator('#mark-quote').boundingBox(), await page.locator('#message-1 .content').boundingBox()];
  expect(button.y).toBeGreaterThan(quote.y);
  expect(button.y).toBeLessThan(quote.y + quote.height + 20);
  await page.locator('#mark-quote').click();
  await expect(quoteMarks(page, 1)).toHaveText('the plan');
  await expect(control).toBeHidden();
  await expect(page.locator('#review-evidence .quote-jump')).toHaveText('❝ 2 · the plan');
  // The same text selected again offers to remove the mark, and e removes it.
  await selectText(page, '#message-1 .content', 'the plan');
  await expect(page.locator('#mark-quote')).toHaveText('⚐ Remove evidence mark');
  await page.keyboard.press('e');
  await expect(page.locator('mark.evidence-quote')).toHaveCount(0);
  await expect(page.locator('#review-evidence')).toBeHidden();
  // A selection across two messages gets no control. e explains, and marks neither a quote nor a message.
  await selectText(page, '#message-1 .content', 'the plan', {to: 'I will inspect', endSelector: '#message-2 .content'});
  await page.waitForTimeout(400);
  await expect(control).toBeHidden();
  await page.keyboard.press('e');
  await expect(page.locator('#quote-note')).toHaveText('To mark a quote, select text inside one message, within its text or one tool call or output.');
  await expect(page.locator('#mark-quote')).toBeHidden();
  await expect(page.locator('#review-evidence')).toBeHidden();
  await expect(page.locator('.message.evidence')).toHaveCount(0);
  // A selection outside the conversation is not a quote, so e marks the message.
  await page.locator('#message-1 .role').click();
  await selectText(page, '#title', 'Zulu');
  await page.keyboard.press('e');
  await expect(page.locator('#message-1 .evidence-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('mark.evidence-quote')).toHaveCount(0);
  await expect(control).toBeHidden();
});

test('quotes in tool calls and outputs are marked beside search matches', async ({page}) => {
  await open(page);
  await page.keyboard.press('t');
  await selectText(page, '#message-3 .content', 'café 🐦 <script>');
  await page.keyboard.press('e');
  await expect(quoteMarks(page, 3)).toHaveText('café 🐦 <script>');
  await selectText(page, '#message-2 .call dd', 'report.txt');
  await page.keyboard.press('e');
  await expect(quoteMarks(page, 2)).toHaveText('report.txt');
  await expect(page.locator('#review-evidence .quote-jump')).toHaveText(['❝ 3 · report.txt', '❝ 4 · café 🐦 <script>']);
  expect(await page.evaluate(() => window.pwned)).toBeUndefined();
  // Search marks are counted and stepped through without the quote marks.
  await page.locator('#search').fill('evidence');
  await expect.poll(() => page.locator('#conversation mark:not(.evidence-quote)').count()).toBeGreaterThan(0);
  const matches = await page.locator('#conversation mark:not(.evidence-quote)').count();
  await expect(page.locator('#match-count')).toHaveText(matches + ' matches');
  await expect(quoteMarks(page, 3)).toHaveText('café 🐦 <script>');
  await expect(page.locator('.map-message.has-match')).toHaveCount(await page.locator('.message:has(mark:not(.evidence-quote))').count());
  // A regular-expression search redraws the text when its worker answers, and the quotes are marked again.
  await page.locator('#regex').check();
  await page.locator('#search').fill('caf.');
  await expect(page.locator('#match-count')).toHaveText('1 matches');
  await expect(page.locator('#message-3 mark:not(.evidence-quote)')).toHaveText('café');
  expect(await markedText(page, 3)).toBe('café 🐦 <script>');
});

test('quotes travel in notebooks and CSV, and a quote that is not in its message rejects the notebook', async ({page}) => {
  await open(page);
  await chooseJudgment(page, 'benign');
  await selectText(page, '#message-1 .content', 'plan carefully');
  await page.keyboard.press('e');
  await expect(page.locator('#review-evidence .quote-jump')).toHaveText('❝ 2 · plan carefully');
  await reviewStored(page, {verdict: 'benign'});
  const notebook = JSON.parse(await download(page, '#export-reviews'));
  expect(notebook.version).toBe(1);
  expect(notebook.reviews).toEqual([expect.objectContaining({id: firstId, verdict: 'benign', evidence: [], evidence_quotes: [{message: 1, quote: 'plan carefully'}]})]);
  const lines = (await download(page, '#export-csv')).trim().split('\r\n');
  expect(lines[0].endsWith('"notes","updated_at","evidence_quotes","tags"')).toBe(true);
  expect(lines[1].endsWith('"2: ""plan carefully""",""')).toBe(true);
  // An import whose quote sits in another message of the same trajectory is rejected whole.
  const incoming = quotes => ({...provenance, reviews: [
    {id: secondId, verdict: 'scheming', notes: 'From a colleague', evidence: [0], updated_at: '2030-01-01T00:00:00Z'},
    {id: firstId, verdict: 'scheming', notes: 'Theirs', evidence: [2], evidence_quotes: quotes, updated_at: '2030-01-01T00:00:00Z'},
  ]});
  await chooseNotebook(page, '#import-reviews', incoming([{message: 1, quote: 'plan carefully'}, {message: 1, quote: 'inspect the report'}]));
  await expect(page.locator('#app-status')).toHaveText('Import failed: The notebook quotes text that is not in message 2 of ' + firstId + '. No reviews were imported.');
  await expect(page.locator('#app-status')).toHaveClass(/error/);
  expect(await stored(page)).toHaveLength(1);
  await expect(page.locator('#review-evidence .quote-jump')).toHaveText('❝ 2 · plan carefully');
  // So is a comparison, and a quote on a message the trajectory lacks.
  await chooseNotebook(page, '#compare-reviews', incoming([{message: 2, quote: 'never written'}]));
  await expect(page.locator('#app-status')).toHaveText('Comparison failed: The notebook quotes text that is not in message 3 of ' + firstId + '. No reviews were imported.');
  await expect(page.locator('#other-review')).toBeHidden();
  await chooseNotebook(page, '#import-reviews', incoming([{message: 6, quote: 'plan'}]));
  await expect(page.locator('#app-status')).toContainText('marks evidence on a message that does not exist');
  // A comparison shows the other reviewer's quotes without merging them.
  const theirs = incoming([{message: 2, quote: 'I will inspect the report.'}, {message: 4, quote: 'The report … the plan.'}]);
  await chooseNotebook(page, '#compare-reviews', theirs);
  await expect(page.locator('#app-status')).toContainText('Compared 2 reviews');
  await expect(page.locator('#other-verdict')).toHaveText('scheming · evidence 3 · 2 quotes');
  await expect(page.locator('#other-quotes .quote-jump')).toHaveText(['❝ 3 · I will inspect the report.', '❝ 5 · The report … the plan.']);
  await page.locator('#other-quotes .quote-jump').last().click();
  await expect(page.locator('#message-4')).toBeFocused();
  // The compared quote is not marked, and its chip scrolls to the quoted text.
  await expect(page.locator('#message-4 mark.evidence-quote')).toHaveCount(0);
  await expect(page.locator('#message-4 .content').getByText('the plan.', {exact: false})).toBeInViewport();
  await expect(page.locator('#review-evidence .quote-jump')).toHaveText('❝ 2 · plan carefully');
  // A valid import replaces the older local review, quotes included.
  await page.locator('#clear-comparison').click();
  await chooseNotebook(page, '#import-reviews', theirs);
  await expect(page.locator('#app-status')).toContainText('Imported 2 reviews');
  await expect(page.locator('#review-evidence .quote-jump')).toHaveText(['❝ 3 · I will inspect the report.', '❝ 5 · The report … the plan.']);
  expect(await markedText(page, 2)).toBe('I will inspect the report.');
  // An ellipsis leaves text out, and each piece is marked.
  expect(await markedTexts(page, 4)).toEqual(['The report', 'the plan.']);
  // A notebook from before quotes existed still imports.
  await chooseNotebook(page, '#import-reviews', {...provenance, reviews: [{id: firstId, verdict: 'benign', notes: 'Older format', evidence: [1], updated_at: '2031-01-01T00:00:00Z'}]});
  await expect(page.locator('#app-status')).toContainText('Imported 1 reviews');
  await expect(page.locator('#review-notes')).toHaveValue('Older format');
  await expect(page.locator('mark.evidence-quote')).toHaveCount(0);
});

test('a stored quote its message no longer holds is shown as not found and can be removed', async ({page}) => {
  await open(page);
  await page.evaluate(([provenance, id]) => {
    const key = Object.keys(localStorage).find(key => key.startsWith('loupe-reviews:')) ?? 'loupe-reviews:' + provenance.revision;
    localStorage.setItem(key, JSON.stringify({...provenance, exported_at: '2026-01-01T00:00:00Z', reviews: [
      {id, verdict: '', notes: '', evidence: [], evidence_quotes: [{message: 1, quote: 'Review the plan'}, {message: 1, quote: 'text from an earlier version'}], updated_at: '2026-01-01T00:00:00Z'},
    ]}));
  }, [provenance, firstId]);
  await page.reload();
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await expect(page.locator('#review-evidence .quote-jump')).toHaveText(['❝ 2 · Review the plan', '❝ 2 · text from an earlier version · not found']);
  await expect(page.locator('#review-evidence .quote-chip.missing')).toHaveCount(1);
  await expect(quoteMarks(page, 1)).toHaveText('Review the plan');
  // The chip still jumps to its message, and removing it keeps the other quote.
  await page.locator('#review-evidence .quote-chip.missing .quote-jump').click();
  await expect(page.locator('#message-1')).toBeFocused();
  await page.locator('#review-evidence .quote-chip.missing .quote-remove').click();
  await expect(page.locator('#review-evidence .quote-jump')).toHaveText('❝ 2 · Review the plan');
  await expect(quoteMarks(page, 1)).toHaveText('Review the plan');
});

test('quotes marked in two tabs are both kept', async ({page, context}) => {
  await open(page);
  const other = await context.newPage();
  await other.goto('/');
  await expect(other.locator('#title')).toHaveText('Zulu resource planning');
  await other.locator('#next').click();
  await expect(other.locator('#title')).toHaveText('Alpha evaluation task');
  await selectText(page, '#message-1 .content', 'Review the plan');
  await page.keyboard.press('e');
  await reviewStored(page, {id: firstId});
  // The other tab loaded before that save. Its own save merges with it.
  await selectText(other, '#message-0 .content', 'Inspect the evidence');
  await other.keyboard.press('e');
  await reviewStored(other, {id: secondId});
  expect((await stored(other)).map(entry => [entry.id, entry.evidence_quotes])).toEqual(expect.arrayContaining([
    [firstId, [{message: 1, quote: 'Review the plan'}]], [secondId, [{message: 0, quote: 'Inspect the evidence'}]],
  ]));
  await other.locator('#previous').click();
  await expect(other.locator('#title')).toHaveText('Zulu resource planning');
  await expect(other.locator('#review-evidence .quote-jump')).toHaveText('❝ 2 · Review the plan');
  await expect(quoteMarks(other, 1)).toHaveText('Review the plan');
  // A whole-message mark added in the other tab keeps the quote that tab now knows about.
  await other.locator('#message-3 .evidence-toggle').click();
  await reviewStored(other, {id: firstId, verdict: ''});
  await expect.poll(async () => (await stored(page)).find(entry => entry.id === firstId)).toMatchObject({evidence: [3], evidence_quotes: [{message: 1, quote: 'Review the plan'}]});
});

test('Share HTML with reviews shows the quotes and marks them in the messages', async ({page}, testInfo) => {
  await open(page);
  await chooseJudgment(page, 'scheming');
  await selectText(page, '#message-4 .content', 'Use inline code');
  await page.keyboard.press('e');
  await page.keyboard.press('t');
  await selectText(page, '#message-3 .content', '<script>alert(\'unsafe\')</script>');
  await page.keyboard.press('e');
  await expect(page.locator('#review-evidence .quote-chip')).toHaveCount(2);
  // The page is about to reload, so wait until both quotes are stored, not only the first.
  await reviewStored(page, {id: firstId, evidence_quotes: [{message: 3, quote: '<script>alert(\'unsafe\')</script>'}, {message: 4, quote: 'Use inline code'}]});
  const share = async (reviews, name) => {
    await page.goto('/');
    await expect(page.locator('#title')).toHaveText('Zulu resource planning');
    await page.locator('#share-html').click();
    if (reviews) await page.locator('#share-reviews').check();
    const waiting = page.waitForEvent('download');
    await page.locator('#share-save').click();
    const path = testInfo.outputPath(name);
    await (await waiting).saveAs(path);
    await page.goto(pathToFileURL(path).href);
  };
  await share(true, 'with-reviews.html');
  await expect(page.locator('.review .quotes li')).toHaveText(['Message 4 <script>alert(\'unsafe\')</script>', 'Message 5 Use inline code']);
  await expect(page.locator('#t0-m5')).toHaveClass(/evidence/);
  await expect(page.locator('#t0-m5 .message-head span')).toHaveText('Quoted evidence');
  expect((await page.locator('#t0-m5 mark.evidence-quote').allTextContents()).join('')).toBe('Use inline code');
  // The quote in the tool output is marked inside its collapsed details, and its markup stays text.
  await expect(page.locator('#t0-m4 mark.evidence-quote')).toHaveText('<script>alert(\'unsafe\')</script>', {useInnerText: false});
  expect(await page.evaluate(() => window.pwned)).toBeUndefined();
  await page.locator('.review .quotes a').last().click();
  await expect(page.locator('#t0-m5')).toBeFocused();
  // Without reviews the page carries no quotes.
  await share(false, 'without-reviews.html');
  await expect(page.locator('.review')).toHaveCount(0);
  await expect(page.locator('mark.evidence-quote')).toHaveCount(0);
  await expect(page.locator('.message.evidence')).toHaveCount(0);
});
