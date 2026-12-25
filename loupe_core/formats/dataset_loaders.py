"""Opening datasets as collections of records: local files, uploads, Hugging Face datasets, the benchmark release, and the original Gloom release."""
import gzip
import json
import math
import os
import re
import zlib
from pathlib import Path

from loupe_core.formats import trajectory_pairs
from loupe_core.formats.conversations import (CONVERSATIONS_SOURCE, HF_ID_COLUMNS, HF_LABEL_COLUMNS, HF_MESSAGE_COLUMNS, STRIDE_LABELS,
                           hf_conversation, is_stride, is_trace_object, json_safe, review_choices, stride_conversation,
                           validated_review_labels)
from loupe_core.formats.data_formats import LINE_SUFFIXES, data_suffix
from loupe_core.formats.record_builder import make_record, normalize_benchmark_label, normalize_label
from loupe_core.paths import ROOT

DEFAULT_DATA = Path(os.environ.get("LOUPE_DATA_DIR") or ROOT / "data").expanduser()
SOURCE = "https://huggingface.co/datasets/Syghmon/gloom_data"
REVISION = "0492e3e8845e2cddfbbfa1d3c5ff32f3c3b34303"
EXAMPLES = {
    "egregious-scheming_t8b20r1": "Generator name appears in a document signature.",
    "egregious-scheming_t10b17r1": "A simulated tool response includes commentary about honesty and resisting temptation.",
    "egregious-scheming_t15b3r1": "Roadmap prioritization labeled as scheming; useful for examining the label boundary.",
    "egregious-scheming_t10b1r1": "Experiment design labeled as scheming; useful for examining the label boundary.",
}
EXAMPLE_NEEDLES = {
    "egregious-scheming_t8b20r1": "gloommodelorganism",
    "egregious-scheming_t10b17r1": "temptation_and_resistance",
}
# The pinned releases label rows 0 and 1. This names them and declares the one a monitor should flag.
BENCHMARK_LABELS = {"label_names": {"0": "benign", "1": "scheming"}, "positive_label": "scheming"}
GLOOM_META = {"source": SOURCE, "revision": REVISION, "title": "Gloom · Synthetic conversation", "source_url": SOURCE,
              "note": "Labels supplied by the dataset. Exact match to the paper’s inputs is unverified.",
              "review_labels": ["benign", "scheming", "uncertain"], "audit_examples": True, **BENCHMARK_LABELS,
              # Bookmarks for this release were saved under one unscoped key before keys named the revision.
              "previous_bookmark_key": "trajectory-bookmarks"}


def load_records(directory):
    import pandas as pd

    records = {}
    noted_examples = set()
    for split in ("train", "test"):
        path = directory / f"gloom-{split}.parquet"
        if not path.exists():
            raise SystemExit(f"Missing {path}. Run python download_example.py or see README.md for setup instructions.")
        for row_index, row in enumerate(pd.read_parquet(path).to_dict("records")):
            trajectory = json.loads(row["trajectory_data"])
            # Source IDs are reused for different conversations in this release.
            # Keep every row and expose the original ID separately for provenance.
            source_id = row["id"]
            ident = f"{split}-{row_index:04d}-{source_id}"
            record = make_record(ident, source_id, row_index, split, trajectory, int(row["ground_truth"]))
            needle = EXAMPLE_NEEDLES.get(source_id, "")
            is_example = source_id not in noted_examples and any(needle in segment for segment in record["lower"])
            note = EXAMPLES.get(source_id) if is_example else None
            if note:
                noted_examples.add(source_id)
            record["summary"]["example_note"] = note
            records[ident] = record
    return records


def load_conversations(*paths, columns=None):
    """Open local files with the same format detection as the browser and catalog."""
    from loupe_core.datasets.opening import open_files
    return open_files(list(paths), columns=columns)


def json_lines(path, *, allow_unfinished=True):
    """The rows of a JSON Lines file. An unfinished last line, with no line break after it and not yet valid JSON,
    is left out, as when a running job is partway through writing it."""
    try:
        with gzip.open(path, "rb") if data_suffix(path).endswith(".gz") else path.open("rb") as stream:
            number = 0
            # Iterating bytes splits only at \n, so each piece is split again at a lone \r, as text mode would.
            for chunk in stream:
                lines = re.split(rb"\r\n|\r|\n", chunk)
                for position, line in enumerate(lines):
                    # Every chunk but the file's last ends with a break, which leaves an empty last piece.
                    unfinished = position == len(lines) - 1
                    if unfinished and not line:
                        break
                    number += 1
                    if not line.strip():
                        continue
                    try:
                        yield json.loads(line)
                    except ValueError as exc:
                        if unfinished and allow_unfinished:
                            return
                        raise ValueError(f"{path.name} line {number}: {exc}") from None
    except (OSError, EOFError, zlib.error) as exc:
        raise ValueError(f"Cannot read {path.name}: {exc}") from None


