// The catalog page's pure logic, on synthetic catalog entries. No DOM, browser, or server.
import assert from 'node:assert/strict';
import test from 'node:test';
import {bucketEdges, checkStatus, combine, countable, countedRows, chartable, datasetFilter, difference, facetValues, fieldsOf, labelShares,
  logAxis, nameFrom, nextSort, parseFilter, readHistogram, readLayout, shortRevision, size, sortRows, staleness, toggleTerm, twinIndex} from '../web/catalog-model.mjs';

const plain = value => JSON.parse(JSON.stringify(value));

test('sizes and revisions read as short text', () => {
  assert.equal(size(null), '');
  assert.equal(size(999), '999 B');
  assert.equal(size(1500), '1.5 KB');
  assert.equal(size(250_000_000), '250 MB');
  assert.equal(size(5e15), '5000 TB');
  assert.equal(shortRevision('sha256:' + 'a'.repeat(64)), 'sha256:' + 'a'.repeat(12));
  assert.equal(shortRevision('0123456789abcdef'), '0123456789ab');
  assert.equal(shortRevision(null), '');
});

test('the filter box splits known field terms from the text to find', () => {
  const fields = ['role', 'Review Status'];
  assert.deepEqual(plain(parseFilter('role:test free text', fields)), {fields, terms: [['role', 'test']], text: 'free text'});
  // Quoted keys and values may hold spaces and escapes; a key matches a field without regard to case.
  assert.deepEqual(plain(parseFilter('"review status":"held \\"out\\""', fields).terms), [['Review Status', 'held "out"']]);
  // A term for a field the catalog lacks, or one that is not valid JSON, stays text.
  for (const text of ['https://example.test/x', 'owner:someone', 'role:"unterminated', '"missing key":"value"'])
    assert.deepEqual(plain(parseFilter(text, fields)), {fields, terms: [], text});
});

test('a click on a value adds its term, and a second click takes it away', () => {
  const fields = ['role', 'review status'];
  const added = toggleTerm(parseFilter('notes', fields), ['review status', 'held out']);
  assert.equal(added, 'notes "review status":"held out"');
  assert.equal(toggleTerm(parseFilter(added, fields), ['review status', 'HELD OUT']), 'notes');
  assert.equal(toggleTerm(parseFilter('', fields), ['role', 'test']), 'role:test');
});

test('terms for one field widen and terms for different fields narrow, and text searches every value', () => {
  const datasets = [{name: 'a', location: 'a.jsonl', role: 'test', family: 'alpha'},
    {name: 'b', location: 'b.jsonl', role: 'validation', family: 'alpha'},
    {name: 'c', location: 'c.jsonl', role: ['test', 'train'], family: 'beta', notes: 'Synthetic NOTE'},
    {name: 'd', location: 'd.jsonl'}];
  const fields = fieldsOf(datasets);
  assert.deepEqual(fields, ['role', 'family']);
  const kept = text => {
    const passes = datasetFilter(parseFilter(text, fields));
    return datasets.filter(entry => passes(entry)).map(entry => entry.name);
  };
  assert.deepEqual(kept('role:test role:validation'), ['a', 'b', 'c']);
  assert.deepEqual(kept('role:test family:alpha'), ['a']);
  assert.deepEqual(kept('note'), ['c']);
  assert.deepEqual(kept('d.jsonl'), ['d']);
  assert.deepEqual(kept('train'), ['c']);
  // A field's own counts leave out its own terms.
  const passes = datasetFilter(parseFilter('role:test family:alpha', fields));
  assert.deepEqual(plain(facetValues(datasets, 'role', passes)), [{label: 'test', count: 1}, {label: 'train', count: 0}, {label: 'validation', count: 1}]);
  assert.deepEqual(plain(facetValues(datasets, 'family', passes)), [{label: 'alpha', count: 1}, {label: 'beta', count: 1}]);
});

test('rows sort by a column with blanks last, and a header cycles through ascending, descending, and off', () => {
  const column = {sort: entry => entry.value};
  const rows = [{value: 'b10'}, {value: null}, {value: 'b9'}, {value: ''}, {value: 'a'}];
  assert.deepEqual(sortRows(rows, column, false).map(row => row.value), ['a', 'b9', 'b10', null, '']);
  assert.deepEqual(sortRows(rows, column, true).map(row => row.value), ['b10', 'b9', 'a', null, '']);
  assert.deepEqual(nextSort(null, 'size'), {column: 'size', descending: false});
  assert.deepEqual(nextSort({column: 'size', descending: false}, 'size'), {column: 'size', descending: true});
  assert.equal(nextSort({column: 'size', descending: true}, 'size'), null);
  assert.deepEqual(nextSort({column: 'name', descending: true}, 'size'), {column: 'size', descending: false});
});

