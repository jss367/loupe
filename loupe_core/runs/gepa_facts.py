"""Read and check the facts a GEPA run file states for the replay.

    read_facts(meta, cands)        the replay facts of one run file, checked against its candidates
    steps_from_run_log(log, ...)   the `steps` of a run, from the run_log.json that GEPA writes
    with_run_log(meta, read, ids)  the run file's fields with `gepa_run_log` replaced by the steps it records

It also holds ReplayError, which every part of the replay raises, and the lookups of how many validation examples
a candidate scored and which ones they were.
"""
import math

MAX_COUNT = 2**53 - 1


class ReplayError(ValueError):
    """A GEPA run or a work item that leaves out or contradicts a fact the replay needs."""


def _plural(count, noun):
    return f"{count:,} {noun}" if count == 1 else f"{count:,} {noun}s"


def _positive(value, what):
    if type(value) is not int or not 1 <= value <= MAX_COUNT:
        raise ReplayError(f"{what} must be a whole number of at least 1")
    return value


def _noun(value, what):
    if not isinstance(value, str) or not value.strip():
        raise ReplayError(f"{what} must be a word")
    return value.strip()


def _number(value, what):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ReplayError(f"{what} must be a finite number")
    try:
        number = float(value)  # An integer too large for a float overflows here.
    except OverflowError:
        raise ReplayError(f"{what} must be a finite number") from None
    if not math.isfinite(number):
        raise ReplayError(f"{what} must be a finite number")
    return number


def _ids(value, what, repeats=False):
    """A list of example IDs, each a string or a whole number. A batch can draw an example more than once, so only
    the run's lists of examples must name each example once."""
    if not isinstance(value, list) or not value or not all(
            isinstance(v, str) and v or type(v) is int and abs(v) <= MAX_COUNT for v in value):
        raise ReplayError(f"{what} must be a nonempty list of example IDs, each a string or a whole number")
    if not repeats and len(set(map(str, value))) != len(value):
        raise ReplayError(f"{what} lists an example twice")
    return value


def _example_records(value):
    """Where the examples' records are: a catalog dataset, its project when several have the name, and the field
    that names the example each record belongs to."""
    if value is None:
        return None
    what = '"example_records"'
    if not isinstance(value, dict) or set(value) - {"dataset", "field", "project"}:
        raise ReplayError(f'{what} must be an object with "dataset", "field" and an optional "project"')
    for key in ("dataset", "field", *(("project",) if "project" in value else ())):
        if not isinstance(value.get(key), str) or not value[key].strip():
            raise ReplayError(f'{what} needs "{key}", a name')
    return dict(value)


def _selection(value):
    """GEPA's candidate_selection_strategy, or None when the run file doesn't state it. The replay explains "pareto"
    and "current_best"; with any other strategy, such as GEPA's "epsilon_greedy", it only names each step's parent."""
    if value is not None and (not isinstance(value, str) or not value.strip()):
        raise ReplayError('"candidate_selection_strategy" must be the name of a GEPA strategy, such as "pareto"')
    return value


def _report_records(value):
    """Where the model's reports are: a catalog dataset, its project when several have the name, the field that names
    the example each report is on, the field that names the candidate that wrote it, and `match`, fields every report
    of this run has, such as the run's name when several runs share the dataset."""
    if value is None:
        return None
    what = '"report_records"'
    keys = {"dataset", "example_field", "candidate_field", "project", "match"}
    if not isinstance(value, dict) or set(value) - keys:
        raise ReplayError(f'{what} must be an object with "dataset", "example_field", "candidate_field", and optional '
                          '"project" and "match"')
    for key in ("dataset", "example_field", "candidate_field", *(("project",) if "project" in value else ())):
        if not isinstance(value.get(key), str) or not value[key].strip():
            raise ReplayError(f'{what} needs "{key}", a name')
    if value["example_field"] == value["candidate_field"]:
        raise ReplayError(f'{what}: "example_field" and "candidate_field" must be different fields')
    match = value.get("match", {})
    if not isinstance(match, dict) or not all(
            isinstance(k, str) and k.strip() and k not in (value["example_field"], value["candidate_field"])
            and (isinstance(v, str) or type(v) is int and abs(v) <= MAX_COUNT) for k, v in match.items()):
        raise ReplayError(f'{what}: "match" must map other field names to a text or a whole number')
    return {**value, "match": dict(match)}


