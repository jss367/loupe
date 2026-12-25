"""Question-led comparisons over the original attempt records."""
import math
from collections import Counter
from html import escape
from typing import Any
from string import Template
from urllib.parse import quote, urlencode
from loupe_core.paths import WEB


def subset_metadata(meta):
    """A whole-experiment finding does not describe a filtered collection."""
    if "experiment" not in meta:
        return meta
    return {**meta, "experiment": {k: v for k, v in meta["experiment"].items() if k != "finding"}}


OUTCOME_TYPES = ("boolean", "number")
BOOTSTRAP_SEED = 0


def _text(value):
    return isinstance(value, str) and bool(value.strip())


def _number(value):
    try:
        return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
    except OverflowError:  # JavaScript parses such integers as Infinity.
        return False


def outcomes(spec):
    """{field: (display name, type)} for the declared outcomes. A display name alone declares a boolean outcome;
    an object such as {"label": "Cost", "type": "number"} declares its type."""
    return {key: (value, "boolean") if isinstance(value, str) else (value["label"], value.get("type", "boolean"))
            for key, value in spec["metrics"].items()}


def validate(spec, records):
    text = _text
    if not isinstance(spec, dict) or not all(text(spec.get(k)) for k in ("question", "group_by")):
        raise ValueError("Outcome comparison needs a question and a group_by field")
    if "finding" in spec and not text(spec["finding"]):
        raise ValueError("The comparison finding must be text")
    metrics = spec.get("metrics")
    if not isinstance(metrics, dict) or not metrics or not all(
            text(k) and (text(v) or (isinstance(v, dict) and text(v.get("label")))) for k, v in metrics.items()):
        raise ValueError("Outcome comparison metrics must map record fields to display names")
    for key, value in metrics.items():
        if isinstance(value, dict) and value.get("type", "boolean") not in OUTCOME_TYPES:
            raise ValueError(f"Outcome {key} type must be boolean or number")
    types = {key: kind for key, (_, kind) in outcomes(spec).items()}
    if not records:
        raise ValueError("Outcome comparison needs at least one attempt")
    for record in records.values():
        row = record["trajectory"]
        if not text(row.get(spec["group_by"])):
            raise ValueError(f"Every attempt needs a group in {spec['group_by']}")
        for key in metrics:
            if row.get(key) is None:
                continue
            if types[key] == "number" and not _number(row[key]):
                raise ValueError(f"Outcome {key} must be a finite number or null")
            if types[key] == "boolean" and not isinstance(row[key], bool):
                raise ValueError(f"Outcome {key} must be true, false, or null")
        reasons = row.get("outcome_reasons", {})
        if not isinstance(reasons, dict):
            raise ValueError("outcome_reasons must map outcomes to recorded reasons")
        for key, reason in reasons.items():
            if key not in metrics or row.get(key) is not False:
                raise ValueError(f"A reason needs a No outcome for {key}")
            if not isinstance(reason, dict) or not text(reason.get("reason")):
                raise ValueError(f"Outcome {key} needs a nonempty reason")
            if "message" in reason:
                number = reason["message"]
                if type(number) is not int or not 1 <= number <= len(record["messages"]):
                    raise ValueError(f"Outcome {key} needs a valid evidence message number")


def format_number(value):
    return f"{value:,.2f}" if abs(value) >= 1 else f"{value:.3g}"


def mean_interval(values):
    """The mean and a 95% bootstrap interval for it, the same each time for the same values."""
    import numpy as np

    from loupe_core.tools.evalstats import bootstrap_means, interval
    array = np.asarray(values, dtype=float)
    # Finite values large enough for their sum to overflow are averaged as fractions of the largest one.
    largest = float(np.abs(array).max())
    scale = largest if largest > np.finfo(float).max / len(array) else 1.0
    array = array / scale
    if len(array) < 2:
        return float(array.mean()) * scale, None
    low, high = interval(bootstrap_means(np.random.default_rng(BOOTSTRAP_SEED), array))
    return float(array.mean()) * scale, (low * scale, high * scale)


