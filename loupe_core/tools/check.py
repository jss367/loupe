"""Check that files open in Loupe, without a running server: `loupe.py check PATH...`.

The run and annotation-layer rules mirror validate in run-format.mjs and parseLayers in
annotations-model.mjs, with the same messages. tests/run-format-cases.json and
tests/layer-cases.json hold cases that both implementations must agree on."""
import ipaddress
import json
import math
import re
import unicodedata
from pathlib import Path
from typing import TypeGuard
from urllib.parse import unquote

from loupe_core.formats.data_formats import NonFiniteJSON, parse_json, require_finite

_ABSENT = object()


class CheckError(ValueError):
    """A file that Loupe would refuse, with the reason Loupe would give."""


def _get(value, key):
    """value[key] when value is an object that has key, mirroring JavaScript's value?.[key] !== undefined."""
    return value.get(key, _ABSENT) if isinstance(value, dict) else _ABSENT


def text_field(value):
    return isinstance(value, str) and len(value.strip()) > 0


def _finite(value):
    try:
        return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
    except OverflowError:  # JavaScript parses such integers as Infinity.
        return False


def _integer(value):
    """Number.isInteger: JSON 3.0 is the integer 3 in JavaScript."""
    return _finite(value) and float(value).is_integer()


def _safe_integer(value) -> TypeGuard[int | float]:
    return _integer(value) and abs(value) <= 2 ** 53 - 1


def _present(value):
    """JavaScript's value != null for a field read from JSON."""
    return value is not _ABSENT and value is not None


def valid_prompt(prompt):
    content = _get(prompt, "content")
    structured = isinstance(content, (dict, list)) and len(content) > 0
    return text_field(_get(prompt, "label")) and (text_field(content) or structured)


def validate_batch(pairs):
    if not isinstance(pairs, list) or not pairs:
        raise CheckError("A batch needs one row per item.")
    ids = set()
    for pair in pairs:
        key = _get(pair, "id")
        if not text_field(key) or key in ids or _get(pair, "outcome") not in ("kept", "lost", "pending"):
            raise CheckError("Each row needs a unique ID and a kept, lost, or pending outcome.")
        ids.add(key)
        first = pair.get("first_pass_kept", _ABSENT)
        if _present(first) and (not isinstance(first, bool) or (first and pair["outcome"] != "kept")):
            raise CheckError("first_pass_kept must be a boolean, and true requires a kept outcome.")
        cost = pair.get("cost_usd", _ABSENT)
        if _present(cost) and not (_finite(cost) and cost >= 0):
            raise CheckError("Row costs must be nonnegative USD amounts.")
        duration = pair.get("duration_seconds", _ABSENT)
        if _present(duration) and not (_finite(duration) and duration >= 0):
            raise CheckError("Row durations must be nonnegative numbers of seconds.")
        attempts = pair.get("attempts", _ABSENT)
        if not isinstance(attempts, list) or not attempts:
            raise CheckError("List each row’s stage attempts in order.")
        for attempt in attempts:
            if not text_field(_get(attempt, "stage")) or not text_field(_get(attempt, "verdict")):
                raise CheckError("Each attempt needs a stage and verdict.")
            cost = attempt.get("cost_usd", _ABSENT)
            if _present(cost) and not (_finite(cost) and cost >= 0):
                raise CheckError("Attempt costs must be nonnegative USD amounts.")
            duration = attempt.get("duration_seconds", _ABSENT)
            if _present(duration) and not (_finite(duration) and duration >= 0):
                raise CheckError("Attempt durations must be nonnegative numbers of seconds.")


def validate_unit(data):
    for key in ("unit", "unit_plural"):
        value = _get(data, key)
        if value is not _ABSENT and not text_field(value):
            raise CheckError(f"{key} must be text.")


def _target(entry):
    return entry if isinstance(entry, str) else _get(entry, "to")


def _validate_graph(run):
    ids = set()
    stages = run.get("stages", _ABSENT)
    if stages is _ABSENT:
        for event in run["events"]:
            if text_field(_get(event, "stage")):
                ids.add(event["stage"])
        return ids
    if not isinstance(stages, list) or not stages:
        raise CheckError("Declare at least one stage.")
    for stage in stages:
        key = _get(stage, "id")
        if not text_field(key) or key in ids:
            raise CheckError("Each stage needs a unique text id.")
        for field in ("label", "group", "description"):
            value = stage.get(field, _ABSENT)
            if value is not _ABSENT and not text_field(value):
                raise CheckError(f"Stage {key} {field} must be text.")
        ids.add(key)

    def hashable(value):
        return value if isinstance(value, str) else None

    for stage in stages:
        compare = stage.get("compare", _ABSENT)
        if compare is not _ABSENT and not (hashable(_get(compare, "report")) in ids and hashable(_get(compare, "prompt")) in ids):
            raise CheckError("Stage comparisons need declared report and prompt stages.")
        following = stage.get("next", _ABSENT)
        if following is not _ABSENT and not (isinstance(following, list) and all(
                hashable(_target(entry)) in ids
                and (_get(entry, "label") is _ABSENT or text_field(entry["label"]))
                and (isinstance(entry, str) or _get(entry, "loop") is _ABSENT or isinstance(entry["loop"], bool))
                and (isinstance(entry, str) or _get(entry, "optional") is _ABSENT or isinstance(entry["optional"], bool))
                for entry in following)):
            raise CheckError(f'Stage {stage["id"]} must list declared stage IDs in next, each as an ID or {{"to": ID, "loop": true}}.')
        if isinstance(following, list) and any(not isinstance(entry, str) and _get(entry, "description") is not _ABSENT
                                            and not text_field(entry["description"]) for entry in following):
            raise CheckError(f'Stage {stage["id"]} connection descriptions must be text.')
    return ids