def _held_out(value, cands):
    """The candidate metrics that score the run's prompts on data the run did not choose by, such as other datasets
    or a test set, each as {"metric", "note", "label"}, where "label" is a display name. Each names a metric that at
    least one candidate has."""
    if value is None:
        return []
    what = '"held_out"'
    if not isinstance(value, list):
        raise ReplayError(f'{what} must be a list of {{"metric", "note", "label"}} objects')
    entries, names = [], set()
    for entry in value:
        if not isinstance(entry, dict) or set(entry) - {"metric", "note", "label"}:
            raise ReplayError(f'{what} must be a list of {{"metric", "note", "label"}} objects')
        metric = entry.get("metric")
        if not isinstance(metric, str) or not metric.strip():
            raise ReplayError(f'Each {what} entry needs "metric", the name of a candidate metric')
        if metric in names:
            raise ReplayError(f'{what} names {metric!r} twice')
        if "note" in entry and not isinstance(entry["note"], str):
            raise ReplayError(f'{what} entry {metric!r}: "note" must be text')
        if "label" in entry and (not isinstance(entry["label"], str) or not entry["label"].strip()):
            raise ReplayError(f'{what} entry {metric!r}: "label" must be non-empty text')
        if not any(c["metrics"].get(metric) is not None for c in cands):
            raise ReplayError(f'{what} names {metric!r}, which no candidate has as a metric')
        names.add(metric)
        entries.append({"metric": metric, **({"note": entry["note"]} if entry.get("note") else {}),
                        **({"label": entry["label"]} if entry.get("label") else {})})
    return entries


def _size(meta, count, ids, what):
    """A number of examples the run states, or the length of the ID list it gives, which must agree."""
    if meta.get(count) is None:
        return None if ids is None else len(ids)
    size = _positive(meta[count], f'"{count}"')
    if ids is not None and len(ids) != size:
        raise ReplayError(f'"{count}" is {size:,}, but "{what}" lists {len(ids):,} examples')
    return size


