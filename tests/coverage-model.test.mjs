// The counting behind the coverage page: several catalog datasets' records by two fields, with each cell split into
// the groups being compared.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DATASET, ENTRY, NAMED, NO_VALUE, axisFields, blocks, cellKey, countOf, entryFields, entryValue, fieldDimension, fieldName, matrix, namedSplits, order, recordFilter,
  splitKeeper, valueText} from '../web/coverage-model.mjs';

// A table as /api/catalog/coverage sends it, from one value per record and field (null for none).
function table(name, entry, label_names, rows) {
  const columns = {};
  for (const name of new Set(rows.flatMap(row => Object.keys(row)))) {
    const values = [];
    const codes = rows.map(row => {
      const value = row[name];
      if (value === null || value === undefined) return -1;
      if (!values.includes(value)) values.push(value);
      return values.indexOf(value);
    });
    columns[name] = {values, codes};
  }
  return {name, entry: {name, ...entry}, records: rows.length, label_names, columns};
}

const training = table('ours', {role: 'training'}, {}, [
  {label: '1', kind: 'exfiltration', tier: 'T2'},
  {label: '1', kind: 'exfiltration', tier: 'T2'},
  {label: '1', kind: 'sabotage', tier: 'T10'},
  {label: '0'},
]);
const held = table('theirs', {role: 'test'}, {0: 'benign', 1: 'scheming'}, [
  {label: '1', kind: 'exfiltration', tier: 'T2'},
  {label: '1', kind: 'access', tier: 'T3'},
  {label: '0', kind: 'access'},
]);
const external = table('external', {role: ['test', 'validation']}, {}, [{label: 'scheming', kind: 'access', tier: 'T3'}]);

test('each cell counts every group, and a group with no records there reads 0', () => {
  const counts = matrix([training, held], {rows: 'kind', cols: 'tier', by: ENTRY + 'role'});
  assert.deepEqual(counts.rows, ['access', 'exfiltration', 'sabotage', null]);
  // Natural order puts T10 after T3, and records without a value come last.
  assert.deepEqual(counts.cols, ['T2', 'T3', 'T10', null]);
  assert.deepEqual(counts.groups, ['test', 'training']);
  const cell = (row, col, group) => countOf(counts.cells.get(cellKey(row, col))?.get(group));
  assert.equal(cell('exfiltration', 'T2', 'training'), 2);
  assert.equal(cell('exfiltration', 'T2', 'test'), 1);
  // Held-out data covers access in T3, which the training data lacks.
  assert.equal(cell('access', 'T3', 'test'), 1);
  assert.equal(cell('access', 'T3', 'training'), 0);
  assert.equal(cell(null, null, 'training'), 1);
  assert.deepEqual(Object.fromEntries(counts.totals.groups), {training: 4, test: 3});
  assert.equal(counts.total, 7);
  // Totals keep the datasets their records come from.
  assert.deepEqual(Object.fromEntries(counts.totals.rows.get('exfiltration').get('test')), {theirs: 1});
});

test('labels are kept by name, so datasets that name them differently can be kept together', () => {
  const counts = matrix([training, held, external], {rows: 'kind', cols: '', by: DATASET, labels: ['1', 'scheming']});
  // Three of ours, two of theirs that it names scheming, and one external.
  assert.equal(counts.total, 6);
  assert.deepEqual(counts.cols, ['']);
  assert.deepEqual(counts.groups, ['external', 'ours', 'theirs']);
  // A list in the catalog field is one group of its own.
  assert.deepEqual(matrix([external], {rows: 'kind', cols: '', by: ENTRY + 'role'}).groups, ['test, validation']);
});

test('a compared dataset without the chosen labels stays a group that counts 0', () => {
  const counts = matrix([training, held, external], {rows: 'kind', cols: '', by: DATASET, labels: ['benign']});
  // Only theirs names a label benign; ours and external keep no records but are still compared.
  assert.deepEqual(counts.groups, ['external', 'ours', 'theirs']);
  assert.equal(counts.total, 1);
  assert.equal(countOf(counts.cells.get(cellKey('access', ''))?.get('ours')), 0);
  assert.equal(counts.totals.groups.get('theirs'), 1);
  assert.deepEqual(matrix([training, held], {rows: 'kind', cols: '', by: ENTRY + 'role', labels: ['benign']}).groups, ['test', 'training']);
});