def _ipv4(labels):
    """True when these labels are an IPv4 address to new URL, which also reads hex, octal, and fewer than four parts."""
    numbers = []
    for label in labels:
        if re.fullmatch(r"0x[0-9a-f]*", label):
            numbers.append(int(label[2:] or "0", 16))
        elif re.fullmatch(r"0[0-7]*", label):
            numbers.append(int(label, 8))
        elif re.fullmatch(r"[1-9][0-9]*", label):
            numbers.append(int(label))
        else:
            return False
    return (len(numbers) <= 4 and all(number <= 255 for number in numbers[:-1])
            and numbers[-1] < 256 ** (5 - len(numbers)))


def _web_authority(authority):
    """True when new URL accepts the host and port of an http or https address. International
    names are normalized, but not held to every rule of the browser's Unicode tables."""
    match = re.fullmatch(r"(\[[^\]]*\]|[^:]*)(?::([0-9]*))?", authority.rpartition("@")[2])
    if not match:
        return False
    host, port = match.groups()
    try:
        if int(port or 0) > 65535:
            return False
        if host.startswith("[") and host.endswith("]"):
            return "%" not in host and bool(ipaddress.IPv6Address(host[1:-1]))
        host = unicodedata.normalize("NFKC", unquote(host)).lower()
        if not host or re.search(r"[\x00-\x20#%/:<>?@\[\\\]^|\x7f-\x9f\ud800-\udfff�]", host):
            return False
        labels = host.removesuffix(".").split(".")
        # A name whose last label is a number must be an IPv4 address.
        return not re.fullmatch(r"[0-9]+|0x[0-9a-f]*", labels[-1]) or _ipv4(labels)
    except ValueError:
        return False


def evidence_url(link):
    """True when the link has a label and a URL that resolves to an http or https address."""
    if not text_field(_get(link, "label")) or not text_field(_get(link, "url")):
        return False
    # new URL drops surrounding spaces and control characters, and tabs and newlines anywhere.
    url = re.sub(r"[\t\n\r]", "", link["url"].strip("".join(map(chr, range(0x21)))))
    scheme = re.match(r"([A-Za-z][A-Za-z0-9+.-]*):", url)
    name, rest = (scheme.group(1).lower(), url[scheme.end():]) if scheme else ("http", url)
    if name not in ("http", "https"):
        return False
    if name == "http" and not re.match(r"[/\\]{2}", rest):
        return True  # A relative address, such as "page" or "http:page", resolves against the reader's own web origin.
    return _web_authority(re.split(r"[/\\?#]", rest.lstrip("/\\"), maxsplit=1)[0])


def valid_case(row):
    record, message = _get(row, "record"), _get(row, "message")
    return (text_field(_get(row, "id")) and (record is _ABSENT or text_field(record))
            and (message is _ABSENT or (text_field(record) and _safe_integer(message) and message > 0)))


def _validate_revision_review(review):
    for side in ("before", "after"):
        draft = _get(review, side)
        messages = _get(draft, "messages")
        if (not text_field(_get(draft, "label")) or not isinstance(messages, list)
                or not all(isinstance(message, str) for message in messages)):
            raise CheckError("Each revision needs a label and an array of message texts.")
    if "previous_feedback" in review and not text_field(review["previous_feedback"]):
        raise CheckError("Previous feedback must be nonempty text.")
    if not isinstance(review.get("findings"), list):
        raise CheckError("List the findings for the current revision.")
    for finding in review["findings"]:
        if not text_field(_get(finding, "text")) or ("category" in finding and not text_field(finding["category"])):
            raise CheckError("Each finding needs text and an optional category name.")
        for side in ("before", "after"):
            if side not in finding:
                continue
            message, quote = _get(finding[side], "message"), _get(finding[side], "quote")
            if (message is _ABSENT and quote is _ABSENT
                    or message is not _ABSENT and not (_safe_integer(message) and message > 0)
                    or quote is not _ABSENT and not text_field(quote)):
                raise CheckError("A revision citation needs a positive message number or a nonempty quote.")


