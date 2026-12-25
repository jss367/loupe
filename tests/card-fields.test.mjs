// Where a dataset card says its fields came from, the catalog's summary of the datasets shown, and what the
// catalog's field_definitions say a value means. Synthetic data only; the page test uses jsdom, not a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import {pageScript} from './page-script.mjs';
import {NO_SOURCE, SOURCES, axisDetails, axisTip, cardAxis, countText, markedField, sourceCounts, sourceOf} from '../web/card-fields.mjs';
import {catalogSummary, definitionKey, headingOf} from '../web/catalog-model.mjs';

const AXES = [
  {name: 'domain', source: 'metadata', field: 'setting'},
  {name: 'task_type', source: 'metadata', field: 'metadata.task.category', map: 'maps/task-types.yaml'},
  {name: 'theme', source: 'classifier', classifier: 'Model X, categories/themes.yaml', run: 'run-1'},
  {name: 'length', source: 'computed', how: 'Characters over four, in six buckets.', other: [['buckets', '[1, 2]']]},
  {name: 'reviewed', source: 'manual'},
  {name: 'outcome', doubt: 'Reviewers agreed on most rows.'},
];
const card = {id: 'synthetic-study', file: 'study.yaml', sha256: 'a'.repeat(64), axes: AXES};

test('a field the card describes has the mark of its source, and its details in the card format’s order', () => {
  assert.deepEqual(Object.values(SOURCES).map(source => source.mark), ['●', 'Σ', '◐', '✎']);
  assert.equal(sourceOf(cardAxis(card, 'theme')), SOURCES.classifier);
  assert.match(SOURCES.classifier.about, /not a dataset label/);
  // A field that gives only a doubt, as cards written before sources did, has no source.
  assert.equal(sourceOf(cardAxis(card, 'outcome')), NO_SOURCE);
  assert.equal(cardAxis(card, 'missing'), null);
  assert.equal(cardAxis(null, 'domain'), null);
  assert.deepEqual(axisDetails(cardAxis(card, 'task_type')), [['Field', 'metadata.task.category'], ['Map', 'maps/task-types.yaml']]);
  // Keys the format does not know follow the known ones, as written.
  assert.deepEqual(axisDetails(cardAxis(card, 'length')), [['How', 'Characters over four, in six buckets.'], ['buckets', '[1, 2]']]);
  assert.equal(axisTip(cardAxis(card, 'theme')),
    'theme · Estimated by a classifier, not a dataset label\nClassifier: Model X, categories/themes.yaml\nRun: run-1');
});

test('fields are counted by source, and the count leaves out sources with none', () => {
  assert.deepEqual(sourceCounts(AXES), {metadata: 2, computed: 1, classifier: 1, manual: 1});
  assert.equal(countText(sourceCounts(AXES)), '● 2 Σ 1 ◐ 1 ✎ 1');
  assert.equal(countText(sourceCounts(AXES.slice(0, 2))), '● 2');
  assert.equal(countText(sourceCounts([{name: 'x', source: 'elsewhere'}])), '');
});

test('a record field in a list is marked only when the open dataset’s card describes it', () => {
  assert.deepEqual(markedField(card, 'theme', 'theme'), {text: '◐ theme', tip: axisTip(AXES[2])});
  // The card describes this field without a source, so it gets the card's details and no mark.
  assert.deepEqual(markedField(card, 'outcome', 'outcome'), {text: 'outcome', tip: axisTip(AXES[5])});
  assert.deepEqual(markedField(card, 'split', 'Split'), {text: 'Split', tip: ''});
  assert.deepEqual(markedField(undefined, 'theme', 'theme'), {text: 'theme', tip: ''});
});

