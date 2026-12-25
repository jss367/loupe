import test from 'node:test';
import assert from 'node:assert/strict';
import {combineJudge, combineName, combineSamples, datasetJudges, judgeAssessment, judgeResults, parseJudgeFile, sampleShape, sampleSpread} from '../web/judge-model.mjs';

const catalog = ['a', 'b'].map(id => ({id, source_id: id, label: 'honest'}));
const scores = assessment => assessment.samples.map(sample => sample.score);

test('samples combine into one score, the mean by default', () => {
  const assessment = judgeAssessment({samples: [0.1, {score: 0.9, reasoning: 'Odd.'}, {valid: false, raw_answer: 'No score.'}, 0.5]});
  assert.equal(assessment.score, 0.5);
  assert.deepEqual(scores(assessment), [0.1, 0.9, null, 0.5]);
  assert.equal(assessment.samples[1].reasoning, 'Odd.');
  assert.equal(assessment.samples[2].raw_answer, 'No score.');
  assert.equal(assessment.samples[2].valid, false);
  const {samples} = assessment;
  assert.equal(combineSamples(samples, null, 'median'), 0.5);
  assert.equal(combineSamples(samples, null, '1'), 0.1);
  assert.equal(combineSamples(samples, null, '3'), null);
  assert.equal(combineSamples(samples, null, '9'), null);
  assert.equal(combineSamples(samples, 0.7, 'score'), 0.7);
  // An even count takes the middle two, and an assessment without samples keeps its own score.
  assert.equal(combineSamples(judgeAssessment({samples: [4, 1, 3, 2]}).samples, null, 'median'), 2.5);
  assert.equal(combineSamples(null, 0.4, 'median'), 0.4);
  assert.equal(combineName('1'), 'First sample');
  assert.equal(combineName('4'), 'Sample 4');
});

test('a recorded score stays beside the samples, which win by default', () => {
  const assessment = judgeAssessment({score: 0.95, samples: [0.6, 0.8]});
  assert.equal(assessment.score, 0.7);
  assert.equal(assessment.recorded, 0.95);
  assert.equal(judgeAssessment({samples: [null, {valid: false}]}).score, null);
  assert.equal(judgeAssessment({samples: []}), null);
});

test('parallel lists of scores, validity, and cut-off output read as samples', () => {
  const assessment = judgeAssessment({score: 0.8, sampled_scores: [0.7, 0.2, 0.9], sampled_valid: [true, false, true], sampled_cut_off: [false, false, true]});
  assert.deepEqual(scores(assessment), [0.7, null, 0.9]);
  assert.equal(assessment.samples[2].cut_off, true);
  assert.equal(assessment.score, 0.8);
  // `samples` wins over the parallel lists.
  assert.deepEqual(scores(judgeAssessment({samples: [1], sampled_scores: [2]})), [1]);
});

test('combining a judge rescores its assessments, and the shape the menu needs', () => {
  const [judge] = datasetJudges([{id: 'a', judges: {m: {samples: [0.2, 0.4]}}}, {id: 'b', judges: {m: {score: 0.3, samples: [0.9, 0.1, 0.5]}}}, {id: 'c', judges: {m: {score: 0.6}}}]);
  assert.deepEqual(sampleShape([judge]), {most: 3, recorded: true});
  const first = combineJudge(judge, '1');
  assert.deepEqual(Object.values(first.assessments).map(a => a.score), [0.2, 0.9, 0.6]);
  assert.equal(first.combine, '1');
  assert.deepEqual(Object.values(combineJudge(judge, 'score').assessments).map(a => a.score), [null, 0.3, 0.6]);
  assert.deepEqual(Object.values(combineJudge(first, 'mean').assessments).map(a => a.score), [0.30000000000000004, 0.5, 0.6]);
  const spread = sampleSpread(judge.assessments.b.samples);
  assert.equal(spread.usable, 3);
  assert.equal(spread.low, 0.1);
  assert.equal(spread.high, 0.9);
  assert.equal(spread.sd, 0.4);
});

test('a results table can hold one row per sample', () => {
  const parsed = parseJudgeFile('id,judge,sample,score,valid,cut_off,raw_answer\na,m,2,0.4,,,\na,m,1,0.2,,yes,\nb,m,1,,false,,Refused\nb,m,2,0.6,,,\n', 'r.csv');
  const result = judgeResults(parsed.rows, catalog, 'r.csv', {untyped: true});
  assert.equal(result.count, 2);
  const {a, b} = result.judges[0].assessments;
  assert.deepEqual(scores(a), [0.2, 0.4]);
  assert.equal(a.samples[0].cut_off, true);
  assert.ok(Math.abs(a.score - 0.3) < 1e-12);
  assert.deepEqual(scores(b), [null, 0.6]);
  assert.equal(b.samples[0].raw_answer, 'Refused');
  assert.equal(b.score, 0.6);
  // A row without a sample number joins its samples, and keeps its own score as the recorded one.
  const joined = judgeResults([{id: 'a', score: 0.9, reasoning: 'Overall.'}, {id: 'a', sample: 1, score: 0.1}], catalog).assessments.a;
  assert.equal(joined.recorded, 0.9);
  assert.equal(joined.score, 0.1);
  assert.equal(joined.reasoning, 'Overall.');
  assert.throws(() => judgeResults([{id: 'a', sample: 1, score: 1}, {id: 'a', sample: 1, score: 2}], catalog), /repeats sample 1 of a/);
  assert.throws(() => judgeResults([{id: 'a', sample: 'first', score: 1}], catalog), /sample that is not a number/);
  // JSON rows can carry their samples inline.
  assert.equal(judgeResults([{id: 'b', samples: [1, 3]}], catalog).assessments.b.score, 2);
});
