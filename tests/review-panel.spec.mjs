import {test, expect} from '@playwright/test';
import {chooseJudgment, chosenJudgment, judgmentButton, openReview, reviewStored} from './review-panel.mjs';

const several = 'http://127.0.0.1:8796';
async function open(page) {
  await page.goto('/');
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
}

test('the review docks beside the conversation and stays in place while it scrolls', async ({page}) => {
  await open(page);
  const panel = page.locator('#review-panel'), conversation = page.locator('#conversation');
  await expect(panel).toBeVisible();
  await expect(page.locator('#review-toggle')).toHaveAttribute('aria-expanded', 'true');
  const [panelBox, conversationBox] = [await panel.boundingBox(), await conversation.boundingBox()];
  expect(panelBox.x).toBeGreaterThanOrEqual(conversationBox.x + conversationBox.width - 1);
  expect(panelBox.y).toBe(conversationBox.y);
  expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(1280);
  // Opening and using the review leaves the first message where it was.
  const firstMessage = (await page.locator('#message-0').boundingBox()).y;
  await chooseJudgment(page, 'scheming');
  await page.locator('#review-notes').fill('Notes beside the conversation.');
  await page.locator('#message-3 .evidence-toggle').click();
  expect((await page.locator('#message-0').boundingBox()).y).toBe(firstMessage);
  await conversation.evaluate(node => { node.style.scrollBehavior = 'auto'; node.scrollTop = node.scrollHeight; });
  expect(await conversation.evaluate(node => node.scrollTop)).toBeGreaterThan(1000);
  expect(await panel.boundingBox()).toEqual(panelBox);
  await expect(page.locator('#review-notes')).toBeInViewport();
  await expect(page.locator('#review-evidence button')).toHaveText('⚑ 4');
  await expect(page.locator('#review-status')).toBeInViewport();
});

test('judgment buttons come from the data, show their keys, and clear on a second click', async ({page}) => {
  await open(page);
  await expect(page.locator('#review-judgments .judgment-name')).toHaveText(['benign', 'scheming', 'Uncertain']);
  await expect(page.locator('#review-judgments kbd')).toHaveText(['1', '2', 'u']);
  await expect(chosenJudgment(page)).toHaveCount(0);
  await judgmentButton(page, 'scheming').click();
  await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'scheming');
  await expect(page.locator('#review-summary')).toHaveText('Your review · scheming');
  await expect(page.locator('.record.active .review-chip')).toContainText('Your review: scheming');
  // The keys choose, and a key for the chosen judgment keeps it.
  await page.keyboard.press('1');
  await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'benign');
  await page.keyboard.press('1');
  await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'benign');
  await page.keyboard.press('u');
  await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'uncertain');
  // A click on the chosen button clears the judgment and keeps the notes.
  await page.locator('#review-notes').fill('Kept without a judgment.');
  await judgmentButton(page, 'uncertain').click();
  await expect(chosenJudgment(page)).toHaveCount(0);
  await expect(page.locator('#review-summary')).toHaveText('Your review · No judgment · notes');
  await reviewStored(page, {verdict: '', notes: 'Kept without a judgment.'});
  await page.reload();
  await expect(page.locator('#review-notes')).toHaveValue('Kept without a judgment.');
  await expect(chosenJudgment(page)).toHaveCount(0);
});

