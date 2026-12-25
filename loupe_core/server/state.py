"""What one Loupe server keeps between requests: the open collection, the open findings brief, and the catalog
datasets it has read. app.make_handler builds one ServerState, and every route reads it from its handler."""
import json
import secrets
import threading
from pathlib import Path
from typing import Any

from loupe_core.formats.conversations import json_safe
from loupe_core.formats.dataset_loaders import GLOOM_META
from loupe_core.server.views import Views
from loupe_core.server.file_watch import Anchors, Watch
from loupe_core.server.recent import KINDS as RECENT_KINDS

# How many catalog datasets listed_collection keeps loaded.
LISTED_LIMIT = 3


class ServerState:
    """The settings make_handler was given and the state its requests share."""

    def __init__(self, records, meta, catalogs, data_dir, log, updater, dataset_source, update_notice, recents, watch, anchors):
        self.data_dir, self.log, self.updater, self.recents = data_dir, log, updater, recents
        # Opening files in the browser replaces the whole collection in one assignment,
        # so a request in flight sees either the old collection or the new one.
        # Each collection gets a random ID, so tabs notice a replacement even when its
        # review revision matches (the same bytes under a new name) or the server restarted.
        meta = meta or GLOOM_META
        if update_notice:
            meta = {**meta, "update_notice": update_notice}
        current: dict[str, Any] = {"collection": (records if records is not None else {}, meta, secrets.token_hex(8), dataset_source)}
        # The files the open collection was read from, as (collection ID, Watch), when it was read from this computer.
        current["watch"] = current["collection"][2], watch
        self.anchors = anchors if anchors is not None else Anchors()
        # The findings brief that is open, as {"name", "text"}. It is kept in memory and
        # checked against whichever collection is open each time it is read.
        current["brief"] = None
        self.current = current
        self.views = Views()
        self.cached_binding = None
        self.catalogs = list(catalogs)
        # Catalog datasets loaded to list a count's records on the overview, newest last. A few stay
        # loaded so moving between counts doesn't reload them; the open collection is not touched.
        self.listed: dict[tuple, tuple[dict, dict]] = {}
        self.listed_lock = threading.Lock()

        # Each catalog dataset's field values for the coverage page, as (listed_key, table) by project and name. A table is
        # small next to its records, so every dataset the page has counted stays, though only in its latest version;
        # one being read is shared by the requests that wait for it.
        self.tables: dict[tuple, tuple[str, dict]] = {}
        self.tabulating: dict[str, threading.Event] = {}

    def coverage_table(self, query):
        """The field values of the catalog dataset a query names (see coverage.tabulate), read once per version."""
        from loupe_core.datasets.opening import open_entry
        from loupe_core.datasets.coverage import tabulate
        catalog, entry = self.catalog_entry(query)
        key = self.listed_key(catalog, entry)
        dataset = catalog.project, entry["name"]
        while key is not None:
            with self.listed_lock:
                held = self.tables.get(dataset)
                if held is not None and held[0] == key:
                    return held[1]
                running = self.tabulating.get(key)
                if running is None:
                    finished = self.tabulating[key] = threading.Event()
                    break
            running.wait()
        try:
            with self.listed_lock:
                loaded_now = self.listed.get(key) if key is not None else None
            loaded, loaded_meta = loaded_now or open_entry(entry, catalog.base, self.data_dir)
            table = {"name": entry["name"], **tabulate(loaded, loaded_meta)}
            if key is not None:
                with self.listed_lock:
                    self.tables[dataset] = key, table
            return table
        finally:
            if key is not None:
                with self.listed_lock:
                    del self.tabulating[key]
                finished.set()

    def catalog_entry(self, query):
        """(catalog, entry) of the catalog dataset a query names, by `name` and, when several projects have it, `project`."""
        name, project = query.get("name", [""])[0], query.get("project", [None])[0]
        if not name:
            raise ValueError("Name a catalog dataset")
        found = []
        for catalog in self.catalogs:
            if project is not None and catalog.project != project:
                continue
            try:
                found.append((catalog, catalog.entry(name)))
            except ValueError:
                pass
        if not found:
            raise LookupError(f"No catalog dataset named {name!r}" + (f" in {project}" if project else ""))
        if len(found) > 1:
            raise ValueError(f"Several projects have a dataset named {name!r}; name the project")
        return found[0]

    def listed_collection(self, query):
        """The records of the catalog dataset a query names, by `name` and, when several projects have it, `project`."""
        from loupe_core.datasets.opening import open_entry
        catalog, entry = self.catalog_entry(query)
        key = self.listed_key(catalog, entry)
        if key is not None:
            with self.listed_lock:
                if key in self.listed:
                    self.listed[key] = self.listed.pop(key)
                    return self.listed[key]
        loaded, loaded_meta = open_entry(entry, catalog.base, self.data_dir)
        if key is not None:
            with self.listed_lock:
                self.listed[key] = loaded, loaded_meta
                while len(self.listed) > LISTED_LIMIT:
                    self.listed.pop(next(iter(self.listed)))
        return loaded, loaded_meta

    def listed_key(self, catalog, entry):
        """A cache key that changes whenever the records could: the entry itself, plus the size and change
        time of each local file it reads. A remote source counts as unchanged only when the entry pins a
        full commit ID; a branch, a tag or no revision can move, so it is reloaded on every request (None)."""
        from loupe_core.datasets.cards import card_map_paths
        from loupe_core.datasets.entry_rows import fields_path
        from loupe_core.datasets.locations import COMMIT, COMMIT_KINDS, kind, local_files
        found = kind(entry["location"])
        files = []
        if found == "local":
            for path in local_files((catalog.base / Path(entry["location"]).expanduser()).resolve()):
                stat = path.stat()
                files.append([str(path), stat.st_size, stat.st_mtime_ns])
        elif found not in COMMIT_KINDS or not COMMIT.fullmatch(str(entry.get("revision") or "")):
            return None
        if entry.get("card"):
            # The card is a local file wherever the data are. A map may be missing, or found in an ancestor while a
            # nearer candidate is absent: a missing candidate is part of the key, so creating it changes the key,
            # and the load reports the rest.
            card = (catalog.base / Path(entry["card"]).expanduser()).resolve()
            for path in [card, *card_map_paths(card)]:
                try:
                    stat = path.stat()
                    files.append([str(path), stat.st_size, stat.st_mtime_ns])
                except OSError:
                    files.append([str(path), None, None])
        if entry.get("fields"):
            # The fields table is a local file wherever the data are; a missing one is left to the load to report.
            table = fields_path(entry["fields"], catalog.base)
            try:
                stat = table.stat()
                files.append([str(table), stat.st_size, stat.st_mtime_ns])
            except OSError:
                files.append([str(table), None, None])
        # json_safe turns the YAML dates and mixed mapping keys a catalog entry may hold into strings.
        return json.dumps([catalog.project, json_safe(entry), files], sort_keys=True)

    def watching(self, source, loader):
        """A watch on the files a recent-style source reads, reloaded by loader, or None when it reads none."""
        return Watch.of(source, self.catalogs, self.anchors, loader)

    def open_watch(self):
        """The watch on the open collection's files, or None."""
        collection_id, watch = self.current["watch"]
        return watch if collection_id == self.current["collection"][2] else None

    def remember(self, kind, source, title):
        """Put what was just opened first in the recent list, when this server keeps one."""
        if self.recents is not None:
            self.recents.add(kind, source, title)

    def recent_listing(self):
        """The recent lists, with only the runs whose IDs this server's work index reads: a work ID names a run in one index."""
        if self.recents is None:
            return {kind: [] for kind in RECENT_KINDS}
        from loupe_core.runs import work_run
        return self.recents.listing(index=work_run.index_identity())

    def find_catalog(self, project):
        """The catalog of the named project. Writes must name one when there are several."""
        if project is None and len(self.catalogs) == 1:
            return self.catalogs[0]
        found = next((catalog for catalog in self.catalogs if catalog.project == project), None)
        if found is None:
            raise ValueError(f"No project named {project!r}" if project is not None else "Name the project to change")
        return found

    @staticmethod
    def opened_entry(open_dataset, catalog, name):
        """Whether the open collection is the catalog's dataset with this name, opened from the catalog page or
        reopened from the recent list."""
        if open_dataset == {"project": catalog.project, "name": name}:
            return True
        source = open_dataset.get("recent") if isinstance(open_dataset, dict) else None
        if not isinstance(source, dict) or source.get("kind") != "catalog" or source.get("name") != name \
                or source.get("ids") is not None or not isinstance(source.get("catalog"), str):
            return False
        return Path(source["catalog"]).expanduser().resolve() == Path(catalog.path).resolve()

    def catalog_named_splits(self, query, open_meta, open_dataset):
        """A catalog dataset's named splits with their map files read, each checked against the records when the
        reader has that dataset open; the page uses the checks a count recorded otherwise."""
        from loupe_core.datasets import named_splits
        from loupe_core.datasets.cards import card_splits
        name = query.get("name", [""])[0]
        try:
            catalog = self.find_catalog(query.get("project", [None])[0])
            splits = named_splits.with_maps(card_splits(catalog.entry(name), catalog.base))
        except ValueError as exc:
            return {"splits": [], "error": str(exc)}
        is_open = self.opened_entry(open_dataset, catalog, name)
        checks = {split["handle"]: split["check"] for split in open_meta.get("named_splits") or [] if is_open and "check" in split}
        return {"splits": [{**split, "check": checks[split["handle"]]} if split["handle"] in checks else split for split in splits],
                "open": is_open}

    def with_projects(self, listing):
        """A catalog listing, with every project the page can switch to."""
        return {**listing, "projects": [{"project": c.project, "path": str(c.path)} for c in self.catalogs]}
