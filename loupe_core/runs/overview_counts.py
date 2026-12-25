"""Read a work item's linked artifacts: measured counts from the JSON artifact that count_source names, and a
summary of the Oversight run that run names. Both name their location by the rules in work_files.py."""
import json
import math
import subprocess

from loupe_core.paths import ROOT
from loupe_core.runs import gepa_replay
from loupe_core.runs import work_files
from loupe_core.runs import work_run
from loupe_core.tools.check import validate_run

MAX_COUNT = 2**53 - 1


def _count(value):
    if type(value) is not int or not 0 <= value <= MAX_COUNT:
        raise ValueError("Expected a nonnegative integer count")
    return value


def _text(value):
    if not isinstance(value, str) or not value:
        raise ValueError("Expected nonempty text")
    return value


def _links(value):
    if not isinstance(value, list):
        raise ValueError("Expected a list of links")
    return [{"label": _text(link["label"]), "url": _text(link["url"])} for link in value]


def _explained(raw, resolved):
    """Copy the optional `detail` text and `links` that explain a step or a mark."""
    if "detail" in raw:
        resolved["detail"] = _text(raw["detail"])
    if "links" in raw:
        resolved["links"] = _links(raw["links"])
    return resolved


def _link(target, entry):
    """Copy an optional link to the records behind a count; the page decides which links are safe to show."""
    if "url" in entry:
        target["url"] = _text(entry["url"])
    return target


def _records(target, entry):
    """Copy an optional records filter: field names mapped to the text, number, boolean or null each record must have,
    and the catalog dataset (with its project, when several have the name) that holds those records."""
    for key in ("dataset", "project"):
        if key in entry:
            target[key] = _text(entry[key])
    if "records" in entry:
        wanted = entry["records"]
        scalar = (lambda v: v is None or isinstance(v, (str, bool, int, float)))
        # A list of values selects records with any one of them.
        if not isinstance(wanted, dict) or not wanted or not all(
                isinstance(k, str) and k and (scalar(v) or isinstance(v, list) and v and all(map(scalar, v)))
                for k, v in wanted.items()):
            raise ValueError("Expected records to map field names to values")
        values = [x for v in wanted.values() for x in (v if isinstance(v, list) else [v])]
        if any(isinstance(v, float) and not math.isfinite(v) for v in values):
            raise ValueError("Expected finite numeric record field values")
        # Record summaries preserve integers outside the browser's exact range as strings.
        exact = (lambda v: str(v) if isinstance(v, int) and not isinstance(v, bool) and abs(v) > MAX_COUNT else v)
        target["records"] = {k: [exact(x) for x in v] if isinstance(v, list) else exact(v) for k, v in wanted.items()}
    return target


def _lookup(artifact, field):
    value = artifact
    for key in field:
        value = value[key]
    return value


def _metric_steps(artifact, metrics):
    steps = []
    for metric in metrics:
        value = _lookup(artifact, metric["field"])
        if metric.get("length"):
            if not isinstance(value, (dict, list)):
                raise ValueError("Expected a collection")
            value = len(value)
        transfer = {"source": metric["stage"], "count": _count(value)}
        if "to" in metric:
            transfer["target"] = metric["to"]
        _records(_link(transfer, metric), metric)
        steps.append({"label": metric["label"], "transfers": [transfer]})
    return steps


def _drops(metrics, steps):
    """Each metric whose `of` names an earlier metric's label counts part of that metric's items.
    The difference is the items that dropped out between the two counts."""
    counts: dict[str, int] = {}
    drops = []
    for metric, step in zip(metrics, steps):
        transfer = step["transfers"][0]
        if "of" in metric:
            whole = _text(metric["of"])
            if whole not in counts:
                raise ValueError("Expected `of` to name an earlier metric's label")
            if transfer["count"] > counts[whole]:
                raise ValueError("Expected a count no larger than the count it is part of")
            drop = {"label": metric["label"], "of": whole, "count": transfer["count"], "total": counts[whole],
                    "stage": transfer["source"]}
            if "target" in transfer:
                drop["to"] = transfer["target"]
            if "dropped_url" in metric:
                drop["url"] = _text(metric["dropped_url"])
            drops.append(drop)
        label = _text(metric["label"])
        if label in counts:
            raise ValueError("Expected each metric to have its own label")
        counts[label] = transfer["count"]
    return drops


