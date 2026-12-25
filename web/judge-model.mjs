// Judges and monitors, without touching the page: reading assessments and their
// sampled scores, combining samples into one score, parsing judge results files,
// a judge's verdicts, and the counts for the judge summary. judge.mjs draws the
// summary and panel with it.
/** @import {Assessments, Judge, JudgeAssessment, JudgeSample, RecordSummary} from './server-data' */
/** @import {Review} from './model.mjs' */
import {cohenKappa, labelAgreement, labelName} from './model.mjs';
/**
 * How to read a judge's scores: a score at or above threshold is the positive label, and below it the negative one.
 * @typedef {{threshold?: number | null, positive?: string, negative?: string}} JudgeReading
 */

// A verdict as text: a nonblank string, a boolean, or a finite number; '' otherwise.
const verdictText = raw => typeof raw === 'string' ? (raw.trim() ? raw : '') : typeof raw === 'boolean' || Number.isFinite(raw) ? String(raw) : '';

// The first samples of an assessment that Loupe reads, as the server's SAMPLES_LIMIT keeps them.
export const SAMPLES_LIMIT = 100;
// A list of samples: each is a number, or an object with a numeric `score` and
// optional `verdict`, `reasoning`, `raw_answer`, `valid`, and `cut_off`. A
// sample marked `"valid": false`, or one without a finite score, has a null
// score, which no way of combining counts. The server sends null for such a
// sample. Null when there is no list or it is empty.
/** @param {any} value @returns {JudgeSample[] | null} */
export function judgeSamples(value) {
  if (!Array.isArray(value) || !value.length) return null;
  return value.slice(0, SAMPLES_LIMIT).map(sample => {
    if (!sample || typeof sample !== 'object' || Array.isArray(sample)) {
      const score = Number.isFinite(sample) ? sample : null;
      return {score, valid: score !== null, verdict: '', reasoning: ''};
    }
    const valid = sample.valid !== false && Number.isFinite(sample.score);
    return {score: valid ? sample.score : null, valid, verdict: verdictText(sample.verdict),
      reasoning: typeof sample.reasoning === 'string' ? sample.reasoning : '',
      ...(typeof sample.raw_answer === 'string' && sample.raw_answer.trim() ? {raw_answer: sample.raw_answer} : {}),
      ...(sample.cut_off === true ? {cut_off: true} : {})};
  });
}
// An assessment's samples: its `samples` list, or else the parallel lists
// `sampled_scores`, `sampled_valid`, and `sampled_cut_off`, where the nth
// entry of each describes the nth sample. `samples` wins when both are there.
/** @param {any} value an assessment @returns {JudgeSample[] | null} */
export function assessmentSamples(value) {
  if (Array.isArray(value?.samples)) return judgeSamples(value.samples);
  if (!Array.isArray(value?.sampled_scores)) return null;
  const valid = Array.isArray(value.sampled_valid) ? value.sampled_valid : [];
  const cut = Array.isArray(value.sampled_cut_off) ? value.sampled_cut_off : [];
  return judgeSamples(value.sampled_scores.map((score, index) =>
    ({score, ...(valid[index] === false ? {valid: false} : {}), ...(cut[index] === true ? {cut_off: true} : {})})));
}

