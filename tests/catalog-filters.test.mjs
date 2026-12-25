// Real catalog script with synthetic DOM/data; no browser process or HTTP server.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import {pageScript} from './page-script.mjs';

async function catalog(datasets) {
  const html = readFileSync(new URL('../web/catalog.html', import.meta.url), 'utf8');
  const dom = new JSDOM(html, {url: 'https://synthetic.test/catalog', runScripts: 'outside-only', pretendToBeVisual: true});
  const w = dom.window;
  w.logEvent = () => {};
  w.ResizeObserver = class { observe() {} disconnect() {} };
  w.CSS = {escape: value => Array.from(String(value), c => /[\w-]/.test(c) ? c : '\\' + c.codePointAt(0).toString(16) + ' ').join('')};
  w.fetch = async () => ({ok: true, json: async () => ({project: 'synthetic', path: '/synthetic/catalog.yaml',
    version: 'v1', changed: 1, projects: [{project: 'synthetic', path: '/synthetic/catalog.yaml'}], datasets})});
  w.eval(pageScript('catalog.mjs') + '\nwindow.catalogTest = {state, layout, render, readFilter, toggleFilter};');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(w.catalogTest.state.datasets.length, datasets.length);
  return dom;
}
const row = (name, key, value) => ({name, location: name + '.jsonl', kind: 'local', [key]: value});
const plain = value => JSON.parse(JSON.stringify(value));

test('custom field tags round-trip keys and scalar values and toggle the same rows', async () => {
  const cases = [['role', 'test'], ['review status', 'held out'], ['quote"key', 'said "yes"'],
    ['path\\key', 'C:\\logs\\one'], ['key:part', 'x:y'], [' leading ', '  padded  '], ['空 白', 'café 🐦'],
    ['line\nkey', 'line\nvalue\t'], ['controls', 'nul\u0000and\r\nnewline'], ['', false], ['number', 0]];
  const datasets = cases.map(([key, value], i) => row('case-' + i, key, value));
  datasets.push(row('other', 'role', 'other'));
  const dom = await catalog(datasets);
  try {
    const w = dom.window, api = w.catalogTest, input = w.document.getElementById('filter');
    const names = () => [...w.document.querySelectorAll('#rows tr[data-name]')].map(row => row.dataset.name);
    for (const [i, [key, value]] of cases.entries()) {
      input.value = '';
      api.layout.columns = ['field:' + key];
      api.render();
      api.toggleFilter(key, String(value));
      assert.deepEqual(plain(api.readFilter().terms), [[key, String(value)]], 'serialized ' + key);
      assert.equal(api.readFilter().text, '');
      assert.deepEqual(names(), ['case-' + i]);
      if (i === 0) assert.equal(input.value, 'role:test');
      api.toggleFilter(key, String(value));
      assert.equal(input.value, '');
      assert.equal(names().length, datasets.length);
      // Use the actual delegated click handler, including the DOM attribute round trip.
      w.document.querySelector('#dataset-case-' + i + ' .tag').click();
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.deepEqual(plain(api.readFilter().terms), [[key, String(value)]], 'clicked ' + key);
      assert.deepEqual(names(), ['case-' + i]);
      w.document.querySelector('#dataset-case-' + i + ' .tag').click();
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.equal(input.value, '');
    }
  } finally { dom.window.close(); }
});

test('typed terms keep legacy syntax and leave unknown or malformed terms as text', async () => {
  const dom = await catalog([row('one', 'role', 'held out'), row('two', 'review status', 'said "yes"')]);
  try {
    const w = dom.window, api = w.catalogTest, input = w.document.getElementById('filter');
    input.value = 'role:"held out" "review status":"said \\"yes\\"" free https://example.test/x unknown:value';
    api.render();
    assert.deepEqual(plain(api.readFilter().terms), [['role', 'held out'], ['review status', 'said "yes"']]);
    assert.match(api.readFilter().text, /free https:\/\/example.test\/x unknown:value/);
    for (const text of ['role:"unterminated', 'role:"bad\\q"', '"missing key":"value"']) {
      input.value = text;
      api.render();
      assert.deepEqual(plain(api.readFilter().terms), []);
      assert.equal(api.readFilter().text, text);
    }
  } finally { dom.window.close(); }
});

test('exact field case wins for typed and clicked filters before case-insensitive fallback', async () => {
  const datasets = [{name: 'upper', location: 'upper.jsonl', kind: 'local', Role: 'owner', role: 'guest'},
    {name: 'lower', location: 'lower.jsonl', kind: 'local', Role: 'guest', role: 'owner'},
    row('single', 'Review Status', 'held out')];
  const dom = await catalog(datasets);
  try {
    const w = dom.window, api = w.catalogTest, input = w.document.getElementById('filter');
    const names = () => [...w.document.querySelectorAll('#rows tr[data-name]')].map(row => row.dataset.name);
    for (const [text, field, value, expected] of [['role:owner', 'role', 'owner', 'lower'],
      ['Role:owner', 'Role', 'owner', 'upper'], ['ROLE:owner', 'Role', 'owner', 'upper'],
      ['"role":"guest"', 'role', 'guest', 'upper'], ['"review status":"held out"', 'Review Status', 'held out', 'single'],
      ['Role:owner role:guest', 'Role', 'owner', 'upper']]) {
      input.value = text;
      api.render();
      assert.deepEqual(plain(api.readFilter().terms)[0], [field, value], text);
      assert.deepEqual(names(), [expected], text);
    }
    for (const field of ['role', 'Role']) {
      input.value = '';
      api.layout.columns = ['field:' + field];
      api.render();
      w.document.querySelector('#dataset-upper .tag').click();
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.deepEqual(plain(api.readFilter().terms), [[field, datasets[0][field]]]);
      assert.deepEqual(names(), ['upper']);
      w.document.querySelector('#dataset-upper .tag').click();
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.equal(input.value, '');
    }
  } finally { dom.window.close(); }
});