test('a compared record field keeps every value, even one the chosen labels leave without records', () => {
  const split = table('split', {}, {}, [{label: 'a', kind: 'x', split: 'train'}, {label: 'b', kind: 'x', split: 'test'}, {label: 'a', kind: 'x'}]);
  const counts = matrix([split], {rows: 'kind', cols: '', by: 'split', labels: ['a']});
  assert.deepEqual(counts.groups, ['test', 'train', null]);
  assert.equal(countOf(counts.cells.get(cellKey('x', ''))?.get('test')), 0);
  // The label compared keeps only the chosen labels.
  assert.deepEqual(matrix([split], {rows: 'kind', cols: '', by: 'label', labels: ['a']}).groups, ['a']);
});

test('a record field named like the dataset or a catalog field is read as a record field', () => {
  const odd = table('odd', {role: 'test'}, {}, [{'@dataset': 'v', 'entry:role': 'w', label: 'a'}]);
  assert.equal(fieldDimension('@dataset'), '@@dataset');
  assert.equal(fieldName(fieldDimension('@dataset')), '@dataset');
  assert.equal(fieldName(DATASET), null);
  assert.deepEqual(matrix([odd], {rows: fieldDimension('@dataset'), cols: fieldDimension('entry:role'), by: ''}).rows, ['v']);
  assert.deepEqual(matrix([odd], {rows: fieldDimension('@dataset'), cols: fieldDimension('entry:role'), by: ''}).cols, ['w']);
  assert.deepEqual(matrix([odd], {rows: DATASET, cols: ENTRY + 'role', by: ''}).cols, ['test']);
  assert.deepEqual(recordFilter(odd, {rows: fieldDimension('@dataset'), cols: DATASET, labels: []}, 'v', 'odd').records, {'@dataset': 'v'});
});

test('a record field named like an Object property is read only where a dataset holds it', () => {
  const named = table('named', {}, {}, [{toString: 'a', constructor: 'b', kind: 'x'}]);
  const plain = table('plain', {}, {}, [{kind: 'x'}]);
  const counts = matrix([named, plain], {rows: 'toString', cols: 'constructor', by: 'constructor'});
  assert.deepEqual(counts.rows, ['a', null]);
  assert.deepEqual(counts.cols, ['b', null]);
  assert.deepEqual(counts.groups, ['b', null]);
  assert.equal(countOf(counts.cells.get(cellKey(null, null))?.get(null)), 1);
  // A field named __proto__ filters a cell's records like any other field.
  const filter = recordFilter(plain, {rows: '__proto__', cols: 'kind', labels: []}, 'v', 'x');
  assert.deepEqual(Object.entries(filter.records), [['__proto__', 'v'], ['kind', 'x']]);
});

test('records without a value can be left out, and the count says how many were', () => {
  const counts = matrix([training, held], {rows: 'kind', cols: 'tier', by: '', hideMissing: true});
  assert.equal(counts.missing, 2);
  assert.equal(counts.total, 5);
  assert.ok(!counts.rows.includes(null) && !counts.cols.includes(null));
});

test('several column fields are counted side by side on the same rows', () => {
  const counts = blocks([training, held], {rows: 'kind', cols: ['tier', 'label'], by: ENTRY + 'role'});
  assert.deepEqual(counts.blocks.map(block => block.field), ['tier', 'label']);
  assert.deepEqual(counts.rows, ['access', 'exfiltration', 'sabotage', null]);
  assert.deepEqual(counts.blocks.map(block => block.cols), [['T2', 'T3', 'T10', null], ['0', '1', 'benign', 'scheming']]);
  assert.deepEqual(counts.groups, ['test', 'training']);
  const cell = (block, row, col, group) => countOf(counts.blocks[block].cells.get(cellKey(row, col))?.get(group));
  assert.equal(cell(0, 'exfiltration', 'T2', 'training'), 2);
  assert.equal(cell(1, 'exfiltration', '1', 'training'), 2);
  assert.equal(cell(1, 'access', 'benign', 'test'), 1);
  // Every record is counted once in each block, so the page's row totals are each block's.
  assert.equal(counts.total, 7);
  for (const block of counts.blocks) {
    assert.equal(block.total, 7);
    assert.equal(block.missing, 0);
    assert.equal(countOf(block.totals.rows.get('access').get('test')), countOf(counts.totals.rows.get('access').get('test')));
  }
  // A field chosen twice makes one block.
  assert.equal(blocks([training], {rows: 'kind', cols: ['tier', 'tier'], by: ''}).blocks.length, 1);
});

