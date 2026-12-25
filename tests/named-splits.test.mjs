import {test} from 'node:test';
import assert from 'node:assert/strict';
import {checkProblems, namedSplitOptions, splitCheck, splitParts} from '../web/named-splits.mjs';

const map = (parts, sha256 = 'one') => ({rows: Object.values(parts).reduce((a, b) => a + b, 0), parts, sha256});
const check = (parts, more = {}) => ({matched: Object.values(parts).reduce((a, b) => a + b, 0), missing: 0, ambiguous: 0, repeated: 0,
  parts, map_sha256: 'one', ...more});

test('the filter offers each part of each readable split, and the whole split when it has several parts', () => {
  const options = namedSplitOptions([
    {handle: 'S-heldout', file: 'a.csv', map: map({test: 3})},
    {handle: 'S-cut', file: 'b.csv', map: map({train: 2, val: 1})},
    {handle: 'S-broken', file: 'c.csv', error: 'No map file c.csv'},
  ]);
  assert.deepEqual(options, [
    {value: 'S-heldout:test', label: 'S-heldout · test'},
    {value: 'S-cut', label: 'S-cut · every part'},
    {value: 'S-cut:train', label: 'S-cut · train'},
    {value: 'S-cut:val', label: 'S-cut · val'},
  ]);
  assert.deepEqual(namedSplitOptions(undefined), []);
});

test('a split uses the open dataset\'s check, or else the one its count recorded, and says when that is stale', () => {
  const split = {handle: 'S-cut', file: 'b.csv', map: map({train: 2})};
  const stats = {named_splits: {'S-cut': check({train: 2})}};
  assert.deepEqual(splitCheck(split, stats), {check: stats.named_splits['S-cut'], from: 'count', stale: ''});
  assert.match(splitCheck(split, stats, false).stale, /another version/);
  assert.match(splitCheck({...split, map: map({train: 2}, 'two')}, stats).stale, /map file changed/);
  const open = check({train: 1});
  assert.equal(splitCheck({...split, check: open}, stats, false).check, open);
  assert.equal(splitCheck({...split, check: open}, stats, false).stale, '');
  assert.deepEqual(splitCheck(split, {}), {check: null, from: '', stale: ''});
});

test('each part compares the card, the map file, and the data, and flags what disagrees', () => {
  const split = {handle: 'S-cut', file: 'b.csv', parts: {train: 2, val: 2, dev: 1}, map: map({train: 2, val: 1, extra: 1})};
  const rows = splitParts(split, check({train: 1, val: 1, extra: 1}));
  assert.deepEqual(rows.map(row => [row.part, row.expected, row.inMap, row.matched, row.mapDiffers, row.dataDiffers]), [
    ['train', 2, 2, 1, false, true],
    ['val', 2, 1, 1, true, false],
    ['dev', 1, 0, 0, true, false],
    ['extra', null, 1, 1, false, false],
  ]);
  // Without a map or a check there is nothing to compare with.
  assert.deepEqual(splitParts({handle: 'x', file: 'x.csv', parts: {test: 4}}, null),
    [{part: 'test', expected: 4, inMap: null, matched: null, mapDiffers: false, dataDiffers: false}]);
});

test('a check says how many rows match no record, several records, or a record named before', () => {
  assert.deepEqual(checkProblems(null), []);
  assert.deepEqual(checkProblems(check({test: 2})), []);
  assert.deepEqual(checkProblems(check({test: 2}, {missing: 2, missing_ids: ['a', 'b'], ambiguous: 1, repeated: 3})), [
    '2 map rows match no record, such as a, b.',
    '1 map row matches records in more than one of the dataset’s splits. A split column in the map file chooses one.',
    '3 map rows name a record that an earlier row already named.',
  ]);
});
