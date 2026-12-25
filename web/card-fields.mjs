// Where the values of a dataset's fields came from, as the dataset's card records them under coverage_axes.
// The catalog page lists a card's fields with a mark for each source, and the reader marks a field it offers
// as a filter or a breakdown when the open dataset's card describes it. Nothing here touches the page, so
// the Node tests import it directly.

// The sources a card can give, in the order the pages list them. A classifier's values are estimates, not
// dataset labels, and the pages say so wherever such a field shows.
export const SOURCES = {
  metadata: {mark: '●', name: 'metadata', about: 'Read from the dataset’s metadata'},
  computed: {mark: 'Σ', name: 'computed', about: 'Computed from the data'},
  classifier: {mark: '◐', name: 'classifier', about: 'Estimated by a classifier, not a dataset label'},
  manual: {mark: '✎', name: 'manual', about: 'Set by hand'},
};
// A field the card describes without saying where its values came from, as cards that record only a doubt do.
export const NO_SOURCE = {mark: '○', name: 'no source', about: 'The card does not say where its values came from'};
const DETAILS = [['field', 'Field'], ['how', 'How'], ['map', 'Map'], ['classifier', 'Classifier'], ['run', 'Run'], ['doubt', 'Doubt']];

// The fields a card describes, as the server read them: [{name, source?, field?, how?, map?, classifier?, run?, doubt?, other?}].
/** @param {any} card */
export const cardAxes = card => Array.isArray(card?.axes) ? card.axes.filter(axis => axis && typeof axis.name === 'string') : [];
/** @param {any} card @param {string} name */
export const cardAxis = (card, name) => cardAxes(card).find(axis => axis.name === name) ?? null;
/** @param {any} axis */
export const sourceOf = axis => Object.hasOwn(SOURCES, axis?.source) ? SOURCES[axis.source] : NO_SOURCE;
// A field's details as [heading, text] pairs: the keys the card format knows, then any others as written.
/** @param {any} axis @returns {[string, string][]} */
export const axisDetails = axis => [...DETAILS.filter(([key]) => typeof axis[key] === 'string' && axis[key]).map(([key, heading]) => /** @type {[string, string]} */ ([heading, axis[key]])),
  ...(Array.isArray(axis.other) ? axis.other.filter(pair => Array.isArray(pair) && pair.length === 2).map(([key, text]) => /** @type {[string, string]} */ ([String(key), String(text)])) : [])];
// A field's details on one line each, for a tooltip.
/** @param {any} axis */
export const axisTip = axis => [axis.name + ' · ' + sourceOf(axis).about, ...axisDetails(axis).map(([heading, text]) => heading + ': ' + text)].join('\n');

// How many fields each source gives, in the order of SOURCES. Fields without a source are not counted.
/** @param {any[]} axes */
export function sourceCounts(axes) {
  const counts = Object.fromEntries(Object.keys(SOURCES).map(source => [source, 0]));
  for (const axis of axes) if (Object.hasOwn(SOURCES, axis?.source)) counts[axis.source]++;
  return counts;
}
// Counts as marks, such as "● 4 Σ 3 ◐ 6", leaving out sources with none.
/** @param {Record<string, number>} counts */
export const countText = counts => Object.entries(counts).filter(([source, n]) => n && SOURCES[source]).map(([source, n]) => SOURCES[source].mark + ' ' + n).join(' ');

// A record field's name in a list of fields, with its source's mark when the open dataset's card gives one,
// and a tooltip with what the card says about it. A field the card does not describe is left as it is.
/** @param {any} card @param {string} name @param {string} title @returns {{text: string, tip: string}} */
export function markedField(card, name, title) {
  const axis = cardAxis(card, name);
  if (!axis) return {text: title, tip: ''};
  return {text: (axis.source ? sourceOf(axis).mark + ' ' : '') + title, tip: axisTip(axis)};
}