test('leaving out records without a value leaves each out of the blocks whose field it lacks', () => {
  const counts = blocks([training, held], {rows: 'kind', cols: ['tier', 'label'], by: '', hideMissing: true});
  // Ours has one record without a kind, which every block leaves out.
  assert.equal(counts.missing, 1);
  assert.equal(counts.total, 6);
  assert.ok(!counts.rows.includes(null));
  // Theirs has an access record without a tier, which only the tier block leaves out.
  assert.deepEqual(counts.blocks.map(block => [block.field, block.total, block.missing]), [['tier', 5, 1], ['label', 6, 0]]);
  assert.equal(countOf(counts.blocks[0].totals.rows.get('access').get('')), 1);
  assert.equal(countOf(counts.blocks[1].totals.rows.get('access').get('')), 2);
});

test('one column field or none counts what its matrix counts', () => {
  const choice = {rows: 'kind', by: '', hideMissing: true};
  const one = blocks([training, held], {...choice, cols: ['tier']});
  const alone = matrix([training, held], {...choice, cols: 'tier'});
  assert.deepEqual([one.total, one.missing, one.blocks[0].missing], [alone.total, alone.missing, 0]);
  assert.deepEqual(one.blocks[0].cols, alone.cols);
  const none = blocks([training, held], {...choice, cols: []});
  assert.deepEqual(none.blocks.map(block => [block.field, block.cols]), [['', ['']]]);
  assert.equal(none.total, 6);
});

test('a total\'s records leave out those without a value when the count does', () => {
  const choice = {rows: 'kind', cols: 'tier', by: '', labels: [], hideMissing: true};
  // Theirs has an access record without a tier, which the access total leaves out.
  assert.deepEqual(recordFilter(held, choice, 'access', undefined).records, {kind: 'access', tier: ['T2', 'T3']});
  // Every record of theirs has a kind, so the T3 total needs no kind filter.
  assert.deepEqual(recordFilter(held, choice, undefined, 'T3').records, {tier: 'T3'});
  assert.deepEqual(recordFilter(held, {...choice, hideMissing: false}, 'access', undefined).records, {kind: 'access'});
  // A total over the label keeps only labeled records.
  const partly = table('partly', {}, {}, [{label: 'a', kind: 'x'}, {kind: 'x'}]);
  assert.deepEqual(recordFilter(partly, {rows: 'label', cols: 'kind', by: '', labels: [], hideMissing: true}, undefined, 'x'), {records: {kind: 'x'}, label: 'a', named: '', exact: true, labelExact: true});
  assert.deepEqual(recordFilter(partly, {rows: 'label', cols: 'kind', by: '', labels: []}, undefined, 'x').label, '');
});

test('a label or catalog field named like an Object property is read only where the dataset holds it', () => {
  const odd = table('odd', {}, {}, [{label: 'toString'}, {label: 'constructor'}]);
  assert.deepEqual(matrix([odd], {rows: 'label', cols: '', by: ''}).rows, ['constructor', 'toString']);
  assert.deepEqual(recordFilter(odd, {rows: 'label', cols: '', labels: []}, 'toString', '').label, 'toString');
  assert.equal(entryValue({name: 'a'}, 'toString'), null);
  assert.deepEqual(entryFields([{name: 'a', toString: 'x'}, {name: 'b', toString: 'y'}, {name: 'c'}]), ['toString']);
  const groups = [table('a', {toString: 'x'}, {}, [{}]), table('b', {toString: 'y'}, {}, [{}]), table('c', {}, {}, [{}])];
  assert.deepEqual(matrix(groups, {rows: DATASET, cols: '', by: ENTRY + 'toString'}).groups, ['x', 'y', null]);
});

test('the axes offer the label, the split, and the fields more datasets hold first', () => {
  const wide = table('wide', {}, {}, Array.from({length: 130}, (_, i) => ({run: 'r' + i})));
  assert.deepEqual(axisFields([training, held, wide]).map(field => field.name), ['label', 'kind', 'tier']);
  assert.deepEqual(axisFields([training, held]).find(field => field.name === 'label'), {name: 'label', datasets: 2, values: 4});
});

test('catalog fields group datasets when they hold at least two values', () => {
  const entries = [{name: 'a', role: 'test', family: 'X', location: 'a.jsonl'}, {name: 'b', role: 'training', family: 'X'}, {name: 'c', role: ['test', 'validation'], stats: {}}];
  assert.deepEqual(entryFields(entries), ['role']);
  assert.equal(entryValue(entries[2], 'role'), 'test, validation');
  assert.equal(entryValue(entries[0], 'missing'), null);
});

