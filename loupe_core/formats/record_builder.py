"""Building Loupe's records from conversations: the summary the reader lists, the text search reads, and the payload the reader shows."""
import json
import math
import re
import sys
from typing import cast

from loupe_core.formats.content_blocks import display_messages, tool_results


def content_text(content):
    return content if isinstance(content, str) else json.dumps(content, ensure_ascii=False)


def js_number(value):
    """Number::toString from ECMAScript: shortest round-trip digits, decimal
    notation for 1e-7 <= |x| < 1e21, exponent notation otherwise."""
    from decimal import Decimal

    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int) and abs(value) < 2 ** 53:
        return str(value)
    try:
        value = float(value)
    except OverflowError:  # JavaScript parses such integers as Infinity.
        return "null"
    if value != value or value in (float("inf"), float("-inf")):
        return "null"
    if value == 0:
        return "0"
    sign = "-" if value < 0 else ""
    parts = Decimal(repr(abs(value))).as_tuple()
    digits, exponent = parts.digits, cast(int, parts.exponent)  # The value is finite here, so the exponent is a number.
    text = "".join(map(str, digits)).rstrip("0")
    exponent += len(digits) - len(text)
    k, n = len(text), len(text) + exponent
    if k <= n <= 21:
        body = text + "0" * (n - k)
    elif 0 < n <= 21:
        body = text[:n] + "." + text[n:]
    elif -6 < n <= 0:
        body = "0." + "0" * (-n) + text
    else:
        mantissa = text[0] + ("." + text[1:] if k > 1 else "")
        body = mantissa + "e" + ("+" if n - 1 >= 0 else "-") + str(abs(n - 1))
    return sign + body


ARRAY_INDEX = re.compile(r"(0|[1-9][0-9]*)\Z")


def _js_key_order(keys):
    """JavaScript lists canonical array-index keys first, ascending, then the rest in insertion order."""
    def index_key(key):
        # Canonical ASCII decimal only, at most ten digits (the largest index is
        # 4294967294), so Unicode digits and very long digit strings never reach int().
        return len(key) <= 10 and ARRAY_INDEX.fullmatch(key) is not None and int(key) < 2 ** 32 - 1
    indexed = sorted((key for key in keys if index_key(key)), key=int)
    return indexed + [key for key in keys if not index_key(key)]


def js_stringify(value, depth=0):
    """JSON.stringify(value, null, 2), including number and key-order rules."""
    pad, inner = "  " * depth, "  " * (depth + 1)
    if value is None:
        return "null"
    if isinstance(value, (bool, int, float)):
        return js_number(value)
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, dict):
        if not value:
            return "{}"
        items = [inner + json.dumps(str(key), ensure_ascii=False) + ": " + js_stringify(value[key], depth + 1)
                 for key in _js_key_order([str(key) for key in value])]
        return "{\n" + ",\n".join(items) + "\n" + pad + "}"
    if isinstance(value, (list, tuple)):
        if not value:
            return "[]"
        return "[\n" + ",\n".join(inner + js_stringify(item, depth + 1) for item in value) + "\n" + pad + "]"
    return json.dumps(str(value), ensure_ascii=False)


def _reject_constant(name):
    raise ValueError(f"JSON.parse rejects {name}")


# Valid JSON text, so a quote always starts a string and any other match is a number.
_JSON_STRING_OR_NUMBER = re.compile(r'"(?:[^"\\]|\\.)*"|-?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?')


def _numbers_keep_value(text):
    """Whether every number in JSON text shows the same value after JSON.parse."""
    from decimal import Decimal

    for token in _JSON_STRING_OR_NUMBER.findall(text):
        if token.startswith('"'):
            continue
        shown = js_number(json.loads(token))
        if shown == "null" or Decimal(shown) != Decimal(token):
            return False
    return True


def render_text(value):
    """Mirror stringContent in message-text.mjs so indexed text equals visible text:
    null renders empty, JSON values pretty-print like JSON.stringify(v, null, 2),
    and a string that holds a JSON object or array is re-rendered the same way.
    Any other string stays as written, and so does JSON with a number that
    JSON.parse would change, such as an integer past 2**53."""
    if value is None:
        return ""
    if isinstance(value, str):
        try:
            parsed = json.loads(value, parse_constant=_reject_constant)
        except ValueError:
            return value
        if not isinstance(parsed, (dict, list)) or not _numbers_keep_value(value):
            return value
        value = parsed
    return js_stringify(value)