def _validate_review(event):
    if "revision_review" in event:
        _validate_revision_review(event["revision_review"])
    rewrite, evaluation = event.get("rewrite", _ABSENT), event.get("evaluation", _ABSENT)
    evidence, attempt = event.get("evidence", _ABSENT), event.get("attempt", _ABSENT)
    if rewrite is not _ABSENT and not (text_field(_get(rewrite, "before")) and text_field(_get(rewrite, "after"))):
        raise CheckError("A rewrite needs before and after prompt text.")
    if attempt is not _ABSENT and not text_field(attempt):
        raise CheckError("Attempt must be a nonempty ID.")
    if evidence is not _ABSENT and not (isinstance(evidence, list) and all(valid_case(row) for row in evidence)):
        raise CheckError("Evidence needs trajectory IDs and optional reader locations.")
    if evaluation is _ABSENT:
        return
    for side in ("before", "after"):
        rows = _get(evaluation, side)
        if (not isinstance(rows, list) or not all(valid_case(row) and text_field(_get(row, "label"))
                                                  and isinstance(_get(row, "flagged"), bool) for row in rows)
                or len({row["id"] for row in rows}) != len(rows)):
            raise CheckError("Each evaluation needs unique labeled cases with a boolean flagged verdict.")


def validate_run(run):
    """Raise CheckError with the Oversight page's message when it would refuse this run, batch, or comparison."""
    if isinstance(run, dict):
        validate_unit(run)
    if _get(run, "batches") is not _ABSENT:
        batches = run["batches"]
        if (not text_field(run.get("name")) or not isinstance(batches, list) or not batches
                or "batch" in run or "events" in run):
            raise CheckError("A comparison needs a name and a nonempty batches array.")
        for item in batches:
            if not text_field(_get(item, "name")):
                raise CheckError("Each batch needs a name.")
            validate_batch(item.get("batch", _ABSENT))
        return
    if _get(run, "batch") is not _ABSENT:
        validate_batch(run["batch"])
        if text_field(run.get("name")) and "events" not in run:
            return
    events = _get(run, "events")
    if not text_field(_get(run, "name")) or not isinstance(events, list) or not events:
        raise CheckError("Provide a run name and a nonempty events array.")
    positive = run.get("positive_label", _ABSENT)
    if positive is not _ABSENT and not text_field(positive):
        raise CheckError("positive_label must be text.")
    budget = run.get("budget_usd", _ABSENT)
    if budget is not _ABSENT and not (_finite(budget) and budget > 0):
        raise CheckError("budget_usd must be a positive USD amount.")
    known = _validate_graph(run)
    failures: dict[str, set] = {}
    for index, event in enumerate(events):
        stage = _get(event, "stage")
        if (not isinstance(stage, str) or stage not in known or not text_field(event.get("iteration"))
                or not text_field(event.get("summary")) or event.get("status") not in ("passed", "failed", "skipped", "recorded")):
            raise CheckError(f"Event {index + 1} needs a stage from the run’s stages, an iteration, a summary, "
                             "and a status (passed, failed, skipped, or recorded).")
        links = event.get("links", _ABSENT)
        if links is not _ABSENT and not (isinstance(links, list) and all(evidence_url(link) for link in links)):
            raise CheckError(f"Event {index + 1} evidence links need a label and a web URL.")
        cost = event.get("cost_usd", _ABSENT)
        if cost is not _ABSENT and not (_finite(cost) and cost >= 0):
            raise CheckError(f"Event {index + 1} cost_usd must be a nonnegative USD amount.")
        _validate_review(event)
        attempts = failures.setdefault(event["iteration"], set())
        retry_of, attempt = event.get("retry_of", _ABSENT), event.get("attempt")
        if retry_of is not _ABSENT and (not attempt or not isinstance(retry_of, str) or retry_of not in attempts):
            raise CheckError("A retry needs an attempt ID and an earlier failed attempt in its round.")
        if event["status"] == "failed" and attempt:
            attempts.add(attempt)
        prompts = event.get("prompts", _ABSENT)
        if prompts is not _ABSENT and not (isinstance(prompts, list) and all(valid_prompt(p) for p in prompts)):
            raise CheckError(f"Event {index + 1} prompts need a label and text or structured content.")
    if "replay" in run:
        _validate_replay(run, known)


CARRIED = ("data", "prompt", "model", "score")
STATUSES = ("passed", "failed", "skipped", "recorded")


def _optional_text(item, keys):
    return all(key not in item or text_field(item[key]) for key in keys)


def _one_of(value, choices):
    return isinstance(value, str) and value in choices


