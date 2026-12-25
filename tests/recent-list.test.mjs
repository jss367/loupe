import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {ago, renderRecent} from '../web/recent-list.mjs';

test('the time since an item was opened is said in words, and as a date after two weeks', () => {
  const now = Date.parse('2026-03-15T12:00:00Z');
  const before = seconds => new Date(now - seconds * 1000).toISOString();
  assert.equal(ago(before(0), now), 'just now');
  assert.equal(ago(before(59), now), 'just now');
  assert.equal(ago(before(60), now), '1 minute ago');
  assert.equal(ago(before(59 * 60), now), '59 minutes ago');
  assert.equal(ago(before(3600), now), '1 hour ago');
  assert.equal(ago(before(23 * 3600), now), '23 hours ago');
  assert.equal(ago(before(24 * 3600), now), 'yesterday');
  assert.equal(ago(before(2 * 24 * 3600), now), '2 days ago');
  assert.equal(ago(before(13 * 24 * 3600), now), '13 days ago');
  assert.equal(ago(before(40 * 24 * 3600), now), new Date(now - 40 * 24 * 3600 * 1000)
    .toLocaleDateString(undefined, {year: 'numeric', month: 'short', day: 'numeric'}));
});

test('a clock that runs behind and an unreadable time do not produce nonsense', () => {
  const now = Date.parse('2026-03-15T12:00:00Z');
  assert.equal(ago('2026-03-15T12:05:00Z', now), 'just now');
  assert.equal(ago('not a time', now), '');
  assert.equal(ago('2026-03-15T11:30:00+00:00', now), '30 minutes ago');
});

test('a modified click on a link row is left to the browser, and a plain click opens the item here', async () => {
  const dom = new JSDOM('<div id="recent"></div>', {url: 'https://synthetic.test/oversight'});
  const saved = {document: globalThis.document, HTMLAnchorElement: globalThis.HTMLAnchorElement};
  Object.assign(globalThis, {document: dom.window.document, HTMLAnchorElement: dom.window.HTMLAnchorElement});
  try {
    const opened = [];
    const items = [{id: 'run', title: 'Run one', origin: 'run.json', opened: '2026-01-01T00:00:00Z', href: '/oversight?work=one'},
      {id: 'copy', title: 'Run two', origin: 'copy kept in this browser', opened: '2026-01-01T00:00:00Z'}];
    renderRecent(dom.window.document.getElementById('recent'), {heading: 'Recent runs', items,
      open: async item => { opened.push(item.id); }, remove: async () => {}});
    const [link, button] = dom.window.document.querySelectorAll('.recent-open');
    const click = (target, init) => {
      const event = new dom.window.MouseEvent('click', {bubbles: true, cancelable: true, ...init});
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    for (const init of [{metaKey: true}, {ctrlKey: true}, {shiftKey: true}, {altKey: true}, {button: 1}])
      assert.equal(click(link, init), false, JSON.stringify(init));
    assert.deepEqual(opened, []);
    assert.equal(click(link, {}), true);
    // A row without an address has nowhere else to open, so a modified click opens it here too.
    assert.equal(click(button, {metaKey: true}), true);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(opened, ['run', 'copy']);
  } finally {
    Object.assign(globalThis, saved);
    dom.window.close();
  }
});
