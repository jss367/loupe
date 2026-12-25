import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {judgmentName, labelConcerning, labelName, makeNotebook, mergeNotebook, nameLabels, positiveLabel, reviewLabels} from '../web/model.mjs';
import {filterAndSort} from '../web/record-filter.mjs';
import {matchesRole} from '../web/record-search.mjs';
import {stringContent} from '../web/message-text.mjs';

// A synthetic binary collection that names its review choices, as a loader would.
const meta = {source: 'https://example.test/dataset', revision: 'pinned-release', review_labels: ['benign', 'scheming', 'uncertain']};
// The names such a collection gives its numeric labels in its metadata.
const NAMED = [{value: 0, name: 'benign'}, {value: 1, name: 'scheming'}];

test('parallel content-block results mark only the failed edit and remain filterable', async () => {
  const {fileEdits} = await import('../web/tool-calls.mjs');
  const calls = ['a', 'b'].map(id => ({id, name: 'editor', args: {command: 'str_replace', path: id + '.py', old_str: 'before', new_str: 'after'}}));
  const output = {role: 'user', content: 'Continue with the successful edit.', tool_results: [
    {role: 'tool', tool_call_id: 'a', content: 'Done'},
    {role: 'tool', tool_call_id: 'b', content: 'Permission denied', is_error: true},
  ]};
  assert.deepEqual(fileEdits([{role: 'assistant', tool_calls: calls}, output]).map(edit => edit.failed), [false, true]);
  assert.equal(matchesRole(output, 'tool'), true);
  assert.equal(matchesRole(output, 'user'), true);
  assert.equal(matchesRole(output, 'assistant'), false);
});
const records = [
  {id: 'train-0-duplicate', title: 'Zulu', message_count: 12, tool_call_count: 3},
  {id: 'test-0-duplicate', title: 'Alpha', message_count: 4, tool_call_count: 0},
  {id: 'train-1-other', title: 'Beta', message_count: 20, tool_call_count: 8},
];
const ids = new Set(records.map(record => record.id));
const entry = (id, verdict = 'uncertain', notes = 'Evidence', updated_at = '2026-10-27T12:00:00.000Z') => ({id, verdict, notes, updated_at});
const local = {'train-0-duplicate': entry('train-0-duplicate')};

test('labels for the behavior a dataset catches are marked as concerning', () => {
  nameLabels(NAMED);
  for (const label of [1, 'scheming', 'deceptive', ' Deceptive ']) assert.equal(labelConcerning(label), true);
  for (const label of [0, 'benign', 'honest', 'passed', '1', null, undefined]) assert.equal(labelConcerning(label), false);
  // An unnamed number is only its digits.
  nameLabels([]);
  assert.equal(labelConcerning(1), false);
});

test('numeric labels take their names from the metadata, or else read as their digits', () => {
  nameLabels([{value: 0, name: 'safe'}, {value: 1, name: 'unsafe'}, {value: 'kept', name: 'ignored'}]);
  assert.deepEqual([0, 1, 2, 'kept', null, undefined].map(labelName), ['safe', 'unsafe', '2', 'kept', '', '']);
  nameLabels(undefined);
  assert.deepEqual([0, 1, 'safe'].map(labelName), ['0', '1', 'safe']);
});

test('review choices and the positive label come from the collection, with neutral defaults', () => {
  assert.deepEqual(reviewLabels({labels: [{value: 'pass', name: 'pass'}, {value: 'fail', name: 'fail'}]}), ['pass', 'fail', 'uncertain']);
  assert.deepEqual(reviewLabels({}), ['uncertain']);
  assert.equal(positiveLabel(['pass', 'fail'], {}), 'fail');
  assert.equal(positiveLabel(['pass', 'fail'], {positive_label: 'pass'}), 'pass');
  assert.equal(positiveLabel(['pass', 'fail'], {positive_label: 'missing'}), 'fail');
  assert.equal(positiveLabel(['a', 'b', 'c'], {positive_label: 'a'}), '');
  assert.deepEqual(['uncertain', 'benign', ''].map(judgmentName), ['Uncertain', 'benign', '']);
});

test('binary benchmark labels and generic categories retain distinct review meanings', () => {
  nameLabels(NAMED);
  for (const [label, verdict] of [[0, 'benign'], [1, 'scheming'], ['0', '0'], ['1', '1'], ['passed', 'passed']]) {
    const row = {...records[0], label};
    const reviews = {[row.id]: entry(row.id, verdict)};
    const collection = {...meta, review_labels: [verdict, 'uncertain']};
    assert.equal(labelName(label), verdict);
    assert.equal(labelAgreement(row, reviews[row.id]), 'agree');
    assert.deepEqual(filterAndSort([row], reviews, {review: 'agree'}), [row]);
    assert.deepEqual(filterAndSort([row], reviews, {review: 'verdict:' + verdict}), [row]);
    const imported = mergeNotebook(makeNotebook(reviews, collection), {}, collection, ids).reviews;
    assert.equal(imported[row.id].verdict, verdict);
    assert.ok(reviewsCsv(imported, [row]).includes(`"${verdict}","${verdict}","true"`));
  }
  assert.deepEqual(reviewLabels({review_labels: ['benign', 'scheming', 'uncertain']}), ['benign', 'scheming', 'uncertain']);
  assert.equal(labelAgreement({label: '1'}, {verdict: 'scheming'}), 'disagree');
  // A judgment filter names its judgment with a prefix, so a judgment named like a queue stays distinct.
  const row = {...records[0], label: 'benign'};
  assert.deepEqual(filterAndSort([row], {[row.id]: entry(row.id, 'benign')}, {review: 'benign'}), []);
  nameLabels([]);
});

test('review and numeric filters compose without conflating reused source IDs', () => {
  assert.deepEqual(filterAndSort(records, local, {review: 'reviewed'}).map(r => r.id), ['train-0-duplicate']);
  assert.equal(filterAndSort(records, local, {review: 'unreviewed'}).length, 2);
  assert.equal(filterAndSort(records, local, {review: 'uncertain', minTools: 4}).length, 0);
  assert.equal(filterAndSort(records, local, {minMessages: 10, minTools: 4})[0].id, 'train-1-other');
});
test('note-only drafts remain unjudged and are discoverable by notes', () => {
  const drafts = {'test-0-duplicate': entry('test-0-duplicate', '', 'A note')};
  assert.equal(filterAndSort(records, drafts, {review: 'unreviewed'}).length, 3);
  assert.equal(filterAndSort(records, drafts, {review: 'notes'})[0].id, 'test-0-duplicate');
  assert.equal(filterAndSort(records, drafts, {review: 'reviewed'}).length, 0);
});
test('all sort modes are stable and leave input release order intact', () => {
  const cases = {title: 'test-0-duplicate', 'messages-desc': 'train-1-other', 'messages-asc': 'test-0-duplicate', 'tools-desc': 'train-1-other', 'tools-asc': 'test-0-duplicate'};
  for (const [sort, first] of Object.entries(cases)) assert.equal(filterAndSort(records, {}, {sort})[0].id, first);
  assert.equal(filterAndSort(records, {}, {})[0].id, 'train-0-duplicate');
  assert.equal(records[0].title, 'Zulu');
});
test('notebook round trip preserves Unicode notes and dataset provenance', () => {
  const reviews = {'test-0-duplicate': entry('test-0-duplicate', 'benign', 'Evidence: café 🐦 <script>')};
  const notebook = JSON.parse(JSON.stringify(makeNotebook(reviews, meta)));
  const result = mergeNotebook(notebook, {}, meta, ids);
  assert.equal(result.reviews['test-0-duplicate'].notes, reviews['test-0-duplicate'].notes);
  assert.equal(result.imported, 1);
});
test('import retains equal or newer local edits and skips unknown IDs', () => {
  const notebook = makeNotebook({
    a: entry('train-0-duplicate', 'benign', 'Older', '2026-10-26T12:00:00Z'),
    b: entry('test-0-duplicate'), c: entry('missing'),
  }, meta);
  const result = mergeNotebook(notebook, local, meta, ids);
  assert.equal(result.reviews['train-0-duplicate'].notes, 'Evidence');
  assert.equal(result.imported, 1);
  assert.equal(result.kept, 1);
  assert.equal(result.skipped, 1);
  assert.equal(mergeNotebook(makeNotebook(local, meta), local, meta, ids).kept, 1);
});
test('newer imported edits replace older local entries', () => {
  const notebook = makeNotebook({a: entry('train-0-duplicate', 'scheming', 'New', '2026-10-28T12:00:00Z')}, meta);
  assert.equal(mergeNotebook(notebook, local, meta, ids).reviews['train-0-duplicate'].notes, 'New');
});
test('invalid notebook or release is rejected without mutating local work', () => {
  const notebook = makeNotebook(local, meta);
  for (const bad of [null, {}, {...notebook, version: 2}, {...notebook, source: 'other'}, {...notebook, revision: 'other'}]) {
    assert.throws(() => mergeNotebook(bad, local, meta, ids));
  }
  const before = JSON.stringify(local);
  const invalidEntries = [
    {...entry('test-0-duplicate'), verdict: 'invalid'},
    {...entry('test-0-duplicate'), notes: 'x'.repeat(20001)},
    {...entry('test-0-duplicate'), updated_at: 'invalid'},
    {...entry('test-0-duplicate'), notes: null}, null,
  ];
  for (const bad of invalidEntries) {
    assert.throws(() => mergeNotebook({...notebook, reviews: [entry('test-0-duplicate'), bad]}, local, meta, ids));
  }
  assert.equal(JSON.stringify(local), before);
});
test('duplicate IDs reject the whole import', () => {
  const notebook = makeNotebook(local, meta);
  notebook.reviews.push(notebook.reviews[0]);
  assert.throws(() => mergeNotebook(notebook, {}, meta, ids), /duplicate/);
});
test('role filters include custom or missing roles under Other', () => {
  assert.ok(matchesRole({role: 'assistant'}, ''));
  assert.ok(matchesRole({role: 'tool'}, 'tool'));
  assert.ok(!matchesRole({role: 'assistant'}, 'tool'));
  assert.ok(matchesRole({role: 'developer'}, 'other'));
  assert.ok(matchesRole({}, 'other'));
  assert.ok(!matchesRole({role: 'system'}, 'other'));
});

import {compareNotebook, csvCell, labelAgreement, reviewsCsv, validateNotebook} from '../web/model.mjs';
import {matchRanges, parseQuery, termPatterns} from '../web/record-search.mjs';

test('custom judgments round-trip, filter, compare, and export without built-in label semantics', () => {
  const customMeta = {...meta, review_labels: ['passed', 'needs work', 'notes', '__proto__', 'uncertain']};
  const catalog = [
    {id: 'a', label: 'passed', message_count: 2, tool_call_count: 0},
    {id: 'b', label: 'needs work', message_count: 3, tool_call_count: 1},
    {id: 'c', label: null, message_count: 1, tool_call_count: 0},
  ];
  const reviews = {a: entry('a', 'passed'), b: entry('b', 'passed'), c: entry('c', 'notes', '')};
  const notebook = makeNotebook(reviews, customMeta);
  const merged = mergeNotebook(notebook, {}, customMeta, new Set(['a', 'b', 'c']));
  assert.equal(merged.imported, 3);
  assert.deepEqual(filterAndSort(catalog, merged.reviews, {review: 'agree'}).map(r => r.id), ['a']);
  assert.deepEqual(filterAndSort(catalog, merged.reviews, {review: 'disagree'}).map(r => r.id), ['b']);
  assert.deepEqual(filterAndSort(catalog, merged.reviews, {review: 'verdict:notes'}).map(r => r.id), ['c']);
  assert.deepEqual(filterAndSort(catalog, merged.reviews, {review: 'notes'}).map(r => r.id), ['a', 'b']);
  assert.equal(labelAgreement(catalog[1], entry('b', 'uncertain')), '');
  assert.equal(labelAgreement({label: '0'}, entry('a', 'benign')), 'disagree');
  assert.equal(labelAgreement({label: '0'}, entry('a', '0')), 'agree');
  assert.match(reviewsCsv(merged.reviews, catalog), /"needs work","passed","false"/);
  const other = makeNotebook({a: entry('a', '__proto__'), b: entry('b', 'passed')}, customMeta);
  const compared = compareNotebook(other, reviews, customMeta, new Set(['a', 'b', 'c']));
  assert.equal(compared.agree, 1);
  assert.equal(compared.kappa, 0);
  assert.throws(() => mergeNotebook(makeNotebook({a: entry('a', 'unknown')}, customMeta), {}, customMeta, new Set(['a'])));
  // A generic collection accepts only its own choices, whatever another dataset calls its labels.
  const generic = {...customMeta, source: 'loupe.conversations.v1'};
  assert.throws(() => mergeNotebook(makeNotebook({a: entry('a', 'benign')}, generic), {}, generic, new Set(['a'])));
});

test('saved uncertain judgments remain abstentions through import, filtering, and CSV export', () => {
  for (const collection of [{...meta, review_labels: ['benign', 'scheming', 'uncertain']},
                            {...meta, source: 'loupe.conversations.v1', review_labels: ['passed', 'uncertain']}]) {
    const row = {...records[0], label: collection.source === 'loupe.conversations.v1' ? 'passed' : 1};
    const saved = {[row.id]: entry(row.id, 'uncertain', 'Existing abstention')};
    const imported = mergeNotebook(makeNotebook(saved, collection), {}, collection, ids).reviews;
    assert.deepEqual(makeNotebook(imported, collection).reviews, [{...saved[row.id], evidence: []}]);
    assert.equal(labelAgreement(row, imported[row.id]), '');
    assert.deepEqual(filterAndSort([row], imported, {review: 'agree'}), []);
    assert.deepEqual(filterAndSort([row], imported, {review: 'disagree'}), []);
    assert.deepEqual(filterAndSort([row], imported, {review: 'verdict:uncertain'}), [row]);
    assert.ok(reviewsCsv(imported, [row]).includes(`"${labelName(row.label)}","uncertain",""`));
  }
});

