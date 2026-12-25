"""Build the Oversight overview's step-by-step replay from GEPA run files.

A GEPA run file says what each step did: which candidate was the parent, how many training examples it
scored, and whether the rewrite was kept (see "Replay a GEPA run on the overview" in the README). A work item
says which stage of the reference diagram plays each part in the search. This module turns the two into replay
frames, so nobody writes the frames by hand:

    gaps(run)                      what a run leaves out that the replay needs, in the run file's terms
    build(runs, parts, diagram)    the replay frames for one or more runs, the text of each prompt they show, and
                                   each run's validation scores by step, with why the run stopped
    from_source(source, ...)       the same, for the `gepa` entry of a work item's count_source

One step of a run plays as up to four frames: the parent scores a training batch, a rewrite is proposed from the
scored examples, the rewrite scores the same batch, and a kept rewrite scores the validation examples.

gepa_facts.py reads and checks the facts a run file states, gepa_routes.py finds the route between the diagram's
stages, and gepa_lane.py plays one run's frames.
"""
import json
import subprocess
from pathlib import Path

from loupe_core.runs import work_files
from loupe_core.runs.gepa_facts import ReplayError, _validation_ids, _validation_size
from loupe_core.runs.gepa_lane import START, _Lane
from loupe_core.runs.gepa_routes import Diagram

# The parts a GEPA search needs on the diagram. `selector` is the optional stage that holds the pool's scores
# and picks each step's parent.
PARTS = ("examples", "prompt", "model", "scorer", "proposer")
# "write" is a candidate written from its parents in a run without steps, which records no batch or outcome.
PHASES = ("parent", "rewrite", "proposal", "write", "validation")


def _step_name(number):
    return str(int(number)) if float(number).is_integer() else str(number)


def gaps(run):
    """What the run leaves out that the replay needs, as (blocking, notes). A blocking gap stops the replay; a note
    says what a replay of this run would not show."""
    facts = run["replay"]
    blocking, notes = [], []
    scored = [c for c in run["cands"] if c["score"] is not None]
    if any(_validation_size(run, c) is None for c in scored):
        blocking.append('The run does not say how many validation examples each candidate scored. Add '
                        '"validation_examples" to the run file, or "subscores" to each candidate.')
    unnamed = [str(s["number"]) for s in facts["steps"] or [] if not s["parents"]]
    if unnamed:
        notes.append(f'{"Step" if len(unnamed) == 1 else "Steps"} {", ".join(unnamed)} did not keep a rewrite and '
                     f'{"names" if len(unnamed) == 1 else "name"} no "parent", so the replay cannot say which '
                     'candidate was rewritten there.')
    linked = facts["example_records"] or facts["report_records"]
    if linked and facts["steps"]:
        blind = [_step_name(s["number"]) for s in facts["steps"] if s["drawn"] is None]
        if blind:
            notes.append(f'{"Step" if len(blind) == 1 else "Steps"} {", ".join(blind)} {"does" if len(blind) == 1 else "do"} '
                         'not say which examples were drawn, so those counts do not list their records. Add "drawn" to '
                         'each step, or "training_ids" when GEPA\'s run log names the examples by position.')
    if linked and facts["validation_ids"] is None:
        notes.append('The run does not list "validation_ids", so validation counts do not list their records.')
    elif linked:
        unmatched = [str(c["id"]) for c in scored
                     if (ids := _validation_ids(run, c)) is None or len(ids) != _validation_size(run, c)]
        if unmatched:
            notes.append(f'{"Candidate" if len(unmatched) == 1 else "Candidates"} {", ".join(unmatched)} '
                         f'{"has" if len(unmatched) == 1 else "have"} "subscores" that name examples "validation_ids" '
                         'does not list, so those validation counts do not list their records.')
    if facts["steps"] is None:
        # Without steps, each kept candidate plays at its own step, so it must come after a parent it was written from.
        by_id = {c["id"]: c for c in run["cands"]}
        for c in run["cands"]:
            early = [p for p in c["parents"] if by_id[p]["parents"] and by_id[p]["step"] >= c["step"]]
            if early:
                blocking.append(f"Candidate {c['id']!r} is at step {_step_name(c['step'])}, and its parent "
                                f"{early[0]!r} is at step {_step_name(by_id[early[0]]['step'])}. A candidate's step "
                                'must come after its parent\'s. Fix the candidates\' "step" values, or add "steps" to '
                                'the run file.')
                break
        notes.append('The run has no "steps", so a replay shows only the candidates it kept. Rejected rewrites '
                     'and training batches are not shown.')
    return blocking, notes


