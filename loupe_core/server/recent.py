"""The datasets and runs opened lately, kept so that one click opens any of them again.

Loupe lists only what it can open again by itself: files named by path, a catalog dataset, a location
given to `loupe.py open`, a Hugging Face dataset, a release directory, and a run that the Oversight work
index names. Files picked or dropped in the browser arrive without a path, so they are never listed.

The list holds local paths. It is one JSON file in the user's configuration directory, outside any
checkout, and nothing sends it anywhere.
"""
import contextlib
import hashlib
import json
import os
import tempfile
import threading
from datetime import datetime, timezone
from pathlib import Path
from types import ModuleType

fcntl: ModuleType | None
try:
    import fcntl
except ImportError:  # Windows has no flock.
    fcntl = None

FORMAT = "loupe.recent.v1"
KINDS = ("datasets", "runs")
LIMIT = 15


class Missing(ValueError):
    """What a recent item names is no longer there."""


def default_path(environ=os.environ):
    """$LOUPE_RECENT, or else recent.json beside the Oversight work index in ~/.config/loupe."""
    return Path(environ.get("LOUPE_RECENT") or Path.home() / ".config/loupe/recent.json").expanduser()


def compact(source):
    """A source without its unset fields, so the same dataset always gets the same ID."""
    return {key: value for key, value in source.items() if value is not None}


def source_id(source):
    return hashlib.sha256(json.dumps(source, sort_keys=True, ensure_ascii=True).encode()).hexdigest()[:16]


def short(path):
    """A path with the home directory written as ~."""
    text, home = str(path), str(Path.home())
    return "~" + text[len(home):] if text == home or text.startswith(home + os.sep) else text


def describe(source):
    """One line saying where a recent item comes from."""
    kind = source.get("kind")
    if kind == "files":
        paths = [str(path) for path in source.get("paths") or []]
        if len(paths) == 1:
            text = short(paths[0])
        else:
            text = f"{len(paths):,} files in {short(os.path.commonpath(paths))}" if paths else "No files"
    elif kind == "location":
        text = short(source.get("location"))
        text += f" · split {source['split']}" if source.get("split") else ""
        text += f" · revision {source['revision']}" if source.get("revision") else ""
    elif kind == "catalog":
        text = f"Catalog dataset in {short(source.get('catalog'))}"
    elif kind == "hf":
        text = f"Hugging Face · {source.get('dataset')}"
        text += f" · split {source['split']}" if source.get("split") else ""
        text += f" · revision {source['revision']}" if source.get("revision") else ""
        text += f" · first {source['limit']:,} rows" if isinstance(source.get("limit"), int) else ""
    elif kind == "benchmark":
        text = f"Benchmark release in {short(source.get('directory'))}"
    elif kind == "gloom":
        text = f"Gloom release in {short(source.get('directory'))}"
    elif kind == "work":
        text = f"Work index · {source.get('work')}"
    else:
        text = "Unknown source"
    return text + (f" · ID list {Path(source['ids']).name}" if source.get("ids") else "")


class Recents:
    """The file of recent items. Every change rereads it, so several servers can share one list.
    A missing or unreadable file is an empty list, and a failed write is dropped: remembering
    what was opened must never stop it from opening."""

    def __init__(self, path, limit=LIMIT):
        self.path = Path(path).expanduser()
        self.limit = limit
        self.lock = threading.Lock()

    @contextlib.contextmanager
    def locked(self):
        """Hold the list for one change, against this server's other threads and against other servers,
        which share the file: an exclusive lock on its directory. Where no such lock can be taken,
        only this server's threads are kept apart."""
        with self.lock:
            handle = None
            try:
                if fcntl is not None:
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
        """{kind: entries}, most recent first. Entries a hand edit left malformed are skipped."""
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            data = None
        lists: dict[str, list[dict]] = {kind: [] for kind in KINDS}
        if not isinstance(data, dict):
            return lists
        for kind in KINDS:
            seen = set()
            listed = data.get(kind)
            for entry in listed if isinstance(listed, list) else []:
                if not (isinstance(entry, dict) and isinstance(entry.get("source"), dict)
                        and isinstance(entry.get("title"), str) and isinstance(entry.get("opened"), str)):
                    continue
                try:
                    ident = source_id(entry["source"])
                except (TypeError, ValueError):
                    continue
                if ident not in seen:
                    seen.add(ident)
                    lists[kind].append({"id": ident, "source": entry["source"], "title": entry["title"], "opened": entry["opened"]})
            del lists[kind][self.limit:]
        return lists

    def write(self, lists):
        body = {"format": FORMAT, **{kind: [{key: entry[key] for key in ("source", "title", "opened")} for entry in lists[kind]]
                                     for kind in KINDS}}
        temporary = None
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            # The temporary file is readable by its owner only, and replacing keeps a reader from seeing half a list.
            # A title can hold half of a surrogate pair, which UTF-8 cannot encode; it is written as its \\uXXXX escape.
            with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", errors="backslashreplace", dir=self.path.parent,
                                             prefix=".loupe-recent-", delete=False) as output:
                temporary = Path(output.name)
                json.dump(body, output, ensure_ascii=False, indent=1)
            temporary.replace(self.path)
        except OSError as error:
            print(f"Cannot save the recent list at {self.path}: {error}", flush=True)
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)

    def add(self, kind, source, title, now=None):
        """Put an item first in its list, in place of any earlier entry for the same source."""
        source = compact(source)
        ident = source_id(source)
        opened = (now or datetime.now(timezone.utc)).isoformat(timespec="seconds")
        with self.locked():
            lists = self.read()
            entry ={"id": ident, "source": source, "title": str(title), "opened": opened}
            lists[kind] = [entry, *(item for item in lists[kind] if item["id"] != ident)][:self.limit]
            self.write(lists)

    def find(self, kind, ident):
        return next((entry for entry in self.read()[kind] if entry["id"] == ident), None)

    def remove(self, kind, ident=None, index=None):
        """Drop one item, or every item of the kind when no ID is given. Given a work index, clearing
        drops only what listing(index) shows, and keeps the runs of other indexes for their servers."""
        with self.locked():
            lists = self.read()
            if ident is None:
                kept = [entry for entry in lists[kind] if not shown(entry, kind, index)]
            else:
                kept = [entry for entry in lists[kind] if entry["id"] != ident]
            if len(kept) != len(lists[kind]):
                lists[kind] = kept
                self.write(lists)

    def listing(self, index=None):
        """What the pages show: each item's ID, name, where it comes from, and when it was last opened.
        Given the path of the work index a server reads, runs from any other index are left out,
        since the same work ID there may name another run or none."""
        lists = self.read()
        lists = {kind: [entry for entry in lists[kind] if shown(entry, kind, index)] for kind in KINDS}
        return {kind: [{"id": entry["id"], "title": entry["title"], "origin": origin(entry["source"]),
                        "opened": entry["opened"], "kind": entry["source"].get("kind"),
                        **({"work": entry["source"]["work"]} if isinstance(entry["source"].get("work"), str) else {})}
                       for entry in lists[kind]] for kind in KINDS}


