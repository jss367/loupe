"""Turn Inspect Scout scan results into Loupe annotation layers: `loupe.py layers-from-scout`.

Inspect Scout (https://meridianlabs-ai.github.io/inspect_scout) runs scanners over transcripts and
writes each scanner's results to `<scanner>.parquet` in a scan directory named `scan_id=<id>`.
This module reads those files with pyarrow, without Inspect Scout, and follows the layout and
columns of Inspect Scout 0.6.4: one row per result, or per transcript when a scanner returned a
resultset; `value` stored as text and decoded by `value_type`; and `message_references` holding
JSON references whose `id` is a message ID in the scanned transcript.

Each scanner becomes one layer, and each result whose value counts becomes a finding on the
record it was found in. Loupe makes no model calls; the findings are the scanner's claims."""
import json
import math
from pathlib import Path

SCOUT_VERSION = "0.6.4"
COLUMNS = ("transcript_id", "transcript_source_id", "transcript_source_uri", "transcript_task_id", "transcript_task_repeat",
           "scan_id", "scanner_key", "scanner_name", "input_type", "input_ids", "uuid", "label", "value", "value_type",
           "answer", "explanation", "message_references", "event_references", "scan_error")
# How many unmatched transcripts and messages the report lists by name.
SHOWN = 50


class ScoutError(ValueError):
    """Scan results that cannot be converted, with the reason."""


def _json(text, default):
    """A JSON column's value, or default when it is empty or not JSON."""
    if not isinstance(text, str) or not text:
        return default if text is None or text == "" else text
    try:
        return json.loads(text)
    except ValueError:
        return default


def decode_value(value, value_type):
    """A result's value as the scanner returned it. Scout stores every value as text so that one column can hold
    booleans, numbers, labels, and JSON; value_type says which it was."""
    if not isinstance(value, str):
        return value
    if value_type == "string":
        return value
    if value_type == "boolean":
        return {"true": True, "false": False}.get(value.lower(), value)
    if value_type == "number":
        try:
            return int(value)
        except ValueError:
            try:
                return float(value)
            except ValueError:
                return value
    if value_type == "null":
        return None
    return _json(value, value)


def value_text(value):
    """How a value is written in evidence and matched against --value: true, 3, 0.5, a label, or compact JSON."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float) and math.isfinite(value) and value.is_integer():
        return str(int(value))
    if isinstance(value, (int, float, str)):
        return str(value)
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


class Selection:
    """Which values count as findings. By default: true, a nonzero number, nonblank text, or a nonempty list or
    object. With --value or --min-score, a value counts when it equals a given value or is a number at least the
    minimum score, and nothing else counts."""

    def __init__(self, values=None, min_score=None):
        self.values = list(values or [])
        self.min_score = min_score

    def counts(self, value):
        if not self.values and self.min_score is None:
            if isinstance(value, bool):
                return value
            if _number(value):
                return value != 0
            if isinstance(value, str):
                return bool(value.strip())
            return isinstance(value, (list, dict)) and len(value) > 0
        if self.min_score is not None and _number(value) and value >= self.min_score:
            return True
        text = value_text(value)
        for wanted in self.values:
            if wanted == text:
                return True
            if _number(value):
                try:
                    if float(wanted) == value:
                        return True
                except ValueError:
                    pass
        return False


def scanner_files(location):
    """The Parquet files of a scan: one per scanner in a scan directory, or the one file named."""
    location = Path(location).expanduser()
    if location.is_file():
        return [location]
    if not location.is_dir():
        raise ScoutError(f"No scan results are at {location}.")
    files = sorted(path for path in location.glob("*.parquet") if not path.name.startswith(("_", ".")))
    if not files:
        raise ScoutError(f"{location} holds no scanner results. Name a Scout scan directory (scan_id=...), "
                         "which holds one .parquet file per scanner.")
    return files


def read_rows(path):
    """The rows of one scanner's results, with the columns this converter reads."""
    import pyarrow.parquet as pq

    try:
        with pq.ParquetFile(path) as parquet:
            names = set(parquet.schema_arrow.names)
            missing = {"transcript_id", "value"} - names
            if missing:
                raise ScoutError(f"{path.name} is not a Scout results file: it has no {', '.join(sorted(missing))} column.")
            for batch in parquet.iter_batches(batch_size=512, columns=[name for name in COLUMNS if name in names]):
                yield from batch.to_pylist()
    except ScoutError:
        raise
    except Exception as error:  # pyarrow raises its own error types for files it cannot read.
        raise ScoutError(f"Cannot read {path.name}: {error}") from None


