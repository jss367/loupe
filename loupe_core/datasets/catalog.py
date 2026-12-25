"""A dataset catalog: one YAML file listing where every dataset lives, how
datasets derive from each other, and which version of each is pinned.

Loupe reads and rewrites the file from its /catalog page, which switches
between the catalogs of several projects. Locations are
Hugging Face datasets (hf://datasets/owner/name or a dataset URL), GitHub
repositories, folders, or files (their URLs), S3 objects or prefixes
(s3://bucket/key), local files or directories (relative to the catalog file),
or any other URL, which Loupe lists but cannot check or open.

This module holds the catalog file and its entries. The modules beside it do
the rest: locations.py checks locations, opening.py opens entries, counting.py
counts them, cards.py reads dataset cards, and entry_rows.py applies an
entry's drop rules and added fields.
"""
import datetime
import hashlib
import os
import re
import tempfile
import threading
from graphlib import CycleError, TopologicalSorter
from pathlib import Path

import yaml

# The catalog calls inspect and open_entry through their modules, which the server's imports also read
# at call time, so a test that patches either in its own module reaches the catalog and the server alike.
from loupe_core.datasets import locations, named_splits, opening
from loupe_core.datasets.cards import card_splits, entry_card, field_definitions, listed_card
from loupe_core.datasets.counting import counted, declared_positive, identity, measure, same_fields, same_named_splits, same_rules
from loupe_core.datasets.entry_rows import entry_table, fields_digest, validate_drop, validate_fields
from loupe_core.datasets.locations import COMMIT_KINDS, kind, normalize_location
from loupe_core.formats import inspect_manifest

# Field order in the file; fields Loupe does not know keep their place after these.
FIELDS = ("name", "location", "revision", "split", "columns", "inspect_manifest", "drop", "fields", "card", "description", "notes", "parents", "transform", "produced_by",
          "used_by", "files", "bytes", "pinned", "stats")
LIST_FIELDS = ("parents", "used_by")
FORM_TEXT_FIELDS = ("name", "location", "revision", "split", "description", "transform", "produced_by")
# Notes are typed into the page's table and saved on their own, so the edit form leaves them alone.
# A card is written in the file or by `loupe.py add --card`; the form leaves it alone too.
TEXT_FIELDS = (*FORM_TEXT_FIELDS, "notes", "card")
# Fields the edit form owns; a save replaces these and keeps every other field.
EDITABLE = (*FORM_TEXT_FIELDS, *LIST_FIELDS)
HEADER = ("# Loupe dataset catalog. Loupe rewrites this file when you edit it from its /catalog page,\n"
          "# so YAML comments are not kept; put notes in each dataset's notes field instead.\n")
# Stands in for a file version: a change that applies to whatever the file holds now.
CURRENT = object()


class Dumper(yaml.SafeDumper):
    """Writes lists of numbers, such as histogram buckets, on one line."""


Dumper.add_representer(list, lambda dumper, items: dumper.represent_sequence(
    "tag:yaml.org,2002:seq", items, flow_style=bool(items) and all(type(i) in (int, float) for i in items)))


class Conflict(ValueError):
    """The file changed on disk since the page read it."""


def clean_entry(entry):
    """Validate one entry's editable fields; text fields are stripped and blanks dropped."""
    if not isinstance(entry, dict):
        raise ValueError("Each dataset must be a mapping")
    cleaned = dict(entry)
    for field in TEXT_FIELDS:
        value = cleaned.get(field)
        if value is None or isinstance(value, str) and not value.strip():
            cleaned.pop(field, None)
        elif field == "notes" and not isinstance(value, str):
            # Before Loupe had notes, a catalog could keep any YAML here, such as a list or a number.
            # It is kept as it is, and the page shows it without editing it.
            continue
        elif isinstance(value, (str, int, float, datetime.date)) and not isinstance(value, bool):
            # YAML reads an unquoted 2026-11-09 as a date.
            cleaned[field] = value.isoformat() if isinstance(value, datetime.date) else str(value).strip()
        else:
            raise ValueError(f"{field} must be text")
    for field in LIST_FIELDS:
        value = cleaned.get(field)
        if isinstance(value, str):
            value = [part for part in re.split(r"\s*,\s*", value.strip()) if part]
        if value is None or value == []:
            cleaned.pop(field, None)
        elif isinstance(value, list) and all(isinstance(item, str) and item.strip() for item in value):
            cleaned[field] = list(dict.fromkeys(item.strip() for item in value))
        else:
            raise ValueError(f"{field} must be a list of names")
    if "columns" in cleaned:
        from loupe_core.formats.delimited import validate_columns
        cleaned["columns"] = validate_columns(cleaned["columns"])
    if cleaned.get("drop") in (None, [], {}):
        cleaned.pop("drop", None)
    else:
        cleaned["drop"] = validate_drop(cleaned["drop"])
    if cleaned.get("fields") is None:
        cleaned.pop("fields", None)
    else:
        cleaned["fields"] = validate_fields(cleaned["fields"])
    if not cleaned.get("name"):
        raise ValueError("Each dataset needs a name")
    if not cleaned.get("location"):
        raise ValueError(f"{cleaned['name']} needs a location")
    if "inspect_manifest" in cleaned:
        cleaned["inspect_manifest"] = inspect_manifest.validate(cleaned["inspect_manifest"])
        if kind(cleaned["location"]) != "hf" or cleaned.get("split") not in (None, "all") or "columns" in cleaned:
            raise ValueError("inspect_manifest requires a Hugging Face dataset with the all split and no CSV column mapping")
    return cleaned


