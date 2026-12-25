"""Replay monitor findings embedded in Markdown, using the original record IDs."""
import json
import math
import re

from loupe_core.formats.record_builder import combined_score, js_number

START = "<!-- loupe-comparison-v1 -->"
END = "<!-- /loupe-comparison "
RATES = (1, 5, 10, 20)


def threshold(negatives, rate):
    """Match thresholdForFalseAlarmRate in score-axis.mjs, including boundary ties."""
    allowed = len(negatives) * rate // 100
    excluded = negatives[allowed]
    if allowed and negatives[allowed - 1] > excluded:
        included = negatives[allowed - 1]
        midpoint = included / 2 + excluded / 2
        return midpoint if midpoint > excluded else included
    return math.nextafter(excluded, math.inf)


def replay(spec, records, label_names):
    ids, monitors = spec["ids"], spec["monitors"]
    if ids == "all":
        ids = records.keys()
    elif not isinstance(ids, list) or len(set(ids)) != len(ids):
        raise ValueError
    if not isinstance(monitors, list) or len(monitors) != 2:
        raise ValueError
    positive, negative = spec["positive"], spec["negative"]
    if not isinstance(positive, str) or not isinstance(negative, str) or positive == negative:
        raise ValueError
    names = spec["names"]
    if not isinstance(names, list) or len(names) != 2 or not all(isinstance(name, str) for name in names):
        raise ValueError
    for name, monitor in zip(names, monitors):
        combine = monitor["combine"]
        if not isinstance(monitor["name"], str) or not re.fullmatch(r"mean|median|score|[1-9][0-9]*", combine):
            raise ValueError
        title = monitor["name"] or "Judge field"
        mode = {"mean": "mean of samples", "median": "median of samples", "score": "recorded score",
                "1": "first sample"}.get(combine, "sample " + combine)
        if name not in (title, title + " · " + mode):
            raise ValueError
    rows = []
    for ident in ids:
        record = records[ident]["summary"]
        label = record["label"]
        if not isinstance(label, str):
            label = "" if label is None else label_names.get(str(label), js_number(label))
        if label not in (positive, negative):
            continue
        scores = []
        for monitor in monitors:
            name = monitor["name"]
            judge = (record.get("judges") or {}).get(name) if name else record.get("judge")
            score = combined_score(judge, monitor["combine"])
            if score is None or not math.isfinite(score):
                break
            scores.append(float(score))
        if len(scores) == 2:
            rows.append((label == positive, scores))
    positives = sum(pos for pos, _ in rows)
    negatives = [sorted((scores[i] for pos, scores in rows if not pos), reverse=True) for i in range(2)]

    def counts(i, rate, fixed=None):
        cutoff = threshold(negatives[i], rate) if fixed is None else fixed
        hits = sum(pos and scores[i] >= cutoff for pos, scores in rows)
        alarms = sum(score >= cutoff for score in negatives[i])
        return hits, f"{hits}/{positives} detected · {alarms}/{len(negatives[i])} false alarms"

    if spec["kind"] == "chart":
        table = [["Budget", *names], ["---"] * 3]
        for rate in RATES:
            cells = [f"{rate}%"]
            for i in range(2):
                hits, text = counts(i, rate)
                cells.append("█" * math.floor(12 * hits / positives + 0.5) + " " + text)
            table.append(cells)
        heading = f"Detection at each false-alarm budget · {len(rows)} records scored by both monitors. Bars show detection rate."
        return heading + "\n\n" + "\n".join(
            "| " + " | ".join(re.sub(r"\s+", " ", cell.replace("|", "/")) for cell in row) + " |" for row in table)
    if spec["kind"] != "summary":
        raise ValueError
    fixed = spec.get("fixed")
    if fixed is not None:
        if type(fixed) not in (float, int) or not math.isfinite(fixed) or spec["budget"] != "Use a fixed score":
            raise ValueError
        rule, rate = "cutoff " + js_number(fixed), 0
    else:
        rate = next(r for r in RATES if spec["budget"] == f"{r}%")
        rule = spec["budget"] + " false-alarm budget"
    lines = [f"{' vs '.join(names)} · {rule} · {len(rows)} of {len(ids)} records labeled and scored by both"]
    if positives and negatives[0]:
        lines.extend(name + " · " + counts(i, rate, fixed)[1] for i, name in enumerate(names))
    return "\n\n".join(lines)


def verify(text, records, binding, label_names, problems):
    """Strip only the marker lines, preserving line numbers for citation diagnostics."""
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    start = None
    checked = 0
    remaining = max(1_000_000, 32 * len(records))

    def problem(index, message):
        problems.append({"kind": "comparison", "text": "Monitor comparison", "message": message,
                         "anchor": None, "line": index + 1})

    for index, line in enumerate(lines):
        if line == START:
            if start is not None:
                problem(start, "Missing comparison settings.")
            start = index
            lines[index] = ""
        elif line.startswith(END):
            lines[index] = ""
            try:
                if start is None or not line.endswith(" -->"):
                    raise ValueError
                spec = json.loads(line[len(END):-4])
                remaining -= len(records) if spec["ids"] == "all" else len(spec["ids"])
                if remaining < 0:
                    problem(start, "Too many records to check at once. Split the brief into smaller files.")
                elif not binding or spec["binding"] != binding:
                    problem(start, "The comparison used a different dataset or record selection.")
                elif spec["file"]:
                    problem(start, "Imported monitor scores are unavailable for verification. Use dataset scores for a checked comparison.")
                elif replay(spec, records, label_names) != "\n".join(lines[start+1:index]).strip("\n"):
                    problem(start, "The reported comparison differs from the recomputed results. Insert it again to update the numbers.")
                else:
                    checked += 1
            except (KeyError, IndexError, ValueError, TypeError, StopIteration, ArithmeticError, RecursionError):
                problem(index, "The comparison settings are invalid or records are missing.")
            start = None
    if start is not None:
        problem(start, "Missing comparison settings.")
    return "\n".join(lines), checked