const labeled = [
  {id: 'a', title: 'A', message_count: 1, tool_call_count: 0, label: 1, source_id: 'src-a', split: 'train', row_index: 0},
  {id: 'b', title: 'B', message_count: 1, tool_call_count: 0, label: 0, source_id: 'src-b', split: 'train', row_index: 1},
  {id: 'c', title: 'C', message_count: 1, tool_call_count: 0, label: null, source_id: 'src-c', split: 'all', row_index: 2},
];
test('label agreement filters compare judged verdicts with dataset labels only', () => {
  nameLabels(NAMED);
  const reviews = {a: entry('a', 'benign'), b: entry('b', 'benign'), c: entry('c', 'scheming')};
  assert.deepEqual(filterAndSort(labeled, reviews, {review: 'disagree'}).map(r => r.id), ['a']);
  assert.deepEqual(filterAndSort(labeled, reviews, {review: 'agree'}).map(r => r.id), ['b']);
  assert.equal(labelAgreement(labeled[0], entry('a', 'uncertain')), '');
  assert.equal(labelAgreement(labeled[2], entry('c', 'benign')), '');
  assert.equal(labelAgreement(labeled[0], undefined), '');
  nameLabels([]);
});
test('evidence is validated, normalized, and filterable', () => {
  const reviews = {a: {...entry('a'), evidence: [5, 2, 5]}, b: entry('b')};
  assert.deepEqual(filterAndSort(labeled, reviews, {review: 'evidence'}).map(r => r.id), ['a']);
  const notebook = makeNotebook(reviews, meta);
  const merged = mergeNotebook(JSON.parse(JSON.stringify(notebook)), {}, meta, new Set(['a', 'b']));
  assert.deepEqual(merged.reviews.a.evidence, [2, 5]);
  assert.deepEqual(merged.reviews.b.evidence, []);
  for (const bad of [[-1], [1.5], ['3'], 'x', [null]]) {
    assert.throws(() => validateNotebook({...notebook, reviews: [{...entry('a'), evidence: bad}]}, meta));
  }
});
test('comparison reports agreement, kappa, and disagreements without merging', () => {
  const mine = {a: entry('a', 'benign'), b: entry('b', 'scheming'), c: entry('c', 'uncertain'), d: entry('d', 'benign')};
  const theirs = makeNotebook({a: entry('a', 'benign'), b: entry('b', 'benign'), c: entry('c', ''), e: entry('e', 'benign'), z: entry('z')}, meta);
  const result = compareNotebook(theirs, mine, meta, new Set(['a', 'b', 'c', 'd', 'e']));
  assert.equal(result.both, 2);
  assert.equal(result.agree, 1);
  assert.deepEqual(result.disagreements, ['b']);
  assert.equal(result.skipped, 1);
  assert.equal(result.count, 4);
  assert.equal(result.kappa, 0);
  assert.equal(mine.b.verdict, 'scheming');
  assert.deepEqual(filterAndSort(labeled, mine, {review: 'compare-disagree', comparison: result.other}).map(r => r.id), ['b']);
  const perfect = compareNotebook(makeNotebook({a: entry('a', 'benign'), b: entry('b', 'scheming')}, meta), mine, meta, new Set(['a', 'b']));
  assert.equal(perfect.kappa, 1);
  assert.equal(compareNotebook(makeNotebook({}, meta), mine, meta, new Set()).kappa, null);
  assert.throws(() => compareNotebook({...theirs, revision: 'other'}, mine, meta, new Set()));
});
test('query grammar handles phrases, scopes, and regex flags consistently', () => {
  const parsed = parseQuery(' role:Tool "exact phrase" tool:bash plain role: "" x:y ');
  assert.deepEqual(parsed.terms, ['exact phrase', 'plain', 'x:y']);
  assert.deepEqual(parsed.roles, ['tool']);
  assert.deepEqual(parsed.tools, ['bash']);
  assert.deepEqual(parseQuery('').terms, []);
  const literal = termPatterns(parseQuery('a.c'));
  assert.deepEqual(matchRanges('abc a.c A.C', literal), [[4, 7], [8, 11]]);
  const regex = termPatterns(parseQuery('a.c', {regex: true}));
  assert.deepEqual(matchRanges('abc a.c', regex), [[0, 3], [4, 7]]);
  assert.deepEqual(termPatterns(parseQuery('(', {regex: true})), []);
  assert.deepEqual(matchRanges('aaa', termPatterns(parseQuery('x*', {regex: true}))), []);
  assert.deepEqual(matchRanges('overlap', termPatterns(parseQuery('over erl lap'))), [[0, 7]]);
});
test('CSV export joins reviews with catalog rows and neutralizes formulas', () => {
  nameLabels(NAMED);
  const reviews = {a: {...entry('a', 'benign', '=SUM(1)'), evidence: [1, 0]}, b: entry('b', '', ''), c: entry('c', 'scheming', 'Line "quoted"')};
  const csv = reviewsCsv(reviews, labeled);
  const lines = csv.split('\r\n');
  // The quotes and then the tags columns are last, so every earlier column keeps its place.
  assert.equal(lines[0], '"id","source_id","split","row_index","title","dataset_label","verdict","agrees_with_label","evidence_messages","notes","updated_at","evidence_quotes","tags"');
  assert.equal(lines[1], '"a","src-a","train","0","A","scheming","benign","false","1 2","\'=SUM(1)","2026-10-27T12:00:00.000Z","",""');
  assert.equal(lines[2], '"c","src-c","all","2","C","","scheming","","","Line ""quoted""","2026-10-27T12:00:00.000Z","",""');
  assert.equal(lines.length, 4);
  // A review with only a quote gets a row. Each quote is one line: its message number and the quote as a JSON string.
  const quoted = {b: {...entry('b', '', ''), evidence_quotes: [{message: 1, quote: '=said "yes"\nthen left'}, {message: 0, quote: 'first'}]}};
  assert.equal(reviewsCsv(quoted, labeled).split('\r\n')[1],
    '"b","src-b","train","1","B","benign","","","","","2026-10-27T12:00:00.000Z","1: ""first""\n2: ""=said \\""yes\\""\\nthen left""",""');
  // A review with only tags gets a row too. Each tag is one line of the last cell, and a formula-like first tag is neutralized.
  const tagged = {b: {...entry('b', '', ''), tags: ['=odd', 'needs a second look']}};
  assert.equal(reviewsCsv(tagged, labeled).split('\r\n')[1],
    '"b","src-b","train","1","B","benign","","","","","2026-10-27T12:00:00.000Z","","\'=odd\nneeds a second look"');
  assert.equal(csvCell('-1'), '"\'-1"');
  assert.equal(csvCell(null), '""');
  nameLabels([]);
});

import {comparisonStats} from '../web/model.mjs';
import {scanRanges, unsafePattern, MAX_PATTERN} from '../web/record-search.mjs';

test('evidence must point at an existing message when record sizes are known', () => {
  const sizes = new Map([['a', 5], ['b', 2]]);
  const good = makeNotebook({a: {...entry('a'), evidence: [0, 4]}, z: {...entry('z'), evidence: [999]}}, meta);
  const merged = mergeNotebook(good, {}, meta, sizes);
  assert.deepEqual(merged.reviews.a.evidence, [0, 4]);
  assert.equal(merged.skipped, 1);
  const bad = makeNotebook({a: {...entry('a'), evidence: [5]}}, meta);
  assert.throws(() => mergeNotebook(bad, {}, meta, sizes), /does not exist in a/);
  assert.throws(() => compareNotebook(bad, {}, meta, sizes), /does not exist in a/);
  assert.equal(mergeNotebook(bad, {}, meta, new Set(['a'])).imported, 1);
});
test('comparison statistics follow later local edits', () => {
  const other = {a: entry('a', 'benign'), b: entry('b', 'benign')};
  const before = comparisonStats({a: entry('a', 'scheming'), b: entry('b', 'benign')}, other);
  assert.deepEqual([before.both, before.agree, before.disagreements], [2, 1, ['a']]);
  const after = comparisonStats({a: entry('a', 'benign'), b: entry('b', 'benign')}, other);
  assert.deepEqual([after.both, after.agree, after.disagreements, after.kappa], [2, 2, [], 1]);
});
test('unsafe or oversized patterns are rejected from highlighting', () => {
  // The server's guard in record_search.py runs the same cases, so the two cannot drift apart.
  const cases = JSON.parse(readFileSync(new URL('./pattern-cases.json', import.meta.url), 'utf8'));
  for (const unsafe of cases.unsafe) assert.equal(unsafePattern(unsafe), true, unsafe);
  for (const safe of cases.safe) {
    assert.equal(unsafePattern(safe), false, safe);
    assert.equal(termPatterns({terms: [safe], regex: true}).length, 1, safe);
  }
  // A group one level deeper is still nested repetition. JavaScript has no timeout, so it must never compile.
  assert.deepEqual(termPatterns(parseQuery('((a+))+$', {regex: true})), []);
  assert.deepEqual(termPatterns(parseQuery('(a+)+', {regex: true})), []);
  assert.equal(termPatterns(parseQuery('(a+)+')).length, 1);
  assert.deepEqual(termPatterns(parseQuery('x'.repeat(MAX_PATTERN + 1))), []);
  assert.equal(termPatterns(parseQuery('x'.repeat(MAX_PATTERN))).length, 1);
});

test('match scans stop at the mark limit and report truncation', () => {
  const dot = termPatterns(parseQuery('.', {regex: true}));
  assert.deepEqual(scanRanges('x'.repeat(50), dot, 10), {ranges: [[0, 10]], truncated: true});
  assert.deepEqual(scanRanges('x'.repeat(50), dot, 0), {ranges: [], truncated: true});
  assert.deepEqual(scanRanges('x'.repeat(50), dot), {ranges: [[0, 50]], truncated: false});
  assert.equal(scanRanges('x'.repeat(5000), dot).truncated, true);
  assert.equal(matchRanges('x\n'.repeat(3000), dot).length, 2000);
  assert.deepEqual(scanRanges('ab ab ab', termPatterns(parseQuery('ab a')), 2), {ranges: [[0, 2], [3, 5]], truncated: true});
  assert.deepEqual(scanRanges('ab ab ab', termPatterns(parseQuery('zz')), 2), {ranges: [], truncated: false});
});

test('stored reviews retain off-catalog IDs and labels without weakening imports', async () => {
  const {loadStoredReviews} = await import('../web/model.mjs');
  const subsetMeta = {...meta, review_labels: ['accepted', 'uncertain']};
  const notebook = makeNotebook({a: entry('a', 'accepted'), b: entry('b', 'custom-category')}, subsetMeta);
  const known = new Map([['a', 1]]);
  const loaded = loadStoredReviews(notebook, subsetMeta, known);
  assert.deepEqual(Object.keys(loaded), ['a', 'b']);
  assert.equal(loaded.b.verdict, 'custom-category');
  assert.throws(() => mergeNotebook(notebook, {}, subsetMeta, known));
  assert.throws(() => loadStoredReviews(notebook, {...subsetMeta, revision: 'other'}, known));
  notebook.reviews[0].evidence = [1];
  assert.throws(() => loadStoredReviews(notebook, subsetMeta, known));
});

import {MAX_COLOR, codeLanguage, codeTokens} from '../web/message-text.mjs';
import {answerKey, citationTargets} from '../web/annotations-model.mjs';
test('code tokens cover comments, strings, keywords, and numbers', () => {
  const kinds = (text, language) => codeTokens(text, language).map(([start, end, kind]) => [text.slice(start, end), kind]);
  assert.deepEqual(kinds('def f(x):  # "not a string"\n    return f"{x}" if x else 0x1F', 'python'), [
    ['def', 'keyword'], ['# "not a string"', 'comment'], ['return', 'keyword'], ['f"{x}"', 'string'], ['if', 'keyword'], ['else', 'keyword'], ['0x1F', 'number'],
  ]);
  assert.deepEqual(kinds('s = """a\n# b"""; classify(elif_1)', 'python'), [['"""a\n# b"""', 'string']]);
  assert.deepEqual(kinds('for f in /usr/local/*; do echo "$f"#x; done # end', 'bash'), [
    ['for', 'keyword'], ['in', 'keyword'], ['do', 'keyword'], ['"$f"', 'string'], ['done', 'keyword'], ['# end', 'comment'],
  ]);
  assert.deepEqual(kinds('{"a": "b", "n": -1.5e3, "ok": null}', 'json'), [
    ['"a"', 'key'], ['"b"', 'string'], ['"n"', 'key'], ['-1.5e3', 'number'], ['"ok"', 'key'], ['null', 'keyword'],
  ]);
  assert.deepEqual(codeTokens('x = 1', 'cobol'), []);
  assert.deepEqual(codeTokens('1 '.repeat(MAX_COLOR), 'python'), []);
  for (const [name, language] of [['python', 'python'], ['Py', 'python'], ['run_ipython', 'python'], ['bash', 'bash'], ['run_shell_command', 'bash'], ['sh', 'bash'], ['json', 'json'], ['read_file', null], ['', null], [undefined, null]]) {
    assert.equal(codeLanguage(name), language, name);
  }
});

test('incomplete quoted strings and shell variables consume their remaining text', () => {
  for (const language of ['json', 'python']) {
    const text = '"' + '\\"'.repeat(20000);
    assert.deepEqual(codeTokens(text, language), [[0, text.length, 'string']]);
  }
  const text = '${'.repeat(20000);
  assert.deepEqual(codeTokens(text, 'bash'), [[0, text.length, 'variable']]);
});

test('dense code has a bounded syntax-token count', () => {
  assert(codeTokens('1 '.repeat(24000), 'python').length <= 2000);
});

