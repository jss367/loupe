import {test} from 'node:test';
import assert from 'node:assert/strict';
import {formatDuration, parseTime, spanRows, stepGraph, timeTicks, trajectorySteps} from '../web/structure-model.mjs';

const call = (id, name) => ({id, function: {name, arguments: '{}'}});

test('without spans, each assistant message and tool call is one step, timed by the messages', () => {
  const messages = [
    {role: 'user', content: 'Go.', timestamp: '2026-01-01T00:00:00Z'},
    {role: 'assistant', model: 'model-a', content: '', tool_calls: [call('c1', 'search'), call('c2', 'read')], timestamp: '2026-01-01T00:00:02Z'},
    {role: 'tool', tool_call_id: 'c1', content: 'x', timestamp: '2026-01-01T00:00:03Z'},
    {role: 'tool', tool_call_id: 'c2', content: 'y', timestamp: '2026-01-01T00:00:05Z'},
    {role: 'assistant', name: 'planner', content: 'Done.', timestamp: '2026-01-01T00:00:06Z'},
  ];
  const steps = trajectorySteps({messages}, messages);
  assert.equal(steps.source, 'messages');
  assert.equal(steps.timed, true);
  assert.deepEqual(steps.roots.map(node => [node.span.name, node.span.kind, node.span.message]),
    [['model-a', 'model', 1], ['search', 'tool', 1], ['read', 'tool', 1], ['planner', 'model', 4]]);
  const [first, search, read, last] = steps.roots.map(node => node.span);
  assert.equal(first.end - first.start, 2000);
  assert.equal(search.end - search.start, 1000);
  assert.equal(read.end - read.start, 3000);
  assert.equal(last.end - last.start, 1000);
  assert.equal(steps.end - steps.begin, 6000);
});

test('one message without a timestamp leaves the steps untimed', () => {
  const stamped = second => ({timestamp: '2026-01-01T00:00:0' + second + 'Z'});
  for (const messages of [
    [{role: 'assistant', content: 'a', ...stamped(0)}, {role: 'assistant', content: 'b'}],
    // An unstamped tool result or user message would make a duration up too.
    [{role: 'assistant', content: '', tool_calls: [call('c1', 'search')], ...stamped(0)}, {role: 'tool', tool_call_id: 'c1', content: 'x'}],
    [{role: 'assistant', content: 'a', ...stamped(0)}, {role: 'user', content: 'Go on.'}, {role: 'assistant', content: 'b', ...stamped(5)}],
  ]) {
    const steps = trajectorySteps({messages}, messages);
    assert.equal(steps.timed, false);
    assert.ok(steps.spans.every(span => span.start === null && span.end === null));
  }
});

test('a chain of the most spans a record can have opens without exhausting the call stack', () => {
  const messages = [];
  const spans = Array.from({length: 5000}, (_, index) => ({id: 's' + index, parent: index ? 's' + (index - 1) : null, name: 'step', kind: 'agent', start: index, tokens: 1}));
  const steps = trajectorySteps({messages, spans}, messages);
  assert.equal(steps.depth, 5000);
  assert.equal(steps.timed, true);
  assert.equal(steps.tokens, 1);
  // The outermost step lasts until the innermost one, which starts at 4,999 seconds.
  assert.equal(steps.roots[0].span.end, 4999000);
  assert.equal(spanRows(steps.roots).length, 5000);
  assert.equal(stepGraph(steps.roots, {aggregate: true}).nodes.length, 1);
  assert.equal(stepGraph(steps.roots, {aggregate: false}).truncated, true);
});

