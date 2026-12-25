"""In-memory snapshots for pinned tabs. A view shares immutable records with its source dataset."""
import secrets
import threading
from typing import Any


class Views:
    def __init__(self, limit=8):
        self.lock = threading.Lock()
        self.limit = limit
        self.entries: dict[str, dict[str, Any]] = {}

    def find(self, key):
        with self.lock:
            view = self.entries.pop(key, None)
            if view is not None:
                self.entries[key] = view
            return view

    def create(self, source, body):
        records, meta, _, dataset = source["whole"] if "whole" in source else source["collection"]
        if not isinstance(body, dict) or not records or body.get("collection") != source["collection"][2]:
            raise ValueError("The dataset changed. Reload before pinning this tab.")
        if body.get("revision") != meta.get("revision"):
            raise ValueError("Open the original dataset revision to resume this investigation.")
        ident, name, ids = body.get("investigation"), body.get("name"), body.get("ids")
        selected = records
        if ids is not None:
            if (not isinstance(ids, list) or not ids or not all(isinstance(i, str) and i in records for i in ids)
                    or len(set(ids)) != len(ids) or not isinstance(name, str) or not 0 < len(name.strip()) <= 120
                    or not isinstance(ident, str) or not 0 < len(ident) <= 64):
                raise ValueError("The selection must name distinct records in this dataset.")
            selected = {i: records[i] for i in ids}
        key = secrets.token_hex(16)
        scope = {"whole_total": len(records), "name": name if ids is not None else None,
                 "investigation": ident if ids is not None else None}
        pinned = {**meta, "scope": scope}
        pinned.pop("files_version", None)
        view = {"collection": (selected, pinned, key, dataset), "brief": None, "recent": source.get("recent"),
                "whole": source.get("whole", source["collection"])}
        with self.lock:
            self.entries[key] = view
            while len(self.entries) > self.limit:
                self.entries.pop(next(iter(self.entries)))
        return key
