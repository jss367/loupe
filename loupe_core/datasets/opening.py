"""Opening datasets as Loupe collections: a catalog entry, a location no catalog lists,
or a set of local data files. An entry's card, added fields, and drop rules apply as it opens.
"""
import json
import os
import re
from pathlib import Path

from loupe_core.datasets import named_splits
from loupe_core.datasets.cards import entry_card, registry_metadata
from loupe_core.datasets.entry_rows import add_fields, drop_rows, entry_table
from loupe_core.datasets.locations import digest_files, github_data, kind, local_files, normalize_location, s3_download

from loupe_core.formats.data_formats import JSON_SUFFIXES, data_suffix, data_stem


def load_entry(entry, base, data_dir):
    """The records and metadata at an entry's location, before the collection is titled.
    The entry's drop rules have left their rows out, and the metadata counts them as dropped."""
    from loupe_core.formats.dataset_loaders import load_hf
    location, revision = entry["location"], entry.get("revision")
    # The card is read first, so a missing or invalid one is reported before a long load.
    card = entry_card(entry, base)
    found = kind(location)
    columns = {"*": entry["columns"]} if entry.get("columns") is not None else None
    if found == "hf":
        records, meta = load_hf(location, data_dir / "hf", revision, entry.get("split"), columns=columns,
                                inspect_manifest=entry.get("inspect_manifest"))
    elif found == "github":
        data = github_data(location, revision, data_dir / "github")
        records, meta = open_files(data["paths"], entry.get("split"), columns=columns)
        meta = {**meta, "source_url": data["url"]}
    elif found in ("local", "s3"):
        if found == "s3":
            path = s3_download(location, data_dir / "s3")
        else:
            path = (base / Path(location).expanduser()).resolve()
        # A fields table kept beside the data is joined to the records, not read as more of them.
        table = entry_table(entry, base)
        records, meta = open_files([p for p in local_files(path) if data_suffix(p) and p.resolve() != table],
                                   entry.get("split"), columns=columns)
    else:
        raise ValueError(f"Loupe cannot open {location}; only Hugging Face, GitHub, S3, and local locations open")
    if entry.get("fields"):
        # Added fields come first, so the drop rules can name them. The review revision stays the same.
        _, note = add_fields(records, entry["fields"], base)
        meta = {**meta, "note": " ".join(filter(None, [meta.get("note"), note]))}
    if entry.get("drop"):
        # The review revision stays the same, so reviews made with the rules also show without them.
        total = len(records)
        records, dropped = drop_rows(records, entry["drop"])
        if dropped:
            from loupe_core.runs.experiment import subset_metadata
            meta = subset_metadata(meta)
        note = f"Left out {dropped:,} of {total:,} rows by the catalog entry's drop rules."
        meta = {**meta, "dropped": dropped, "note": " ".join(filter(None, [meta.get("note"), note]))}
    # The card's named splits are checked against the rows the drop rules kept.
    return records, named_splits.apply(records, {**meta, "dataset_location": str(path) if found == "local" else location,
                                                 **({"registry_card": card} if card else {})})


def open_entry(entry, base, data_dir):
    """Load a catalog entry as a Loupe collection: (records, meta)."""
    records, meta = load_entry(entry, base, data_dir)
    note = f"Opened from the catalog entry {entry['name']}. {meta.get('note') or ''}".strip()
    return records, {**meta, "title": entry["name"], "note": note}


def open_location(location, revision, split, data_dir):
    """Load a location that no catalog lists, as the command line does: (records, meta).
    No catalog file anchors a relative path, so a local location must be absolute."""
    # catalog.py imports this module, so the catalog's entry check is imported when it is needed.
    from loupe_core.datasets.catalog import clean_entry
    if not isinstance(location, str) or not location.strip():
        raise ValueError("Give a location to open")
    location, named = normalize_location(location)
    if kind(location) == "local" and not Path(location).expanduser().is_absolute():
        raise ValueError(f"Give the full path to {location}")
    # Named for the location's last part, as the catalog page names a new dataset.
    name = ([part for part in re.split(r"[/\\]", re.split(r"[?#]", location)[0]) if part] or [location])[-1]
    entry = clean_entry({"name": name, "location": location, "revision": revision or named, "split": split})
    records, meta = load_entry(entry, Path("/"), data_dir)
    return records, {**meta, "title": name, "note": f"Opened from {location}. {meta.get('note') or ''}".strip()}