def _validate_replay(run, known):
    """Mirror validateReplay in run-format.mjs: steps on the run's own stages, with optional times, spans and series."""
    replay = run["replay"]
    steps = _get(replay, "steps")
    if not isinstance(replay, dict) or not isinstance(steps, list) or not steps:
        raise CheckError("A replay needs a nonempty steps array.")
    stages = run.get("stages", [])
    connections = {(stage["id"], _target(entry)) for stage in stages
                   for entry in stage.get("next", []) if isinstance(_target(entry), str)}

    def declared(key):
        return isinstance(key, str) and key in known

    timed, last = 0, -math.inf
    for index, step in enumerate(steps):
        name = f"Replay step {index + 1}"
        if not isinstance(step, dict) or not text_field(step.get("label")) or not _optional_text(step, ("detail", "iteration")):
            raise CheckError(f"{name} needs a label, and its detail and iteration must be text.")
        transfers, marks = step.get("transfers", []), step.get("marks", [])
        if not isinstance(transfers, list) or not isinstance(marks, list) or not transfers and not marks:
            raise CheckError(f"{name} needs a transfer or a mark.")
        for transfer in transfers:
            if (not isinstance(transfer, dict) or not declared(transfer.get("source")) or ("target" in transfer and not (
                    declared(transfer["target"]) and (transfer["source"], transfer["target"]) in connections))):
                raise CheckError(f"{name} has a transfer that does not start at a declared stage or follow a declared connection.")
            count = transfer.get("count")
            if (not _safe_integer(count) or count < 0 or not _optional_text(transfer, ("lane", "unit", "detail"))
                    or ("carries" in transfer and not _one_of(transfer["carries"], CARRIED))):
                raise CheckError(f"{name} transfers need a nonnegative whole count, text for lane, unit, and detail, "
                                 "and carries of data, prompt, model, or score.")
        for mark in marks:
            if (not isinstance(mark, dict) or not declared(mark.get("stage")) or not text_field(mark.get("text"))
                    or not _optional_text(mark, ("lane", "detail"))
                    or ("highlight" in mark and not isinstance(mark["highlight"], bool))):
                raise CheckError(f"{name} marks need a declared stage, text, and a true or false highlight.")
        if "links" in step and not (isinstance(step["links"], list) and all(evidence_url(link) for link in step["links"])):
            raise CheckError(f"{name} links need a label and a web URL.")
        if "resources" in step and not (isinstance(step["resources"], list) and all(text_field(key) for key in step["resources"])):
            raise CheckError(f"{name} resources must be a list of resource IDs.")
        if "at" in step:
            if not _finite(step["at"]) or step["at"] < last:
                raise CheckError(f"{name} at must be a number no earlier than the step before it.")
            last = step["at"]
            timed += 1
    if timed and timed != len(steps):
        raise CheckError("Give every replay step an at time, or none.")
    if "time" in replay and not (isinstance(replay["time"], dict) and _optional_text(replay["time"], ("label", "unit"))):
        raise CheckError("A replay’s time needs text for its label and unit.")
    if "notes" in replay and not (isinstance(replay["notes"], list) and all(text_field(note) for note in replay["notes"])):
        raise CheckError("A replay’s notes must be a list of text.")
    for key in ("spans", "series"):
        if key in replay and not isinstance(replay[key], list):
            raise CheckError(f"A replay’s {key} must be an array.")
    spans, series = replay.get("spans", []), replay.get("series", [])
    if (spans or series) and not timed:
        raise CheckError("A replay with spans or series needs an at time on every step.")
    for index, span in enumerate(spans):
        if (not isinstance(span, dict) or not declared(span.get("stage")) or not text_field(span.get("label"))
                or not _finite(span.get("start")) or not _finite(span.get("end")) or span["end"] < span["start"]
                or ("waited_from" in span and not (_finite(span["waited_from"]) and span["waited_from"] <= span["start"]))
                or ("status" in span and not _one_of(span["status"], STATUSES)) or not _optional_text(span, ("detail",))):
            raise CheckError(f"Replay span {index + 1} needs a declared stage, a label, and a start no later than its end. "
                             "Its waited_from must be no later than its start, its status one an event can have, and its detail text.")
    for index, item in enumerate(series):
        points = _get(item, "points")
        ordered = isinstance(item, dict) and isinstance(points, list) and len(points) > 0
        previous = -math.inf
        for point in points if ordered else []:
            if not (isinstance(point, dict) and _finite(point.get("at")) and _finite(point.get("value"))
                    and point["at"] >= previous and _optional_text(point, ("label",))):
                ordered = False
                break
            previous = point["at"]
        if (not ordered or not text_field(item.get("label")) or not _optional_text(item, ("unit", "limit_label"))
                or ("limit" in item and not _finite(item["limit"])) or ("best" in item and not _one_of(item["best"], ("higher", "lower")))):
            raise CheckError(f"Replay series {index + 1} needs a label and points in time order, each with an at and a value. "
                             "Its limit must be a number and its best higher or lower.")