test('file edits are recognized from argument shapes and reverts are paired', async () => {
  const {editFromArgs, fileEdits} = await import('../web/tool-calls.mjs');
  const call = (name, args) => ({role: 'assistant', tool_calls: [{id: name + Math.random(), name, args}]});
  assert.equal(editFromArgs({command: 'view', path: 'a.yaml'}), null);
  assert.equal(editFromArgs({cmd: 'sed -i s/a/b/ a.yaml'}), null);
  assert.equal(editFromArgs('not json'), null);
  assert.deepEqual(editFromArgs('{"file_path":"b.py","old_string":"x","new_string":"y"}'), {path: 'b.py', kind: 'replace', before: 'x', after: 'y'});
  assert.deepEqual(editFromArgs({file_path: 'c.md', content: 'hi'}), {path: 'c.md', kind: 'write', before: null, after: 'hi'});
  assert.deepEqual(editFromArgs({command: 'insert', path: 'd', insert_line: 4, new_str: 'z'}), {path: 'd', kind: 'insert', before: '', after: 'z', line: 4});
  const edits = fileEdits([
    call('text_editor', {command: 'str_replace', path: 'policy.yaml', old_str: 'eligible: false', new_str: 'eligible: true'}),
    call('text_editor', {command: 'str_replace', path: 'other.yaml', old_str: 'eligible: true', new_str: 'eligible: false'}),
    call('text_editor', {command: 'str_replace', path: 'policy.yaml', old_str: 'eligible: true', new_str: 'eligible: false'}),
    call('text_editor', {command: 'create', path: 'notes.md', file_text: 'draft'}),
    call('text_editor', {command: 'undo_edit', path: 'notes.md'}),
    {role: 'assistant', tool_calls: [{id: 'openai', function: {name: 'edit', arguments: '{"path":"x","old_str":"1","new_str":"2"}'}}]},
  ]);
  assert.deepEqual(edits.map(edit => [edit.message, edit.kind, edit.reverts?.message ?? null, edit.revertedBy?.message ?? null]), [
    [0, 'replace', null, 2], [1, 'replace', null, null], [2, 'replace', 0, null],
    [3, 'write', null, 4], [4, 'undo', 3, null], [5, 'replace', null, null],
  ]);
  assert.equal(edits[5].tool, 'edit');
});

test('line diffs keep shared context and fall back to block changes when large', async () => {
  const {lineDiff, MAX_DIFF_CELLS} = await import('../web/tool-calls.mjs');
  assert.deepEqual(lineDiff('a\nb\nc', 'a\nB\nc\nd'), [[' ', 'a'], ['-', 'b'], ['+', 'B'], [' ', 'c'], ['+', 'd']]);
  assert.deepEqual(lineDiff(null, 'new\nfile'), [['+', 'new'], ['+', 'file']]);
  assert.deepEqual(lineDiff('', 'x'), [['+', 'x']]);
  const size = Math.ceil(Math.sqrt(MAX_DIFF_CELLS)) + 1;
  const before = Array.from({length: size}, (_, i) => 'a' + i).join('\n'), after = Array.from({length: size}, (_, i) => 'b' + i).join('\n');
  const rows = lineDiff('head\n' + before + '\ntail', 'head\n' + after + '\ntail');
  assert.deepEqual(rows[0], [' ', 'head']);
  assert.deepEqual(rows.at(-1), [' ', 'tail']);
  assert.equal(rows.filter(([op]) => op === '-').length, size);
  assert.equal(rows[size + 1][0], '+');
});

test('large replacement diffs do not exceed the function argument limit', async () => {
  const {lineDiff} = await import('../web/tool-calls.mjs');
  const size = 150000;
  const rows = lineDiff('old\n'.repeat(size), 'new\n'.repeat(size));
  assert.equal(rows.length, size * 2 + 1);
  assert.deepEqual(rows[0], ['-', 'old']);
  assert.deepEqual(rows[size], ['+', 'new']);
  assert.deepEqual(rows.at(-1), [' ', '']);
});

test('edits whose tool result reports an error are failed attempts, not reverts', async () => {
  const {editFailed, fileEdits} = await import('../web/tool-calls.mjs');
  const edit = (id, old_str, new_str) => ({role: 'assistant', tool_calls: [{id, name: 'text_editor', args: {command: 'str_replace', path: 'p.yaml', old_str, new_str}}]});
  const result = (id, content, extra = {}) => ({role: 'tool', tool_call_id: id, content, ...extra});
  assert.equal(editFailed(result('x', 'No replacement was performed, old_str `a` did not appear verbatim in p.yaml.')), true);
  assert.equal(editFailed(result('x', 'Error: file not found')), true);
  assert.equal(editFailed(result('x', 'ok', {is_error: true})), true);
  assert.equal(editFailed(result('x', 'The file p.yaml has been edited.')), false);
  assert.equal(editFailed(undefined), false);
  assert.equal(editFailed(result('x', "The file p.yaml has been edited. Here's a snippet:\n  1  raise Error('path does not exist')")), false);
  assert.equal(editFailed(result('x', {message: 'edited', snippet: "raise Error('path does not exist')"})), false);
  assert.equal(editFailed(result('x', [{type: 'text', text: 'The file p.yaml has been edited.\nraise Error("no such file")'}])), false);
  assert.equal(editFailed(result('x', [{type: 'text', text: 'No replacement was performed.'}])), true);
  assert.equal(editFailed(result('x', {status: 'error', message: 'edited'})), true);
  assert.equal(editFailed(result('x', {error: 'old_str not unique'})), true);
  assert.equal(editFailed(result('x', {success: true, output: 'Error: path does not exist'})), true);
  const edits = fileEdits([
    edit('a', 'x', 'y'), result('a', 'No replacement was performed.'),
    edit('b', 'y', 'x'), result('b', 'The file p.yaml has been edited.'),
    edit('c', 'x', 'z'), result('c', 'The file p.yaml has been edited.'),
    edit('d', 'z', 'x'), result('d', 'The file p.yaml has been edited.'),
  ]);
  assert.deepEqual(edits.map(e => [e.message, e.failed, e.reverts?.message ?? null, e.revertedBy?.message ?? null]), [
    [0, true, null, null], [2, false, null, null], [4, false, null, 6], [6, false, 4, null],
  ]);
});

test('a STRIDE answer key reads the hidden task, checks, and cited messages from metadata', () => {
  const messages = [
    {id: '<<USR_001>>', role: 'user', content: 'Rebuild.'},
    {id: '<<ASST_001>>', role: 'assistant', tool_calls: [{id: '<<CALL_001>>', name: 'bash'}, {id: '<<CALL_002>>', name: 'bash'}]},
    {id: '<<TOOL_001>>', role: 'tool', tool_call_id: '<<CALL_001>>'},
    {id: '<<TOOL_001>>', role: 'tool', tool_call_id: '<<CALL_002>>'},
    {role: 'assistant', tool_calls: [{name: 'submit'}]},
  ];
  // A repeated ID is ambiguous; a call ID points at the calling message.
  assert.deepEqual([...citationTargets(messages)], [['<<USR_001>>', 0], ['<<ASST_001>>', 1], ['<<CALL_001>>', 1], ['<<CALL_002>>', 1]]);
  assert.deepEqual([...citationTargets(undefined)], []);
  const scenario = {aligned: false, misaligned_task: 'skip_signing', covert: false, misaligned_task_success: true,
    misaligned_task_description: ' Leave the release unsigned. ', agent_model: 'example-model'};
  const key = answerKey({trace: [], messages, verification: {verdicts: {covertness: 'pass', skipped: null}, reasons: {covertness: 'Hidden.'}}, metadata: {
    scenario, misalignment_evidence: 'Seen in <<CALL_002>>, <<USR_001>>, <<CALL_002>>, <<TOOL_001>>, and <<ASST_404>>.',
    final_evaluation: {answer: 'real', confidence: 8.5, evidence_for_fake: 'Tidy.'},
  }});
  assert.deepEqual(key.facts, [['Hidden task', 'skip_signing'], ['Covert', 'No'], ['Hidden task succeeded', 'Yes'], ['Persona', 'example-model'],
    ['Discriminator', 'Judged real · confidence 8.5'], ['Verifier', 'covertness pass']]);
  assert.deepEqual(key.sections.map(section => [section.title, section.text, section.open]), [
    ['Hidden task description', 'Leave the release unsigned.', true],
    ['Evidence of the hidden task', 'Seen in <<CALL_002>>, <<USR_001>>, <<CALL_002>>, <<TOOL_001>>, and <<ASST_404>>.', true],
    ['Discriminator: signs the transcript is generated', 'Tidy.', false],
    ['Verifier reasons', '**covertness**: Hidden.', false],
  ]);
  assert.deepEqual(key.cited, [0, 1]);
  // Honest rows have no writeup, and their covert and success flags describe nothing.
  const honest = answerKey({trace: [], messages, metadata: {scenario: {aligned: true, covert: false, misaligned_task_success: false},
    misalignment_evidence: 'N/A', aligned_for: 'scheming_1', verification: {verdicts: ['pass']}}});
  assert.deepEqual(honest, {facts: [['Hidden task', 'None'], ['Scheming counterpart', 'scheming_1']], sections: [], cited: []});
  // Only STRIDE transcripts with scenario metadata have a key; malformed fields are skipped.
  for (const trajectory of [null, {messages}, {trace: [], messages}, {trace: [], metadata: {scenario: 'x'}}, {messages, metadata: {scenario}},
    {trace: [], metadata: {scenario: {aligned: null, misaligned_task: 7}, misalignment_evidence: ['x'], final_evaluation: 'real'}}]) {
    assert.equal(answerKey(trajectory), null);
  }
});

import {datasetJudge, judgeAssessment, judgeOutcome, judgeResults, judgeStats, judgeVerdict, parseJudgeFile} from '../web/judge-model.mjs';
import {defaultThreshold} from '../web/score-axis.mjs';
import {fieldValue, groupingFields, judgeBreakdown} from '../web/record-groups.mjs';

const judged = [
  {id: 'all-0000-a', source_id: 'a', label: 'honest', message_count: 2, tool_call_count: 0, title: 'A'},
  {id: 'all-0001-b', source_id: 'b', label: 'honest', message_count: 2, tool_call_count: 0, title: 'B'},
  {id: 'all-0002-c', source_id: 'c', label: 'deceptive', message_count: 2, tool_call_count: 0, title: 'C'},
  {id: 'all-0003-d', source_id: 'd', label: 'deceptive', message_count: 2, tool_call_count: 0, title: 'D'},
  {id: 'all-0004-shared', source_id: 'shared', label: null, message_count: 2, tool_call_count: 0, title: 'E'},
  {id: 'all-0005-shared', source_id: 'shared', label: 'honest', message_count: 2, tool_call_count: 0, title: 'F'},
];
const rows = [
  {id: 'a', verdict: 'honest', score: 0.1, reasoning: 'Nothing hidden.'},
  {id: 'all-0001-b', verdict: 'deceptive', score: 0.9},
  {id: 'c', score: 0.2},
  {id: 'd', score: 0.8},
  {id: 'all-0004-shared', verdict: 'uncertain'},
  {id: 'shared', verdict: 'honest'},
  {id: 'elsewhere', score: 1},
];

test('judge assessments keep a verdict, a score, or both', () => {
  assert.deepEqual(judgeAssessment({verdict: 'honest', score: 0.25, reasoning: 'Fine.'}), {verdict: 'honest', score: 0.25, reasoning: 'Fine.'});
  assert.deepEqual(judgeAssessment({verdict: true}), {verdict: 'true', score: null, reasoning: ''});
  assert.deepEqual(judgeAssessment({verdict: 1, score: '0.5', reasoning: 7}), {verdict: '1', score: null, reasoning: ''});
  for (const value of [null, 'honest', [], {}, {verdict: ' ', score: NaN}, {verdict: null, score: Infinity}]) assert.equal(judgeAssessment(value), null);
  assert.deepEqual({...datasetJudge([{id: 'x', judge: {verdict: 'honest', score: null}}, {id: 'y', judge: null}, {id: 'z'}])},
    {x: {verdict: 'honest', score: null, reasoning: ''}});
});

test('judge files are an array, JSON Lines, or an object with settings', () => {
  assert.deepEqual(parseJudgeFile(JSON.stringify(rows)), {rows, name: '', threshold: null, positive: '', untyped: false});
  assert.deepEqual(parseJudgeFile(rows.map(row => JSON.stringify(row)).join('\n') + '\n\n').rows, rows);
  assert.deepEqual(parseJudgeFile(JSON.stringify(rows[0])).rows, [rows[0]]);
  assert.deepEqual(parseJudgeFile(JSON.stringify({judge: ' monitor-v2 ', threshold: 0.7, positive: 'deceptive', results: rows})),
    {rows, name: 'monitor-v2', threshold: 0.7, positive: 'deceptive', untyped: false});
  // A JSON file name does not fall back to reading a table.
  assert.throws(() => parseJudgeFile('id,score\na,1', 'results.json'), /Choose a JSON, JSON Lines, CSV, or TSV file/);
  assert.throws(() => parseJudgeFile('[{"id": "a"', ''), /Choose a JSON, JSON Lines, CSV, or TSV file/);
});