def _prompts(table):
    """A replay's prompt table: keys mapped to {"text", optional "label", optional "parent" key}."""
    if not isinstance(table, dict):
        raise ValueError("Expected prompts to map keys to prompts")
    prompts = {}
    for key, entry in table.items():
        if not isinstance(entry, dict) or not isinstance(entry.get("text"), str):
            raise ValueError("Expected each prompt to have text")
        prompt = {"text": entry["text"]}
        for field in ("label", "parent"):
            if field in entry:
                prompt[field] = _text(entry[field])
        prompts[_text(key)] = prompt
    for prompt in prompts.values():
        if prompt.get("parent") is not None and prompt["parent"] not in prompts:
            raise ValueError(f"Expected the parent prompt {prompt['parent']!r} in the prompts")
    return prompts


def _shown_prompts(raw, prompts):
    """A mark's or transfer's `prompts`: the prompts it can show, as {"id", "label"} with each id a key of the prompt table."""
    shown = raw["prompts"]
    if not isinstance(shown, list) or not all(isinstance(p, dict) for p in shown):
        raise ValueError("Expected a mark's prompts to be a list of prompts")
    out = []
    for entry in shown:
        key = _text(entry["id"])
        if key not in prompts:
            raise ValueError(f"Expected the prompt {key!r} in the prompts")
        out.append({"id": key, "label": _text(entry["label"])})
    return out


def _scores(raw):
    """A transfer's or mark's table of per-item scores: column headings, an optional heading for the items, and one
    row per item with its label and one score (a finite number, or null) per column. A row can name the records
    behind its scores the way a count does, with the number of records it expects in `count`."""
    table = raw["scores"]
    if not isinstance(table, dict) or not isinstance(table.get("columns"), list) or not table["columns"] \
            or not isinstance(table.get("rows"), list) or not table["rows"]:
        raise ValueError("Expected scores to have nonempty columns and rows")
    columns = [_text(column) for column in table["columns"]]
    rows = []
    for row in table["rows"]:
        values = row.get("values") if isinstance(row, dict) else None
        if not isinstance(values, list) or len(values) != len(columns) or not all(
                v is None or not isinstance(v, bool) and isinstance(v, (int, float)) and math.isfinite(v) for v in values):
            raise ValueError("Expected each row of scores to have one finite number or null per column")
        out = _records({"label": _text(row.get("label")), "values": list(values)}, row)
        if "count" in row:
            out["count"] = _count(row["count"])
        rows.append(out)
    resolved = {"columns": columns, "rows": rows}
    if "heading" in table:
        resolved["heading"] = _text(table["heading"])
    return resolved


def _number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError("Expected a finite number")
    return value


def _score_chart(chart, frames):
    """A replay's validation scores by step: a metric name, each frame's step, and each lane's points and end. A lane's
    `run` is its place in the work item's list of GEPA runs, which the prompt viewer opens by."""
    if not isinstance(chart, dict) or not isinstance(chart.get("lanes"), list) or not isinstance(chart.get("frames"), list):
        raise ValueError("Expected scores with lanes and frames")
    if len(chart["frames"]) != frames:
        raise ValueError("Expected a step for each frame of the scores")
    lanes = []
    for lane in chart["lanes"]:
        points = [{"x": _number(p["x"]), "frame": _count(p["frame"]), "candidate": _text(p["candidate"]),
                   "score": _number(p["score"]), "best": bool(p["best"])} for p in lane["points"]]
        if any(p["frame"] >= frames for p in points):
            raise ValueError("Expected each score's frame in the replay")
        end = {"x": _number(lane["end"]["x"])}
        if "reason" in lane["end"]:
            end["reason"] = _text(lane["end"]["reason"])
        lanes.append({**({"lane": _text(lane["lane"])} if "lane" in lane else {}),
                      **({"run": _count(lane["run"])} if "run" in lane else {}), "points": points, "end": end})
    result = {"metric": _text(chart["metric"]), "frames": [_number(x) for x in chart["frames"]], "lanes": lanes}
    if "held_out" in chart:
        result["held_out"] = [_held_out_panel(panel, frames) for panel in chart["held_out"]]
    return result