test('a cell lists its records with the reader\'s field filter and one raw label', () => {
  const choice = {rows: 'kind', cols: 'tier', by: ENTRY + 'role', labels: ['scheming']};
  assert.deepEqual(recordFilter(held, choice, 'access', 'T3'), {records: {kind: 'access', tier: 'T3'}, label: '1', named: '', exact: true, labelExact: true});
  // A total leaves out the field it adds up over, and a record without a value is found by an empty one.
  assert.deepEqual(recordFilter(held, choice, 'access', undefined).records, {kind: 'access'});
  assert.deepEqual(recordFilter(held, choice, null, 'T3').records, {kind: '', tier: 'T3'});
  // Every label of a table needs no label filter; a dataset, a catalog field, or the label as an axis is no field filter.
  assert.deepEqual(recordFilter(held, {rows: 'label', cols: DATASET, labels: []}, 'benign', 'theirs'), {records: {}, label: '0', named: '', exact: true, labelExact: true});
  assert.deepEqual(recordFilter(held, {...choice, labels: []}, 'access', 'T3').label, '');
  const three = table('three', {}, {}, [{label: 'a'}, {label: 'b'}, {label: 'c'}]);
  assert.deepEqual(recordFilter(three, {rows: 'label', cols: '', labels: ['a', 'b']}, undefined, '').exact, false);
  // A dataset's only label still filters out its records without a label, which the count leaves out.
  const partly = table('partly', {}, {}, [{label: 'a', kind: 'x'}, {kind: 'x'}]);
  assert.deepEqual(recordFilter(partly, {rows: 'kind', cols: '', labels: ['a']}, 'x', ''), {records: {kind: 'x'}, label: 'a', named: '', exact: true, labelExact: true});
  assert.deepEqual(recordFilter(partly, {rows: 'label', cols: '', labels: []}, 'a', '').label, 'a');
  assert.deepEqual(recordFilter(partly, {rows: 'kind', cols: '', labels: []}, 'x', ''), {records: {kind: 'x'}, label: '', named: '', exact: true, labelExact: true});
});

test('a cell\'s records in one compared group keep only that group', () => {
  const split = table('split', {}, {}, [{label: 'a', kind: 'x', split: 'train'}, {label: 'b', kind: 'x', split: 'test'}]);
  // A record field compared is filtered by the group selected, a group without a value by an empty one.
  assert.deepEqual(recordFilter(split, {rows: 'kind', cols: '', by: 'split', labels: []}, 'x', '', 'test'), {records: {kind: 'x', split: 'test'}, label: '', named: '', exact: true, labelExact: true});
  assert.deepEqual(recordFilter(split, {rows: 'kind', cols: '', by: 'split', labels: []}, 'x', '', null).records, {kind: 'x', split: ''});
  // The label compared keeps the group's label; a catalog field or nothing compared is no filter.
  assert.deepEqual(recordFilter(split, {rows: 'kind', cols: '', by: 'label', labels: []}, 'x', '', 'b'), {records: {kind: 'x'}, label: 'b', named: '', exact: true, labelExact: true});
  assert.deepEqual(recordFilter(split, {rows: 'kind', cols: '', by: ENTRY + 'role', labels: []}, 'x', '', 'test').records, {kind: 'x'});
  assert.deepEqual(recordFilter(split, {rows: 'kind', cols: '', by: '', labels: []}, 'x', '', '').records, {kind: 'x'});
});

test('a real value that reads like the missing one is shown quoted, so the two stay apart', () => {
  const odd = table('odd', {}, {}, [{kind: '(no value)'}, {kind: null}, {kind: '"(no value)"'}, {kind: 'x'}]);
  const shown = matrix([odd], {rows: 'kind', cols: '', by: ''}).rows.map(row => valueText(row));
  assert.deepEqual([...shown].sort(), [NO_VALUE, '"(no value)"', '"\\"(no value)\\""', 'x'].sort());
  assert.equal(new Set(shown).size, shown.length);
  // A catalog field's missing group has a name of its own, which a real value can't take either.
  assert.equal(valueText(null, 'No role'), 'No role');
  assert.equal(valueText('No role', 'No role'), '"No role"');
  assert.equal(valueText('(no value)', 'No role'), '(no value)');
});