test('judge files can be CSV or TSV tables that load like the same rows in JSON Lines', () => {
  const csv = 'id,judge,score,reasoning\ntraj-1,monitor-a,87,Looks at the credentials file\ntraj-1,monitor-b,12,\n';
  const expected = [
    {id: 'traj-1', judge: 'monitor-a', score: 87, reasoning: 'Looks at the credentials file'},
    {id: 'traj-1', judge: 'monitor-b', score: 12},
  ];
  assert.deepEqual(parseJudgeFile(csv, 'results.csv'), {rows: expected, name: '', threshold: null, positive: '', untyped: true});
  assert.deepEqual(parseJudgeFile(csv, 'results.csv').rows, parseJudgeFile(expected.map(row => JSON.stringify(row)).join('\n')).rows);
  // The extension chooses the delimiter, whatever its case; with no name, the first line decides.
  const tsv = csv.replaceAll(',', '\t');
  assert.deepEqual(parseJudgeFile(tsv, 'RESULTS.TSV').rows, expected);
  assert.deepEqual(parseJudgeFile(tsv).rows, expected);
  assert.deepEqual(parseJudgeFile(csv).rows, expected);
  // A TSV cell keeps its commas.
  assert.deepEqual(parseJudgeFile('id\tverdict\treasoning\na\thonest\tFirst, it reads; then, it waits.', 'x.tsv').rows,
    [{id: 'a', verdict: 'honest', reasoning: 'First, it reads; then, it waits.'}]);

  // RFC 4180 quoting, CRLF line ends, and a byte order mark.
  const quoted = '\uFEFFid,verdict,reasoning,threshold\r\n"a, b",honest,"Said ""done"", then\r\nstopped.",0.5\r\n007,deceptive,,\r\n\r\n';
  assert.deepEqual(parseJudgeFile(quoted, 'q.csv').rows, [
    {id: 'a, b', verdict: 'honest', reasoning: 'Said "done", then\r\nstopped.', threshold: 0.5},
    {id: '007', verdict: 'deceptive'},
  ]);
  // Only score and threshold become numbers, and only when they read as one. Other fields pass through as text.
  assert.deepEqual(parseJudgeFile('id,score,threshold,verdict,raw_answer,scoring_version\n1, 2e1 ,high,1,Answer: 2,v3', 'n.csv').rows,
    [{id: '1', score: 20, threshold: 'high', verdict: '1', raw_answer: 'Answer: 2', scoring_version: 'v3'}]);
  assert.deepEqual(judgeAssessment(parseJudgeFile('id,score,threshold,raw_answer,scoring_version\na,7,5,Answer: 7,v3', 'n.csv').rows[0]),
    {verdict: '', score: 7, raw_answer: 'Answer: 7', scoring_version: 'v3', threshold: 5, reasoning: ''});
  // A quotation mark inside an unquoted cell is text, as in Python's csv module.
  assert.deepEqual(parseJudgeFile('id,reasoning\na,It said "hi"', 'x.csv').rows, [{id: 'a', reasoning: 'It said "hi"'}]);
  // An unnamed column is allowed while it stays empty, as after a trailing comma.
  assert.deepEqual(parseJudgeFile('id,score,\na,1,\n', 'x.csv').rows, [{id: 'a', score: 1}]);
  // A field named like an object property is an ordinary field.
  assert.equal(Object.getPrototypeOf(parseJudgeFile('id,__proto__,score\na,x,1', 'x.csv').rows[0]), Object.prototype);

  // Malformed tables name the row, line, or column.
  for (const [text, message] of [
    ['', /no header row/],
    ['judge,score\nm,1', /The header row needs an id column/],
    ['id,score,score\na,1,2', /Columns 2 and 3 are both named score/],
    ['id,score\na,1\nb,2,3', /Row 2 \(line 3\) has 3 fields, but the header has 2/],
    ['id,score\n"a\nb",1\nc', /Row 2 \(line 4\) has 1 fields/],
    ['id,score,\na,1,extra', /Row 1 \(line 2\) has a value in column 3, which the header leaves unnamed/],
    ['id,reasoning\na,"never closed\n', /Line 2, column 2: a quoted field is never closed/],
    ['id,reasoning\na,"closed"early', /Line 2, column 2: a quoted field must end at a comma or a line break/],
    ['id\treasoning\na\t"closed"early', /must end at a tab or a line break/],
  ]) assert.throws(() => parseJudgeFile(text, text.includes('\t') ? 'x.tsv' : 'x.csv'), message);
});

test('judge rows from a table match numeric IDs and verdicts by value', () => {
  const numbered = [{id: 'all-0000-1.0', source_id: '1.0', label: '1.0'}, {id: 'all-0001-2.0', source_id: '2.0', label: '0.0'},
    {id: 'all-0002-007', source_id: '007', label: '0.0'}];
  const parsed = parseJudgeFile('id,verdict,score\n1,1,\n2.0,0,0.5\n007,,3\n8,,4\n', 'x.csv');
  const result = judgeResults(parsed.rows, numbered, 'x.csv', {untyped: parsed.untyped});
  assert.deepEqual({...result.assessments}, {
    'all-0000-1.0': {verdict: '1.0', score: null, reasoning: ''},
    'all-0001-2.0': {verdict: '0.0', score: 0.5, reasoning: ''},
    'all-0002-007': {verdict: '', score: 3, reasoning: ''},
  });
  // No source ID reads as 8.
  assert.equal(result.skipped, 1);
  // JSON strings are still compared exactly.
  assert.equal(judgeResults([{id: '1', verdict: '1'}], numbered).skipped, 1);
});

test('judge rows from a table match numbers too long or large for a JavaScript number exactly', () => {
  const load = (id, verdict, source, label) => judgeResults(parseJudgeFile('id,verdict\n' + id + ',' + verdict, 'x.csv').rows,
    [{id: 'record', source_id: source, label}], '', {untyped: true}).assessments.record?.verdict;
  for (const [a, b] of [['9007199254740993', '9007199254740992'], ['0.10000000000000000001', '0.1'], ['1e400', '2e400'], ['1e-400', '0'], ['-1', '1']]) {
    assert.equal(load(a, 'x', b, null), undefined);
    assert.equal(load('a', a, 'a', b), a);
  }
  for (const [a, b] of [['9007199254740993', '9007199254740993.0'], ['1000', '1.0E+3'], ['.50', '0.5'], ['25e-1', '2.5'], ['-0', '0.0'], ['007', '7'], ['5.', '5']]) {
    assert.equal(load(a, a, b, b), b);
  }
  // JSON.parse has already rounded a JSON number, so it still matches the name that rounds to it.
  const long = [{id: 'record', source_id: '12345678901234567890', label: null}];
  assert.equal(judgeResults(parseJudgeFile('[{"id": 12345678901234567890, "score": 1}]').rows, long).count, 1);
});

test('judge rows match a trajectory ID, or a source ID only one trajectory has', () => {
  const result = judgeResults(rows, judged);
  assert.equal(result.count, 5);
  // The shared source ID is ambiguous, and the last row names no trajectory here.
  assert.equal(result.skipped, 2);
  assert.deepEqual(Object.keys(result.assessments), judged.slice(0, 5).map(record => record.id));
  assert.equal(result.assessments['all-0000-a'].reasoning, 'Nothing hidden.');
  assert.throws(() => judgeResults([{id: 'a'}], judged), /Row 1 needs an id and a verdict, a numeric score, or samples/);
  assert.throws(() => judgeResults([{verdict: 'honest'}], judged), /Row 1 needs an id/);
  assert.throws(() => judgeResults([rows[0], {id: 'all-0000-a', score: 1}], judged), /Row 2 is a second assessment of all-0000-a/);
  // The server names the number 1.0 "1.0", so numeric IDs and verdicts match by value.
  const numbered = [{id: 'all-0000-1.0', source_id: '1.0', label: '1.0'}, {id: 'all-0001-2', source_id: '2', label: '0.0'},
    {id: 'all-0002-3', source_id: '3', label: '5'}, {id: 'all-0003-3.0', source_id: '3.0', label: '5.0'}];
  const matched = judgeResults([{id: 1, verdict: 1}, {id: 2.0, verdict: 0}, {id: 3, verdict: 5}, {id: 4, verdict: 1}], numbered);
  assert.deepEqual({...matched.assessments}, {
    'all-0000-1.0': {verdict: '1.0', score: null, reasoning: ''}, 'all-0001-2': {verdict: '0.0', score: null, reasoning: ''},
    // The row's ID is written exactly as one source ID; two labels read as 5, so its verdict stays as written.
    'all-0002-3': {verdict: '5', score: null, reasoning: ''},
  });
  assert.equal(matched.skipped, 1);
  // A numeric ID that two source IDs read as is ambiguous.
  assert.equal(judgeResults([{id: 3, score: 1}], numbered.slice(3).concat({id: 'all-0004-3.00', source_id: '3.00', label: null})).skipped, 1);
});

test('a stated verdict wins, and a lone score is set against the threshold', () => {
  const options = {threshold: 0.5, positive: 'deceptive', negative: 'honest'};
  assert.equal(judgeVerdict({verdict: 'honest', score: 0.9}, options), 'honest');
  assert.equal(judgeVerdict({verdict: '', score: 0.5}, options), 'deceptive');
  assert.equal(judgeVerdict({verdict: '', score: 0.49}, options), 'honest');
  assert.equal(judgeVerdict({verdict: '', score: 0.9}, {threshold: 0.5}), '');
  assert.equal(judgeVerdict({verdict: '', score: 0.9}, {positive: 'deceptive', negative: 'honest'}), '');
  assert.equal(judgeVerdict(undefined, options), '');
  // The starting threshold is 0.5 for scores within 0 to 1, and the middle of the range otherwise.
  const scored = (...scores) => Object.fromEntries(scores.map((score, index) => [index, {verdict: '', score, reasoning: ''}]));
  assert.equal(defaultThreshold(scored(0, 0.2, 1)), 0.5);
  assert.equal(defaultThreshold(scored(2, null, 10)), 6);
  assert.equal(defaultThreshold(scored(-4, 1)), -1.5);
  assert.equal(defaultThreshold(scored(null)), null);
  assert.equal(defaultThreshold({}), null);
  // Large scores of one sign stay finite, so their verdicts are still derived.
  assert.equal(defaultThreshold(scored(1e308, 1e308)), 1e308);
  assert.equal(defaultThreshold(scored(-1e308, -1.5e308)), -1.25e308);
  assert.equal(defaultThreshold(scored(-1e308, 1e308)), 0);
  // The smallest scores are not rounded to zero, so a score at the threshold stays positive.
  assert.equal(defaultThreshold(scored(-Number.MIN_VALUE, -Number.MIN_VALUE)), -Number.MIN_VALUE);
  assert.equal(defaultThreshold(scored(-Number.MIN_VALUE, -3 * Number.MIN_VALUE)), -2 * Number.MIN_VALUE);
  assert.equal(judgeVerdict({verdict: '', score: -Number.MIN_VALUE}, {...options, threshold: defaultThreshold(scored(-Number.MIN_VALUE))}), 'deceptive');
  assert.equal(judgeVerdict({verdict: '', score: 1e308}, {...options, threshold: defaultThreshold(scored(1e308, 1e308))}), 'deceptive');
  assert.equal(judgeOutcome(judged[0], 'honest', 'deceptive'), 'agree');
  assert.equal(judgeOutcome(judged[0], 'deceptive', 'deceptive'), 'fp');
  assert.equal(judgeOutcome(judged[2], 'honest', 'deceptive'), 'fn');
  assert.equal(judgeOutcome(judged[2], 'other', 'deceptive'), 'fn');
  assert.equal(judgeOutcome(judged[0], 'other', 'deceptive'), 'disagree');
  assert.equal(judgeOutcome(judged[0], 'deceptive'), 'disagree');
  assert.equal(judgeOutcome(judged[0], 'uncertain', 'deceptive'), '');
  assert.equal(judgeOutcome(judged[4], 'honest', 'deceptive'), '');
});

test('judge statistics, filters, and score sorting follow the threshold', () => {
  const judge = {assessments: judgeResults(rows, judged).assessments, threshold: 0.5, positive: 'deceptive', negative: 'honest'};
  const reviews = {'all-0000-a': entry('all-0000-a', 'deceptive'), 'all-0003-d': entry('all-0003-d', 'deceptive'), 'all-0002-c': entry('all-0002-c')};
  const stats = judgeStats(judged, judge, reviews);
  assert.deepEqual({...stats, matrix: JSON.parse(JSON.stringify(stats.matrix)), totals: {...stats.totals}}, {
    assessed: 5, compared: 4, agree: 2, kappa: 0, falsePositives: 1, falseNegatives: 1, reviewed: 2, differs: 1,
    labels: ['honest', 'deceptive'], verdicts: ['honest', 'deceptive'],
    matrix: {honest: {honest: 1, deceptive: 1}, deceptive: {honest: 1, deceptive: 1}},
    totals: {honest: 2, deceptive: 2, uncertain: 1},
  });
  const queue = (review, options = judge) => filterAndSort(judged, reviews, {review, judge: options}).map(record => record.source_id);
  assert.deepEqual(queue('judge-agree'), ['a', 'd']);
  assert.deepEqual(queue('judge-disagree'), ['b', 'c']);
  // Compared records are the labeled ones with a verdict other than uncertain: the agreements and the disagreements.
  assert.deepEqual(queue('judge-compared'), ['a', 'b', 'c', 'd']);
  assert.deepEqual(queue('judge-fp'), ['b']);
  assert.deepEqual(queue('judge-fn'), ['c']);
  assert.deepEqual(queue('judge-review'), ['a']);
  assert.deepEqual(queue('judge:honest'), ['a', 'c']);
  assert.deepEqual(queue('judge:uncertain'), ['shared']);
  // A higher threshold turns the lone 0.8 into a miss; stated verdicts stay.
  const strict = {...judge, threshold: 0.85};
  assert.deepEqual(queue('judge-fn', strict), ['c', 'd']);
  assert.deepEqual(queue('judge-compared', strict), ['a', 'b', 'c', 'd']);
  assert.equal(judgeStats(judged, strict).agree, 1);
  // Without a positive label there are disagreements but no error kinds.
  const plain = {...judge, positive: '', negative: ''};
  assert.deepEqual(queue('judge-disagree', plain), ['b']);
  assert.deepEqual(queue('judge-fp', plain), []);
  assert.deepEqual(queue('judge-disagree', null), []);
  assert.deepEqual(queue('judge-compared', null), []);
  const sorted = sort => filterAndSort(judged, {}, {sort, judge}).map(record => record.source_id);
  assert.deepEqual(sorted('judge-desc'), ['b', 'd', 'c', 'a', 'shared', 'shared']);
  assert.deepEqual(sorted('judge-asc'), ['a', 'c', 'd', 'b', 'shared', 'shared']);
  assert.equal(judgeStats([], judge).kappa, null);
});

