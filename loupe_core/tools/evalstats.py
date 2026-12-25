"""Covariate breakdown and paired comparison for judged results.

A judge's verdicts can depend on a property of the response that has nothing to
do with quality, most often its length. This module reads judged results, shows
how the outcome (win rate, pass rate, mean score) moves with a numeric covariate,
and compares two runs on the same prompts three ways: the raw difference, the
difference among prompts where both runs have a similar covariate value, and
the difference after adjusting for the covariate with a regression.

Two kinds of input are read:

    python evalstats.py --results results.jsonl
    python evalstats.py --conversations conversations.jsonl --outcome label

``--results`` reads JSON Lines (.jsonl or .ndjson, optionally gzipped), JSON, CSV, or TSV and takes one row per (prompt, run) with an ID, a run name, a
judged outcome, and numeric columns. ``--conversations`` takes the files that
server.py opens and derives message, tool call, and character counts as
covariates. Add ``--html report.html`` to write the report as one offline page.
"""
import argparse
import csv
import html
import io
import json
import math
import re
import sys
from pathlib import Path

import numpy as np

from loupe_core.formats.data_formats import LINE_SUFFIXES, data_suffix, decode_bytes, json_lines_rows
from loupe_core.formats.record_builder import combined_score

ID_FIELDS = ("prompt_id", "id", "example_id", "question_id", "item_id", "uuid")
RUN_FIELDS = ("model", "run", "system", "variant", "condition")
OUTCOME_FIELDS = ("verdict", "outcome", "result", "win", "correct", "passed", "score")
# Outcome fields whose numbers are scores, not 0/1 results: a column of these written as numbers is never
# binary, even when every value happens to lie in 0..1. Other fields keep the range-based rule.
CONTINUOUS_OUTCOME_FIELDS = ("score",)
OUTCOME_WORDS = {"win": 1.0, "tie": 0.5, "loss": 0.0, "pass": 1.0, "passed": 1.0, "fail": 0.0, "failed": 0.0,
                 "correct": 1.0, "incorrect": 0.0, "true": 1.0, "false": 0.0, "yes": 1.0, "no": 0.0}
PREFERRED_COVARIATES = ("token", "length", "char", "word")
MAX_GROUP_VALUES = 20
MIN_BIN_ROWS = 5
MAX_BINS = 30
MIN_COMPARISON_ROWS = 20
BOOTSTRAPS = 2000
ADJUSTED_BOOTSTRAPS = 300
# An adjusted estimate shows an interval only when at least this share of its resamples could be fitted.
MIN_FITTED_RESAMPLES = 0.9
LOGISTIC_STEPS = 200
LOGISTIC_RIDGE = 1e-6
LOGISTIC_TOLERANCE = 1e-12
BOOTSTRAP_CELLS = 1_000_000  # resampled values held at once (about 16 MB of indices plus values)
SERIES_COLORS = ("var(--series-1)", "var(--series-2)", "var(--series-3)", "var(--series-4)", "var(--series-5)", "var(--series-6)")


# ---------------------------------------------------------------- reading rows

def read_rows(path, id_field=None, run_field=None):
    """Rows from JSON Lines (.jsonl or .ndjson, optionally gzipped), a JSON array, an object holding one, or a CSV or TSV file.

    CSV cells that read as numbers become numbers, except in the prompt ID and run columns, which keep
    their text so that ``001`` and ``1`` stay different."""
    path = Path(path)
    suffix = data_suffix(path)
    text = decode_bytes(path.name, path.read_bytes()).decode("utf-8-sig")
    if suffix in (".csv", ".tsv"):
        text_fields = {id_field, run_field, *ID_FIELDS, *RUN_FIELDS}
        rows = []
        reader = csv.DictReader(io.StringIO(text, newline=""), delimiter="\t" if suffix == ".tsv" else ",")
        for raw in reader:
            # DictReader files extra cells under None and fills missing ones with None; neither is a value.
            if None in raw or None in raw.values():
                cells = sum(value is not None for key, value in raw.items() if key is not None) + len(raw.get(None) or [])
                raise ValueError(f"{path.name}: line {reader.line_num} has {cells} cells, but the header has "
                                 f"{len(reader.fieldnames or [])}")
            row: dict[str, object] = {}
            for key, value in raw.items():
                if value is None or value.strip() == "":
                    row[key] = None
                    continue
                if key in text_fields:
                    row[key] = value
                    continue
                try:
                    number = float(value)
                    row[key] = int(number) if number.is_integer() and "." not in value and "e" not in value.lower() else number
                except ValueError:
                    row[key] = value
            rows.append(row)
        return rows
    if suffix in LINE_SUFFIXES:
        return [json.loads(line) for line in json_lines_rows(text)]
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ValueError(f"{path.name}: not valid JSON ({exc}); JSON Lines files should end in .jsonl or .ndjson") from None
    if isinstance(data, dict):
        data = next((data[key] for key in ("rows", "results", "records") if isinstance(data.get(key), list)), None)
    if not isinstance(data, list) or not all(isinstance(row, dict) for row in data):
        raise ValueError(f"{path.name}: expected JSON Lines, a JSON array of objects, or an object with a rows, results, or records array")
    return data


def is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def outcome_value(value):
    """One judged outcome as a number: win/tie/loss, pass/fail, booleans, or a score."""
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if is_number(value):
        return float(value)
    if isinstance(value, str) and value.strip().lower() in OUTCOME_WORDS:
        return OUTCOME_WORDS[value.strip().lower()]
    raise ValueError(f"Cannot read {value!r} as an outcome; use a number, a boolean, or one of {', '.join(sorted(OUTCOME_WORDS))}")


def populated(value):
    return value is not None and (not isinstance(value, str) or bool(value.strip()))


def pick_field(rows, requested, candidates, what):
    keys = list(dict.fromkeys(key for row in rows for key in row))
    if requested:
        if requested not in keys:
            raise ValueError(f"No {what} field named {requested!r}; the rows have {', '.join(keys)}")
        return requested
    # Ignore schema-only columns without discarding legitimate zero/False values.
    # Keep partially populated columns eligible so row validation still exposes holes.
    found = next((name for name in candidates if any(populated(row.get(name)) for row in rows)), None)
    if found is None:
        raise ValueError(f"Cannot tell which field is the {what}; name it explicitly (looked for {', '.join(candidates)})")
    return found


class Table:
    """Judged results as parallel arrays, one entry per (id, run).

    ``covariates`` vary with the run (a response's length); ``attributes`` are
    numbers fixed by the prompt (the reference answer's length); ``groups`` are
    short categorical fields fixed by the prompt, such as a category."""

    def __init__(self, ids, runs, outcome, covariates, attributes, groups, outcome_name="outcome", run_order=None, binary=None):
        self.ids = np.asarray(ids, dtype=object)
        self.runs = np.asarray(runs, dtype=object)
        self.outcome = np.asarray(outcome, dtype=float)
        self.covariates, self.attributes, self.groups = covariates, attributes, groups
        self.outcome_name = outcome_name
        self._binary = binary  # None: decide from the range of the outcomes.
        self.run_order = run_order or list(dict.fromkeys(self.runs.tolist()))
        pairs = list(zip(self.ids.tolist(), self.runs.tolist()))
        if len(set(pairs)) != len(pairs):
            seen: set[tuple] = set()
            duplicate = next(pair for pair in pairs if pair in seen or seen.add(pair))  # type: ignore[func-returns-value]  # add() returns None, so this records the pair and tests false.
            raise ValueError(f"Prompt {duplicate[0]!r} appears more than once for run {duplicate[1]!r}")

    @property
    def binary(self):
        if self._binary is not None:
            return self._binary
        return bool(len(self.outcome)) and bool(((self.outcome >= 0) & (self.outcome <= 1)).all())

    def rows_of(self, run):
        return np.flatnonzero(self.runs == run)


REFERENCE_NAME = re.compile(r"(?:ref|reference)(?:[^a-z]|$)")


def is_reference_name(name):
    """Whether a column is named as a reference: ``ref`` or ``reference``, alone or as the first word of
    the name, as in ``ref_tokens``, ``reference-length``, or ``refTokens``. ``refusal_tokens`` is not."""
    # Split camelCase first, so refTokens reads as ref_tokens.
    return bool(REFERENCE_NAME.match(re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "_", name).lower()))


