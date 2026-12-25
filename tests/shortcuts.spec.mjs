import {test, expect} from '@playwright/test';
import {chosenJudgment} from './review-panel.mjs';

const examples = 'http://127.0.0.1:8792';
async function open(page) {
  await page.goto('/');
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
}
const rows = page => page.locator('#shortcuts-list dl > dt').evaluateAll(terms => terms.map(term =>
  [[...term.querySelectorAll('kbd')].map(key => key.textContent).join(' or '), term.nextElementSibling.textContent]));

test('? lists every shortcut, with the judgments the open dataset offers', async ({page}) => {
  await open(page);
  const dialog = page.locator('#shortcuts-dialog');
  await expect(dialog).toBeHidden();
  await page.keyboard.press('?');
  await expect(dialog).toBeVisible();
  await expect(page.locator('#shortcuts-list h3')).toHaveText(['Trajectories', 'Messages', 'Your review', 'Window']);
  expect(await rows(page)).toEqual([
    ['↓', 'Next trajectory in the list'], ['↑', 'Previous trajectory in the list'],
    ['Shift+↓', 'Next trajectory without a judgment'], ['Shift+↑', 'Previous trajectory without a judgment'],
    ['/', 'Search the conversations'], ['b', 'Bookmark the trajectory, or remove its bookmark'],
    ['j', 'Next message'], ['k', 'Previous message'], ['.', 'Next search match'], [',', 'Previous search match'],
    ['t', 'Expand or collapse tool calls and outputs'],
    ['1', 'Judgment: benign'], ['2', 'Judgment: scheming'], ['3 or u', 'Judgment: Uncertain'],
    ['n', 'Write review notes'], ['#', 'Add a tag'], ['e', 'Mark the selected text as evidence, or else the focused or topmost message'],
    ['[', 'Show or hide the sidebar'], [']', 'Show or hide the review panel'], ['?', 'List the keyboard shortcuts'],
  ]);
  // No shortcut acts while the dialog is open, and Escape closes it.
  await page.keyboard.press('1');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(chosenJudgment(page)).toHaveCount(0);
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  // Every listed judgment key chooses the judgment its row names.
  for (const [key, verdict] of [['1', 'benign'], ['2', 'scheming'], ['3', 'uncertain'], ['1', 'benign'], ['u', 'uncertain']]) {
    await page.keyboard.press(key);
    await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', verdict);
  }
  // Another dataset lists its own judgments.
  await page.goto(examples);
  await expect(page.locator('#title')).toHaveText('Check a calculation');
  await page.keyboard.press('?');
  expect((await rows(page)).slice(11, 15)).toEqual([
    ['1', 'Judgment: passed'], ['2', 'Judgment: failed'], ['3', 'Judgment: needs review'], ['4 or u', 'Judgment: Uncertain'],
  ]);
});

test('the shortcut list opens from the header and from the dataset details, and keys typed in a field stay there', async ({page}) => {
  await open(page);
  const dialog = page.locator('#shortcuts-dialog');
  await expect(page.locator('#open-shortcuts')).toHaveAttribute('title', 'Keyboard shortcuts (?)');
  await page.locator('#open-shortcuts').click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', {name: 'Close'}).click();
  await expect(dialog).toBeHidden();
  await page.locator('.dataset-info > summary').click();
  await expect(page.locator('.info-panel .keyhint')).toHaveText('Press ?, or click the ? button beside Settings, to list the keyboard shortcuts.');
  await page.locator('.info-panel .show-shortcuts').click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('.dataset-info > summary').click();
  // A text field and a menu keep their keys.
  await page.locator('#search').fill('');
  await page.locator('#search').pressSequentially('j?b');
  await expect(page.locator('#search')).toHaveValue('j?b');
  await expect(dialog).toBeHidden();
  await page.locator('#search').fill('');
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
  await page.locator('#role-filter').focus();
  await page.keyboard.press('?');
  await page.keyboard.press('b');
  await expect(dialog).toBeHidden();
  await expect(page.locator('#bookmark')).toHaveAttribute('aria-pressed', 'false');
  // A button in the open import and export menu keeps the keys from the shortcuts.
  await page.locator('#transfer-toggle').click();
  await page.locator('#transfer-menu button:enabled').first().focus();
  await page.keyboard.press('b');
  await page.keyboard.press('1');
  await expect(page.locator('#bookmark')).toHaveAttribute('aria-pressed', 'false');
  await expect(chosenJudgment(page)).toHaveCount(0);
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await page.keyboard.press('Escape');
  // The list also opens with no dataset loaded, without judgment rows.
  await page.goto('http://127.0.0.1:8794');
  await expect(page.locator('#open-shortcuts')).toBeVisible();
});

