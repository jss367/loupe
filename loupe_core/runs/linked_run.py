"""Load the explicitly referenced resources of a portable experiment run."""
import json
import math
from pathlib import PurePosixPath

from loupe_core.formats.conversations import conversation_file
from loupe_core.runs.export_gepa import build_page, read_inline_run

FORMAT = "loupe.run.v1"


def identifier(value):
    return isinstance(value, str) and bool(value.strip())


def indexed(items, name):
    if not isinstance(items, list):
        raise ValueError(f"{name} must be an array")
    result = {}
    for item in items:
        key = item.get("id") if isinstance(item, dict) else None
        if not identifier(key) or key in result:
            raise ValueError(f"Each entry in {name} needs a unique string ID")
        result[key] = item
    return result


def numeric(value):
    if type(value) is int:
        return abs(value) <= 2**53 - 1
    return type(value) is float and math.isfinite(value)


def numbers(values, metrics):
    if not isinstance(values, dict):
        raise ValueError("Measurements must map metric IDs to numbers")
    for key, value in values.items():
        if key not in metrics or (value is not None and not numeric(value)):
            raise ValueError(f"Invalid measurement for {key!r}")


def interval(pair, name):
    if not (isinstance(pair, list) and len(pair) == 2 and all(map(numeric, pair)) and pair[0] <= pair[1]):
        raise ValueError(f"Invalid {name}: give [low, high] with low no greater than high")


def load_resources(resources, read_file):
    loaded = {}
    for key, resource in resources.items():
        if not identifier(resource.get("label")):
            raise ValueError(f"Resource {key} needs a label")
        inputs = resource.get("inputs", [])
        if not isinstance(inputs, list) or any(not identifier(i) or i not in resources for i in inputs):
            raise ValueError(f"Unknown input resource for {key}")
        name = resource.get("file")
        if (not identifier(name) or PurePosixPath(name).is_absolute() or
                any(part in ("", ".", "..") for part in name.split("/")) or name == "run.json" or "\\" in name):
            raise ValueError(f"Resource {key} needs a relative file path inside the run folder")
        raw = read_file(name)
        item = {"id": key, "label": resource["label"], "inputs": inputs, "kind": resource.get("kind")}
        if item["kind"] == "gepa":
            run = read_inline_run(name, json.loads(raw))
            candidate = resource.get("candidate", run["best"])
            if type(candidate) not in (str, int) or candidate not in [c["id"] for c in run["cands"]]:
                raise ValueError(f"Unknown GEPA candidate {candidate!r}")
            item["page"] = build_page([run], resource["label"], initial_candidate=candidate)
        elif item["kind"] == "dataset":
            _, _, rows, _, _ = conversation_file(name, raw)
            item["records"] = indexed(rows, name)
            for row in rows:
                if not isinstance(row.get("messages"), list) or not all(isinstance(m, dict) for m in row["messages"]):
                    raise ValueError(f"Record {row['id']} in {name} needs a messages array")
        elif item["kind"] == "artifact":
            item["content"] = raw.decode("utf-8")
        else:
            raise ValueError(f"Unknown resource kind for {key}")
        loaded[key] = item
    return loaded


def validate_event_references(manifest, loaded):
    events = manifest.get("events")
    if not identifier(manifest.get("name")) or not isinstance(events, list) or not events:
        raise ValueError("A linked run needs a name and recorded events")
    # A replay frame may name the resources behind it, as an event does.
    replay = manifest.get("replay")
    frames = replay.get("steps") if isinstance(replay, dict) else None
    for frame in frames if isinstance(frames, list) else []:
        refs = frame.get("resources", []) if isinstance(frame, dict) else []
        if not isinstance(refs, list) or any(not identifier(i) or i not in loaded for i in refs):
            raise ValueError("Replay step names an unknown resource")
    for event in events:
        if not isinstance(event, dict):
            raise ValueError("Events must be objects")
        refs = event.get("resources", [])
        if not isinstance(refs, list) or any(not identifier(i) or i not in loaded for i in refs):
            raise ValueError("Event names an unknown resource")
        evaluation = event.get("evaluation", {})
        if not isinstance(evaluation, dict):
            raise ValueError("An evaluation must contain before and after cases")
        cases = []
        for group in (event.get("evidence", []), evaluation.get("before", []), evaluation.get("after", [])):
            if not isinstance(group, list) or not all(isinstance(row, dict) for row in group):
                raise ValueError("Evidence cases must be arrays of objects")
            cases.extend(group)
        for row in cases:
            if "dataset" in row:
                check_case(row, loaded)


def check_case(row, loaded):
    """Raise unless an evidence case names a loaded dataset, one of its records, and optionally one of its messages."""
    dataset, key = row.get("dataset"), row.get("record")
    record = loaded.get(dataset, {}).get("records", {}).get(key) if identifier(dataset) and identifier(key) else None
    message = row.get("message", 1)
    if record is None or ("message" in row and
            (type(message) is not int or not 1 <= message <= len(record["messages"]))):
        raise ValueError("Evidence names an unknown dataset, record, or message")