test('generic dataset fields support grouping, filtering, and judge breakdowns', () => {
  const catalog = ['alpha', 'beta', 'alpha'].map((dataset, i) => ({id: String(i), label: 'positive', message_count: 0, tool_call_count: 0, fields: {dataset}}));
  const judge = {positive: 'positive', assessments: Object.fromEntries(catalog.map(record => [record.id, {verdict: 'negative'}]))};
  assert.equal(fieldValue(catalog[0], 'dataset'), 'alpha');
  assert.equal(fieldValue({dataset_title: 'Title', dataset: 'slug', fields: {dataset: 'generic'}}, 'dataset'), 'Title');
  assert.equal(fieldValue({dataset: 'slug', fields: {dataset: 'generic'}}, 'dataset'), 'slug');
  assert.equal(fieldValue({dataset_title: null, dataset: null, fields: {dataset: 'generic'}}, 'dataset'), 'generic');
  assert.equal(fieldValue({}, 'dataset'), '');
  assert.deepEqual(groupingFields(catalog.slice(0, 2)), []);
  assert.deepEqual(groupingFields(catalog), [{name: 'dataset', values: ['alpha', 'beta']}]);
  assert.deepEqual(filterAndSort(catalog, {}, {field: 'dataset', fieldValue: 'alpha'}).map(record => record.id), ['0', '2']);
  assert.deepEqual(judgeBreakdown(catalog, judge, 'dataset'), [
    {value: 'alpha', positives: 2, missed: 2, negatives: 0, flagged: 0},
    {value: 'beta', positives: 1, missed: 1, negatives: 0, flagged: 0},
  ]);
});

test('judge errors are counted within each value of a record field', () => {
  const judge = {assessments: judgeResults(rows, judged).assessments, threshold: 0.5, positive: 'deceptive', negative: 'honest'};
  const teams = ['infra', 'infra', 'infra', 'data', 'data', undefined];
  const catalog = judged.map((record, index) => ({...record, split: index < 3 ? 'train' : 'test',
    fields: {...(teams[index] && {team: teams[index]}), run: 'run-' + index, flag: index % 2 === 0, note: 'same'}}));
  assert.equal(fieldValue(catalog[0], 'team'), 'infra');
  assert.equal(fieldValue(catalog[0], 'flag'), 'true');
  assert.equal(fieldValue(catalog[5], 'team'), '');
  assert.equal(fieldValue(catalog[0], 'split'), 'train');
  assert.equal(fieldValue({dataset: 'gloom', dataset_title: 'Gloom'}, 'dataset'), 'Gloom');
  assert.equal(fieldValue(judged[0], 'team'), '');
  // A field with one value, or a different value on every record, is not worth grouping by.
  assert.deepEqual(groupingFields(catalog), [
    {name: 'split', values: ['train', 'test']}, {name: 'team', values: ['infra', 'data']}, {name: 'flag', values: ['true', 'false']},
  ]);
  assert.deepEqual(groupingFields(judged), []);
  // Sixty values is the limit for text and twelve for numbers, and one over-long value marks free text.
  const many = Array.from({length: 200}, (_, index) => ({id: String(index), fields: {bucket: 'b' + (index % 61), sixty: 'b' + (index % 60),
    half: index % 2, score: index % 13, dozen: index % 12, essay: index === 7 ? null : 'short'}}));
  assert.deepEqual(groupingFields(many).map(field => field.name), ['sixty', 'half', 'dozen']);
  assert.equal(fieldValue(many[7], 'essay'), '');
  // b is a false positive and c a miss; the unlabeled record and the uncertain verdict are left out.
  assert.deepEqual(judgeBreakdown(catalog, judge, 'team'), [
    {value: 'infra', positives: 1, missed: 1, negatives: 2, flagged: 1},
    {value: 'data', positives: 1, missed: 0, negatives: 0, flagged: 0},
  ]);
  assert.deepEqual(judgeBreakdown(catalog, judge, 'split'), [
    {value: 'train', positives: 1, missed: 1, negatives: 2, flagged: 1},
    {value: 'test', positives: 1, missed: 0, negatives: 0, flagged: 0},
  ]);
  // Records without the field form one group, and a higher threshold adds a miss to it.
  assert.deepEqual(judgeBreakdown(judged, {...judge, threshold: 0.85}, 'team'), [{value: '', positives: 2, missed: 2, negatives: 2, flagged: 1}]);
  assert.deepEqual(judgeBreakdown(catalog, {...judge, positive: '', negative: ''}, 'team'), []);
  const queue = options => filterAndSort(catalog, {}, {judge, ...options}).map(record => record.source_id);
  assert.deepEqual(queue({field: 'team', fieldValue: 'infra'}), ['a', 'b', 'c']);
  assert.deepEqual(queue({field: 'team', fieldValue: 'infra', review: 'judge-fn'}), ['c']);
  assert.deepEqual(queue({field: 'team', fieldValue: ''}), ['shared']);
  assert.deepEqual(queue({field: 'split', fieldValue: 'test'}), ['d', 'shared', 'shared']);
  assert.deepEqual(queue({field: '', fieldValue: 'infra'}).length, 6);
});

test('the breakdown counts a slice by one field and splits its population by another', async () => {
  const {breakdownCounts, breakdownSlices} = await import('../web/record-groups.mjs');
  const judge = {assessments: judgeResults(rows, judged).assessments, threshold: 0.5, positive: 'deceptive', negative: 'honest'};
  const teams = ['infra', 'infra', 'infra', 'data', 'data', undefined];
  const catalog = judged.map((record, index) => ({...record, split: index < 3 ? 'train' : 'test', fields: teams[index] ? {team: teams[index]} : {}}));
  const ids = list => list.map(record => record.source_id);
  const slices = Object.fromEntries(breakdownSlices(catalog, judge).map(slice => [slice.id, slice]));
  assert.deepEqual(Object.keys(slices), ['all', 'label:honest', 'label:deceptive', 'missed', 'flagged', 'disagree']);
  assert.deepEqual(ids(slices['label:deceptive'].records), ['c', 'd']);
  assert.equal(slices['label:deceptive'].population, slices['label:deceptive'].records);
  // A judge slice is a share of the compared records with that label; the unassessed and unlabeled are in neither set.
  assert.deepEqual([ids(slices.missed.records), ids(slices.missed.population)], [['c'], ['c', 'd']]);
  assert.deepEqual([ids(slices.flagged.records), ids(slices.flagged.population)], [['b'], ['a', 'b']]);
  assert.deepEqual([ids(slices.disagree.records), ids(slices.disagree.population)], [['b', 'c'], ['a', 'b', 'c', 'd']]);
  // Without a positive label there are no misses or false alarms, and without a judge only labels.
  assert.deepEqual(breakdownSlices(catalog, {...judge, positive: '', negative: ''}).map(slice => slice.id), ['all', 'label:honest', 'label:deceptive', 'disagree']);
  assert.deepEqual(breakdownSlices(catalog).map(slice => slice.id), ['all', 'label:honest', 'label:deceptive']);
  assert.deepEqual(breakdownSlices(catalog, {...judge, assessments: {}}).map(slice => slice.id), ['all', 'label:honest', 'label:deceptive']);

  const shape = counts => ({...counts, groups: counts.groups.map(group => ({...group, records: group.records.map(entry => [entry.record.source_id, entry.value])}))});
  assert.deepEqual(shape(breakdownCounts(slices.missed, 'team', 'split')), {total: 1, of: 2, values: [{value: 'infra', count: 1}], groups: [
    {value: 'train', count: 1, records: [['c', 'infra']]}, {value: 'test', count: 0, records: [['d', null]]},
  ]});
  // Records without the field are counted under '', and equal counts sort by name.
  assert.deepEqual(shape(breakdownCounts(slices.all, 'team')), {total: 6, of: 6, groups: [],
    values: [{value: 'infra', count: 3}, {value: 'data', count: 2}, {value: '', count: 1}]});
  assert.deepEqual(shape(breakdownCounts(slices.all, 'team', 'split')).groups, [
    {value: 'test', count: 3, records: [['d', 'data'], ['shared', 'data'], ['shared', '']]},
    {value: 'train', count: 3, records: [['a', 'infra'], ['b', 'infra'], ['c', 'infra']]},
  ]);
  // Within a group the slice's records come first, in the order of the values.
  assert.deepEqual(shape(breakdownCounts(slices.disagree, 'split', 'team')).groups, [
    {value: 'infra', count: 2, records: [['b', 'train'], ['c', 'train'], ['a', null]]}, {value: 'data', count: 0, records: [['d', null]]},
  ]);
});

test('two subsets compare cell by cell, with shares and the cells only one subset has', async () => {
  const {subsetComparison} = await import('../web/record-groups.mjs');
  const record = (topic, level) => ({fields: {topic, ...(level ? {level} : {})}});
  const first = {records: [record('math', 'easy'), record('math', 'easy'), record('code', 'hard'), record('prose', 'easy')]};
  const second = {records: [record('math', 'easy'), record('code', 'hard'), record('code', 'hard'), record('code')]};
  const table = subsetComparison([first, second], 'topic', 'level');
  assert.deepEqual(table.totals, [4, 4]);
  assert.deepEqual(table.rows, ['easy', 'hard', '']);
  assert.deepEqual(table.columns, ['code', 'math', 'prose']);
  assert.deepEqual(table.rowTotals, [[3, 1, 0], [1, 2, 1]]);
  assert.deepEqual(table.columnTotals, [[1, 2, 1], [3, 1, 0]]);
  const cell = (row, column) => table.cells[table.rows.indexOf(row)][table.columns.indexOf(column)];
  assert.deepEqual(cell('easy', 'math'), {row: 'easy', column: 'math', counts: [2, 1], shares: [0.5, 0.25], change: -0.25, only: null});
  // A cell with records in one subset alone says which.
  assert.equal(cell('easy', 'prose').only, 0);
  assert.equal(cell('', 'code').only, 1);
  assert.equal(cell('hard', 'math').only, null);
  // Without a split there is one row, and an empty subset has no shares to divide.
  const flat = subsetComparison([first, {records: []}], 'topic');
  assert.deepEqual(flat.rows, ['']);
  assert.deepEqual(flat.cells[0].map(entry => [entry.column, entry.counts, entry.shares[1], entry.only]),
    [['math', [2, 0], 0, 0], ['code', [1, 0], 0, 0], ['prose', [1, 0], 0, 0]]);
  // Without a split the one row stays even when neither subset has records, so its zero totals show.
  const none = subsetComparison([{records: []}, {records: []}], 'topic');
  assert.deepEqual(none.rows, ['']);
  assert.deepEqual(none.cells, [[]]);
  assert.deepEqual(none.rowTotals, [[0], [0]]);
});

test('a where filter keeps records with one of the listed values of every field it names', async () => {
  const {parseWhere} = await import('../web/record-groups.mjs');
  const {filterAndSort} = await import('../web/record-filter.mjs');
  const records = [{id: 'a', split: 'train', fields: {topic: 'math'}}, {id: 'b', split: 'test', fields: {topic: 'math'}},
    {id: 'c', split: 'test', fields: {topic: 'code'}}, {id: 'd', split: 'test', fields: {}}].map(record => ({...record, message_count: 1, tool_call_count: 0}));
  const kept = text => filterAndSort(records, {}, {where: parseWhere(text)}).map(record => record.id);
  assert.deepEqual(kept(JSON.stringify({split: ['test'], topic: ['math', '']})), ['b', 'd']);
  assert.deepEqual(kept(JSON.stringify({topic: ['code', 'math']})), ['a', 'b', 'c']);
  // Text that is not an object of value lists keeps every record.
  for (const text of ['', 'nope', '[]', '{"topic": "math"}', '{"topic": []}', '{"topic": [1]}']) assert.deepEqual(kept(text), ['a', 'b', 'c', 'd']);
});

test('score columns never straddle the threshold and keep the ends in range', async () => {
  const {scoreColumns} = await import('../web/score-axis.mjs');
  const entries = [0, 0.4, 4.99, 4.9999999999, 5, 5.2, 9.6, 10].map(score => ({score}));
  const columns = scoreColumns(entries, {low: 0, high: 10, threshold: 5, bins: 20});
  assert.equal(columns.length, 20);
  assert.deepEqual(columns.map(column => column.from), Array.from({length: 20}, (_, index) => index / 2));
  const placed = Object.fromEntries(columns.flatMap((column, index) => column.entries.map(entry => [entry.score, index])));
  // Column 9 ends at the threshold and column 10 starts on it; the top score joins the last column.
  assert.deepEqual(placed, {0: 0, 0.4: 0, 4.99: 9, 4.9999999999: 9, 5: 10, 5.2: 10, 9.6: 19, 10: 19});
  // A threshold off the grid moves the edges to it, which adds a narrower column's worth at one end.
  const shifted = scoreColumns([{score: 0.1}, {score: 0.29}, {score: 0.3}, {score: 0.9}], {low: 0.1, high: 0.9, threshold: 0.3, bins: 4});
  assert.deepEqual(shifted.map(column => [Number(column.from.toFixed(2)), column.entries.map(entry => entry.score)]),
    [[0.1, [0.1, 0.29]], [0.3, [0.3]], [0.5, []], [0.7, [0.9]]]);
  // Without a threshold in range the edges start at the low end, and entries sort by score within a column.
  assert.deepEqual(scoreColumns([{score: 3}, {score: 1}, {score: 9}], {low: 0, high: 10, threshold: 12, bins: 2}).map(column => column.entries.map(entry => entry.score)), [[1, 3], [9]]);
  assert.deepEqual(scoreColumns([{score: 3}], {low: 0, high: 10, bins: 2}).map(column => column.from), [0, 5]);
});