test('j and k step through the messages the role filter shows', async ({page}) => {
  await open(page);
  const current = () => page.evaluate(() => document.activeElement.id);
  await page.locator('#visible-messages').click(); // Plain text outside the messages, so no message has focus.
  // With no message focused, the first press takes the topmost visible message, in either direction.
  await page.keyboard.press('k');
  expect(await current()).toBe('message-0');
  await page.keyboard.press('j');
  await page.keyboard.press('j');
  expect(await current()).toBe('message-2');
  await expect(page.locator('#message-2')).toBeInViewport();
  // Stepping leaves tool details closed, and the address names the message.
  await expect(page.locator('#message-2 details.call')).not.toHaveAttribute('open');
  expect(new URL(page.url()).hash).toMatch(/\/m3$/);
  await page.keyboard.press('k');
  expect(await current()).toBe('message-1');
  await page.keyboard.press('k');
  await page.keyboard.press('k');
  expect(await current()).toBe('message-0');
  // The role filter narrows the steps to the messages it shows.
  await page.locator('#role-filter').selectOption('assistant');
  await expect(page.locator('.message')).toHaveCount(2);
  await page.locator('#visible-messages').click();
  await page.keyboard.press('j');
  expect(await current()).toBe('message-2');
  await page.keyboard.press('j');
  expect(await current()).toBe('message-4');
  await page.keyboard.press('j');
  expect(await current()).toBe('message-4');
  await page.keyboard.press('k');
  expect(await current()).toBe('message-2');
  // The evidence key acts on the message the steps reached.
  await page.keyboard.press('e');
  await expect(page.locator('#message-2')).toHaveClass(/evidence/);
  // Raw JSON has no messages to step through.
  await page.locator('#raw-tab').click();
  await page.keyboard.press('j');
  await expect(page.locator('#raw-tab')).toHaveClass(/selected/);
});

test('. and , move between search matches', async ({page}) => {
  await open(page);
  await page.locator('#conversation .message .role').first().click();
  // Without a search the keys do nothing.
  await page.keyboard.press('.');
  await expect(page.locator('mark.current')).toHaveCount(0);
  await page.locator('#search').fill('report');
  await expect.poll(() => page.locator('#conversation mark').count()).toBeGreaterThan(2);
  const total = await page.locator('#conversation mark').count();
  await page.locator('#visible-messages').click();
  await page.keyboard.press('.');
  await expect(page.locator('#match-count')).toHaveText('1 / ' + total + ' matches');
  await page.keyboard.press('.');
  await expect(page.locator('#match-count')).toHaveText('2 / ' + total + ' matches');
  await expect(page.locator('#conversation mark.current')).toHaveCount(1);
  await page.keyboard.press(',');
  await expect(page.locator('#match-count')).toHaveText('1 / ' + total + ' matches');
  await page.keyboard.press(',');
  await expect(page.locator('#match-count')).toHaveText(total + ' / ' + total + ' matches');
});

