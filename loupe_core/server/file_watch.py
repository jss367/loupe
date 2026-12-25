"""Noticing that the files of the open dataset changed on disk, and reloading them.

Loupe watches a dataset it read from paths on this computer: files named with --conversations, a local location
given to `loupe.py open`, a catalog entry whose location is local, and a recent dataset of those kinds. Files
chosen or dropped in the browser are staged in a temporary directory that is deleted once they load, so nothing
is left to watch. Hugging Face, GitHub, S3, and benchmark sources are not watched, except for the local table a
catalog entry adds per-record fields from, and its local dataset card and the map files the card's named splits read.

Nothing runs in the background. A page asks for the state, and only then are the files checked, by size and
modification time, so watching costs nothing while no page is open.

A dataset's review identity (its revision) is a digest of its files' bytes, so a file that grows would get a new
one each time, and reviews, bookmarks, and annotation layers saved for it would stop showing. Appending records
leaves the records already read where they were, with the same IDs, so the revision is kept instead while the
files only grow. Since the last load, every file but the last must keep its bytes, the last must keep its bytes
as the start of its new contents, and any new file must sort after the others; growing an earlier file would
move the IDs of the records after it. The revision a source first opened with, and the files as they were at its
last load, are kept in a small file beside the recent list, so opening the grown files again later, even after a
restart, finds the same reviews. Files changed in any other way start a new revision. Only JSON Lines files are
kept this way, so other files are never read twice to compare them. Their loaders leave out a last line that does
not parse yet; a CSV or TSV row written partway can already parse as a whole row, and finishing it would change
a record under the same revision and ID.

Three checks keep a kept revision from naming other records:

- A load with no records keeps no revision and forgets the one it had. Every empty file has the same bytes, so
  a revision kept from one would be shared by every dataset first opened before its first record was written.
- Grown files keep the revision only when the records of the last load are still the first records, with the
  same IDs. Some formats order their records by something other than their place in the file, such as the time
  a trace started, and a line added at the end can then move the records before it to other IDs. Only loads
  without an ID list check and save the IDs: one with an ID list shares its revision with the full dataset but
  shows only some of its records, so it keeps the IDs the last full load saved for the next one to check.
- A revision is kept while the files grow for one dataset only. Two files that first opened with the same bytes
  share a revision, as any two copies do. Once one of them has kept it while growing, the other starts a
  revision of its own when it grows, because its new records are not the first one's.
"""
import contextlib
import hashlib
import json
import os
import tempfile
import threading
import time
from pathlib import Path
from types import ModuleType

fcntl: ModuleType | None
try:
    import fcntl
except ImportError:  # Windows has no flock.
    fcntl = None

FORMAT = "loupe.revisions.v1"
LIMIT = 200
CHUNK = 1024 * 1024
# Formats a running job can add records to by appending lines, whose loaders wait for an unfinished last line.
APPENDABLE = (".jsonl", ".ndjson")
# The revision of a file with no bytes. A revision file written before empty loads stopped being kept can hold it.
EMPTY = hashlib.sha256(b"").hexdigest()
# Every open reader asks for the state every few seconds, so one check serves all of them for this long.
CHECK_SECONDS = 1.0