const counted = (examples, labels, extra = {}) => ({kind: 'local', revision: 'v1', stats: {revision: 'v1', examples, labels, ...extra}});
test('the summary adds up the datasets shown, counting a card once however many datasets name it', () => {
  const datasets = [
    {name: 'a', ...counted(100, {safe: 75, unsafe: 25}, {positive_label: 'unsafe'}), card: 'cards/study.yaml', card_info: card},
    // The same card under another spelling of its path counts once too.
    {name: 'b', ...counted(300, {safe: 150, unsafe: 150}, {positive_label: 'unsafe'}), card: './cards/study.yaml', card_info: card},
    // Counted at another version: its examples count, but it is not counted at its pin.
    {name: 'c', kind: 'local', revision: 'v2', stats: {revision: 'v1', examples: 50, labels: {x: 50}}, card: 'cards/other.yaml',
      card_info: {id: 'other', file: 'other.yaml', axes: [{name: 'theme', source: 'classifier'}]}},
    {name: 'd', kind: 'local', revision: 'v1', card: 'cards/broken.yaml', card_info: {error: 'The card for d is missing'}},
    {name: 'e', kind: 'link', location: 'https://example.com/e'},
  ];
  const summary = catalogSummary(datasets);
  assert.equal(summary.datasets, 5);
  assert.equal(summary.examples, 450);
  assert.equal(summary.withStats, 3);
  assert.equal(summary.counted, 2);
  assert.equal(summary.countable, 4);
  // Only the datasets that declared a positive label when they were counted add to its share.
  assert.deepEqual(summary.positive, {n: 175, of: 400, datasets: 2, labels: ['unsafe']});
  assert.equal(summary.cards, 2);
  assert.deepEqual(sourceCounts(summary.axes), {metadata: 2, computed: 1, classifier: 2, manual: 1});
  const empty = catalogSummary([]);
  assert.deepEqual([empty.datasets, empty.examples, empty.positive, empty.cards], [0, 0, null, 0]);
});

const ROLE = {title: 'Default split', description: 'Every dataset is tagged with its part.', values: {
  training: {what: 'Pairs from our own pipelines.', used_for: 'Anything that learns from the transcripts.'},
  test: 'Whole external datasets.',
  validation: {used_for: 'Choosing settings.'},
}};
test('field definitions match exact spellings first and then ignore case', () => {
  assert.equal(headingOf('used_for'), 'Used for');
  assert.equal(definitionKey(ROLE, 'training'), 'training');
  assert.equal(definitionKey(ROLE, 'TEST'), 'test');
  assert.equal(definitionKey({values: {test: 'a', TEST: 'b'}}, 'TEST'), 'TEST');
  assert.equal(definitionKey(ROLE, 'held out'), undefined);
  assert.equal(definitionKey(ROLE, null), undefined);
  assert.equal(definitionKey({}, 'constructor'), undefined);
});