def open_files(paths, split=None, columns=None):
    """Local data files as one collection: conversation JSON, benchmark Parquet, or any table of chats."""
    cards = [p for p in paths if Path(p).suffix.lower() in (".yaml", ".yml")]
    if cards:
        if len(cards) != 1 or len(paths) == 1:
            raise ValueError("Open one registry card together with its dataset files")
        card = registry_metadata(Path(cards[0]))
        records, meta = open_files([p for p in paths if p != cards[0]], split, columns)
        return records, named_splits.apply(records, {**meta, "registry_card": card})
    from loupe_core.formats.benchmark import DATASETS
    from loupe_core.formats.conversations import ConversationFormatError, conversation_collection
    from loupe_core.formats.dataset_loaders import uploaded_benchmark
    from loupe_core.formats.inspect_logs import InspectLogError
    from loupe_core.formats.preferences import PreferenceFormatError

    if not paths:
        raise ValueError("No CSV, TSV, JSON, JSON Lines, Parquet, or Inspect .eval files to open")
    if all(data_suffix(p) in JSON_SUFFIXES for p in paths):
        # A split selects files by their names, as it does for tables, so the same rows open in either format.
        chosen = [path for _, _, path in split_files(paths, split)[0]] if split else paths
        try:
            return conversation_collection([(p.name, p.read_bytes()) for p in chosen])
        except ConversationFormatError as conversation_error:
            # Not Loupe's conversation format; try reading each row as a chat.
            try:
                return table_collection(paths, split, columns)
            except (PreferenceFormatError, InspectLogError):
                raise
            except ValueError:
                raise conversation_error from None
    benchmark_files = {spec["file"] for spec in DATASETS.values()}
    if all(p.name in benchmark_files for p in paths):
        return uploaded_benchmark([(p.name, p.read_bytes()) for p in paths])
    if any(p.name in benchmark_files for p in paths):
        raise ValueError("Open benchmark release files separately from other datasets to preserve their labels and review identity")
    return table_collection(paths, split, columns)


def split_files(paths, split=None):
    """Data files as (split, display name, path), and the directory they share. A file's split comes
    from its name, as on the Hub. With `split`, only the files in that split are kept."""
    from loupe_core.formats.hf import split_name
    from loupe_core.formats.inspect_logs import is_inspect_log

    root = os.path.commonpath([str(p.parent) for p in paths])
    files = []
    for path in paths:
        display = path.relative_to(root).as_posix()
        name = "all" if path.suffix.lower() == ".eval" else split_name(display)
        if split and path.suffix.lower() == ".json":
            # Inspect samples have epochs, not train/test splits. Recognize the
            # JSON form before file selection, as well as the .eval extension.
            try:
                if is_inspect_log(json.loads(path.read_text(encoding="utf-8"))):
                    name = "all"
            except ValueError:
                pass  # A JSON Lines file follows the ordinary filename convention.
        files.append((name, display, path))
    if split:
        files = [file for file in files if file[0] == split]
        if not files:
            raise ValueError(f"No files in split {split!r}")
    return files, root


def table_collection(paths, split=None, columns=None):
    from loupe_core.formats.conversations import CONVERSATIONS_SOURCE
    from loupe_core.formats.dataset_loaders import table_records

    files, root = split_files(paths, split)
    mappings: dict[str, dict] = {}
    records, choices, labels = table_records(files, columns=columns, mappings=mappings)
    identity, _ = digest_files([p for _, _, p in files], Path(root))
    from loupe_core.formats.delimited import revision_for as columns_revision
    identity = columns_revision(identity.removeprefix("sha256:"), mappings)
    from loupe_core.formats.preferences import revision_for
    return records, {"source": CONVERSATIONS_SOURCE, "revision": revision_for(records, identity.removeprefix("sha256:")),
                     "title": " + ".join(dict.fromkeys(data_stem(p) for p in paths)), "source_url": None, "audit_examples": False,
                     "note": f"Loaded {len(files)} data file{'s' if len(files) != 1 else ''}.",
                     "review_labels": choices, **labels}