def _head(position, last, part, parts):
    """The start of a frame's label: the run's step, out of the `last` step any run reaches when that is known, and
    which of the step's `parts` frames this is, as in "Step 2 of 9, part 3 of 4"."""
    head = "Start" if position == START else f"Step {position}" + (f" of {last}" if last is not None else "")
    return head + (f", part {part} of {parts}" if parts > 1 else "")


def _label(head, phase, lanes, total, position):
    """One frame's label and detail, after `head`. `lanes` holds the runs that act on the frame, out of `total`. A
    single run's frame states what happened; several runs share a general label, and the detail says what each run
    did. When only some of the runs act, the label names them."""

    def said(moment):
        return moment["text"] + (f": {moment['result']}" if moment["result"] else "")
    if len(lanes) == 1 and lanes[0][0].lane is None:
        return f"{head} · {said(lanes[0][1])}", None
    acting = ""
    if len(lanes) < total:
        acting = " and ".join(lane.lane for lane, _ in lanes) + ": "
        if len(lanes) == 1:
            return f"{head} · {acting}{said(lanes[0][1])}", None
    # A merge combines parents and scores the result on validation examples, and a run without steps records only
    # the candidates it wrote, so their frames need their own words. When the runs on a frame made their new prompts
    # in different ways, the label says only what all of them do.
    kinds = {moment["kind"] for _, moment in lanes}
    kind = kinds.pop() if len(kinds) == 1 else "mixed"
    by_phase: dict[str, str | dict[str, str]] = {
        "parent": "each run's parent scores a training batch",
        "rewrite": {"rewrite": "a rewrite of each parent is proposed",
                    "merge": "each run combines its parents into one prompt",
                    "mixed": "each run proposes a new prompt"},
        "proposal": {"rewrite": "each rewrite scores its parent's batch, and is kept or rejected",
                     "merge": "each combined prompt scores a validation batch, and is kept or rejected",
                     "mixed": "each new prompt scores a batch, and is kept or rejected"},
        "write": "each run writes new candidates from their parents",
        "validation": "each run scores its starting prompt on the validation examples" if position == START
        else {"rewrite": "each kept rewrite scores the validation examples and joins the pool",
              "merge": "each kept combined prompt scores the validation examples and joins the pool",
              "write": "each new candidate scores the validation examples and joins the pool",
              "mixed": "each kept prompt scores the validation examples and joins the pool"},
    }
    captions = by_phase[phase]
    general = captions if isinstance(captions, str) else captions[kind]
    # Runs that did the same thing say it once, and then each gives its own result.
    same: dict = {}
    for lane, moment in lanes:
        same.setdefault(moment["text"], []).append((lane.lane, moment["result"]))
    sentences = []
    for text, group in same.items():
        if len(group) == 1:
            sentences.append(f"{group[0][0]}: {text}" + (f": {group[0][1]}" if group[0][1] else "") + ".")
            continue
        everyone = len(group) == total
        sentences.append((text[0].upper() + text[1:] if everyone else " and ".join(name for name, _ in group) + ": " + text)
                         + ".")
        sentences += [f"{name}: {result}." for name, result in group if result]
    return f"{head} · {acting}{general}", " ".join(sentences)