// The ways to combine a judge's sampled scores into the one score every view
// reads: 'mean' (the default) or 'median' of the usable samples, a 1-based
// sample number such as '1', or 'score' for the assessment's own `score`.
export const DEFAULT_COMBINE = 'mean';
/** @param {string} combine */
export function combineName(combine) {
  if (combine === 'median') return 'Median of samples';
  if (combine === 'score') return 'Recorded score';
  if (/^\d+$/.test(combine)) return combine === '1' ? 'First sample' : 'Sample ' + combine;
  return 'Mean of samples';
}
// One score from an assessment's samples, as combined_score in record_builder.py reads it. An assessment without
// samples gives its own score under every choice. Null when the chosen sample, or every sample, has no score.
/** @param {JudgeSample[] | null | undefined} samples @param {number | null} recorded @param {string} [combine] */
export function combineSamples(samples, recorded, combine = DEFAULT_COMBINE) {
  if (!samples?.length || combine === 'score') return recorded;
  if (/^\d+$/.test(combine)) return samples[Number(combine) - 1]?.score ?? null;
  const usable = samples.flatMap(sample => sample.score === null ? [] : [sample.score]);
  if (!usable.length) return null;
  if (combine === 'median') {
    const sorted = [...usable].sort((a, b) => a - b), middle = sorted.length >> 1;
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  }
  let total = 0;
  for (const score of usable) total += score;
  return total / usable.length;
}
// A judge whose assessments carry the score that `combine` gives. Every view
// reads `assessment.score`, so this is the one place samples become a score.
// An assessment keeps its `samples` and its own `recorded` score.
/** @template {{assessments: Assessments}} J @param {J} judge @param {string} combine @returns {J & {combine: string}} */
export function combineJudge(judge, combine) {
  const assessments = Object.create(null);
  for (const [id, assessment] of Object.entries(judge.assessments)) {
    assessments[id] = assessment.samples ? {...assessment, score: combineSamples(assessment.samples, assessment.recorded ?? null, combine)} : assessment;
  }
  return {...judge, combine, assessments};
}
// The most samples any assessment of these judges has, and whether one with
// samples also states its own score, which the combine menu needs.
/** @param {{assessments: Assessments}[]} judges */
export function sampleShape(judges) {
  let most = 0, recorded = false;
  for (const judge of judges) {
    for (const assessment of Object.values(judge.assessments)) {
      if (!assessment.samples) continue;
      most = Math.max(most, assessment.samples.length);
      recorded ||= assessment.recorded != null;
    }
  }
  return {most, recorded};
}
// How spread out one assessment's usable samples are: their count, mean,
// median, lowest and highest, and standard deviation (with n - 1, null for one sample).
/** @param {JudgeSample[]} samples */
export function sampleSpread(samples) {
  const scores = samples.flatMap(sample => sample.score === null ? [] : [sample.score]);
  if (!scores.length) return {usable: 0, mean: null, median: null, low: null, high: null, sd: null};
  const mean = /** @type {number} */ (combineSamples(samples, null, 'mean')), median = combineSamples(samples, null, 'median');
  const sd = scores.length > 1 ? Math.sqrt(scores.reduce((sum, score) => sum + (score - mean) ** 2, 0) / (scores.length - 1)) : null;
  return {usable: scores.length, mean, median, low: Math.min(...scores), high: Math.max(...scores), sd};
}

// A judge's assessment of one trajectory: a category verdict, a numeric score,
// sampled scores, or any of them, with optional reasoning. Null when it holds
// none. With samples, `score` is their mean and `recorded` keeps the
// assessment's own score; combineJudge chooses another way to combine them.
/** @param {any} value any JSON value @returns {JudgeAssessment | null} */
export function judgeAssessment(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const verdict = verdictText(value.verdict);
  const recorded = Number.isFinite(value.score) ? value.score : null;
  const samples = assessmentSamples(value);
  if (!verdict && recorded === null && !samples) return null;
  const provenance = {};
  for (const key of ['raw_answer', 'scoring_version', 'scored_input']) {
    if (typeof value[key] === 'string' && value[key].trim()) provenance[key] = value[key];
  }
  return {verdict, score: combineSamples(samples, recorded), ...provenance, ...(samples ? {samples, recorded} : {}),
    ...(Number.isFinite(value.threshold) ? {threshold: value.threshold} : {}), reasoning: typeof value.reasoning === 'string' ? value.reasoning : ''};
}

// Assessments the dataset's own records carry in their `judge` field.
/** @param {RecordSummary[]} catalog @returns {Assessments} */
export function datasetJudge(catalog) {
  const assessments = Object.create(null);
  for (const record of catalog) {
    const assessment = judgeAssessment(record.judge);
    if (assessment) assessments[record.id] = assessment;
  }
  return assessments;
}

