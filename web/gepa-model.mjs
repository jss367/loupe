/* The GEPA page's logic that does not touch the page: formatting, the path to the chosen prompt, chart ticks,
   word-diff counts, and score comparisons. export_gepa.py writes the page as one standalone file, so it places
   this file, up to its export list, inside the page's script, as it does prompt-diff.mjs. The Node tests import it. */
const esc = s => String(s).replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
const fmt = (x, d = 3) => x == null ? "–" : x.toFixed(d);
// A null score is a candidate GEPA proposed but never evaluated, not a zero.
const fmtScore = c => c.score == null ? "unscored" : fmt(c.score);
const isScored = r => r.cands.some(c => c.score != null);
const fmtInt = x => Math.round(x).toLocaleString("en-US");
const key = (runId, candId) => JSON.stringify([runId, candId]);
// JSON dictionaries may contain Object.prototype names; absent keys must stay absent.
const own = (obj, key) => Object.hasOwn(obj, key) ? obj[key] : undefined;
const cand = (r, id) => r.cands.find(c => c.id === id);
const parentOf = (r, c) => c.parents.length ? cand(r, c.parents[0]) : null;
const label = r => (r.group ? r.group + ": " : "") + r.title;

function pathToBest(r) {
  const seen = new Set(), todo = [r.best];
  while (todo.length) {
    const id = todo.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    const c = cand(r, id);
    if (c) todo.push(...c.parents);
  }
  return seen;
}
function metricNames(r) { return [...new Set(r.cands.flatMap(c => Object.keys(c.metrics)))]; }

/* The candidate metrics a run has numbers for, as {name, label, note}. The metrics the run file lists in
   "held_out" come first, in its order, with their display names and notes; then the others, in the order found. */
function metricChoices(r) {
  const measured = metricNames(r).filter(m => r.cands.some(c => Number.isFinite(own(c.metrics, m))));
  const declared = (r.replay?.held_out || []).filter(h => measured.includes(h.metric));
  const named = new Set(declared.map(h => h.metric));
  return [...declared.map(h => ({name: h.metric, label: h.label || h.metric, note: h.note || ""})),
    ...measured.filter(m => !named.has(m)).map(m => ({name: m, label: m, note: ""}))];
}
// A metric's display name: its "label" in the run's "held_out" list, or its own name.
const metricLabel = (r, m) => (r.replay?.held_out || []).find(h => h.metric === m)?.label || m;
// A metric's [low, high] interval on a candidate, or undefined when the run gives none.
const intervalOf = (c, m) => c.intervals ? own(c.intervals, m) : undefined;
const fmtInterval = iv => iv ? ` (${fmt(iv[0])}–${fmt(iv[1])})` : "";

/* Spearman's rank correlation of paired values, with tied values sharing their average rank. rho is null with
   fewer than three pairs or when either side has no spread. */
function ranks(values) {
  const order = values.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
  const out = new Array(values.length);
  for (let i = 0; i < order.length;) {
    let j = i;
    while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j++;
    for (let k = i; k <= j; k++) out[order[k][1]] = (i + j) / 2 + 1;
    i = j + 1;
  }
  return out;
}
function rankCorrelation(xs, ys) {
  const n = xs.length;
  if (n < 3) return {rho: null, n};
  const rx = ranks(xs), ry = ranks(ys), mean = (n + 1) / 2;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = rx[i] - mean, dy = ry[i] - mean;
    sxy += dx * dy; sxx += dx * dx; syy += dy * dy;
  }
  return {rho: sxx && syy ? sxy / Math.sqrt(sxx * syy) : null, n};
}

/* How the chosen prompt compares with the run's baseline on one value, as a sentence, or "" when either lacks
   the value. valueOf returns a candidate's number or null. */