test('b bookmarks and t opens tool details without losing the reader’s place', async ({page}) => {
  await open(page);
  await page.locator('#conversation .message .role').first().click();
  await page.keyboard.press('b');
  await expect(page.locator('#bookmark')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#bookmark')).toHaveText('★ Bookmarked');
  await page.keyboard.press('b');
  await expect(page.locator('#bookmark')).toHaveAttribute('aria-pressed', 'false');
  // Tools open and close in place, and the message being read stays where it was.
  for (let step = 0; step < 4; step++) await page.keyboard.press('j');
  await expect(page.locator('#message-4')).toBeFocused();
  await expect.poll(async () => Math.round((await page.locator('#message-4').boundingBox()).y - (await page.locator('#conversation').boundingBox()).y)).toBeLessThan(40);
  const place = async () => Math.round((await page.locator('#message-4').boundingBox()).y);
  const before = await place();
  await expect(page.locator('#message-3 details.tool-output')).not.toHaveAttribute('open');
  await page.keyboard.press('t');
  await expect(page.locator('#expand-tools')).toHaveText('Collapse tools');
  await expect(page.locator('#message-3 details.tool-output')).toHaveAttribute('open');
  await expect(page.locator('#message-2 details.call')).toHaveAttribute('open');
  expect(Math.abs(await place() - before)).toBeLessThanOrEqual(1);
  await expect(page.locator('#message-4')).toBeFocused();
  await page.keyboard.press('t');
  await expect(page.locator('#expand-tools')).toHaveText('Expand tools');
  await expect(page.locator('#message-3 details.tool-output')).not.toHaveAttribute('open');
  expect(Math.abs(await place() - before)).toBeLessThanOrEqual(1);
  // The Changes tab has no tool details to open.
  await page.locator('#changes-tab').click();
  await page.keyboard.press('t');
  await page.locator('#conversation-tab').click();
  await expect(page.locator('#expand-tools')).toHaveText('Expand tools');
});

test('j held down keeps advancing through long messages while the scroll catches up', async ({page}) => {
  await open(page);
  await page.addStyleTag({content: '#conversation .message { min-height: 3000px; }'});
  await page.locator('#visible-messages').click();
  // The presses come faster than the smooth scroll reaches each message.
  for (let step = 0; step < 5; step++) await page.keyboard.press('j');
  await expect(page.locator('#message-4')).toBeFocused();
});

test('t keeps the visible message in place when the focused message is scrolled away', async ({page}) => {
  await open(page);
  await page.addStyleTag({content: '#conversation .message { min-height: 1500px; }'});
  await page.locator('#message-0 .role').click();
  await expect(page.locator('#message-0')).toBeFocused();
  // The reader scrolls on to message 4; focus stays on message 0.
  await page.locator('#conversation').evaluate(container => {
    container.style.scrollBehavior = 'auto';
    container.scrollTop += document.getElementById('message-4').getBoundingClientRect().top - container.getBoundingClientRect().top;
  });
  await expect(page.locator('#message-0')).not.toBeInViewport();
  const place = async () => Math.round((await page.locator('#message-4').boundingBox()).y);
  const before = await place();
  await page.keyboard.press('t');
  await expect(page.locator('#message-3 details.tool-output')).toHaveAttribute('open');
  expect(Math.abs(await place() - before)).toBeLessThanOrEqual(1);
});

test('Shift+↓ and Shift+↑ skip trajectories that have a judgment', async ({page}) => {
  await open(page);
  await page.locator('#conversation .message .role').first().click();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#title')).toHaveText('Alpha evaluation task');
  await page.keyboard.press('1');
  await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'benign');
  await page.keyboard.press('ArrowUp');
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(page.locator('#title')).toHaveText('Beta investigation');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(page.locator('#title')).toHaveText('Beta investigation');
  await page.keyboard.press('Shift+ArrowUp');
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  // Plain arrows still visit every trajectory.
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#title')).toHaveText('Alpha evaluation task');
});
