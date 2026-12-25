"""Named splits: subsets of a dataset that its card records under `derived_splits`.

An experiment often draws a named subset of a dataset, such as a test sample, an evaluation selection, or a
train and validation cut, and writes down which rows it took in a map file. A dataset card lists those subsets:

    derived_splits:
      - id: heldout-sample
        handle: SS-heldout
        name: Held-out sample
        file: splits/heldout-sample.csv
        parts: {test: 200}

Each split needs a `handle` or an `id` (the handle defaults to the id), without a colon, and a `file`. `name`, `made_by`,
`purpose`, `method`, `source`, and `unit` are optional text, and `parts` maps each part's name to the number
of rows the split expects in it. The map file is a CSV with an `id` column, the row's ID in the dataset, and a
`part` column, such as test or train, with one row per item. An optional `split` column names the dataset's own
split, which tells apart rows whose ID repeats across the dataset's splits. Other columns are ignored.

A relative `file` is looked for from the card's folder first and then from each folder above it, and the first
file that exists is used, since cards often live in a folder of their own beside the folders their maps are in.
An absolute path is used as written.

Map files are read only when a split is checked or shown, and kept while their size and modification time stay
the same. A map that is missing or malformed is that split's error; it never stops the dataset from opening.
"""
import csv
import datetime
import hashlib
import io
import threading
from collections import Counter
from pathlib import Path

TEXT_KEYS = ("id", "handle", "name", "made_by", "purpose", "method", "file", "source", "unit")
# How many missing IDs a check names, so the page can show a few without listing thousands.
SAMPLE = 5
_maps: dict[str, tuple[tuple[int, int], dict]] = {}
_maps_lock = threading.Lock()


def _text(value, where):
    """A card value as text: a string, a number, or a YAML date, which an unquoted 2026-11-09 reads as."""
    if isinstance(value, bool) or not isinstance(value, (str, int, float, datetime.date)):
        raise ValueError(f"{where} must be text")
    text = value.isoformat() if isinstance(value, datetime.date) else str(value)
    return text.strip()


def validate(raw):
    """A card's derived_splits as a list of mappings with their text fields stripped and `handle` filled in.
    A card without the key has none. Raises ValueError for a split the card does not describe well enough."""
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise ValueError("Registry derived_splits must be a list")
    splits, handles = [], set()
    for index, entry in enumerate(raw, 1):
        if not isinstance(entry, dict):
            raise ValueError(f"Registry derived split {index} must be a mapping")
        split = {}
        for key in TEXT_KEYS:
            if entry.get(key) is not None:
                text = _text(entry[key], f"Registry derived split {index}'s {key}")
                if text:
                    split[key] = text
        split["handle"] = split.get("handle") or split.get("id")
        if not split["handle"]:
            raise ValueError(f"Registry derived split {index} needs a handle or an id")
        where = f"Registry derived split {split['handle']}"
        # The reader's filter names a part as HANDLE:PART, so only a handle without a colon reads one way.
        if ":" in split["handle"]:
            raise ValueError(f"{where}'s handle must not contain a colon")
        if not split.get("file"):
            raise ValueError(f"{where} needs a file, the map of its rows")
        if split["handle"] in handles:
            raise ValueError(f"Two registry derived splits have the handle {split['handle']}; handles must be unique")
        handles.add(split["handle"])
        parts = entry.get("parts")
        if parts is not None:
            if not isinstance(parts, dict):
                raise ValueError(f"{where}'s parts must map each part to its expected count")
            counts = {}
            for part, count in parts.items():
                name = _text(part, f"{where}'s part names")
                if isinstance(count, bool) or not isinstance(count, int) or count < 0:
                    raise ValueError(f"{where}'s part {name} must have a whole, non-negative count")
                counts[name] = count
            split["parts"] = counts
        splits.append(split)
    return splits


def candidates(file, card_dir):
    """Where a split's map file may be, nearest first: an absolute path as written, and a relative one in the
    card's folder and each folder above it."""
    path = Path(file).expanduser()
    if path.is_absolute():
        return [path]
    return [folder / path for folder in (card_dir, *card_dir.parents)]


def watched_paths(file, card_dir):
    """The paths whose change can change which map file a split reads: each candidate up to the one found, or all
    of them while none exists, so creating a missing map is noticed."""
    paths = []
    for path in candidates(file, card_dir):
        paths.append(path)
        if path.is_file():
            break
    return paths


def resolve(file, card_dir):
    """The map file for a split, or None when there is none: an absolute path as written, and a relative one from
    the card's folder or the nearest folder above it that has it."""
    found = next((path for path in candidates(file, card_dir) if path.is_file()), None)
    if found is None or Path(file).expanduser().is_absolute():
        return found
    return found.resolve()


def describe(splits, card_dir):
    """Each split with where its map file is: `path` when one was found, else an `error` that says where Loupe looked."""
    described = []
    for split in splits:
        path = resolve(split["file"], card_dir)
        if path is None:
            where = "as written" if Path(split["file"]).expanduser().is_absolute() else \
                f"in {card_dir} or any folder above it"
            described.append({**split, "path": None, "error": f"No map file {split['file']} {where}"})
        else:
            described.append({**split, "path": str(path)})
    return described