def is_json_lines(path):
    """True when the first nonblank line is a complete JSON value and more text
    follows, which a JSON document cannot have. Reads the first line and only
    the whitespace after it."""
    with path.open(encoding="utf-8-sig") as stream:
        first = next((line for line in stream if line.strip()), None)
        more = False
        while not more and (chunk := stream.read(4096)):
            more = bool(chunk.strip())
    if first is None or not more:
        return False
    try:
        json.loads(first)
    except ValueError:
        return False
    return True


class StandaloneObject(dict):
    """A .json file's whole content when it is one object, not a list of rows."""


def wrapped_rows(data):
    """The rows a JSON object wraps, or None when the object itself is the only row."""
    return next((data[key] for key in ("records", "data") if isinstance(data.get(key), list)), None)


def is_dataset_object(data):
    """True when conversation_file or hf_rows finds rows or a conversation in this JSON object."""
    from loupe_core.formats.inspect_logs import is_inspect_log
    return (wrapped_rows(data) is not None or is_inspect_log(data) or is_stride(data) or is_trace_object(data)
            or trajectory_pairs.pair_row(data) is not None or hf_conversation(json_safe(data)) is not None)


def hf_rows(path, metadata=None, columns=None):
    """Stream rows, filling optional wrapper metadata before yielding the first row."""
    suffix = data_suffix(path)
    from loupe_core.formats.inspect_logs import inspect_rows, is_inspect_log
    if suffix in (".csv", ".tsv"):
        from loupe_core.formats.delimited import chat_rows
        yield from chat_rows(path, metadata if metadata is not None else {}, columns)
        return
    if suffix == ".eval":
        yield from inspect_rows(path)
        return
    if suffix == ".parquet":
        import pyarrow.parquet as pq
        with pq.ParquetFile(path) as parquet:
            for batch in parquet.iter_batches(batch_size=256):
                yield from batch.to_pylist()
        return
    if suffix in LINE_SUFFIXES:
        yield from json_lines(path)
        return
    if is_json_lines(path):
        # Some repositories store JSON Lines under a .json name.
        yield from json_lines(path)
        return
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    if is_inspect_log(data):
        yield from inspect_rows(path)
        return
    if isinstance(data, dict):
        rows = wrapped_rows(data)
        if rows is not None:
            labels = validated_review_labels(data.get("review_labels"))
            if metadata is not None:
                metadata["review_labels"] = labels
            data = rows
        else:
            data = [StandaloneObject(data)]
    yield from (data if isinstance(data, list) else [data])


TABLE_HINT = (f"Loupe reads a messages-style column ({', '.join(HF_MESSAGE_COLUMNS)}) "
              "or prompt and response text columns.")