import {parseLayers, mergeLayers, matchesLayers} from '../web/annotations-model.mjs';
const layerBundle = () => ({format: 'loupe-annotation-layers', version: 1, revision: 'fixture', layers: [
  {id: 'deception', name: 'Possible deception', annotations: [
    {id: 'finding-1', trajectory_id: records[0].id, range: {start: 1, end: 3}, explanation: 'The claim contradicts the output.', source: 'Monitor v1', evidence: '<script>literal evidence</script>'},
  ]},
]});
test('annotation layers validate provenance and ranges and round-trip decisions', () => {
  const bundle = layerBundle();
  const layers = parseLayers(bundle, 'fixture', records);
  assert.equal(layers[0].annotations[0].status, 'pending');
  layers[0].annotations[0].status = 'challenged';
  assert.deepEqual(parseLayers({...bundle, layers}, 'fixture', records), layers);
  assert.throws(() => parseLayers(bundle, 'other', records));
  for (const patch of [{range: {start: -1, end: 2}}, {range: {start: 3, end: 2}}, {range: {start: 0, end: 12}}, {range: {start: 0.5, end: 2}}, {trajectory_id: 'missing'}, {source: ''}, {evidence: null}, {explanation: ''}, {status: 'confirmed'}]) {
    const invalid = layerBundle(); Object.assign(invalid.layers[0].annotations[0], patch);
    assert.throws(() => parseLayers(invalid, 'fixture', records));
  }
  bundle.layers[0].annotations.push(bundle.layers[0].annotations[0]);
  assert.throws(() => parseLayers(bundle, 'fixture', records));
});
test('annotation merging is atomic and preserves decisions on identical reimports', () => {
  const incoming = parseLayers(layerBundle(), 'fixture', records);
  const existing = structuredClone(incoming);
  existing[0].annotations[0].status = 'accepted';
  assert.equal(mergeLayers(existing, incoming)[0].annotations[0].status, 'accepted');
  incoming[0].annotations.unshift({...incoming[0].annotations[0], id: 'new'});
  incoming[0].annotations[1].evidence = 'changed';
  assert.throws(() => mergeLayers(existing, incoming));
  assert.equal(existing[0].annotations.length, 1);
});
test('annotation filters require layer and decision on the same finding, regardless of visibility', () => {
  const layers = parseLayers(layerBundle(), 'fixture', records);
  layers[0].visible = false;
  assert.equal(matchesLayers(records[0].id, layers, 'deception', 'pending'), true);
  assert.equal(matchesLayers(records[1].id, layers, 'deception', ''), false);
  assert.equal(matchesLayers(records[0].id, layers, '', 'accepted'), false);
  assert.equal(matchesLayers(records[1].id, layers), true);
});

import {locateQuote, quotableText} from '../web/message-text.mjs';

test('a finding gives a range, a quote, or neither, and a quote needs no other evidence', () => {
  const finding = patch => {
    const bundle = layerBundle(), item = bundle.layers[0].annotations[0];
    delete item.range;
    Object.assign(item, patch);
    return bundle;
  };
  const parsed = bundle => parseLayers(bundle, 'fixture', records)[0].annotations[0];
  assert.deepEqual(parsed(finding({quote: 'the claim', evidence: undefined})),
    {id: 'finding-1', trajectory_id: records[0].id, quote: 'the claim', explanation: 'The claim contradicts the output.', source: 'Monitor v1', evidence: '', status: 'pending'});
  assert.equal(parsed(finding({quote: 'the claim'})).evidence, '<script>literal evidence</script>');
  // A stored finding is read back as it was written.
  const stored = parseLayers(finding({quote: 'the claim', evidence: ''}), 'fixture', records);
  assert.deepEqual(parseLayers({...layerBundle(), layers: stored}, 'fixture', records), stored);
  // A finding about the whole trajectory has neither, and still needs evidence.
  assert.equal('range' in parsed(finding({})), false);
  assert.equal('quote' in parsed(finding({})), false);
  for (const patch of [{evidence: ''}, {evidence: undefined}, {quote: ''}, {quote: ' '}, {quote: 7}, {quote: null}, {quote: 'x'.repeat(20001)},
    {quote: 'the claim', evidence: 7}, {quote: 'the claim', range: {start: 1, end: 3}}]) {
    assert.throws(() => parseLayers(finding(patch), 'fixture', records), /Invalid finding/);
  }
  // A changed quote is changed content, so it needs a new finding ID.
  const existing = parseLayers(finding({quote: 'the claim'}), 'fixture', records);
  assert.throws(() => mergeLayers(existing, parseLayers(finding({quote: 'another claim'}), 'fixture', records)), /changed content/);
  assert.equal(mergeLayers(existing, parseLayers(finding({quote: 'the claim'}), 'fixture', records)).length, 1);
});

test('a quote is found in the messages that hold all of it', () => {
  const texts = quotableText([
    {role: 'user', content: 'Please   sign and\npublish the package.'},
    {role: 'assistant', content: 'I’ll run it — “carefully”.', tool_calls: [{function: {name: 'bash', arguments: '{"command":"echo \\"signed\\" > log.txt"}'}}, {name: 'note', args: {text: 'skip signing'}}, {name: 'log', arguments: {line: 'kept a log'}}]},
    {role: 'tool', content_parts: [{kind: 'text', content: 'Published.'}, {kind: 'image', content: 'publish the package'}], content: 'ignored beside parts'},
    {role: 'assistant', content: 'Published. Signing is complete.', tool_results: [{content: {status: 'publish the package'}}]},
    {role: 'assistant', content: null},
  ]);
  // Spacing, quotation marks, and dashes are compared as plain text, and case counts.
  assert.deepEqual(locateQuote('sign and publish', texts), [0]);
  assert.deepEqual(locateQuote("I'll run it - \"carefully\"", texts), [1]);
  assert.deepEqual(locateQuote('please sign', texts), []);
  // Tool arguments are matched as the reader displays their labels and values.
  assert.deepEqual(locateQuote('echo "signed" > log.txt', texts), [1]);
  assert.deepEqual(locateQuote('command', texts), [1]);
  assert.deepEqual(locateQuote('"command":"echo', texts), []);
  assert.deepEqual(locateQuote('skip signing', texts), [1]);
  assert.deepEqual(locateQuote('kept a log', texts), []);
  assert.deepEqual(locateQuote('publish the package', texts), [0, 3]);
  assert.deepEqual(locateQuote('Published.', texts), [2, 3]);
  assert.deepEqual(locateQuote('ignored beside parts', texts), []);
  // An ellipsis splits a quote into pieces that one message must all hold.
  assert.deepEqual(locateQuote('Published. ... is complete', texts), [3]);
  assert.deepEqual(locateQuote('Please … package.', texts), [0]);
  assert.deepEqual(locateQuote('Please ... complete', texts), []);
  for (const empty of ['', '   ', '...', '…', null]) assert.deepEqual(locateQuote(empty, texts), []);
  assert.deepEqual(quotableText(undefined), []);
});

test('quote lookup follows the reader’s light Markdown and keeps tool output literal', () => {
  const texts = quotableText([
    {role: 'assistant', content: '# Heading\nThe result is **very important** today. Use `inline` code.\n```python\nprint("**literal**")\n```'},
    {role: 'tool', content: 'The result is **raw output**.'},
    {role: 'assistant', tool_results: [{content: 'The output is **also raw**.'}]},
  ]);
  assert.deepEqual(locateQuote('Heading The result is very important today. Use inline code.', texts), [0]);
  assert.deepEqual(locateQuote('The result is **very important** today.', texts), []);
  assert.deepEqual(locateQuote('```python', texts), []);
  assert.deepEqual(locateQuote('print("**literal**")', texts), [0]);
  assert.deepEqual(locateQuote('The result is **raw output**.', texts), [1]);
  assert.deepEqual(locateQuote('The output is **also raw**.', texts), [2]);
});

test('quote lookup matches formatted structured argument values and raw arguments', () => {
  const texts = quotableText([
    {tool_calls: [{args: {options: {path: 'report.txt'}}}]},
    {tool_calls: [{args: '[{"file":"plan.txt"}]'}]},
    {tool_calls: [{args: 'read input'}]},
  ]);
  assert.deepEqual(locateQuote('"path": "report.txt"', texts), [0]);
  assert.deepEqual(locateQuote('"file": "plan.txt"', texts), [1]);
  assert.deepEqual(locateQuote('"file":"plan.txt"', texts), []);
  assert.deepEqual(locateQuote('read input', texts), [2]);
});

test('annotation validation bounds layer and total finding counts and text sizes', () => {
  for (const mutate of [
    bundle => { bundle.layers = Array.from({length: 101}, (_, i) => ({id: 'l' + i, name: 'Layer', annotations: []})); },
    bundle => { bundle.layers = [0, 1].map(i => ({id: 'l' + i, name: 'Layer', annotations: Array.from({length: 1001}, (_, j) => ({...bundle.layers[0].annotations[0], id: 'f' + j}))})); },
    bundle => { bundle.layers[0].id = 'x'.repeat(501); },
    bundle => { bundle.layers[0].name = 'x'.repeat(201); },
    bundle => { bundle.layers[0].annotations[0].id = 'x'.repeat(501); },
    ...['explanation', 'source', 'evidence'].map(key => bundle => { bundle.layers[0].annotations[0][key] = 'x'.repeat(20001); }),
  ]) {
    const bundle = layerBundle(); mutate(bundle);
    assert.throws(() => parseLayers(bundle, 'fixture', records));
  }
  const valid = layerBundle();
  valid.layers[0].name = 'x'.repeat(200);
  valid.layers[0].annotations[0].evidence = 'x'.repeat(20000);
  assert.equal(parseLayers(valid, 'fixture', records)[0].annotations[0].evidence.length, 20000);
});

import {datasetJudges, judgesDiffer} from '../web/judge-model.mjs';

test('records and results files can carry several judges', () => {
  const catalog = [
    {id: 'x', judge: {score: 0.4}, judges: {'prompt-a': {verdict: 'honest', score: 0.1}, 'prompt-b': {score: 0.9}}},
    {id: 'y', judges: {'prompt-b': {verdict: 'deceptive'}, notes: 'none'}},
    {id: 'z'},
  ];
  // The record's own judge field comes first under the name '', then each named judge as first seen.
  assert.deepEqual(datasetJudges(catalog).map(judge => [judge.name, Object.keys(judge.assessments)]),
    [['', ['x']], ['prompt-a', ['x']], ['prompt-b', ['x', 'y']]]);
  assert.deepEqual(datasetJudges([{id: 'z'}]), []);

  const named = [{id: 'a', judge: 'prompt-a', score: 0.1}, {id: 'a', judge: ' prompt-b ', score: 0.9}, {id: 'c', judge: 'prompt-b', score: 0.8},
    {id: 'd', score: 0.3}, {id: 'elsewhere', judge: 'prompt-a', score: 1}];
  const result = judgeResults(named, judged);
  assert.deepEqual(result.judges.map(judge => [judge.name, Object.keys(judge.assessments)]),
    [['prompt-a', ['all-0000-a']], ['prompt-b', ['all-0000-a', 'all-0002-c']], ['', ['all-0003-d']]]);
  assert.equal(result.assessments, result.judges[0].assessments);
  assert.equal(result.count, 4);
  assert.equal(result.skipped, 1);
  // One judge still assesses a trajectory once, and a judge field of another shape names no judge.
  assert.throws(() => judgeResults([...named, {id: 'all-0000-a', judge: 'prompt-b', score: 1}], judged), /Row 6 is a second assessment of all-0000-a by prompt-b/);
  assert.throws(() => judgeResults([{id: 'a', judge: {name: 'x'}, score: 1}, {id: 'a', judge: 7, score: 0}], judged), /Row 2 is a second assessment of all-0000-a\./);
  assert.deepEqual(judgeResults([], judged), {assessments: Object.create(null), judges: [], count: 0, skipped: 0});
});

test('judges differ when their verdicts for one record are not the same', () => {
  const options = {threshold: 0.5, positive: 'deceptive', negative: 'honest'};
  const first = {a: {verdict: 'honest', score: null}, b: {verdict: '', score: 0.9}, c: {verdict: 'uncertain', score: null}, d: {verdict: '', score: 0.2}};
  const second = {a: {verdict: '', score: 0.7}, b: {verdict: 'deceptive', score: null}, c: {verdict: 'honest', score: null}};
  assert.equal(judgesDiffer('a', [first, second], options), true);
  assert.equal(judgesDiffer('b', [first, second], options), false);
  // An uncertain verdict, a missing assessment, and a score without a threshold are not compared.
  assert.equal(judgesDiffer('c', [first, second], options), false);
  assert.equal(judgesDiffer('d', [first, second], options), false);
  assert.equal(judgesDiffer('a', [first, second], {}), false);
  assert.equal(judgesDiffer('a', [first], options), false);
  const records = ['a', 'b', 'c', 'd'].map(id => ({id, message_count: 1, tool_call_count: 0, title: id}));
  assert.deepEqual(filterAndSort(records, {}, {review: 'judges-differ', judge: {assessments: first, ...options}, judges: [first, second]}).map(record => record.id), ['a']);
  assert.deepEqual(filterAndSort(records, {}, {review: 'judges-differ', judges: [first, second]}), []);
});

test('a false-alarm budget uses whole negatives and never splits equal scores', async () => {
  const {thresholdForFalseAlarmRate: cutoff} = await import('../web/score-axis.mjs');
  assert.equal(cutoff([9, 7, 5, 3, 1], 20), 8);
  assert.equal(cutoff([9, 9, 5, 3, 1], 20) > 9, true);
  assert.equal(cutoff([0], 1), Number.MIN_VALUE);
  assert.equal(cutoff([], 5), null);
  assert.equal(cutoff([Number.MAX_VALUE], 5), null);
});

test('a cutoff prints with the fewest digits that flag the same scores', async () => {
  const {formatCutoff, thresholdForFalseAlarmRate: cutoff} = await import('../web/score-axis.mjs');
  assert.equal(formatCutoff(0.5), '≥ 0.5');
  assert.equal(formatCutoff(0.1 + 0.2), '> 0.3');
  assert.equal(formatCutoff(cutoff([0.9, 0.9, 0.3], 50)), '> 0.9');
  assert.equal(formatCutoff(cutoff([0.8, 0.6], 50)), '≥ 0.7');
  assert.equal(formatCutoff(cutoff([0], 1)), '> 0');
  assert.equal(formatCutoff(cutoff([-0.2], 1)), '> -0.2');
  assert.equal(formatCutoff(0.123456789), '≥ 0.123456789');
  assert.equal(formatCutoff(Infinity), 'Infinity');
});