def build(runs, parts, diagram, via=()):
    """Replay frames for GEPA runs, in the recorded flow format that the overview plays, as {"steps", "prompts",
    "notes"}. `notes` says what the runs leave out that the replay would otherwise show.
    `runs` is a list of (lane, run) with run as export_gepa reads it; lane is None for a single unnamed run. `parts`
    maps each of PARTS, and optionally "selector", to a stage ID of `diagram`. A mark's `prompts` lists the prompts it
    can show, by their key in `prompts`, which holds each one's label, text and the key of its parent."""
    for part in PARTS:
        if part not in parts:
            raise ReplayError(f'The work item must name the stage that plays "{part}"')
    layout = Diagram(diagram, parts, via)
    lanes = []
    for lane, run in runs:
        blocking, _ = gaps(run)
        if blocking:
            raise ReplayError(f"{run['title']}: {blocking[0]}")
        lanes.append(_Lane(run, lane, layout))
    frames: list = []
    frame_at: dict = {}
    places: list = []
    positions = sorted({position for lane in lanes for position, _ in lane.moments})
    # Runs without recorded steps place candidates at their own steps, and may have run on after the last of them,
    # so their frames give no step count.
    recorded = all(lane.facts["steps"] is not None for lane in lanes)
    last = max((p for p in positions if p != START), default=None) if recorded else None
    for position in positions:
        step_frames = []
        for phase in PHASES:
            present = [(lane, lane.moments[(position, phase)]) for lane in lanes if (position, phase) in lane.moments]
            if not present:
                continue
            frame: dict = {"transfers": [t for _, m in present for t in m["transfers"]],
                           "marks": [m for _, moment in present for m in moment["marks"]]}
            if frame["transfers"] or frame["marks"]:
                step_frames.append((phase, present, frame))
        # A step plays as several frames, so each frame's label says which of them it is.
        for number, (phase, present, frame) in enumerate(step_frames, 1):
            label, detail = _label(_head(position, last, number, len(step_frames)), phase, present, len(lanes), position)
            frame = {"label": label, **frame}
            if detail:
                frame["detail"] = detail
            frame_at[(position, phase)] = len(frames)
            places.append(position)
            frames.append(frame)
    ends = [lane.end for lane in lanes if lane.end]
    if ends:
        # A run whose candidates were never scored and which names no best one has no end mark.
        named = [lane.lane for lane in lanes if lane.end]
        if len(lanes) == 1:
            label = "End · the best candidate"
        elif len(named) == len(lanes):
            label = "End · the best candidate of each run"
        else:
            label = f"End · the best candidate of {' and '.join(named)}"
        frames.append({"label": label, "transfers": [], "marks": ends})
        places.append(None)
    # What this replay cannot show holds for the whole run, so it is said once and not on a step.
    notes = [f"{lane}: {note}" if lane is not None else note for lane, run in runs for note in gaps(run)[1]]
    return {"steps": frames, "prompts": {key: entry for lane in lanes for key, entry in lane.prompts.items()},
            "notes": notes, "scores": _score_chart(lanes, runs, frame_at, places)}


def _score_chart(lanes, runs, frame_at, places):
    """Each run's validation scores by step, for the chart under the replay. The start sits one step before the
    first step, and the end frame at the last step. `frames` gives each frame's step, so the chart can mark the
    frame on view. None when no candidate has a validation or held-out score; a run with only held-out scores has
    lanes without points, so the chart shows its held-out panels alone."""
    steps = [p for p in places if p is not None and p != START]
    start = min(0, min(steps) - 1) if steps else 0
    last = max(steps) if steps else start
    chart_lanes = []
    # `run` is the lane's place in the runs given to build, so a dot can open its candidate in that run's prompts.
    for index, lane in enumerate(lanes):
        points = [{"x": start if p["position"] == START else p["position"], "frame": frame_at[(p["position"], "validation")],
                   "candidate": p["candidate"], "score": p["score"], "best": p["best"]} for p in lane.points]
        ended = max((pos for pos, _ in lane.moments if pos != START), default=start)
        end = {"x": ended}
        reason = lane.stop_reason()
        if reason:
            end["reason"] = reason
        chart_lanes.append({**({"lane": lane.lane} if lane.lane is not None else {}), "run": index, "points": points,
                            "end": end})
    metrics = {run["metric"] for _, run in runs}
    chart = {"metric": metrics.pop() if len(metrics) == 1 else "Validation score",
             "frames": [start if p == START else last if p is None else p for p in places], "lanes": chart_lanes}
    held_out = [panel for panel in _held_out_chart(lanes, chart_lanes, start, frame_at)
                if any(held["points"] for held in panel["lanes"])]
    if not any(lane.points for lane in lanes) and not held_out:
        return None
    if held_out:
        chart["held_out"] = held_out
    return chart


def _held_out_chart(lanes, chart_lanes, start_x, frame_at):
    """Each held-out metric's scores, one panel per metric under the validation chart. A lane gives its candidates'
    scores where they join the pool, the starting prompt's score as the line to beat, and the candidate the run
    returned (`pick`), with its score when it has one. Runs that don't list the metric are left out of its panel, and
    runs that give it a different note get a panel of their own.
    A candidate without a validation score still has its held-out score charted where it joined the pool."""
    panels: dict = {}
    for lane, chart_lane in zip(lanes, chart_lanes):
        # Candidate IDs may be numbers, and the chart names them as text.
        cands = {str(cid): cand for cid, cand in lane.cands.items()}
        for entry in lane.facts["held_out"]:
            metric = entry["metric"]
            # Runs that describe the same metric differently keep separate panels, so each note fits its lanes.
            panel = panels.setdefault((metric, entry.get("note"), entry.get("label")), {**entry, "lanes": []})

            def value(cid, metric=metric, cands=cands):
                return cands[str(cid)]["metrics"].get(metric) if str(cid) in cands else None
            points = [{"x": start_x if position == START else position, "frame": frame_at[(position, "validation")],
                       "candidate": str(cid), "score": value(cid)}
                      for position, cid in lane.joined if value(cid) is not None]
            # The starting prompt to beat: of the run's starting candidates, the one with the best validation score,
            # before any without one. When that one has no score here, the panel has no line to beat.
            starts = [cid for position, cid in lane.joined if position == START]
            start = max(starts, key=lambda cid: (lane.cands[cid]["score"] is not None, lane.cands[cid]["score"] or 0),
                        default=None)
            best = lane.run["best"]
            held = {**({"lane": lane.lane} if lane.lane is not None else {}), "run": chart_lane["run"], "points": points,
                    "start": None if start is None or value(start) is None
                    else {"candidate": str(start), "score": value(start)}}
            if best is not None:
                held["pick"] = {"candidate": str(best), **({"score": value(best)} if value(best) is not None else {})}
            panel["lanes"].append(held)
    return list(panels.values())


