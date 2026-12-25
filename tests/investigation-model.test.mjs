import test from 'node:test';
import assert from 'node:assert/strict';
import {importedSelection, sampleIds, overlap, progress} from '../web/investigation-model.mjs';
import {bootstrapRoc, caseSampler, seededRandom} from '../web/monitor-bootstrap.mjs';

test('a seeded sample is distinct, stable across sort orders and bounded by membership', () => {
  const ids = Array.from({length:50}, (_,i) => 'record-' + i);
  const sample = sampleIds(ids,12,3);
  assert.equal(new Set(sample).size,12);
  assert.deepEqual(sampleIds([...ids].reverse(),12,3),sample);
  assert.notDeepEqual(sampleIds(ids,12,4),sample);
  assert.throws(() => sampleIds(ids,51,1));
  assert.throws(() => sampleIds(ids,1,1.5));
  assert.deepEqual(overlap(ids,sample), {shared:12,first:38,second:0});
});

test('only the chosen records contribute to progress, tags and evidence', () => {
  assert.deepEqual(progress(['a','b'], {
    a:{verdict:'uncertain',tags:['foo'],evidence:[1]},
    b:{tags:['bar','foo'],evidence_quotes:[{message:0,quote:'example'}]},
    c:{verdict:'yes',tags:['other']},
  }), {judged:1,evidence:2,tags:[['foo',2],['bar',1]]});
});

test('mixed-label cases travel together, and unnamed rows are independent', () => {
  const rows = ['x','x','y','y',undefined,undefined].map((name,i) => ({case:name, positive:i%2===0, scores:[i]}));
  const sample = caseSampler(rows), random = seededRandom(12);
  assert.equal(sample.count,4);
  const weights = new Uint32Array(rows.length);
  let changed = false;
  for (let i=0;i<50;i++) {
    sample.draw(weights,random);
    assert.equal(weights[0],weights[1]);
    assert.equal(weights[2],weights[3]);
    assert.equal(weights[0]+weights[2],2);
    if (weights[0] !== 1) changed = true;
  }
  assert.ok(changed);
});

test('duplicating every record as a repeat preserves clustered detection intervals', () => {
  const rows = Array.from({length:30},(_,i) => ({case:String(i), positive:i%2===0,scores:[i%7]}));
  const options = {limit:0.2, cutoff:3,draws:100};
  const original = bootstrapRoc(rows,options).judges[0].detection;
  const repeated = bootstrapRoc(rows.flatMap(row => [row,row,row]),options).judges[0].detection;
  assert.notEqual(original.low,null);
  assert.deepEqual(repeated,original);
  const single = rows.map(row => ({...row, case:String(row.positive)}));
  assert.equal(bootstrapRoc(single,options).judges[0].detection.low,null);
});

test('portable comparisons may include more records than the review queue, all from the bound dataset', () => {
  const binding = {loupe_sha256:'digest',loupe_revision:'revision'}, known = new Set(['a','b']);
  const comparison = {ids:['b','a'], names:['One','Two'], budget:'10%', positive:'yes', negative:'no', file:false,
    monitors:[{name:'One',combine:'median'},{name:'Two',combine:'1'}]};
  const item = {binding, ids:['a'], name:'Queue', filters:'', context:'', draft:'', position:'#a', population:2, seed:3, comparison};
  const parse = change => importedSelection({...item,...change},known,binding);
  assert.deepEqual(parse({}).comparison,comparison);
  for (const change of [{ids:['a','a']},{position:'https://example.org/'},{seed:-1},{binding:{}},
    {comparison:{...comparison,ids:['c']}},{comparison:{...comparison,monitors:[null,null]}}]) {
    assert.throws(() => parse(change));
  }
});