def _held_out_panel(panel, frames):
    """One held-out metric's scores: its name, an optional note and display name, and per lane the candidates' scores, the starting
    prompt's score, and the candidate the run returned."""
    def candidate_score(value, needs_score=True):
        if value is None:
            return None
        out = {"candidate": _text(value["candidate"])}
        if needs_score or "score" in value:
            out["score"] = _number(value["score"])
        return out
    lanes = []
    for lane in panel["lanes"]:
        points = [{"x": _number(p["x"]), "frame": _count(p["frame"]), "candidate": _text(p["candidate"]),
                   "score": _number(p["score"])} for p in lane["points"]]
        if any(p["frame"] >= frames for p in points):
            raise ValueError("Expected each held-out score's frame in the replay")
        held = {**({"lane": _text(lane["lane"])} if "lane" in lane else {}),
                **({"run": _count(lane["run"])} if "run" in lane else {}),
                "points": points, "start": candidate_score(lane.get("start"))}
        if "pick" in lane:
            held["pick"] = candidate_score(lane["pick"], needs_score=False)
        lanes.append(held)
    return {"metric": _text(panel["metric"]), **({"note": _text(panel["note"])} if "note" in panel else {}),
            **({"label": _text(panel["label"])} if "label" in panel else {}), "lanes": lanes}


# What a transfer can say it carries. The replay draws each kind's picture on the count (CARRIED_KINDS in
# overview-flow.mjs).
CARRIED_KINDS = ("data", "prompt", "model", "score")


def _series_steps(series, prompts=None):
    """A step list the artifact itself recorded: labels, transfers, and optional lanes, marks, details and links.
    `prompts` is the prompt table that marks and transfers name in their own `prompts`."""
    if not isinstance(series, list) or not series:
        raise ValueError("Expected a nonempty list of steps")
    steps = []
    for step in series:
        transfers = []
        for t in step.get("transfers", []):
            transfer = {"source": _text(t["source"]), "count": _count(t["count"])}
            for key in ("target", "lane", "unit"):
                if key in t:
                    transfer[key] = _text(t[key])
            if "carries" in t:
                if t["carries"] not in CARRIED_KINDS:
                    raise ValueError("Expected a transfer's carries to be one of " + ", ".join(CARRIED_KINDS))
                transfer["carries"] = t["carries"]
            if "prompts" in t:
                transfer["prompts"] = _shown_prompts(t, prompts or {})
            if "detail" in t:
                transfer["detail"] = _text(t["detail"])
            if "scores" in t:
                transfer["scores"] = _scores(t)
            transfers.append(_records(_link(transfer, t), t))
        marks = []
        for m in step.get("marks", []):
            mark = {"stage": _text(m["stage"]), "text": _text(m["text"])}
            if "lane" in m:
                mark["lane"] = _text(m["lane"])
            if "prompts" in m:
                mark["prompts"] = _shown_prompts(m, prompts or {})
            if "scores" in m:
                mark["scores"] = _scores(m)
            if "highlight" in m:
                if not isinstance(m["highlight"], bool):
                    raise ValueError("Expected a mark's highlight to be true or false")
                if m["highlight"]:
                    mark["highlight"] = True
            marks.append(_explained(m, mark))
        if not transfers and not marks:
            raise ValueError("Expected a transfer or a mark in each step")
        steps.append(_explained(step, {"label": _text(step["label"]), "transfers": transfers, "marks": marks}))
    return steps


# The overview draws every work item on this diagram, so a GEPA replay finds its routes on it.
REFERENCE = ROOT / "examples" / "oversight-run.json"