def watched(source, catalogs):
    """What a recent-style source reads from this computer, or None when it reads something else:
    {"roots": data files or folders, "others": a dataset card, an ID list, or a fields table,
    "excluded": files in the folders that are not data, "key": the anchor's key}.
    The key names the data and the options that decide their records and revision (columns and split), so the
    same files opened from the command line, by location, or from a catalog entry share one anchor."""
    from loupe_core.datasets.cards import card_map_paths
    from loupe_core.datasets.catalog import Catalog
    from loupe_core.datasets.entry_rows import fields_path
    from loupe_core.datasets.locations import kind as location_kind
    from loupe_core.formats.conversations import json_safe
    from loupe_core.server.recent import source_id
    others = [Path(str(source["ids"])).expanduser()] if source.get("ids") else []
    found, options, excluded = source.get("kind"), {}, []
    if found == "files":
        roots = [Path(str(path)).expanduser() for path in source.get("paths") or []]
        options = {"columns": source.get("columns")}
        # A dataset card given with the files is watched as a root; the map files its named splits read are too.
        for root in roots:
            if root.suffix.lower() in (".yaml", ".yml"):
                others.extend(card_map_paths(root))
    elif found == "location":
        location = source.get("location")
        if not (isinstance(location, str) and location_kind(location) == "local"):
            return None
        roots, options = [Path(location).expanduser()], {"split": source.get("split")}
    elif found == "catalog":
        path = Path(str(source.get("catalog"))).expanduser().resolve()
        catalog = next((served for served in catalogs if served.path == path), None) or Catalog(path)
        entry = catalog.entry(source.get("name"))
        options = {"columns": entry.get("columns"), "split": entry.get("split")}
        if location_kind(entry["location"]) == "local":
            roots = [(catalog.base / Path(entry["location"]).expanduser()).resolve()]
        elif entry.get("fields") or entry.get("card"):
            # A remote dataset's local fields table, card, and map files are still read from this computer.
            roots, options = [], {**options, "location": entry["location"]}
        else:
            return None
        if entry.get("card"):
            card = (catalog.base / Path(entry["card"]).expanduser()).resolve()
            # The card, and the map files its named splits read, decide what the reader shows too.
            others.extend([card, *card_map_paths(card)])
        if entry.get("fields"):
            # Checked as a dependency, but never read as records, even when kept inside the data's folder.
            others.append(fields_path(entry["fields"], catalog.base))
            excluded.append(others[-1])
    else:
        return None
    key = {"roots": [str(root.resolve()) for root in roots],
           **{name: value for name, value in options.items() if value is not None}}
    return {"roots": roots, "others": others, "excluded": excluded, "key": source_id(json_safe(key))}


def scan(found):
    """(data files in the order the loaders read them, every file to check, the paths that are missing)."""
    from loupe_core.datasets.locations import local_files
    from loupe_core.formats.data_formats import data_suffix
    data, checked, missing = [], [], []
    excluded = set(found.get("excluded") or [])
    for root in found["roots"]:
        if root.is_dir():
            files = [path for path in local_files(root) if data_suffix(path) and path.resolve() not in excluded]
        elif root.is_file():
            files = [root] if data_suffix(root) else []
            if not files:
                checked.append(root)  # A dataset card given with the files.
        else:
            missing.append(root)
            continue
        data.extend(files)
        checked.extend(files)
    for path in found["others"]:
        (checked if path.is_file() else missing).append(path)
    return data, checked, missing


def signature(found):
    """What changes when any file the source reads is written, added, or removed: each file's path, size,
    and modification time, and each missing path."""
    _, checked, missing = scan(found)
    stats = []
    for path in checked:
        try:
            stat = path.stat()
            stats.append((str(path), stat.st_size, stat.st_mtime_ns))
        except OSError:
            stats.append((str(path), None, None))
    return tuple(stats), tuple(str(path) for path in missing)


def digest(path, prefix=None):
    """(size, SHA-256 of the whole file, SHA-256 of its first `prefix` bytes or None when it is shorter)."""
    total, size, head = hashlib.sha256(), 0, None
    with path.open("rb") as stream:
        if prefix is not None:
            while size < prefix and (chunk := stream.read(min(CHUNK, prefix - size))):
                total.update(chunk)
                size += len(chunk)
            head = total.hexdigest() if size == prefix else None
        for chunk in iter(lambda: stream.read(CHUNK), b""):
            total.update(chunk)
            size += len(chunk)
    return size, total.hexdigest(), head


def grew(anchor, data):
    """Whether the data files hold the anchor's files followed by more: the same files first, each unchanged but the
    last, which may have grown at its end, and new files after them. Their states, [path, size, SHA-256], either way.
    A missing or unreadable file raises the OSError that the load would."""
    old = anchor["files"] if anchor else []
    states, kept = [], bool(old) and [str(path) for path in data[:len(old)]] == [entry[0] for entry in old]
    for index, path in enumerate(data):
        prefix = old[index][1] if kept and index == len(old) - 1 else None
        size, whole, head = digest(path, prefix)
        states.append([str(path), size, whole])
        if kept and index < len(old) - 1:
            kept = (size, whole) == (old[index][1], old[index][2])
        elif kept and index == len(old) - 1:
            kept = head == old[index][2]
    return bool(kept), states


