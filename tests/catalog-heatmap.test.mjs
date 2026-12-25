// The catalog's "Records by two fields" heatmap, with the real catalog script in a synthetic DOM. No browser or server.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import {pageScript} from './page-script.mjs';

const measure = {min: 1, max: 3, mean: 2, histogram: {edges: [0, 1, 2, 3, 4], counts: [0, 1, 1, 1]}};
const counted = (name, examples) => ({name, location: name + '.jsonl', kind: 'local', revision: 'r1', stats: {revision: 'r1',
  examples, labels: {safe: examples}, splits: {train: examples}, messages: measure, tool_calls: 4,
  tool_calls_per_conversation: measure, counted: '2026-01-01'}});

// Compare all for two counted datasets. Each heatmap reply names its rows after the field it was asked for, so a
// test can tell which request a drawn grid answers. `server.fail` makes the next requests fail, and `server.held`,
// when it is a list, keeps replies back until each entry is called.
async function compareAll() {
  const html = readFileSync(new URL('../web/catalog.html', import.meta.url), 'utf8');
  const dom = new JSDOM(html, {url: 'https://synthetic.test/catalog?overview', runScripts: 'outside-only', pretendToBeVisual: true});
  const w = dom.window, server = {fail: false, held: null};
  w.logEvent = () => {};
  w.ResizeObserver = class { observe() {} disconnect() {} };
  w.CSS = {escape: value => String(value), supports: () => true};
  w.scrollTo = () => {};
  const datasets = [counted('alpha', 100), counted('beta', 300)];
  w.fetch = async (path, init) => {
    if (!String(path).startsWith('/api/catalog/heatmap'))
      return {ok: true, status: 200, json: async () => ({project: 'synthetic', path: '/synthetic/catalog.yaml', version: 'v1', changed: 1,
        projects: [{project: 'synthetic', path: '/synthetic/catalog.yaml'}], datasets})};
    if (server.fail) return {ok: false, status: 500, json: async () => ({error: 'Field values could not be read.'})};
    const {rows} = JSON.parse(init.body);
    const reply = {datasets: datasets.map(({name, stats}) => ({name, examples: stats.examples})), missing: [], uncounted: [],
      folded: {rows: 0, columns: 0}, fields: ['label', 'split', 'model'].map(name => ({name, datasets: 2})),
      cells: [[rows + '-one', 'c1', 7], [rows + '-two', 'c1', 3]]};
    if (server.held) await new Promise(resolve => server.held.push(resolve));
    return {ok: true, status: 200, json: async () => reply};
  };
  w.eval(pageScript('catalog.mjs'));
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  await tick();
  await tick();
  const document = w.document;
  const pick = (id, value, event = 'change') => {
    const control = document.getElementById(id);
    control.value = value;
    control.dispatchEvent(new w.Event(event));
  };
  const seen = () => ({corner: document.querySelector('#coverage-body .corner-rows')?.textContent ?? null,
    rows: [...document.querySelectorAll('#coverage-body tbody th')].map(head => head.textContent),
    error: document.querySelector('#coverage-body .note.error')?.textContent ?? null});
  return {dom, server, tick, pick, seen};
}

test('a heatmap whose request failed stays an error when the threshold or the share changes', async () => {
  const {dom, server, tick, pick, seen} = await compareAll();
  try {
    pick('heat-rows', 'model');
    await tick();
    assert.deepEqual(seen(), {corner: 'model', rows: ['model-one', 'model-two'], error: null});
    server.fail = true;
    pick('heat-rows', 'split');
    await tick();
    await tick();
    const failed = {corner: null, rows: [], error: 'Field values could not be read.'};
    assert.deepEqual(seen(), failed);
    // Neither choice asks the server again, so neither can bring back the grid for the earlier field.
    pick('heat-thin', '5', 'input');
    await tick();
    assert.deepEqual(seen(), failed);
    pick('heat-cells', 'row');
    await tick();
    assert.deepEqual(seen(), failed);
    // The note goes once a request for the chosen fields succeeds.
    server.fail = false;
    pick('heat-rows', 'split');
    await tick();
    await tick();
    assert.deepEqual(seen(), {corner: 'split', rows: ['split-one', 'split-two'], error: null});
    // Going back to a field whose reply is kept draws that reply.
    pick('heat-rows', 'model');
    await tick();
    assert.deepEqual(seen(), {corner: 'model', rows: ['model-one', 'model-two'], error: null});
  } finally { dom.window.close(); }
});

test('a heatmap waiting for its reply is not redrawn from the earlier reply under the new field names', async () => {
  const {dom, server, tick, pick, seen} = await compareAll();
  try {
    pick('heat-rows', 'model');
    await tick();
    const earlier = {corner: 'model', rows: ['model-one', 'model-two'], error: null};
    assert.deepEqual(seen(), earlier);
    server.held = [];
    pick('heat-rows', 'split');
    await tick();
    pick('heat-cells', 'row');
    pick('heat-thin', '5', 'input');
    await tick();
    // The grid on the page still names the field it counts.
    assert.deepEqual(seen(), earlier);
    server.held.forEach(release => release());
    server.held = null;
    await tick();
    await tick();
    assert.deepEqual(seen(), {corner: 'split', rows: ['split-one', 'split-two'], error: null});
  } finally { dom.window.close(); }
});