// Every judge the dataset's records carry, in the order first seen: the `judge`
// field under the name '', then each name in a record's `judges` field.
/** @param {RecordSummary[]} catalog @returns {Judge[]} */
export function datasetJudges(catalog) {
  const judges = new Map();
  const own = datasetJudge(catalog);
  if (Object.keys(own).length) judges.set('', own);
  for (const record of catalog) {
    for (const [name, value] of Object.entries(record.judges ?? {})) {
      const assessment = judgeAssessment(value);
      if (!assessment) continue;
      if (!judges.has(name)) judges.set(name, Object.create(null));
      judges.get(name)[record.id] = assessment;
    }
  }
  return [...judges].map(([name, assessments]) => ({name, assessments}));
}

// A shared cutoff exists only if the evaluation supplied one consistent value.
/** @param {Assessments} assessments @returns {number | null} */
export function evaluationThreshold(assessments) {
  const values = new Set(Object.values(assessments).map(a => a.threshold).filter(Number.isFinite));
  return values.size === 1 ? values.values().next().value : null;
}

// Rows of CSV or TSV text under RFC 4180: a quoted field can hold the
// delimiter, a line break, and a quotation mark written twice. Lines end in LF
// or CRLF, and a leading byte order mark is dropped. As in Python's csv module,
// a quotation mark inside an unquoted field is kept as text. Each row is
// {cells, line}, with the line it starts on; blank lines are skipped.
export function parseDelimited(text, delimiter = ',') {
  const rows = [];
  let cells = [], cell = '', quoted = false, closed = false, line = 1, start = 1, opened = 1;
  const finishRow = () => {
    cells.push(cell);
    if (cells.length > 1 || cells[0] !== '' || closed) rows.push({cells, line: start});
    cells = []; cell = ''; closed = false; start = line;
  };
  for (let i = text.charCodeAt(0) === 0xFEFF ? 1 : 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') {
        if (char === '\n') line++;
        cell += char;
      } else if (text[i + 1] === '"') { cell += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (char === delimiter) {
      cells.push(cell); cell = ''; closed = false;
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      line++;
      finishRow();
    } else if (closed) {
      throw Error('Line ' + line + ', column ' + (cells.length + 1) + ': a quoted field must end at a ' +
        (delimiter === '\t' ? 'tab' : 'comma') + ' or a line break.');
    } else if (char === '"' && cell === '') { quoted = true; opened = line; }
    else cell += char;
  }
  if (quoted) throw Error('Line ' + opened + ', column ' + (cells.length + 1) + ': a quoted field is never closed.');
  if (cell !== '' || cells.length || closed) finishRow();
  return rows;
}

// Judge rows from a CSV or TSV table whose header row names the fields. An
// empty cell leaves its field out, and a number in `score`, `threshold`, or
// `sample` is read as a number; every other cell stays text, as in the server's tables.
const NUMERIC_FIELDS = new Set(['score', 'threshold', 'sample']);
function judgeTable(text, delimiter) {
  const [header, ...body] = parseDelimited(text, delimiter);
  if (!header) throw Error('The file has no header row.');
  const names = header.cells.map(name => name.trim());
  names.forEach((name, index) => {
    if (name && names.indexOf(name) !== index) throw Error('Columns ' + (names.indexOf(name) + 1) + ' and ' + (index + 1) + ' are both named ' + name + '.');
  });
  if (!names.includes('id')) throw Error('The header row needs an id column.');
  return body.map(({cells, line}, index) => {
    const where = 'Row ' + (index + 1) + ' (line ' + line + ')';
    if (cells.length !== names.length) throw Error(where + ' has ' + cells.length + ' fields, but the header has ' + names.length + '.');
    return Object.fromEntries(cells.flatMap((cell, column) => {
      if (cell === '') return [];
      const name = names[column];
      if (!name) throw Error(where + ' has a value in column ' + (column + 1) + ', which the header leaves unnamed.');
      return [[name, NUMERIC_FIELDS.has(name) && NUMERIC.test(cell.trim()) ? Number(cell) : cell]];
    }));
  });
}