test('a remembered layout keeps only its well-formed parts', () => {
  assert.deepEqual(readLayout(null), {});
  assert.deepEqual(readLayout({columns: ['a', 'b', 'a'], widths: {a: 120, b: 10, c: 'wide', d: 3000}, sort: {column: 'a', descending: 1}, group: 'kind'}),
    {columns: ['a', 'b'], widths: {a: 120}, sort: {column: 'a', descending: true}, group: 'kind'});
  assert.deepEqual(readLayout({columns: ['a', 2], sort: {column: 3}, group: null}), {});
});

test('a pair of labels puts the positive one last, whatever the order counted', () => {
  const names = stats => labelShares(stats).map(part => part.name);
  // The second label in sorted order is positive unless the dataset declared one.
  assert.deepEqual(names({labels: {1: 3, 0: 1}}), ['0', '1']);
  assert.deepEqual(names({labels: {scheming: 1, benign: 3}}), ['benign', 'scheming']);
  assert.deepEqual(names({labels: {0: 1, 1: 3}, positive_label: '0'}), ['1', '0']);
  assert.deepEqual(names({labels: {pass: 1, fail: 3}, positive_label: 'fail'}), ['pass', 'fail']);
  assert.deepEqual(names({labels: {pass: 1, fail: 3}, positive_label: 'missing'}), ['fail', 'pass']);
  const shares = labelShares({labels: {yes: 1, no: 2, unlabeled: 1}});
  assert.deepEqual(shares.map(part => [part.name, part.share]), [['no', 50], ['yes', 25], ['unlabeled', 25]]);
  assert.equal(labelShares({labels: {unlabeled: 4}}), null);
  // A lone label is accented only when it was declared positive.
  assert.equal(labelShares({labels: {scheming: 4}, positive_label: 'scheming'})[0].color, 'var(--accent)');
  assert.notEqual(labelShares({labels: {scheming: 4}})[0].color, 'var(--accent)');
  // More than two labels take a color each.
  assert.deepEqual(labelShares({labels: {a: 1, b: 1, c: 1}}).map(part => part.color), ['#2a78d6', '#eb6834', '#1baf7a']);
});

test('histograms must line up with the shared buckets, and combined stats weight means by examples', () => {
  assert.deepEqual(bucketEdges(10), [0, 1, 2, 3, 4, 6, 8, 12]);
  assert.deepEqual(plain([...readHistogram({histogram: {edges: [2, 3, 4], counts: [1, 2]}}).counts]), [[2, 1], [3, 2]]);
  assert.equal(readHistogram({histogram: {edges: [2, 5], counts: [1]}}), null);
  assert.equal(readHistogram({histogram: {edges: [0, 1], counts: [-1]}}), null);
  assert.equal(readHistogram(null), null);
  const one = {examples: 1, labels: {a: 1}, splits: {train: 1}, tool_calls: 2,
    messages: {mean: 2, total: 2, histogram: {edges: [2, 3], counts: [1]}}};
  const three = {examples: 3, labels: {a: 1, b: 2}, splits: {test: 3}, tool_calls: null,
    messages: {mean: 6, total: 18, histogram: {edges: [4, 6, 8], counts: [1, 2]}}};
  const both = combine([one, three]);
  assert.equal(both.examples, 4);
  assert.deepEqual(both.labels, {a: 2, b: 2});
  assert.deepEqual(both.splits, {train: 1, test: 3});
  assert.equal(both.messages.mean, 5);
  assert.equal(both.messages.total, 20);
  assert.equal(both.messages.histogram.total, 4);
  assert.equal(both.tool_calls, null);
  assert.equal(both.tokens, null);
  assert.equal(difference(110, 100, 'parent'), '+10 (+10%) vs parent');
  assert.equal(difference(100, 100, 'parent'), 'same as parent');
  assert.equal(difference(100, null, 'parent'), '');
});

