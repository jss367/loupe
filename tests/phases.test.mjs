import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validatePhases, phasesForExport} from '../web/phases.mjs';

test('phase ranges retain gaps, overlaps, and repeats in message order', () => {
  const phases = validatePhases([
    {name: 'Testing', start: 10, end: 20, evidence: [12, 12]},
    {name: 'Planning', start: 2, end: 12},
    {name: 'Testing', start: 30, end: 40},
  ], 500);
  assert.deepEqual(phases.map(p => p.start), [2, 10, 30]);
  assert.deepEqual(phases[1].evidence, [12]);
});
test('invalid imports reject atomically without guessing message numbers', () => {
  for (const invalid of [null, {}, [{name: 'Unknown', start: 1, end: 2}],
    [{name: 'Testing', start: 0, end: 2}], [{name: 'Testing', start: 3, end: 2}],
    [{name: 'Testing', start: 1, end: 501}], [{name: 'Testing', start: 1, end: 2, evidence: [0]}],
    [{name: 'Testing', start: 1, end: 2, notes: {}}]]) {
    assert.throws(() => validatePhases(invalid, 500));
  }
});

test('embedded phases remain exportable when storage access or saved data fails', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  try {
    const failures = [
      {get() { throw Error('Storage access denied'); }},
      {value: {getItem() { throw Error('Read denied'); }}},
      {value: {getItem() { return '{broken JSON'; }}},
      {value: {getItem() { return '[{"name":"Testing","start":0,"end":1}]'; }}},
    ];
    failures.forEach((storage, i) => {
      Object.defineProperty(globalThis, 'localStorage', {configurable: true, ...storage});
      const record = {id: 'fallback-' + i, trajectory: {messages: [{}], phases: [{name: 'Planning', start: 1, end: 1}]}};
      assert.deepEqual(phasesForExport(record, 'storage-fallback').phases, validatePhases(record.trajectory.phases, 1));
    });
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  }
});

test('a download keeps the record’s own phases field when Loupe has no phases for it', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  try {
    Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: {getItem() { return null; }}});
    const other = {id: 'other-shape', trajectory: {messages: [{}], phases: {not: 'array'}}};
    assert.deepEqual(phasesForExport(other, 'own-field').phases, {not: 'array'});
    const absent = {id: 'no-phases', trajectory: {messages: [{}]}};
    assert.equal('phases' in phasesForExport(absent, 'own-field'), false);
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  }
});