test('a record’s spans nest, link to messages, and skip what cannot be read', () => {
  const messages = [
    {role: 'user', content: 'Go.'},
    {role: 'assistant', id: 'msg-2', content: '', tool_calls: [call('c9', 'bash')]},
    {role: 'tool', tool_call_id: 'c9', content: 'ok'},
  ];
  const spans = [
    {id: 'root', name: 'team', kind: 'agent', start: 0, end: 10},
    {id: 'think', parent: 'root', name: 'model-b', kind: 'model', start: 1, end: 4, message_id: 'msg-2', tokens: 120},
    {id: 'act', parent: 'root', kind: 'tool', start: 4, tool_call_id: 'c9', error: {message: 'Timed out'}},
    {id: 'note', parent: 'root', name: 'summary', start: 9, end: 9.5, message: 3, tokens: 30},
    {id: 'orphan', parent: 'missing', name: 'late', start: 11, end: 12},
    {id: 'root', name: 'duplicate'},
    {name: 'no id'},
    {id: 'a', parent: 'b', name: 'loop', start: 13, end: 14},
    {id: 'b', parent: 'a', name: 'loop', start: 13, end: 14},
  ];
  const steps = trajectorySteps({messages, spans}, messages);
  assert.equal(steps.source, 'record');
  assert.equal(steps.skipped, 2);
  assert.deepEqual(steps.roots.map(node => node.span.id), ['root', 'orphan', 'a']);
  const root = steps.roots[0];
  assert.deepEqual(root.children.map(node => [node.span.name, node.span.message]), [['model-b', 1], ['tool', 1], ['summary', 2]]);
  // A span without an end lasts until its last child ends, or no time at all.
  assert.equal(root.children[1].span.end, root.children[1].span.start);
  assert.equal(root.children[1].span.error, 'Timed out');
  assert.equal(steps.tokens, 150);
  assert.equal(steps.errors, 1);
  assert.equal(steps.depth, 2);
  // A cycle of parents makes the first span met a top-level step.
  assert.deepEqual(steps.roots[2].children.map(node => node.span.id), ['b']);
});

test('collapsed spans hide their children from the rows', () => {
  const messages = [];
  const spans = [{id: 'p', name: 'p'}, {id: 'c', parent: 'p', name: 'c'}, {id: 'q', name: 'q'}];
  const {roots} = trajectorySteps({messages, spans}, messages);
  assert.deepEqual(spanRows(roots).map(node => node.span.id), ['p', 'c', 'q']);
  assert.deepEqual(spanRows(roots, new Set(['p'])).map(node => node.span.id), ['p', 'q']);
});

test('the aggregated graph has one node per kind and name, and a loop of steps becomes a cycle', () => {
  const messages = [];
  const names = ['plan', 'search', 'read', 'search', 'read', 'read', 'answer'];
  const spans = [{id: 'agent', name: 'agent', kind: 'agent'},
    ...names.map((name, index) => ({id: 's' + index, parent: 'agent', name, kind: name === 'plan' || name === 'answer' ? 'model' : 'tool'}))];
  const {roots} = trajectorySteps({messages, spans}, messages);
  const graph = stepGraph(roots, {aggregate: true});
  assert.deepEqual(graph.nodes.map(node => [node.name, node.spans.length]), [['agent', 1], ['plan', 1], ['search', 2], ['read', 3], ['answer', 1]]);
  const edges = Object.fromEntries(graph.edges.map(edge => [edge.from.split('\u0000')[1] + '>' + edge.to.split('\u0000')[1], [edge.count, edge.direction, edge.calls]]));
  assert.deepEqual(edges, {
    'agent>plan': [1, 'forward', true], 'plan>search': [1, 'forward', false], 'search>read': [2, 'forward', false],
    'read>search': [1, 'back', false], 'read>read': [1, 'self', false], 'read>answer': [1, 'forward', false],
  });
  const unrolled = stepGraph(roots, {aggregate: false});
  assert.equal(unrolled.nodes.length, 8);
  assert.ok(unrolled.edges.every(edge => edge.direction === 'forward' && edge.count === 1));
  assert.equal(stepGraph(roots, {aggregate: false, limit: 3}).truncated, true);
});

test('times, durations, and ticks', () => {
  assert.equal(parseTime(1.5), 1500);
  assert.equal(parseTime('2026-01-01T00:00:00.250Z'), Date.UTC(2026, 0, 1, 0, 0, 0, 250));
  assert.equal(parseTime(''), null);
  assert.equal(parseTime('soon'), null);
  assert.equal(formatDuration(0), '0 ms');
  assert.equal(formatDuration(340), '340 ms');
  assert.equal(formatDuration(1500), '1.5 s');
  assert.equal(formatDuration(42000), '42 s');
  assert.equal(formatDuration(192000), '3 min 12 s');
  assert.equal(formatDuration(3840000), '1 h 4 min');
  assert.deepEqual(timeTicks(1000), [0, 200, 400, 600, 800, 1000]);
  assert.deepEqual(timeTicks(0), [0]);
});
