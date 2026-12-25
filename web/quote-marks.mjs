// Marking quoted text inside a rendered message. The reader and the shared
// offline page both use it, and both find the text with quoteRanges from
// message-text.mjs, which compares as the quote lookup does. Marks go on the rendered
// text, not on the message source, because a quote can run across Markdown
// markup such as bold or inline code.
import {plainTextMap, quotePieces, quoteRanges} from './message-text.mjs';
// Wraps [start, end) ranges of an element's text in <mark> elements and
// returns them in order. Ranges must be sorted and must not overlap. A range
// that crosses other elements gets one mark per run of text between them.
/** @param {Element} holder @param {number[][]} ranges @param {string} className @returns {HTMLElement[]} */
export function markTextRanges(holder, ranges, className) {
  const document = holder.ownerDocument, walker = document.createTreeWalker(holder, 4), nodes = [], marks = [];
  let length = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    nodes.push([node, length]);
    length += /** @type {string} */ (node.nodeValue).length;  // The walker shows only text nodes, which always have a value.
  }
  // Wrapping splits a text node and keeps its first part, so the last range goes first and earlier offsets stay true.
  // Ranges and text nodes are both in order, so one pass back through each covers them all.
  let last = nodes.length - 1;
  for (let r = ranges.length - 1; r >= 0; r--) {
    const [start, end] = ranges[r];
    // Text nodes that begin at or after this range's end lie after every range still to come.
    while (last >= 0 && nodes[last][1] >= end) last--;
    for (let n = last; n >= 0 && nodes[n][1] + nodes[n][0].nodeValue.length > start; n--) {
      const [node, offset] = nodes[n], from = Math.max(start, offset), to = Math.min(end, offset + node.nodeValue.length);
      if (from >= to) continue;
      const range = document.createRange(), mark = document.createElement('mark');
      range.setStart(node, from - offset);
      range.setEnd(node, to - offset);
      mark.className = className;
      range.surroundContents(mark);
      marks.unshift(mark);
    }
  }
  return marks;
}
// Marks the places a quote appears in the given elements. Each element is
// searched on its own text, as the quote lookup searches each part of a
// message. At most `limit` places are marked, as search marks are capped, so
// a very short quote cannot fill a long message with elements.
/** @param {Iterable<Element>} holders @param {string} quote @param {number} [limit] @param {string} [className] @returns {HTMLElement[]} */
export function markQuote(holders, quote, limit = 200, className = 'evidence-quote') {
  const marks = [];
  let left = limit;
  for (const holder of holders) {
    if (left <= 0) break;
    const ranges = quoteRanges(holder.textContent, quote, left);
    left -= ranges.length;
    marks.push(...markTextRanges(holder, ranges, className));
  }
  return marks;
}
// The source of these functions, for the shared page's own script. They are
// declarations that name only each other, so they work when pasted together.
export const quoteMarkSource = [plainTextMap, quotePieces, quoteRanges, markTextRanges, markQuote].join('\n');