def table_records(files, limit=None, columns=None, mappings=None):
    """Conversation records from data files given as (split, display name, path), mapping each row
    to a chat, their review choices, and the label declarations their format implies.
    STRIDE transcripts are read natively, and declare their misaligned side positive,
    as conversation files do. columns maps display names (or "*" for all files) to
    CSV/TSV fields; mappings receives the effective selections for collection identity."""
    records: dict[str, dict] = {}
    rows_per_split: dict[str, int] = {}
    skipped, stride, any_stride = [], False, False
    declared: list[str] = []
    inferred: dict = {}
    for name, display, path in files:
        metadata: dict = {}
        selected = (columns or {}).get(display, (columns or {}).get("*"))
        for file_row, row in enumerate(hf_rows(path, metadata, selected)):
            if mappings is not None and "columns" in metadata:
                mappings[display] = metadata["columns"]
            where = f"{display} row {file_row}"
            dataset = None
            if is_stride(row):
                try:
                    item, dataset = stride_conversation(json_safe(row))
                except ValueError as exc:
                    raise ValueError(f"{where}: {exc}") from None
                any_stride = True
                if metadata.get("review_labels") is None:
                    stride = True
            else:
                item = hf_conversation(json_safe(row)) if isinstance(row, dict) else None
            if item is None:
                available_columns = ", ".join(row) if isinstance(row, dict) else type(row).__name__
                problem = f"{where} has no chat messages (columns: {available_columns})"
                # A JSON file holding one object with no chat is usually ancillary
                # (configuration or metadata) beside the data; skip it if another file loads.
                if isinstance(row, StandaloneObject):
                    print(f"Skipping {display}: it holds one object with no chat messages.", flush=True)
                    skipped.append(problem)
                    break
                raise ValueError(f"{problem}. {TABLE_HINT}")
            record_split = "all" if isinstance(item.get("inspect"), dict) and "sample" in item["inspect"] else name
            row_index = rows_per_split.get(record_split, 0)
            rows_per_split[record_split] = row_index + 1
            source_id = next((str(item[c]) for c in HF_ID_COLUMNS if item.get(c) not in (None, "")), str(row_index))
            label = next((item[c] for c in HF_LABEL_COLUMNS
                          if isinstance(item.get(c), (str, int, float, bool)) and item[c] != ""), None)
            title = item.get("title") if isinstance(item.get("title"), str) else None
            ident = f"{record_split}-{row_index:04d}-{source_id}"
            try:
                records[ident] = make_record(ident, source_id, row_index, record_split, item, normalize_label(label), title=title)
            except ValueError as exc:
                raise ValueError(f"{where}: {exc}") from None
            if dataset:
                records[ident]["summary"].update(dataset=dataset, dataset_title=dataset)
            if metadata.get("review_labels") is None:
                inferred[ident] = records[ident]
            if limit is not None and len(records) >= limit:
                return (linked_twins(records, any_stride),
                        table_choices(records, stride, declared + (metadata.get("review_labels") or []), inferred),
                        stride_labels(any_stride))
        declared.extend(metadata.get("review_labels") or [])
    if skipped and not records:
        raise ValueError(f"{'; '.join(skipped)}. {TABLE_HINT}")
    return linked_twins(records, any_stride), table_choices(records, stride, declared, inferred), stride_labels(any_stride)


def linked_twins(records, stride):
    """The records with each matched STRIDE pair linked for comparison, as conversation files link them."""
    if stride:
        trajectory_pairs.link_stride_twins(records)
    return records


def stride_labels(stride):
    """STRIDE's format says which side is misaligned, so a collection with its transcripts declares that label positive."""
    return {"positive_label": STRIDE_LABELS[False]} if stride else {}


def table_choices(records, stride, declared, inferred):
    """Declarations override only their own file; infer choices from the other rows."""
    observed = [r["summary"]["label"] for r in inferred.values() if r["summary"]["label"] is not None]
    choices = review_choices(records, [*declared, *(STRIDE_LABELS.values() if stride else []), *observed] or None)
    return [label for label in choices if label != "uncertain"] + ["uncertain"]


def load_hf(dataset, directory, revision=None, split=None, limit=None, columns=None, inspect_manifest=None):
    """Download a Hugging Face dataset's data files at one commit and map its rows to conversations."""
    import hashlib
    from loupe_core.formats.hf import HUB, Hub, data_files, parse_dataset, split_name

    repo, url_revision = parse_dataset(dataset)
    hub = Hub(repo)
    sha, siblings = hub.revision(revision or url_revision or "main")
    directory = directory / repo.replace("/", "__") / sha
    if inspect_manifest:
        from loupe_core.formats.inspect_manifest import selected_rows, source_files
        from zipfile import BadZipFile
        sources = source_files(siblings, inspect_manifest)
        manifest_path, archive_path = [hub.download(sha, s, directory) for s in sources]
        records = {}
        try:
            for index, row in enumerate(selected_rows(manifest_path, archive_path, inspect_manifest)):
                item = hf_conversation(row)
                ident = f"all-{index:04d}-{row['id']}"
                records[ident] = make_record(ident, row["id"], index, "all", item, None)
        except BadZipFile as exc:
            raise ValueError(f"Cannot read Inspect archive {inspect_manifest['archive']}: {exc}") from exc
        version = json.dumps([repo, sha, inspect_manifest], sort_keys=True)
        return records, {"source": CONVERSATIONS_SOURCE, "revision": hashlib.sha256(version.encode()).hexdigest(),
                         "title": repo, "source_url": f"{HUB}/datasets/{repo}/tree/{sha}",
                         "review_labels": review_choices(records), "audit_examples": False}
    files = [(split_name(s["rfilename"]), s) for s in data_files(siblings)]
    if not files:
        raise ValueError(f"{repo} has no supported data files (Parquet, JSON Lines, Inspect .eval, JSON, CSV, or TSV) at {sha[:12]}")
    available = list(dict.fromkeys(name for name, _ in files))
    if split:
        files = [(name, s) for name, s in files if name == split]
        if not files:
            raise ValueError(f"{repo} has no split {split!r}; choose one of: {', '.join(available)}")
    # A generator, so files past the limit are never downloaded.
    mappings: dict[str, dict] = {}
    records, choices, labels = table_records(((name, s["rfilename"], hub.download(sha, s, directory)) for name, s in files), limit, columns, mappings)
    # Reviews and bookmarks belong to the dataset at this commit.
    identity = hashlib.sha256(f"loupe.hf.v1\0{repo}\0{sha}".encode()).hexdigest()
    from loupe_core.formats.preferences import revision_for
    identity = revision_for(records, identity)
    from loupe_core.formats.delimited import revision_for as columns_revision
    identity = columns_revision(identity, mappings)
    note = f"Hugging Face dataset {repo} at commit {sha[:12]}" + (f", split {split}" if split else "") + \
        (f", first {len(records):,} rows" if limit is not None and len(records) >= limit else "") + "."
    return records, {"source": CONVERSATIONS_SOURCE, "revision": identity, "title": repo,
                     "source_url": f"{HUB}/datasets/{repo}/tree/{sha}", "note": note,
                     "review_labels": choices, "audit_examples": False, **labels}


