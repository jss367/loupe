import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {imageMarkup} from '../web/images.mjs';
import {staticViewer} from '../web/sharing.mjs';

test('image markup escapes captions and rejects executable or local sources', () => {
  for (const src of ['javascript:alert(1)', 'file:///secret.png', '/api/records',
    'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,xxx" onerror="alert(1)',
    'https://name:password@example.com/image', 'https://example.com\\@localhost/image']) {
    const dom = new JSDOM(imageMarkup({src, alt: '<img onerror="alert(1)"><script>oops</script>'}));
    assert.equal(dom.window.document.querySelectorAll('img,script,.image-load').length, 0);
    assert.match(dom.window.document.querySelector('figcaption').textContent, /<img/);
    dom.window.close();
  }
});

test('offline exports never create external image loaders or network image sources', () => {
  const parts = [{kind: 'image', src: 'https://example.com/image.png', external: true},
    {kind: 'image', src: 'data:image/png;base64,aW1hZ2U=', alt: 'Embedded image'}];
  const html = staticViewer([{id: 'images', title: 'Images', trajectory: {messages: []},
    display_messages: [{role: 'user', content: '', content_parts: parts}]}]);
  const dom = new JSDOM(html), doc = dom.window.document;
  assert.equal(doc.querySelectorAll('img').length, 1);
  assert.equal(doc.querySelector('img').getAttribute('src'), parts[1].src);
  assert.equal(doc.querySelectorAll('.image-load').length, 0);
  assert.match(doc.querySelector('.image-status').textContent, /not embedded/);
  assert.match(doc.querySelector('meta[http-equiv="Content-Security-Policy"]').content, /img-src data:/);
  dom.window.close();
});