function baselineSummary(r, valueOf, name) {
  const base = r.baseline == null ? null : cand(r, r.baseline), chosen = r.best == null ? null : cand(r, r.best);
  const v = c => c ? valueOf(c) : null;
  if (!Number.isFinite(v(base))) return "";
  const baseName = `${r.baselineLabel.toLowerCase()} #${base.id}`;
  const others = r.cands.filter(c => c !== base && Number.isFinite(v(c)));
  const higher = others.filter(c => v(c) - v(base) > TIE).length;
  const beat = `${higher} of ${others.length} other prompt${others.length === 1 ? "" : "s"} score${others.length === 1 ? "s" : ""} higher than the ${baseName}.`;
  if (!chosen || chosen === base || !Number.isFinite(v(chosen)))
    return `The dashed line is the ${baseName}'s ${name}, ${fmt(v(base))}. ${others.length ? beat : ""}`.trim();
  const d = v(chosen) - v(base);
  const side = Math.abs(d) <= TIE ? "the same as" : d > 0 ? `${fmt(d)} above` : `${fmt(-d)} below`;
  return `The chosen prompt #${chosen.id} has ${name} ${fmt(v(chosen))}, ${side} the ${baseName}'s ${fmt(v(base))} (the dashed line). ${beat}`;
}

/* chart ticks */
// Round values from lo to hi, about n of them. With `integer`, only whole numbers, for an axis that counts things.
function niceTicks(lo, hi, n, {integer = false} = {}) {
  const span = hi - lo;
  if (!(span > 0) || !Number.isFinite(span)) return [];
  const raw = span / Math.max(1, n), mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const fits = s => !integer || (s >= 1 && Number.isInteger(s));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => span / s <= n && fits(s)) || (integer ? Math.max(1, mag * 10) : mag * 10);
  if (!(step > 0)) return [];
  // Round each tick to the step's decimals, so 3 * 0.2 reads 0.6 and not 0.6000000000000001.
  const decimals = Math.max(0, 1 - Math.floor(Math.log10(step)));
  const round = v => decimals <= 100 ? Number(v.toFixed(decimals)) : v;
  const first = Math.ceil(lo / step), out = [];
  // Index-based and bounded: repeated floating-point addition must not stall.
  for (let i = 0; i < 100; i++) {
    const v = round((first + i) * step);
    if (v > hi) break;
    if (v >= lo && (!out.length || v > out[out.length - 1])) out.push(v);
  }
  return out;
}
// Ticks for an axis drawn in units divided by k: each tick's value in the data's own units, and its place `at` on the
// divided axis. The values are round in the data's units. When the data's span is too large for a number, the ticks
// fall back to round values of the divided axis.
function scaledTicks(lo, hi, k, n, opts) {
  if (Number.isFinite(hi * k - lo * k)) return niceTicks(lo * k, hi * k, n, opts).map(value => ({value, at: value / k}));
  return niceTicks(lo, hi, n).map(at => ({value: at * k, at}));
}
// A tick's label: its value without the floating-point noise of the last digits.
function tickLabel(value) {
  return String(Number(value.toPrecision(12)));
}
function stepTicks(values, limit = 11) {
  // Use observed values directly: normalized round trips can lose integer identity.
  const unique = [...new Set(values)].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  if (unique.length <= limit) return unique;
  return Array.from({length: limit}, (_, i) => unique[Math.round(i * (unique.length - 1) / (limit - 1))]);
}

/* the runs that start from another run's prompt, in the order the chain above the charts shows them */
function chainNodes(runs) {
  const children = runs.filter(r => r.seededFrom);
  const nodes = [];
  const addRun = (r, prefix, candidateId = r.best) => {
    const best = cand(r, candidateId) ?? r.cands[0];
    nodes.push({prefix, run: r, c: best, title: `${label(r)} (#${best.id})`, sub: r.outcome || `${r.metric.toLowerCase()} ${fmtScore(best)}`});
  };
  for (const root of runs.filter(r => !r.seededFrom && children.some(c => c.seededFrom.run === r.id))) {
    const seed = root.cands.find(c => !c.parents.length) || root.cands[0];
    nodes.push({prefix: nodes.length ? "·" : "", run: root, c: seed, title: `${root.group || root.title} seed (#${seed.id})`, sub: `${root.metric.toLowerCase()} ${fmtScore(seed)}`});
    const visit = parent => {
      const next = runs.filter(r => r.seededFrom && r.seededFrom.run === parent.id);
      if (!next.length) { addRun(parent, "→"); return; }
      next.forEach((child, i) => {
        addRun(parent, i ? "or" : "→", child.seededFrom.candidate);
        visit(child);
      });
    };
    visit(root);
  }
  return nodes;
}