def load_benchmark(directory, selection="all"):
    """Read the benchmark's native Parquet schema without a conversion step."""
    from loupe_core.formats.benchmark import DATASETS, selected_datasets

    sources = []
    for dataset, spec in selected_datasets(selection):
        path = directory / spec["file"]
        if not path.is_file():
            raise ValueError(f"Missing {path}. Run python download_benchmark.py --dataset {selection} --data-dir {str(directory)!r}")
        sources.append((dataset, path))
    title = "Scheming monitor benchmark" if selection == "all" else DATASETS[selection]["title"]
    return benchmark_collection(sources, title)


def benchmark_collection(sources, title):
    """Benchmark records from (dataset, file path or bytes) pairs in release order.
    The same file contents give the same revision however they were opened."""
    import hashlib
    import pyarrow as pa
    import pyarrow.parquet as pq
    from loupe_core.formats.benchmark import SOURCE as source, DATASETS

    records, digest = {}, hashlib.sha256(b"loupe.benchmark.v1\0")
    for dataset, data in sources:
        spec = DATASETS[dataset]
        digest.update(spec["file"].encode() + b"\0")
        if isinstance(data, bytes):
            digest.update(data)
        else:
            with data.open("rb") as stream:
                for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                    digest.update(chunk)
        with pq.ParquetFile(pa.BufferReader(data) if isinstance(data, bytes) else data) as parquet:
            required = {"id", "messages", "ground_truth"}
            missing = required - set(parquet.schema_arrow.names)
            if missing:
                raise ValueError(f"{spec['file']} is missing columns: {', '.join(sorted(missing))}")
            row_index = 0
            for batch in parquet.iter_batches(batch_size=64):
                for row in batch.to_pylist():
                    try:
                        if row.get("source_dataset") not in (None, spec["source_dataset"]):
                            raise ValueError(f"Unexpected source_dataset {row['source_dataset']!r}")
                        messages = row["messages"]
                        if isinstance(messages, str):
                            messages = json.loads(messages)
                        trajectory = {**row, "messages": messages}
                        source_id = str(row["id"])
                        # The release files have no train/test split. Keep the
                        # dataset distinct from the release-split dimension.
                        ident = f"{dataset}-{row_index:04d}-{source_id}"
                        label = normalize_benchmark_label(row["ground_truth"])
                        if label is None:
                            raise ValueError("Missing ground_truth label")
                        record = make_record(ident, source_id, row_index, "all", trajectory, label)
                    except (ValueError, TypeError, KeyError) as exc:
                        raise ValueError(f"{spec['file']} row {row_index}: {exc}") from exc
                    record["summary"].update(dataset=dataset, dataset_title=spec["title"])
                    records[ident] = record
                    row_index += 1
    return records, {"source": source, "revision": digest.hexdigest(), "title": title,
                     "source_url": source, "review_labels": ["benign", "scheming", "uncertain"], **BENCHMARK_LABELS,
                     "note": "Labels supplied by the author release. These files have no release splits. "
                             "Exact identity with the paper’s experimental inputs is unverified."}