def shown(entry, kind, index):
    """Whether a server reading the given work index lists the entry: a run from another index is not."""
    return index is None or kind != "runs" or entry["source"].get("kind") != "work" or entry["source"].get("index") == index


def origin(source):
    """describe(source), or a plain phrase for a source that a hand edit left unreadable."""
    try:
        return describe(source)
    except (TypeError, ValueError, KeyError, AttributeError):
        return "Unknown source"


def existing(path, what="file or folder"):
    """The path, once something is there. Recent items keep full paths, so nothing is resolved against a directory."""
    found = Path(str(path)).expanduser()
    if not found.is_absolute() or not found.exists():
        raise Missing(f"No {what} is at {short(found)}. It may have been moved, renamed, or deleted.")
    return found


def open_source(source, catalogs, data_dir):
    """Load the dataset a recent item names, the way it was first opened: (records, meta)."""
    from loupe_core.datasets.catalog import Catalog
    from loupe_core.datasets.locations import kind as location_kind
    from loupe_core.datasets.opening import open_entry, open_location
    from loupe_core.formats.dataset_loaders import keep_ids, load_benchmark, load_conversations, load_hf, load_records, read_ids

    kind = source.get("kind")
    ids = None if source.get("ids") is None else existing(source["ids"], "ID list")
    if kind == "files":
        paths = [existing(path) for path in source.get("paths") or []]
        columns = source.get("columns")
        records, meta = load_conversations(*paths, columns={"*": columns} if columns is not None else None)
    elif kind == "location":
        location = source.get("location")
        if isinstance(location, str) and location_kind(location) == "local":
            existing(location)
        records, meta = open_location(location, source.get("revision"), source.get("split"), data_dir)
    elif kind == "catalog":
        path = existing(source.get("catalog"), "catalog file")
        catalog = next((served for served in catalogs if served.path == path.resolve()), None) or Catalog(path)
        try:
            entry = catalog.entry(source.get("name"))
        except ValueError:
            raise Missing(f"The catalog at {short(path)} no longer lists a dataset named {source.get('name')}.") from None
        records, meta = open_entry(entry, catalog.base, data_dir)
    elif kind == "hf":
        columns = source.get("columns")
        directory = Path(source["directory"]).expanduser() if source.get("directory") else data_dir / "hf"
        records, meta = load_hf(source.get("dataset"), directory, source.get("revision"), source.get("split"),
                                source.get("limit"), columns={"*": columns} if columns is not None else None)
    elif kind == "benchmark":
        records, meta = load_benchmark(existing(source.get("directory"), "folder"), source.get("selection") or "all")
    elif kind == "gloom":
        directory = existing(source.get("directory"), "folder")
        from loupe_core.formats.dataset_loaders import GLOOM_META
        try:
            records, meta = load_records(directory), GLOOM_META
        except SystemExit as error:  # The command line's message for a directory without the release files.
            raise Missing(str(error)) from None
    else:
        raise ValueError("Loupe cannot open this kind of recent item")
    if ids is not None:
        records, meta, _ = keep_ids(records, meta, read_ids(ids))
    return records, meta