LAYER_LIMITS = {"bytes": 5 * 1024 * 1024, "layers": 100, "findings": 2000, "id": 500, "name": 200, "text": 20000}


def _js_length(value):
    """String length in UTF-16 code units, as JavaScript counts it. A lone surrogate is one unit."""
    return len(value.encode("utf-16-le", "surrogatepass")) // 2


def _layer_name(value):
    return isinstance(value, str) and bool(value.strip()) and _js_length(value) <= LAYER_LIMITS["name"]


def _review_definitions(fields):
    if not isinstance(fields, list):
        raise CheckError("Expected a review_fields array.")
    ids, choices = set(), {}
    for field in fields:
        options = _get(field, "options")
        if (not _layer_name(_get(field, "id")) or field["id"] in ids or not _layer_name(_get(field, "label"))
                or not isinstance(options, list) or not options or not all(_layer_name(o) for o in options)
                or len(set(options)) != len(options)):
            raise CheckError("Review fields need unique IDs, labels and distinct nonempty options.")
        ids.add(field["id"])
        choices[field["id"]] = set(options)
    return choices


def _review_values(values, choices):
    if not isinstance(values, dict) or not all(
            isinstance(value, str) and value in choices.get(key, ()) for key, value in values.items()):
        raise CheckError("Finding values must match the declared review field IDs and options.")


def _reviewer_values(reviews, choices):
    if not isinstance(reviews, dict):
        raise CheckError("Expected reviewer names mapped to field values.")
    for name, values in reviews.items():
        if not name.strip() or _js_length(name) > LAYER_LIMITS["name"]:
            raise CheckError("Invalid reviewer name.")
        _review_values(values, choices)


def validate_layers(bundle, revision, records):
    """Raise CheckError with the reader's message when it would refuse these layers for this dataset.
    records maps each Loupe record ID to its message count."""
    if (_get(bundle, "format") != "loupe-annotation-layers" or _get(bundle, "version") != 1
            or isinstance(bundle["version"], bool) or bundle.get("revision") != revision
            or not isinstance(bundle.get("layers"), list)):
        raise CheckError("Expected annotation layers version 1 for this dataset revision.")
    if len(bundle["layers"]) > LAYER_LIMITS["layers"]:
        raise CheckError(f"Annotation layers exceed the limit of {LAYER_LIMITS['layers']}.")

    def required(value, limit=LAYER_LIMITS["text"]):
        return isinstance(value, str) and len(value.strip()) > 0 and _js_length(value) <= limit

    ids, total = set(), 0
    for layer in bundle["layers"]:
        if (not required(_get(layer, "id"), LAYER_LIMITS["id"]) or not required(layer.get("name"), LAYER_LIMITS["name"])
                or layer["id"] in ids or not isinstance(layer.get("annotations"), list)):
            raise CheckError("Layers need unique IDs (up to 500 characters), names (up to 200 characters), and annotation arrays.")
        total += len(layer["annotations"])
        if total > LAYER_LIMITS["findings"]:
            raise CheckError(f"Annotation findings exceed the total limit of {LAYER_LIMITS['findings']}.")
        ids.add(layer["id"])
        choices = {} if "review_fields" not in layer else _review_definitions(layer["review_fields"])
        findings = set()
        for item in layer["annotations"]:
            trajectory = _get(item, "trajectory_id")
            count = records.get(trajectory) if isinstance(trajectory, str) else None
            ranged, quoted = _get(item, "range") is not _ABSENT, _get(item, "quote") is not _ABSENT
            evidence = _get(item, "evidence")
            bare = quoted and evidence in (_ABSENT, "")
            span = _get(item, "range")
            if (not required(_get(item, "id"), LAYER_LIMITS["id"]) or item["id"] in findings or count is None
                    or (ranged and quoted)
                    or (ranged and not (_integer(_get(span, "start")) and _integer(_get(span, "end"))
                                        and 0 <= span["start"] <= span["end"] < count))
                    or (quoted and not required(item["quote"])) or (not bare and not required(evidence))
                    or not all(required(item.get(key)) for key in ("explanation", "source"))
                    or ("status" in item and item["status"] not in ("pending", "accepted", "challenged"))):
                raise CheckError(f"Invalid finding in {layer['name']}: check unique IDs, trajectory IDs, message ranges "
                                 "or quotes, explanation, source, evidence, and status.")
            findings.add(item["id"])
            if "supplied_values" in item:
                _review_values(item["supplied_values"], choices)
            if "reviewer_values" in item:
                _reviewer_values(item["reviewer_values"], choices)