test('a dataset counted at its pin with every histogram is complete and is not counted again', () => {
  const histogram = {edges: [0, 1], counts: [3]};
  const stats = {revision: 'v1', examples: 3, messages: {mean: 0, histogram}, tool_calls_per_conversation: {mean: 0, histogram}};
  assert.ok(chartable({name: 'x', revision: 'v1', stats}));
  assert.ok(!countable({name: 'x', revision: 'v1', stats}));
  assert.ok(countable({name: 'x', revision: 'v2', stats}));
  assert.ok(countable({name: 'x', revision: 'v1', stats: {...stats, tokens: {mean: 1}}}));
  assert.ok(!countable({name: 'x', kind: 'link', revision: 'v1'}));
  // The server says when the added fields table or its spec no longer match the stats.
  assert.ok(!countable({name: 'x', revision: 'v1', stats, stats_fields_match: true}));
  assert.ok(countable({name: 'x', revision: 'v1', stats, stats_fields_match: false}));
  assert.ok(!chartable({name: 'x', revision: 'v1', stats, stats_fields_match: false}));
  // And when the card's named splits or their map files changed after the count checked them.
  assert.ok(!countable({name: 'x', revision: 'v1', stats, stats_named_splits_match: true}));
  assert.ok(countable({name: 'x', revision: 'v1', stats, stats_named_splits_match: false}));
  assert.ok(countedRows({name: 'x', revision: 'v1', stats, stats_named_splits_match: false}));
  assert.equal(staleness({name: 'x', revision: 'v1', stats, stats_named_splits_match: false})[0], 'with other named splits');
});

test('datasets with every count alike are twins, and a count without tokens has none', () => {
  const stats = {revision: 'v1', examples: 2, messages: {mean: 1}, tokens: {mean: 4}, labels: {b: 1, a: 1}};
  const twins = twinIndex([{name: 'one', stats}, {name: 'two', stats: {...stats, labels: {a: 1, b: 1}}},
    {name: 'three', stats: {...stats, examples: 3}}, {name: 'four', stats: {...stats, tokens: null}}, {name: 'five', kind: 'link', stats}]);
  assert.deepEqual([...twins.values()], [['one', 'two'], ['three']]);
});

test('an update check reports the newest observation of the pinned location', () => {
  const entry = {name: 'x', kind: 'hf', location: 'hf://datasets/org/x', revision: 'a'.repeat(40)};
  const at = (checked, latest) => ({location: entry.location, revision: entry.revision, checked, pinned: entry.revision, latest});
  assert.equal(checkStatus({...entry, kind: 'link'}).text, 'Listed as a link');
  assert.equal(checkStatus(entry, undefined, null).text, 'Updates not checked');
  assert.equal(checkStatus(entry, {checking: true}, null).text, 'Checking for updates…');
  assert.deepEqual(checkStatus(entry, {error: 'offline'}, null), {kind: 'error', text: 'Update check failed', note: 'offline'});
  assert.equal(checkStatus(entry, undefined, at('2026-01-02T00:00:00Z', entry.revision)).kind, 'ok');
  // The file's check is newer than this browser's, so its newer version counts.
  const found = checkStatus({...entry, check: at('2026-01-03T00:00:00Z', 'b'.repeat(40))}, undefined, at('2026-01-02T00:00:00Z', entry.revision));
  assert.deepEqual(found, {kind: 'drift', pin: true, text: 'Newer version available', checked: '2026-01-03T00:00:00Z', note: 'main is now at bbbbbbbbbbbb'});
  // A check of another pin says nothing about this one.
  assert.equal(checkStatus({...entry, revision: 'c'.repeat(40)}, undefined, at('2026-01-02T00:00:00Z', entry.revision)).text, 'Updates not checked');
  assert.equal(checkStatus({...entry, revision: null}, undefined, {...at('2026-01-02T00:00:00Z', 'x'), revision: null}).text, 'No version pinned');
});

test('a default name comes from the end of a location or a Hugging Face dataset name', () => {
  assert.equal(nameFrom('hf://datasets/org/name@rev'), 'name');
  assert.equal(nameFrom('https://huggingface.co/datasets/org/name%40rev/tree/main'), 'name');
  assert.equal(nameFrom('/data/runs/synthetic.jsonl?x=1'), 'synthetic.jsonl');
  assert.equal(nameFrom('C:\\data\\set\\'), 'set');
  assert.equal(nameFrom(''), '');
});

test('a log axis places values between the least and the most', () => {
  const at = logAxis([1, 7]);
  assert.equal(at(1), '0.0');
  assert.equal(at(7), '100.0');
  assert.equal(at(3), '50.0');
  assert.equal(logAxis([5])(5), '50.0');
  assert.equal(logAxis([5], true)(5), '100.0');
  assert.equal(logAxis([])(5), '0.0');
});

test('only fields Loupe does not document or add get their own columns', () => {
  const entry = {name: 'a', location: 'a.jsonl', kind: 'local', card: 'cards/a.yaml', columns: {prompt: 'question'}, inspect_manifest: {file: 'm.json'},
    card_info: {axes: []}, named_splits: 2, stats_named_splits_match: true, role: 'test', family: 'synthetic'};
  assert.deepEqual(fieldsOf([entry]), ['role', 'family']);
});