test('the Filters menu lists each added field’s values, and a click on one filters by it', async () => {
  const datasets = [{name: 'a', location: 'a.jsonl', kind: 'local', role: 'test', family: 'Gloom'},
    {name: 'b', location: 'b.jsonl', kind: 'local', role: 'validation', family: 'Gloom'},
    {name: 'c', location: 'c.jsonl', kind: 'local', role: ['test', 'Validation'], family: 'STRIDE v2'},
    {name: 'd', location: 'd.jsonl', kind: 'local', role: 'not used', family: 'STRIDE v2'},
    {name: 'e', location: 'e.jsonl', kind: 'local'}];
  const dom = await catalog(datasets);
  try {
    const w = dom.window, api = w.catalogTest, input = w.document.getElementById('filter');
    const names = () => [...w.document.querySelectorAll('#rows tr[data-name]')].map(row => row.dataset.name);
    const facet = field => [...w.document.querySelectorAll('#facets .facet')].find(row => row.getAttribute('aria-label') === field);
    const tags = field => Object.fromEntries([...facet(field).querySelectorAll('.tag')].map(tag => [tag.firstChild.textContent, +tag.querySelector('.n').textContent]));
    const tag = (field, value) => [...facet(field).querySelectorAll('.tag')].find(found => found.firstChild.textContent === value);
    const click = async (field, value) => { tag(field, value).click(); await new Promise(resolve => setTimeout(resolve, 0)); };
    // No column for either field is shown, and the values are still there to click. Case alone does not split a value.
    assert.deepEqual(plain(api.layout.columns.filter(id => id.startsWith('field:'))), []);
    assert.deepEqual(tags('role'), {'not used': 1, test: 2, validation: 2});
    assert.deepEqual(tags('family'), {Gloom: 2, 'STRIDE v2': 2});

    const menu = w.document.getElementById('filter-menu'), summary = menu.querySelector('summary');
    assert.equal(menu.open, false);
    summary.click();
    await click('role', 'test');
    assert.equal(menu.open, true);
    assert.equal(summary.textContent, 'Filters (1)');
    tag('role', 'test').dispatchEvent(new w.KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
    assert.equal(menu.open, false);
    assert.equal(w.document.activeElement, summary);
    summary.click();
    assert.equal(input.value, 'role:test');
    assert.deepEqual(names(), ['a', 'c']);
    assert.equal(tag('role', 'test').getAttribute('aria-pressed'), 'true');
    // A field's own counts ignore its own terms, so they say what another click would add; other fields are narrowed.
    assert.deepEqual(tags('role'), {'not used': 1, test: 2, validation: 2});
    assert.deepEqual(tags('family'), {Gloom: 1, 'STRIDE v2': 1});

    // A second value of the same field widens the list, and a value of another field narrows it.
    await click('role', 'validation');
    assert.deepEqual(names(), ['a', 'b', 'c']);
    await click('family', 'Gloom');
    assert.equal(input.value, 'role:test role:validation family:Gloom');
    assert.deepEqual(names(), ['a', 'b']);
    assert.deepEqual(tags('role'), {'not used': 0, test: 1, validation: 1});
    assert.ok(tag('role', 'not used').classList.contains('none'));

    // Text narrows the counts too, and a click on a tag that is on takes its term away.
    input.value += ' b.jsonl';
    api.render();
    assert.deepEqual(names(), ['b']);
    assert.deepEqual(tags('family'), {Gloom: 1, 'STRIDE v2': 0});
    await click('family', 'Gloom');
    await click('role', 'test');
    await click('role', 'validation');
    assert.equal(input.value, 'b.jsonl');
  } finally { dom.window.close(); }
});

test('a field with too many values to list has no row above the table and still filters', async () => {
  const datasets = Array.from({length: 21}, (_, i) => ({name: 'n' + i, location: i + '.jsonl', kind: 'local', owner: 'person ' + i, role: i % 2 ? 'test' : 'train'}));
  const dom = await catalog(datasets);
  try {
    const w = dom.window, api = w.catalogTest, input = w.document.getElementById('filter');
    assert.deepEqual([...w.document.querySelectorAll('#facets .facet')].map(row => row.getAttribute('aria-label')), ['role']);
    input.value = 'owner:"person 3"';
    api.render();
    assert.deepEqual([...w.document.querySelectorAll('#rows tr[data-name]')].map(row => row.dataset.name), ['n3']);
  } finally { dom.window.close(); }
});
