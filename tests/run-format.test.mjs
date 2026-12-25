// The Oversight page and `loupe.py check` must accept and refuse the same files with the
// same messages. test_check.py runs these cases through check.py.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {validate} from '../web/run-format.mjs';
import {parseLayers} from '../web/annotations-model.mjs';

const read = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
const outcome = check => {
  try { check(); return null; } catch (error) { return error.message; }
};

for (const {name, run, error} of read('./run-format-cases.json')) {
  test(`run format: ${name}`, () => assert.equal(outcome(() => validate(run)), error));
}

const layers = read('./layer-cases.json');
const records = Object.entries(layers.records).map(([id, count]) => ({id, message_count: count}));
for (const {name, bundle, error} of layers.cases) {
  test(`annotation layers: ${name}`, () => assert.equal(outcome(() => parseLayers(bundle, layers.revision, records)), error));
}