def id_state(ids):
    """[how many record IDs, SHA-256 of them in order]: enough to tell later whether the same records still come
    first, without keeping every ID of a large dataset."""
    return [len(ids), hashlib.sha256("\0".join(ids).encode("utf-8", "surrogatepass")).hexdigest()]


def starts_with(anchor, ids):
    """Whether the records of the anchor's load are still the first records, under the same IDs. Every loader
    numbers its records by position, so this is also whether each of those IDs is still present. An anchor
    written before IDs were kept cannot be checked, and is trusted for the one load that adds them."""
    known = anchor.get("ids")
    return known is None or id_state(ids[:known[0]]) == known


class Anchors:
    """The revision each watched source first opened with, and its files and record IDs as they were at its last
    load, by source: {"revision", "files": [[path, size, SHA-256]], "ids": [count, SHA-256] of the last load without
    an ID list, "kept": true once the revision was kept while the files grew}. Kept in a JSON file when given a path, else only in memory. A failed
    write is dropped: keeping the revision must never stop a dataset from opening."""

    def __init__(self, path=None, limit=LIMIT):
        self.path = None if path is None else Path(path).expanduser()
        self.limit = limit
        self.lock = threading.Lock()
        self.memory: dict[str, dict] = {}

    @contextlib.contextmanager
    def locked(self):
        """Hold the anchors for one change, against this server's other threads and against other servers,
        which share the file: an exclusive lock on its directory, as the recent list takes. Where no such lock
        can be taken, only this server's threads are kept apart."""
        with self.lock:
            handle = None
            try:
                if fcntl is not None and self.path is not None:
                    self.path.parent.mkdir(parents=True, exist_ok=True)
                    handle = os.open(self.path.parent, os.O_RDONLY)
                    fcntl.flock(handle, fcntl.LOCK_EX)
            except OSError:
                pass
            try:
                yield
            finally:
                if handle is not None:
                    os.close(handle)  # Closing releases the lock.

    def read(self):
        if self.path is None:
            return dict(self.memory)
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        sources = data.get("sources") if isinstance(data, dict) else None
        return {key: value for key, value in sources.items() if valid(value)} if isinstance(sources, dict) else {}

    def get(self, key):
        with self.lock:
            return self.read().get(key)

    def kept_elsewhere(self, key, revision, first):
        """Whether another source, whose first data file is not `first`, has kept this revision while its files
        grew. Sources that read the same files, as with different splits, start with the same file."""
        with self.lock:
            return any(other != key and anchor["revision"] == revision and anchor.get("kept")
                       and anchor["files"][:1] and anchor["files"][0][0] != first
                       for other, anchor in self.read().items())

    def put(self, key, anchor):
        """Save the source's anchor, or forget it when given None."""
        with self.locked():
            sources = self.read()
            if sources.pop(key, None) is None and anchor is None:
                return
            if anchor is not None:
                sources[key] = anchor
            sources = dict(list(sources.items())[-self.limit:])
            if self.path is None:
                self.memory = sources
                return
            temporary = None
            try:
                self.path.parent.mkdir(parents=True, exist_ok=True)
                with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=self.path.parent, prefix=".loupe-revisions-",
                                                 delete=False) as output:
                    temporary = Path(output.name)
                    json.dump({"format": FORMAT, "sources": sources}, output, ensure_ascii=False)
                temporary.replace(self.path)
            except OSError as error:
                print(f"Cannot save the dataset revisions at {self.path}: {error}", flush=True)
            finally:
                if temporary is not None:
                    temporary.unlink(missing_ok=True)


def valid(anchor):
    if not (isinstance(anchor, dict) and isinstance(anchor.get("revision"), str) and isinstance(anchor.get("files"), list)
            and all(isinstance(entry, list) and len(entry) == 3 and isinstance(entry[0], str) and isinstance(entry[1], int)
                    and isinstance(entry[2], str) for entry in anchor["files"])):
        return False
    ids = anchor.get("ids")
    if ids is None:
        # Written before record IDs were kept. One from a file that first opened empty names every such file.
        return anchor["revision"] != EMPTY
    return (isinstance(ids, list) and len(ids) == 2 and isinstance(ids[0], int) and not isinstance(ids[0], bool)
            and ids[0] > 0 and isinstance(ids[1], str))


