// Text and address helpers for the reader page. They touch neither the page
// nor its state, so `node --test` covers them.
import {judgmentName} from './model.mjs';
export const esc = text => String(text ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));
export const judgment = verdict => judgmentName(verdict) || 'No judgment';
export const scoreText = score => String(Number(score.toPrecision(4)));
// Two ends of a score axis, with as many more digits as it takes to tell distinct ends apart.
export function scoreTexts(low, high) {
  for (let digits = 4; ; digits++) {
    const texts = [low, high].map(score => String(Number(score.toPrecision(digits))));
    if (low === high || texts[0] !== texts[1] || digits >= 17) return texts;
  }
}
// Only the records' own `judge` field has no name.
export const judgeTitle = judge => judge.name || 'Judge field';
export const judgeLine = (assessment, verdict) => [verdict && judgment(verdict), assessment.score !== null && 'score ' + scoreText(assessment.score)].filter(Boolean).join(' · ');
// Ranges over the whole text clipped and shifted to a [from, to) slice.
export function sliceRanges(ranges, from, to) {
  const out = [];
  for (const [start, end] of ranges) {
    if (end <= from) continue;
    if (start >= to) break;
    out.push([Math.max(start, from) - from, Math.min(end, to) - from]);
  }
  return out;
}
export function isJson(text) {
  try { JSON.parse(text); return true; } catch { return false; }
}
export const NO_VALUE = '(no value)';
export const fieldTitle = name => ({split: 'Split', dataset: 'Dataset'})[name] ?? name;
// Browsing filters live in the query string and the open trajectory in the
// hash, so a filtered queue survives reloads and can be shared as a link.
// The hash is #<id> or #<id>/m<n> for message n, counted from 1 as displayed.
// IDs are percent-encoded, so a slash in an ID never splits the hash.
export function parseHash(hash) {
  const [, id, message] = hash.slice(1).match(/^(.*?)(?:\/m(\d+))?$/);
  try { return {id: decodeURIComponent(id) || null, message: message ? Number(message) - 1 : null}; }
  catch { return {id: null, message: null}; }
}
export const recordHash = (id, message) => '#' + encodeURIComponent(id) + (message == null ? '' : '/m' + (message + 1));
// A quote on one line, cut to a length that fits a chip.
export function quoteExcerpt(quote, length = 60) {
  const line = String(quote ?? '').replace(/\s+/g, ' ').trim();
  return line.length > length ? line.slice(0, length - 1).trimEnd() + '…' : line;
}
export function outlineLabel(index, name, preview, evidence) {
  return (index + 1) + ' · ' + (evidence ? '⚑ ' : '') + name + ' · ' + preview;
}
export function editAction(edit) {
  if (edit.kind === 'replace') return 'Replaced text';
  if (edit.kind === 'insert') return edit.line == null ? 'Inserted text' : 'Inserted after line ' + edit.line;
  if (edit.kind === 'undo') return 'Undid the last edit';
  return 'Wrote the whole file';
}
