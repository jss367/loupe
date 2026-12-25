import {labelName} from './model.mjs';
import {thresholdForFalseAlarmRate} from './score-axis.mjs';
import {lineDiff} from './tool-calls.mjs';
import {precisionRecall, scoreAgreement} from './score-stats.mjs';

// Integrate the empirical ROC through a false-alarm rate of `limit` and divide
// by the width. Ties move together, with linear interpolation across their segment.
function scoreMetrics(rows, column, positives, negatives, budget, fixedCutoff, limit) {
  const sorted = [...rows].sort((a, b) => b.scores[column] - a.scores[column]);
  const negativeScores = sorted.filter(row => !row.positive).map(row => row.scores[column]);
  const cutoff = fixedCutoff ?? thresholdForFalseAlarmRate(negativeScores, budget) ?? Infinity;
  let tp = 0, fp = 0, area = 0;
  const points = [[0, 0]];
  for (let i = 0; i < sorted.length;) {
    const score = sorted[i].scores[column];
    do {
      if (sorted[i].positive) tp++;
      else fp++;
      i++;
    } while (i < sorted.length && sorted[i].scores[column] === score);
    const [x, y] = points[points.length - 1];
    const nextX = fp / negatives, nextY = tp / positives;
    const width = Math.min(limit, nextX) - x;
    if (width > 0) {
      const endY = y + (nextY - y) * width / (nextX - x);
      area += width * (y + endY) / 2;
    }
    points.push([nextX, nextY]);
  }
  const flagged = rows.filter(row => row.scores[column] >= cutoff);
  const hits = flagged.filter(row => row.positive).length;
  const pr = precisionRecall(rows.map(row => ({score: row.scores[column], positive: row.positive})));
  return {cutoff, points, pauc: area / limit, detection: hits / positives, falseAlarm: (flagged.length - hits) / negatives,
    precision: flagged.length ? hits / flagged.length : null, pr};
}

// pAUROC runs to the false-alarm budget, or to 20% when a fixed score sets the cutoff.
export const paucLimit = (budget, fixedCutoff) => Number.isFinite(fixedCutoff) || !(budget > 0 && budget <= 100) ? 0.2 : budget / 100;

export function compareScores(records, judges, positive, negative, budget, fixedCutoff) {
  const rows = [], exclusive = [0, 0], limit = paucLimit(budget, fixedCutoff);
  for (const record of records) {
    const label = labelName(record.label);
    if (label !== positive && label !== negative) continue;
    const scores = judges.map(judge => judge.assessments[record.id]?.score);
    if (scores.every(Number.isFinite)) rows.push({record, scores, positive: label === positive});
    else scores.forEach((score, index) => { if (Number.isFinite(score)) exclusive[index]++; });
  }
  const positives = rows.filter(row => row.positive).length, negatives = rows.length - positives;
  const metrics = positives && negatives ? judges.map((_, i) => scoreMetrics(rows, i, positives, negatives, budget, fixedCutoff, limit)) : [];
  const cutoffs = Number.isFinite(fixedCutoff) ? [fixedCutoff, fixedCutoff] : metrics.map(metric => metric.cutoff);
  const groups = Array.from({length: 2}, () => Array.from({length: 4}, () => /** @type {typeof rows} */ ([])));
  for (const row of cutoffs.length ? rows : []) {
    const first = row.scores[0] >= cutoffs[0], second = row.scores[1] >= cutoffs[1];
    groups[row.positive ? 0 : 1][first ? (second ? 0 : 1) : (second ? 2 : 3)].push(row);
  }
  // Agreement needs no labels or cutoffs, so it covers every shared row.
  const agreement = scoreAgreement(rows.map(row => [row.scores[0], row.scores[1]]));
  return {rows, positives, negatives, exclusive, metrics, cutoffs, groups, agreement, limit};
}

function messageLines(messages) {
  // STRIDE regenerates message and call IDs after insertions.
  const calls = new Map();
  return messages.map(({id, tool_calls, tool_call_id, ...message}) => {
    if (tool_calls) message.tool_calls = tool_calls.map(({id, ...call}) => {
      calls.set(id, call);
      return call;
    });
    if (tool_call_id != null) message.tool = calls.get(tool_call_id) ?? tool_call_id;
    return JSON.stringify(message, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(key => [key, v[key]])) : v);
  }).join('\n');
}

export function changedMessages(before, after) {
  let left = 0, right = 0;
  const changes = [];
  for (const [op] of lineDiff(messageLines(before), messageLines(after))) {
    if (op !== ' ') changes.push({side: op === '-' ? 0 : 1, index: op === '-' ? left : right});
    if (op !== '+') left++;
    if (op !== '-') right++;
  }
  return changes;
}
