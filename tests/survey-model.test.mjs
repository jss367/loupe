// The survey reader's pure logic, on a synthetic survey. No DOM, browser, or server.
import assert from 'node:assert/strict';
import test from 'node:test';
import {annotationKey, checkBackup, csvCell, mergeSaved, parseTags, questionLabel, responsesCsv, reviewedRecords,
  savedQuestions, searchParams, validCohort} from '../web/survey-model.mjs';

const questions = new Map([
  ['why', {id: 'why', kind: 'text', wording: 'Why?', section: 'Views', variable: 'why', occurrence: 1}],
  ['age', {id: 'age', kind: 'number', wording: 'Age', section: 'About', variable: 'age', occurrence: 1}],
]);

test('a question label shortens long wording and names a repeated occurrence', () => {
  const label = questionLabel({variable: 'v', section: 'S', wording: 'a'.repeat(150) + 'b'.repeat(150), occurrence: 2});
  assert.equal(label, 'v · S · ' + 'a'.repeat(140) + '… ' + 'b'.repeat(65) + ' · occurrence 2');
  assert.equal(questionLabel({variable: 'v', section: 'S', wording: 'Short\n  wording', occurrence: 1}), 'v · S · Short wording');
});

test('review filters keep bookmarked responses and tags that contain the text', () => {
  const records = [{id: 'a'}, {id: 'b'}, {id: 'c'}];
  const annotations = {a: {bookmark: true, tags: ['Follow-up'], note: ''}, b: {bookmark: false, tags: ['other'], note: ''}};
  const ids = filters => reviewedRecords(records, annotations, filters).map(r => r.id);
  assert.deepEqual(ids({bookmarked: false, tag: ''}), ['a', 'b', 'c']);
  assert.deepEqual(ids({bookmarked: true, tag: ''}), ['a']);
  assert.deepEqual(ids({bookmarked: false, tag: '  FOLLOW '}), ['a']);
  assert.deepEqual(parseTags(' one, two ,, one,'), ['one', 'two']);
});

test('saved notes take this tab’s edits field by field, and a deleted subset goes', () => {
  const saved = {annotations: {[annotationKey('r1', 'why')]: {bookmark: true, tags: ['kept'], note: 'saved'}},
    cohorts: {old: {q: 'x'}, gone: {q: 'y'}}};
  const merged = mergeSaved(saved, {[annotationKey('r1', 'why')]: {note: 'edited'}, '["r2","why"]': {bookmark: true}},
    {gone: null});
  assert.deepEqual(merged.annotations, {'["r1","why"]': {bookmark: true, tags: ['kept'], note: 'edited'},
    '["r2","why"]': {bookmark: true, tags: [], note: ''}});
  assert.deepEqual(Object.keys(merged.cohorts), ['old']);
  // A subset named __proto__ is an ordinary subset.
  const own = mergeSaved({}, {}, JSON.parse('{"__proto__": {"q": "z"}}')).cohorts;
  assert.deepEqual(Object.keys(own), ['__proto__']);
  assert.equal(Object.getPrototypeOf(own), Object.prototype);
});

test('CSV cells are quoted, and values a spreadsheet would run as formulas are not', () => {
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('=1+1'), '"\'=1+1"');
  assert.equal(csvCell('  -2'), '"\'  -2"');
  assert.equal(csvCell(null), '""');
  const csv = responsesCsv([{respondent_id: 'r1', question_id: 'why', text: 'Because', retained: true, finished: false}], questions,
    {'["r1","why"]': {bookmark: true, tags: ['a', 'b'], note: 'n'}, r1: {bookmark: false, tags: [], note: ''}});
  assert.equal(csv.split('\r\n')[1], '"r1","why","Why?","","Because","true","false","false","",""');
});

test('a backup must belong to the dataset and name its questions', () => {
  const backup = annotations => ({schema: 'loupe.annotations.v1', dataset_id: 'synthetic', annotations});
  checkBackup(backup({'["r1","why"]': {bookmark: false, tags: [], note: ''}}), 'synthetic', questions);
  assert.throws(() => checkBackup(backup({}), 'other', questions), /Choose an annotation backup for this dataset/);
  assert.throws(() => checkBackup(backup([]), 'synthetic', questions), /Choose an annotation backup/);
  for (const annotations of [{'["r1","unknown"]': {bookmark: false, tags: [], note: ''}}, {'["r1"]': {bookmark: false, tags: [], note: ''}},
    {'["r1","why"]': {bookmark: 'yes', tags: [], note: ''}}, {'["r1","why"]': {bookmark: false, tags: [1], note: ''}}])
    assert.throws(() => checkBackup(backup(annotations), 'synthetic', questions), /Invalid annotation backup/);
});

test('a saved subset must have the page’s shape and this dataset’s questions', () => {
  const subset = {q: '', sample: 'retained', completion: 'any', tag: '', filters: [{question: 'age', op: 'gte', value: '30'}], questions: ['why']};
  assert.ok(validCohort(subset, questions));
  assert.ok(validCohort({...subset, questions: undefined, question: ''}, questions));
  for (const broken of [null, {...subset, sample: 'some'}, {...subset, filters: [{question: 'why', op: 'eq'}]},
    {...subset, filters: [{question: 'age', op: 'near'}]}, {...subset, questions: ['age']}, {...subset, tag: null},
    {...subset, questions: undefined, question: 'age'}])
    assert.ok(!validCohort(broken, questions), JSON.stringify(broken));
});

test('a search and a saved subset ask the server the same way', () => {
  assert.deepEqual(savedQuestions({question: 'why'}), ['why']);
  assert.deepEqual(savedQuestions({question: ''}), []);
  assert.deepEqual(savedQuestions({questions: ['a', 'b'], question: 'c'}), ['a', 'b']);
  const params = searchParams({q: 'x y', sample: 'all', completion: 'any', filters: [{question: 'age', op: 'present'}], tag: 'ignored'}, ['why', 'how']);
  assert.equal(params.toString(), 'q=x+y&sample=all&completion=any&filters=%5B%7B%22question%22%3A%22age%22%2C%22op%22%3A%22present%22%7D%5D&question=why&question=how');
});
