// Keyboard shortcuts as data. keyboard.mjs holds the reader's one table of
// shortcuts, and both its key handler and the shortcut list read that table
// through these helpers, so the list cannot name a key the handler ignores.
// Nothing here touches the page, so `node --test` covers it.
/**
 * One way to press a shortcut. `key` is compared with KeyboardEvent.key, and a
 * letter matches in either case, so Caps Lock does not turn the shortcuts off.
 * `shift` true needs Shift held and false needs it released. Left out, Shift
 * is ignored, because keyboard layouts differ in which characters need it.
 * `show` is how the list prints the key when that differs from `key`.
 * @typedef {{key: string, shift?: boolean, show?: string}} Stroke
 */
/**
 * A shortcut: the heading it is listed under, what it does in words, the
 * strokes that trigger it, and the action. `run` returns false when it had
 * nothing to act on, and the key then keeps its normal browser behavior.
 * `record` marks a shortcut that needs an open trajectory. `available`, when
 * given, says whether the shortcut works in the current layout; while it
 * returns false the key handler ignores the shortcut and the list leaves it out.
 * @typedef {{group: string, label: string, keys: Stroke[], run: () => unknown, record?: boolean, available?: () => boolean}} Shortcut
 */
/** @param {{available?: () => boolean}} shortcut */
const isAvailable = shortcut => !shortcut.available || shortcut.available();
/** @param {Stroke} stroke @param {{key: string, shiftKey?: boolean}} event */
export function strokeMatches(stroke, event) {
  if (stroke.shift !== undefined && stroke.shift !== Boolean(event.shiftKey)) return false;
  return event.key === stroke.key || (event.key.length === 1 && event.key.toLowerCase() === stroke.key.toLowerCase());
}
// The first available shortcut one of whose strokes the event matches, or null.
/** @template {{keys: Stroke[], available?: () => boolean}} T @param {T[]} shortcuts @param {{key: string, shiftKey?: boolean}} event @returns {T | null} */
export function findShortcut(shortcuts, event) {
  return shortcuts.find(shortcut => isAvailable(shortcut) && shortcut.keys.some(stroke => strokeMatches(stroke, event))) ?? null;
}
/** @param {Stroke} stroke */
export const strokeLabel = stroke => stroke.show ?? stroke.key;
// Do two strokes answer to some same key press? Strokes that leave Shift out overlap with either Shift state.
/** @param {Stroke} a @param {Stroke} b */
const overlaps = (a, b) => a.key.toLowerCase() === b.key.toLowerCase() && (a.shift === undefined || b.shift === undefined || a.shift === b.shift);
// The labels of each pair of shortcuts that one key press would trigger. A table must have none,
// because only the first match runs.
/** @param {{label: string, keys: Stroke[]}[]} shortcuts @returns {[string, string][]} */
export function shortcutConflicts(shortcuts) {
  const found = [];
  shortcuts.forEach((first, i) => shortcuts.slice(i + 1).forEach(second => {
    if (first.keys.some(a => second.keys.some(b => overlaps(a, b)))) found.push([first.label, second.label]);
  }));
  return found;
}
// The table as the list shows it: the available shortcuts in groups in first-seen order, each with its rows of key names and a label.
/** @param {{group: string, label: string, keys: Stroke[], available?: () => boolean}[]} shortcuts @returns {{group: string, rows: {keys: string[], label: string}[]}[]} */
export function shortcutGroups(shortcuts) {
  const groups = new Map();
  for (const shortcut of shortcuts.filter(isAvailable)) {
    if (!groups.has(shortcut.group)) groups.set(shortcut.group, []);
    groups.get(shortcut.group).push({keys: shortcut.keys.map(strokeLabel), label: shortcut.label});
  }
  return [...groups].map(([group, rows]) => ({group, rows}));
}
