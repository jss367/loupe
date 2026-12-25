// Synthetic DOM; no browser process.
import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {markQuote, markTextRanges, quoteMarkSource} from '../web/quote-marks.mjs';

const page = html => new JSDOM('<div id="holder">' + html + '</div>').window.document.getElementById('holder');
const marked = holder => [...holder.querySelectorAll('mark')].map(mark => mark.textContent);

test('ranges are wrapped where they are, and split where they cross other elements', () => {
  const holder = page('The <strong>root cause</strong> is the <code>retry()</code> call.');
  const marks = markTextRanges(holder, [[4, 15], [22, 29]], 'q');
  assert.deepEqual(marks.map(mark => mark.textContent), ['root cause', ' ', 'retry()']);
  assert.equal(holder.innerHTML, 'The <strong><mark class="q">root cause</mark></strong><mark class="q"> </mark>is the <code><mark class="q">retry()</mark></code> call.');
  assert.equal(holder.textContent, 'The root cause is the retry() call.');
  assert.deepEqual(markTextRanges(page('plain'), [], 'q'), []);
  // Two ranges inside one text node are both wrapped.
  const twice = page('retry, then retry again');
  markTextRanges(twice, [[0, 5], [12, 17]], 'q');
  assert.equal(twice.innerHTML, '<mark class="q">retry</mark>, then <mark class="q">retry</mark> again');
});

test('a quote is marked across markup, wherever it appears, with the text as written', () => {
  const holder = page('It said “<strong>done</strong>”\n   and  left. Later it said "done" again.');
  assert.deepEqual(marked(holder).length, 0);
  const marks = markQuote([holder], 'said "done" and left');
  assert.equal(marks.map(mark => mark.textContent).join(''), 'said “done”\n   and  left');
  assert.equal(marks.every(mark => mark.className === 'evidence-quote'), true);
  // Every occurrence is marked, each element is searched on its own, and an absent quote marks nothing.
  const second = page('said "done"');
  assert.deepEqual(markQuote([page('It said "done". It said "done".'), second], 'said "done"').map(mark => mark.textContent), ['said "done"', 'said "done"', 'said "done"']);
  assert.deepEqual(markQuote([page('It said'), page('"done"')], 'said "done"'), []);
  assert.deepEqual(markQuote([holder], 'never said'), []);
});

test('the embedded source runs on its own in a page', () => {
  const dom = new JSDOM('<article><div class="content">The <b>root</b> cause.</div></article>', {runScripts: 'outside-only'});
  dom.window.eval(quoteMarkSource + '\nmarkQuote(document.querySelectorAll(".content"), "root cause");');
  assert.deepEqual([...dom.window.document.querySelectorAll('mark.evidence-quote')].map(mark => mark.textContent), ['root', ' cause']);
});

test('a short quote in a long text is marked a bounded number of times', () => {
  const holder = page('e '.repeat(50) + '<b>' + 'e '.repeat(500) + '</b>' + 'e '.repeat(5000));
  assert.equal(markQuote([holder], 'e').length, 200);
  assert.equal(holder.querySelectorAll('b mark').length, 150);
  const two = [page('e '.repeat(300)), page('e '.repeat(300))];
  // The limit covers all the elements together, and a smaller one can be asked for.
  assert.equal(markQuote(two, 'e').length, 200);
  assert.equal(two[1].querySelectorAll('mark').length, 0);
  assert.equal(markQuote([page('e '.repeat(300))], 'e', 7).length, 7);
  assert.equal(markQuote([page('e e e')], 'e', 0).length, 0);
});

test('many ranges across many text nodes are wrapped in one pass, each where it belongs', () => {
  const words = Array.from({length: 400}, (_, n) => 'w' + n);
  const holder = page(words.map((word, n) => n % 2 ? '<i>' + word + '</i> ' : word + ' ').join(''));
  const text = holder.textContent, ranges = [];
  for (let n = 0, at = 0; n < words.length; at += words[n].length + 1, n++) if (n % 3 === 0) ranges.push([at, at + words[n].length + 1 + (words[n + 1] ?? '').length]);
  const marks = markTextRanges(holder, ranges, 'q');
  assert.equal(holder.textContent, text);
  const joined = marks.map(mark => mark.textContent).join('');
  assert.equal(joined, ranges.map(([start, end]) => text.slice(start, end)).join(''));
  assert.equal(marks.every(mark => mark.isConnected && mark.childNodes.length === 1), true);
});