class _Balance:
    """The items one lane has at one stage: what arrived since the stage last passed everything on, and what left."""
    def __init__(self):
        self.arrived = self.left = 0
        self.units = set()
        self.last_left = None
        self.fed = False

    def settle(self, stage, lane, found):
        """A batch is settled when new items arrive after the stage passed some on, or when the replay ends.
        A batch whose items changed unit on the way through is a conversion, not a loss."""
        if self.last_left is not None and self.arrived != self.left and len(self.units) == 1:
            loss = {"stage": stage, "count": self.left, "total": self.arrived, "step": self.last_left, "replay": True}
            if lane is not None:
                loss["lane"] = lane
            unit, = self.units
            if unit is not None:
                loss["unit"] = unit
            found.append(loss)
        self.arrived = self.left = 0
        self.units = set()
        self.last_left = None


def _series_drops(steps):
    """Follow each lane through a replay and keep a running balance at each stage: the items that arrived, less
    the items it passed on. A stage that passes on fewer than arrived lost the rest there; one that passes on more
    counted some items twice, or changed what it counts without naming the new `unit`. Items that arrive in a step
    count before the items that leave the stage in that step. When one step sends a stage's items to several
    stages and the total is more than the stage holds, the sends are copies of the same items (a trajectory and
    its self-report), so the largest of them is what left. A stage that sends before anything reaches it is
    where the items start. A transfer from a stage to itself, such as another round on the same items, neither
    brings items nor takes them away."""
    stages: dict[tuple, _Balance] = {}
    found: list[dict] = []
    for index, step in enumerate(steps):
        transfers = [t for t in step["transfers"] if t.get("target") != t["source"]]
        for transfer in transfers:
            if "target" in transfer:
                key = (transfer.get("lane"), transfer["target"])
                balance = stages.setdefault(key, _Balance())
                if balance.last_left is not None:
                    balance.settle(key[1], key[0], found)
                balance.arrived += transfer["count"]
                balance.units.add(transfer.get("unit"))
                balance.fed = True
        sends: dict[tuple, dict] = {}
        for transfer in transfers:
            by_target = sends.setdefault((transfer.get("lane"), transfer["source"]), {})
            target = transfer.get("target")
            by_target[target] = by_target.get(target, 0) + transfer["count"]
            stages.setdefault((transfer.get("lane"), transfer["source"]), _Balance()).units.add(transfer.get("unit"))
        for (lane, source), by_target in sends.items():
            balance = stages[(lane, source)]
            total = sum(by_target.values())
            if not balance.fed:
                balance.arrived += total
            holds = balance.arrived - balance.left
            balance.left += total if total <= holds or len(by_target) == 1 else max(by_target.values())
            balance.last_left = index
            # Once a batch changes unit, its counts no longer compare, so more leaving is not a surplus.
            if balance.left > balance.arrived and len(balance.units) == 1:
                balance.settle(source, lane, found)
    for (lane, stage), balance in stages.items():
        balance.settle(stage, lane, found)
    # A loop that loses items at the same stage on every round reads as one finding, with the number of rounds.
    # Counts of different units don't add up, so each unit is its own finding.
    merged: dict[tuple, dict] = {}
    for loss in sorted(found, key=lambda loss: loss["step"]):
        group = (loss.get("lane"), loss["stage"], loss.get("unit"), loss["count"] < loss["total"])
        if group in merged:
            first = merged[group]
            first["count"] += loss["count"]
            first["total"] += loss["total"]
            first["batches"] = first.get("batches", 1) + 1
            first["last_step"] = loss["step"]
        else:
            merged[group] = loss
    return list(merged.values())


# The fields Loupe builds on a work item from its `run` and `count_source`. A work file can't supply them directly.
GENERATED = ("run_summary", "run_error", "recorded_flow", "count_error")
READ_ERRORS = (OSError, ValueError, TypeError, KeyError, IndexError, AttributeError, subprocess.SubprocessError)
STATUSES = ("passed", "failed", "skipped", "recorded")
# A stage lists at most this many failed events in the summary; the run viewer shows the rest.
FAILURES_PER_STAGE = 5


