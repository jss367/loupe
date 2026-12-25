import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {splitFrames, frameName, CARRIED_KINDS} from '../web/overview-flow.mjs';

const t = (source, target, count, lane) => ({source, target, count, ...(lane === undefined ? {} : {lane})});

test('a frame that follows items through several stages plays one move per part, lanes side by side', () => {
  const frame = {label:'Score', transfers:[
    t('items', 'judge', 8, 'A'), t('judge', 'report', 8, 'A'), t('report', 'scorer', 8, 'A'), t('scorer', undefined, 4, 'A'),
    t('items', 'judge', 6, 'B'), t('judge', 'report', 6, 'B'),
  ], marks:[
    {stage:'judge', text:'8 calls', lane:'A'}, {stage:'scorer', text:'0.6', lane:'A'}, {stage:'prompt', text:'best 0.6', lane:'A'},
  ]};
  const parts = splitFrames([frame]);
  assert.deepEqual(parts.map(p => p.transfers.map(x => x.lane + ':' + x.source + '>' + (x.target ?? ''))), [
    ['A:items>judge', 'B:items>judge'], ['A:judge>report', 'B:judge>report'], ['A:report>scorer'], ['A:scorer>'],
  ]);
  assert.deepEqual(parts.map(p => p.marks.map(m => m.text)), [['8 calls'], [], ['0.6'], ['best 0.6']]);
  assert.deepEqual(parts.map(p => [p.frame, p.part, p.parts, p.label]), [[0, 1, 4, 'Score'], [0, 2, 4, 'Score'],
    [0, 3, 4, 'Score'], [0, 4, 4, 'Score']]);
  assert.equal(frameName(parts, 2), 'Frame 1 of 1 · move 3 of 4');
});

test('a transfer waits only on its own lane, and a move from a stage to itself starts nothing', () => {
  const [one] = splitFrames([{label:'Lanes', transfers:[t('a', 'b', 1, 'X'), t('b', 'c', 1, 'Y')]}]);
  assert.equal(one.parts, 1);
  const parts = splitFrames([{label:'Again', transfers:[t('a', 'a', 3), t('a', 'b', 3)]}]);
  assert.equal(parts.length, 1);
});

test('a frame that is already one move, or whose moves wait on each other in a circle, stays whole', () => {
  const frames = [
    {label:'Simple', transfers:[t('a', 'b', 2)], marks:[{stage:'b', text:'two'}]},
    {label:'Circle', transfers:[t('a', 'b', 2), t('b', 'a', 2)]},
    {label:'Chain', transfers:[t('a', 'b', 2), t('b', 'c', 2)]},
  ];
  const parts = splitFrames(frames);
  assert.deepEqual(parts.map(p => [p.label, p.part, p.parts]), [['Simple', 1, 1], ['Circle', 1, 1], ['Chain', 1, 2],
    ['Chain', 2, 2]]);
  assert.deepEqual(parts[0].marks, [{stage:'b', text:'two'}]);
  assert.equal(frameName(parts, 0), 'Frame 1 of 3');
  assert.equal(frameName(parts, 3), 'Frame 3 of 3 · move 2 of 2');
});

test('a long chain recorded in reverse order splits without comparing every pair of moves', () => {
  const length = 5000;
  const transfers = Array.from({length}, (_, i) => t('s' + (length - 1 - i), 's' + (length - i), 1));
  const started = performance.now();
  const parts = splitFrames([{label:'Long', transfers}]);
  assert.ok(performance.now() - started < 1000);
  assert.equal(parts.length, length);
  assert.deepEqual(parts.map(p => p.transfers.map(x => x.source)), Array.from({length}, (_, i) => ['s' + i]));
  const circle = [...transfers, t('s' + length, 's0', 1)];
  assert.deepEqual(splitFrames([{label:'Circle', transfers:circle}]).map(p => p.parts), [1]);
});

test('a frame split into many parts hands out its moves without scanning them once per part', () => {
  const length = 40000;
  const transfers = Array.from({length}, (_, i) => t('s' + (length - 1 - i), 's' + (length - i), 1));
  const started = performance.now();
  const parts = splitFrames([{label:'Long', transfers}]);
  assert.ok(performance.now() - started < 2000);
  assert.equal(parts.length, length);
  assert.ok(parts.every((p, i) => p.transfers.length === 1 && p.transfers[0].source === 's' + i));
});

test('a frame with very many moves and marks splits without spreading them or scanning moves once per mark', () => {
  const wide = [...Array.from({length:200000}, () => t('a', 'b', 1)), t('b', 'c', 1)];
  assert.deepEqual(splitFrames([{label:'Wide', transfers:wide}]).map(p => p.transfers.length), [200000, 1]);
  const length = 10000;
  const transfers = Array.from({length}, (_, i) => t('s' + (length - 1 - i), 's' + (length - i), 1, 'A'));
  const marks = Array.from({length}, (_, i) => i % 2 ? {stage:'s' + (i + 1), text:String(i)}
    : {stage:'s' + (i + 1), text:String(i), lane:'A'});
  marks.push({stage:'s1', text:'other lane', lane:'B'});
  const started = performance.now();
  const parts = splitFrames([{label:'Marked', transfers, marks}]);
  assert.ok(performance.now() - started < 2000);
  assert.ok(parts.slice(0, -1).every((p, i) => p.marks.length === 1 && p.marks[0].text === String(i)));
  assert.deepEqual(parts.at(-1).marks.map(m => m.text), [String(length - 1), 'other lane']);
});

test('the page and the server accept the same names for what a count carries', () => {
  const source = readFileSync(new URL('../loupe_core/runs/overview_counts.py', import.meta.url), 'utf8');
  const names = source.match(/^CARRIED_KINDS = \((.*)\)$/m)[1].match(/"[^"]+"/g).map(name => name.slice(1, -1));
  assert.deepEqual(names, [...CARRIED_KINDS.keys()]);
});