def read_facts(meta, cands):
    """The replay facts of a Loupe GEPA run file, checked against its candidates. `cands` is the candidate list
    that export_gepa built. Raises ReplayError when a stated fact contradicts the candidates."""
    training_ids = None if meta.get("training_ids") is None else _ids(meta["training_ids"], '"training_ids"')
    validation_ids = None if meta.get("validation_ids") is None else _ids(meta["validation_ids"], '"validation_ids"')
    facts = {
        "steps": None,
        "validation_examples": _size(meta, "validation_examples", validation_ids, "validation_ids"),
        "training_examples": _size(meta, "training_examples", training_ids, "training_ids"),
        "training_ids": training_ids, "validation_ids": validation_ids,
        "example_records": _example_records(meta.get("example_records")),
        "report_records": _report_records(meta.get("report_records")),
        "held_out": _held_out(meta.get("held_out"), cands),
        "calls_per_example": _positive(meta.get("calls_per_example", 1), '"calls_per_example"'),
        "example_noun": _noun(meta.get("example_noun", "example"), '"example_noun"'),
        # The run's stopping rules, so the replay can say why it ended.
        "max_steps": None if meta.get("max_steps") is None else _positive(meta["max_steps"], '"max_steps"'),
        "steps_without_gain": None if meta.get("steps_without_gain") is None
        else _positive(meta["steps_without_gain"], '"steps_without_gain"'),
        # How GEPA picked each step's parent, so the replay can say why it picked that one.
        "selection": _selection(meta.get("candidate_selection_strategy")),
    }
    facts["call_noun"] = _noun(meta.get("call_noun", facts["example_noun"] if facts["calls_per_example"] == 1 else "call"),
                               '"call_noun"')
    raw = meta.get("steps")
    if raw is None:
        return facts
    if not isinstance(raw, list) or not raw:
        raise ReplayError('"steps" must be a nonempty list')
    by_id = {c["id"]: c for c in cands}
    kept_by: dict = {}
    steps: list = []
    for position, step in enumerate(raw, 1):
        if not isinstance(step, dict):
            raise ReplayError(f"step {position} must be an object")
        number = step.get("step", position)
        # A float can't hold every large integer, so two different steps could share one place on the chart.
        value = _number(number, f'step {position}: "step"')
        if isinstance(number, int) and int(value) != number:
            raise ReplayError(f'step {position}: "step" {number} is too large to place exactly. Number the steps from 0.')
        if steps and number <= steps[-1]["number"]:
            raise ReplayError(f'step {number}: "step" numbers must increase')
        what = f"step {number}"
        if "parent" in step and "parents" in step:
            raise ReplayError(f'{what} needs either "parent", the candidate it rewrote, or "parents" for a merge')
        # A step that names no parent takes it from the candidate it kept. A rejected step's parent stays unknown.
        parents = step["parents"] if "parents" in step else [step["parent"]] if "parent" in step else None
        if parents is not None:
            if not isinstance(parents, list) or not parents or len(set(map(str, parents))) != len(parents):
                raise ReplayError(f'{what}: "parents" must list different candidates')
            for parent in parents:
                if isinstance(parent, (bool, list, dict)) or parent not in by_id:
                    raise ReplayError(f"{what} names parent {parent!r}, which is not a candidate in the run")
                if by_id[parent]["parents"] and parent not in kept_by:
                    raise ReplayError(f"{what} names parent {parent!r}, which no earlier step kept")
        drawn = None if step.get("drawn") is None else _ids(step["drawn"], f'{what}: "drawn"', repeats=True)
        if drawn is not None:
            if "examples" in step and step["examples"] != len(drawn):
                raise ReplayError(f'{what} scored {step["examples"]!r} examples, but "drawn" lists {len(drawn):,}')
        if "examples" not in step and drawn is None:
            raise ReplayError(f'{what} needs "examples", the number of training examples it scored, or "drawn", '
                              'the IDs of those examples')
        accepted = step.get("accepted")
        if not isinstance(accepted, bool):
            raise ReplayError(f'{what} needs "accepted": true when the rewrite was kept, false when it was not')
        proposed = step.get("proposed", True)
        if not isinstance(proposed, bool):
            raise ReplayError(f'{what}: "proposed" must be true or false')
        if accepted and not proposed:
            raise ReplayError(f"{what} says no rewrite was proposed, so it cannot have kept one")
        if parents is not None and len(parents) > 1 and not proposed:
            merged = " and ".join(map(repr, parents))
            raise ReplayError(f'{what} merges candidates {merged}, so it proposed the combined prompt. '
                              'Leave out "proposed": false')
        candidate = step.get("candidate")
        if accepted:
            if candidate is None or isinstance(candidate, (bool, list, dict)) or candidate not in by_id:
                raise ReplayError(f'{what} kept a rewrite, so it needs "candidate", the ID of the candidate it added')
            if candidate in kept_by:
                raise ReplayError(f"{what} and step {kept_by[candidate]} both say they added candidate {candidate!r}")
            if not by_id[candidate]["parents"]:
                raise ReplayError(f"{what} says it added candidate {candidate!r}, but that candidate lists no parent")
            if parents is None:
                # A candidate that lists one parent twice was still rewritten from that one parent.
                parents = list(dict.fromkeys(by_id[candidate]["parents"]))
                for parent in parents:
                    if by_id[parent]["parents"] and parent not in kept_by:
                        raise ReplayError(f"{what} kept candidate {candidate!r}, whose parent {parent!r} no earlier step kept")
            if set(parents) != set(by_id[candidate]["parents"]):
                raise ReplayError(f"{what} says it made candidate {candidate!r} from parents {parents!r}, "
                                  f"but candidate {candidate!r} lists parents {by_id[candidate]['parents']!r}")
            kept_by[candidate] = number
        elif candidate is not None:
            raise ReplayError(f'{what} did not keep its rewrite, so it cannot name a "candidate"')
        count = len(drawn) if drawn is not None and "examples" not in step \
            else _positive(step["examples"], f'{what}: "examples"')
        parent_scores = _example_scores(step, "parent_scores", count, what)
        proposal_scores = _example_scores(step, "proposal_scores", count, what)
        if parent_scores is not None and parents is not None and len(parents) > 1:
            raise ReplayError(f'{what} merges candidates, so it scored no parent on its batch. Leave out "parent_scores"')
        reflection = step.get("reflection")
        if reflection is not None and not isinstance(reflection, str):
            raise ReplayError(f'{what}: "reflection" must be text')
        steps.append({
            "number": number, "parents": parents or [], "drawn": _drawn_from(drawn, parents, training_ids, validation_ids, what),
            "examples": count,
            "parent_score": _number(step["parent_score"], f'{what}: "parent_score"') if step.get("parent_score") is not None
            else None if parent_scores is None else sum(parent_scores) / count,
            "proposal_score": _number(step["proposal_score"], f'{what}: "proposal_score"')
            if step.get("proposal_score") is not None else None if proposal_scores is None else sum(proposal_scores) / count,
            "parent_scores": parent_scores, "proposal_scores": proposal_scores,
            "proposed": proposed, "accepted": accepted, "candidate": candidate,
            # The optimizer's reasoning for the step's rewrite, which the GEPA page shows.
            **({"reflection": reflection} if reflection else {}),
        })
    for c in cands:
        if c["parents"] and c["id"] not in kept_by:
            raise ReplayError(f"candidate {c['id']!r} has a parent, but no step records keeping it")
    if facts["max_steps"] is not None and len(steps) > facts["max_steps"]:
        raise ReplayError(f'"max_steps" is {facts["max_steps"]:,}, but "steps" records {len(steps):,} steps')
    facts["steps"] = steps
    return facts