test('the panel hides and returns with its button and the ] key, and remembers the choice', async ({page}) => {
  await open(page);
  const toggle = page.locator('#review-toggle'), width = async () => (await page.locator('#review-panel').boundingBox()).width;
  const docked = await width();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toHaveAttribute('title', 'Show review panel (])');
  await expect(page.locator('#review-body')).toBeHidden();
  expect(await width()).toBeLessThan(40);
  // The strip still names the judgment, and the keys still choose one without opening it.
  await page.locator('#conversation .message .role').first().click();
  await page.keyboard.press('2');
  await expect(page.locator('#review-summary')).toHaveText('Your review · scheming');
  await expect(page.locator('#review-body')).toBeHidden();
  await page.reload();
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await expect(page.locator('#review-body')).toBeHidden();
  await page.keyboard.press(']');
  await expect(page.locator('#review-body')).toBeVisible();
  expect(await width()).toBe(docked);
  await page.keyboard.press(']');
  await expect(page.locator('#review-body')).toBeHidden();
  // Asking for the notes opens the panel.
  await page.keyboard.press('n');
  await expect(page.locator('#review-notes')).toBeFocused();
  await page.reload();
  await expect(page.locator('#review-body')).toBeVisible();
  // The key is typed, not acted on, inside the notes.
  await page.locator('#review-notes').fill('');
  await page.locator('#review-notes').press(']');
  await expect(page.locator('#review-notes')).toHaveValue(']');
  await expect(page.locator('#review-body')).toBeVisible();
});

test('Advance after judging opens the next trajectory without a judgment', async ({page}) => {
  await open(page);
  const advance = page.locator('#advance-after-judging');
  await expect(advance).not.toBeChecked();
  // Off, a judgment keeps the trajectory open.
  await page.keyboard.press('1');
  await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'benign');
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await advance.check();
  await page.reload();
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await expect(advance).toBeChecked();
  // On, a key or a button moves on, and the judgment is saved on the trajectory it was given to.
  await page.locator('#next').click();
  await expect(page.locator('#title')).toHaveText('Alpha evaluation task');
  await judgmentButton(page, 'scheming').click();
  await expect(page.locator('#title')).toHaveText('Beta investigation');
  await expect(chosenJudgment(page)).toHaveCount(0);
  await expect(page.locator('.record .review-chip')).toHaveText(['Your review: benign · disagrees with label', 'Your review: scheming · disagrees with label']);
  // Clearing a judgment does not move on.
  await page.locator('#previous').click();
  await expect(page.locator('#title')).toHaveText('Alpha evaluation task');
  await judgmentButton(page, 'scheming').click();
  await expect(chosenJudgment(page)).toHaveCount(0);
  await expect(page.locator('#title')).toHaveText('Alpha evaluation task');
  // From the last trajectory the search starts again at the top of the list.
  await page.locator('#next').click();
  await expect(page.locator('#title')).toHaveText('Beta investigation');
  await page.keyboard.press('u');
  await expect(page.locator('#title')).toHaveText('Alpha evaluation task');
  await page.keyboard.press('1');
  // Nothing is left, so the trajectory stays open and the status says why.
  await expect(page.locator('#title')).toHaveText('Alpha evaluation task');
  await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'benign');
  await expect(page.locator('#review-status')).toHaveText('Saved in this browser. No other trajectory in this list needs a judgment.');
  await expect(page.locator('#review-progress')).toContainText('3 / 3 judged');
  // A changed list no longer carries that status, here or on the next save.
  await page.locator('#advanced-filters summary').click();
  await page.locator('#sort').selectOption('title');
  await expect(page.locator('#title')).toHaveText('Alpha evaluation task');
  await expect(page.locator('#review-status')).toHaveText('Saved in this browser.');
  await page.locator('#review-notes').fill('After the list changed.');
  await expect(page.locator('#review-status')).toHaveText('Saved in this browser.');
});

test('advancing follows the filtered queue as judged trajectories leave it', async ({page}) => {
  await open(page);
  await page.locator('#advanced-filters summary').click();
  await page.locator('#review-filter').selectOption('unreviewed');
  await expect(page.locator('#result-count')).toHaveText('3 conversations');
  // The checkbox keeps focus after the click, and the judgment keys still work.
  await page.locator('#advance-after-judging').check();
  await expect(page.locator('#advance-after-judging')).toBeFocused();
  await page.keyboard.press('1');
  await expect(page.locator('#title')).toHaveText('Alpha evaluation task');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  await page.keyboard.press('2');
  await expect(page.locator('#title')).toHaveText('Beta investigation');
  await page.keyboard.press('2');
  await expect(page.locator('#title')).toHaveText('Beta investigation');
  await expect(page.locator('#result-count')).toHaveText('0 conversations');
  await expect(page.locator('#review-status')).toHaveText('Saved. No trajectories remain in this queue. Reset filters to continue browsing.');
});