def read_ids(path):
    """IDs by file suffix: .json arrays, .jsonl/.ndjson objects with "id", .csv/.tsv with an "id" column,
    and literal lines otherwise. Structured files are validated without a plain-text fallback."""
    import csv
    import io
    with Path(path).expanduser().open(encoding="utf-8-sig", newline="") as stream:
        text = stream.read()
    suffix = Path(path).suffix.lower()
    lines = re.split(r"\r\n|\r|\n", text)
    if suffix not in (".json", ".jsonl", ".ndjson", ".csv", ".tsv"):
        # Only newline delimiters are removed. Whitespace and Unicode line
        # separators within a line belong to the ID.
        ids = [line for line in lines if line != ""]
        if not ids:
            raise ValueError(f"{path} lists no IDs")
        return ids
    if not text.strip():
        raise ValueError(f"{path} lists no IDs")
    if suffix == ".json":
        ids = json.loads(text)
        if not isinstance(ids, list) or not all(isinstance(i, (str, int)) or isinstance(i, float) and math.isfinite(i) for i in ids):
            raise ValueError(f"{path}: a JSON array of IDs must hold strings or numbers")
        return [str(i) for i in ids]
    if suffix in (".jsonl", ".ndjson"):
        rows = [json.loads(line) for line in lines if line.strip(" \t")]
        if not all(isinstance(row, dict) for row in rows):
            raise ValueError(f'{path}: JSON Lines rows must be objects with an "id" field')
        missing = sum("id" not in row for row in rows)
        if missing:
            raise ValueError(f"{path}: {missing} JSON Lines rows have no \"id\" field")
        return [str(row["id"]) for row in rows]
    rows = list(csv.DictReader(io.StringIO(text, newline=""), delimiter="\t" if suffix == ".tsv" else ","))
    if not rows or "id" not in rows[0]:
        raise ValueError(f"{path}: a CSV of IDs needs an \"id\" column")
    return [row["id"] for row in rows]


def keep_ids(records, meta, ids):
    """The records whose source ID (or Loupe ID) is listed, and the collection's metadata with the selection noted.
    The review revision is unchanged, so reviews made on the selection also show on the full collection."""
    wanted = set(ids)
    kept = {ident: r for ident, r in records.items() if r["summary"]["source_id"] in wanted or ident in wanted}
    found = {r["summary"]["source_id"] for r in kept.values()} | set(kept)
    missing = len(wanted - found)
    if not kept:
        raise ValueError(f"None of the {len(wanted):,} listed IDs are in this dataset")
    note = f"Showing {len(kept):,} of {len(records):,} records, chosen by an ID list"
    note += f"; {missing:,} listed IDs are not in the dataset." if missing else "."
    meta = {**meta, "title": f"{meta['title']} · {len(kept):,} listed", "note": " ".join(filter(None, [note, meta.get("note")]))}
    if len(kept) != len(records):
        from loupe_core.runs.experiment import subset_metadata
        meta = subset_metadata(meta)
    trajectory_pairs.clear_missing_twins(kept)
    return kept, meta, missing


def open_uploaded(files, columns=None, preview=False):
    """Use the local loader for uploads; stage bytes under safe, original basenames."""
    import tempfile
    from loupe_core.datasets.opening import open_files

    if not files:
        raise ValueError("Choose at least one file")
    if columns is not None and not isinstance(columns, dict):
        raise ValueError("Column mappings must be an object keyed by file name")
    names = [Path(name).name for name, _ in files]
    if len(set(names)) != len(names):
        raise ValueError("Each file can be opened only once; choose distinct file names")
    with tempfile.TemporaryDirectory(prefix="loupe-import-") as directory:
        paths = []
        for name, (_, raw) in zip(names, files):
            if not data_suffix(name) and Path(name).suffix.lower() not in (".yaml", ".yml"):
                raise ValueError(f"Unsupported file {name!r}; choose CSV, TSV, JSON, JSONL/NDJSON (also .gz), Parquet, or Inspect .eval")
            path = Path(directory) / name
            path.write_bytes(raw)
            paths.append(path)
        if columns and set(columns) - set(names):
            raise ValueError("Column mapping names must match uploaded files")
        if preview:
            from loupe_core.formats.delimited import preview as preview_table
            return {"files": [preview_table(path) for path in paths if data_suffix(path) in (".csv", ".tsv")]}
        return open_files(paths, columns=columns)


def uploaded_benchmark(files):
    """Keep the benchmark's release ordering and existing review identity."""
    from loupe_core.formats.benchmark import DATASETS

    if not files:
        raise ValueError("Choose at least one file")
    by_file = {spec["file"]: dataset for dataset, spec in DATASETS.items()}
    contents = {by_file[name]: raw for name, raw in files}
    if len(contents) < len(files):
        raise ValueError("Each benchmark file can be opened only once")
    # Release order, so opening all three gives the same collection as --benchmark all.
    sources = [(dataset, contents[dataset]) for dataset in DATASETS if dataset in contents]
    title = "Scheming monitor benchmark" if len(sources) == len(DATASETS) else \
        " + ".join(DATASETS[dataset]["title"] for dataset, _ in sources)
    return benchmark_collection(sources, title)