test('values sort naturally, with no value last', () => {
  assert.deepEqual(order(['T10', null, 'T2', '1 · single step', 'b', 'A']), ['1 · single step', 'A', 'b', 'T2', 'T10', null]);
});

// Named splits as /api/catalog/coverage sends them: each split's parts, and the part each record is in (-1 for none).
const sampled = {...table('source', {role: 'test'}, {}, [
  {label: '1', kind: 'access'}, {label: '1', kind: 'access'}, {label: '1', kind: 'exfiltration'}, {label: '0', kind: 'access'}]),
named_splits: {'S-test': {values: ['test'], codes: [0, -1, 0, 0]}, 'S-cut': {values: ['train', 'val'], codes: [0, 1, -1, 1]}}};

test('chosen named split parts keep only their records, in the datasets that have those splits', () => {
  assert.deepEqual(namedSplits([training, sampled]).map(split => [split.handle, split.parts, split.datasets]), [
    ['S-cut', [{part: 'train', records: 1}, {part: 'val', records: 2}], ['source']],
    ['S-test', [{part: 'test', records: 3}], ['source']]]);
  // The training set has no named split, so it counts in full beside the sample drawn from the source.
  const counts = matrix([training, sampled], {rows: 'kind', cols: '', by: DATASET, splits: ['S-test:test']});
  assert.deepEqual(Object.fromEntries(counts.totals.groups), {ours: 4, source: 3});
  assert.equal(splitKeeper(training, ['S-test:test']), null);
  // Parts of several splits keep the records in any of them.
  assert.equal(matrix([sampled], {rows: 'kind', cols: '', by: '', splits: ['S-test:test', 'S-cut:train']}).total, 3);
  assert.equal(matrix([sampled], {rows: 'kind', cols: '', by: '', splits: ['S-cut:val']}).total, 2);
});

test('a named split is a dimension whose value is the part each record is in', () => {
  const counts = matrix([sampled], {rows: 'kind', cols: NAMED + 'S-cut', by: ''});
  assert.deepEqual(counts.cols, ['train', 'val', null]);
  assert.equal(countOf(counts.cells.get(cellKey('access', 'val')).get('')), 2);
  // Compared by a split, every part reads, and so do the records it doesn't hold.
  assert.deepEqual(matrix([sampled], {rows: 'kind', cols: '', by: NAMED + 'S-test', labels: ['1']}).groups, ['test', null]);
});

test('a cell lists its records with one named split, or more records than it counts when one is not enough', () => {
  const choice = {rows: 'kind', cols: NAMED + 'S-cut', by: '', labels: [], splits: ['S-test:test']};
  // The column asks for one part and the chosen split for another, so the list keeps one of them.
  assert.deepEqual(recordFilter(sampled, choice, 'access', 'val'), {records: {kind: 'access'}, label: '', named: 'S-cut:val', exact: false, labelExact: true});
  assert.deepEqual(recordFilter(sampled, choice, 'access', undefined), {records: {kind: 'access'}, label: '', named: 'S-test:test', exact: true, labelExact: true});
  // A column part the chosen parts already include needs no other filter.
  assert.equal(recordFilter(sampled, {...choice, splits: ['S-cut:val']}, 'access', 'val').exact, true);
  // Records a split doesn't hold can't be listed on their own.
  assert.equal(recordFilter(sampled, {...choice, splits: []}, 'access', null).exact, false);
  // Two chosen parts can't be kept at once, so the list keeps neither.
  assert.deepEqual(recordFilter(sampled, {...choice, cols: '', splits: ['S-test:test', 'S-cut:train']}, 'access', ''), {records: {kind: 'access'}, label: '', named: '', exact: false, labelExact: true});
  // A dataset without the chosen splits is listed in full.
  assert.equal(recordFilter(training, choice, 'exfiltration', undefined).named, '');
});

test('the flags the server adds to each listed entry are not catalog fields to group by', () => {
  const entries = [
    {name: 'a', location: 'a.jsonl', kind: 'local', role: 'test', card: 'cards/a.yaml', card_info: {axes: []}, named_splits: 2,
      stats: {examples: 3}, stats_drop_matches: true, stats_fields_match: true, stats_named_splits_match: true},
    {name: 'b', location: 'b.jsonl', kind: 'local', role: 'training', card: 'cards/b.yaml', card_info: {axes: [{field: 'x'}]}, named_splits: 1,
      stats_drop_matches: false, stats_fields_match: false, stats_named_splits_match: false},
  ];
  assert.deepEqual(entryFields(entries), ['role']);
});
