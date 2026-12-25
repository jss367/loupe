import test from 'node:test';
import assert from 'node:assert/strict';
import {compareMix, contributions} from '../web/mix-comparison.mjs';

const records = (part, setting, topic, n) => Array.from({length: n}, () => ({fields: {part, setting, topic}}));

test('shared-support observations and standardization use the same labeled population', () => {
  const input = [...records('a','x','yes',9), ...records('a','y','no',1), ...records('b','x','yes',1),
    ...records('b','y','no',4), ...records('b','private','yes',2), ...records('a','private','',1),
    ...records('a','','yes',1), ...records('','x','yes',1)];
  const model = compareMix(input,'part','topic','setting');
  const row = model.rows.find(r => r.value === 'yes');
  assert.equal(model.ungrouped,1);
  assert.deepEqual([...model.support.values()], [10,5]);
  assert.deepEqual(row.shares, [{full:10/11, observed:0.9, adjusted:2/3}, {full:3/7, observed:0.2, adjusted:2/3}]);
  assert.deepEqual(contributions(model,row).lines.map(l => l.difference), [0,0,null,null]);
  assert.equal(model.levels.get('private').get('a').labeled,0);
});

test('a group with no labels prevents extrapolation', () => {
  const model = compareMix([...records('a','x','yes',2), ...records('b','x','',2)],'part','topic','setting');
  assert.equal(model.weights.size,0);
  assert.deepEqual(model.rows[0].shares[1], {full:null, observed:null, adjusted:null});
});

test('signed contributions track one pair across all levels, including reversals', () => {
  const input = [...records('a','x','yes',4), ...records('a','y','no',1),
    ...records('b','x','no',4), ...records('b','y','yes',1),
    ...records('c','x','no',2), ...records('c','x','yes',2), ...records('c','y','yes',1)];
  const model = compareMix(input,'part','topic','setting');
  const row = model.rows.find(r => r.value === 'yes');
  const result = contributions(model,row);
  assert.deepEqual([result.high,result.low], ['a','b']);
  assert.deepEqual(result.lines.map(l => l.difference), [0.8,-0.2]);
});
