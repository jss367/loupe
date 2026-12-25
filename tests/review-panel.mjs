// The review panel's controls, for the browser tests.
import {expect} from '@playwright/test';

// The panel is a closed disclosure while the reader is too narrow to dock it.
export async function openReview(page) {
  const toggle = page.locator('#review-toggle');
  await expect(toggle).toBeVisible();
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
}
export const judgmentButton = (page, verdict) =>
  page.locator('#review-judgments button[data-verdict="' + verdict.replace(/["\\]/g, '\\$&') + '"]');
export const chosenJudgment = page => page.locator('#review-judgments button[aria-pressed=true]');
// Chooses a judgment with its button. A click on the chosen button would clear it, so that click is skipped.
export async function chooseJudgment(page, verdict) {
  await openReview(page);
  const button = judgmentButton(page, verdict);
  if (await button.getAttribute('aria-pressed') !== 'true') await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
}
// Waits until this browser's stored notebook holds a review that the test recognizes.
// The save status can already read "Saved" from an earlier edit, so it cannot tell when the latest one is stored.
export const reviewStored = (page, matches) => page.waitForFunction(matches => Object.keys(localStorage).some(key =>
  key.startsWith('loupe-reviews:') && JSON.parse(localStorage.getItem(key)).reviews.some(entry =>
    Object.entries(matches).every(([field, value]) => JSON.stringify(entry[field]) === JSON.stringify(value)))), matches);
// Selects text as a reader would by dragging: from the first place `from` appears in the element's text to the end
// of `to`, which may sit in another element. The selection can cross markup such as bold or code.
export async function selectText(page, selector, from, {to = from, endSelector = selector} = {}) {
  await page.evaluate(([selector, from, to, endSelector]) => {
    const place = (holder, text, end) => {
      const walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT), nodes = [];
      let all = '';
      for (let node = walker.nextNode(); node; node = walker.nextNode()) { nodes.push([node, all.length]); all += node.data; }
      const found = all.indexOf(text);
      if (found < 0) throw Error('Text not found: ' + text);
      const offset = found + (end ? text.length : 0);
      const [node, start] = nodes.findLast(([, start]) => end ? start < offset : start <= offset);
      return [node, offset - start];
    };
    const range = document.createRange();
    range.setStart(...place(document.querySelector(selector), from, false));
    range.setEnd(...place(document.querySelector(endSelector), to, true));
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  }, [selector, from, to, endSelector]);
}
