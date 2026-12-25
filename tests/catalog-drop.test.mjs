// Synthetic catalog DOM; no browser process, HTTP server, or live data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import {pageScript} from './page-script.mjs';

test('drop rules show beside the counts they narrowed and mark other counts stale', async () => {
  const spread = {min: 2, max: 2, mean: 2, histogram: {edges: [2, 3], counts: [4]}};
  const rules = [{category: 'honest_summarized'}, {ground_truth: 1, side_task_success: [false, null]}];
  const stats = {revision: 'v1', examples: 4, labels: {0: 2, 1: 2}, splits: {all: 4}, messages: spread, tool_calls: 0,
    tool_calls_per_conversation: {min: 0, max: 0, mean: 0, histogram: {edges: [0, 1], counts: [4]}}};
  const entry = (name, drop, counted, matches = true) => ({name, location: name + '.jsonl', kind: 'local', revision: 'v1',
    ...(drop ? {drop} : {}), stats: {...stats, ...counted}, stats_drop_matches: matches});
  const datasets = [entry('fresh', rules, {drop: rules, dropped: 3}),
    // A rule's fields in another order are the same rules.
    entry('reordered', [rules[0], {side_task_success: [false, null], ground_truth: 1}], {drop: rules, dropped: 3}),
    entry('rules-changed', [rules[0]], {drop: rules, dropped: 3}, false), entry('rules-added', rules, {}, false),
    entry('rules-removed', null, {drop: rules, dropped: 3}, false), entry('plain', null, {})];
  const html = readFileSync(new URL('../web/catalog.html', import.meta.url), 'utf8');
  const dom = new JSDOM(html, {url: 'https://synthetic.test/catalog', runScripts: 'outside-only', pretendToBeVisual: true});
  try {
    const w = dom.window;
    w.logEvent = () => {};
    w.ResizeObserver = class { observe() {} disconnect() {} };
    w.CSS = {escape: value => Array.from(String(value), c => /[\w-]/.test(c) ? c : '\\' + c.codePointAt(0).toString(16) + ' ').join('')};
    w.fetch = async () => ({ok: true, json: async () => ({project: 'synthetic', path: '/synthetic/catalog.yaml',
      version: 'v1', changed: 1, projects: [{project: 'synthetic', path: '/synthetic/catalog.yaml'}], datasets})});
    w.eval(pageScript('catalog.mjs', {'catalog-model.mjs': ['counted', 'staleness', 'dropText'],
      'catalog-columns.mjs': ['dropCell', 'statsCell', 'examplesCell']}) +
      '\nwindow.catalogTest = {state, counted, staleness, dropText, dropCell, statsCell, examplesCell, allColumns};');
    await new Promise(resolve => setTimeout(resolve, 0));
    const {state, counted, staleness, dropText, dropCell, statsCell, examplesCell, allColumns} = w.catalogTest;
    const named = name => state.datasets.find(item => item.name === name);
    assert.equal(dropText(rules), 'category = honest_summarized; ground_truth = 1 and side_task_success in (false, null)');
    for (const name of ['fresh', 'reordered', 'plain']) assert.ok(counted(named(name)), name);
    for (const name of ['rules-changed', 'rules-added', 'rules-removed']) {
      assert.ok(!counted(named(name)), name);
      assert.equal(staleness(named(name))[0], 'with other drop rules');
      assert.match(statsCell(named(name)), /Counted with other drop rules/);
    }
    // The count of rows left out belongs to the rules it was counted with.
    assert.match(dropCell(named('fresh')), /<b>3<\/b>.*category = honest_summarized/);
    assert.doesNotMatch(dropCell(named('rules-changed')), /<b>/);
    assert.match(examplesCell(named('fresh')), /3 rows left out by drop rules/);
    assert.doesNotMatch(examplesCell(named('plain')), /left out/);
    // The rules have their own column, so they are not also listed as a field Loupe does not know.
    assert.deepEqual(Array.from(allColumns().filter(column => /drop/i.test(column.id)), column => column.label), ['Rows left out']);
  } finally { dom.window.close(); }
});