def _validation_ids(run, cand):
    """The IDs of the validation examples a candidate scored, or None when the run doesn't say. GEPA keys a
    candidate's subscores by the example's position in the validation set it was given, which "validation_ids"
    lists in order, or by the example's own ID when the run gave GEPA its own IDs. JSON keys are always text, so
    keys that are all positions are read as positions, even when some IDs look like numbers."""
    listed = run["replay"]["validation_ids"]
    if listed is None:
        return None
    if not cand["subscores"]:
        return listed
    keys = list(cand["subscores"])
    # isdigit also accepts digits such as "²" that int() cannot read, so only ASCII digits are positions.
    if all(k.isascii() and k.isdigit() and int(k) < len(listed) for k in keys):
        return [listed[int(k)] for k in keys]
    by_name = {str(v): v for v in listed}
    if all(k in by_name for k in keys):
        return [by_name[k] for k in keys]
    return None


def _drawn_from(drawn, parents, training_ids, validation_ids, what):
    """A step's drawn examples, checked against the list they come from once the step's parents are known. A merge
    scores validation examples; any other step scores training examples."""
    if drawn is None:
        return None
    pool, name = (validation_ids, "validation_ids") if parents is not None and len(parents) > 1 \
        else (training_ids, "training_ids")
    if pool is not None:
        unknown = [d for d in drawn if d not in pool]
        if unknown:
            raise ReplayError(f'{what} drew example {unknown[0]!r}, which "{name}" does not list')
    return drawn


def _example_scores(step, key, count, what):
    """A step's per-example scores under `key`, one per example of its batch in the order of "drawn", or None."""
    if step.get(key) is None:
        return None
    scores = step[key]
    if not isinstance(scores, list) or len(scores) != count:
        raise ReplayError(f'{what}: "{key}" must list one score for each of the {_plural(count, "example")} it scored')
    return [_number(score, f'{what}: "{key}"') for score in scores]


def _mean(scores, what):
    if not isinstance(scores, list) or not scores:
        raise ReplayError(f"{what} must be a nonempty list of scores")
    return sum(_number(score, what) for score in scores) / len(scores)


