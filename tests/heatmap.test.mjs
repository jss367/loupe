// Synthetic DOM; no browser, server, or live data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {crossCounts, heatmapGrid, heatmapView} from '../web/heatmap-model.mjs';
import {heatmapElement} from '../web/heatmap.mjs';

const pairs = [['alpha', 'files'], ['alpha', 'network'], ['beta', 'network'], ['beta', 'files'], ['gamma', 'files']];
const view = heatmapView(heatmapGrid(crossCounts(pairs, pair => pair[0], pair => pair[1])));

test('the grid is one tab stop, and the arrow keys, Home, and End move it between cells', () => {
  const w = new JSDOM('<!doctype html><body></body>', {pretendToBeVisual: true}).window;
  Object.defineProperty(globalThis, 'document', {value: w.document, configurable: true, writable: true});
  try {
    // No cell is a link, as on Compare all.
    const box = heatmapElement(view, {rowField: 'agent', columnField: 'topic'});
    w.document.body.append(box);
    const marks = [...box.querySelectorAll('tbody tr')].map(tr => [...tr.querySelectorAll('.mark')]);
    const stops = () => [...box.querySelectorAll('.mark')].filter(mark => mark.tabIndex === 0);
    assert.deepEqual(stops(), [marks[0][0]]);
    const press = key => w.document.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', {key, bubbles: true, cancelable: true}));

    marks[0][0].focus();
    press('ArrowRight');
    assert.equal(w.document.activeElement, marks[0][1]);
    press('ArrowDown');
    assert.equal(w.document.activeElement, marks[1][1]);
    press('ArrowLeft');
    assert.equal(w.document.activeElement, marks[1][0]);
    press('ArrowUp');
    assert.equal(w.document.activeElement, marks[0][0]);
    press('ArrowUp');
    assert.equal(w.document.activeElement, marks[0][0]);
    press('End');
    assert.equal(w.document.activeElement, marks[0].at(-1));
    press('Home');
    assert.equal(w.document.activeElement, marks[0][0]);
    press('ArrowDown');
    press('ArrowDown');
    assert.equal(w.document.activeElement, marks[2][0]);
    assert.deepEqual(stops(), [marks[2][0]]);

    // A cell focused another way, such as by a click, takes the tab stop.
    marks[1][1].focus();
    assert.deepEqual(stops(), [marks[1][1]]);
  } finally {
    delete globalThis.document;
  }
});