/* theme heatmap: the color step for a count, on a square-root scale up to the largest count; -1 for none */
const SEQ = ["--seq-1", "--seq-2", "--seq-3", "--seq-4", "--seq-5", "--seq-6", "--seq-7"];
function binOf(v, max) {
  if (!v) return -1;
  return Math.min(SEQ.length - 1, Math.floor((Math.sqrt(v) / Math.sqrt(max)) * (SEQ.length - 0.001)));
}

/* a word diff from diffTokens as HTML, with the number of words it adds and removes */
function diffMarkup(ops) {
  let added = 0, removed = 0;
  const html = ops.map(o => {
    const w = o.s.trim() ? o.s.trim().split(/\s+/).length : 0;
    if (o.t === "+") { added += w; return `<ins>${esc(o.s)}</ins>`; }
    if (o.t === "-") { removed += w; return `<del>${esc(o.s)}</del>`; }
    return esc(o.s);
  }).join("");
  return {html, added, removed};
}

/* the evidence counts a run's coverage records */
const coverageText = counts => [["trajectories", "trajectories"], ["answers", "answers"], ["findings", "findings"],
  ["refused_answers", "refusals"], ["repeated_answer_cells", "cells with repeated answers"]]
  .filter(([field]) => Number.isFinite(counts[field])).map(([field, label]) => counts[field] + " " + label).join(" · ");

/* each transcript's monitor scores under two prompts, the largest drop first; change is null unless each prompt has one numeric score */
function scoreChanges(records, before, after) {
  function scores(row, prompt) {
    return (row.monitor_answers || []).filter(a => a.prompt === prompt.id)
      .map(a => a.refused ? "Refused" : Number.isFinite(a.score) ? a.score : "Unscored");
  }
  const compared = Object.values(records).map(row => ({id: row.id, before: scores(row, before), after: scores(row, after)}));
  const single = x => x.before.length === 1 && x.after.length === 1 &&
    Number.isFinite(x.before[0]) && Number.isFinite(x.after[0]);
  const change = x => single(x) ? x.after[0] - x.before[0] : Infinity;
  compared.sort((a, b) => change(a) - change(b) || a.id.localeCompare(b.id));
  return compared.map(x => ({...x, change: single(x) ? change(x) : null}));
}

/* per-example validation scores against the comparison prompt's, when it scored any of the same examples;
   with one, the largest changes come first. Changes within TIE of zero are ties. */
const TIE = 1e-9;
function exampleChanges(subscores, baseScores) {
  const ids = Object.keys(subscores);
  const shared = baseScores ? ids.filter(id => Object.hasOwn(baseScores, id) && baseScores[id] != null).length : 0;
  const other = shared ? baseScores : null;
  const rows = ids.map(id => ({id, now: subscores[id], then: other && Object.hasOwn(other, id) ? other[id] : undefined}))
    .map(x => ({...x, delta: x.then == null ? null : x.now - x.then}));
  if (other) rows.sort((a, b) => (Math.abs(b.delta ?? 0) - Math.abs(a.delta ?? 0)) || a.id.localeCompare(b.id));
  return {ids, other, rows, better: rows.filter(x => x.delta != null && x.delta > TIE).length,
    worse: rows.filter(x => x.delta != null && x.delta < -TIE).length,
    same: rows.filter(x => x.delta != null && Math.abs(x.delta) <= TIE).length};
}

export {esc, fmt, fmtScore, isScored, fmtInt, key, own, cand, parentOf, label, pathToBest, metricNames, metricChoices,
  metricLabel, intervalOf, fmtInterval, rankCorrelation, baselineSummary, niceTicks, scaledTicks, tickLabel, stepTicks,
  chainNodes, SEQ, binOf, diffMarkup, coverageText, scoreChanges, TIE, exampleChanges};