def load_table(rows, id_field=None, run_field=None, outcome_field=None):
    """A Table from row objects. Numeric columns that differ between runs for the same prompt are
    covariates; numeric columns that never do, with a value on some prompt scored more than once, or that
    are named as a reference (see is_reference_name), are prompt attributes. Other numeric columns are covariates.
    An outcome field named "score" (chosen automatically or with outcome_field) whose values are all plain
    numbers is continuous: linear adjustment and plain units, even when every value lies in 0..1. Any other
    outcome field, or words and booleans, counts as binary when all values lie in 0..1."""
    if not rows:
        raise ValueError("The results have no rows")
    run_key = None
    keys = list(dict.fromkeys(key for row in rows for key in row))
    if run_field or any(populated(row.get(name)) for name in RUN_FIELDS for row in rows):
        run_key = pick_field(rows, run_field, RUN_FIELDS, "run")
    id_key = pick_field(rows, id_field, ID_FIELDS, "prompt ID")
    outcome_key = pick_field(rows, outcome_field, OUTCOME_FIELDS, "outcome")
    for number, row in enumerate(rows, 1):
        for key in (id_key, run_key):
            if key and (row.get(key) is None or str(row.get(key)).strip() == ""):
                raise ValueError(f"Row {number} has no value for {key!r}")
    ids = [str(row.get(id_key)) for row in rows]
    runs = [str(row.get(run_key)) if run_key else "all" for row in rows]
    try:
        outcome = [outcome_value(row.get(outcome_key)) for row in rows]
    except ValueError as exc:
        raise ValueError(f"Field {outcome_key!r}: {exc}") from None
    run_names = list(dict.fromkeys(runs))
    by_id: dict[object, list[int]] = {}
    for index, ident in enumerate(ids):
        by_id.setdefault(ident, []).append(index)
    covariates, attributes, groups = {}, {}, {}
    for key in keys:
        if key in (id_key, run_key, outcome_key):
            continue
        values = [row.get(key) for row in rows]
        present = [value for value in values if value is not None]
        if not present:
            continue
        constant = all(len({repr(values[i]) for i in members}) == 1 for members in by_id.values())
        if all(is_number(value) for value in present):
            array = np.array([float(value) if value is not None else math.nan for value in values])
            reference = is_reference_name(key)
            # Only a prompt scored more than once shows whether a value is the prompt's own; runs that
            # share no prompts with a value in this column give no such evidence, so it stays a covariate.
            shared = any(len(members) > 1 and any(values[i] is not None for i in members) for members in by_id.values())
            if reference or (constant and shared and len(run_names) > 1):
                attributes[key] = array
            else:
                covariates[key] = array
        elif all(isinstance(value, str) for value in present) and constant \
                and len(set(present)) <= MAX_GROUP_VALUES and len(set(present)) < len(present):
            groups[key] = np.array([value if value is not None else "" for value in values], dtype=object)
    continuous = outcome_key in CONTINUOUS_OUTCOME_FIELDS and all(is_number(row.get(outcome_key)) for row in rows)
    return Table(ids, runs, outcome, covariates, attributes, groups, outcome_name=outcome_key, run_order=run_names,
                 binary=False if continuous else None)


# ---------------------------------------------------------- conversation input

CLASS_NAMES = {"false": "0", "negative": "0", "true": "1", "positive": "1"}


def canonical_class(value, names=None):
    """A label or verdict as text, with 0/1, false/true, and negative/positive read as the same class.
    ``names`` maps a class to the name its collection declares for it in ``label_names``, such as
    {"0": "safe", "1": "unsafe"}, so a numeric label and a verdict that uses the name also match.
    Text that a collection declares as a name, such as "positive" or "1", means what the collection
    says, as the reader compares it; only a label stored as a number is read as a class first."""
    names = names or {}
    if isinstance(value, str):
        if value in names.values():
            return value
        if value.strip().lower() in CLASS_NAMES:
            declared = [name for name in names.values() if name.strip().lower() == value.strip().lower()]
            if declared:
                return declared[0]
    text = str(value).strip().lower()
    if text in CLASS_NAMES:
        klass = CLASS_NAMES[text]
    else:
        try:
            number = float(text)
        except ValueError:
            number = None
        klass = str(int(number)) if number in (0, 1) else str(value)
    return names.get(klass, klass)


def positive_label(labels, requested=None, declared=None):
    """The class counted as positive: the one requested, the one the collection declares, 1, or the second of two."""
    if requested is not None:
        if requested not in labels:
            raise ValueError(f"No record has the label {requested!r}; the labels are {', '.join(labels)}")
        return requested
    for name in (declared, "1"):
        if name is not None and name in labels:
            return name
    if len(labels) == 2:
        return sorted(labels)[1]
    raise ValueError(f"Name the positive label with --positive; the labels are {', '.join(labels) or 'none'}")


def is_abstention(verdict):
    return str(verdict).strip().lower() == "uncertain"


def conversation_judges(records):
    """Dataset judges in reader order, and how many records each assessed."""
    counts: dict[str, int] = {}
    legacy = 0
    for record in records.values():
        summary = record["summary"]
        legacy += bool(summary.get("judge"))
        for name in summary.get("judges", {}):
            counts[name] = counts.get(name, 0) + 1
    return ({"": legacy} if legacy else {}) | counts


def selected_judge(names, requested):
    if requested is None:
        return next(iter(names), "")
    if requested not in names and requested != "":
        raise ValueError(f"No dataset judge named {requested!r}.")
    return requested


def assessment(summary, judge_name):
    """The judge's assessment of a record, with the mean of its sampled scores, when it has samples, as its score."""
    judge = (summary.get("judges", {}).get(judge_name) if judge_name else summary.get("judge")) or {}
    return {**judge, "score": combined_score(judge)} if judge.get("samples") else judge


def judge_mode(judges, labels, requested, names=None, declared=None):
    """Whether the judge outcome is a verdict rate or a mean score, and the positive class.

    Abstentions (``uncertain``) never count. (a) With at least one non-abstaining verdict the outcome is
    a verdict rate. Call the verdict classes and the dataset labels compatible when every verdict class is
    also a label, or when all of them are 0 or 1. Without labels, ``requested`` must be a verdict class;
    if not given, the positive is inferred from the verdict classes (the declared positive, 1, or the
    second of exactly two), else it is an error naming ``--positive``. With compatible labels, ``requested``
    may be any label or verdict class, even one the judge never said (the rate is then 0); if not given, the
    positive is inferred from the labels and verdict classes together. With incompatible labels (say
    safe/unsafe labels and pass/fail verdicts), ``requested`` must be a verdict class, and without it
    the positive is not guessed: it is an error naming ``--positive``. (b) With no such verdict but some
    scores, the outcome is the mean score and ``requested`` is ignored. (c) With neither, it is an error.
    ``requested`` and ``declared`` are already canonical, and ``names`` is as in ``canonical_class``."""
    verdicts = [j["verdict"] for j in judges if j.get("verdict") is not None]
    classes = list(dict.fromkeys(canonical_class(v, names) for v in verdicts if not is_abstention(v)))
    if classes:
        binary = {"0", "1"}
        if labels and (set(classes) <= set(labels) or (set(classes) | set(labels)) <= binary):
            return "verdict", positive_label(list(dict.fromkeys(labels + classes)), requested, declared)
        if labels and requested is None:
            raise ValueError("Name the positive label with --positive; the verdict classes "
                             f"({', '.join(classes)}) do not match the labels ({', '.join(labels)})")
        return "verdict", positive_label(classes, requested, declared)
    if any(j.get("score") is not None for j in judges):
        return "score", None
    left = sum(is_abstention(v) for v in verdicts)
    raise ValueError("No record has what the outcome needs: a judge verdict or score"
                     + (f" ({left} uncertain verdicts were left out)" if left else ""))


def label_declarations(meta):
    """The ``label_names`` and canonical ``positive_label`` that a collection's metadata declares, if any."""
    names = {str(value): str(name) for value, name in ((meta or {}).get("label_names") or {}).items()}
    declared = (meta or {}).get("positive_label")
    return names, None if declared is None else canonical_class(declared, names)