def read_run(source, folder="."):
    """The Oversight run file that a work item's `run` names, as parsed JSON. None for a run without events to
    summarize, such as an experiment folder; the run viewer still opens it."""
    from loupe_core.runs.linked_run import FORMAT, load_linked
    location = work_run.RunFolder(work_files.locate(source, folder, "run"))
    run = json.loads(location.read(location.name))
    if not isinstance(run, dict):
        raise ValueError("Expected a run file")
    # Refuse what the run viewer refuses: an experiment folder opens through linked_run, which also checks its
    # resources, and any other run, batch, or comparison through the checks in check.validate_run.
    if run.get("format") == FORMAT:
        load_linked(run, location.read)
    else:
        validate_run(run)
    return run if "events" in run else None


def summarize_run(run):
    """How many events each stage recorded, and which of them failed or were skipped. The run must pass the same
    checks as the run viewer (check.validate_run), so the overview never links a run that the viewer would reject."""
    validate_run(run)
    stages: dict[str, dict] = {}
    for event in run["events"]:
        stage, status = event["stage"], event["status"]
        iteration, summary = event["iteration"], event["summary"]
        totals = stages.setdefault(stage, {"events": 0, "failed": 0, "skipped": 0, "failures": []})
        totals["events"] += 1
        if status in ("failed", "skipped"):
            totals[status] += 1
        if status == "failed" and len(totals["failures"]) < FAILURES_PER_STAGE:
            totals["failures"].append({"iteration": iteration, "summary": summary})
    return {"name": run["name"], "events": len(run["events"]),
            "failed": sum(s["failed"] for s in stages.values()), "stages": stages}


def resolve_counts(items, folder=".", diagram=None):
    """Replace each item's count_source with the counts it names, and add a summary of the run that its `run`
    names. folder holds the work index (see work_files.py). diagram is the reference diagram that a GEPA replay
    is routed on; it defaults to the one the overview draws. An entry that isn't an object is passed through, and
    the overview names it as left out."""
    for item in items:
        if not isinstance(item, dict):
            continue
        for field in GENERATED:
            item.pop(field, None)
        # `run` stays on the item for the run links.
        if item.get("run") is not None:
            try:
                run = read_run(item["run"], folder)
                if run is not None:
                    item["run_summary"] = summarize_run(run)
            except READ_ERRORS:
                item["run_error"] = "The linked run file could not be read."
        source = item.pop("count_source", None)
        if source is None:
            continue
        try:
            if sum(key in source for key in ("steps", "metrics", "gepa")) != 1:
                raise ValueError("Expected one of metrics, steps and gepa")
            drops = []
            prompts, notes, scores = {}, [], None
            if "gepa" in source:
                if diagram is None:
                    diagram = json.loads(REFERENCE.read_bytes())
                replay = gepa_replay.from_source(source, folder, diagram)
                prompts = _prompts(replay["prompts"])
                notes = [_text(note) for note in replay["notes"]]
                scores = replay.get("scores")
                steps = _series_steps(replay["steps"], prompts)
            else:
                artifact = json.loads(work_files.locate(source, folder, "count_source").read())
                if "steps" in source:
                    if "prompts" in source:
                        prompts = _prompts(_lookup(artifact, source["prompts"]))
                    steps = _series_steps(_lookup(artifact, source["steps"]), prompts)
                    drops = _series_drops(steps)
                else:
                    steps = _metric_steps(artifact, source["metrics"])
                    drops = _drops(source["metrics"], steps)
            item["recorded_flow"] = {"url": source["url"], "steps": steps}
            if prompts:
                item["recorded_flow"]["prompts"] = prompts
            if notes:
                item["recorded_flow"]["notes"] = notes
            if scores is not None:
                item["recorded_flow"]["scores"] = _score_chart(scores, len(steps))
            if drops:
                item["recorded_flow"]["drops"] = drops
        except gepa_replay.ReplayError as error:
            # A replay fails on a fact the run or the work item left out, so say which one.
            item["count_error"] = f"The GEPA replay could not be built. {error}"
        except READ_ERRORS:
            item["count_error"] = "The configured count artifact could not be read."
    return items
