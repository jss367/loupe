"""The routes of the open dataset: opening uploaded files and recent datasets, reloading changed files, searching the
records, describing the collection, and the findings brief checked against it. app.make_handler decides which
requests reach them."""
import json
import secrets
from pathlib import Path
from urllib.parse import parse_qs, unquote

from loupe_core.formats.dataset_loaders import open_uploaded
from loupe_core.paths import ROOT
from loupe_core.server.base_handler import BaseHandler, page_bytes
from loupe_core.server.recent import KINDS as RECENT_KINDS, Missing, compact, open_source, source_id
from loupe_core.server.record_search import search_records

UPLOAD_LIMIT = 2 * 1024 ** 3
EVENT_LIMIT = 64 * 1024


class DatasetRoutes(BaseHandler):
    def upload_post(self, parsed):
        """Open the files in the body, or preview them, as a collection, a GEPA run, or an Oversight run."""
        current = self.state.current
        try:
            length = int(self.headers.get("Content-Length") or "")
            listed = json.loads(unquote(self.headers.get("X-Loupe-Files") or ""))
            sizes = [int(item["size"]) for item in listed]
            names = [Path(str(item["name"])).name for item in listed]
        except (ValueError, TypeError, KeyError, OverflowError):
            return self.send({"error": "Malformed upload"}, 400)
        if length > UPLOAD_LIMIT:
            self.close_connection = True
            return self.send({"error": f"Files larger than {UPLOAD_LIMIT // 1024 ** 3} GB in total cannot be opened"}, 413)
        if sum(sizes) != length or any(size < 0 for size in sizes):
            return self.send({"error": "Malformed upload"}, 400)
        body = self.rfile.read(length)
        files, offset = [], 0
        for name, size in zip(names, sizes):
            files.append((name, body[offset:offset + size]))
            offset += size
        try:
            if parsed.path == "/api/open-prompts":
                from loupe_core.runs.export_gepa import build_page, read_inline_run, uploaded_page
                if self.headers.get("X-Loupe-Evidence") == "1":
                    page = uploaded_page(files)
                else:
                    if not files:
                        raise ValueError("Select a GEPA run JSON file")
                    runs = [read_inline_run(name, json.loads(raw)) for name, raw in files]
                    page = build_page(runs, runs[0]["title"] if len(runs) == 1 else "GEPA runs")
                current["prompt_page"] = page
                return self.send({"url": "/prompts?run=open"})
            if parsed.path == "/api/open-run":
                from loupe_core.runs.linked_run import FORMAT, uploaded_linked_page
                run_files = [(item["name"], raw) for item, (_, raw) in zip(listed, files)]
                manifest = json.loads(dict(run_files).get("run.json", b"{}"))
                if isinstance(manifest, dict) and manifest.get("format") == FORMAT:
                    page = uploaded_linked_page(run_files, manifest, f"http://127.0.0.1:{self.server.server_port}")
                    return self.send(page_bytes(page), mime="text/html; charset=utf-8")
                from loupe_core.runs.export_gepa import uploaded_page
                return self.send(page_bytes(uploaded_page(files)), mime="text/html; charset=utf-8")
            columns = json.loads(unquote(self.headers.get("X-Loupe-Columns") or "null"))
            if parsed.path == "/api/preview":
                return self.send(open_uploaded(files, preview=True))
            loaded, loaded_meta = open_uploaded(files, columns)
        except (OSError, ValueError, KeyError, TypeError) as exc:
            return self.send({"error": f"Cannot open {' and '.join(names) or 'files'}: {exc}"}, 400)
        except ImportError as exc:
            return self.send({"error": f"Cannot open Parquet files: {exc}"}, 400)
        current["collection"] = loaded, loaded_meta, secrets.token_hex(8), {"uploaded": True}
        print(f"Opened {len(loaded):,} records from {', '.join(names)}.", flush=True)
        self.detail = {"files": names, "records": len(loaded), "title": loaded_meta["title"]}
        return self.send({"total": len(loaded), "title": loaded_meta["title"]})

    def binding(self, records, meta):
        from loupe_core.server.brief import dataset_binding

        # Appending records can keep both revision and collection ID.
        cached = self.state.cached_binding
        if cached is None or cached[0] is not records:
            cached = records, dataset_binding(records, meta["revision"])
            self.state.cached_binding = cached
        return cached[1]

    def recover_source(self, body):
        """Only reopen a server-known local source, without replacing the shared collection."""
        state = self.state
        with state.views.lock:
            candidates = [state.current.copy(), *reversed(state.views.entries.values())]
        seen = set()
        for candidate in candidates:
            records, meta, _, _ = candidate.get("whole", candidate["collection"])
            if not records or id(records) in seen or meta.get("revision") != body.get("revision"):
                continue
            seen.add(id(records))
            if self.binding(records, meta) == body["binding"]:
                return candidate
        recent = body.get("recent")
        entry = state.recents.find("datasets", recent) if state.recents and isinstance(recent, str) else None
        if entry:
            source = entry["source"]
            watch = state.watching(source, lambda: open_source(source, state.catalogs, state.data_dir))
            if watch:
                try:
                    records, meta = watch.load()
                except (OSError, KeyError, TypeError, ImportError) as exc:
                    raise ValueError("Could not reopen the original dataset.") from exc
                return {"collection": (records, meta, secrets.token_hex(8), {"recent": source}), "recent": recent}
        raise ValueError("The original dataset is unavailable or has changed.")

    def pin_view(self, view, body):
        if not isinstance(body, dict):
            raise ValueError("Malformed view request.")
        if body.get("action") == "recover":
            if not isinstance(body.get("binding"), dict) or not body.get("ids"):
                raise ValueError("Missing saved investigation.")
            view = self.recover_source(body)
            body["collection"] = view["collection"][2]
        if body.get("collection") != view["collection"][2]:
            raise ValueError("The dataset changed. Reload before pinning this tab.")
        records, meta, _, _ = view.get("whole", view["collection"])
        if not records:
            raise ValueError("Open a dataset first.")
        if body.get("action") == "identify":
            if body.get("scope"):
                records, meta, _, _ = view["collection"]
            return self.binding(records, meta)
        if "binding" in body and body["binding"] != self.binding(records, meta):
            raise ValueError("The original dataset has changed. Reopen the exact dataset to resume.")
        if "recent" not in view:
            ident, watch = view.get("watch", (None, None))
            view["recent"] = source_id(compact(watch.source)) if watch and ident == view["collection"][2] else None
        return {"view": self.state.views.create(view, body), "recent": view["recent"]}

    def check_brief(self, held, bind=False, view=None):
        from loupe_core.server import brief

        state = self.state
        if held is None:
            return {"empty": True}
        records, meta, _, _ = (view or state.current)["collection"]
        text = held["text"]
        binding = None
        if (bind or brief.declared_binding(text) or "loupe-comparison" in text) and records and meta.get("revision"):
            binding = self.binding(records, meta)
        if bind and binding is None:
            raise ValueError("Open a dataset with records before binding a brief.")
        if bind:
            text = brief.bind(text, binding)
        return {"name": held["name"], **brief.check(text, records, binding, meta.get("label_names")),
                **({"bound_text": text} if bind else {})}

    def brief_post(self, view):
        """Open the brief in the body's `text` under its `name`, or close the open one when `text` is null."""
        from loupe_core.server import brief
        try:
            length = int(self.headers.get("Content-Length") or "")
            if not 0 <= length <= 12 * brief.LIMIT + 1024:  # A character is at most twelve bytes of escaped JSON.
                raise ValueError
            body = json.loads(self.rfile.read(length))
            text, name = body["text"], body.get("name")
            bind = body.get("bind", False)
            if not isinstance(bind, bool) or (bind and text is None):
                raise ValueError
            if text is not None and not isinstance(text, str) or not isinstance(name, (str, type(None))):
                raise ValueError
        except (ValueError, TypeError, KeyError):
            return self.send({"error": "Malformed brief"}, 400)
        if text is not None and len(text) > brief.LIMIT:
            return self.send({"error": f"A brief holds at most {brief.LIMIT:,} characters"}, 413)
        if text is not None and not text.strip():
            return self.send({"error": "The brief is empty"}, 400)
        held = None if text is None else {"name": Path(name or "brief.md").name[:200], "text": text}
        try:
            result = self.check_brief(held, bind, view)
        except ValueError as exc:
            return self.send({"error": str(exc)}, 400)
        if bind and len(result["bound_text"]) > brief.LIMIT:
            return self.send({"error": f"A bound brief holds at most {brief.LIMIT:,} characters"}, 413)
        if not body.get("preview") and (not bind or not result["problems"]):
            if bind and held is not None:  # A bind request always carries text, so held is set.
                held["text"] = result["bound_text"]
            view["brief"] = held
        self.detail = {"brief": result.get("name"), **{key: result[key] for key in ("citations", "resolved", "quotations", "found") if key in result}}
        return self.send(result)

    def recent_post(self, path):
        """Open a recent dataset or the bundled example dataset, or drop items from a recent list.
        A request names a recent item by its ID. The path comes from the server's own list, never from the request."""
        state, current, recents = self.state, self.state.current, self.state.recents
        try:
            length = int(self.headers.get("Content-Length") or "")
            if not 0 <= length <= EVENT_LIMIT:
                raise ValueError
            body = json.loads(self.rfile.read(length))
            if not isinstance(body, dict):
                raise ValueError
            ident = body.get("id")
            if not isinstance(ident, (str, type(None))):
                raise ValueError
        except ValueError:
            return self.send({"error": "Malformed request"}, 400)
        if path == "/api/recent/remove":
            # Without an ID, the whole list this server shows is cleared; runs of other work indexes stay.
            if body.get("list") not in RECENT_KINDS:
                return self.send({"error": "Name the recent list to change"}, 400)
            if recents is not None:
                from loupe_core.runs import work_run
                recents.remove(body["list"], ident, index=work_run.index_identity())
            return self.send(state.recent_listing())
        if path == "/api/open-example":
            source, name = {"kind": "location", "location": str(ROOT / "examples/conversations.json")}, "the example dataset"
        else:
            entry = recents.find("datasets", ident) if recents is not None and ident is not None else None
            if entry is None:
                return self.send({"error": "This dataset is no longer in the recent list."}, 404)
            source, name = entry["source"], entry["title"]
        self.detail = {"recent": name}
        watch = state.watching(source, lambda: open_source(source, state.catalogs, state.data_dir))
        try:
            loaded, loaded_meta = watch.load() if watch else open_source(source, state.catalogs, state.data_dir)
        except Missing as exc:
            return self.send({"error": str(exc), "missing": True}, 404)
        except (OSError, ValueError, KeyError, TypeError, ImportError) as exc:
            return self.send({"error": f"Cannot open {name}: {exc}"}, 400)
        current["collection"] = loaded, loaded_meta, secrets.token_hex(8), {"recent": source}
        current["watch"] = current["collection"][2], watch
        state.remember("datasets", source, loaded_meta["title"])
        print(f"Opened {len(loaded):,} records from {name}.", flush=True)
        self.detail = {**self.detail, "records": len(loaded), "title": loaded_meta["title"]}
        return self.send({"total": len(loaded), "title": loaded_meta["title"]})

    def reload_post(self):
        """Read the open collection's files again, when they changed, under the same collection ID, so every tab
        keeps its place. A reload that fails keeps the contents shown before and says what went wrong."""
        current = self.state.current
        records, meta, collection_id, dataset = current["collection"]
        watch = self.state.open_watch()
        if watch is None:
            return self.send({"error": "Only a dataset read from files on this computer can be reloaded."}, 400)
        with watch.lock:
            if current["collection"][2] != collection_id:
                return self.send({"error": "Another dataset was opened."}, 409)
            records, meta = current["collection"][:2]
            loaded, loaded_meta = records, meta
            if watch.changed():
                try:
                    loaded, loaded_meta = watch.load()
                except (OSError, ValueError, KeyError, TypeError, ImportError) as exc:
                    message = str(exc) or type(exc).__name__
                    watch.fail(message)
                    return self.send({"error": f"Cannot reload {meta['title']}: {message}"}, 400)
                # Opening a dataset does not wait for this lock, so another may have opened during the load.
                if current["collection"][2] != collection_id:
                    return self.send({"error": "Another dataset was opened."}, 409)
                current["collection"] = loaded, loaded_meta, collection_id, dataset
                print(f"Reloaded {len(loaded):,} records of {loaded_meta['title']}.", flush=True)
        self.detail = {"records": len(loaded), "title": loaded_meta["title"]}
        return self.send({"total": len(loaded), "added": len(loaded) - len(records), "title": loaded_meta["title"],
                          "version": watch.version, "revision_changed": loaded_meta["revision"] != meta["revision"]})

    def send_records(self, records, meta, query_string):
        """The open collection's records that a search matches, with the facet counts when the query asks for them."""
        try:
            query = parse_qs(query_string, keep_blank_values=True)
            found, facets = search_records(records, query)
            return self.send({"records": found, "total": len(records), "title": meta["title"],
                              **({"facets": facets} if query.get("facets", [""])[0] == "1" else {})})
        except ValueError as exc:
            return self.send({"error": str(exc)}, 400)

    def send_meta(self, records, meta, collection_id, whole=None):
        """What the reader needs to know about the open collection before it lists any records."""
        labels = [r["summary"]["label"] for r in records.values()]
        # A one-label investigation still uses the dataset's two judgment choices.
        choices = labels if whole is None else [r["summary"]["label"] for r in whole.values()]
        return self.send({**meta, "collection_id": collection_id, "catalog": bool(self.state.catalogs),
                          **({"can_update": True} if self.state.updater is not None else {}),
                          "total": len(records), "has_labels": any(label is not None for label in labels),
                          "labels": [{"value": label, "name": meta.get("label_names", {}).get(str(label), str(label)),
                                      "count": labels.count(label)} for label in dict.fromkeys(choices) if label is not None],
                          "splits": list(dict.fromkeys(r["summary"]["split"] for r in records.values()))})