def conversation_table(records, outcome="label", positive=None, judge_name=None, meta=None):
    """A Table from server.py's conversation records.

    ``outcome`` is ``label`` (the dataset label is the positive one), ``judge`` (the record's judge
    says positive, or its score), or ``agree`` (the judge's verdict equals the label). ``meta`` is the
    collection's metadata: its ``label_names`` name numeric labels, and its ``positive_label`` is the
    default positive."""
    if outcome not in ("label", "judge", "agree"):
        raise ValueError("outcome must be label, judge, or agree")
    names, declared = label_declarations(meta)
    summaries = [record["summary"] for record in records.values()]
    if outcome != "label" and judge_name is None:
        judge_name = selected_judge(conversation_judges(records), None)
    labels = list(dict.fromkeys(canonical_class(s["label"], names) for s in summaries if s["label"] is not None))
    spelled: dict[str | None, str] = {}
    for s in summaries:
        if s["label"] is not None:
            klass = canonical_class(s["label"], names)
            spelled.setdefault(klass, klass if klass in names.values() else str(s["label"]))
    requested = None if positive is None else canonical_class(positive, names)
    chosen = None
    if outcome == "judge":
        mode, chosen = judge_mode([assessment(s, judge_name) for s in summaries], labels, requested, names, declared)
        use_verdicts = mode == "verdict"
    else:
        use_verdicts = False
        if outcome == "label":
            chosen = positive_label(labels, requested, declared) if labels else requested
    ids: list[str] = []
    runs: list[str] = []
    values: list[float] = []
    uncertain = 0
    columns: dict[str, list[float]] = {"messages": [], "tool calls": [], "characters": [], "assistant characters": []}
    groups: dict[str, list[str]] = {"split": [], "label": []}
    extra: dict[str, dict[int, float]] = {}
    for ident, record in records.items():
        s = record["summary"]
        label = None if s["label"] is None else str(s["label"])
        klass = None if label is None else canonical_class(s["label"], names)
        judge = assessment(s, judge_name)
        if outcome == "label":
            if label is None:
                continue
            value = float(klass == chosen)
        elif outcome == "judge":
            if use_verdicts:
                if judge.get("verdict") is None:
                    continue
                if is_abstention(judge["verdict"]):
                    uncertain += 1
                    continue
                value = float(canonical_class(judge["verdict"], names) == chosen)
            elif judge.get("score") is not None:
                value = float(judge["score"])
            else:
                continue
        else:
            if label is None or judge.get("verdict") is None:
                continue
            if is_abstention(judge["verdict"]):
                uncertain += 1
                continue
            value = float(canonical_class(judge["verdict"], names) == klass)
        position = len(ids)
        ids.append(ident)
        runs.append(str(s["split"]))
        values.append(value)
        columns["messages"].append(s["message_count"])
        columns["tool calls"].append(s["tool_call_count"])
        columns["characters"].append(sum(len(segment) for segment in record["segments"]))
        columns["assistant characters"].append(sum(len(segment) for part in record["messages"]
                                                   if part["role"] == "assistant" for segment in part["segments"]))
        groups["split"].append(str(s["split"]))
        groups["label"].append(label or "")
        for key, field in record["trajectory"].items():
            if key not in ("id", "label", "split", "title") and is_number(field):
                extra.setdefault(key, {})[position] = float(field)
    if not ids:
        raise ValueError("No record has what the outcome needs: " + {
            "label": "a label", "judge": "a judge verdict or score", "agree": "both a label and a judge verdict"}[outcome]
            + (f" ({uncertain} uncertain verdicts were left out)" if uncertain else ""))
    covariates = {name: np.array(column, dtype=float) for name, column in columns.items()}
    for name, found in extra.items():
        covariates[name] = np.array([found.get(i, math.nan) for i in range(len(ids))])
    kept = {name: np.array(column, dtype=object) for name, column in groups.items()
            if 1 < len(set(column)) <= MAX_GROUP_VALUES}
    shown = spelled.get(chosen, chosen)
    name = {"label": f"label is {shown}", "judge": f"judge says {shown}" if chosen else "judge score",
            "agree": "judge agrees with label"}[outcome]
    return Table(ids, runs, values, covariates, {}, kept, outcome_name=name,
                 binary=False if outcome == "judge" and not use_verdicts else None)


# ------------------------------------------------------------------ statistics

def standard_error(values):
    return float(np.std(values, ddof=1) / math.sqrt(len(values))) if len(values) > 1 else math.nan


def ranks(values):
    order = np.argsort(values, kind="mergesort")
    _, inverse, counts = np.unique(values[order], return_inverse=True, return_counts=True)
    result = np.empty(len(values))
    result[order] = (np.cumsum(counts) - (counts - 1) / 2)[inverse]
    return result


def spearman(x, y):
    if len(x) < 3 or np.ptp(x) == 0 or np.ptp(y) == 0:
        return math.nan
    return float(np.corrcoef(ranks(x), ranks(y))[0, 1])


def interval(samples):
    low, high = np.percentile(samples, [2.5, 97.5])
    return float(low), float(high)