def ordered(entry):
    return {**{field: entry[field] for field in FIELDS if field in entry},
            **{key: value for key, value in entry.items() if key not in FIELDS}}


def validate(entries):
    parents = {}
    for entry in entries:
        name = entry["name"]
        if name in parents:
            raise ValueError(f"Two datasets are named {name!r}; names must be unique")
        parents[name] = entry.get("parents", [])
    for name, sources in parents.items():
        for parent in sources:
            if parent == name:
                raise ValueError(f"{name} cannot be its own parent")
            if parent not in parents:
                raise ValueError(f"{name} names an unknown parent {parent!r}")
    try:
        TopologicalSorter(parents).prepare()
    except CycleError as exc:
        # Show the cycle following each dataset back to its parent.
        raise ValueError("Parents form a cycle: " + " → ".join(reversed(exc.args[1]))) from None


def projects(paths):
    """One Catalog per distinct file, each named for its project: the directory that
    holds it, or its full path when another catalog shares that directory name."""
    catalogs = list({catalog.path: catalog for catalog in map(Catalog, paths)}.values())
    names = [catalog.base.name or str(catalog.base) for catalog in catalogs]
    for catalog, name in zip(catalogs, names):
        catalog.project = name if names.count(name) == 1 else str(catalog.path)
    return catalogs