def _judge_warnings(records):
    """Judge entries Loupe leaves out without saying so, one line per kind of problem."""
    from loupe_core.formats.record_builder import JUDGES_LIMIT, JUDGE_NAME_CHARS, SAMPLES_LIMIT, judge_summary, sample_entries, sample_score

    problems: dict[str, list] = {}

    def note(kind, source_id):
        problems.setdefault(kind, []).append(source_id)

    def check_samples(judge, source):
        """Sampled scores Loupe cannot read. A sample marked `"valid": false` is left out on purpose, so it is fine."""
        if not isinstance(judge, dict) or "samples" not in judge and "sampled_scores" not in judge:
            return
        samples = sample_entries(judge)
        if not isinstance(samples, list) or not samples:
            note("a judge samples or sampled_scores field that is not a nonempty list", source)
            return
        if "samples" not in judge:
            for key in ("sampled_valid", "sampled_cut_off"):
                flags = judge.get(key)
                if key in judge and not (isinstance(flags, list) and len(flags) == len(samples)
                                         and all(isinstance(flag, bool) for flag in flags)):
                    note(f"a {key} field that is not a list of true or false, one per sampled score", source)
        if len(samples) > SAMPLES_LIMIT:
            note(f"samples past the {SAMPLES_LIMIT}th in one assessment", source)
        for sample in samples:
            if isinstance(sample, dict) and "valid" in sample and not isinstance(sample["valid"], bool):
                note('a judge sample whose "valid" is not true or false', source)
            elif sample_score(sample) is None and not (isinstance(sample, dict) and sample.get("valid") is False):
                note('a judge sample with no finite numeric score that is not marked "valid": false', source)

    for record in records.values():
        trajectory, source = record["trajectory"], record["summary"]["source_id"]
        own = trajectory.get("judge")
        if (isinstance(own, dict) and any(key in own for key in ("score", "verdict", "samples", "sampled_scores"))
                and judge_summary(own) is None):
            note("a judge with no verdict, finite numeric score, or samples", source)
        check_samples(own, source)
        judges = trajectory.get("judges")
        if judges is None:
            continue
        if not isinstance(judges, dict):
            note("a judges field that is not an object of named assessments", source)
            continue
        if len(judges) > JUDGES_LIMIT:
            note(f"more than {JUDGES_LIMIT} judges", source)
        for name, judge in judges.items():
            if not name.strip() or len(name) > JUDGE_NAME_CHARS:
                note(f"a judge name that is blank or longer than {JUDGE_NAME_CHARS} characters", source)
            elif judge_summary(judge) is None:
                note("a judges entry with no verdict, finite numeric score, or samples", source)
            else:
                check_samples(judge, source)
    warnings = []
    for kind, sources in problems.items():
        shown = ", ".join(map(repr, sources[:3])) + (f" and {len(sources) - 3} more" if len(sources) > 3 else "")
        warnings.append(f"{len(sources)} record(s) have {kind}, which Loupe ignores: {shown}")
    return warnings


def _plural(count, noun, nouns=None):
    return f"{count} {noun}" if count == 1 else f"{count} {nouns or noun + 's'}"


def _row_nouns(run, noun):
    """What a batch row counts: the run's own unit and unit_plural, or the given noun. Without unit_plural
    the unit takes an s, as on the Oversight page."""
    unit, units = run.get("unit"), run.get("unit_plural")
    if not text_field(unit):
        return noun, None
    return unit, units if text_field(units) else None


def _run_summary(run):
    if "batches" in run:
        rows = sum(len(item["batch"]) for item in run["batches"])
        return (f'Batch comparison "{run["name"]}": {_plural(len(run["batches"]), "batch", "batches")}, '
                f'{_plural(rows, *_row_nouns(run, "row"))}')
    parts = []
    if "batch" in run:
        parts.append(_plural(len(run["batch"]), *_row_nouns(run, "batch row")))
    if "events" in run:
        iterations = len({event["iteration"] for event in run["events"]})
        parts.append(f'{_plural(len(run["events"]), "event")} in {_plural(iterations, "iteration")}')
    return f'Oversight run "{run["name"]}": {", ".join(parts)}'


def _load_dataset(path):
    from loupe_core.formats.dataset_loaders import load_conversations
    from loupe_core.formats.record_builder import record_payload

    try:
        records, meta = load_conversations(path)
    except ImportError as error:
        raise CheckError(f"Reading this dataset needs Loupe's Python dependencies ({error}). "
                         "Run check with the Python environment from the quick start.") from None
    _require_browser_json(meta, "The dataset's metadata")
    for record in records.values():
        _require_browser_json(record_payload(record), f"Record {record['summary']['source_id']!r}")
    return records, meta


def _require_browser_json(body, name):
    """Refuse a response body that the server would send to the browser with NaN or Infinity in it."""
    try:
        require_finite(body, name)
    except ValueError as error:
        raise CheckError(str(error)) from None


def check_dataset(path):
    records, meta = _load_dataset(path)
    judged = sum(1 for record in records.values() if record["summary"].get("judge") or record["summary"].get("judges"))
    summary = f'Dataset "{meta.get("title") or path.name}": {_plural(len(records), "record")}'
    if judged:
        summary += f", {judged} with judge assessments"
    return summary, _judge_warnings(records)


