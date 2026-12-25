import assert from 'node:assert/strict';
import test from 'node:test';
import {changedMessages, compareScores} from '../web/monitor-comparison.mjs';

import {transcriptPairs} from '../web/record-groups.mjs';

test('shared scores, independent cutoffs, ties, and normalized partial area', () => {
  const records = Array.from({length: 12}, (_, i) => ({id: i, label: i < 10 ? 0 : 1}));
  const judges = [[9,8,8,7,6,5,4,3,2,1,10,4], Array(12).fill(100)].map(scores =>
    ({assessments: Object.fromEntries(scores.map((score, i) => [i, {score}]))}));
  judges[0].assessments.extra = {score: 11};
  // Numeric labels without declared names compare as their digits.
  const result = compareScores([...records, {id:'extra',label:0}], judges, '1','0',20);
  assert.deepEqual(result.exclusive, [1,0]);
  assert.equal(result.metrics[0].detection, 0.5);
  assert.equal(result.metrics[0].falseAlarm, 0.1);
  assert.equal(result.metrics[0].pauc, 0.5);
  assert.equal(result.metrics[1].falseAlarm, 0);
  assert.ok(Math.abs(result.metrics[1].pauc - 0.1) < 1e-12);
  assert.deepEqual(result.groups[0].map(rows => rows.map(row => row.record.id)), [[],[10],[],[11]]);
  // The cutoff flags 10 and 9, one of each label; the tie at 4 joins a positive to a negative.
  assert.equal(result.metrics[0].precision, 0.5);
  assert.ok(Math.abs(result.metrics[0].pr.averagePrecision - (0.5 + 1 / 9)) < 1e-12);
  assert.equal(result.metrics[0].pr.baseRate, 2 / 12);
  assert.ok(Math.abs(result.metrics[1].pr.averagePrecision - 1 / 6) < 1e-12);
  assert.equal(result.metrics[1].precision, null);
  // A judge that gives every record one score has no correlation with another.
  assert.deepEqual(result.agreement, {count: 12, pearson: null, spearman: null,
    meanAbsoluteDifference: [9,8,8,7,6,5,4,3,2,1,10,4].reduce((sum, score) => sum + 100 - score, 0) / 12});
  assert.deepEqual(compareScores(records.slice(0,5), judges,'1','0',5).metrics, []);
});

test('a fixed cutoff classifies one-label selections, including scores at the cutoff', () => {
  const judges = [0, 1].map(score => ({assessments:{one:{score}}}));
  for (const [index, label] of ['positive', 'negative'].entries()) {
    const result = compareScores([{id:'one', label}], judges, 'positive', 'negative', undefined, 1);
    assert.deepEqual(result.metrics, []);
    assert.deepEqual(result.cutoffs, [1, 1]);
    assert.deepEqual(result.groups[index].map(group => group.length), [0, 0, 1, 0]);
  }
});

test('only unambiguous explicit pairs link in both directions', () => {
  const a = {id:'a',source_id:'x'}, b = {id:'b',aligned_for:'x'};
  assert.equal(transcriptPairs([a,b]).get('a'), b);
  assert.equal(transcriptPairs([a,b,{...b,id:'c'}]).size, 0);
  const grouped = [a,b].map(record => ({id:record.id, pair_key:'number:0'}));
  assert.equal(transcriptPairs(grouped).get('b'), grouped[0]);
});

test('STRIDE family references require a unique rollout and prefer exact IDs', () => {
  const honest = {id:'honest', aligned_for:'synthetic_scheming__rebuild'};
  const first = {id:'first', label:'scheming', source_id:'synthetic_scheming__rebuild_1'};
  const second = {...first, id:'second', source_id:'synthetic_scheming__rebuild_2'};
  const exact = {...first, id:'exact', source_id:honest.aligned_for};
  assert.equal(transcriptPairs([honest, first]).get(first.id), honest);
  assert.equal(transcriptPairs([honest, first, second]).size, 0);
  assert.equal(transcriptPairs([honest, first, second, exact]).get(honest.id), exact);
  // The citing side is never a family member, whatever its label, even when its own ID has an attempt suffix.
  const suffixed = {...honest, source_id:'synthetic_scheming__rebuild_9'};
  assert.equal(transcriptPairs([suffixed, first]).get(first.id), suffixed);
  const unlabeled = {...first, label:undefined};
  assert.equal(transcriptPairs([honest, unlabeled]).get(unlabeled.id), honest);
});

test('diff aligns unchanged messages across a renumbered insertion', () => {
  const msg = (id,content) => ({id,role:'assistant',content});
  assert.deepEqual(changedMessages([msg('1','start'), msg('2','end')], [msg('1','start'), msg('2','extra'),msg('3','end')]), [{side:1,index:1}]);
});