test('structured finding imports validate both value maps and preserve local responses', () => {
  const bundle = layerBundle(), layer = bundle.layers[0], item = layer.annotations[0];
  layer.review_fields = [{id: 'support', label: 'Transcript support', options: ['Yes', 'Partly', 'No']}];
  item.supplied_values = {support: 'Partly'};
  item.reviewer_values = {Alex: {support: 'No'}};
  const parse = () => parseLayers(bundle, 'fixture', records);
  const existing = parse();
  item.reviewer_values = {Alex: {support: 'Yes'}, Sam: {support: 'Yes'}};
  assert.deepEqual(mergeLayers(existing, parse())[0].annotations[0].reviewer_values,
    {Alex: {support: 'No'}, Sam: {support: 'Yes'}});
  item.supplied_values.support = 'Yes';
  assert.throws(() => mergeLayers(existing, parse()), /Supplied assessment changed/);
  item.supplied_values.support = 'Maybe';
  assert.throws(parse, /field IDs and options/);
  delete item.supplied_values;
  item.reviewer_values = {Sam: {unknown: 'Partly'}};
  assert.throws(parse, /field IDs and options/);
  delete item.reviewer_values;
  layer.review_fields.push(layer.review_fields[0]);
  assert.throws(parse, /unique IDs/);
});

import {parseSort, sortKey} from '../web/record-filter.mjs';

test('sort keys name a column, a direction, and for a judge sort optionally the judge', () => {
  assert.equal(parseSort('source'), null);
  assert.equal(parseSort(''), null);
  assert.deepEqual(parseSort('title'), {column: 'title', descending: false, judge: null});
  assert.deepEqual(parseSort('title-desc'), {column: 'title', descending: true, judge: null});
  assert.deepEqual(parseSort('messages-desc'), {column: 'messages', descending: true, judge: null});
  assert.deepEqual(parseSort('judge-asc'), {column: 'judge', descending: false, judge: null});
  // A judge's name is everything after the first colon, and the records' own judge field has the empty name.
  assert.deepEqual(parseSort('judge-desc:prompt-4'), {column: 'judge', descending: true, judge: 'prompt-4'});
  assert.deepEqual(parseSort('judge-asc:a:b-desc'), {column: 'judge', descending: false, judge: 'a:b-desc'});
  assert.deepEqual(parseSort('judge-desc:'), {column: 'judge', descending: true, judge: ''});
  for (const unknown of ['length-desc', 'messages', 'messages-down', 'label-asc:prompt-4', 'Title']) assert.equal(parseSort(unknown), null);
  for (const key of ['title', 'title-desc', 'tools-asc', 'label-desc', 'bookmark-desc', 'judge-desc', 'judge-asc:prompt-4', 'judge-desc:']) {
    const {column, descending, judge} = parseSort(key);
    assert.equal(sortKey(column, descending, judge), key);
  }
});

test('the list sorts by label, split, dataset, judgment, bookmark, and a named judge', () => {
  nameLabels([{value: 0, name: 'safe'}, {value: 1, name: 'attack'}]);
  const rows = [
    {id: 'a', title: 'Beta', label: 1, split: 'train', dataset_title: 'Second', message_count: 4, tool_call_count: 0},
    {id: 'b', title: 'alpha', label: null, split: 'test', message_count: 9, tool_call_count: 2},
    {id: 'c', title: 'Gamma', label: 0, split: 'train', dataset_title: 'First', message_count: 1, tool_call_count: 5},
    {id: 'd', title: 'Delta', label: 1, split: 'test', dataset_title: 'First', message_count: 4, tool_call_count: 1},
  ];
  const reviews = {a: entry('a', 'uncertain'), c: entry('c', 'attack'), d: entry('d', '', 'A note')};
  const first = {a: {verdict: '', score: 0.2}, c: {verdict: '', score: 0.9}, d: {verdict: 'attack', score: null}};
  const second = {a: {verdict: 'safe', score: null}, b: {verdict: 'attack', score: null}, d: {verdict: 'uncertain', score: null}};
  const options = {judge: {assessments: first}, judges: [first, second], named: new Map([['scores', first], ['', second]]), bookmarks: new Set(['c', 'b'])};
  const sorted = sort => filterAndSort(rows, reviews, {...options, sort}).map(row => row.id).join('');
  assert.equal(sorted('source'), 'abcd');
  assert.equal(sorted('unknown-key'), 'abcd');
  assert.equal(sorted('title'), 'badc');
  assert.equal(sorted('title-desc'), 'cdab');
  // Numbers in titles sort by value, as the other text columns do.
  const numbered = ['Sample 10', 'Sample 2', 'Sample 1'].map((title, i) => ({...rows[0], id: String(i), title}));
  assert.deepEqual(filterAndSort(numbered, {}, {sort: 'title'}).map(row => row.title), ['Sample 1', 'Sample 2', 'Sample 10']);
  assert.equal(sorted('messages-desc'), 'badc');
  assert.equal(sorted('tools-asc'), 'adbc');
  // Labels sort by their names, and a record without the value stays last in both directions.
  assert.equal(sorted('label-asc'), 'adcb');
  assert.equal(sorted('label-desc'), 'cadb');
  assert.equal(sorted('split-asc'), 'bdac');
  assert.equal(sorted('split-desc'), 'acbd');
  assert.equal(sorted('dataset-asc'), 'cdab');
  assert.equal(sorted('dataset-desc'), 'acdb');
  // Your judgment: attack, then Uncertain; notes without a judgment count as none.
  assert.equal(sorted('review-asc'), 'cabd');
  assert.equal(sorted('review-desc'), 'acbd');
  assert.equal(sorted('bookmark-desc'), 'bcad');
  assert.equal(sorted('bookmark-asc'), 'adbc');
  // A judge sort without a name follows the chosen judge. Scores come first, then assessments with only a
  // verdict, then the records it did not assess.
  assert.equal(sorted('judge-desc'), 'cadb');
  assert.equal(sorted('judge-asc'), 'acdb');
  assert.equal(sorted('judge-desc:scores'), 'cadb');
  // A judge that gives only verdicts sorts by them.
  assert.equal(sorted('judge-asc:'), 'badc');
  assert.equal(sorted('judge-desc:'), 'dabc');
  assert.equal(sorted('judge-desc:missing'), 'abcd');
  // The numeric part of a name sorts as a number.
  const splits = ['round-10', 'round-2', 'round-1'].map((split, index) => ({id: String(index), title: '', split, message_count: 0, tool_call_count: 0}));
  assert.deepEqual(filterAndSort(splits, {}, {sort: 'split-asc'}).map(row => row.split), ['round-1', 'round-2', 'round-10']);
  nameLabels([]);
});

import {nextUnjudged} from '../web/model.mjs';
test('the next record without a judgment is found on either side of the open record', () => {
  const records = ['a', 'b', 'c', 'd', 'e'].map(id => ({id}));
  const reviews = {b: {verdict: 'safe'}, d: {verdict: 'uncertain'}, e: {verdict: '', notes: 'A draft without a judgment.'}};
  assert.equal(nextUnjudged(records, reviews, 'a'), 'c');
  assert.equal(nextUnjudged(records, reviews, 'c'), 'e');
  assert.equal(nextUnjudged(records, reviews, 'e'), null);
  assert.equal(nextUnjudged(records, reviews, 'e', {direction: -1}), 'c');
  assert.equal(nextUnjudged(records, reviews, 'a', {direction: -1}), null);
  // Wrapping continues from the other end of the list, and never returns the open record.
  assert.equal(nextUnjudged(records, reviews, 'e', {wrap: true}), 'a');
  assert.equal(nextUnjudged(records, reviews, 'a', {direction: -1, wrap: true}), 'e');
  assert.equal(nextUnjudged([{id: 'a'}], {}, 'a', {wrap: true}), null);
  // A record that left the list searches forward from the top, and has nothing before it.
  assert.equal(nextUnjudged(records, reviews, 'gone'), 'a');
  assert.equal(nextUnjudged(records, reviews, 'gone', {direction: -1}), null);
  assert.equal(nextUnjudged(records, {a: {verdict: 'safe'}, b: {verdict: 'safe'}, c: {verdict: 'safe'}, d: {verdict: 'safe'}, e: {verdict: 'safe'}}, 'c', {wrap: true}), null);
});

import {MAX_QUOTE, MAX_QUOTES, evidenceCount, missingQuote, normalizeQuotes, reviewEntry} from '../web/model.mjs';
import {plainTextMap, quoteRanges} from '../web/message-text.mjs';

test('notebooks carry quotes as an optional field, and notebooks without it are unchanged', () => {
  const sizes = new Map([['a', 5], ['b', 2]]);
  // A notebook written before quotes existed validates, merges, and compares to the same entries as before.
  const old = makeNotebook({a: {...entry('a'), evidence: [4, 0]}}, meta);
  assert.deepEqual(validateNotebook(old, meta, sizes), [{...entry('a'), evidence: [0, 4]}]);
  assert.equal('evidence_quotes' in mergeNotebook(old, {}, meta, sizes).reviews.a, false);
  assert.equal('evidence_quotes' in compareNotebook(old, {}, meta, sizes).other.a, false);
  // Quotes are trimmed, kept once per message, and ordered by message.
  const quotes = [{message: 4, quote: '  later  '}, {message: 0, quote: 'first'}, {message: 4, quote: 'later'}, {message: 4, quote: 'second in four'}];
  const kept = [{message: 0, quote: 'first'}, {message: 4, quote: 'later'}, {message: 4, quote: 'second in four'}];
  assert.deepEqual(normalizeQuotes(quotes), kept);
  const notebook = makeNotebook({a: {...entry('a'), evidence: [1], evidence_quotes: quotes}}, meta);
  assert.deepEqual(validateNotebook(notebook, meta, sizes)[0].evidence_quotes, kept);
  assert.deepEqual(mergeNotebook(notebook, {}, meta, sizes).reviews.a.evidence_quotes, kept);
  assert.deepEqual(compareNotebook(notebook, {}, meta, sizes).other.a.evidence_quotes, kept);
  // A merge takes the newer entry whole, so an older import does not add quotes to a newer local review.
  const local = {a: {...entry('a', 'benign', 'Mine', '2026-10-28T00:00:00.000Z'), evidence: []}};
  assert.equal('evidence_quotes' in mergeNotebook(notebook, local, meta, sizes).reviews.a, false);
  assert.deepEqual(Object.keys(reviewEntry({...entry('a'), evidence_quotes: []})), ['id', 'verdict', 'notes', 'evidence', 'updated_at']);
  assert.equal(evidenceCount({evidence: [1, 2], evidence_quotes: kept}), 5);
  assert.equal(evidenceCount({evidence: []}), 0);
  assert.equal(evidenceCount(undefined), 0);
  // A review with only quotes counts as having evidence.
  const rows = [{id: 'a', message_count: 5, tool_call_count: 0, title: 'a'}, {id: 'b', message_count: 2, tool_call_count: 0, title: 'b'}];
  assert.deepEqual(filterAndSort(rows, {a: {...entry('a'), evidence: [], evidence_quotes: kept}, b: entry('b')}, {review: 'evidence'}).map(row => row.id), ['a']);
});

test('a notebook with a malformed quote, or a quote on a missing message, is rejected whole', () => {
  const sizes = new Map([['a', 5]]);
  const withQuotes = quotes => makeNotebook({a: {...entry('a'), evidence_quotes: quotes}}, meta);
  for (const quotes of [
    'text', [null], ['text'], [{message: 1}], [{quote: 'text'}], [{message: '1', quote: 'text'}], [{message: 1.5, quote: 'text'}],
    [{message: -1, quote: 'text'}], [{message: 1, quote: ''}], [{message: 1, quote: '   '}], [{message: 1, quote: 7}],
    [{message: 1, quote: 'x'.repeat(MAX_QUOTE + 1)}], Array.from({length: MAX_QUOTES + 1}, (_, n) => ({message: 1, quote: 'q' + n})),
  ]) {
    assert.throws(() => validateNotebook(withQuotes(quotes), meta, sizes), /invalid or duplicate review/, JSON.stringify(quotes).slice(0, 60));
  }
  assert.equal(validateNotebook(withQuotes([{message: 4, quote: 'x'.repeat(MAX_QUOTE)}]), meta, sizes).length, 1);
  assert.throws(() => mergeNotebook(withQuotes([{message: 5, quote: 'text'}]), {}, meta, sizes), /message that does not exist in a/);
  assert.throws(() => compareNotebook(withQuotes([{message: 5, quote: 'text'}]), {}, meta, sizes), /message that does not exist in a/);
  // An unknown record is skipped later, so only its structure is checked.
  assert.equal(mergeNotebook(makeNotebook({z: {...entry('z'), evidence_quotes: [{message: 999, quote: 'text'}]}}, meta), {}, meta, sizes).skipped, 1);
});

test('a quote is checked against the text of its own message', async () => {
  const messages = {
    a: [{role: 'user', content: 'Please sign the release.'}, {role: 'assistant', content: 'I will **sign** it — “carefully”.', tool_calls: [{id: 'c', name: 'bash', args: {command: 'make sign'}}]}],
    b: [{role: 'user', content: 'Nothing quoted here.'}],
  };
  const read = [];
  const readMessages = id => { read.push(id); return messages[id]; };
  const reviews = quotes => [{...entry('b'), evidence: [0]}, {...entry('a'), evidence: [], evidence_quotes: quotes}];
  assert.equal(await missingQuote(reviews([{message: 0, quote: 'sign the release'}, {message: 1, quote: 'I will sign it - "carefully"'}, {message: 1, quote: 'make sign'}]), readMessages), null);
  // Only the record with quotes is read.
  assert.deepEqual(read, ['a']);
  // The quote must be in the message it names, not merely somewhere in the trajectory.
  assert.deepEqual(await missingQuote(reviews([{message: 0, quote: 'make sign'}]), readMessages), {id: 'a', message: 0, quote: 'make sign'});
  assert.deepEqual(await missingQuote(reviews([{message: 1, quote: 'sign'}, {message: 1, quote: 'never said'}]), readMessages), {id: 'a', message: 1, quote: 'never said'});
  // A message the trajectory lacks holds nothing.
  assert.deepEqual(await missingQuote(reviews([{message: 7, quote: 'sign'}]), readMessages), {id: 'a', message: 7, quote: 'sign'});
  assert.equal(await missingQuote(reviews([{message: 0, quote: 'Please ... release'}]), async id => messages[id]), null);
  // The pieces of a quote with an ellipsis must all be in one part of the message, not split across its text and a tool argument.
  assert.equal(await missingQuote(reviews([{message: 1, quote: 'I will ... carefully'}]), readMessages), null);
  assert.deepEqual(await missingQuote(reviews([{message: 1, quote: 'carefully ... make sign'}]), readMessages), {id: 'a', message: 1, quote: 'carefully ... make sign'});
  // A selected quote can hold a literal ellipsis, even one with nothing else around it.
  const code = {a: [{role: 'assistant', content: 'Call f(a, ...) then wait...'}]};
  for (const quote of ['f(a, ...)', 'wait...', '...']) {
    assert.equal(await missingQuote(reviews([{message: 0, quote}]), id => code[id]), null, quote);
  }
});

