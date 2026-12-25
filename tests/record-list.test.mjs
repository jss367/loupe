// Synthetic DOM regression for the table's column distributions; no browser process, HTTP server, or live data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';

test('facets are asked for only while the distributions show, and a tag filter narrows the review column', async () => {
  const dom = new JSDOM(readFileSync(new URL('../web/index.html', import.meta.url), 'utf8'), {
    url: 'https://synthetic.test/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  try {
    const w = dom.window, searches = [];
    Object.assign(w, {
      logEvent() {}, matchMedia: () => ({matches: false, addEventListener() {}}),
      fetch: async path => {
        if (String(path).startsWith('/api/records?')) searches.push(new URLSearchParams(String(path).split('?')[1]));
        return {ok: true, json: async () => path === '/api/meta' ? {empty: true, title: 'Synthetic', note: ''} : {records: []}};
      },
    });
    for (const name of ['window', 'document', 'location', 'history', 'localStorage', 'sessionStorage', 'matchMedia', 'fetch', 'Option', 'CustomEvent']) {
      Object.defineProperty(globalThis, name, {value: name === 'window' ? w : w[name], configurable: true, writable: true});
    }
    await import('../web/app.mjs');
    const [{state}, list] = await Promise.all([import('../web/reader-state.mjs'), import('../web/record-list.mjs')]);
    await new Promise(resolve => setTimeout(resolve, 0));
    const $ = id => w.document.getElementById(id);

    // Cards show no distributions, so the search leaves the facets out.
    state.table = false;
    await list.refresh();
    assert.notEqual(searches.at(-1).get('facets'), '1');
    // Turning the table on searches again for them.
    const before = searches.length;
    $('table-view').checked = true;
    $('table-view').dispatchEvent(new w.Event('change'));
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(state.table, true);
    assert.equal(searches.length, before + 1);
    assert.equal(searches.at(-1).get('facets'), '1');
    // A search that only fetches the facets keeps the open record, as one a judgment took out of the review queue.
    state.table = false;
    await list.refresh();
    state.id = 'kept';
    state.record = {id: 'kept'};
    $('table-view').checked = true;
    $('table-view').dispatchEvent(new w.Event('change'));
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(searches.at(-1).get('facets'), '1');
    assert.equal(state.id, 'kept');
    assert.deepEqual(state.record, {id: 'kept'});

    // A judged-safe filter and a tag filter together: the review column counts only the records with the tag.
    const record = id => ({id, title: id, source_id: id, split: 'all', label: null, message_count: 1, tool_call_count: 0});
    const review = (verdict, tags) => ({id: '', verdict, notes: '', evidence: [], ...(tags ? {tags} : {}), updated_at: ''});
    state.catalog = state.candidates = ['a', 'b', 'c'].map(record);
    state.reviews = {a: review('safe', ['red']), b: review('safe')};
    $('review-filter').add(new w.Option('Judged safe', 'verdict:safe'));
    $('tag-filter').add(new w.Option('red', 'red'));
    $('review-filter').value = 'verdict:safe';
    $('tag-filter').value = 'red';
    await list.applyFilters({autoSelect: false});
    assert.deepEqual(state.records.map(entry => entry.id), ['a']);
    const count = key => {
      const bar = w.document.querySelector('[data-dist="review"][data-key="' + key + '"]');
      return Number(/: (\d+) traject/.exec(bar.getAttribute('title'))[1]);
    };
    assert.equal(count('verdict:safe'), 1);
    assert.equal(count('unreviewed'), 0);

    // Filters that leave no rows keep the table's header, so its bars still offer the other values.
    $('review-filter').add(new w.Option('Judged unsafe', 'verdict:unsafe'));
    $('review-filter').value = 'verdict:unsafe';
    $('tag-filter').value = '';
    await list.applyFilters({autoSelect: false});
    assert.deepEqual(state.records, []);
    assert.ok(w.document.querySelector('#records .empty'));
    assert.equal(w.document.querySelectorAll('#records tbody tr').length, 0);
    assert.equal(count('verdict:safe'), 2);
    assert.equal(count('unreviewed'), 1);
    assert.equal(w.document.querySelector('[data-dist="review"][data-key="verdict:unsafe"]').getAttribute('aria-pressed'), 'true');
  } finally { dom.window.close(); }
});