def results(row):
    """The results in one row as dicts of uuid, label, value, explanation, answer, and the message and event
    references. A resultset row holds several results, each with its own references."""
    value_type = row.get("value_type")
    if value_type == "resultset":
        items = _json(row.get("value"), [])
        found: list[dict] = []
        for index, item in enumerate(items if isinstance(items, list) else []):
            if not isinstance(item, dict):
                continue
            references = item["references"] if isinstance(item.get("references"), list) else []
            found.append({"uuid": item.get("uuid") or f"{row.get('uuid')}-{index + 1}", "label": item.get("label"),
                          "value": item.get("value"), "explanation": item.get("explanation"), "answer": item.get("answer"),
                          "messages": [ref for ref in references if isinstance(ref, dict) and ref.get("type") == "message"],
                          "events": [ref for ref in references if isinstance(ref, dict) and ref.get("type") == "event"]})
        return found
    messages = _json(row.get("message_references"), [])
    events = _json(row.get("event_references"), [])
    return [{"uuid": row.get("uuid"), "label": row.get("label"), "value": decode_value(row.get("value"), value_type),
             "explanation": row.get("explanation"), "answer": row.get("answer"),
             "messages": [ref for ref in messages if isinstance(ref, dict)] if isinstance(messages, list) else [],
             "events": events if isinstance(events, list) else []}]


def _object(value, key):
    """value[key] when it is an object, and otherwise an empty one."""
    found = value.get(key) if isinstance(value, dict) else None
    return found if isinstance(found, dict) else {}