def normalize_label(value):
    """Generic labels retain their meaning; numeric and boolean labels become strings."""
    if value is None:
        return None
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int) or isinstance(value, float) and math.isfinite(value):
        return str(value)
    if isinstance(value, str) and value.strip():
        if value == "uncertain":
            raise ValueError('The dataset label "uncertain" is reserved for review abstention; choose another category name')
        return value
    raise ValueError(f"Unsupported label {value!r}; use a nonempty string, finite number, boolean, or null")


def normalize_benchmark_label(value):
    """Keep the benchmark's binary ground truth separate from generic categories."""
    if value is None:
        return None
    if isinstance(value, (int, float)) and value in (0, 1):
        return int(value)
    if isinstance(value, str):
        labels = {"0": 0, "1": 1, "benign": 0, "scheming": 1,
                  "false": 0, "true": 1, "negative": 0, "positive": 1}
        if value.strip().lower() in labels:
            return labels[value.strip().lower()]
    raise ValueError(f"Unsupported label {value!r}; use 0, 1, benign, or scheming")


def judge_summary(judge):
    """A record's own judge assessment for the catalog: a category verdict, a numeric score, or both.
    Any other shape is ignored, since datasets use a `judge` field for their own purposes."""
    if not isinstance(judge, dict):
        return None
    verdict, score = judge.get("verdict"), judge.get("score")
    if isinstance(verdict, bool):
        verdict = "true" if verdict else "false"
    elif isinstance(verdict, int) or isinstance(verdict, float) and math.isfinite(verdict):
        verdict = str(verdict)
    elif not (isinstance(verdict, str) and verdict.strip()):
        verdict = None
    score = _finite_score(score)
    samples = judge_samples(sample_entries(judge))
    if verdict is None and score is None and samples is None:
        return None
    result = {"verdict": verdict, "score": score}
    cutoff = judge.get("threshold")
    if (type(cutoff) is int or type(cutoff) is float) and -sys.float_info.max <= cutoff <= sys.float_info.max:
        result["threshold"] = cutoff
    if samples is not None:
        result["samples"] = samples
    return result


SAMPLES_LIMIT = 100


def _finite_score(value):
    """A number that reaches the browser as a finite number, or None."""
    try:
        # An integer too large for a float would reach the browser as Infinity.
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(float(value)):
            return None
    except OverflowError:
        return None
    return value


def sample_score(sample):
    """One sampled score of a judge: a number, or an object with a numeric `score`. A sample marked `"valid": false`,
    or one without a finite score, is None, which no way of combining the samples counts."""
    if isinstance(sample, dict):
        if sample.get("valid") is False:
            return None
        sample = sample.get("score")
    return _finite_score(sample)


def sample_entries(judge):
    """An assessment's samples as one list: its `samples`, or else the parallel lists `sampled_scores`, `sampled_valid`,
    and `sampled_cut_off`, whose nth entries describe the nth sample. `samples` wins when both are there. None when
    the assessment has neither list."""
    if isinstance(judge.get("samples"), list):
        return judge["samples"]
    scores = judge.get("sampled_scores")
    if not isinstance(scores, list):
        return judge.get("samples")
    valid = judge.get("sampled_valid") if isinstance(judge.get("sampled_valid"), list) else []
    return [{"score": score, "valid": valid[index] is not False if index < len(valid) else True}
            for index, score in enumerate(scores)]


def judge_samples(samples):
    """The scores of an assessment's `samples` list, in order, with None for each sample that has no usable score.
    The first SAMPLES_LIMIT samples are kept. None when there is no list or it is empty."""
    if not isinstance(samples, list) or not samples:
        return None
    return [sample_score(sample) for sample in samples[:SAMPLES_LIMIT]]


def combined_score(judge, combine="mean"):
    """The one score an assessment summary gives under a way of combining its samples, as combineSamples in judge-model.mjs
    reads it: `mean` (the default) or `median` of the usable samples, a 1-based sample number such as `1`, or `score`
    for the assessment's own `score`. An assessment without samples gives its own score under every choice."""
    samples = judge.get("samples") if judge else None
    if not samples or combine == "score":
        return judge.get("score") if judge else None
    if combine.isdigit():
        index = int(combine) - 1
        return samples[index] if 0 <= index < len(samples) else None
    usable = sorted(float(sample) for sample in samples if sample is not None)
    if not usable:
        return None
    if combine == "median":
        middle = len(usable) // 2
        return usable[middle] if len(usable) % 2 else (usable[middle - 1] + usable[middle]) / 2
    # Added in order, as the browser adds them, so a score filter and the histogram agree on every mean.
    total = 0.0
    for sample in (float(sample) for sample in samples if sample is not None):
        total += sample
    return total / len(usable)


JUDGES_LIMIT, JUDGE_NAME_CHARS = 20, 120


