// The catalog page's Compare all picks, parent baselines, and grouping, with the real catalog script in a synthetic DOM.
// No browser or server.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import {pageScript} from './page-script.mjs';

const measure = {min: 1, max: 3, mean: 2, histogram: {edges: [0, 1, 2, 3, 4], counts: [0, 1, 1, 1]}};
const counted = (name, examples, more = {}) => ({name, location: name + '.jsonl', kind: 'local', revision: 'r1', ...more, stats: {revision: 'r1',
  examples, labels: {safe: examples}, splits: {train: examples}, messages: measure, tool_calls: 4,
  tool_calls_per_conversation: measure, counted: '2026-01-01'}});
const link = name => ({name, location: 'https://example.org/' + name, kind: 'link'});

// The catalog page at `search`, with the heatmap answering with an empty grid.
async function catalog(datasets, search = '') {
  const html = readFileSync(new URL('../web/catalog.html', import.meta.url), 'utf8');
  const dom = new JSDOM(html, {url: 'https://synthetic.test/catalog' + search, runScripts: 'outside-only', pretendToBeVisual: true});
  const w = dom.window;
  w.logEvent = () => {};
  w.ResizeObserver = class { observe() {} disconnect() {} };
  w.CSS = {escape: value => String(value), supports: () => true};
  w.scrollTo = () => {};
  w.fetch = async path => ({ok: true, status: 200, json: async () => String(path).startsWith('/api/catalog/heatmap')
    ? {datasets: [], missing: [], uncounted: [], folded: {rows: 0, columns: 0}, fields: [], cells: []}
    : {project: 'synthetic', path: '/synthetic/catalog.yaml', version: 'v1', changed: 1,
      projects: [{project: 'synthetic', path: '/synthetic/catalog.yaml'}], datasets}});
  w.eval(pageScript('catalog.mjs') + '\nwindow.catalogTest = {state, layout, render, showDataset};');
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  await tick();
  await tick();
  return {dom, w, document: w.document, tick, api: w.catalogTest};
}

const four = () => [counted('alpha', 100), counted('beta', 300), counted('gamma', 50), counted('delta', 70)];
const charted = document => Object.fromEntries([...document.querySelectorAll('input[data-show]')].filter(box => box.checked)
  .map(box => [box.dataset.show, box.nextElementSibling.style.background]));
function uncheck(page, name) {
  const box = page.document.querySelector('input[data-show="' + name + '"]');
  box.checked = false;
  box.dispatchEvent(new page.w.Event('change'));
}

test('Compare all keeps a choice of no datasets through a reload', async () => {
  const first = await catalog(four(), '?overview');
  try {
    assert.deepEqual(Object.keys(charted(first.document)), ['alpha', 'beta', 'gamma', 'delta']);
    for (const name of ['alpha', 'beta', 'gamma', 'delta']) uncheck(first, name);
    await first.tick();
    assert.deepEqual(charted(first.document), {});
    const again = await catalog(four(), first.w.location.search);
    try {
      assert.deepEqual(charted(again.document), {});
      assert.match(again.document.getElementById('detail').textContent, /Check a dataset to chart it\./);
    } finally { again.dom.window.close(); }
  } finally { first.dom.window.close(); }
});

test('Compare all keeps each dataset in its color slot through a reload after one is unchecked', async () => {
  const first = await catalog(four(), '?overview');
  try {
    uncheck(first, 'beta');
    await first.tick();
    const before = charted(first.document);
    assert.deepEqual(Object.keys(before), ['alpha', 'gamma', 'delta']);
    const again = await catalog(four(), first.w.location.search);
    try {
      assert.deepEqual(charted(again.document), before);
      // Checking beta again fills the slot it left, in the color it had.
      const box = again.document.querySelector('input[data-show="beta"]');
      box.checked = true;
      box.dispatchEvent(new again.w.Event('change'));
      await again.tick();
      assert.deepEqual(Object.keys(charted(again.document)), ['alpha', 'beta', 'gamma', 'delta']);
    } finally { again.dom.window.close(); }
  } finally { first.dom.window.close(); }
});

test('a parent listed only as a link is not a baseline to count', async () => {
  const datasets = [link('source'), counted('base', 200), counted('derived', 50, {parents: ['source']}),
    counted('mixed', 50, {parents: ['source', 'base']})];
  const page = await catalog(datasets, '?dataset=derived');
  try {
    const notes = () => [...page.document.querySelectorAll('#detail .note')].map(note => note.textContent);
    const options = () => [...page.document.querySelectorAll('#compare option')].map(option => option.textContent + (option.selected ? ' [selected]' : ''));
    assert.deepEqual(notes(), []);
    assert.deepEqual(options(), ['Nothing [selected]', 'base', 'mixed']);
    // The link parent stays in the lineage.
    assert.match(page.document.getElementById('detail').textContent, /source/);
    page.api.showDataset('mixed');
    await page.tick();
    assert.deepEqual(notes(), []);
    assert.equal(options()[0], 'Its parent, base [selected]');
    assert.match(page.document.getElementById('detail').textContent, /vs base/);
  } finally { page.dom.window.close(); }
});

test('grouping and sorting by a list field read its items joined, one group per whole list', async () => {
  const entry = (name, role) => ({name, location: name + '.jsonl', kind: 'local', ...(role === undefined ? {} : {role})});
  const page = await catalog([entry('a', ['test', 'validation']), entry('b', 'test'), entry('c'), entry('d', ['test', 'validation'])]);
  try {
    const {api, document} = page;
    api.layout.group = 'field:role';
    api.render();
    assert.deepEqual([...document.querySelectorAll('#rows tr.group b')].map(b => b.textContent), ['test', 'test, validation', 'No role']);
    assert.deepEqual([...document.querySelectorAll('#rows tr[data-name]')].map(row => row.dataset.name), ['b', 'a', 'd', 'c']);
    api.layout.group = null;
    api.layout.columns = ['field:role'];
    api.layout.sort = {column: 'field:role', descending: false};
    api.render();
    assert.deepEqual([...document.querySelectorAll('#rows tr[data-name]')].map(row => row.dataset.name), ['b', 'a', 'd', 'c']);
  } finally { page.dom.window.close(); }
});