def bootstrap_means(rng, values, count=BOOTSTRAPS):
    """Means of `count` resamples of `values`, drawn in blocks so memory stays bounded for large n."""
    n = len(values)
    block = max(1, BOOTSTRAP_CELLS // n)
    parts = [values[rng.integers(0, n, (min(block, count - start), n))].mean(axis=1) for start in range(0, count, block)]
    return np.concatenate(parts)


def estimate(value, samples=None, n=None):
    low, high = interval(samples) if samples is not None and len(samples) else (None, None)
    return {"estimate": float(value), "low": low, "high": high, "n": n}


class FitDidNotConverge(ArithmeticError):
    """A regression did not reach its best fit, so it has no estimate to report."""


FAILED_FIT = (FitDidNotConverge, np.linalg.LinAlgError)


def sigmoid(z):
    """1 / (1 + exp(-z)), computed so that a large negative z gives a small number and no overflow."""
    return np.exp(-np.logaddexp(0, -z))


def logistic_terms(X, y, w):
    """The loss fit_logistic minimizes at weights ``w``, then each row's predicted rate p and 1 - p.

    The loss is the negative log-likelihood plus the ridge penalty. -log(p) and -log(1 - p) are computed
    without subtracting two large numbers, so a confident fit keeps its small loss and small 1 - p."""
    z = X @ w
    miss, hit = np.logaddexp(0, -z), np.logaddexp(0, z)
    loss = float(y @ miss + (1 - y) @ hit + LOGISTIC_RIDGE / 2 * (w @ w))
    return loss, np.exp(-miss), np.exp(-hit)


def fit_logistic(X, y, steps=None):
    """Logistic regression for outcomes in [0, 1] by Newton's method; ties count as half a win.

    Each column is scaled to a root mean square of 1, so the ridge penalty does not depend on the columns'
    units. The penalty is weak enough to leave an ordinary fit alone, and it gives the loss a minimum even
    when the columns separate the outcomes, where the unpenalized weights would grow without bound. A step
    is halved until it lowers the loss. Raises FitDidNotConverge when the steps run out before the minimum."""
    if not (np.isfinite(X).all() and np.isfinite(y).all()):
        raise FitDidNotConverge("The logistic regression needs finite values")
    scale = np.sqrt(np.mean(X * X, axis=0))
    scale[scale == 0] = 1.0
    X = X / scale
    w = np.zeros(X.shape[1])
    loss, p, q = logistic_terms(X, y, w)
    penalty = LOGISTIC_RIDGE * np.eye(X.shape[1])
    for _ in range(LOGISTIC_STEPS if steps is None else steps):
        # y - p, written so a prediction within rounding of 0 or 1 keeps its small residual.
        gradient = X.T @ (y * q - (1 - y) * p) - LOGISTIC_RIDGE * w
        hessian = (X * (p * q)[:, None]).T @ X + penalty
        try:
            move = np.linalg.solve(hessian, gradient)
        except np.linalg.LinAlgError:
            raise FitDidNotConverge("The logistic regression has no usable step") from None
        # How far the loss can still fall, to first order.
        gain = float(gradient @ move)
        if not gain >= 0:
            raise FitDidNotConverge("The logistic regression has no usable step")
        if gain <= LOGISTIC_TOLERANCE * (1 + abs(loss)):
            # The loss has nothing left to lose, and this last step is too small for the loss to measure.
            return (w + move) / scale
        size = 1.0
        while True:
            trial = w + size * move
            trial_loss, trial_p, trial_q = logistic_terms(X, y, trial)
            if trial_loss <= loss - 1e-4 * size * gain:
                break
            size /= 2
            if size < 1e-12:
                raise FitDidNotConverge("No step lowers the logistic regression's loss")
        w, loss, p, q = trial, trial_loss, trial_p, trial_q
    raise FitDidNotConverge("The logistic regression did not converge")


def adjusted(ya, yb, xa, xb, logistic, shared):
    """The change from run a to run b at the same covariate value (x = 0).

    With a shared slope, both runs use one covariate slope; otherwise each run gets its own.
    Logistic fits report a difference in outcome rate, linear fits a difference in mean.
    Raises one of FAILED_FIT when a regression has no best fit to read the change from."""
    fit = fit_logistic if logistic else lambda X, y: np.linalg.lstsq(X, y, rcond=None)[0]
    link = sigmoid if logistic else (lambda z: z)
    if shared:
        X = np.vstack([np.c_[np.ones(len(ya)), np.zeros(len(ya)), xa], np.c_[np.ones(len(yb)), np.ones(len(yb)), xb]])
        w = fit(X, np.concatenate([ya, yb]))
        return float(link(w[0] + w[1]) - link(w[0])), float(w[2])
    wa = fit(np.c_[np.ones(len(ya)), xa], ya)
    wb = fit(np.c_[np.ones(len(yb)), xb], yb)
    return float(link(wb[0]) - link(wa[0])), None


class Analysis:
    """One covariate's breakdown and comparisons for a Table."""

    def __init__(self, table, covariate=None, reference=None, baseline=None, bins=8, tolerance=0.25, seed=0):
        if not table.covariates:
            raise ValueError("No numeric column varies by run, so there is nothing to break the outcome down by")
        self.table = table
        self.covariate = covariate or default_covariate(table)
        if self.covariate not in table.covariates:
            raise ValueError(f"No covariate named {self.covariate!r}; the choices are {', '.join(table.covariates)}")
        if reference is None:
            reference = default_reference(table, self.covariate)
        elif reference and reference not in table.attributes:
            raise ValueError(f"No reference column named {reference!r}; the choices are {', '.join(table.attributes) or 'none'}")
        self.reference = reference or None
        if baseline is not None and baseline not in table.run_order:
            raise ValueError(f"No run named {baseline!r}; the runs are {', '.join(table.run_order)}")
        self.baseline = baseline or table.run_order[0]
        if not 0 < tolerance < 1:
            raise ValueError("tolerance must be between 0 and 1")
        if not 2 <= bins <= MAX_BINS:
            raise ValueError(f"bins must be between 2 and {MAX_BINS}")
        self.bins, self.tolerance = bins, tolerance
        self.rng = np.random.default_rng(seed)
        values = table.covariates[self.covariate]
        if self.reference:
            reference_values = table.attributes[self.reference]
            with np.errstate(divide="ignore", invalid="ignore"):
                ratio = np.where((values >= 0) & (reference_values > 0), values / reference_values, np.nan)
            self.u, self.label = ratio, f"{self.covariate} / {self.reference}"
        else:
            self.u, self.label = values.copy(), self.covariate
        self.valid = np.isfinite(self.u) & np.isfinite(table.outcome)
        self.log = bool(self.valid.any()) and bool((self.u[self.valid] > 0).all())
        pooled = np.log(self.u[self.valid]) if self.log else self.u[self.valid]
        self.centre = 0.0 if self.reference and self.log else (float(np.median(pooled)) if len(pooled) else 0.0)

    def x(self, rows):
        values = self.u[rows]
        return (np.log(values) if self.log else values) - self.centre

    def per_run(self):
        out = []
        for run in self.table.run_order:
            rows = self.table.rows_of(run)
            rows = rows[self.valid[rows]]
            y = self.table.outcome[rows]
            out.append({"run": run, "n": int(len(rows)), "rate": float(y.mean()) if len(rows) else math.nan,
                        "se": standard_error(y) if len(rows) else math.nan,
                        "covariate_mean": float(self.table.covariates[self.covariate][rows].mean()) if len(rows) else math.nan,
                        "covariate_median": float(np.median(self.table.covariates[self.covariate][rows])) if len(rows) else math.nan,
                        "spearman": spearman(self.u[rows], y) if len(rows) else math.nan})
        return out

    def binned(self):
        rows = np.flatnonzero(self.valid)
        if not len(rows):
            return {"edges": [], "x": [], "series": {}}
        edges = np.unique(np.quantile(self.u[rows], np.linspace(0, 1, self.bins + 1)))
        index = np.clip(np.searchsorted(edges[1:-1], self.u[rows], side="right"), 0, max(len(edges) - 2, 0))
        occupied = sorted(set(index.tolist()))
        centres = [float(np.median(self.u[rows][index == b])) for b in occupied]
        series = {}
        for run in self.table.run_order:
            cells = []
            for b in occupied:
                mine = rows[(index == b) & (self.table.runs[rows] == run)]
                y = self.table.outcome[mine]
                cells.append({"n": int(len(mine)), "rate": float(y.mean()) if len(mine) else None,
                              "se": standard_error(y) if len(mine) else None})
            series[run] = cells
        return {"edges": [float(e) for e in edges], "x": centres, "series": series}

    def pair(self, run):
        """Paired arrays for the baseline and ``run``: prompts both have, with a valid covariate."""
        table = self.table
        a = {table.ids[i]: i for i in table.rows_of(self.baseline) if self.valid[i]}
        b = {table.ids[i]: i for i in table.rows_of(run) if self.valid[i]}
        common = [ident for ident in a if ident in b]
        return np.array([a[i] for i in common], dtype=int), np.array([b[i] for i in common], dtype=int)

    def compare(self, run):
        table = self.table
        ra, rb = self.pair(run)
        n = len(ra)
        if n < MIN_COMPARISON_ROWS:
            return {"a": self.baseline, "b": run, "n": int(n), "error": f"Only {n} prompts have a result in both runs"}
        ya, yb = table.outcome[ra], table.outcome[rb]
        diff = yb - ya
        raw = estimate(diff.mean(), bootstrap_means(self.rng, diff), n)
        ua, ub = self.u[ra], self.u[rb]
        # Zero in both runs is an exact match (ratio 1); zero to nonzero is an infinite ratio, so it falls
        # in "much higher", and nonzero to zero is a ratio of 0, in "much lower". Negatives have no ratio.
        positive = (ua >= 0) & (ub >= 0)
        both_zero = (ua == 0) & (ub == 0)
        with np.errstate(divide="ignore", invalid="ignore"):
            ratio = np.where(both_zero, 1.0, np.where(positive, ub / np.where(ua == 0, 1, ua), np.nan))
        ratio = np.where(positive & (ua == 0) & (ub > 0), math.inf, ratio)
        keep = 1 + self.tolerance
        strata = []
        for name, low, high in (("much lower", 0, 0.5), ("lower", 0.5, 1 / keep), ("similar", 1 / keep, keep),
                                ("higher", keep, 2), ("much higher", 2, math.inf)):
            # "similar" includes both of its ends; its neighbors exclude them, so every ratio lands in one bucket.
            above = ratio > low if name == "higher" else ratio >= low
            below = ratio <= high if name == "similar" else ratio < high
            inside = positive & above & below if high != math.inf else positive & above
            count = int(inside.sum())
            strata.append({"name": name, "low": low, "high": None if high == math.inf else high, "n": count,
                           "a": float(ya[inside].mean()) if count else None, "b": float(yb[inside].mean()) if count else None,
                           "difference": float(diff[inside].mean()) if count else None,
                           "se": standard_error(diff[inside]) if count > 1 else None})
        similar = positive & (ratio >= 1 / keep) & (ratio <= keep)
        matched = None
        if similar.sum() >= MIN_COMPARISON_ROWS:
            d, m = diff[similar], int(similar.sum())
            matched = estimate(d.mean(), bootstrap_means(self.rng, d), m)
        logistic = table.binary
        xa, xb = self.x(ra), self.x(rb)
        results: dict[str, dict | None] = {}
        for key, shared in (("adjusted", True), ("adjusted_separate", False)):
            # A regression that does not converge has no estimate, so the row is None, as "matched" is
            # when too few prompts match.
            try:
                value, slope = adjusted(ya, yb, xa, xb, logistic, shared)
            except FAILED_FIT:
                results[key] = None
                continue
            samples = []
            for _ in range(ADJUSTED_BOOTSTRAPS):
                pick = self.rng.integers(0, n, n)
                try:
                    samples.append(adjusted(ya[pick], yb[pick], xa[pick], xb[pick], logistic, shared)[0])
                except FAILED_FIT:
                    continue
            # Resamples that cannot be fitted are left out. Too many of them would make the interval describe
            # only the easy resamples, so then the row keeps its estimate and shows no interval.
            enough = len(samples) >= MIN_FITTED_RESAMPLES * ADJUSTED_BOOTSTRAPS
            results[key] = {**estimate(value, samples if enough else None, n), "slope": slope,
                            "resamples": ADJUSTED_BOOTSTRAPS, "resamples_fitted": len(samples)}
        median_ratio = float(np.nanmedian(ratio)) if (~np.isnan(ratio)).any() else None
        return {"a": self.baseline, "b": run, "n": int(n), "raw": raw, "matched": matched, **results,
                "median_ratio": median_ratio if median_ratio is not None and math.isfinite(median_ratio) else None,
                "unpositive": int((~positive).sum()), "strata": strata, "method": "logistic" if logistic else "linear"}

    def group_table(self):
        out = {}
        for name, labels in self.table.groups.items():
            values = sorted({v for v in labels if v != ""})
            rows = []
            for value in values:
                cell = {"value": value, "runs": {}}
                for run in self.table.run_order:
                    mine = self.table.rows_of(run)
                    mine = mine[(labels[mine] == value) & self.valid[mine]]
                    cell["runs"][run] = {"n": int(len(mine)),
                                         "rate": float(self.table.outcome[mine].mean()) if len(mine) else None,
                                         "covariate_mean": float(self.table.covariates[self.covariate][mine].mean()) if len(mine) else None}
                rows.append(cell)
            out[name] = rows
        return out

    def report(self, title=None, source="results"):
        table = self.table
        runs = self.per_run()
        comparisons = [self.compare(run) for run in table.run_order if run != self.baseline]
        return {"title": title or "Judged results", "source": source, "outcome": table.outcome_name, "binary": table.binary,
                "rows": int(len(table.outcome)), "excluded": int((~self.valid).sum()),
                "covariate": self.covariate, "reference": self.reference, "label": self.label, "log": self.log,
                "covariates": list(table.covariates), "attributes": list(table.attributes),
                "baseline": self.baseline, "tolerance": self.tolerance, "bins_requested": self.bins,
                "runs": runs, "bins": self.binned(), "comparisons": comparisons, "groups": self.group_table(),
                "unit": "points" if table.binary else "units", "scale": 100.0 if table.binary else 1.0}


def default_covariate(table):
    names = list(table.covariates)
    return next((n for hint in PREFERRED_COVARIATES for n in names if hint in n.lower()), names[0])


def default_reference(table, covariate):
    """The prompt attribute that shares the covariate's last word, such as reference_tokens for output_tokens."""
    stem = covariate.lower().replace("-", "_").split("_")[-1]
    matches = [name for name in table.attributes if name.lower().replace("-", "_").split("_")[-1] == stem]
    return matches[0] if len(matches) == 1 else None


# ------------------------------------------------------------------ text output

def points(value, report, signed=True):
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return "n/a"
    scaled = value * report["scale"]
    return f"{scaled:+.1f}" if signed else f"{scaled:.1f}"


NOT_ESTIMABLE = "not estimable (the regression did not converge)"


def interval_text(item, report, missing="too few prompts"):
    """An estimate and its interval, or ``missing`` for a row the report could not compute."""
    if item is None:
        return missing
    text = points(item["estimate"], report)
    if item.get("low") is not None:
        text += f" (95% CI {points(item['low'], report)} to {points(item['high'], report)})"
    elif item.get("resamples_fitted", 0) < item.get("resamples", 0):
        text += f" (no interval: only {item['resamples_fitted']} of {item['resamples']} resamples could be fitted)"
    return text


def format_text(report):
    unit = "%" if report["binary"] else ""
    lines = [f"{report['title']}: outcome is {report['outcome']}, broken down by {report['label']}",
             f"{report['rows']:,} rows" + (f", {report['excluded']:,} without a usable covariate or outcome" if report["excluded"] else ""),
             "", "Per run:"]
    for run in report["runs"]:
        rate = f"{run['rate'] * report['scale']:.1f}{unit}" if run["n"] else "n/a"
        lines.append(f"  {run['run']:<28} n={run['n']:<6} outcome {rate:<8} {report['covariate']} mean {run['covariate_mean']:.0f}"
                     f"  rank correlation of outcome with {report['label']} {run['spearman']:+.2f}")
    bins = report["bins"]
    if bins["x"]:
        lines += ["", f"Outcome by {report['label']} (median value in each bin; n in parentheses):",
                  "  " + f"{'bin':>10}  " + "  ".join(f"{run:>22}" for run in bins["series"])]
        for i, x in enumerate(bins["x"]):
            cells = []
            for cell in (series[i] for series in bins["series"].values()):
                cells.append("n/a".rjust(22) if cell["rate"] is None else f"{cell['rate'] * report['scale']:.1f}{unit} ({cell['n']})".rjust(22))
            lines.append(f"  {x:>10.3g}  " + "  ".join(cells))
    for comparison in report["comparisons"]:
        lines += ["", f"{comparison['b']} vs. {comparison['a']} ({report['unit']}):"]
        if "error" in comparison:
            lines.append(f"  {comparison['error']}.")
            continue
        lines += [f"  raw difference                  {interval_text(comparison['raw'], report)}  n={comparison['n']}",
                  f"  matched {report['covariate']} (n={comparison['matched']['n'] if comparison['matched'] else 0})  {interval_text(comparison['matched'], report)}"
                  ,
                  f"  adjusted, one slope             {interval_text(comparison['adjusted'], report, NOT_ESTIMABLE)}",
                  f"  adjusted, slope per run         {interval_text(comparison['adjusted_separate'], report, NOT_ESTIMABLE)}"]
        if comparison["median_ratio"] is not None:
            lines.append(f"  median {comparison['b']} / {comparison['a']} {report['covariate']}: {comparison['median_ratio']:.2f}x")
        lines.append(f"  by the ratio of {report['covariate']} in {comparison['b']} to {comparison['a']}:")
        for s in comparison["strata"]:
            if s["n"]:
                lines.append(f"    {s['name']:<14} n={s['n']:<5} a {s['a'] * report['scale']:.1f}{unit}  b {s['b'] * report['scale']:.1f}{unit}  "
                             f"difference {points(s['difference'], report)}")
    for name, rows in report["groups"].items():
        lines += ["", f"By {name}:"]
        for row in rows:
            shown = "  ".join(f"{run} {cell['rate'] * report['scale']:.1f}{unit} (n={cell['n']})"
                              for run, cell in row["runs"].items() if cell["rate"] is not None)
            lines.append(f"  {row['value']:<24} {shown}")
    return "\n".join(lines)


# ------------------------------------------------------------------ HTML output

def nice_ticks(low, high, count=5):
    span = high - low or 1
    step = 10 ** math.floor(math.log10(span / count))
    for factor in (1, 2, 5, 10):
        if span / (step * factor) <= count:
            step *= factor
            break
    first = math.ceil(low / step) * step
    return [round(first + step * i, 10) for i in range(int((high - first) / step + 1e-9) + 1)]


def format_tick(value):
    return f"{value:.3g}"


def bins_chart(report):
    bins = report["bins"]
    if not bins["x"]:
        return ""
    width, height, left, right, top, bottom = 760, 358, 52, 20, 34, 56
    scale = report["scale"]
    xs = [math.log(x) for x in bins["x"]] if report["log"] else list(bins["x"])
    x_low, x_high = min(xs), max(xs)
    pad = (x_high - x_low) * 0.04 or 1
    x_low, x_high = x_low - pad, x_high + pad
    cells = [c for s in bins["series"].values() for c in s if c["rate"] is not None and c["n"] >= MIN_BIN_ROWS]
    if not cells:
        return ""
    low = min(c["rate"] - 1.96 * (c["se"] or 0) for c in cells) * scale
    high = max(c["rate"] + 1.96 * (c["se"] or 0) for c in cells) * scale
    if report["binary"]:
        low, high = max(0, low - 3), min(100, high + 3)
    y_pad = (high - low) * 0.05 or 1
    low, high = low - y_pad, high + y_pad

    def px(x):
        return left + (x - x_low) / (x_high - x_low) * (width - left - right)

    def py(y):
        return top + (high - y) / (high - low) * (height - top - bottom)

    outcome = report["outcome"]
    if report["binary"]:
        axis = f"Records where {outcome} (%)" if report["source"] == "conversations" else f"{outcome} (%)"
    else:
        axis = f"Mean {outcome}"
    axis = html.escape(axis)
    parts = [f'<svg viewBox="0 0 {width} {height}" role="img" aria-label="{axis} by {html.escape(report["label"])}">',
             f'<text x="{left}" y="16" class="axis">{axis}</text>']
    for tick in nice_ticks(low, high):
        parts.append(f'<line x1="{left}" x2="{width - right}" y1="{py(tick):.1f}" y2="{py(tick):.1f}" class="grid"/>'
                     f'<text x="{left - 8}" y="{py(tick) + 4:.1f}" class="axis" text-anchor="end">{format_tick(tick)}{"%" if report["binary"] else ""}</text>')
    # Reserve the last median's label before placing interior labels.
    ticks = []
    for x, raw in zip(xs, bins["x"]):
        label = f"{raw:,.0f}" if raw == int(raw) and abs(raw) < 1e9 else format_tick(raw)
        center = px(x)
        half_width = 4 * len(label)  # Conservative half-width for 11px numeric text.
        ticks.append((center, label, center - half_width, center + half_width))
    last_left = ticks[-1][2]
    previous_right = -math.inf
    seen = set()
    for i, (center, label, start, end) in enumerate(ticks):
        if label in seen or start < previous_right + 8:
            continue
        if 0 < i < len(ticks) - 1 and end + 8 > last_left:
            continue
        parts.append(f'<text x="{center:.1f}" y="{height - bottom + 18}" class="axis" text-anchor="middle">{label}</text>')
        previous_right = end
        seen.add(label)
    parts.append(f'<text x="{(left + width - right) / 2:.1f}" y="{height - bottom + 40}" class="axis" text-anchor="middle">'
                 f'{html.escape(report["label"])}{" (log scale)" if report["log"] else ""}</text>')
    for index, (run, series) in enumerate(bins["series"].items()):
        color = SERIES_COLORS[index % len(SERIES_COLORS)]
        points_ = [(px(x), py(c["rate"] * scale), c) for x, c in zip(xs, series) if c["rate"] is not None and c["n"] >= MIN_BIN_ROWS]
        if len(points_) > 1:
            parts.append(f'<polyline fill="none" stroke="{color}" stroke-width="2" points="' +
                         " ".join(f"{x:.1f},{y:.1f}" for x, y, _ in points_) + '"/>')
        for x, y, c in points_:
            reach = 1.96 * (c["se"] or 0) * scale
            lower, upper = c["rate"] * scale - reach, c["rate"] * scale + reach
            if report["binary"]:
                lower, upper = max(0, lower), min(100, upper)
            parts.append(f'<line x1="{x:.1f}" x2="{x:.1f}" y1="{py(lower):.1f}" y2="{py(upper):.1f}" stroke="{color}" stroke-width="1.5"/>'
                         f'<circle cx="{x:.1f}" cy="{y:.1f}" r="4" fill="{color}"><title>{html.escape(run)}: {c["rate"] * scale:.1f}, n={c["n"]}</title></circle>')
    parts.append("</svg>")
    legend = "".join(f'<span><i style="background:{SERIES_COLORS[i % len(SERIES_COLORS)]}"></i>{html.escape(run)}</span>'
                     for i, run in enumerate(bins["series"]))
    return "".join(parts) + f'<div class="legend">{legend}</div>'


def forest_chart(comparison, report):
    rows = [("raw difference", comparison["raw"]), ("matched covariate", comparison["matched"]),
            ("adjusted, one slope", comparison["adjusted"]), ("adjusted, slope per run", comparison["adjusted_separate"])]
    rows = [(name, item) for name, item in rows if item]
    if not rows:
        return ""
    scale = report["scale"]
    spans = [v * scale for _, item in rows for v in (item["estimate"], item["low"] or item["estimate"], item["high"] or item["estimate"])]
    low, high = min(0, min(spans)), max(0, max(spans))
    pad = (high - low) * 0.08 or 1
    low, high = low - pad, high + pad
    width, left, right, row = 760, 190, 30, 34
    height = row * len(rows) + 48

    def px(value):
        return left + (value - low) / (high - low) * (width - left - right)

    parts = [f'<svg viewBox="0 0 {width} {height}" role="img" aria-label="Difference estimates">',
             f'<line x1="{px(0):.1f}" x2="{px(0):.1f}" y1="8" y2="{row * len(rows) + 8}" class="zero"/>']
    for i, (name, item) in enumerate(rows):
        y = 8 + row * i + row / 2
        color = SERIES_COLORS[i % len(SERIES_COLORS)]
        parts.append(f'<text x="{left - 12}" y="{y + 4:.1f}" class="axis" text-anchor="end">{html.escape(name)}</text>')
        if item["low"] is not None:
            parts.append(f'<line x1="{px(item["low"] * scale):.1f}" x2="{px(item["high"] * scale):.1f}" y1="{y:.1f}" y2="{y:.1f}" stroke="{color}" stroke-width="2.5"/>')
        parts.append(f'<circle cx="{px(item["estimate"] * scale):.1f}" cy="{y:.1f}" r="5" fill="{color}"><title>{html.escape(name)}: {item["estimate"] * scale:+.1f}</title></circle>'
                     f'<text x="{px(item["estimate"] * scale):.1f}" y="{y - 10:.1f}" class="axis" text-anchor="middle">{item["estimate"] * scale:+.1f}</text>')
    for tick in nice_ticks(low, high):
        parts.append(f'<text x="{px(tick):.1f}" y="{height - 10}" class="axis" text-anchor="middle">{format_tick(tick)}</text>')
    parts.append("</svg>")
    return "".join(parts)


PAGE_STYLE = """
:root{color-scheme:light dark;
  --series-1:light-dark(#5844ce, #a59aff);
  --series-2:light-dark(#007e87, #51d5c8);
  --series-3:light-dark(#c74358, #ff8094);
  --series-4:light-dark(#2370b4, #71b8ff);
  --series-5:light-dark(#a2510b, #ffb45d);
  --series-6:light-dark(#9a3f95, #ea8de1);
  --bg:light-dark(#f4f6fa, #101521);
  --panel:light-dark(#ffffff, #1a2136);
  --ink:light-dark(#19213b, #f2f4ff);
  --muted:light-dark(#596781, #b3bfd7);
  --line:light-dark(#d9dfec, #35415c);
  --accent:light-dark(#4944c8, #aaa5ff);
  --pale:light-dark(#efefff, #292747);
  --amber:light-dark(#9a470e, #e0a574);
}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
body{border-top:4px solid var(--accent)}main{max-width:940px;margin:0 auto;padding:28px 16px 60px}h1{overflow-wrap:anywhere;font:700 28px/1.2 system-ui,sans-serif;margin:4px 0 6px}h2{font:700 20px system-ui,sans-serif;margin:34px 0 8px}
#open-settings{float:right;font-size:12px;margin-left:10px}.eyebrow{text-transform:uppercase;letter-spacing:2px;font-size:10px;font-weight:700;color:var(--accent)}p.sub{color:var(--muted);margin:0 0 16px}
section{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:16px 18px;margin-top:14px}
svg{width:100%;height:auto;display:block}.grid{stroke:var(--line);stroke-width:1}.zero{stroke:var(--muted);stroke-dasharray:4 4}
.axis{fill:var(--muted);font-size:11px}.legend{display:flex;gap:16px;flex-wrap:wrap;margin:6px 0 0;font-size:12px}.legend i{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:6px}
table{border-collapse:collapse;width:100%;font-size:13px;margin-top:8px}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line)}th{color:var(--muted);font-weight:600;font-size:12px}td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}
.callout{border-left:3px solid var(--amber);padding:2px 12px;margin:10px 0;color:var(--ink)}form.picker{display:flex;gap:10px;flex-wrap:wrap;align-items:end;margin:12px 0}
form.picker label{display:flex;flex-direction:column;font-size:11px;color:var(--muted);gap:3px}select,input,button{font:inherit;color:inherit;background:var(--panel);border:1px solid var(--line);border-radius:6px;padding:6px 8px}
details{margin-top:8px}summary{cursor:pointer;color:var(--accent)}.note{color:var(--muted);font-size:12px}
"""


def table_html(headers, rows):
    head = "".join(f'<th class="{"num" if i else ""}">{html.escape(h)}</th>' for i, h in enumerate(headers))
    body = "".join("<tr>" + "".join(f'<td class="{"num" if i else ""}">{html.escape(str(c))}</td>' for i, c in enumerate(row)) + "</tr>"
                   for row in rows)
    return f"<table><tr>{head}</tr>{body}</table>"


THEME_SCRIPT = '<script src="/theme.js"></script>'
SETTINGS_BUTTON = '<button id="open-settings" type="button" aria-haspopup="dialog">Settings</button>'


# Beside the reader, the page carries the header the reader's other pages have, with the links between them.
READER_STYLE = ('<link rel="stylesheet" href="/workspace.css"><style>body{border-top:0}'
                'header{padding:8px 18px;display:flex;justify-content:space-between;align-items:center;gap:18px;flex-wrap:wrap;border-bottom:1px solid var(--line)}'
                '.brand{display:flex;align-items:center;gap:16px;min-width:0}header h1{font-size:22px;line-height:1.15;margin:0}'
                'header #open-settings{float:none;margin:0}</style>')
READER_HEADER = ('<header><div class="brand"><h1>Loupe</h1><nav class="site-nav" data-page="covariates" aria-label="Loupe pages"></nav>'
                 f'<script src="/nav.js"></script></div>{SETTINGS_BUTTON}</header>')


def page_start(title, interactive, reader):
    """The page up to the start of its content. ``reader`` says the page is served beside the reader."""
    return (f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<title>{html.escape(title)}</title><style>{PAGE_STYLE}</style>{THEME_SCRIPT if interactive else ""}{READER_STYLE if reader else ""}</head>'
            f'<body>{READER_HEADER if reader else ""}<main>{SETTINGS_BUTTON if interactive and not reader else ""}')


def render_html(report, interactive=False, conversation=None):
    scale, unit = report["scale"], "%" if report["binary"] else ""
    heading = "Covariates of dataset" if conversation else "Loupe · covariate breakdown"
    out = [page_start(f'{report["title"]} · Loupe covariate breakdown', interactive, conversation is not None),
           f'<div class="eyebrow">{heading}</div><h1>{html.escape(report["title"])}</h1>',
           f'<p class="sub">Outcome: {html.escape(report["outcome"])}. Covariate: {html.escape(report["label"])}. '
           f'{report["rows"]:,} rows' + (f", {report['excluded']:,} left out for a missing covariate or outcome" if report["excluded"] else "") + '.</p>']
    if conversation and conversation["judges"]:
        judge = conversation["judge"]
        name = html.escape(judge or "Judge field")
        assessed = conversation["judges"].get(judge, 0)
        out.append(f'<p class="sub">{name} assessed {assessed:,} of {conversation["total"]:,} records.</p>')
    if interactive:
        judge_control = ""
        if conversation and conversation["judges"]:
            judge = conversation["judge"]
            judges = "".join(f'<option value="{html.escape(name)}"{" selected" if name == judge else ""}>'
                             f'{html.escape(name or "Judge field")}</option>' for name in conversation["judges"])
            judge_control = f'<label>Judge<select name="judge">{judges}</select></label>'
        options = lambda names, chosen: "".join(f'<option{" selected" if n == chosen else ""}>{html.escape(n)}</option>' for n in names)
        out.append('<form class="picker" method="get">'
                   f'<label>Covariate<select name="covariate">{options(report["covariates"], report["covariate"])}</select></label>'
                   f'<label>Reference<select name="reference"><option value="">none</option>{options(report["attributes"], report["reference"])}</select></label>'
                   f'<label>Baseline run<select name="baseline">{options([r["run"] for r in report["runs"]], report["baseline"])}</select></label>'
                   + (f'<label>Outcome<select name="outcome">{options(("label", "judge", "agree"), conversation["outcome"])}</select></label>'
                      + judge_control +
                      f'<label>Positive label<input name="positive" value="{html.escape(conversation["positive"] or "")}" style="width:110px"></label>'
                      if conversation else "") +
                   f'<label>Bins<input name="bins" type="number" min="2" max="{MAX_BINS}" value="{report["bins_requested"]}" style="width:70px"></label>'
                   f'<label>Match within<input name="tolerance" type="number" min="0.01" max="0.99" step="any" value="{report["tolerance"]}" style="width:80px"></label>'
                   '<button>Update</button></form>')
    out.append(f'<section><h2 style="margin-top:0">Outcome by {html.escape(report["label"])}</h2>{bins_chart(report)}')
    if report["bins"]["x"]:
        head = ["Bin (median)"] + list(report["bins"]["series"])
        rows = [[f"{x:.3g}"] + [("n/a" if s[i]["rate"] is None else f"{s[i]['rate'] * scale:.1f}{unit} (n={s[i]['n']})")
                                for s in report["bins"]["series"].values()] for i, x in enumerate(report["bins"]["x"])]
        out.append(f'<details><summary>Values</summary>{table_html(head, rows)}</details>')
    out.append(f'<p class="note">Points show the mean outcome in each bin of {html.escape(report["label"])} with ±1.96 standard errors; '
               f'bins with fewer than {MIN_BIN_ROWS} rows are not drawn.</p></section>')
    out.append("<section><h2 style='margin-top:0'>Runs</h2>" + table_html(
        ["Run", "Rows", "Outcome", f"Mean {report['covariate']}", "Rank correlation"],
        [[r["run"], r["n"], "n/a" if not r["n"] else f"{r['rate'] * scale:.1f}{unit}", f"{r['covariate_mean']:.0f}", f"{r['spearman']:+.2f}"]
         for r in report["runs"]]) + '<p class="note">Rank correlation is the Spearman correlation between the covariate and the outcome within the run.</p></section>')
    for c in report["comparisons"]:
        out.append(f'<section><h2 style="margin-top:0">{html.escape(c["b"])} vs. {html.escape(c["a"])}</h2>')
        if "error" in c:
            out.append(f'<p>{html.escape(c["error"])}.</p></section>')
            continue
        raw, adj, matched = c["raw"], c["adjusted"], c["matched"]
        sentence = f'Raw difference {interval_text(raw, report)} {report["unit"]}; '
        if adj:
            sentence += f'after adjusting for {html.escape(report["covariate"])} {interval_text(adj, report)}.'
        else:
            sentence += (f'the difference after adjusting for {html.escape(report["covariate"])} is not estimable, '
                         'because the regression did not converge.')
        if c["median_ratio"] is not None:
            sentence += f' The median {html.escape(c["b"])} / {html.escape(c["a"])} ratio of {html.escape(report["covariate"])} is {c["median_ratio"]:.2f}.'
        out.append(f'<p class="callout">{sentence}</p>{forest_chart(c, report)}')
        out.append(table_html(["Estimate", f"Difference ({report['unit']})", "Prompts"], [
            ["Raw difference", interval_text(raw, report), raw["n"]],
            [f"Matched within {report['tolerance']:.0%}", interval_text(matched, report), matched["n"] if matched else "n/a"],
            ["Adjusted, one slope", interval_text(adj, report, NOT_ESTIMABLE), c["n"]],
            ["Adjusted, slope per run", interval_text(c["adjusted_separate"], report, NOT_ESTIMABLE), c["n"]]]))
        out.append('<p class="note">Matched keeps prompts where the two runs have nearly the same covariate value. '
                   f'Adjusted fits a {c["method"]} regression of the outcome on the covariate and reads the difference at equal covariate values; '
                   'with one slope the runs share the covariate effect, and with a slope per run they do not. '
                   'Intervals bootstrap over prompts.</p>')
        out.append("<details open><summary>By how far apart the two runs are on the covariate</summary>" + table_html(
            [f"{c['b']} / {c['a']} {report['covariate']}", "Prompts", c["a"], c["b"], f"Difference ({report['unit']})"],
            [[s["name"], s["n"], "n/a" if s["a"] is None else f"{s['a'] * scale:.1f}{unit}",
              "n/a" if s["b"] is None else f"{s['b'] * scale:.1f}{unit}", points(s["difference"], report)] for s in c["strata"]]) + "</details></section>")
    for name, rows in report["groups"].items():
        run_names = [r["run"] for r in report["runs"]]
        out.append(f'<section><h2 style="margin-top:0">By {html.escape(name)}</h2>' + table_html(
            [name.capitalize(), *run_names],
            [[row["value"], *("n/a" if row["runs"][run]["rate"] is None else f"{row['runs'][run]['rate'] * scale:.1f}{unit} (n={row['runs'][run]['n']})"
                              for run in run_names)] for row in rows]) + "</section>")
    out.append("</main></body></html>")
    return "".join(out)


# ------------------------------------------------------------------ pages for the server

def json_ready(value):
    """The report with NaN and infinity replaced by null, so it is valid JSON."""
    if isinstance(value, dict):
        return {key: json_ready(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [json_ready(item) for item in value]
    if isinstance(value, (float, np.floating)):
        return float(value) if math.isfinite(value) else None
    if isinstance(value, np.integer):
        return int(value)
    return value


def query_number(query, name, default, kind):
    text = query.get(name, [""])[0].strip()
    if not text:
        return default
    try:
        return kind(text)
    except ValueError:
        raise ValueError(f"{name} must be a number") from None


def analysis_from_query(table, query):
    """An Analysis for a page's query string: covariate, reference, baseline, bins, and tolerance."""
    reference = query.get("reference", [None])[0]
    return Analysis(table, query.get("covariate", [""])[0] or None, reference if reference is not None else None,
                    query.get("baseline", [""])[0] or None, query_number(query, "bins", 8, int),
                    query_number(query, "tolerance", 0.25, float))


def error_page(message, reader=False):
    return (f'{page_start("Loupe · covariate breakdown", True, reader)}<div class="eyebrow">Loupe · covariate breakdown</div>'
            f'<h1>Cannot break this dataset down</h1><p class="callout">{html.escape(message)}</p>'
            f'<p><a href="?">Start over</a></p></main></body></html>')


def no_dataset_page():
    """The Covariates page while the reader holds no dataset: what the page is for, and where to open one."""
    return (f'{page_start("Loupe · covariate breakdown", True, True)}<div class="eyebrow">Covariates of dataset</div>'
            '<h1>No dataset is open</h1><p class="callout">This page shows how the labels and judge verdicts of the open dataset '
            'move with message count, length, and its other numeric fields. <a href="/">Open a dataset in Trajectories</a> first.</p>'
            '</main></body></html>')


def results_page(table, title, query, source="results", conversation=None):
    """(status, HTML) for a covariate breakdown of ``table`` with the query's settings."""
    try:
        report = analysis_from_query(table, query).report(title, source)
    except ValueError as exc:
        return 400, error_page(str(exc), conversation is not None)
    return 200, render_html(report, interactive=True, conversation=conversation)


class EvalPages:
    """Judged results served as a page: the table is read once, settings come from each request."""

    def __init__(self, table, title):
        self.table, self.title = table, title

    @classmethod
    def load(cls, paths, id_field=None, run_field=None, outcome_field=None):
        rows = [row for path in paths for row in read_rows(path, id_field, run_field)]
        return cls(load_table(rows, id_field, run_field, outcome_field), " + ".join(Path(p).stem for p in paths))

    def page(self, query):
        return results_page(self.table, self.title, query)


def conversation_page(records, title, query, meta=None):
    """(status, HTML) for the open conversation records, broken down by their derived counts."""
    outcome = query.get("outcome", ["label"])[0] or "label"
    positive = query.get("positive", [""])[0] or None
    names = conversation_judges(records)
    try:
        judge = selected_judge(names, query.get("judge", [None])[0])
        table = conversation_table(records, outcome, positive, judge, meta)
    except ValueError as exc:
        return 400, error_page(str(exc), True)
    chosen = positive
    if chosen is None:
        label_names, declared = label_declarations(meta)
        labels = list(dict.fromkeys(canonical_class(r["summary"]["label"], label_names)
                                    for r in records.values() if r["summary"]["label"] is not None))
        try:
            chosen = positive_label(labels, declared=declared)
        except ValueError:
            chosen = None
    # Changing the outcome or judge can remove a split from the analysis.
    baseline = query.get("baseline", [None])[0]
    if baseline not in table.run_order and any(str(r["summary"]["split"]) == baseline for r in records.values()):
        query = {key: value for key, value in query.items() if key != "baseline"}
    return results_page(table, title, query, "conversations",
                        {"outcome": outcome, "positive": chosen, "judges": names, "judge": judge, "total": len(records)})


# ------------------------------------------------------------------ command line

def add_reading_arguments(parser):
    parser.add_argument("--id-field", help="Field holding the prompt ID (default: prompt_id, id, example_id, ...)")
    parser.add_argument("--run-field", help="Field naming the run or model (default: model, run, system, ...)")
    parser.add_argument("--outcome-field", help="Field holding the judged outcome (default: verdict, outcome, result, ...)")


def add_analysis_arguments(parser):
    add_reading_arguments(parser)
    parser.add_argument("--covariate", help="Numeric field to break the outcome down by (default: the first length-like field)")
    parser.add_argument("--reference", help="Prompt-level numeric field to divide the covariate by, such as the reference answer's length; "
                                            "use an empty string for none (default: a field sharing the covariate's last word)")
    parser.add_argument("--baseline", help="Run the others are compared with (default: the first run in the file)")
    parser.add_argument("--bins", type=int, default=8, help="Bins for the outcome-by-covariate view")
    parser.add_argument("--tolerance", type=float, default=0.25,
                        help="Runs match when their covariate values are within this fraction (0.25 means a ratio from 0.8 to 1.25)")
    parser.add_argument("--outcome", choices=("label", "judge", "agree"), default="label",
                        help="For --conversations: the rate of the positive label, of the judge saying positive "
                             "(or its score), or of the judge agreeing with the label")
    parser.add_argument("--judge", help="For --conversations: the dataset judge to analyze (default: the first judge)")
    parser.add_argument("--positive", help="For --conversations: the positive label (default: the one the files declare, 1, or the second of two)")


def load_analysis(args, conversations=None, results=None, meta=None):
    """An Analysis built from parsed arguments and either conversation records or results files."""
    if conversations is not None:
        judge = selected_judge(conversation_judges(conversations), args.judge)
        table = conversation_table(conversations, args.outcome, args.positive, judge, meta)
    else:
        rows = [row for path in results for row in read_rows(path, args.id_field, args.run_field)]
        table = load_table(rows, args.id_field, args.run_field, args.outcome_field)
    return Analysis(table, args.covariate, args.reference, args.baseline, args.bins, args.tolerance)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--results", type=Path, nargs="+", metavar="FILE",
                        help="JSON Lines, JSON, or CSV judged results, one row per prompt and run")
    source.add_argument("--conversations", type=Path, nargs="+", metavar="FILE",
                        help="Conversation files, as server.py --conversations opens them")
    add_analysis_arguments(parser)
    parser.add_argument("--html", type=Path, metavar="FILE", help="Also write the report as one offline HTML page")
    parser.add_argument("--json", action="store_true", help="Print the report as JSON instead of text")
    args = parser.parse_args(argv)
    try:
        if args.conversations:
            from loupe_core.formats.dataset_loaders import load_conversations
            records, meta = load_conversations(*args.conversations)
            analysis = load_analysis(args, conversations=records, meta=meta)
            title = " + ".join(path.stem for path in args.conversations)
        else:
            analysis = load_analysis(args, results=args.results)
            title = " + ".join(path.stem for path in args.results)
        report = analysis.report(title, "conversations" if args.conversations else "results")
    except (OSError, ValueError, KeyError, TypeError) as exc:
        parser.error(str(exc))
    print(json.dumps(json_ready(report), indent=2) if args.json else format_text(report))
    if args.html:
        args.html.write_text(render_html(report), encoding="utf-8")
        print(f"Wrote {args.html}", file=sys.stderr)


if __name__ == "__main__":
    main()