def check_layers(path, bundle, dataset):
    if dataset is None:
        raise CheckError("Annotation layers belong to one dataset. Pass that dataset with --dataset.")
    if path.stat().st_size > LAYER_LIMITS["bytes"]:
        raise CheckError("Annotation layers must be 5 MB or smaller.")
    records, meta = _load_dataset(dataset)
    validate_layers(bundle, meta["revision"], {key: record["summary"]["message_count"] for key, record in records.items()})
    findings = sum(len(layer["annotations"]) for layer in bundle["layers"])
    return f"Annotation layers: {_plural(len(bundle['layers']), 'layer')}, {_plural(findings, 'finding')}, for {dataset.name}", []


def _browser_json(path):
    """The file's JSON, refused as the server refuses it when it holds NaN or Infinity, which JSON.parse rejects."""
    try:
        return parse_json(path.read_bytes())
    except NonFiniteJSON as error:
        raise CheckError(str(error)) from None


def _with_seed_sources(run, paths):
    """The GEPA run, then each run it was seeded from that is among paths, as the page would open them together."""
    from loupe_core.runs.export_gepa import read_run

    runs = [run]
    if run["seededFrom"] is None:
        return runs
    by_id: dict[str, dict] = {}
    for path in paths:
        path = Path(path).expanduser()
        path = path / "run.json" if path.is_dir() else path
        if path.suffix.lower() != ".json":
            continue
        try:
            other = read_run(path)
        except (OSError, ValueError, KeyError, TypeError):
            continue  # Not a GEPA run, or one that fails its own check.
        by_id.setdefault(other["id"], other)
    by_id.pop(run["id"], None)
    while runs[-1]["seededFrom"] is not None:
        source = by_id.pop(str(runs[-1]["seededFrom"]["run"]), None)
        if source is None:
            break
        runs.append(source)
    return runs


def _is_work_index(data):
    """Whether the JSON is an Oversight work index: a list of work items, each with an ID, a title and annotations.
    A row that the conversation reader recognizes, such as a prompt and response pair or a matched pair of
    trajectories, belongs to a dataset."""
    from loupe_core.formats.conversations import hf_conversation, is_stride
    from loupe_core.formats.trajectory_pairs import pair_row

    def conversation(item):
        try:
            return is_stride(item) or hf_conversation(item) is not None or pair_row(item) is not None
        except ValueError:
            return True  # A malformed pair row; the dataset check says what is wrong with it.
    return isinstance(data, list) and bool(data) and all(
        isinstance(item, dict) and isinstance(item.get("id"), str) and isinstance(item.get("title"), str)
        and isinstance(item.get("annotations"), list) and "messages" not in item and not conversation(item)
        for item in data)


def _truthy(value):
    """Whether JavaScript treats a field read from JSON as true, as it does an empty array or object."""
    return value is not _ABSENT and value not in (None, False, 0, "")


def _validate_outcome(item):
    """Mirror itemProblem in overview.mjs."""
    date, outcome = _get(item, "date"), _get(item, "outcome")
    if date is not _ABSENT and not isinstance(date, str):
        raise CheckError(f"Invalid date in {item['title']}")
    if outcome is _ABSENT:
        return
    summary, metric = _get(outcome, "summary"), _get(outcome, "metric")
    label, baseline, better = _get(metric, "label"), _get(metric, "baseline"), _get(metric, "better")
    if (_get(outcome, "status") not in ("worked", "failed", "inconclusive")
            or (summary is not _ABSENT and not isinstance(summary, str))
            or (metric is not _ABSENT and not (
                isinstance(label, str) and label and _finite(_get(metric, "value"))
                and (baseline is _ABSENT or _finite(baseline))
                and (better is _ABSENT or better in ("higher", "lower"))))):
        raise CheckError(f"Invalid outcome in {item['title']}")


def validate_work(items, stages):
    """Raise CheckError when the overview would leave out one of these work items, or one of their annotations, on a
    diagram of these stages. The overview still shows the rest, but a file with an entry left out needs fixing."""
    places = [[stage["id"]] for stage in stages]
    places += [[stage["id"], edge["to"]] for stage in stages for edge in stage.get("next", [])]
    ids = set()
    for item in items:
        if not item["id"] or item["id"] in ids or not item["title"]:
            raise CheckError("Each work item needs a unique ID, title, and annotations.")
        _validate_outcome(item)
        ids.add(item["id"])
        for note in item["annotations"]:
            stage, to = _get(note, "stage"), _get(note, "to")
            if (([stage, to] if _truthy(to) else [stage]) not in places
                    or _get(note, "role") not in ("problem", "changed", "used", "measured")
                    or not _truthy(_get(note, "summary"))):
                raise CheckError(f"Invalid annotation in {item['title']}")


