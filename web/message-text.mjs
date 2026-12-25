// A message's text as the reader shows it, without touching the page: content
// and tool arguments as text, light Markdown, syntax coloring, and finding
// evidence quotes in that text.

// Syntax coloring covers comments, strings, keywords, and numbers only. Each
// grammar is a list of [class, pattern] pairs tried in order at each offset.
// Incomplete tokens consume to the line/file end so escaped quotes and open
// shell variables cannot trigger repeated scans of the same remaining text.
/** @type {Record<string, [string, RegExp][]>} */
const GRAMMARS = {
  python: [
    ['comment', /#[^\n]*/],
    ['string', /[rRbBuUfF]{0,2}(?:"""[\s\S]*?(?:"""|$(?![\s\S]))|'''[\s\S]*?(?:'''|$(?![\s\S]))|"(?:[^"\\\n]|\\(?:[^\n]|(?=\n|$)))*(?:"|(?=\n|$))|'(?:[^'\\\n]|\\(?:[^\n]|(?=\n|$)))*(?:'|(?=\n|$)))/],
    ['keyword', /\b(?:False|None|True|and|as|assert|async|await|break|class|continue|def|del|elif|else|except|finally|for|from|global|if|import|in|is|lambda|nonlocal|not|or|pass|raise|return|try|while|with|yield)\b/],
    ['number', /\b(?:0[xX][\da-fA-F_]+|\d[\d_]*(?:\.\d*)?(?:[eE][+-]?\d+)?j?)\b/],
  ],
  bash: [
    ['comment', /(?<=^|\s)#[^\n]*/],
    ['string', /'[^']*(?:'|$)|"(?:[^"\\]|\\(?:[\s\S]|$))*(?:"|$)/],
    ['variable', /\$(?:\w+|\{[^}\n]*(?:\}|(?=\n|$))|[@*#?$!0-9])/],
    ['keyword', /(?<=^|[\s;&|(])(?:if|then|else|elif|fi|for|while|until|do|done|case|esac|in|function|return|export|local)(?=$|[\s;&|)])/],
  ],
  json: [
    ['key', /"(?:[^"\\\n]|\\.)*"(?=\s*:)/],
    ['string', /"(?:[^"\\\n]|\\(?:[^\n]|(?=\n|$)))*(?:"|(?=\n|$))/],
    ['keyword', /\b(?:true|false|null)\b/],
    ['number', /-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/],
  ],
};
const LANGUAGES = {py: 'python', python: 'python', python3: 'python', ipython: 'python', sh: 'bash', bash: 'bash', shell: 'bash', zsh: 'bash', json: 'json'};
const SCANNERS = Object.fromEntries(Object.entries(GRAMMARS).map(([name, rules]) =>
  [name, {classes: rules.map(([cls]) => cls), pattern: new RegExp(rules.map(([, rule]) => '(' + rule.source + ')').join('|'), 'g')}]));
// Longer text is left plain so one huge payload cannot flood the page with spans.
export const MAX_COLOR = 50000;
export const MAX_COLOR_TOKENS = 2000;

// The grammar named by a fence info string or a tool name, or null.
export function codeLanguage(name) {
  const key = String(name ?? '').trim().toLowerCase();
  if (LANGUAGES[key]) return LANGUAGES[key];
  if (/python|ipython|jupyter/.test(key)) return 'python';
  if (/bash|shell|terminal|^(?:sh|zsh)$/.test(key)) return 'bash';
  return null;
}

// Sorted, non-overlapping [start, end, class] tokens for syntax coloring.
export function codeTokens(text, language, limit = MAX_COLOR_TOKENS) {
  const scanner = SCANNERS[language], source = String(text ?? '');
  if (!scanner || source.length > MAX_COLOR || limit <= 0) return [];
  const tokens = [], pattern = scanner.pattern;
  pattern.lastIndex = 0;
  let match;
  while (tokens.length < limit && (match = pattern.exec(source)) !== null) {
    if (!match[0].length) { pattern.lastIndex++; continue; }
    const group = match.findIndex((value, index) => index > 0 && value !== undefined);
    tokens.push([match.index, match.index + match[0].length, scanner.classes[group - 1]]);
  }
  return tokens;
}

// A string that holds a JSON object or array is pretty-printed. Any other string
// shows as written, and so does JSON with a number that parsing would change,
// such as an integer past 2^53. render_text on the server mirrors this.
export function stringContent(value) {
  if (typeof value !== 'string') return JSON.stringify(value, null, 2);
  let parsed;
  try { parsed = JSON.parse(value); } catch { return value; }
  return parsed !== null && typeof parsed === 'object' && numbersKeepValue(value) ? JSON.stringify(parsed, null, 2) : value;
}
// Valid JSON text, so a quote always starts a string and any other match is a number.
const jsonStringOrNumber = /"(?:[^"\\]|\\.)*"|-?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/g;
function numbersKeepValue(text) {
  for (const [token] of text.matchAll(jsonStringOrNumber)) {
    if (token[0] === '"') continue;
    const number = Number(token);
    if (!Number.isFinite(number) || decimalValue(token) !== decimalValue(String(number))) return false;
  }
  return true;
}
// The same text for every spelling of one decimal value: "2.50", "25e-1", and "2.5" all give "25e1".
function decimalValue(text) {
  const [, sign, whole, fraction = '', exponent = '0'] = /^(-?)([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/.exec(text) ?? [];
  if (whole === undefined) return text;
  const digits = whole + fraction, significant = digits.replace(/^0+/, '');
  if (!significant) return '0';
  // The decimal point sits this many places after the first significant digit's position.
  const point = whole.length - (digits.length - significant.length) + Number(exponent);
  return sign + significant.replace(/0+$/, '') + 'e' + point;
}
// Tool arguments that are a JSON object show one row per field, so string
// values such as code or shell commands keep their real line breaks.
export function argFields(value) {
  if (typeof value === 'string') { try { value = JSON.parse(value); } catch { return null; } }
  return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length ? Object.entries(value) : null;
}
export const argText = value => typeof value === 'string' ? value : JSON.stringify(value, null, 2);

// Light Markdown used by the reader and quote lookup. A highlight callback
// supplies escaped HTML for source ranges. Without it, return the visible text.
export function formatRich(source, highlightPart) {
  const part = highlightPart ?? ((from, to) => source.slice(from, to));
  const inline = line => line
    .replace(/`([^`\n]+)`/g, highlightPart ? '<code>$1</code>' : '$1')
    .replace(/\*\*(.+?)\*\*/g, highlightPart ? '<strong>$1</strong>' : '$1');
  const out = [];
  let fence = null, language = null, offset = 0;
  const closeFence = end => {
    const text = part(fence, end, language);
    out.push(highlightPart ? '<pre class="code">' + text + '</pre>' : text);
    fence = null;
  };
  for (const line of source.split('\n')) {
    const end = offset + line.length;
    if (fence === null && /^\s*```/.test(line)) {
      fence = end + 1;
      language = codeLanguage(line.match(/^\s*```\s*([\w+-]*)/)[1]);
    } else if (fence !== null) {
      if (/^\s*```\s*$/.test(line)) closeFence(Math.max(fence, offset - 1));
    } else {
      const heading = line.match(/^(#{1,4}\s+)(.*)$/);
      const text = inline(part(offset + (heading?.[1].length ?? 0), end, null));
      out.push(heading && highlightPart ? '<h4>' + text + '</h4>' : text);
    }
    offset = end + 1;
  }
  if (fence !== null) closeFence(Math.max(fence, source.length));
  return out.join('\n');
}

export const isStandaloneToolOutput = message => message?.role === 'tool' && !message.tool_results?.length;

// Quotation marks, dashes, and spacing differ between a transcript and a model
// that quotes it, so a quote is compared after these are made the same: curly
// marks become straight ones, long dashes become hyphens, and each run of
// space becomes one space, with none at either end. With `at`, the position in
// `text` of each character kept is pushed onto it, so a match in the plain text
// can be found again in the original.
// plainTextMap, quotePieces, and quoteRanges are function declarations that
// name only each other, because the shared page embeds their source.
/** @param {string} text @param {number[] | null} [at] @returns {string} */
export function plainTextMap(text, at = null) {
  /** @type {Record<string, string>} */
  const plain = {'\u2018': "'", '\u2019': "'", '\u201C': '"', '\u201D': '"', '\u2013': '-', '\u2014': '-'};
  let out = '', gap = -1;
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (/\s/.test(character)) {
      if (gap < 0) gap = index;
      continue;
    }
    if (gap >= 0 && out) {
      out += ' ';
      if (at) at.push(gap);
    }
    gap = -1;
    out += plain[character] ?? character;
    if (at) at.push(index);
  }
  return out;
}
const plainText = text => plainTextMap(text);
const contentText = holder => Array.isArray(holder?.content_parts)
  ? holder.content_parts.filter(part => part?.kind === 'text').map(part => part.content)
  : [holder?.content];
// Match tool arguments in the reader's standard format, with object
// arguments split into field labels and values.
export function quotableText(messages) {
  return (messages || []).map(message => {
    const messageText = contentText(message).map(value => stringContent(value ?? ''));
    const resultText = (message?.tool_results || []).flatMap(contentText).map(value => stringContent(value ?? ''));
    const texts = [...(isStandaloneToolOutput(message) ? messageText : messageText.map(text => formatRich(text))), ...resultText];
    for (const call of message?.tool_calls || []) {
      const args = call?.args ?? call?.function?.arguments ?? {};
      const fields = argFields(args);
      if (fields) {
        for (const [label, value] of fields) texts.push(label, argText(value));
      } else {
        texts.push(stringContent(args));
      }
    }
    return texts.map(plainText).filter(Boolean);
  });
}
// The pieces of a quote that a message must hold. An ellipsis stands for text the quote leaves out, unless the
// quote is `exact`, and then it is one piece, ellipses and all.
/** @param {unknown} quote @param {boolean} [exact] @returns {string[]} */
export function quotePieces(quote, exact = false) {
  const plain = plainTextMap(String(quote ?? ''));
  return (exact ? [plain] : plain.split(/\.{3,}|\u2026/)).map(piece => piece.trim()).filter(Boolean);
}
// The messages that hold a quote, as indexes into `texts` from quotableText.
// The match is exact and case-sensitive. An ellipsis splits the quote into
// pieces, and a message holds the quote when it holds every piece.
export function locateQuote(quote, texts) {
  const pieces = quotePieces(quote);
  if (!pieces.length) return [];
  return texts.flatMap((own, index) => pieces.every(piece => own.some(text => text.includes(piece))) ? [index] : []);
}
// Whether one part of a message, as listed by quotableText, holds an evidence
// quote. An evidence quote stays inside the message text, one tool output, or
// one tool argument, so its pieces cannot come from two parts. A selected quote
// is the part's own text, which may hold a literal ellipsis, so the whole quote
// matches as it is before its pieces are tried.
/** @param {unknown} quote @param {string[] | undefined} parts @returns {boolean} */
export function partHoldsQuote(quote, parts) {
  const [whole] = quotePieces(quote, true);
  if (whole && (parts ?? []).some(text => text.includes(whole))) return true;
  return locateQuote(quote, (parts ?? []).map(text => [text])).length > 0;
}
// Where an evidence quote sits in one text, as sorted [start, end) ranges over
// the text as written. It compares as partHoldsQuote does: the whole quote
// where the text holds it, and otherwise each piece between its ellipses. It
// covers every place, because a quote is text and not a position. At
// most `limit` places are collected, so a quote as short as one letter cannot
// produce a range for every letter of a long message.
/** @param {unknown} text @param {unknown} quote @param {number} [limit] @returns {number[][]} */
export function quoteRanges(text, quote, limit = 200) {
  /** @type {number[]} */
  const at = [];
  const source = String(text ?? ''), plain = plainTextMap(source, at), ranges = [];
  const [whole] = quotePieces(quote, true);
  for (const piece of whole && plain.includes(whole) ? [whole] : quotePieces(quote)) {
    for (let from = plain.indexOf(piece); from >= 0 && ranges.length < limit; from = plain.indexOf(piece, from + piece.length)) {
      ranges.push([at[from], at[from + piece.length - 1] + 1]);
    }
  }
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const [start, end] of ranges) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}