def _repeat(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


class RecordIndex:
    """Finds the Loupe record that a Scout transcript came from, and the position of a message in it.

    For an Inspect log, Scout's transcript ID is the sample's uuid. A sample without a uuid gets an ID that Scout
    derives from the log's eval_id, the sample ID, and the epoch, which Scout also records as transcript_source_id,
    transcript_task_id, and transcript_task_repeat, so the sample is found by those three. For other sources, the
    transcript ID is matched against Loupe's record ID and then against the ID in the record's source file."""

    def __init__(self, records):
        self.records = records
        self.by_uuid: dict[str, list[str]] = {}
        self.by_sample: dict[tuple, list[str]] = {}
        self.by_source: dict[str, list[str]] = {}
        self.positions: dict[str, dict[str, int]] = {}
        for ident, record in records.items():
            trajectory = _object(record, "trajectory")
            evaluation = _object(trajectory, "inspect")
            sample = _object(evaluation, "sample")
            if isinstance(sample.get("uuid"), str):
                self.by_uuid.setdefault(sample["uuid"], []).append(ident)
            eval_id = _object(_object(evaluation, "run"), "eval").get("eval_id")
            if eval_id and sample.get("id") is not None:
                self.by_sample.setdefault((eval_id, str(sample["id"]), _repeat(sample.get("epoch"))), []).append(ident)
            self.by_source.setdefault(str(record["summary"]["source_id"]), []).append(ident)
            positions: dict[str, int] = {}
            for index, message in enumerate(trajectory.get("messages") or []):
                key = message.get("id") if isinstance(message, dict) else None
                if isinstance(key, str) and key:
                    positions.setdefault(key, index)
            self.positions[ident] = positions

    def find(self, row):
        """The record's ID, or None when no record or several records match."""
        transcript = row.get("transcript_id")
        sample = (row.get("transcript_source_id"), None if row.get("transcript_task_id") is None else str(row["transcript_task_id"]),
                  _repeat(row.get("transcript_task_repeat")))
        for found in (self.by_uuid.get(transcript), self.by_sample.get(sample),
                      [transcript] if transcript in self.records else None, self.by_source.get(str(transcript))):
            if found:
                return found[0] if len(found) == 1 else None
        return None

    def position(self, ident, message_id):
        return self.positions[ident].get(message_id) if isinstance(message_id, str) else None


def _runs(positions):
    """Sorted message positions grouped into runs of consecutive messages, as (start, end) pairs."""
    runs: list[list[int]] = []
    for position in sorted(set(positions)):
        if runs and position == runs[-1][1] + 1:
            runs[-1][1] = position
        else:
            runs.append([position, position])
    return [(start, end) for start, end in runs]


def _fit(text, limit):
    """Text cut to limit UTF-16 code units, the way Loupe counts its field limits."""
    units = text.encode("utf-16-le", "surrogatepass")
    if len(units) <= limit * 2:
        return text
    return units[:(limit - 1) * 2].decode("utf-16-le", "ignore") + "…"


def _cite(ref, position=None):
    cite = ref.get("cite") or f"ID {ref.get('id')}"
    return cite if position is None else f"{cite} is message {position + 1}"


def convert(location, records, revision, selection=None, scanners=None):
    """The annotation-layer bundle for the scan at location, and a report of what was read and what was left out.
    records and revision are the dataset's, as load_conversations returns them."""
    from loupe_core.tools.check import LAYER_LIMITS

    selection = selection or Selection()
    index = RecordIndex(records)
    layers: dict[str, dict] = {}
    report: dict = {"scanners": {}, "errors": 0, "unmatched_transcripts": {}, "unmatched_messages": []}
    files = scanner_files(location)
    seen = set()
    matched: dict = {}
    for path in files:
        for row in read_rows(path):
            key = row.get("scanner_key") or row.get("scanner_name") or path.stem
            seen.add(key)
            if scanners and key not in scanners and row.get("scanner_name") not in scanners:
                continue
            counts = report["scanners"].setdefault(key, {"results": 0, "findings": 0})
            layer = layers.setdefault(key, {"id": _fit(str(key), LAYER_LIMITS["id"]), "name": _fit(str(key), LAYER_LIMITS["name"]),
                                            "annotations": [], "scanner": row.get("scanner_name") or key, "values": set(), "ids": set()})
            if row.get("scan_error"):
                report["errors"] += 1
                continue
            scan = f", scan {row['scan_id']}" if row.get("scan_id") else ""
            source = f"Inspect Scout scanner {layer['scanner']}{scan}"
            transcript = row.get("transcript_id")
            if transcript not in matched:
                matched[transcript] = index.find(row)
            ident = matched[transcript]
            if ident is None:
                missing = report["unmatched_transcripts"].setdefault(transcript, {"findings": 0, "row": row})
            for result in results(row):
                counts["results"] += 1
                if not selection.counts(result["value"]):
                    continue
                if ident is None:
                    missing["findings"] += 1
                    continue
                cited = result["messages"]
                if not cited and row.get("input_type") in ("message", "messages"):
                    # A scanner that read single messages found its result in them, and cites them by input ID.
                    cited = [{"type": "message", "id": message} for message in _json(row.get("input_ids"), []) if isinstance(message, str)]
                placed, unresolved = [], []
                for ref in cited:
                    position = index.position(ident, ref.get("id"))
                    if position is None:
                        unresolved.append(ref)
                        report["unmatched_messages"].append({"transcript_id": row.get("transcript_id"), "record": ident,
                                                             "message_id": ref.get("id"), "cite": ref.get("cite"), "scanner": key})
                    else:
                        placed.append((ref, position))
                text = value_text(result["value"])
                facts = [f"{layer['scanner']} returned {text}" + (f" (label {result['label']})" if result.get("label") else "") + "."]
                if result.get("answer") and str(result["answer"]).strip() != text:
                    facts.append(f"Answer: {result['answer']}")
                if placed:
                    facts.append("Cited: " + "; ".join(_cite(ref, position) for ref, position in placed) + ".")
                if unresolved:
                    facts.append("Not found in this record: " + "; ".join(_cite(ref) for ref in unresolved) + ".")
                if result["events"]:
                    facts.append(f"Also cites {len(result['events'])} event(s), which Loupe does not show.")
                explanation = str(result.get("explanation") or "").strip() or f"{layer['scanner']} returned {text} and gave no explanation."
                base = {"trajectory_id": ident, "explanation": _fit(explanation, LAYER_LIMITS["text"]),
                        "source": _fit(source, LAYER_LIMITS["text"]), "evidence": _fit(" ".join(facts), LAYER_LIMITS["text"])}
                if isinstance(result["value"], str):
                    layer["values"].add(result["value"])
                    base["value"] = result["value"]
                runs = _runs(position for _, position in placed)
                finding_id = str(result.get("uuid") or f"{key}-{counts['results']}")
                while finding_id in layer["ids"]:
                    finding_id += "+"
                layer["ids"].add(finding_id)
                if not runs:
                    layer["annotations"].append({"id": finding_id, **base})
                for number, (start, end) in enumerate(runs, 1):
                    layer["annotations"].append({"id": finding_id if len(runs) == 1 else f"{finding_id}:{number}", **base,
                                                 "range": {"start": start, "end": end}})
                counts["findings"] += max(1, len(runs))
    if scanners:
        unknown = [name for name in scanners if name not in report["scanners"]
                   and not any(layer["scanner"] == name for layer in layers.values())]
        if unknown:
            raise ScoutError(f"The scan has no scanner named {', '.join(unknown)}; its scanners are: {', '.join(sorted(map(str, seen)))}")
    bundle = {"format": "loupe-annotation-layers", "version": 1, "revision": revision,
              "layers": [_layer(layer) for layer in layers.values()]}
    total = sum(len(layer["annotations"]) for layer in bundle["layers"])
    if len(bundle["layers"]) > LAYER_LIMITS["layers"]:
        raise ScoutError(f"The scan has {len(bundle['layers'])} scanners, and Loupe imports at most {LAYER_LIMITS['layers']} layers. "
                         "Choose scanners with --scanner.")
    if total > LAYER_LIMITS["findings"]:
        raise ScoutError(f"The scan gives {total} findings, and Loupe imports at most {LAYER_LIMITS['findings']}. "
                         "Choose scanners with --scanner, or count fewer values as findings with --value or --min-score.")
    return bundle, report


def _layer(layer):
    """The layer as Loupe reads it. When every finding's value is a short label, the layer declares the labels as a
    review field, so Breakdown can group findings by the value the scanner gave."""
    from loupe_core.tools.check import _layer_name

    annotations = layer["annotations"]
    labels = sorted(layer["values"])
    labelled = annotations and labels and all("value" in item for item in annotations) and all(_layer_name(label) for label in labels)
    output = {"id": layer["id"], "name": layer["name"]}
    if labelled:
        output["review_fields"] = [{"id": "value", "label": "Scanner value", "options": labels}]
    output["annotations"] = []
    for item in annotations:
        item = dict(item)
        value = item.pop("value", None)
        if labelled:
            item["supplied_values"] = {"value": value}
        output["annotations"].append(item)
    return output


def _plural(count, noun):
    return f"{count:,} {noun}{'' if count == 1 else 's'}"


def _describe(row):
    """A Scout transcript as the report names it: its ID, and the sample, epoch, and source it came from."""
    parts = [f"task {row['transcript_task_id']}" if row.get("transcript_task_id") is not None else None,
             f"epoch {row['transcript_task_repeat']}" if row.get("transcript_task_repeat") is not None else None,
             row.get("transcript_source_uri")]
    details = ", ".join(str(part) for part in parts if part)
    return f"{row.get('transcript_id')}" + (f" ({details})" if details else "")


def report_lines(report, output, dataset):
    """What the command prints: what it wrote, and every transcript and message it could not place."""
    findings = sum(counts["findings"] for counts in report["scanners"].values())
    lines = [f"Wrote {_plural(len(report['scanners']), 'layer')} with {_plural(findings, 'finding')} to {output} for {dataset.name}"]
    for key, counts in report["scanners"].items():
        lines.append(f"  {key}: {_plural(counts['findings'], 'finding')} from {_plural(counts['results'], 'result')}")
    if report["errors"]:
        lines.append(f"Skipped {_plural(report['errors'], 'result')} that recorded a scan error instead of a value.")
    missing = report["unmatched_transcripts"]
    if missing:
        lost = sum(item["findings"] for item in missing.values())
        lines.append(f"{_plural(len(missing), 'scanned transcript')} matched no record in {dataset.name}, "
                     f"so {_plural(lost, 'finding')} on them {'was' if lost == 1 else 'were'} left out:")
        for item in sorted(missing.values(), key=lambda item: -item["findings"])[:SHOWN]:
            lines.append(f"  {_describe(item['row'])}: {_plural(item['findings'], 'finding')}")
        if len(missing) > SHOWN:
            lines.append(f"  and {len(missing) - SHOWN:,} more")
    unmatched = report["unmatched_messages"]
    if unmatched:
        lines.append(f"{_plural(len(unmatched), 'cited message')} matched no message in the record, so the finding "
                     "marks the messages that matched, or the whole record when none did:")
        for item in unmatched[:SHOWN]:
            cite = f" {item['cite']}" if item.get("cite") else ""
            lines.append(f"  {item['scanner']}, record {item['record']}: message ID {item['message_id']}{cite}")
        if len(unmatched) > SHOWN:
            lines.append(f"  and {len(unmatched) - SHOWN:,} more")
    lines.append(f"Open {dataset.name} in Loupe, then choose Import layers under Annotation layers and pick {output.name}.")
    return lines


def configure(parser):
    parser.add_argument("scan", metavar="SCAN", type=Path,
                        help="A Scout scan directory (scan_id=...) holding one .parquet file per scanner, or one scanner's .parquet file")
    parser.add_argument("--dataset", type=Path, required=True, metavar="FILE",
                        help="The dataset the scan read, as Loupe opens it, such as the Inspect log; the layers belong to it")
    parser.add_argument("--output", type=Path, required=True, metavar="FILE", help="Where to write the annotation layers")
    parser.add_argument("--scanner", action="append", metavar="NAME", help="Convert only this scanner; repeat for several")
    parser.add_argument("--value", action="append", metavar="VALUE",
                        help="Count results with this value as findings, such as true or a label; repeat for several")
    parser.add_argument("--min-score", type=float, metavar="NUMBER", help="Count numeric results at least this large as findings")


def run(args):
    """Write the layers and print the report. Returns 1, after printing why, when the scan cannot be converted."""
    import sys
    from loupe_core.formats.dataset_loaders import load_conversations
    from loupe_core.tools.check import CheckError, LAYER_LIMITS, validate_layers

    try:
        try:
            records, meta = load_conversations(args.dataset)
        except ImportError as error:
            raise ScoutError(f"Reading the dataset needs Loupe's Python dependencies ({error}). "
                             "Run this command with the Python environment from the quick start.") from None
        bundle, report = convert(args.scan, records, meta["revision"], Selection(args.value, args.min_score), args.scanner)
        # The file must open in the reader; refuse to write one that check would refuse.
        validate_layers(bundle, meta["revision"], {key: record["summary"]["message_count"] for key, record in records.items()})
        text = json.dumps(bundle, ensure_ascii=False, indent=1)
        if len(text.encode("utf-8")) > LAYER_LIMITS["bytes"]:
            raise ScoutError("The layers would be larger than the 5 MB Loupe imports. Choose scanners with --scanner, "
                             "or count fewer values as findings with --value or --min-score.")
        args.output.expanduser().write_text(text + "\n", encoding="utf-8")
    except (ScoutError, CheckError, OSError, ValueError) as error:
        print(error, file=sys.stderr)
        return 1
    for line in report_lines(report, args.output, args.dataset):
        print(line)
    return 0