def steps_from_run_log(log, ids=None, examples=(None, None)):
    """The `steps` of a run, from the run_log.json that GEPA writes into its run_dir. Each entry of that log is one
    iteration: the parent GEPA selected, the training examples it drew, the scores before and after the rewrite,
    and the index of the candidate it added when the rewrite was kept. The log names a candidate by its position
    in GEPA's order. `ids` lists the run file's candidate IDs in that order, so each position becomes an ID.
    `examples` holds the run file's training and validation example IDs, each in the order GEPA was given them,
    or None. The log names an example by its position in that order, so each step's `drawn` lists the IDs."""
    if not isinstance(log, list) or not all(isinstance(entry, dict) for entry in log):
        raise ReplayError("A GEPA run log must be a list of iterations")

    def named(index, what):
        if ids is None:
            return index
        if type(index) is not int or not 0 <= index < len(ids):
            raise ReplayError(f"{what} names candidate {index!r} by its position in GEPA's order, but the run file "
                              f"lists {len(ids)} candidates. List the candidates in the order GEPA found them.")
        return ids[index]
    steps = []
    for position, entry in enumerate(log):
        iteration = entry.get("i", position)
        if isinstance(iteration, bool) or not isinstance(iteration, int):
            raise ReplayError(f'run log entry {position}: "i" must be a whole number')
        what = f"run log iteration {iteration + 1}"
        if isinstance(entry.get("n_tasks"), int) and entry["n_tasks"] > 1:
            raise ReplayError(f"{what} made {entry['n_tasks']} proposals at once. Loupe replays one proposal per step.")
        step: dict = {"step": iteration + 1, "accepted": "new_program_idx" in entry}
        if step["accepted"]:
            step["candidate"] = named(entry["new_program_idx"], what)
        if entry.get("merged"):
            merged = entry.get("merged_entities")
            if not isinstance(merged, (list, tuple)) or len(merged) < 2:
                raise ReplayError(f'{what}: "merged_entities" must name the two merged candidates')
            step["parents"] = [named(index, what) for index in merged[:2]]
            step["parent_score"] = max(_mean(entry.get(f"{name}_subsample_scores"), f'{what}: "{name}_subsample_scores"')
                                       for name in ("id1", "id2"))
            step["proposal_score"] = _mean(entry.get("new_program_subsample_scores"),
                                           f'{what}: "new_program_subsample_scores"')
            step["proposal_scores"] = entry["new_program_subsample_scores"]
        elif "selected_program_candidate" in entry:
            step["parent"] = named(entry["selected_program_candidate"], what)
            if "new_subsample_scores" in entry:
                step["parent_score"] = _mean(entry.get("subsample_scores"), f'{what}: "subsample_scores"')
                step["proposal_score"] = _mean(entry["new_subsample_scores"], f'{what}: "new_subsample_scores"')
                step["parent_scores"], step["proposal_scores"] = entry["subsample_scores"], entry["new_subsample_scores"]
            else:
                step["proposed"] = False
        else:
            continue  # An iteration that selected no parent proposed nothing and scored nothing.
        drawn = entry.get("subsample_ids")
        if not isinstance(drawn, list) or not drawn:
            raise ReplayError(f'{what}: "subsample_ids" must list the training examples it scored')
        step["examples"] = len(drawn)
        # A merge draws validation examples. A run that gave GEPA its own example IDs finds them in the log as they are.
        pool, name = (examples[1], "validation_ids") if entry.get("merged") else (examples[0], "training_ids")
        if isinstance(pool, list):
            # GEPA logs a whole number as the example's position, and text as the example's own ID.
            known = {str(p) for p in pool}
            if not all(type(d) is int and 0 <= d < len(pool) or isinstance(d, str) and d in known for d in drawn):
                raise ReplayError(f'{what} draws examples {drawn!r}, which are neither positions in "{name}" nor IDs it '
                                  f'lists. List the examples in "{name}" in the order GEPA was given them.')
            step["drawn"] = [pool[d] if type(d) is int else d for d in drawn]
        elif all(isinstance(d, str) for d in drawn):
            step["drawn"] = drawn
        steps.append(step)
    if not steps:
        raise ReplayError("The GEPA run log records no step")
    return steps


def with_run_log(meta, read, ids):
    """The run file's fields with `gepa_run_log` replaced by the `steps` that log records. `read` returns the
    parsed JSON of a file named relative to the run file, and `ids` lists the candidate IDs in the file's order."""
    if "gepa_run_log" not in meta:
        return meta
    name = meta["gepa_run_log"]
    if not isinstance(name, str) or not name:
        raise ReplayError('"gepa_run_log" must be a non-empty path string')
    if "steps" in meta:
        raise ReplayError('A run file names its steps once: use "steps" or "gepa_run_log"')
    try:
        log = read(name)
    except (OSError, ValueError) as error:
        raise ReplayError(f"cannot read gepa_run_log {name}: {error}") from None
    examples = (meta.get("training_ids"), meta.get("validation_ids"))
    return {**{key: value for key, value in meta.items() if key != "gepa_run_log"},
            "steps": steps_from_run_log(log, ids, examples)}


def _validation_size(run, cand):
    """How many validation examples a candidate scored: its own subscores, or the run's stated number."""
    if cand["subscores"]:
        return len(cand["subscores"])
    return run["replay"]["validation_examples"]
