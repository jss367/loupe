import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DIAGRAM_SCALE, STAGE_SIZE, cropView, fitScale, layoutStages, scrollToShow, stageConnections, stageLabel,
  teamColors} from '../web/stage-diagram.mjs';

// The numbers in a path, in order.
const numbers = path => path.match(/-?[\d.]+/g).map(Number);

test('a team takes the color its file declares, and otherwise the next color of the palette', () => {
  const stages = [{id:'a', group:'Debaters'}, {id:'b', group:'Judges'}, {id:'c', group:'Debaters'}, {id:'d'},
    {id:'e', group:'  '}, {id:'f', group:7}, {id:'g', group:'Auditors'}];
  const plain = teamColors(stages);
  assert.deepEqual([...plain.keys()], ['Debaters', 'Judges', 'Auditors']);
  assert.equal(new Set(plain.values()).size, 3);
  for (const color of plain.values()) assert.match(color, /^#[0-9a-f]{6}$/);
  const declared = teamColors(stages, {Judges:'#123ABC', Debaters:'red', Auditors:null});
  assert.equal(declared.get('Judges'), '#123ABC');
  // A color that isn't six hex digits is ignored, and the team keeps its place in the palette.
  assert.equal(declared.get('Debaters'), plain.get('Debaters'));
  assert.equal(declared.get('Auditors'), plain.get('Auditors'));
  // A team named like a built-in property takes no color from the object's prototype.
  assert.match(teamColors([{id:'a', group:'constructor'}], {}).get('constructor'), /^#[0-9a-f]{6}$/);
});

test('a stage shows its label, or its ID when the label is missing or blank', () => {
  assert.equal(stageLabel({id:'judge', label:'Judge'}), 'Judge');
  assert.equal(stageLabel({id:'judge', label:' '}), 'judge');
  assert.equal(stageLabel({id:'judge'}), 'judge');
});

test('connections come from each stage, and the one that closes a cycle is a loop', () => {
  const stages = [
    {id:'question', next:['debater', {to:'judge', label:'Asks', description:'The question goes to the judge.'}, 'missing', 'debater']},
    {id:'debater', next:['judge']},
    {id:'judge', next:['question', {to:'judge', loop:true}]},
    {id:'alone'},
  ];
  const edges = stageConnections(stages);
  assert.deepEqual(edges.map(edge => [edge.from, edge.to, edge.loop]), [
    ['question', 'debater', false], ['question', 'judge', false], ['debater', 'judge', false],
    ['judge', 'question', true], ['judge', 'judge', true]]);
  assert.equal(edges[1].label, 'Asks');
  assert.equal(edges[1].description, 'The question goes to the judge.');
  // A cycle that every connection leaves unmarked still has exactly one loop.
  const ring = stageConnections([{id:'a', next:['b']}, {id:'b', next:['c']}, {id:'c', next:['a']}]);
  assert.deepEqual(ring.filter(edge => edge.loop).map(edge => edge.from + '>' + edge.to), ['c>a']);
});

test('stages that all declare where they go are drawn as declared', () => {
  const stages = [{id:'a', position:[10, 20], next:[{to:'b', path:'M160 50 H200'}]}, {id:'b', position:[200, 20]}];
  const layout = layoutStages(stages, stageConnections(stages));
  assert.equal(layout.declared, true);
  assert.deepEqual(layout.at.get('b'), {x:200, y:20});
  assert.deepEqual(layout.paths, ['M160 50 H200']);
});

test('one stage without a position, or one connection without a usable path, lays the whole diagram out', () => {
  const stages = [{id:'a', position:[10, 20], next:[{to:'b', path:'M160 50 H200'}]}, {id:'b'}];
  assert.equal(layoutStages(stages, stageConnections(stages)).declared, false);
  for (const path of [undefined, 7, '', 'H200', 'M0 0 <script>']) {
    const placed = [{id:'a', position:[10, 20], next:[{to:'b', path}]}, {id:'b', position:[200, 20]}];
    assert.equal(layoutStages(placed, stageConnections(placed)).declared, false, String(path));
  }
  assert.equal(layoutStages([{id:'a', position:[1, 'two']}], []).declared, false);
});

test('the layout puts each stage one column right of its latest input and loops above the stages', () => {
  const stages = [{id:'question', next:['a', 'b']}, {id:'a', next:['judge']}, {id:'b', next:['judge']},
    {id:'judge', next:[{to:'question', loop:true}]}];
  const edges = stageConnections(stages);
  const {at, paths} = layoutStages(stages, edges);
  assert.equal(at.get('a').x, at.get('b').x);
  assert.ok(at.get('question').x < at.get('a').x && at.get('a').x < at.get('judge').x);
  assert.ok(at.get('a').y + STAGE_SIZE.height < at.get('b').y);
  assert.equal(paths.length, edges.length);
  // The loop's highest run is above every stage, and a forward connection leaves its stage's right edge.
  const top = Math.min(...[...at.values()].map(place => place.y));
  const loop = numbers(paths[edges.findIndex(edge => edge.loop)]);
  assert.ok(Math.min(loop[3], loop[5]) < top);
  assert.equal(numbers(paths[0])[0], at.get('question').x + STAGE_SIZE.width);
});

// The straight runs of a laid-out path, each as [x1, y1, x2, y2].
function runs(path) {
  const found = [];
  let x = 0, y = 0;
  for (const [, command, values] of path.matchAll(/([MHV])([^MHV]*)/g)) {
    const [first, second] = values.trim().split(/\s+/).map(Number);
    const [nextX, nextY] = command === 'M' ? [first, second] : command === 'H' ? [first, y] : [x, first];
    if (command !== 'M' && (nextX !== x || nextY !== y)) found.push([x, y, nextX, nextY]);
    [x, y] = [nextX, nextY];
  }
  return found;
}
// Whether a run passes through the inside of the stage whose top left corner is `corner`.
const passes = ([x1, y1, x2, y2], corner) => Math.max(x1, x2) > corner.x && Math.min(x1, x2) < corner.x + STAGE_SIZE.width
  && Math.max(y1, y2) > corner.y && Math.min(y1, y2) < corner.y + STAGE_SIZE.height;
// How much of their length two runs share.
function shared([ax1, ay1, ax2, ay2], [bx1, by1, bx2, by2]) {
  const overlap = (a1, a2, b1, b2) => Math.max(0, Math.min(Math.max(a1, a2), Math.max(b1, b2)) - Math.max(Math.min(a1, a2), Math.min(b1, b2)));
  if (ay1 === ay2 && by1 === by2 && ay1 === by1) return overlap(ax1, ax2, bx1, bx2);
  if (ax1 === ax2 && bx1 === bx2 && ax1 === bx1) return overlap(ay1, ay2, by1, by2);
  return 0;
}
// A connection that the layout sent through a lane leaves the top or bottom edge of its stage, so it starts upright.
const inLane = path => /^M[\d.]+ [\d.]+ V/.test(path);
// Check a laid-out diagram: no connection passes through a stage other than the two it joins, and a connection in a
// lane shares no part of its path with another connection. Returns the layout with the connections' names.
function checkLayout(stages) {
  const edges = stageConnections(stages), {at, paths} = layoutStages(stages, edges);
  const names = edges.map(edge => edge.from + ' → ' + edge.to);
  edges.forEach((edge, i) => {
    for (const [id, corner] of at) if (id !== edge.from && id !== edge.to)
      assert.ok(!runs(paths[i]).some(run => passes(run, corner)), names[i] + ' passes through ' + id + ': ' + paths[i]);
    if (inLane(paths[i])) paths.forEach((other, j) => {
      if (j !== i) for (const run of runs(paths[i])) for (const theirs of runs(other))
        assert.equal(shared(run, theirs), 0, names[i] + ' runs along ' + names[j] + ': ' + paths[i] + ' and ' + other);
    });
  });
  return {at, paths: new Map(names.map((name, i) => [name, paths[i]]))};
}

test('a connection past a stage in its own row takes a lane above the row and meets no stage in between', () => {
  const {at, paths} = checkLayout([{id:'examples', next:['model', 'scorer']}, {id:'model', next:['scorer']}, {id:'scorer'}]);
  assert.equal(new Set([...at.values()].map(place => place.y)).size, 1);
  const top = at.get('model').y, skip = paths.get('examples → scorer');
  // It leaves the top edge of its stage, runs above the row, and comes down onto the top edge of its target.
  assert.ok(inLane(skip));
  const [up, across, down] = runs(skip);
  assert.deepEqual([up[1], down[3]], [top, top - 2]);
  assert.ok(across[1] < top && across[1] === across[3]);
  assert.ok(up[0] > at.get('examples').x && up[0] < at.get('examples').x + STAGE_SIZE.width);
  assert.ok(down[0] > at.get('scorer').x && down[0] < at.get('scorer').x + STAGE_SIZE.width);
  // The two connections it used to cover keep the straight line between their stages, which is now theirs alone.
  for (const name of ['examples → model', 'model → scorer']) {
    assert.ok(!inLane(paths.get(name)));
    assert.ok(runs(paths.get(name)).every(run => run[1] === top + STAGE_SIZE.height / 2 && run[3] === run[1]), name);
  }
});

test('connections that pass the same stages take a lane each, with the loops above them', () => {
  const {at, paths} = checkLayout([{id:'a', next:['b', 'c', 'd', 'e']}, {id:'b', next:['c', 'd', 'e']}, {id:'c', next:['d', 'e']},
    {id:'d', next:['e', {to:'a', loop:true}, {to:'b', loop:true}]}, {id:'e'}]);
  const top = at.get('a').y;
  const lanes = [...paths].filter(([, path]) => inLane(path));
  assert.deepEqual(lanes.map(([name]) => name), ['a → c', 'a → d', 'a → e', 'b → d', 'b → e', 'c → e']);
  const heights = lanes.map(([, path]) => runs(path)[1][1]);
  assert.equal(new Set(heights).size, lanes.length);
  // Each end has its own point on its stage's top edge.
  const ends = lanes.flatMap(([, path]) => [runs(path)[0][0], runs(path).at(-1)[0]]);
  assert.equal(new Set(ends).size, ends.length);
  // The loops keep the top of the diagram, and every lane is under them and above the stages.
  const loops = ['d → a', 'd → b'].map(name => Math.min(...runs(paths.get(name)).map(run => run[1])));
  for (const height of heights) assert.ok(height > Math.max(...loops) && height < top);
});

test('a connection past a stage to another row runs between the rows, and one with a clear way stays straight', () => {
  const stages = [{id:'a', next:['b', 'c', 'e', 'k']}, {id:'b', next:['d']}, {id:'c', next:['e']}, {id:'d'}, {id:'e'},
    {id:'f', next:['g', 'd']}, {id:'g', next:['h']}, {id:'h'}, {id:'i', next:['g', 'j', 'd']}, {id:'j', next:['k']}, {id:'k'},
    {id:'l', next:['m']}, {id:'m', next:['n']}, {id:'n'}, {id:'o', next:['g']}, {id:'p', next:['m', 'n']}];
  const {at, paths} = checkLayout(stages);
  const below = id => at.get(id).y + STAGE_SIZE.height;
  // Down one row: out of the bottom edge and onto the top edge of the target.
  assert.deepEqual([runs(paths.get('a → e'))[0][1], runs(paths.get('a → e')).at(-1)[3]], [below('a'), at.get('e').y - 2]);
  // Up one row, and up two rows with a turn between the columns: out of the top edge and onto the bottom edge.
  for (const name of ['f → d', 'i → d']) {
    const [first, last] = [runs(paths.get(name))[0], runs(paths.get(name)).at(-1)];
    assert.deepEqual([first[1], last[3]], [at.get(name[0]).y, below('d') + 2], name);
  }
  assert.equal(runs(paths.get('f → d')).length, 3);
  assert.equal(runs(paths.get('i → d')).length, 5);
  assert.equal(runs(paths.get('a → k')).length, 5);
  // The rows move apart to hold the lanes between them, and rows with no lanes between them keep the usual gap.
  assert.ok(at.get('c').y - below('a') > at.get('m').y - below('j'));
  // Nothing sits in the row of `p` before `n`, two columns on, so that connection still leaves its stage's side.
  assert.ok(at.get('n').x - at.get('p').x > 2 * STAGE_SIZE.width);
  assert.ok(!inLane(paths.get('p → n')));
  assert.equal(numbers(paths.get('p → n'))[0], at.get('p').x + STAGE_SIZE.width);
});

test('no laid-out connection passes through a stage, whatever the stages declare', () => {
  // A fixed sequence of numbers, so every run checks the same diagrams.
  let seed = 7;
  const random = below => {
    seed = seed + 0x6D2B79F5 | 0;
    let mixed = Math.imul(seed ^ seed >>> 15, 1 | seed);
    mixed = mixed + Math.imul(mixed ^ mixed >>> 7, 61 | mixed) ^ mixed;
    return ((mixed ^ mixed >>> 14) >>> 0) % below;
  };
  let lanes = 0;
  for (let round = 0; round < 300; round++) {
    const count = 3 + random(8), kinds = ['model', 'prompt', 'data', 'process', undefined];
    const stages = Array.from({length: count}, (_, i) => ({id:'s' + i, kind: kinds[random(kinds.length)], next: []}));
    for (const [i, stage] of stages.entries()) for (let links = random(4); links > 0; links--) {
      const to = random(count);
      if (to !== i) stage.next.push(random(6) ? 's' + to : {to:'s' + to, loop:true});
    }
    lanes += [...checkLayout(stages).paths.values()].filter(inLane).length;
  }
  assert.ok(lanes > 100, String(lanes));
});

test('a laid-out connection starts and ends on the outline of a rounded or slanted stage', () => {
  const plain = [{id:'a', next:['b']}, {id:'b'}];
  const shaped = [{id:'a', kind:'data', next:['b']}, {id:'b', kind:'data'}];
  const [straight] = layoutStages(plain, stageConnections(plain)).paths;
  const [slanted] = layoutStages(shaped, stageConnections(shaped)).paths;
  // At half its height a data stage's slanted sides are 4.5 inside its box.
  assert.equal(numbers(slanted)[0], numbers(straight)[0] - 4.5);
  assert.equal(numbers(slanted).at(-1), numbers(straight).at(-1) + 4.5);
});

test('stages without connections sit in a grid in file order', () => {
  const stages = Array.from({length:7}, (_, i) => ({id:'s' + i}));
  const {at} = layoutStages(stages, []);
  assert.equal(at.get('s0').y, at.get('s4').y);
  assert.ok(at.get('s5').y > at.get('s0').y);
  assert.equal(at.get('s5').x, at.get('s0').x);
});

test('the diagram scales to its space between its smallest readable size and its largest', () => {
  assert.equal(fitScale(1000, 1000), 1);
  assert.equal(fitScale(850, 1000), 0.85);
  assert.equal(fitScale(300, 1000), DIAGRAM_SCALE.min);
  assert.equal(fitScale(5000, 1000), DIAGRAM_SCALE.max);
  // Before the page is laid out there is no width to fit.
  assert.equal(fitScale(0, 1000), 1);
  assert.equal(fitScale(1000, 0), 1);
});

test('hiding stages crops the frame by the room they took and keeps its margins', () => {
  const box = (x, y) => ({x, y, width:150, height:60});
  const all = [box(10, 20), box(400, 20), box(10, 300)];
  const full = [0, -10, 570, 400];
  assert.deepEqual(cropView(full, all, all), full);
  assert.deepEqual(cropView(full, all, [all[0], all[1]]), [0, -10, 570, 120]);
  assert.deepEqual(cropView(full, all, [all[1]]), [390, -10, 180, 120]);
  assert.deepEqual(cropView(full, all, []), full);
});

test('the page scrolls just far enough to show the start of the panel', () => {
  // In view already: no scroll.
  assert.equal(scrollToShow({top:200, height:300}, 80, 900), 0);
  // Below the window: its first 320px come into view, and the diagram above stays as far as it can.
  assert.equal(scrollToShow({top:880, height:1200}, 80, 900), 300);
  // A short panel comes into view whole.
  assert.equal(scrollToShow({top:880, height:100}, 80, 900), 80);
  // Never so far that the panel's top goes under the page header.
  assert.equal(scrollToShow({top:200, height:1200}, 80, 400), 120);
  // Above the window, behind the header: back down to it.
  assert.equal(scrollToShow({top:-50, height:300}, 80, 900), -130);
});