def rehearse(run):
    """Build the replay of one run, as export_gepa reads it, on a plain diagram whose stages are the five parts. A
    run file doesn't say which diagram the overview draws it on, so this finds what would stop the replay on any
    diagram, and raises what build raises."""
    after = {"examples": "model", "prompt": "model", "model": "scorer", "scorer": "proposer", "proposer": "prompt"}
    build([(None, run)], {part: part for part in PARTS}, {"stages": [{"id": part, "next": [{"to": after[part]}]}
                                                                    for part in PARTS]})


def load_run(location):
    """Read a GEPA run file from a work_files location. A `gepa_result` it names is read from the same folder."""
    from loupe_core.runs.export_gepa import _build_run, from_gepa_result
    raw = json.loads(location.read())
    if not isinstance(raw, dict):
        raise ReplayError(f"{location.name} must hold a GEPA run")
    def beside(name):
        return location.parent().inside(name).read()
    if "gepa_result" in raw:
        if not isinstance(raw["gepa_result"], str) or not raw["gepa_result"]:
            raise ReplayError('"gepa_result" must be a non-empty path string')
        candidates, best = from_gepa_result(json.loads(beside(raw["gepa_result"])))
        # A GEPA result's "step" is only the candidate's place in its list. Leave it out so the steps place it.
        candidates = [{key: value for key, value in c.items() if key != "step"} for c in candidates]
        raw = {**raw, "candidates": candidates, "best": best if raw.get("best") is None else raw["best"]}
    raw = {key: value for key, value in raw.items() if key not in ("gepa_result", "evidence")}
    return _build_run(Path(location.name), raw, None, read=beside)


def from_source(source, folder, diagram):
    """The replay frames that a work item's count_source asks for in its `gepa` entry."""
    spec = source["gepa"]
    if not isinstance(spec, dict):
        raise ReplayError('"gepa" must be an object')
    listed = spec.get("runs")
    if not isinstance(listed, list) or not listed or not all(isinstance(r, dict) for r in listed):
        raise ReplayError('"gepa" needs "runs", a list of GEPA run files')
    lanes = [r.get("lane") for r in listed]
    if len(listed) > 1 and (not all(isinstance(lane, str) and lane for lane in lanes) or len(set(lanes)) != len(lanes)):
        raise ReplayError('Each of several runs needs its own "lane" name')
    parts = {}
    for part in (*PARTS, "selector"):
        if part in spec:
            if not isinstance(spec[part], str) or not spec[part]:
                raise ReplayError(f'"{part}" must be a stage ID')
            parts[part] = spec[part]
    via = spec.get("via", [])
    if not isinstance(via, list) or not all(isinstance(v, str) and v for v in via):
        raise ReplayError('"via" must be a list of stage IDs')
    runs = [(entry.get("lane"), _load_listed(source, entry, folder)) for entry in listed]
    return build(runs, parts, diagram, via)


def _load_listed(source, entry, folder):
    """One run that a `gepa` entry lists, read from the checkout and revision that `source` pins, if any."""
    pin = {key: source[key] for key in ("checkout", "revision") if key in source}
    location = work_files.locate({**pin, "path": entry.get("path")}, folder, "count_source")
    try:
        return load_run(location)
    except ReplayError:
        raise
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        # A pinned checkout reads the file with git, which can fail or time out.
        raise ReplayError(f"{entry.get('path')}: {error}") from None


def listed_run(source, folder, index):
    """The `index`th run that a work item's `gepa` entry lists, as (lane, run), for the prompt viewer that the score
    chart's dots open. None when the entry lists no such run."""
    spec = source.get("gepa")
    listed = spec.get("runs") if isinstance(spec, dict) else None
    if not isinstance(listed, list) or not 0 <= index < len(listed) or not isinstance(listed[index], dict):
        return None
    return listed[index].get("lane"), _load_listed(source, listed[index], folder)
