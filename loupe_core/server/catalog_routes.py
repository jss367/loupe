"""The dataset catalog's routes: changing a catalog, opening its datasets or any location, and reading the records and
field values of a catalog dataset without opening it. app.make_handler decides which requests reach them."""
import json
import secrets
from urllib.parse import parse_qs, unquote

from loupe_core.formats.record_builder import record_payload
from loupe_core.server.base_handler import BaseHandler
from loupe_core.server.record_search import filter_records


class CatalogRoutes(BaseHandler):
    def catalog_post(self, action):
        from loupe_core.datasets.catalog import Conflict
        from loupe_core.datasets.locations import inspect
        from loupe_core.datasets.opening import open_entry, open_location
        state, current, data_dir = self.state, self.state.current, self.state.data_dir
        try:
            length = int(self.headers.get("Content-Length") or "")
            if not 0 <= length <= 1024 ** 2:
                raise ValueError
            body = json.loads(self.rfile.read(length))
            if not isinstance(body, dict):
                raise ValueError
        except ValueError:
            return self.send({"error": "Malformed request"}, 400)
        self.detail = {"body": body}
        try:
            if action == "open" and body.get("name") is None:
                # The command line opens a path or URL that no catalog lists.
                dataset = {"location": body.get("location"), "revision": body.get("revision") or None,
                           "split": body.get("split") or None}

                def load():
                    return open_location(dataset["location"], dataset["revision"], dataset["split"], data_dir)
                watch = state.watching({"kind": "location", **dataset}, load)
                try:
                    loaded, loaded_meta = watch.load() if watch else load()
                except (OSError, ValueError, KeyError, TypeError, ImportError) as exc:
                    return self.send({"error": f"Cannot open {body.get('location') or 'a dataset'}: {exc}"}, 400)
                current["collection"] = loaded, loaded_meta, secrets.token_hex(8), dataset
                current["watch"] = current["collection"][2], watch
                state.remember("datasets", {"kind": "location", **dataset}, loaded_meta["title"])
                print(f"Opened {len(loaded):,} records from {body['location']}.", flush=True)
                self.detail = {**self.detail, "records": len(loaded), "title": loaded_meta["title"]}
                return self.send({"total": len(loaded), "title": loaded_meta["title"]})
            catalog = state.find_catalog(body.get("project"))
            if action == "check":
                if not str(body.get("location") or "").strip():
                    raise ValueError("Give a location to check")
                if body.get("name"):
                    return self.send(state.with_projects(catalog.check(body["name"], str(body["location"]),
                                                                       body.get("revision") or None, data_dir)))
                return self.send(inspect(str(body["location"]), body.get("revision") or None, catalog.base, data_dir))
            if action == "save":
                return self.send(state.with_projects(catalog.save(body.get("version"), body.get("original"),
                                                                  body.get("entry") or {}, bool(body.get("pin")), data_dir)))
            if action == "pin":
                return self.send(state.with_projects(catalog.pin(body.get("version"), body.get("name"), data_dir)))
            if action == "note":
                return self.send(state.with_projects(catalog.note(body.get("name"), body.get("notes"),
                                                                  body.get("previous") or "", body.get("location"))))
            if action == "delete":
                return self.send(state.with_projects(catalog.delete(body.get("version"), body.get("name"))))
            if action == "count":
                return self.send(state.with_projects(catalog.count(body.get("name"), data_dir)))
            if action == "heatmap":
                # Counts by two fields over the named datasets, from the field values their counts recorded.
                # The names come in the body, since a large catalog's would not fit in a request line.
                from loupe_core.datasets.field_values import heatmap
                names = body.get("names") or []
                if not isinstance(names, list) or not all(isinstance(name, str) for name in names):
                    raise ValueError("Give the datasets as a list of names")
                _, data = catalog.read()
                return self.send(heatmap({entry["name"]: entry for entry in data["datasets"]}, names,
                                         str(body.get("rows") or ""), str(body.get("columns") or ""), data_dir, catalog.base))
            if action == "open":
                name = body.get("name")
                watch = state.watching({"kind": "catalog", "catalog": str(catalog.path), "name": name},
                                       lambda: open_entry(catalog.entry(name), catalog.base, data_dir))
                loaded, loaded_meta = watch.load() if watch else open_entry(catalog.entry(name), catalog.base, data_dir)
                dataset = {"project": catalog.project, "name": body["name"]}
                current["collection"] = loaded, loaded_meta, secrets.token_hex(8), dataset
                current["watch"] = current["collection"][2], watch
                state.remember("datasets", {"kind": "catalog", "catalog": str(catalog.path), "name": body["name"]}, loaded_meta["title"])
                print(f"Opened {len(loaded):,} records from the {catalog.project} catalog entry {body.get('name')}.", flush=True)
                self.detail = {**self.detail, "records": len(loaded), "title": loaded_meta["title"]}
                return self.send({"total": len(loaded), "title": loaded_meta["title"]})
        except Conflict as exc:
            return self.send({"error": str(exc)}, 409)
        except (OSError, ValueError, KeyError, TypeError, ImportError) as exc:
            return self.send({"error": str(exc) or type(exc).__name__}, 400)
        return self.send({"error": "Not found"}, 404)

    def send_coverage_table(self, query):
        """The field values of one catalog dataset for the coverage page."""
        try:
            return self.send(self.state.coverage_table(parse_qs(query, keep_blank_values=True)))
        except LookupError as exc:
            return self.send({"error": str(exc)}, 404)
        except (OSError, ValueError, KeyError, TypeError, ImportError) as exc:
            return self.send({"error": str(exc) or type(exc).__name__}, 400)

    def send_catalog_records(self, path, query):
        """The records of a catalog dataset that is not open, or one of them when the path names its ID."""
        try:
            loaded, loaded_meta = self.state.listed_collection(query)
            if path == "/api/catalog/records":
                return self.send({"records": filter_records(loaded, query), "total": len(loaded),
                                  "title": loaded_meta["title"]})
            record = loaded.get(unquote(path.removeprefix("/api/catalog/records/")))
            return self.send(record_payload(record) if record else {"error": "Not found"}, 200 if record else 404)
        except LookupError as exc:
            return self.send({"error": str(exc)}, 404)
        except (OSError, ValueError, KeyError, TypeError, ImportError) as exc:
            return self.send({"error": str(exc) or type(exc).__name__}, 400)