def lineage_cycle(checkpoints):
    """Raise when checkpoint inputs form a cycle: a checkpoint cannot continue from itself, even indirectly."""
    state = {}
    for start in checkpoints:
        if start in state:
            continue
        state[start] = "open"
        stack = [(start, iter(checkpoints[start].get("inputs", [])))]
        while stack:
            key, inputs = stack[-1]
            following = next(inputs, None)
            if following is None:
                state[key] = "done"
                stack.pop()
            elif state.get(following) == "open":
                raise ValueError(f"Checkpoint inputs form a cycle through {following}")
            elif following not in state:
                state[following] = "open"
                stack.append((following, iter(checkpoints[following].get("inputs", []))))


def load_linked(manifest, read_file):
    """The manifest's resources, metrics, and checkpoints, loaded and checked. Raises if the run viewer would refuse
    the run."""
    resources = indexed(manifest.get("resources"), "resources")
    loaded = load_resources(resources, read_file)
    validate_event_references(manifest, loaded)

    metrics = indexed(manifest.get("metrics", []), "metrics")
    # Copies, so normalizing a checkpoint's evaluations leaves the manifest as the file gave it.
    checkpoints = {key: dict(cp) for key, cp in indexed(manifest.get("checkpoints", []), "checkpoints").items()}
    for metric in metrics.values():
        if not identifier(metric.get("label")) or metric.get("direction") not in ("higher", "lower"):
            raise ValueError("Each metric needs a label and a direction of higher or lower")
    for cp in checkpoints.values():
        if not identifier(cp.get("label")):
            raise ValueError("Each checkpoint needs a label")
        if not numeric(cp.get("step")):
            raise ValueError("Each checkpoint needs a numeric step")
        if "group" in cp and not identifier(cp["group"]):
            raise ValueError(f"Checkpoint {cp['id']} group must be a nonempty string")
        cp["evaluations"] = checkpoint_evaluations(cp, loaded, metrics)
        inputs = cp.get("inputs", [])
        if (not isinstance(inputs, list) or len(set(map(str, inputs))) != len(inputs)
                or any(not identifier(i) or i not in checkpoints or i == cp["id"] for i in inputs)):
            raise ValueError(f"Checkpoint {cp['id']} inputs must name other checkpoints")
    lineage_cycle(checkpoints)
    if checkpoints and not metrics:
        raise ValueError("Declare at least one metric for checkpoint comparison")
    level = manifest.get("interval_level")
    if level is not None and not (numeric(level) and 0 < level < 1):
        raise ValueError("interval_level must be a number between 0 and 1, such as 0.95")
    ordered = sorted(checkpoints.values(), key=lambda cp: cp["step"])
    splits = list(dict.fromkeys(e["split"] for cp in ordered for e in cp["evaluations"]))
    differences = manifest.get("differences", [])
    if not isinstance(differences, list):
        raise ValueError("differences must be an array")
    resolved = []
    for item in differences:
        names = [item.get(key) for key in ("from", "to", "metric")] if isinstance(item, dict) else [None]
        if (not all(map(identifier, names)) or names[0] not in checkpoints or names[1] not in checkpoints
                or names[0] == names[1] or names[2] not in metrics or not numeric(item.get("value"))):
            raise ValueError("Each difference needs two different checkpoints, a declared metric, and a numeric value")
        if "interval" in item:
            interval(item["interval"], "difference interval")
        # Without a split, a difference is about the run's first split, the only one in a run without named splits.
        split = item["split"] if "split" in item else splits[0]
        if (("split" in item and not identifier(split)) or
                any(split not in [e["split"] for e in checkpoints[n]["evaluations"]] for n in names[:2])):
            raise ValueError("A difference's split must be an evaluation split of both checkpoints")
        resolved.append({**item, "split": split})

    used = {event.get("stage") for event in manifest["events"]}
    stages = manifest.get("stages") if isinstance(manifest.get("stages"), list) else []
    colors = manifest.get("group_colors")
    return {
        "resources": list(loaded.values()),
        "metrics": list(metrics.values()),
        "checkpoints": ordered,
        "splits": splits,
        "differences": resolved,
        "interval_level": level,
        **load_matchups(manifest, checkpoints, loaded),
        # The map's stage groups come first, so a checkpoint group with a stage group's name gets the same color.
        "stage_groups": [s["group"] for s in stages if isinstance(s, dict) and identifier(s.get("group"))
                         and (not s.get("optional") or s.get("id") in used)],
        "group_colors": colors if isinstance(colors, dict) else {},
    }