class Watch:
    """The files one open collection was read from: what they were when it last loaded, and how to load them again."""

    def __init__(self, source, catalogs, anchors, loader, found):
        self.source, self.catalogs, self.loader, self.found = source, list(catalogs), loader, found
        self.anchors = anchors if anchors is not None else Anchors()
        self.loaded = None  # The signature of the files when the collection last loaded.
        self.failed = None  # (signature, message) of the last reload that failed.
        self.version = 0
        self.lock = threading.Lock()
        self.checked = (0.0, None)

    @classmethod
    def of(cls, source, catalogs, anchors, loader):
        """A watch for a recent-style source read from files on this computer, reloaded by calling `loader`,
        or None for any other source."""
        if not isinstance(source, dict):
            return None
        try:
            found = watched(source, catalogs)
        except (OSError, ValueError, KeyError, TypeError):
            return None
        return None if found is None else cls(source, catalogs, anchors, loader, found)

    def load(self, loader=None):
        """Load the collection, by `loader` or else as it first loaded: (records, meta). Its revision is the
        anchor's while the files only grew since its last load and the records it had kept their IDs, and else
        becomes the new anchor. A load with no records has no anchor."""
        from loupe_core.server.recent import Missing, short
        try:
            found = watched(self.source, self.catalogs) or self.found
        except (OSError, ValueError, KeyError, TypeError):
            found = self.found  # The loader says what is wrong, as when a catalog no longer lists the entry.
        # The signature and digests come first, so a write during the load shows as a change afterward.
        before = signature(found)
        # A missing card or ID list is left to the loader, which names what it was for.
        missing = [root for root in found["roots"] if not root.exists()]
        if missing:
            raise Missing(f"No file or folder is at {short(missing[0])}. It may have been moved, renamed, or deleted.")
        data = scan(found)[0]
        from loupe_core.formats.data_formats import data_suffix
        appendable = bool(data) and all(data_suffix(path) in APPENDABLE for path in data)
        anchor = self.anchors.get(found["key"]) if appendable else None
        kept, states = grew(anchor, data) if appendable else (False, [])
        held = anchor if kept else None  # The anchor whose revision this load keeps, unless a check below fails.
        records, meta = (loader or self.loader)()
        if appendable and not records:
            self.anchors.put(found["key"], None)
        elif appendable:
            # An ID list shows only some records, under an anchor its source shares with the full dataset, so
            # its records cannot tell whether the full dataset's moved; that is checked by the loads without one.
            selected = bool(self.source.get("ids"))
            ids = None if selected else id_state(list(records))
            # The same bytes give the same records, so only grown files can have moved them. A changed ID list
            # or fields table shows other records without moving any.
            if held and not selected and states != held["files"] and not starts_with(held, list(records)):
                held = None
            if selected and held:
                ids = held.get("ids")  # The full dataset's IDs, still to be checked when it next loads.
            # The loader's revision is the one of the bytes, so a different one was kept while the files grew.
            grown = held is not None and meta["revision"] != held["revision"]
            if held and grown and self.anchors.kept_elsewhere(found["key"], held["revision"], states[0][0]):
                held, grown = None, False
            if held:
                meta = {**meta, "revision": held["revision"]}
            self.anchors.put(found["key"], {"revision": meta["revision"], "files": states,
                                            **({"ids": ids} if ids is not None else {}),
                                            **({"kept": True} if grown else {})})
        self.found, self.loaded, self.failed = found, before, None
        self.version += 1
        self.checked = (0.0, None)
        return records, {**meta, "files_version": self.version}

    def fail(self, message):
        """Remember a failed reload, so the pages say why until the files change again."""
        self.failed = signature(self.found), message

    def changed(self):
        return signature(self.found) != self.loaded

    def status(self):
        """Whether the files changed since the collection loaded, checked at most once a second for every page."""
        at, found = self.checked
        if found is None or time.monotonic() - at >= CHECK_SECONDS:
            found = signature(self.found)
            self.checked = time.monotonic(), found
        error = self.failed[1] if self.failed and self.failed[0] == found else None
        return {"watched": True, "changed": found != self.loaded, "version": self.version, "error": error}