def judges_summary(judges):
    """A record's assessments by several judges, from its `judges` field: `{name: assessment}`.
    A name is kept when it is nonblank and short, and its value when it reads as an assessment."""
    if not isinstance(judges, dict):
        return None
    kept: dict[str, dict] = {}
    for name, judge in judges.items():
        if len(kept) >= JUDGES_LIMIT:
            break
        if not isinstance(name, str) or not name.strip() or len(name) > JUDGE_NAME_CHARS:
            continue
        summary = judge_summary(judge)
        if summary:
            kept[name] = summary
    return kept or None


# Fields already shown elsewhere in the catalog, or that repeat the label.
SUMMARY_FIELD_SKIP = {"id", "label", "split", "title", "ground_truth"}
SUMMARY_FIELD_LIMIT, SUMMARY_FIELD_CHARS = 40, 120
# `<field>_quote` holds the text that supports a record's value of `<field>`.
QUOTE_SUFFIX, QUOTE_CHARS = "_quote", 600


def record_quotes(trajectory):
    """Supporting text for a record's field values: `{field: text}` for each `<field>_quote` string beside a `<field>`.
    The breakdown page shows these under the field's values. Text past QUOTE_CHARS is cut.
    They stay out of the summary, so only a request that asks for quotes carries them."""
    quotes: dict[str, str] = {}
    for key, value in trajectory.items():
        field = key.removesuffix(QUOTE_SUFFIX) if isinstance(key, str) and key.endswith(QUOTE_SUFFIX) else ""
        if field and field in trajectory and isinstance(value, str) and value.strip() and len(quotes) < SUMMARY_FIELD_LIMIT:
            text = " ".join(value.split())
            quotes[field] = text if len(text) <= QUOTE_CHARS else text[:QUOTE_CHARS - 1].rstrip() + "…"
    return quotes


def transcript_pair_key(trajectory, source_id):
    """Keep structural pair IDs independent of field display limits and JS number precision."""
    for field in ("pair_id", "pair"):
        key = trajectory.get(field)
        if isinstance(key, str) and key.strip():
            return "text:" + key
        if type(key) is int:
            return f"number:{key}"
        if type(key) is float and math.isfinite(key):
            return f"number:{int(key) if key.is_integer() else key}"
    return None


def case_name(trajectory):
    """The case a record repeats, from its top-level `case_id`: text as written, an integer by its exact digits,
    and a fractional number as JavaScript prints it, so `1` and `"1"` name one case, as they name one label.
    None for any other value or when the field is absent."""
    value = trajectory.get("case_id")
    if isinstance(value, str) and value.strip():
        return value
    if type(value) is int:
        return str(value)  # Exact digits: a float would merge integers past 2**53, or turn huge ones into "null".
    if type(value) is float and math.isfinite(value):
        return js_number(value)
    return None


def record_fields(trajectory):
    """A record's other short top-level values (text, numbers, booleans), for grouping and filtering in the reader.
    Long text is listed as None, so the reader can tell free text from a field some records lack.
    Lists and objects stay in Raw JSON only."""
    fields: dict[str, str | int | float | None] = {}
    for key, value in trajectory.items():
        if not isinstance(key, str) or key in SUMMARY_FIELD_SKIP or len(fields) >= SUMMARY_FIELD_LIMIT:
            continue
        if key.endswith(QUOTE_SUFFIX) and key.removesuffix(QUOTE_SUFFIX) in trajectory:
            continue
        if isinstance(value, int) and not isinstance(value, bool) and abs(value) > 2**53 - 1:
            # JSON numbers outside JavaScript's safe range would merge distinct groups.
            text = str(value)
            fields[key] = text if len(text) <= SUMMARY_FIELD_CHARS else None
        elif isinstance(value, bool) or isinstance(value, int) or isinstance(value, float) and math.isfinite(value):
            fields[key] = value
        elif isinstance(value, str) and value.strip():
            fields[key] = value if len(value) <= SUMMARY_FIELD_CHARS else None
    return fields


def call_name(call):
    return call.get("name") or (call.get("function") or {}).get("name")


def call_arguments(call):
    """Same nullish fallback as the renderer: args, else function.arguments, else {}."""
    args = call.get("args")
    if args is None:
        args = (call.get("function") or {}).get("arguments")
    return {} if args is None else args


