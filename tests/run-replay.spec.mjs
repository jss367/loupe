import {test, expect} from '@playwright/test';

// The agent-loop example carries a replay of itself: frames on its own stages with a time each, spans of work, and
// two series. The run viewer plays the frames on the map and draws the time axis under it.
const folder = 'examples/agent-loop';
const shots = process.env.LOUPE_SHOTS;

async function openRun(page) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/oversight');
  await page.locator('#folder').setInputFiles(folder);
  await expect(page.locator('#flow')).toBeVisible();
  return errors;
}

test('a run replays itself on its own stages', async ({page}) => {
  const errors = await openRun(page);
  await expect(page.locator('#flow > summary')).toHaveText('Replay');
  await expect(page.locator('#flow-position-name')).toHaveText('Frame 1 of 15');
  await expect(page.locator('#flow-frame .current strong')).toHaveText('Check the base model on dev');
  await expect(page.locator('#flow-notes li')).toHaveText('The run did not record how long the agent spent on each decision.');
  // The first frame shows without changing which iterations the page lists.
  await expect(page.locator('#iteration')).toHaveValue('');
  // Stepping through frames changes the round review, so it sits under the map, where it cannot move the map.
  const below = await page.evaluate(() => document.querySelector('.diagram-layout').compareDocumentPosition(document.getElementById('round-review')));
  expect(below & 4).toBe(4);
  if (shots) await page.screenshot({path: shots + '/replay-1.png', fullPage: true});

  await page.locator('#flow-position').fill('4');
  await expect(page.locator('#flow-frame .current strong')).toHaveText('Run A scores 0.58 on dev');
  await expect(page.locator('#flow-status')).toContainText('Evaluate on dev → Decide next step (1 score)');
  await expect(page.locator('#map .flow-marks text.highlight')).toHaveText('run A 0.58');
  // The frame names the evaluation behind it, and the page follows the frame into its iteration.
  await expect(page.locator('#flow-resources').getByRole('button')).toHaveCount(1);
  await expect(page.locator('#iteration')).toHaveValue('A');
  if (shots) await page.screenshot({path: shots + '/replay-4.png', fullPage: true});

  // The stage panel says what happened at the selected stage on this frame.
  await page.locator('#map .stage[data-id=evaluate]').click();
  await expect(page.locator('#place-frame')).toContainText('Out to Decide next step');
  await expect(page.locator('#place-frame')).toContainText('run A 0.58');

  // Choosing an iteration moves the replay to its first frame.
  await page.locator('#iteration').selectOption('C');
  await expect(page.locator('#flow-position-name')).toHaveText('Frame 10 of 15');
  await expect(page.locator('#flow-frame .current strong')).toHaveText('Drop training on excerpts');

  // With following off, the replay moves and the iteration stays.
  await page.locator('#flow-follow').uncheck();
  await page.locator('#flow-position').fill('2');
  await expect(page.locator('#flow-frame .current strong')).toHaveText('Queue run A');
  await expect(page.locator('#iteration')).toHaveValue('C');
  expect(errors).toEqual([]);
});

test('the timeline follows the replay and moves it', async ({page}) => {
  const errors = await openRun(page);
  const timeline = page.locator('#timeline');
  await expect(timeline).toBeVisible();
  await expect(timeline.locator('.span')).toHaveCount(11);
  await expect(timeline.locator('.row-name > tspan')).toHaveText(['Check a premise', 'Train', 'Evaluate on dev', 'Evaluate on test', 'Spend', 'Dev score']);
  await expect(timeline.locator('.limit-name')).toHaveText('Budget 100');

  // Frame 11 is at 3.8 h: run C and the longer run A wait for a GPU, and nothing has run past that time.
  await page.locator('#flow-position').fill('11');
  await expect(page.locator('#timeline-now')).toContainText('In progress at 3.8 h');
  await expect(page.locator('#timeline-now tbody tr')).toHaveCount(2);
  await expect(page.locator('#timeline-now tbody tr').first()).toContainText('Waiting');
  await expect(timeline.locator('.span.future')).toHaveCount(3);
  await expect(timeline.locator('.readout > tspan').first()).toHaveText('44.5 USD');
  await expect(timeline.locator('.readout > tspan').last()).toHaveText('Best 0.58 · Run A');
  if (shots) await page.screenshot({path: shots + '/replay-11.png', fullPage: true});

  // Pressing a span moves the replay to the last frame at or before the span's start.
  await timeline.locator('.span', {hasText: 'Run B on dev'}).locator('.ran').click();
  await expect(page.locator('#flow-frame .current strong')).toHaveText('Run B finishes training');
  await expect(page.locator('#timeline-now')).toContainText('In progress at 3.3 h');
  // Pressing a point of a series does the same.
  await timeline.locator('.dot').last().click();
  await expect(page.locator('#flow-frame .current strong')).toHaveText('Run C scores 0.66 on dev');
  expect(errors).toEqual([]);
});

test('a run without a replay shows no replay controls', async ({page}) => {
  await page.goto('/oversight');
  await page.getByRole('button', {name: 'Load example'}).click();
  await expect(page.locator('#view')).toBeVisible();
  for (const id of ['flow', 'follow', 'timeline', 'place-frame']) await expect(page.locator('#' + id)).toBeHidden();
  const above = await page.evaluate(() => document.querySelector('.diagram-layout').compareDocumentPosition(document.getElementById('round-review')));
  expect(above & 2).toBe(2);
});

test('the timeline scrolls inside its own frame in a narrow window', async ({page}) => {
  await page.setViewportSize({width: 420, height: 800});
  await openRun(page);
  await expect(page.locator('#timeline svg')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  if (shots) await page.screenshot({path: shots + '/replay-narrow.png', fullPage: true});
});