def check_work_index(path, items):
    """Check the work items and read each one's count_source and run as the overview would, and refuse the index
    when one fails."""
    from loupe_core.runs.overview_counts import REFERENCE, resolve_counts
    validate_work(items, json.loads(REFERENCE.read_bytes())["stages"])
    resolved = resolve_counts(json.loads(json.dumps(items)), path.parent)
    problems = [f'{item["id"]}: {item[field]}' for item in resolved for field in ("count_error", "run_error") if field in item]
    if problems:
        raise CheckError(" ".join(problems))
    _require_browser_json(resolved, "The work index")
    replays = sum("recorded_flow" in item for item in resolved)
    return f'Work index: {_plural(len(items), "work item")}, {replays} with recorded counts', []


def check_path(path, dataset=None, paths=()):
    """What Loupe would open at path, as (summary, warnings). Raises CheckError when Loupe would refuse it.
    paths lists the files being checked together, where a GEPA run's source run may be."""
    path = Path(path).expanduser()
    if path.is_dir():
        if not (path / "run.json").is_file():
            raise CheckError("A folder must contain run.json. To check dataset files, name them.")
        path = path / "run.json"
    if not path.is_file():
        raise CheckError("No such file.")
    data = None
    if path.suffix.lower() == ".json":
        try:
            data = json.loads(path.read_bytes())
        except (UnicodeDecodeError, json.JSONDecodeError):
            data = None  # Perhaps JSON Lines with a .json name; the dataset reader decides.
    if _is_work_index(data):
        return check_work_index(path, data)
    if not isinstance(data, dict):
        return check_dataset(path)
    if data.get("format") == "loupe-annotation-layers":
        return check_layers(path, _browser_json(path), dataset)
    from loupe_core.runs.linked_run import FORMAT
    if data.get("format") == FORMAT:
        from loupe_core.runs.linked_run import local_linked_page
        validate_run(data)
        try:
            local_linked_page(data, path.parent, "http://127.0.0.1")
        except (KeyError, TypeError) as error:
            raise CheckError(f"Malformed experiment folder ({type(error).__name__}: {error}).") from None
        return f'Experiment folder "{data["name"]}": {_plural(len(data["resources"]), "resource")}', []
    if any(key in data for key in ("batch", "batches", "events")):
        try:
            validate_run(_browser_json(path))
        except CheckError:
            # A dataset object may carry any of these as metadata beside its rows or conversation.
            from loupe_core.formats.dataset_loaders import is_dataset_object
            if not is_dataset_object(data):
                raise
            return check_dataset(path)
        return _run_summary(data), []
    if any(key in data for key in ("candidates", "gepa_result", "val_aggregate_scores")):
        from loupe_core.runs.export_gepa import build_page, read_run
        try:
            run = read_run(path)
            build_page(_with_seed_sources(run, paths), run["title"])
        except (OSError, ValueError, KeyError, TypeError):
            # These too may be a dataset object's metadata.
            from loupe_core.formats.dataset_loaders import is_dataset_object
            if not is_dataset_object(data):
                raise
            return check_dataset(path)
        # The overview can replay a GEPA run. Say what this file leaves out that the replay needs.
        from loupe_core.runs.gepa_replay import ReplayError, gaps, rehearse
        blocking, notes = gaps(run)
        if not blocking:
            # The gaps above are read off the run's facts. Building the replay finds what only its frames show.
            try:
                rehearse(run)
            except ReplayError as error:
                blocking = [str(error)]
        steps = run["replay"]["steps"]
        summary = f'GEPA run "{run["title"]}": {_plural(len(run["cands"]), "candidate")}'
        if steps is not None:
            summary += f', {_plural(len(steps), "step")}'
        return summary, [f"The overview cannot replay this run. {gap}" for gap in blocking] + notes
    return check_dataset(path)


def configure(parser):
    parser.add_argument("paths", metavar="PATH", nargs="+", type=Path,
                        help="An Oversight run or batch, GEPA run, experiment folder, dataset file, or annotation layers")
    parser.add_argument("--dataset", type=Path, metavar="FILE",
                        help="The dataset that annotation layers belong to")


def _say(line):
    """Print a line that may quote names from the file. A lone surrogate in one cannot be encoded, so print it escaped."""
    print(line.encode("utf-8", "backslashreplace").decode("utf-8"))


def run(args):
    """Print one line per path, and any warnings under it. Returns 1 when Loupe would refuse a path."""
    failed = False
    for path in args.paths:
        try:
            summary, warnings = check_path(path, args.dataset, args.paths)
        except (OSError, ValueError, KeyError, TypeError) as error:
            failed = True
            _say(f"FAIL {path}: {error}")
            continue
        _say(f"OK   {path}: {summary}")
        for warning in warnings:
            _say(f"     warning: {warning}")
    return 1 if failed else 0
