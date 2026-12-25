// Synthetic DOM and URL regression; no browser process, HTTP server, or live data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {JSDOM} from 'jsdom';
import {groupingFields} from '../web/record-groups.mjs';
import {filterAndSort} from '../web/record-filter.mjs';

test('Python catalog integers retain distinct groups and filters after JavaScript JSON parsing', () => {
  const script = `import json
from loupe_core.formats.record_builder import make_record
values = [2**53, 2**53 + 1, -(2**53), -(2**53 + 1)] * 2
print(json.dumps([make_record(str(i), str(i), i, 'all', {'messages': [], 'bucket': value}, None)['summary'] for i, value in enumerate(values)]))`;
  const catalog = JSON.parse(execFileSync(process.env.PYTHON || 'python3', ['-c', script], {
    cwd: new URL('..', import.meta.url), encoding: 'utf8',
  }));
  const values = ['9007199254740992', '9007199254740993', '-9007199254740992', '-9007199254740993'];
  assert.deepEqual(groupingFields(catalog), [{name: 'bucket', values}]);
  for (const [i, value] of values.entries()) {
    assert.deepEqual(filterAndSort(catalog, {}, {field: 'bucket', fieldValue: value}).map(row => row.id), [String(i), String(i + 4)]);
  }
});

test('literal missing-value text and missing fields have separate filters and URL round trips', async () => {
  const dom = new JSDOM(readFileSync(new URL('../web/index.html', import.meta.url), 'utf8'), {
    url: 'https://synthetic.test/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  try {
    const w = dom.window;
    Object.assign(w, {
      logEvent() {}, matchMedia: () => ({matches: false, addEventListener() {}}),
      fetch: async path => ({ok: true, json: async () => path === '/api/meta'
        ? {empty: true, title: 'Synthetic', note: ''} : {records: []}}),
    });
    // jsdom does not load ES modules, so Node loads the reader's real modules
    // with the page's browser globals in place.
    for (const name of ['window', 'document', 'location', 'history', 'localStorage', 'sessionStorage', 'matchMedia', 'fetch', 'Option', 'CustomEvent']) {
      Object.defineProperty(globalThis, name, {value: name === 'window' ? w : w[name], configurable: true, writable: true});
    }
    await import('../web/app.mjs');
    const [{state}, list, url] = await Promise.all([import('../web/reader-state.mjs'), import('../web/record-list.mjs'), import('../web/url-state.mjs')]);
    await new Promise(resolve => setTimeout(resolve, 0));
    const ui = {state, ...list, ...url}, $ = id => w.document.getElementById(id);
    const catalog = ['(no value)', 'ordinary', '(no value)', null, 'value:', '\u0000missing'].map((value, i) => ({
      id: String(i), message_count: 0, tool_call_count: 0, fields: value === null ? {} : {bucket: value},
    }));
    ui.state.catalog = catalog;
    ui.renderFieldControls();
    $('field-filter').value = 'bucket';
    ui.fillFieldValues();
    const options = [...$('field-value').options];
    assert.equal(new Set(options.map(option => option.value)).size, options.length);

    for (const [value, ids] of [['(no value)', ['0', '2']], ['', ['3']], ['ordinary', ['1']], ['value:', ['4']], ['\u0000missing', ['5']]]) {
      // openFieldValue is the breakdown row/count click handler.
      ui.openFieldValue('bucket', value);
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.equal(ui.browseOptions().fieldValue, value);
      assert.deepEqual(filterAndSort(catalog, {}, ui.browseOptions()).map(row => row.id), ids);
      ui.syncUrl();
      const query = new URLSearchParams(w.location.search);
      assert.equal(query.get('field'), 'bucket');
      assert.equal(query.get('value'), value);
      // Restore into freshly populated controls, as a page reload does.
      ui.renderFieldControls();
      ui.restoreUrl();
      assert.equal(ui.browseOptions().fieldValue, value);
      assert.deepEqual(filterAndSort(catalog, {}, ui.browseOptions()).map(row => row.id), ids);
    }

    // Choosing as the first field the one the second filter names clears the second, and the second does not offer it.
    // Each field repeats a value, because a field whose values are all different is not offered as a filter.
    ui.state.catalog = [{id: 'a', message_count: 0, tool_call_count: 0, fields: {bucket: 'x', owner: 'p'}},
      {id: 'b', message_count: 0, tool_call_count: 0, fields: {bucket: 'y', owner: 'q'}},
      {id: 'c', message_count: 0, tool_call_count: 0, fields: {bucket: 'y', owner: 'p'}}];
    ui.renderFieldControls();
    $('field-filter').value = 'owner';
    $('field-filter').dispatchEvent(new w.Event('change'));
    $('field-filter-2').value = 'bucket';
    $('field-filter-2').dispatchEvent(new w.Event('change'));
    $('field-value-2').value = 'y';
    assert.deepEqual(ui.browseOptions().fields, [['bucket', 'y']]);
    $('field-filter').value = 'bucket';
    $('field-filter').dispatchEvent(new w.Event('change'));
    assert.equal($('field-filter-2').value, '');
    assert.deepEqual(ui.browseOptions().fields, []);
    assert.equal([...$('field-filter-2').options].find(option => option.value === 'bucket').disabled, true);
    assert.equal([...$('field-filter-2').options].find(option => option.value === 'owner').disabled, false);

    ui.state.hideLabels = true;
    assert.equal(ui.browseOptions().field, '');
  } finally { dom.window.close(); }
});