def checkpoint_evaluations(cp, loaded, metrics):
    """A checkpoint's evaluations, each with a split name, a dataset, metrics, and intervals. A checkpoint gives either
    one unnamed evaluation in its own dataset, metrics, and intervals fields, or several named ones in evaluations."""
    legacy = [key for key in ("dataset", "metrics", "intervals") if key in cp]
    if "evaluations" in cp:
        items = cp["evaluations"]
        if legacy:
            raise ValueError(f"Checkpoint {cp['id']} lists evaluations, so give {legacy[0]} inside each evaluation")
        if not isinstance(items, list) or not items or not all(isinstance(item, dict) for item in items):
            raise ValueError(f"Checkpoint {cp['id']} evaluations must be a nonempty array of objects")
        names = [item.get("split") for item in items]
        if not all(map(identifier, names)) or len(set(names)) != len(names):
            raise ValueError(f"Each evaluation of checkpoint {cp['id']} needs a unique split name")
    else:
        items = [{"split": None, **{key: cp[key] for key in legacy}}]
    for key in legacy:
        del cp[key]
    result = []
    for item in items:
        dataset = loaded.get(item.get("dataset"), {}) if identifier(item.get("dataset")) else {}
        if dataset.get("kind") != "dataset":
            raise ValueError(f"Each evaluation of checkpoint {cp['id']} needs a dataset resource")
        numbers(item.get("metrics", {}), metrics)
        for row in dataset["records"].values():
            numbers(row.get("metrics", {}), metrics)
        intervals = item.get("intervals", {})
        if not isinstance(intervals, dict):
            raise ValueError("Intervals must map metric IDs to [low, high] pairs")
        for key, pair in intervals.items():
            interval(pair, f"interval for {key!r}")
            if key not in metrics:
                raise ValueError(f"Invalid interval for {key!r}")
        result.append({"split": item["split"], "dataset": item["dataset"], "metrics": item.get("metrics", {}),
                       "intervals": intervals})
    return result


def load_matchups(manifest, checkpoints, loaded):
    """Matchups between a checkpoint of one group and a checkpoint of another, checked. The first checkpoint of every
    matchup comes from one group and the second from another, so they make the rows and columns of one grid."""
    restricted = "matchup_metrics" in manifest
    declared = indexed(manifest.get("matchup_metrics", []), "matchup_metrics")
    for metric in declared.values():
        if "label" in metric and not identifier(metric["label"]):
            raise ValueError(f"Matchup metric {metric['id']} label must be a nonempty string")
        if "higher_is_better" in metric and not isinstance(metric["higher_is_better"], bool):
            raise ValueError(f"Matchup metric {metric['id']} higher_is_better must be true or false")
    matchups = manifest.get("matchups", [])
    if not isinstance(matchups, list):
        raise ValueError("matchups must be an array")
    sides, seen = None, set()
    for item in matchups:
        pair = item.get("checkpoints") if isinstance(item, dict) else None
        if (not isinstance(pair, list) or len(pair) != 2 or not all(map(identifier, pair))
                or any(key not in checkpoints for key in pair)):
            raise ValueError("Each matchup needs checkpoints, a pair of checkpoint IDs")
        groups = [checkpoints[key].get("group") for key in pair]
        if not all(map(identifier, groups)) or groups[0] == groups[1]:
            raise ValueError("A matchup's two checkpoints need groups, and different ones")
        if sides is None:
            sides = groups
        elif groups != sides:
            raise ValueError(f"Every matchup must pair a {sides[0]} checkpoint with a {sides[1]} checkpoint, in that order")
        metric = item.get("metric")
        if not identifier(metric) or (restricted and metric not in declared):
            raise ValueError("Each matchup needs a metric" + (" declared in matchup_metrics" if restricted else ""))
        if not numeric(item.get("value")):
            raise ValueError("Each matchup needs a numeric value")
        if "interval" in item:
            interval(item["interval"], "matchup interval")
        count = item.get("count")
        if "count" in item and not (type(count) is int and numeric(count) and count >= 0):
            raise ValueError("A matchup's count must be a whole number")
        key = (*pair, metric)
        if key in seen:
            raise ValueError(f"Two matchups give {metric} for {pair[0]} against {pair[1]}")
        seen.add(key)
        evidence = item.get("evidence", [])
        if not isinstance(evidence, list) or not all(isinstance(row, dict) for row in evidence):
            raise ValueError("A matchup's evidence must be an array of objects")
        for row in evidence:
            check_case(row, loaded)
            if "label" in row and not identifier(row["label"]):
                raise ValueError("An evidence label must be a nonempty string")
    names = list(dict.fromkeys(item["metric"] for item in matchups))
    return {"matchups": matchups, "matchup_metrics": [declared.get(name, {"id": name}) for name in names]}


def linked_page(manifest, read_file, origin):
    from loupe_core.tools.cli import oversight_page

    return oversight_page(manifest, origin, linked=load_linked(manifest, read_file))


def local_linked_page(manifest, folder, origin):
    root = folder.resolve()

    def read_file(name):
        path = (root / name).resolve()
        if not path.is_relative_to(root) or not path.is_file():
            raise ValueError(f"Missing resource inside the run folder: {name}")
        return path.read_bytes()

    return linked_page(manifest, read_file, origin)


def uploaded_linked_page(files, manifest, origin):
    by_name = dict(files)
    if len(by_name) != len(files):
        raise ValueError("Each resource filename must be unique")

    def read_file(name):
        if name not in by_name:
            raise ValueError(f"Missing resource file {name}")
        return by_name[name]

    return linked_page(manifest, read_file, origin)