test('the catalog page sums up the datasets the filter keeps and lists a card’s fields on a dataset’s page', async () => {
  const datasets = [
    {name: 'alpha', location: 'alpha.jsonl', role: 'training', ...counted(100, {safe: 75, unsafe: 25}, {positive_label: 'unsafe'}),
      card: 'cards/study.yaml', card_info: card},
    {name: 'beta', location: 'beta.jsonl', role: 'test', ...counted(300, {safe: 300})},
  ];
  const html = readFileSync(new URL('../web/catalog.html', import.meta.url), 'utf8');
  const dom = new JSDOM(html, {url: 'https://synthetic.test/catalog', runScripts: 'outside-only', pretendToBeVisual: true});
  try {
    const w = dom.window;
    w.logEvent = () => {};
    w.ResizeObserver = class { observe() {} disconnect() {} };
    w.CSS = {escape: value => Array.from(String(value), c => /[\w-]/.test(c) ? c : '\\' + c.codePointAt(0).toString(16) + ' ').join(''), supports: () => true};
    w.fetch = async () => ({ok: true, json: async () => ({project: 'synthetic', path: '/synthetic/catalog.yaml', version: 'v1', changed: 1,
      projects: [{project: 'synthetic', path: '/synthetic/catalog.yaml'}], datasets, field_definitions: {role: ROLE}})});
    w.eval(pageScript('catalog.mjs') + '\nwindow.catalogTest = {state, render, showDataset, layout};');
    await new Promise(resolve => setTimeout(resolve, 0));
    const {document} = w, tiles = () => [...document.querySelectorAll('#summary .sum-tile')].map(tile => tile.textContent);
    assert.deepEqual(tiles(), ['Datasets2', 'Examples400in 2 counted datasets', 'Positive label25%unsafe in 1 dataset that declares one',
      'Counted2 of 2at their pinned version', 'Card fields● 2 metadata Σ 1 computed ◐ 1 classifier ✎ 1 manualin 1 card; ◐ are estimates']);
    assert.equal(document.querySelector('#summary .src.classifier').title, 'Estimates from a classifier, not dataset labels');
    // Each defined field shows once, even when it has its own column.
    assert.equal(document.querySelector('#dataset-alpha .dataset-field .tag').textContent, 'training');
    w.catalogTest.layout.columns = ['field:role'];
    w.catalogTest.render();
    assert.equal(document.querySelector('#dataset-alpha .dataset-field'), null);
    assert.equal(document.querySelector('#dataset-alpha td[data-label="role"] .tag').textContent, 'training');
    w.catalogTest.layout.columns = [];
    assert.equal(document.querySelector('#toggle-guide').textContent.trim(), 'Default split');
    assert.equal(document.querySelector('.definition h3').textContent, 'Default split role');
    assert.deepEqual([...document.querySelectorAll('.guide-value strong')].map(el => el.textContent), ['What', 'Used for', 'Used for']);
    assert.equal(document.querySelectorAll('.guide-value').length, 3);
    // The filter narrows the summary.
    document.getElementById('filter').value = 'beta';
    w.catalogTest.render();
    assert.deepEqual(tiles().slice(0, 2), ['Datasets1of 2 in the catalog', 'Examples300in 1 counted dataset']);
    assert.equal(tiles().length, 3);
    document.getElementById('filter').value = '';
    // Grouping follows the definition order, with the explanation below the sticky heading.
    document.getElementById('group').value = 'field:role';
    document.getElementById('group').dispatchEvent(new w.Event('change'));
    assert.equal(document.querySelector('#dataset-alpha .dataset-field'), null);
    assert.deepEqual([...document.querySelectorAll('#rows tr.group b')].map(el => el.textContent), ['training', 'test']);
    assert.deepEqual([...document.querySelectorAll('#rows .meaning p')].map(line => line.textContent),
      ['What Pairs from our own pipelines.', 'Used for Anything that learns from the transcripts.', 'Whole external datasets.']);
    // The optional column, hidden at first, counts the card's fields by source.
    assert.equal(document.querySelector('th[data-column="card_fields"]'), null);
    w.catalogTest.layout.columns = ['card_fields'];
    w.catalogTest.render();
    assert.equal(document.querySelector('#dataset-alpha td[data-label="Card fields"] .source-counts').textContent, '● 2 metadata Σ 1 computed ◐ 1 classifier ✎ 1 manual');
    assert.equal(document.querySelector('#dataset-beta td[data-label="Card fields"]').textContent, '—');
    w.catalogTest.showDataset('alpha');
    const lines = [...document.querySelectorAll('.card-axes .axis')];
    assert.deepEqual(lines.map(line => line.dataset.axis), AXES.map(axis => axis.name));
    assert.ok(lines[2].classList.contains('estimate'));
    assert.match(lines[2].textContent, /Estimated by a classifier, not a dataset label.*Classifier.*Model X/);
    assert.match(lines[3].textContent, /buckets\[1, 2\]/);
    assert.match(document.querySelector('.card-axes .source-key').textContent, /● metadata.*Σ computed.*◐ classifier estimate.*✎ manual.*○ no source/);
    assert.match(document.querySelector('.card-axes .note').textContent, /not dataset labels/);
  } finally { dom.window.close(); }
});