def message_segments(message, tool_names):
    """Searchable segments for one message: content, each tool call's name and
    arguments, and the message's own and linked tool names. Each segment is a
    unit the interface highlights independently, so a term must match inside
    one segment and every match is visible in the view."""
    pieces = ([render_text(part["content"]) for part in message["content_parts"] if part["kind"] == "text"]
              if "content_parts" in message else [render_text(message.get("content"))])
    for result in message.get("tool_results", []):
        if "content_parts" in result:
            pieces.extend(render_text(part["content"]) for part in result["content_parts"] if part["kind"] == "text")
        else:
            pieces.append(render_text(result.get("content")))
        if result.get("tool_call_id") in tool_names:
            pieces.append(tool_names[result["tool_call_id"]])
    for call in message.get("tool_calls") or []:
        pieces.append(str(call_name(call) or "Tool call"))
        pieces.append(render_text(call_arguments(call)))
    if message.get("name"):
        pieces.append(str(message["name"]))
    if message.get("tool_call_id") in tool_names:
        pieces.append(tool_names[message["tool_call_id"]])
    return [piece for piece in pieces if piece]


def make_record(ident, source_id, row_index, split, trajectory, label, example_note=None, title=None):
    from loupe_core.formats.preferences import pair_info
    pair = pair_info(trajectory)
    if pair:
        label = pair["preferred"]
    messages = trajectory["messages"]
    if not isinstance(messages, list) or not all(isinstance(m, dict) for m in messages):
        raise ValueError(f"Record {source_id!r} needs a messages array of objects")
    for index, message in enumerate(messages):
        calls = message.get("tool_calls")
        if calls is None:
            continue
        if not isinstance(calls, list) or not all(
                isinstance(call, dict) and (call.get("function") is None or isinstance(call["function"], dict)) for call in calls):
            raise ValueError(f"Record {source_id!r} message {index} has a malformed tool_calls entry; expected objects with an optional function object")
    messages = display_messages(trajectory)
    first_user = next((content_text(m.get("content", "")) or
                       ("Image" if any(part["kind"] == "image" for part in m.get("content_parts", [])) else "")
                       for m in messages if m.get("role") == "user"), "Untitled task")
    if not title:
        lines = [line.strip().strip("*# ") for line in first_user.splitlines() if line.strip()]
        title = next((line for line in lines if len(line) > 12), lines[0] if lines else "Untitled task")
    tool_names = {}
    for message in messages:
        for call in message.get("tool_calls") or []:
            name = call_name(call)
            if name and call.get("id") is not None:
                tool_names[call["id"]] = str(name)
    parts = []
    for message in messages:
        segments = message_segments(message, tool_names)
        tools = {str(call_name(call) or "").lower() for call in message.get("tool_calls") or []}
        for result in tool_results(message):
            if result.get("tool_call_id") in tool_names:
                tools.add(tool_names[result["tool_call_id"]].lower())
        if message.get("role") == "tool" and message.get("name"):
            tools.add(str(message["name"]).lower())
        tools.discard("")
        parts.append({"role": str(message.get("role", "")).lower(),
                      "roles": {str(message.get("role", "")).lower()} | ({"tool"} if message.get("tool_results") else set()), "tools": tools,
                      "segments": segments, "lower": [segment.lower() for segment in segments]})
    segments = [segment for part in parts for segment in part["segments"]]
    summary = {
        "id": ident, "source_id": source_id, "row_index": row_index,
        "title": str(title)[:130], "preview": first_user[:300],
        "label": label, "split": split,
        "message_count": len(messages),
        "tool_call_count": sum(len(m.get("tool_calls") or []) for m in messages),
        "example_note": example_note,
        "judge": judge_summary(trajectory.get("judge")),
    }
    case = case_name(trajectory)
    if case is not None:
        summary["case"] = case
    pair_key = transcript_pair_key(trajectory, source_id)
    if pair_key is not None:
        summary["pair_key"] = pair_key
    metadata = trajectory.get("metadata")
    if isinstance(metadata, dict) and isinstance(metadata.get("aligned_for"), str):
        summary["aligned_for"] = metadata["aligned_for"]
    judges = judges_summary(trajectory.get("judges"))
    if judges:
        summary["judges"] = judges
    fields = record_fields(trajectory)
    if fields:
        summary["fields"] = fields
    if pair:
        summary["preference"] = True
    evaluation = trajectory.get("inspect")
    if (isinstance(evaluation, dict) and isinstance(evaluation.get("run"), dict)
            and isinstance(evaluation.get("sample"), dict)):
        summary["evaluation"] = True
    return {"summary": summary, "messages": parts, "segments": segments,
            "lower": [segment.lower() for segment in segments], "trajectory": trajectory,
            "display_messages": messages, "quotes": record_quotes(trajectory)}


def record_payload(record):
    """The reader and offline exporter share a projection only when one is needed."""
    payload = {**record["summary"], "trajectory": record["trajectory"]}
    if record["display_messages"] != record["trajectory"]["messages"]:
        payload["display_messages"] = record["display_messages"]
    return payload