// A judge results file: a JSON array of rows, JSON Lines, an object
// {"judge": name, "threshold": number, "positive": label, "results": [...]},
// or a CSV or TSV table with one row per assessment. A `.csv` or `.tsv` file
// name chooses the table; without a name, text that is not JSON is read as a
// table, with tabs when its first line has one. Table cells carry no types,
// so `untyped` tells judgeResults to match numeric text by value.
export function parseJudgeFile(text, fileName = '') {
  const extension = /\.([^.]+)$/.exec(fileName)?.[1].toLowerCase();
  let delimiter = {csv: ',', tsv: '\t'}[extension], data;
  if (!delimiter) {
    try { data = JSON.parse(text); } catch {
      try { data = text.split('\n').filter(line => line.trim()).map(line => JSON.parse(line)); } catch {
        if (fileName || /^\uFEFF?\s*[[{]/.test(text)) throw Error('Choose a JSON, JSON Lines, CSV, or TSV file of judge results.');
        delimiter = /^[^\r\n]*\t/.test(text) ? '\t' : ',';
      }
    }
  }
  if (delimiter) return {rows: judgeTable(text, delimiter), name: '', threshold: null, positive: '', untyped: true};
  const wrapped = !Array.isArray(data) && Array.isArray(data?.results);
  const rows = Array.isArray(data) ? data : wrapped ? data.results : [data];
  return {
    rows, name: wrapped && typeof data.judge === 'string' ? data.judge.trim() : '',
    threshold: wrapped && Number.isFinite(data.threshold) ? data.threshold : null,
    positive: wrapped && typeof data.positive === 'string' ? data.positive : '',
    untyped: false,
  };
}

// The server writes the number 1.0 as "1.0" where JavaScript writes "1", so a
// number in a results file is matched to source IDs and label names by value.
const NUMERIC = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

// One spelling for all numeric text of the same value. Number would round, so
// that long IDs such as 9007199254740992 and 9007199254740993 read the same.
function exactNumber(text) {
  // Callers pass only text that NUMERIC matches, so this pattern matches too.
  const [, sign, whole, fraction, exponent = '0'] = /** @type {RegExpExecArray} */ (/^(-?)(\d*)\.?(\d*)(?:[eE](.+))?$/.exec(text));
  const digits = (whole + fraction).replace(/^0+/, ''), significant = digits.replace(/0+$/, '');
  if (!significant) return '0';
  return sign + significant + 'e' + (BigInt(exponent) + BigInt(digits.length - significant.length - fraction.length));
}

// Maps each value to the one name that `read` gives it, or to null when two do.
function namesByValue(names, read) {
  const values = new Map();
  for (const name of names) {
    if (!NUMERIC.test(name)) continue;
    const value = read(name);
    values.set(value, values.has(value) && values.get(value) !== name ? null : name);
  }
  return values;
}

// Each row names a trajectory by Loupe's ID, or by the dataset's source ID
// when exactly one trajectory has it. Rows for other trajectories are skipped.
// A row can name its judge in a `judge` string, so one file can hold several
// judges' assessments of the same trajectories. `judges` lists them in the
// order first seen, with '' for rows that name none, and `assessments` is the
// first judge's. Rows that name no judge belong to the one named `unnamed`.
// With `untyped`, as for a CSV or TSV file, an `id` or `verdict` written as a
// number is also matched by value, the way a JSON number is, but exactly: a
// JSON number is already rounded, so its names are rounded to match.
/** @param {any[]} rows @param {RecordSummary[]} catalog @param {string} [unnamed] @param {{untyped?: boolean}} [options] */
export function judgeResults(rows, catalog, unnamed = '', {untyped = false} = {}) {
  const ids = new Set(catalog.map(record => record.id)), bySource = new Map();
  for (const record of catalog) {
    const source = String(record.source_id);
    bySource.set(source, bySource.has(source) ? null : record.id);
  }
  const read = untyped ? exactNumber : Number;
  const sourceValues = namesByValue(bySource.keys(), read);
  const labelValues = namesByValue(catalog.map(record => labelName(record.label)), read);
  const judges = new Map();
  const number = value => (typeof value === 'number' || untyped && typeof value === 'string') && NUMERIC.test(String(value)) ? read(value) : null;
  // A row with a `sample` number is one sample of its judge's assessment, as a long table writes them.
  const sampled = new Map();
  let skipped = 0, count = 0;
  rows.forEach((row, index) => {
    const sample = row && typeof row === 'object' && row.sample != null ? row.sample : null;
    const order = typeof sample === 'number' || typeof sample === 'string' && NUMERIC.test(sample.trim()) ? Number(sample) : NaN;
    if (sample !== null && !Number.isFinite(order)) throw Error('Row ' + (index + 1) + ' has a sample that is not a number.');
    const whole = sample === null ? judgeAssessment(row) : null;
    const key = typeof row?.id === 'string' || Number.isFinite(row?.id) ? String(row.id) : '';
    if (!key || sample === null && !whole) throw Error('Row ' + (index + 1) + ' needs an id and a verdict, a numeric score, or samples.');
    let id = ids.has(key) ? key : bySource.get(key);
    if (id === undefined && number(row.id) !== null) id = bySource.get(sourceValues.get(number(row.id)));
    if (!id) { skipped++; return; }
    const name = typeof row.judge === 'string' && row.judge.trim() || unnamed;
    if (!judges.has(name)) judges.set(name, Object.create(null));
    const assessments = judges.get(name);
    if (sample !== null) {
      if (!sampled.has(assessments)) sampled.set(assessments, new Map());
      const byId = sampled.get(assessments);
      if (!byId.has(id)) byId.set(id, new Map());
      if (byId.get(id).has(order)) throw Error('Row ' + (index + 1) + ' repeats sample ' + sample + ' of ' + id + (name ? ' by ' + name : '') + '.');
      // A table's cells are text, so `valid` and `cut_off` read false and true from their usual spellings.
      const flag = value => typeof value === 'string' ? value.trim().toLowerCase() : value;
      byId.get(id).set(order, {...row, valid: ![false, 'false', '0', 'no'].includes(flag(row.valid)), cut_off: [true, 'true', '1', 'yes'].includes(flag(row.cut_off))});
      return;
    }
    const assessment = /** @type {JudgeAssessment} */ (whole);
    if (number(row.verdict) !== null) assessment.verdict = labelValues.get(number(row.verdict)) || assessment.verdict;
    if (assessments[id]) {
      throw Error('Row ' + (index + 1) + ' is a second assessment of ' + id + (name ? ' by ' + name : '') +
        '. To load several judges, give each row its judge’s name in a judge field; to load samples, give each a sample number.');
    }
    assessments[id] = assessment;
    count++;
  });
  // Sample rows join the row without a sample for the same record and judge, or make an assessment of their own.
  for (const [assessments, byId] of sampled) {
    for (const [id, samples] of byId) {
      const ordered = [...samples].sort(([a], [b]) => a - b).map(([, row]) => row);
      const own = assessments[id], merged = judgeSamples(ordered);
      if (!own) count++;
      const base = own ?? {verdict: '', score: null, recorded: null, reasoning: ''};
      assessments[id] = {...base, samples: merged, recorded: own ? own.recorded ?? own.score : null,
        score: combineSamples(merged, own ? own.recorded ?? own.score : null)};
    }
  }
  const list = [...judges].map(([name, assessments]) => ({name, assessments}));
  return {assessments: list[0]?.assessments ?? Object.create(null), judges: list, count, skipped};
}

// Whether the judges that gave this record a verdict gave different ones.
// Each judge is a map of assessments, read with the same threshold and
// positive label. Uncertain verdicts are left out, as in every comparison.
/** @param {string} id @param {Assessments[]} judges @param {JudgeReading} [options] */
export function judgesDiffer(id, judges, options = {}) {
  const verdicts = new Set();
  for (const assessments of judges) {
    const verdict = judgeVerdict(assessments[id], options);
    if (verdict && verdict !== 'uncertain') verdicts.add(verdict);
  }
  return verdicts.size > 1;
}

// The judge's category for a trajectory: its stated verdict, or else its
// score set against the threshold when the dataset has two labels.
/** @param {JudgeAssessment | null | undefined} assessment @param {JudgeReading} [reading] @returns {string} */
export function judgeVerdict(assessment, {threshold = null, positive = '', negative = ''} = {}) {
  if (!assessment) return '';
  if (assessment.verdict) return assessment.verdict;
  if (assessment.score === null || threshold === null || !positive || !negative) return '';
  return assessment.score >= threshold ? positive : negative;
}

// A judge verdict against the dataset label: 'agree', 'disagree', or '' when
// they are not compared. With a positive label, a disagreement is 'fp' when the
// judge said positive and 'fn' when the label is positive.
/** @param {RecordSummary} record @param {string} verdict @param {string} [positive] */
export function judgeOutcome(record, verdict, positive = '') {
  const agreement = labelAgreement(record, {verdict});
  if (agreement !== 'disagree' || !positive) return agreement;
  return verdict === positive ? 'fp' : labelName(record.label) === positive ? 'fn' : 'disagree';
}

// Counts for the judge summary. `matrix[label][verdict]` covers every labeled
// record the judge gave a verdict; agreement, kappa, and the false positive and
// false negative counts leave out uncertain verdicts, as review comparisons do.
// `reviewed` and `differs` compare the judge with the reader's own judgments.
/** @param {RecordSummary[]} catalog @param {JudgeReading & {assessments: Assessments}} judge @param {Record<string, Review>} [reviews] */
export function judgeStats(catalog, judge, reviews = {}) {
  const matrix = Object.create(null), labelCounts = Object.create(null), verdictCounts = Object.create(null), totals = Object.create(null);
  const labels = [], extra = [];
  let assessed = 0, compared = 0, agree = 0, falsePositives = 0, falseNegatives = 0, reviewed = 0, differs = 0;
  for (const record of catalog) {
    const assessment = judge.assessments[record.id];
    if (!assessment) continue;
    assessed++;
    const verdict = judgeVerdict(assessment, judge), name = labelName(record.label);
    if (!verdict) continue;
    totals[verdict] = (totals[verdict] || 0) + 1;
    const mine = reviews[record.id]?.verdict || '';
    if (mine && mine !== 'uncertain' && verdict !== 'uncertain') { reviewed++; if (mine !== verdict) differs++; }
    if (!name) continue;
    if (!matrix[name]) { matrix[name] = Object.create(null); labels.push(name); }
    if (!extra.includes(verdict)) extra.push(verdict);
    matrix[name][verdict] = (matrix[name][verdict] || 0) + 1;
    const outcome = judgeOutcome(record, verdict, judge.positive);
    if (!outcome) continue;
    compared++;
    labelCounts[name] = (labelCounts[name] || 0) + 1;
    verdictCounts[verdict] = (verdictCounts[verdict] || 0) + 1;
    if (outcome === 'agree') agree++;
    if (outcome === 'fp') falsePositives++;
    if (outcome === 'fn') falseNegatives++;
  }
  // Verdict columns follow the label rows, so agreements sit on the diagonal.
  const verdicts = [...labels.filter(name => extra.includes(name)), ...extra.filter(verdict => !labels.includes(verdict))];
  return {assessed, compared, agree, kappa: cohenKappa(compared, agree, labelCounts, verdictCounts),
    falsePositives, falseNegatives, reviewed, differs, labels, verdicts, matrix, totals};
}
