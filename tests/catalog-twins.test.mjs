// Synthetic catalog DOM; no browser process, HTTP server, or live data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import {pageScript} from './page-script.mjs';

test('matching catalog counts include tallies and per-conversation tool-call distributions', async () => {
  const stats = {revision: 'v1', examples: 4, labels: {good: 3, bad: 1}, splits: {train: 2, test: 2},
    messages: {total: 8, mean: 2, min: 1, max: 3}, tokens: {total: 80, mean: 20, min: 10, max: 30},
    tool_calls: 4, tool_calls_per_conversation: {min: 0, max: 2, mean: 1,
      histogram: {edges: [0, 1, 2, 3], counts: [2, 0, 2]}}};
  const entry = (name, changes = {}) => ({name, location: name + '.jsonl', kind: 'local', revision: 'v1', stats: {...stats, ...changes}});
  const datasets = [entry('base'), entry('same', {labels: {bad: 1, good: 3}, splits: {test: 2, train: 2}}),
    entry('labels-changed', {labels: {good: 2, bad: 2}}), entry('splits-changed', {splits: {train: 3, test: 1}}),
    entry('unknown-labels', {labels: null}), entry('uncounted-tokens', {tokens: null}),
    entry('call-range-changed', {tool_calls_per_conversation: {min: 1, max: 1, mean: 1,
      histogram: {edges: [1, 2], counts: [4]}}}),
    entry('call-histogram-changed', {tool_calls_per_conversation: {min: 0, max: 2, mean: 1,
      histogram: {edges: [0, 1, 2, 3], counts: [1, 2, 1]}}})];
  const html = readFileSync(new URL('../web/catalog.html', import.meta.url), 'utf8');
  const dom = new JSDOM(html, {url: 'https://synthetic.test/catalog', runScripts: 'outside-only', pretendToBeVisual: true});
  try {
    const w = dom.window;
    w.logEvent = () => {};
    w.ResizeObserver = class { observe() {} disconnect() {} };
    w.CSS = {escape: value => Array.from(String(value), c => /[\w-]/.test(c) ? c : '\\' + c.codePointAt(0).toString(16) + ' ').join('')};
    w.fetch = async () => ({ok: true, json: async () => ({project: 'synthetic', path: '/synthetic/catalog.yaml',
      version: 'v1', changed: 1, projects: [{project: 'synthetic', path: '/synthetic/catalog.yaml'}], datasets})});
    w.eval(pageScript('catalog.mjs', {'catalog-columns.mjs': ['twinsOf']}) + '\nwindow.catalogTest = {state, twinsOf};');
    await new Promise(resolve => setTimeout(resolve, 0));
    const {state, twinsOf} = w.catalogTest;
    assert.equal(state.datasets.length, datasets.length);
    assert.deepEqual(Array.from(twinsOf(datasets[0])), ['same']);
    assert.deepEqual(Array.from(twinsOf(datasets[1])), ['base']);
    for (const item of datasets.slice(2)) assert.deepEqual(Array.from(twinsOf(item)), [], item.name);
    assert.match(w.document.querySelector('#dataset-base .twin').textContent, /same/);
    assert.equal(w.document.querySelectorAll('#dataset-labels-changed .twin, #dataset-splits-changed .twin, #dataset-call-range-changed .twin, #dataset-call-histogram-changed .twin').length, 0);
  } finally { dom.window.close(); }
});