class Catalog:
    """The catalog file. Every write rereads it and refuses when it changed since
    the page loaded it, so hand edits and other tabs are never overwritten."""

    def __init__(self, path):
        self.path = Path(path).expanduser().resolve()
        self.base = self.path.parent
        self.project = self.base.name or str(self.base)
        self.lock = threading.Lock()
        # The loads running now, by identity(entry), each set when it finishes.
        self.counting = {}

    def snapshot(self):
        """(contents, change time in microseconds) of one version of the file, or (None, 0) when it is missing.
        Saves replace the file, so the change time read from the open file belongs to the bytes read."""
        try:
            with self.path.open("rb") as stream:
                return stream.read(), os.fstat(stream.fileno()).st_ctime_ns // 1000
        except FileNotFoundError:
            return None, 0

    def read(self, snapshot=None):
        """(version, top-level mapping). A missing file is an empty catalog."""
        raw, _ = snapshot or self.snapshot()
        if raw is None:
            return "", {"datasets": []}
        version = hashlib.sha256(raw).hexdigest()
        try:
            data = yaml.safe_load(raw)
        except yaml.YAMLError as exc:
            raise ValueError(f"{self.path.name} is not valid YAML: {exc}") from None
        # An empty file, or a missing or empty datasets key, is an empty catalog;
        # any other falsey value is a mistake to report rather than overwrite.
        data = {} if data is None else data
        if not isinstance(data, dict) or not isinstance(data.get("datasets") if data.get("datasets") is not None else [], list):
            raise ValueError(f"{self.path.name} must be a mapping with a datasets list")
        data["datasets"] = [clean_entry(entry) for entry in data.get("datasets") or []]
        validate(data["datasets"])
        field_definitions(data.get("field_definitions"))
        return version, data

    def listing(self):
        """The entries for the page. `changed` orders listings, since replies to
        overlapping requests can arrive in any order."""
        snapshot = self.snapshot()
        try:
            version, data = self.read(snapshot)
        except ValueError as exc:
            return {"project": self.project, "path": str(self.path), "version": None, "changed": snapshot[1],
                    "datasets": [], "error": str(exc)}
        # Fields Loupe keeps but does not know can hold YAML dates and other values JSON
        # lacks, as values or as mapping keys; json_safe turns both into strings.
        from loupe_core.formats.conversations import json_safe
        datasets = json_safe(data["datasets"])
        for entry in datasets:
            entry["kind"] = kind(entry["location"])
            stats = entry.get("stats")
            # Compare before the browser parses the JSON and rounds large integers.
            entry["stats_drop_matches"] = isinstance(stats, dict) and same_rules(stats.get("drop"), entry.get("drop"))
            # The page cannot read the fields table, so the server says whether the stats still describe it.
            entry["stats_fields_match"] = isinstance(stats, dict) and same_fields(stats.get("fields"), entry.get("fields"), self.base)
            # Nor can it read the card's map files, so the server says whether the recorded checks still cover them.
            entry["stats_named_splits_match"] = isinstance(stats, dict) and same_named_splits(stats.get("named_splits"), entry, self.base)
            if entry.get("card") is not None:
                entry["card_info"] = listed_card(entry, self.base)
            # How many named splits the card lists, for the table's column; the dataset's page reads the rest.
            # A card that cannot be read is reported when the dataset opens or its page asks for its splits.
            if entry.get("card"):
                try:
                    entry["named_splits"] = len(card_splits(entry, self.base))
                except ValueError:
                    pass
        return {"project": self.project, "path": str(self.path), "version": version, "changed": snapshot[1],
                "datasets": datasets, **({"field_definitions": field_definitions(data.get("field_definitions"))}
                                         if data.get("field_definitions") else {})}

    def entry(self, name):
        _, data = self.read()
        found = next((entry for entry in data["datasets"] if entry["name"] == name), None)
        if found is None:
            raise ValueError(f"No dataset named {name!r}")
        return found

    def change(self, base_version, apply):
        """Apply a change to the entries and write the file, if it is unchanged since base_version.
        CURRENT as base_version applies the change to the file as it is now."""
        with self.lock:
            version, data = self.read()
            if base_version is not CURRENT and version != base_version:
                raise Conflict(f"{self.path.name} changed since this page loaded it; reload to see the changes")
            data["datasets"] = apply(data["datasets"])
            validate(data["datasets"])
            data["datasets"] = [ordered(entry) for entry in data["datasets"]]
            text = HEADER + yaml.dump(data, Dumper=Dumper, sort_keys=False, allow_unicode=True, width=100)
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile("w", dir=self.path.parent, suffix=".part", delete=False,
                                             encoding="utf-8") as output:
                output.write(text)
            if self.path.exists():
                Path(output.name).chmod(self.path.stat().st_mode & 0o777)
            Path(output.name).replace(self.path)
            return self.listing()

    def save(self, base_version, original, entry, pin, data_dir=None):
        """Add an entry (original None) or replace the editable fields of one.
        With pin, the location is checked and its latest version, file count,
        and size are recorded."""
        # A card is saved when the request names one and kept otherwise, since the form has no field for it.
        entry = clean_entry({key: entry.get(key) for key in (*EDITABLE, "card")})
        entry["location"], named = normalize_location(entry["location"])
        if named and not entry.get("revision"):
            entry["revision"] = named
        entry_card(entry, self.base)
        if pin:
            # The form has no fields table, so the entry's kept one is left out of the pin as a count leaves it out.
            current: dict = next((e for e in self.read()[1]["datasets"] if e["name"] == original), {}) if original is not None else {}
            kept_table = {key: current[key] for key in ("fields", "inspect_manifest") if key in current}
            entry.update(self.pin_fields({**kept_table, **entry}, keep_revision=True, data_dir=data_dir))

        def apply(entries):
            names = [e["name"] for e in entries]
            if original is None:
                return [*entries, entry]
            if original not in names:
                raise ValueError(f"No dataset named {original!r}")
            previous = entries[names.index(original)]
            kept = {key: value for key, value in previous.items() if key not in EDITABLE}
            if (entry["location"], entry.get("revision")) != (previous["location"], previous.get("revision")):
                # Sizes recorded for the old location or revision were never checked for the new one.
                kept = {key: value for key, value in kept.items() if key not in ("files", "bytes", "pinned", "check")}
            if entry["location"] != previous["location"]:
                # Stats name the revision and split they describe, but not the location.
                kept.pop("stats", None)
            replacement = clean_entry({**kept, **entry})
            updated = [replacement if e["name"] == original else e for e in entries]
            # A rename carries through to the entries that name this one as a parent.
            return [{**e, "parents": [entry["name"] if p == original else p for p in e["parents"]]} if "parents" in e else e
                    for e in updated]
        return self.change(base_version, apply)

    def check(self, name, location, revision=None, data_dir=None):
        """Persist a source check only if the entry still matches the requested version."""
        current: dict = next((e for e in self.read()[1]["datasets"] if e["name"] == name), {})
        found = locations.inspect(location, revision, self.base, data_dir, entry_table(current, self.base), current.get("inspect_manifest"))
        result = {**found, "location": location, "revision": revision,
                  "checked": datetime.datetime.now(datetime.timezone.utc).isoformat()}

        def apply(entries):
            current = next((e for e in entries if e["name"] == name), None)
            if current is None or current["location"] != location or current.get("revision") != revision:
                raise Conflict(f"{name} changed while it was being checked; check it again")
            return [{**e, "check": result} if e["name"] == name else e for e in entries]
        return self.change(CURRENT, apply)

    def pin_fields(self, entry, keep_revision=False, data_dir=None):
        """The revision, file count, and size to record: the entry's own revision
        when keep_revision is set and it has one, else the latest version."""
        found = locations.inspect(entry["location"], entry.get("revision") if keep_revision else None, self.base, data_dir,
                                  entry_table(entry, self.base), entry.get("inspect_manifest"))
        # Sizes can be read only for a commit or a location's current contents.
        if found["kind"] == "link" or found["kind"] not in COMMIT_KINDS and found["pinned"] != found["latest"]:
            return {}
        return {"revision": found["pinned"], "files": found["files"], "bytes": found["bytes"],
                "pinned": datetime.date.today().isoformat(),
                "check": {**found, "location": entry["location"], "revision": found["pinned"],
                          "checked": datetime.datetime.now(datetime.timezone.utc).isoformat()}}

    def pin(self, base_version, name, data_dir=None):
        """Move an entry's pin to its location's latest version."""
        fields = self.pin_fields(self.entry(name), data_dir=data_dir)
        return self.change(base_version, lambda entries: [{**e, **fields} if e["name"] == name else e for e in entries])

    def count(self, name, data_dir):
        """Load an entry and record its stats under the revision and split they describe.
        An unpinned entry, or one pinned to a branch or tag, is pinned at the commit or
        contents counted. Loading can take minutes, so
        the result is written to the file as it is then, to every entry that still names
        the same location, revision, and split; only those entries' pins and stats change.
        An entry already counted at its pinned revision and split is not loaded again, and a
        request for one already loading, under this name or another, waits for that load. An entry counted
        before Loupe recorded its field values (field_values.py) is loaded once more to record them."""
        from loupe_core.datasets.field_values import stored_table
        while True:
            with self.lock:
                entry = self.entry(name)
                if counted(entry, self.base) and stored_table(data_dir, entry) is not None:
                    return self.listing()
                # Keyed by what is loaded, so a rename in another tab still finds the load.
                key = identity(entry)
                running = self.counting.get(key)
                if running is None:
                    finished = self.counting[key] = threading.Event()
                    break
            # When the load finishes the entry is counted; when it fails, this request tries itself.
            running.wait()
        try:
            return self.load_and_count(name, entry, data_dir)
        finally:
            with self.lock:
                del self.counting[key]
            finished.set()

    def load_and_count(self, name, entry, data_dir):
        found = locations.inspect(entry["location"], entry.get("revision"), self.base, data_dir, entry_table(entry, self.base), entry.get("inspect_manifest"))
        if found["kind"] == "link":
            raise ValueError(f"Loupe cannot count {entry['location']}; it is listed as a link")
        if found["kind"] not in COMMIT_KINDS and found["pinned"] != found["latest"]:
            raise ValueError(f"{name} changed since it was pinned; pin the latest version, then count it")
        table = fields_digest(entry["fields"], self.base) if entry.get("fields") else None
        records, meta = opening.open_entry({**entry, "revision": found["pinned"]}, self.base, data_dir)
        # Local and S3 locations open their current contents, whatever the revision says.
        if found["kind"] not in COMMIT_KINDS and locations.inspect(entry["location"], found["pinned"], self.base,
                                                                   exclude=entry_table(entry, self.base))["latest"] != found["pinned"]:
            raise Conflict(f"{name} changed while it was being counted; count it again")
        if entry.get("fields") and fields_digest(entry["fields"], self.base) != table:
            raise Conflict(f"The fields table of {name} changed while it was being counted; count it again")
        stats = {"revision": found["pinned"], **{k: entry[k] for k in ("inspect_manifest", "columns", "split") if entry.get(k)},
                 **({"fields": {**entry["fields"], "sha256": table}} if entry.get("fields") else {}),
                 **({"drop": entry["drop"], "dropped": meta["dropped"]} if entry.get("drop") else {}),
                 **measure(records), **declared_positive(meta), "counted": datetime.date.today().isoformat()}
        # The field values for the coverage heatmap describe the same version as the stats.
        from loupe_core.datasets.field_values import entry_key, table_path, write_table
        counted_key = entry_key({**entry, "revision": found["pinned"]}, table)
        write_table(table_path(data_dir, counted_key), counted_key, records, meta)
        # Each named split's check against the rows counted, kept with the map file it read.
        if named_splits.stored(meta.get("named_splits") or []):
            stats["named_splits"] = named_splits.stored(meta["named_splits"])
        fields: dict[str, object] = {"stats": stats}
        if entry.get("revision") != found["pinned"]:
            fields.update({"revision": found["pinned"], "files": found["files"], "bytes": found["bytes"],
                           "pinned": datetime.date.today().isoformat()})

        def apply(entries):
            # The stats describe what was loaded, whatever it is named, so they go to every entry
            # that still names the same location, revision, and split: one renamed while the
            # dataset loaded, and any other entry listing the same data.
            if not any(identity(e) == identity(entry) for e in entries):
                raise Conflict(f"{name} changed while it was being counted; count it again")
            return [{**e, **counted_fields(e)} if identity(e) == identity(entry) else e for e in entries]

        def counted_fields(other):
            # The named-split checks belong to the card they were read from, so another entry gets them only with the same card.
            # It keeps its own checks of these rows, so counting one entry does not make the other's checks look missing;
            # checks of rows selected another way (an older split, columns, fields table, or drop rules) are dropped.
            if other.get("card") == entry.get("card"):
                return fields
            own = other.get("stats") if isinstance(other.get("stats"), dict) else {}
            kept = {"named_splits": own["named_splits"]} \
                if own.get("named_splits") and all(own.get(key) == stats.get(key)
                                                   for key in ("revision", "split", "columns", "fields", "drop")) else {}
            return {**fields, "stats": {**{key: value for key, value in stats.items() if key != "named_splits"}, **kept}}
        return self.change(CURRENT, apply)

    def note(self, name, notes, previous="", location=None):
        """Replace an entry's notes in the file as it is now; nothing else in the file changes.
        previous is the notes the page showed before the edit. Notes written elsewhere
        since then are kept, and the edit is refused. location is the entry's location as
        the page showed it, which tells it from another dataset that has taken its name since."""
        if not isinstance(notes, str) or not isinstance(previous, str):
            raise ValueError("notes must be text")
        if location is not None and not isinstance(location, str):
            raise ValueError("location must be text")
        notes, previous = notes.strip(), previous.strip()

        def apply(entries):
            current = next((e for e in entries if e["name"] == name), None)
            if current is None:
                raise ValueError(f"No dataset named {name!r}")
            if location is not None and current["location"] != location:
                raise ValueError(f"{name} is no longer the dataset at {location}")
            if not isinstance(current.get("notes", ""), str):
                raise ValueError(f"The notes for {name} are not text; edit them in {self.path.name}")
            if current.get("notes", "") not in (previous, notes):
                raise Conflict(f"The notes for {name} changed in {self.path.name} since this page loaded them")
            noted = {key: value for key, value in current.items() if key != "notes"}
            return [{**noted, **({"notes": notes} if notes else {})} if e is current else e for e in entries]
        return self.change(CURRENT, apply)

    def delete(self, base_version, name):
        def apply(entries):
            children = [e["name"] for e in entries if name in e.get("parents", [])]
            if children:
                raise ValueError(f"{name} is a parent of {', '.join(children)}; change their parents first")
            if name not in [e["name"] for e in entries]:
                raise ValueError(f"No dataset named {name!r}")
            return [e for e in entries if e["name"] != name]
        return self.change(base_version, apply)
