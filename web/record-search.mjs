// The browser's half of record search, without touching the page: the query
// grammar, the guard against unsafe regular expressions, and the ranges a search
// highlights. loupe_core/server/record_search.py holds the server's half.
/** @import {Message} from './server-data' */
export const MAX_PATTERN = 200;
export const MAX_MARKS = 2000;

/** @param {Message} message @param {string} role */
export function matchesRole(message, role) {
  return !role || (role === 'other'
    ? !/** @type {(string | undefined)[]} */ (['user', 'assistant', 'tool', 'system']).includes(message.role)
    : message.role === role || role === 'tool' && Boolean(message.tool_results?.length));
}

// Search grammar shared with record_search.py: whitespace-separated terms, quoted
// phrases, and role:/tool: scopes. Every term must match within the scope.
export function parseQuery(input, {regex = false} = {}) {
  const terms = [], roles = [], tools = [];
  for (const match of String(input ?? '').matchAll(/"([^"]*)"|(\S+)/g)) {
    const bare = match[2];
    if (bare !== undefined) {
      const scoped = bare.match(/^(role|tool):(.*)$/i);
      if (scoped) {
        if (scoped[2]) (scoped[1].toLowerCase() === 'role' ? roles : tools).push(scoped[2].toLowerCase());
        continue;
      }
      terms.push(bare);
    } else if (match[1]) terms.push(match[1]);
  }
  return {terms, roles, tools, regex};
}

// Case-insensitive highlight patterns. Terms longer than the server accepts
// and invalid or unsafe regular expressions are skipped; the server reports
// them, and the interface only highlights queries the server accepted.
export function termPatterns({terms = [], regex = false} = {}) {
  return terms.flatMap(term => {
    if (term.length > MAX_PATTERN || (regex && unsafePattern(term))) return [];
    try { return [new RegExp(regex ? term : term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')]; } catch { return []; }
  });
}

// Reject nested unbounded repetition such as (a+)+, (\w*)*, or ((a+))+, the usual
// cause of catastrophic backtracking. Mirrors unsafe_pattern in record_search.py.
export function unsafePattern(pattern) {
  let depth = 0, quantified = [0], escaped = false, inClass = false, /** @type {number | null} */ lastGroupQuantifiers = null;
  const unbounded = (text, i) => {
    const c = text[i];
    if (c === '*' || c === '+') return 1;
    if (c === '{') {
      const brace = text.slice(i).match(/^\{(\d*),(\d*)\}/);
      if (brace && brace[2] === '') return brace[0].length;
    }
    return 0;
  };
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (escaped) { escaped = false; continue; }
    if (c === '\\') { escaped = true; continue; }
    if (inClass) { if (c === ']') inClass = false; continue; }
    if (c === '[') { inClass = true; continue; }
    if (c === '(') { depth++; quantified[depth] = 0; continue; }
    if (c === ')') {
      // A closed group's repetitions count toward the group around it, so ((a+))+ is caught like (a+)+.
      lastGroupQuantifiers = quantified[depth];
      if (depth) quantified[--depth] += lastGroupQuantifiers;
      continue;
    }
    const width = unbounded(pattern, i);
    if (width) {
      const previousGroup = pattern[i - 1] === ')' ? lastGroupQuantifiers : 0;
      if (previousGroup) return true;
      quantified[depth]++;
      i += width - 1;
    }
  }
  return false;
}

export function matchRanges(text, patterns, limit = MAX_MARKS) {
  return scanRanges(text, patterns, limit).ranges;
}

// Sorted, merged [start, end) ranges matched by any pattern. At most `limit`
// matches are collected, so a pattern like `.` cannot create a mark per
// character of a large document; `truncated` reports when the limit stopped
// the scan.
export function scanRanges(text, patterns, limit = MAX_MARKS) {
  const ranges = [];
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    let match;
    while (ranges.length < limit && (match = pattern.exec(text)) !== null) {
      if (!match[0].length) { pattern.lastIndex++; continue; }
      ranges.push([match.index, match.index + match[0].length]);
    }
  }
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([range[0], range[1]]);
  }
  return {ranges: merged.slice(0, limit), truncated: ranges.length >= limit};
}