def read_map(path):
    """A map file's rows as (id, part, split or None), its rows per part in the order the parts first appear, and
    its SHA-256. Kept while the file's size and modification time stay the same. Raises ValueError when the file
    cannot be read or lacks the id and part columns."""
    path = Path(path)
    try:
        stat = path.stat()
    except OSError as exc:
        raise ValueError(f"Cannot read {path.name}: {exc.strerror or exc}") from None
    key, version = str(path), (stat.st_mtime_ns, stat.st_size)
    with _maps_lock:
        cached = _maps.get(key)
        if cached and cached[0] == version:
            return cached[1]
    try:
        raw = path.read_bytes()
        text = raw.decode("utf-8-sig")
    except OSError as exc:
        raise ValueError(f"Cannot read {path.name}: {exc.strerror or exc}") from None
    except UnicodeDecodeError:
        raise ValueError(f"{path.name} is not UTF-8 text") from None
    delimiter = "\t" if path.suffix.lower() == ".tsv" else ","
    try:
        reader = csv.DictReader(io.StringIO(text, newline=""), delimiter=delimiter, strict=True)
        columns = [str(name).strip() for name in reader.fieldnames or []]
        if "id" not in columns or "part" not in columns:
            raise ValueError(f"{path.name} needs id and part columns; it has {', '.join(columns) or 'none'}")
        repeated = [name for name in ("id", "part", "split") if columns.count(name) > 1]
        if repeated:
            raise ValueError(f"{path.name} has more than one {', '.join(repeated)} column")
        reader.fieldnames = columns
        rows = []
        for line, row in enumerate(reader, 2):
            ident, part = (row.get("id") or "").strip(), (row.get("part") or "").strip()
            if not ident or not part:
                raise ValueError(f"{path.name} line {line} needs an id and a part")
            rows.append((ident, part, (row.get("split") or "").strip() or None))
    except csv.Error as exc:
        raise ValueError(f"{path.name} is not a readable CSV file: {exc}") from None
    found = {"rows": rows, "parts": dict(Counter(part for _, part, _ in rows)), "sha256": hashlib.sha256(raw).hexdigest()}
    with _maps_lock:
        _maps[key] = (version, found)
    return found


def with_map(split):
    """(split, the map file as read_map reads it, or None). The split gains `map`, its rows and rows per part,
    or an `error` that says why its map file cannot be read."""
    if split.get("path") is None:
        return split, None
    try:
        found = read_map(split["path"])
    except ValueError as exc:
        return {**split, "error": str(exc)}, None
    return {**split, "map": {"rows": len(found["rows"]), "parts": found["parts"], "sha256": found["sha256"]}}, found


def with_maps(splits):
    """Each described split with its map's size, or the error that says why its map file cannot be read."""
    return [with_map(split)[0] for split in splits]


def check(splits, records):
    """Splits checked against loaded records: (splits, membership). Each split whose map reads gains `check`:
    how many map rows match a record, how many match none, how many match records in several of the dataset's
    splits without a `split` column to choose, and how many name a record an earlier row already named, with the
    matched rows per part. A map ID matches a record's source ID, or its Loupe ID when no source ID matches.
    Membership maps each matched record's ID to its [handle, part] pairs, for the reader's filter."""
    by_source: dict[str, list[str]] = {}
    for ident, record in records.items():
        by_source.setdefault(str(record["summary"].get("source_id")), []).append(ident)
    membership: dict[str, list[list[str]]] = {}
    checked = []
    for split, found in map(with_map, splits):
        if found is None:
            checked.append(split)
            continue
        matched, missing, ambiguous, repeated = 0, [], 0, 0
        parts: Counter = Counter()
        seen = set()
        for ident, part, own_split in found["rows"]:
            candidates = by_source.get(ident) or ([ident] if ident in records else [])
            if own_split is not None:
                candidates = [c for c in candidates if str(records[c]["summary"].get("split")) == own_split]
            if not candidates:
                missing.append(ident)
                continue
            if len(candidates) > 1:
                ambiguous += 1
                continue
            record = candidates[0]
            if record in seen:
                repeated += 1
            seen.add(record)
            matched += 1
            parts[part] += 1
            pairs = membership.setdefault(record, [])
            if [split["handle"], part] not in pairs:
                pairs.append([split["handle"], part])
        checked.append({**split, "check": {"matched": matched, "missing": len(missing), "missing_ids": missing[:SAMPLE],
                                           "ambiguous": ambiguous, "repeated": repeated,
                                           "parts": {part: parts.get(part, 0) for part in found["parts"]},
                                           "map_sha256": found["sha256"]}})
    return checked, membership


def apply(records, meta):
    """The card's derived splits checked against the records, in meta["named_splits"], and each record's
    [handle, part] pairs in record["named_splits"], which the reader's Named split filter reads.
    meta is returned unchanged when its card names no splits."""
    card = meta.get("registry_card")
    splits = (card or {}).get("derived_splits")
    if not splits:
        return meta
    checked, membership = check(splits, records)
    for ident, record in records.items():
        if ident in membership:
            record["named_splits"] = membership[ident]
        else:
            record.pop("named_splits", None)
    card = {key: value for key, value in card.items() if key != "derived_splits"}
    return {**meta, "registry_card": card, "named_splits": checked}


def matches(record, wanted):
    """Whether a record is in the named split `wanted`: HANDLE:PART for one part, or HANDLE for every part.
    Handles have no colon, so the first colon in `wanted` ends the handle and a part may contain colons."""
    return any(wanted in (handle, f"{handle}:{part}") for handle, part in record.get("named_splits") or [])


def stored(checked):
    """The checks a count records in its stats, by handle."""
    return {split["handle"]: split["check"] for split in checked if "check" in split}
