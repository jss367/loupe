import {test} from 'node:test';
import assert from 'node:assert/strict';
import {activeAt, frameAt, packSpans, seriesAt, timeText, timeTicks, timelineModel} from '../web/run-timeline.mjs';

const span = (label, start, end, waited_from) => ({stage:'train', label, start, end, ...(waited_from === undefined ? {} : {waited_from})});

test('spans that overlap take separate rows, counting the time each one waited', () => {
  const {rows, placed} = packSpans([span('b', 2, 4), span('a', 0, 2), span('c', 3, 5, 1), span('d', 4, 6)]);
  assert.equal(rows, 2);
  assert.deepEqual(placed.map(({span, row}) => span.label + row), ['a0', 'c1', 'b0', 'd0']);
  assert.deepEqual(packSpans([]), {rows:0, placed:[]});
});

test('the model covers every time the replay names and keeps the stages in the run’s order', () => {
  const replay = {steps:[{at:1}, {at:3}], spans:[{stage:'score', label:'s', start:2, end:9}, span('t', 1, 2, 0.5)],
    series:[{label:'Spend', points:[{at:0, value:0}, {at:12, value:5}]}]};
  const model = timelineModel(replay, [{id:'train'}, {id:'idle'}, {id:'score'}]);
  assert.deepEqual([model.start, model.end], [0, 12]);
  assert.deepEqual(model.groups.map(group => [group.stage, group.rows]), [['train', 1], ['score', 1]]);
  // A replay whose steps have no times has no time axis.
  assert.equal(timelineModel({steps:[{label:'a'}, {label:'b'}]}, []), null);
});

test('a time shows the last frame at or before it', () => {
  const steps = [{at:0}, {at:1}, {at:1}, {at:4}];
  assert.deepEqual([-1, 0, 0.5, 1, 3.9, 4, 99].map(time => frameAt(steps, time)), [0, 0, 0, 2, 2, 3, 3]);
  assert.equal(frameAt([{at:5}], 0), 0);
});

test('a span waits until it starts, runs until it ends, and has ended at its end time', () => {
  const spans = [span('a', 2, 4, 1), span('b', 3, 5)];
  const at = time => activeAt(spans, time).map(({span, state}) => span.label + ':' + state);
  assert.deepEqual(at(0.5), []);
  assert.deepEqual(at(1), ['a:waiting']);
  assert.deepEqual(at(3), ['a:running', 'b:running']);
  assert.deepEqual(at(4), ['b:running']);
  assert.deepEqual(at(5), []);
});

test('ticks fall on round times', () => {
  assert.deepEqual(timeTicks(0, 5.9, 6), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(timeTicks(0.3, 62.1, 8), [10, 20, 30, 40, 50, 60]);
  assert.deepEqual(timeTicks(0, 0.6, 6), [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6]);
  assert.deepEqual(timeTicks(3, 3), [3]);
  assert.equal(timeText(17.256, 'h'), '17.26 h');
  assert.equal(timeText(1200, ''), '1,200');
});

test('a series reads its latest point, and its best so far in the direction it names', () => {
  const points = [{at:1, value:0.4}, {at:2, value:0.6}, {at:3, value:0.5}];
  assert.deepEqual(seriesAt({points}, 0.5), {latest:null, best:null});
  assert.deepEqual(seriesAt({points}, 3), {latest:points[2], best:null});
  assert.equal(seriesAt({points, best:'higher'}, 3).best, points[1]);
  assert.equal(seriesAt({points, best:'lower'}, 2.5).best, points[0]);
});
