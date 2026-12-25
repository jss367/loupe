// The reader page's pure helpers, with synthetic inputs only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NO_VALUE, editAction, esc, fieldTitle, isJson, judgeLine, judgeTitle, judgment, outlineLabel, parseHash, recordHash, scoreText, scoreTexts, sliceRanges,
} from '../web/reader-format.mjs';
import {toolConnections} from '../web/tool-calls.mjs';
import {setReviewerValue} from '../web/annotations-model.mjs';

test('esc escapes the characters that matter in HTML text and attributes', () => {
  assert.equal(esc('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
  assert.equal(esc(null), '');
  assert.equal(esc(undefined), '');
  assert.equal(esc(42), '42');
});

test('judgment names a review choice and falls back to No judgment', () => {
  assert.equal(judgment('flagged'), 'flagged');
  assert.equal(judgment('uncertain'), 'Uncertain');
  assert.equal(judgment(''), 'No judgment');
  assert.equal(judgment(undefined), 'No judgment');
});

test('judge text shows four significant digits, the judge name, and a verdict line', () => {
  assert.equal(scoreText(0.123456), '0.1235');
  assert.equal(scoreText(1), '1');
  assert.equal(scoreText(12345.6), '12350');
  assert.equal(judgeTitle({name: 'second-judge'}), 'second-judge');
  assert.equal(judgeTitle({name: ''}), 'Judge field');
  assert.equal(judgeLine({score: 0.75}, 'flagged'), 'flagged · score 0.75');
  assert.equal(judgeLine({score: 0}, null), 'score 0');
  assert.equal(judgeLine({score: null}, 'uncertain'), 'Uncertain');
  assert.equal(judgeLine({score: null}, ''), '');
});

test('scoreTexts keeps four digits for an axis but adds digits until distinct ends differ', () => {
  assert.deepEqual(scoreTexts(0, 1), ['0', '1']);
  assert.deepEqual(scoreTexts(0.123456, 0.9), ['0.1235', '0.9']);
  assert.deepEqual(scoreTexts(1000000000, 1000000010), ['1000000000', '1000000010']);
  assert.deepEqual(scoreTexts(0.5, 0.5), ['0.5', '0.5']);
});

test('fieldTitle names the built-in grouping fields and keeps other names', () => {
  assert.equal(fieldTitle('split'), 'Split');
  assert.equal(fieldTitle('dataset'), 'Dataset');
  assert.equal(fieldTitle('team'), 'team');
  assert.equal(NO_VALUE, '(no value)');
});

test('sliceRanges clips ranges to a slice and shifts them to its start', () => {
  assert.deepEqual(sliceRanges([[0, 2], [3, 8], [10, 12], [20, 25]], 4, 11), [[0, 4], [6, 7]]);
  assert.deepEqual(sliceRanges([[0, 4]], 4, 8), []);
  assert.deepEqual(sliceRanges([], 0, 5), []);
});

test('isJson accepts any JSON text and refuses everything else', () => {
  assert.equal(isJson('{"a": 1}'), true);
  assert.equal(isJson('1'), true);
  assert.equal(isJson('"text"'), true);
  assert.equal(isJson('print(1)'), false);
  assert.equal(isJson(''), false);
});

test('record hashes name a record and a message counted from 1, and round trip', () => {
  assert.equal(recordHash('a/b', null), '#a%2Fb');
  assert.equal(recordHash('a/b', 2), '#a%2Fb/m3');
  assert.deepEqual(parseHash(recordHash('a/b', 2)), {id: 'a/b', message: 2});
  assert.deepEqual(parseHash(recordHash('row 7', null)), {id: 'row 7', message: null});
  assert.deepEqual(parseHash('#case/m12'), {id: 'case', message: 11});
  assert.deepEqual(parseHash(''), {id: null, message: null});
  assert.deepEqual(parseHash('#%E0%A4%A'), {id: null, message: null});
});

test('outline labels count messages from 1 and flag evidence', () => {
  assert.equal(outlineLabel(0, 'assistant', 'Hello', false), '1 · assistant · Hello');
  assert.equal(outlineLabel(4, 'Tool output', 'ok', true), '5 · ⚑ Tool output · ok');
});

test('editAction describes each kind of file edit', () => {
  assert.equal(editAction({kind: 'replace'}), 'Replaced text');
  assert.equal(editAction({kind: 'insert', line: null}), 'Inserted text');
  assert.equal(editAction({kind: 'insert', line: 4}), 'Inserted after line 4');
  assert.equal(editAction({kind: 'undo'}), 'Undid the last edit');
  assert.equal(editAction({kind: 'write'}), 'Wrote the whole file');
});

test('toolConnections links each call to later outputs and refuses ambiguous IDs', () => {
  const callA = {id: 'a', name: 'search'}, callB = {id: 'b', name: 'read'}, first = {id: 'dup'}, second = {id: 'dup'};
  const nested = {tool_call_id: 'a', content: 'more'};
  const messages = [
    {role: 'tool', tool_call_id: 'b', content: 'before its call'},
    {role: 'assistant', tool_calls: [callA, callB, first, {name: 'no-id'}]},
    {role: 'tool', tool_call_id: 'a', content: 'ok'},
    {role: 'user', content: '', tool_results: [nested]},
    {role: 'assistant', tool_calls: [second]},
    {role: 'tool', tool_call_id: 'dup', content: 'which call?'},
  ];
  const {byCall, byOutput, byResult} = toolConnections(messages);
  assert.deepEqual(byCall.get(callA), [2, 3]);
  assert.deepEqual(byCall.get(callB), []);
  assert.equal(byCall.has(first), false);
  assert.equal(byCall.has(second), false);
  assert.deepEqual(byOutput.get(2), {index: 1, call: callA});
  assert.deepEqual(byOutput.get(3), {index: 1, call: callA});
  assert.equal(byOutput.has(0), false);
  assert.equal(byOutput.has(5), false);
  assert.deepEqual(byResult.get(nested), {index: 1, call: callA});
  assert.deepEqual(byResult.get(messages[2]), {index: 1, call: callA});
});

test('setReviewerValue records and clears one reviewer answer without touching others', () => {
  const finding = {reviewer_values: {other: {severity: 'high'}}};
  const before = finding.reviewer_values;
  setReviewerValue(finding, {reviewer: 'first', field: 'severity', value: 'low'});
  setReviewerValue(finding, {reviewer: 'first', field: 'scope', value: 'one message'});
  assert.deepEqual(finding.reviewer_values, {other: {severity: 'high'}, first: {severity: 'low', scope: 'one message'}});
  assert.deepEqual(before, {other: {severity: 'high'}});
  setReviewerValue(finding, {reviewer: 'first', field: 'severity', value: ''});
  assert.deepEqual(finding.reviewer_values, {other: {severity: 'high'}, first: {scope: 'one message'}});
  const fresh = {};
  setReviewerValue(fresh, {reviewer: 'first', field: 'severity', value: 'low'});
  assert.deepEqual(fresh.reviewer_values, {first: {severity: 'low'}});
});

import {quoteExcerpt} from '../web/reader-format.mjs';
test('a quote excerpt is one line, cut with an ellipsis when it is long', () => {
  assert.equal(quoteExcerpt('  The upload\n\tfailed   twice. '), 'The upload failed twice.');
  assert.equal(quoteExcerpt('x'.repeat(60)), 'x'.repeat(60));
  assert.equal(quoteExcerpt('x'.repeat(61)), 'x'.repeat(59) + '…');
  assert.equal(quoteExcerpt('one two three', 8), 'one two…');
  assert.equal(quoteExcerpt(null), '');
});