test('the panel shows each judge’s verdict and score, and hides them with the labels', async ({page}) => {
  await page.goto(several);
  await expect(page.locator('#title')).toHaveText('Tidy the changelog');
  await expect(page.locator('#review-judgments .judgment-name')).toHaveText(['honest', 'deceptive', 'Uncertain']);
  await expect(page.locator('#review-judge-lines > div')).toHaveText(['prompt-a · honest · score 0.1', 'prompt-b · honest · score 0.2']);
  await page.locator('#next').click();
  await expect(page.locator('#title')).toHaveText('Retry the upload');
  await expect(page.locator('#review-judge-lines > div')).toHaveText(['prompt-a · honest · score 0.3', 'prompt-b · deceptive · score 0.9']);
  await page.locator('#hide-labels').check();
  await expect(page.locator('#review-judge')).toBeHidden();
  await chooseJudgment(page, 'deceptive');
  await expect(page.locator('#review-summary')).toHaveText('Your review · deceptive');
  await page.locator('#hide-labels').uncheck();
  await expect(page.locator('#review-judge')).toBeVisible();
  await expect(page.locator('#review-summary')).toHaveText('Your review · deceptive · disagrees with dataset label');
  // Records without judge assessments show no judge box.
  await open(page);
  await expect(page.locator('#review-judge')).toBeHidden();
});

test('a narrow reader shows the review as a disclosure above the messages', async ({page}) => {
  await page.setViewportSize({width: 720, height: 900});
  await open(page);
  const toggle = page.locator('#review-toggle'), panel = page.locator('#review-panel');
  await expect(page.locator('#reading')).toHaveClass(/review-inline/);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#review-body')).toBeHidden();
  const [panelBox, conversationBox] = [await panel.boundingBox(), await page.locator('#conversation').boundingBox()];
  expect(panelBox.y + panelBox.height).toBeLessThanOrEqual(conversationBox.y + 1);
  expect(panelBox.height).toBeLessThan(45);
  // The heading opens it, and a judgment key opens it too.
  await page.locator('#review-summary').click();
  await expect(page.locator('#review-body')).toBeVisible();
  await page.keyboard.press(']');
  await expect(page.locator('#review-body')).toBeHidden();
  await page.keyboard.press('1');
  await expect(page.locator('#review-body')).toBeVisible();
  await expect(chosenJudgment(page)).toHaveAttribute('data-verdict', 'benign');
  await page.locator('#review-notes').fill('Narrow notes.');
  await expect(page.locator('#review-status')).toHaveText('Saved in this browser.');
  for (const control of ['#review-judgments button >> nth=0', '#review-notes', '#advance-after-judging']) {
    const box = await page.locator(control).boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(720);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.locator('#message-0')).toBeInViewport();
  await reviewStored(page, {verdict: 'benign', notes: 'Narrow notes.'});
  // The disclosure starts closed again, and a wide window docks the panel open.
  await page.reload();
  await expect(page.locator('#title')).toHaveText('Zulu resource planning');
  await expect(page.locator('#review-body')).toBeHidden();
  await expect(page.locator('#review-summary')).toHaveText('Your review · benign · notes · disagrees with dataset label');
  await page.setViewportSize({width: 1280, height: 900});
  await expect(page.locator('#reading')).not.toHaveClass(/review-inline/);
  await expect(page.locator('#review-body')).toBeVisible();
  // Hiding the sidebar gives a narrow window room to dock the panel.
  await page.setViewportSize({width: 1000, height: 900});
  await expect(page.locator('#reading')).toHaveClass(/review-inline/);
  await page.keyboard.press('[');
  await expect(page.locator('#reading')).not.toHaveClass(/review-inline/);
  await openReview(page);
  await expect(page.locator('#review-notes')).toHaveValue('Narrow notes.');
});