def _numeric_cell(group, key, label, values):
    measured = [v for v in values if v is not None]
    missing = len(values) - len(measured)
    query = urlencode({"group": group, "metric": key})
    unassessed = f'<small>{missing} unassessed</small>' if missing else ''
    if not measured:
        return (f'<td><a href="?{escape(query)}#attempts" aria-label="{escape(group)}, {escape(label)}, no values">'
                f'<b>No values</b></a>{unassessed}</td>')
    mean, bounds = mean_interval(measured)
    spread = (f'<small>95% interval {format_number(bounds[0])} to {format_number(bounds[1])}</small>'
              if bounds else '<small>One value, no interval</small>')
    return (f'<td><a href="?{escape(query)}#attempts" aria-label="{escape(group)}, {escape(label)}, '
            f'mean {format_number(mean)} over {len(measured)}"><b>Mean {format_number(mean)}</b></a>{spread}'
            f'<small>{len(measured)} measured</small>{unassessed}</td>')


def page(spec, records, params):
    groups: dict[Any, list[dict]] = {}
    for record in records.values():
        group = record["trajectory"][spec["group_by"]]
        groups.setdefault(group, []).append(record)
    declared = outcomes(spec)
    metrics = {key: label for key, (label, _) in declared.items()}
    numeric = {key for key, (_, kind) in declared.items() if kind == "number"}
    header = "".join(f'<th scope="col">{escape(label)}</th>' for label in metrics.values())
    selected_group = params.get("group", [None])[0]
    selected_metric = params.get("metric", [None])[0]
    rows = []
    for group, attempts in groups.items():
        cells = []
        for key, label in metrics.items():
            values = [r["trajectory"].get(key) for r in attempts]
            if key in numeric:
                cells.append(_numeric_cell(group, key, label, values))
                continue
            count, total, missing = values.count(True), len(values), values.count(None)
            query = urlencode({"group": group, "metric": key})
            cells.append(f'<td><a href="?{escape(query)}#attempts" aria-label="{escape(group)}, '
                         f'{escape(label)}, {count} of {total}"><b>{count} / {total}</b>'
                         f'<progress value="{count}" max="{total}" aria-hidden="true"></progress></a>'
                         + (f'<small>{missing} unassessed</small>' if missing else '') + '</td>')
        rows.append(f'<tr><th scope="row">{escape(group)}</th>{"".join(cells)}</tr>')
    detail = ""
    if selected_group in groups and selected_metric in metrics:
        items = []
        counts: Counter[str] = Counter()
        for record in groups[selected_group]:
            summary = record["summary"]
            value = record["trajectory"].get(selected_metric)
            if selected_metric in numeric:
                result = "Unassessed" if value is None else format_number(value)
            else:
                result = {True: "Yes", False: "No", None: "Unassessed"}[value]
            link = "/#" + quote(summary["id"], safe="")
            explanation = ""
            if value is False:
                reason = record["trajectory"].get("outcome_reasons", {}).get(selected_metric, {})
                why = reason.get("reason", "No reason recorded")
                counts[why] += 1
                explanation = f'<small>{escape(why)}'
                if "message" in reason:
                    explanation += f' · <a href="{link}/m{reason["message"]}">View evidence</a>'
                explanation += '</small>'
            items.append(f'<li><span>{result}</span><div><a href="{link}">{escape(summary["title"])}</a>{explanation}</div></li>')
        reasons = ""
        if counts:
            lines = "".join(f"<li>{n} × {escape(why)}</li>" for why, n in counts.most_common())
            reasons = f"<h3>Why attempts received No</h3><ul>{lines}</ul><h3>Attempts</h3>"
        detail = (f'<section id="attempts"><h2>{escape(selected_group)} · {escape(metrics[selected_metric])}</h2>'
                  f'{reasons}<ul>{"".join(items)}</ul></section>')
    finding = f'<p class="finding">{escape(spec["finding"])}</p>' if spec.get("finding") else ""
    template = Template((WEB / "experiment.html").read_text())
    note = (" A numeric outcome shows its mean over the attempts that record it, with a 95% bootstrap interval."
            if numeric else "")
    return template.substitute(question=escape(spec["question"]), finding=finding, count=len(records), note=note,
                               groups=len(groups), group_label=escape(spec["group_by"].replace("_", " ").capitalize()),
                               header=header, rows="".join(rows), detail=detail)