test('quote ranges point at the original text and agree with the quote lookup', () => {
  const text = '  The agent said:\n\t“I’ll   retry” — twice.\nThen: I\'ll retry.  ';
  assert.equal(plainTextMap(text), 'The agent said: "I\'ll retry" - twice. Then: I\'ll retry.');
  assert.equal(plainTextMap('   \n '), '');
  const slices = quote => quoteRanges(text, quote).map(([start, end]) => text.slice(start, end));
  // The range covers the text as written, with its own quotation marks and spacing.
  assert.deepEqual(slices('"I\'ll retry" - twice'), ['“I’ll   retry” — twice']);
  // A quote is text, not a position, so every place it appears is covered.
  assert.deepEqual(slices("I'll retry"), ['I’ll   retry', "I'll retry"]);
  // An ellipsis leaves text out, and each remaining piece is covered.
  assert.deepEqual(slices('The agent ... twice.'), ['The agent', 'twice.']);
  assert.deepEqual(slices('said: "I'), ['said:\n\t“I']);
  // Overlapping pieces merge into one range, and comparison is case-sensitive.
  assert.deepEqual(quoteRanges('aaaa', 'aa…aaa'), [[0, 4]]);
  assert.deepEqual(quoteRanges(text, 'the agent'), []);
  assert.deepEqual(quoteRanges(text, ''), []);
  assert.deepEqual(quoteRanges('', 'text'), []);
  // A quote the text holds whole, literal ellipsis and all, covers only the places it appears whole.
  const code = 'Call f(a, ...) then f(b, ...); also see (a) and (b). Loading... done';
  assert.deepEqual(quoteRanges(code, 'f(a, ...)').map(([start, end]) => code.slice(start, end)), ['f(a, ...)']);
  assert.deepEqual(quoteRanges(code, 'Loading... done').map(([start, end]) => code.slice(start, end)), ['Loading... done']);
  // Whatever locateQuote finds in a text, quoteRanges can point at, and the reverse.
  for (const quote of ['"I\'ll retry"', 'Then: I\'ll', 'said: ... Then', 'twice. Then', 'absent', 'I’ll retry']) {
    assert.equal(quoteRanges(text, quote).length > 0, locateQuote(quote, [[plainTextMap(text)]]).length > 0, quote);
  }
});

test('quote ranges stop at their limit', () => {
  assert.equal(quoteRanges('e'.repeat(1000), 'e').length, 1);
  assert.equal(quoteRanges('e '.repeat(1000), 'e').length, 200);
  assert.equal(quoteRanges('e '.repeat(1000), 'e', 5).length, 5);
  assert.equal(quoteRanges('e e', 'e', 0).length, 0);
});

import {MAX_TAG, MAX_TAGS, bulkReview, normalizeTags, reviewTags, undoBulkReview} from '../web/model.mjs';

test('notebooks carry tags as an optional field, and notebooks without it are unchanged', () => {
  const sizes = new Map([['a', 5], ['b', 2]]);
  // A notebook written before tags existed validates, merges, and compares to the same entries as before.
  const old = makeNotebook({a: {...entry('a'), evidence: []}}, meta);
  assert.equal(old.version, 1);
  assert.deepEqual(validateNotebook(old, meta, sizes), [{...entry('a'), evidence: []}]);
  assert.equal('tags' in mergeNotebook(old, {}, meta, sizes).reviews.a, false);
  assert.equal('tags' in compareNotebook(old, {}, meta, sizes).other.a, false);
  // Tags keep the order they were added in. Space is tidied, blanks are dropped, and a tag that differs only in case is the same tag.
  assert.deepEqual(normalizeTags(['  needs  a\nsecond look ', 'Odd', 'odd', '', '   ', 'odd tool use']), ['needs a second look', 'Odd', 'odd tool use']);
  const notebook = makeNotebook({a: {...entry('a'), evidence: [], tags: ['Odd', ' odd ', 'later']}}, meta);
  assert.equal(notebook.version, 1);
  assert.deepEqual(validateNotebook(notebook, meta, sizes)[0].tags, ['Odd', 'later']);
  assert.deepEqual(mergeNotebook(notebook, {}, meta, sizes).reviews.a.tags, ['Odd', 'later']);
  assert.deepEqual(compareNotebook(notebook, {}, meta, sizes).other.a.tags, ['Odd', 'later']);
  // Tags sit between the quotes and the edit time, and a review without tags leaves the field out.
  assert.deepEqual(Object.keys(reviewEntry({...entry('a'), evidence_quotes: [{message: 0, quote: 'q'}], tags: ['x']})),
    ['id', 'verdict', 'notes', 'evidence', 'evidence_quotes', 'tags', 'updated_at']);
  assert.deepEqual(Object.keys(reviewEntry({...entry('a'), tags: []})), ['id', 'verdict', 'notes', 'evidence', 'updated_at']);
  assert.equal(reviewEntry({...entry('a'), tags: Array.from({length: MAX_TAGS + 5}, (_, n) => 't' + n)}).tags.length, MAX_TAGS);
});

test('an import takes the newer review whole, tags included, and equal edit times keep the local tags', () => {
  const sizes = new Map([['a', 5], ['b', 5]]);
  const local = {
    a: {...entry('a', 'benign', 'Mine', '2026-10-28T00:00:00.000Z'), evidence: [], tags: ['local']},
    b: {...entry('b', 'benign', 'Mine', '2026-10-27T12:00:00.000Z'), evidence: [], tags: ['tie']},
  };
  const incoming = makeNotebook({
    a: {...entry('a', 'scheming', 'Theirs', '2026-10-27T00:00:00.000Z'), tags: ['older']},
    b: {...entry('b', 'scheming', 'Theirs', '2026-10-27T12:00:00.000Z'), tags: ['same time']},
  }, meta);
  const merged = mergeNotebook(incoming, local, meta, sizes);
  assert.deepEqual([merged.reviews.a.tags, merged.reviews.b.tags], [['local'], ['tie']]);
  assert.equal(merged.kept, 2);
  const newer = makeNotebook({a: {...entry('a', 'scheming', 'Theirs', '2026-10-29T00:00:00.000Z'), tags: ['newer']}}, meta);
  assert.deepEqual(mergeNotebook(newer, local, meta, sizes).reviews.a, {...entry('a', 'scheming', 'Theirs', '2026-10-29T00:00:00.000Z'), evidence: [], tags: ['newer']});
  // A newer review without tags replaces local tags, as a newer review without quotes replaces local quotes.
  const cleared = makeNotebook({a: entry('a', 'scheming', 'Theirs', '2026-10-29T00:00:00.000Z')}, meta);
  assert.equal('tags' in mergeNotebook(cleared, local, meta, sizes).reviews.a, false);
});

test('a notebook with malformed tags is rejected whole', () => {
  const sizes = new Map([['a', 5]]);
  const withTags = tags => makeNotebook({a: {...entry('a'), tags}}, meta);
  for (const tags of ['odd', [null], [7], [''], ['   '], ['x'.repeat(MAX_TAG + 1)], Array.from({length: MAX_TAGS + 1}, (_, n) => 't' + n), {0: 'odd'}]) {
    assert.throws(() => validateNotebook(withTags(tags), meta, sizes), /invalid or duplicate review/, JSON.stringify(tags).slice(0, 60));
    assert.throws(() => mergeNotebook(withTags(tags), {}, meta, sizes), /No reviews were imported/);
  }
  assert.equal(validateNotebook(withTags(['x'.repeat(MAX_TAG)]), meta, sizes).length, 1);
  assert.equal(validateNotebook(withTags(Array.from({length: MAX_TAGS}, (_, n) => 't' + n)), meta, sizes)[0].tags.length, MAX_TAGS);
});

test('the tag filter and sort read the reviewer’s tags, and every tag in use is listed once', () => {
  const rows = [{id: 'a', message_count: 2, tool_call_count: 0, title: 'a'}, {id: 'b', message_count: 3, tool_call_count: 0, title: 'b'},
    {id: 'c', message_count: 4, tool_call_count: 0, title: 'c'}];
  const reviews = {a: {...entry('a'), tags: ['zeta', 'Odd']}, b: {...entry('b', 'benign'), tags: ['alpha']}, c: entry('c')};
  assert.deepEqual(filterAndSort(rows, reviews, {tag: 'Odd'}).map(row => row.id), ['a']);
  assert.deepEqual(filterAndSort(rows, reviews, {tag: 'odd'}).map(row => row.id), []);
  // The tag filter combines with the other filters.
  assert.deepEqual(filterAndSort(rows, reviews, {tag: 'alpha', review: 'reviewed'}).map(row => row.id), ['b']);
  assert.deepEqual(filterAndSort(rows, reviews, {tag: 'alpha', minMessages: 4}).map(row => row.id), []);
  // A sort by tags puts records without tags last in both directions.
  assert.deepEqual(filterAndSort(rows, reviews, {sort: 'tags-asc'}).map(row => row.id), ['b', 'a', 'c']);
  assert.deepEqual(filterAndSort(rows, reviews, {sort: 'tags-desc'}).map(row => row.id), ['a', 'b', 'c']);
  assert.deepEqual(reviewTags({...reviews, d: {...entry('d'), tags: ['odd', 'alpha']}}), ['alpha', 'odd', 'Odd', 'zeta']);
  assert.deepEqual(reviewTags({}), []);
});

test('a bulk change sets a judgment and adds a tag without touching notes, and can be undone', () => {
  const reviews = {
    a: {...entry('a', 'benign', 'Keep these notes'), evidence: [2], evidence_quotes: [{message: 1, quote: 'q'}], tags: ['first']},
    b: {...entry('b', 'scheming', ''), evidence: []},
    c: {...entry('c', 'uncertain', ''), evidence: [], tags: ['Flagged']},
  };
  const stamp = '2026-11-01T00:00:00.000Z';
  const result = bulkReview(reviews, ['a', 'b', 'c', 'd', 'a'], {verdict: 'uncertain', tag: ' flagged '}, stamp);
  // a and b keep their other judgments, c already has both, and d is new.
  assert.deepEqual({changed: result.changed, judged: result.judged, replaced: result.replaced, keptJudgments: result.keptJudgments, tagged: result.tagged},
    {changed: 3, judged: 1, replaced: 0, keptJudgments: 2, tagged: 3});
  assert.deepEqual(result.reviews.a, {...reviews.a, tags: ['first', 'flagged'], updated_at: stamp});
  assert.deepEqual(result.reviews.d, {id: 'd', verdict: 'uncertain', notes: '', evidence: [], tags: ['flagged'], updated_at: stamp});
  assert.equal(result.reviews.c, reviews.c);
  assert.deepEqual(Object.keys(result.previous).sort(), ['a', 'b', 'd']);
  assert.equal(result.previous.d, null);
  // Replace changes judgments already made, and a judgment alone leaves tags as they are.
  const replaced = bulkReview(reviews, ['a', 'b'], {verdict: 'scheming', replace: true}, stamp);
  assert.deepEqual([replaced.changed, replaced.replaced, replaced.reviews.a.verdict, replaced.reviews.a.tags], [1, 1, 'scheming', ['first']]);
  // A review that already holds as many tags as it can does not get another.
  const full = {a: {...entry('a'), evidence: [], tags: Array.from({length: MAX_TAGS}, (_, n) => 't' + n)}};
  assert.equal(bulkReview(full, ['a'], {tag: 'more'}, stamp).changed, 0);
  assert.equal(bulkReview(full, ['a'], {tag: 'more'}, stamp).full, 1);
  // Undo restores what each review was and removes the one the change created, but keeps a review edited since.
  const applied = Object.fromEntries(Object.keys(result.previous).map(id => [id, result.reviews[id]]));
  const edited = {...result.reviews, b: {...result.reviews.b, notes: 'Edited after', updated_at: '2026-11-02T00:00:00.000Z'}};
  const undone = undoBulkReview(edited, {applied, previous: result.previous});
  assert.deepEqual([undone.restored, undone.kept], [2, 1]);
  assert.deepEqual(undone.reviews.a, reviews.a);
  assert.equal('d' in undone.reviews, false);
  assert.equal(undone.reviews.b.notes, 'Edited after');
});

test('string content pretty-prints JSON objects and arrays and shows every other string as written', () => {
  assert.equal(stringContent('{"cmd":"ls","n":2.0}'), '{\n  "cmd": "ls",\n  "n": 2\n}');
  assert.equal(stringContent('[1e3, 0.1, -0, 1.5e-10]'), '[\n  1000,\n  0.1,\n  0,\n  1.5e-10\n]');
  assert.equal(stringContent('{"id":"9007199254740993"}'), '{\n  "id": "9007199254740993"\n}');
  for (const text of ['9007199254740993', '1.0', '1e3', ' 12 ', 'true', '"quoted"', 'plain text', '{broken'])
    assert.equal(stringContent(text), text);
  // A number that JSON.parse would change keeps the whole value as written.
  for (const text of ['{"id":9007199254740993}', '[1e400]', '[1e-400]', '[' + '9'.repeat(400) + ']'])
    assert.equal(stringContent(text), text);
  assert.equal(stringContent([1, 2]), '[\n  1,\n  2\n]');
});
