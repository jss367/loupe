"""Loupe: local inspection of conversations, agent trajectories, and surveys."""
import argparse
import json
import os
import subprocess
import sys
from http.server import ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, quote, unquote, urlparse

from loupe_core.formats import trajectory_pairs
from loupe_core.formats.dataset_loaders import (DEFAULT_DATA, GLOOM_META, keep_ids, load_benchmark, load_conversations, load_hf, load_records,
                             read_ids)
from loupe_core.formats.record_builder import record_payload
from loupe_core.paths import ROOT, WEB
# The tests read json_bytes from this module, where it was before the handler was split.
from loupe_core.server.base_handler import json_bytes as json_bytes, page_bytes
from loupe_core.server.catalog_routes import CatalogRoutes
from loupe_core.server.dataset_routes import EVENT_LIMIT, DatasetRoutes
from loupe_core.server.event_log import EventLog
from loupe_core.server.file_watch import Anchors, Watch
from loupe_core.server.oversight_routes import OversightRoutes
from loupe_core.server.recent import Recents, default_path as recent_path, open_source
from loupe_core.server.state import ServerState
from loupe_core.server.updater import RESUME_ENV, UpdateError, Updater

# A reader page now opens about 20 module connections at once, which overflow Python's default backlog of 5.
ThreadingHTTPServer.request_queue_size = 64

WEB_APP_ASSETS = {
    "/favicon.ico": "image/vnd.microsoft.icon",
    "/manifest.webmanifest": "application/manifest+json",
    "/icons/loupe-192.png": "image/png",
    "/icons/loupe-512.png": "image/png",
    "/icons/loupe-maskable-1024.png": "image/png",
}
EMPTY_META = {"source": None, "revision": None, "title": "No dataset open", "source_url": None, "empty": True,
              "note": "Open conversation files or benchmark release files to begin.",
              "review_labels": ["uncertain"], "audit_examples": False}


def make_handler(records=None, survey=None, meta=None, catalogs=(), data_dir=DEFAULT_DATA, log=None,
                 evals=None, updater=None, dataset_source=None, update_notice=None, recents=None, watch=None, anchors=None):
    state = ServerState(records, meta, catalogs, data_dir, log, updater, dataset_source, update_notice, recents, watch, anchors)
    # do_GET and do_POST read the open collection and the catalogs by these names; the route groups read the same
    # objects from self.state.
    current, catalogs = state.current, state.catalogs

    class Handler(DatasetRoutes, CatalogRoutes, OversightRoutes):
        def view_for(self, parsed):
            key = parse_qs(parsed.query, keep_blank_values=True).get("pin", [None])[0]
            if key is None:
                return current
            view = state.views.find(key)
            if view is None:
                message = "This pinned view expired. Reopen the original dataset and resume the saved investigation."
                if parsed.path.startswith("/api/"):
                    self.send({"error": message}, 410)
                else:
                    self.send(page_bytes(f'{message} <a href="/">Open Trajectories</a>'
                                         '<nav data-page="expired"></nav><script src="/nav.js"></script>'), 410, mime="text/html; charset=utf-8")
            return view

        def do_POST(self):
            parsed = urlparse(self.path)
            if not self.local_request():
                return
            # Browsers always send Origin on POST. The custom header needs a CORS
            # preflight, which this server never grants, so other sites cannot post.
            if self.headers.get("Origin") != f"http://{self.headers.get('Host')}" or self.headers.get("X-Loupe-Open") != "1":
                return self.send({"error": "Local same-origin requests only"}, 403)
            if parsed.path == "/api/update" and updater is not None:
                return self.update_loupe()
            if parsed.path == "/api/event":
                return self.event()
            if survey is None and catalogs and parsed.path.startswith("/api/catalog/"):
                return self.catalog_post(parsed.path.removeprefix("/api/catalog/"))
            if survey is None and evals is None and parsed.path in ("/api/brief", "/api/views"):
                view = self.view_for(parsed)
                if view is None:
                    return
                if parsed.path == "/api/brief":
                    return self.brief_post(view)
                try:
                    length = int(self.headers.get("Content-Length") or "")
                    if not 0 < length <= 8 * 1024 * 1024:
                        raise ValueError("The selection is too large.")
                    result = self.pin_view(view.copy(), json.loads(self.rfile.read(length)))
                    return self.send(result)
                except (ValueError, RecursionError) as exc:
                    return self.send({"error": str(exc)}, 400)
            if survey is None and evals is None and parsed.path in ("/api/recent/open", "/api/recent/remove", "/api/open-example"):
                return self.recent_post(parsed.path)
            if survey is None and evals is None and parsed.path == "/api/reload":
                return self.reload_post()
            if survey is not None or evals is not None or parsed.path not in ("/api/open", "/api/preview", "/api/open-run", "/api/open-prompts"):
                return self.send({"error": "Not found"}, 404)
            return self.upload_post(parsed)

        def update_loupe(self):
            if not updater.lock.acquire(blocking=False):
                return self.send({"error": "Loupe is already updating in another window."}, 409)
            try:
                if updater.restart is not None:
                    return self.send({"error": "Loupe is already restarting."}, 409)
                try:
                    changed = updater.apply()
                except UpdateError as exc:
                    return self.send({"error": str(exc)}, 409)
                except (OSError, subprocess.SubprocessError):
                    return self.send({"error": "Loupe could not finish the update. Try again."}, 500)
                if not changed:
                    return self.send({"updated": False})
                updater.restart = current["collection"][3] or {}
                try:
                    return self.send({"updated": True, "instance": updater.instance})
                finally:
                    # Stop serving the old code even if the window closed during the update.
                    self.server.shutdown()
            finally:
                updater.lock.release()

        def event(self):
            """A page's report of what the server cannot see, such as a saved review or a script error.
            The reply says whether a log is kept, so pages stop reporting when none is."""
            try:
                length = int(self.headers.get("Content-Length") or "")
                if not 0 <= length <= EVENT_LIMIT:
                    raise ValueError
                body = json.loads(self.rfile.read(length))
                if not isinstance(body, dict):
                    raise ValueError
            except ValueError:
                return self.send({"error": "Malformed event"}, 400)
            if log:
                log("page", **{key: value for key, value in body.items() if key not in ("ts", "event")})
            return self.send({"logged": bool(log)}, quiet=True)

        def do_GET(self):
            parsed = urlparse(self.path)
            if not self.local_request():
                return
            if parsed.path in WEB_APP_ASSETS:
                return self.send((WEB / parsed.path.lstrip("/")).read_bytes(), mime=WEB_APP_ASSETS[parsed.path])
            view = current
            if parsed.path in ("/covariates", "/experiment", "/api/meta", "/api/brief", "/api/records",
                               "/api/catalog/named-splits") or parsed.path.startswith(("/api/records/", "/api/pairs/")):
                view = self.view_for(parsed)
                if view is None:
                    return
            records, meta, collection_id, open_dataset = view["collection"]
            if parsed.path == "/theme.js":
                return self.send((WEB / "theme.js").read_bytes(), mime="text/javascript; charset=utf-8")
            if parsed.path in ("/workspace.css", "/stage-diagram.css", "/replay.css", "/heatmap.css"):
                return self.send((WEB / parsed.path[1:]).read_bytes(), mime="text/css; charset=utf-8")
            if evals is not None:
                if parsed.path in ("/", "/index.html"):
                    status, page = evals.page(parse_qs(parsed.query, keep_blank_values=True))
                    return self.send(page_bytes(page), status, mime="text/html; charset=utf-8")
                return self.send({"error": "Not found"}, 404)
            if survey is not None:
                if parsed.path in ("/", "/index.html"):
                    return self.send((WEB / "survey.html").read_bytes(), mime="text/html; charset=utf-8")
                if parsed.path in ("/events.js", "/survey.mjs", "/survey-model.mjs"):
                    return self.send((WEB / parsed.path[1:]).read_bytes(), mime="text/javascript; charset=utf-8")
                if parsed.path == "/api/survey/meta":
                    return self.send(survey.meta())
                if parsed.path in ("/api/survey/responses", "/api/survey/validate"):
                    try:
                        return self.send(survey.query(parse_qs(parsed.query),
                                         validate_only=parsed.path == "/api/survey/validate"))
                    except ValueError as exc:
                        return self.send({"error": str(exc)}, 400)
                if parsed.path.startswith("/api/survey/respondents/"):
                    ident = unquote(parsed.path.removeprefix("/api/survey/respondents/"))
                    respondent = survey.respondents.get(ident)
                    if respondent is not None:
                        from loupe_core.formats.survey import match_spans
                        needle = parse_qs(parsed.query).get("q", [""])[0]
                        return self.send({**respondent, "matches": {
                            q: match_spans(text, needle) for q, text in respondent["answers"].items()
                            if survey.questions[q]["kind"] == "text"
                        }})
                return self.send({"error": "Not found"}, 404)
            if parsed.path in ("/", "/index.html"):
                return self.send((WEB / "index.html").read_bytes(), mime="text/html; charset=utf-8")
            if parsed.path == "/experiment" and meta.get("experiment"):
                from loupe_core.runs.experiment import page
                html = page(meta["experiment"], records, parse_qs(parsed.query))
                return self.send(page_bytes(html), mime="text/html; charset=utf-8")
            if parsed.path == "/covariates":
                from loupe_core.tools import evalstats
                if meta.get("empty"):
                    return self.send(page_bytes(evalstats.no_dataset_page()), mime="text/html; charset=utf-8")
                status, page = evalstats.conversation_page(records, meta["title"], parse_qs(parsed.query, keep_blank_values=True), meta)
                return self.send(page_bytes(page), status, mime="text/html; charset=utf-8")
            if parsed.path == "/prompts":
                return self.send_prompts(parsed.query)
            if parsed.path == "/oversight":
                return self.send_oversight_page(parse_qs(parsed.query).get("work", [None])[0])
            if parsed.path == "/api/work-run":
                return self.send_work_run(parse_qs(parsed.query).get("work", [None])[0])
            if parsed.path == "/oversight/overview":
                return self.send((WEB / "overview.html").read_bytes(), mime="text/html; charset=utf-8")
            if parsed.path in ("/oversight-work.json", "/oversight/prompts"):
                return self.send_work_index(parsed)
            if parsed.path == "/oversight-example.json":
                return self.send((ROOT / "examples/oversight-run.json").read_bytes(), mime="application/json")
            if parsed.path == "/breakdown":
                return self.send((WEB / "breakdown.html").read_bytes(), mime="text/html; charset=utf-8")
            if parsed.path == "/brief":
                return self.send((WEB / "brief.html").read_bytes(), mime="text/html; charset=utf-8")
            if parsed.path == "/api/brief":
                return self.send(self.check_brief(view["brief"], view=view))
            if parsed.path == "/catalog" and catalogs:
                return self.send((WEB / "catalog.html").read_bytes(), mime="text/html; charset=utf-8")
            if parsed.path == "/api/catalog" and catalogs:
                # An unknown or missing project lists the first; the listing names the one it shows.
                project = parse_qs(parsed.query).get("project", [None])[0]
                catalog = next((c for c in catalogs if c.project == project), catalogs[0])
                return self.send(state.with_projects(catalog.listing()))
            if parsed.path in ("/prompts.mjs", "/prompt-history.mjs", "/prompt-diff.mjs", "/monitor-comparison.mjs", "/score-stats.mjs", "/monitor-bootstrap.mjs", "/comparison-ui.mjs", "/oversight.mjs", "/batch-compare.mjs", "/batch-pairs.mjs", "/run-format.mjs", "/overview.mjs", "/overview-flow.mjs", "/overview-frame.mjs", "/overview-records.mjs", "/overview-scores.mjs", "/run-timeline.mjs", "/monitor-leaderboard.mjs", "/stage-diagram.mjs", "/app.mjs", "/reader-state.mjs", "/reader-format.mjs", "/search-marks.mjs", "/url-state.mjs", "/record-list.mjs", "/repeats.mjs", "/column-counts.mjs", "/conversation.mjs", "/file-changes.mjs", "/structure.mjs", "/structure-model.mjs", "/judge.mjs", "/reviews.mjs", "/transfer.mjs", "/annotations.mjs", "/dataset-info.mjs", "/dataset-open.mjs", "/layout.mjs", "/keyboard.mjs", "/shortcuts.mjs", "/quote-marks.mjs", "/breakdown.mjs", "/model.mjs", "/judge-model.mjs", "/score-axis.mjs", "/record-groups.mjs", "/record-filter.mjs", "/record-search.mjs", "/message-text.mjs", "/tool-calls.mjs", "/annotations-model.mjs", "/highlight.mjs", "/sharing.mjs", "/images.mjs", "/phases.mjs", "/catalog.mjs", "/catalog-state.mjs", "/catalog-columns.mjs", "/catalog-table.mjs", "/catalog-listing.mjs", "/catalog-charts.mjs", "/catalog-detail.mjs", "/catalog-overview.mjs", "/catalog-actions.mjs", "/catalog-editor.mjs", "/catalog-model.mjs", "/coverage.mjs", "/coverage-model.mjs", "/heatmap.mjs", "/heatmap-model.mjs", "/mix-comparison.mjs", "/mix-comparison-view.mjs", "/named-splits.mjs", "/events.js", "/nav.js"):
                return self.send((WEB / parsed.path[1:]).read_bytes(), mime="text/javascript; charset=utf-8")
            if parsed.path == "/coverage" and catalogs:
                return self.send((WEB / "coverage.html").read_bytes(), mime="text/html; charset=utf-8")
            if parsed.path == "/api/catalog/coverage" and catalogs:
                return self.send_coverage_table(parsed.query)
            if parsed.path == "/api/catalog/named-splits" and catalogs:
                return self.send(state.catalog_named_splits(parse_qs(parsed.query), meta, open_dataset))
            if parsed.path == "/api/catalog/records" or parsed.path.startswith("/api/catalog/records/"):
                return self.send_catalog_records(parsed.path, parse_qs(parsed.query, keep_blank_values=True))
            if parsed.path in ("/investigations.mjs", "/investigation-model.mjs", "/recent-list.mjs", "/reader-start.mjs", "/oversight-start.mjs", "/file-watch.mjs", "/card-fields.mjs",
                               "/split-coverage.mjs", "/split-coverage-model.mjs"):
                return self.send((WEB / parsed.path[1:]).read_bytes(), mime="text/javascript; charset=utf-8")
            if parsed.path == "/api/recent":
                return self.send(state.recent_listing())
            if "whole" in view and parsed.path.startswith("/api/records") and parse_qs(parsed.query).get("whole") == ["1"]:
                records, meta = view["whole"][:2]
            if parsed.path == "/api/records":
                return self.send_records(records, meta, parsed.query)
            if parsed.path == "/api/update" and updater is not None:
                return self.send({"instance": updater.instance}, quiet=True)
            if parsed.path == "/api/files":
                # Every open reader asks every few seconds, so these requests stay out of the log.
                watch = state.open_watch()
                try:
                    found = watch.status() if watch else {"watched": False}
                except (OSError, ValueError) as exc:
                    found = {"watched": True, "changed": True, "version": watch.version if watch else 0, "error": str(exc)}
                return self.send({**found, "collection_id": collection_id}, quiet=True)
            if parsed.path == "/api/meta":
                return self.send_meta(records, meta, collection_id, view["whole"][0] if "whole" in view else None)
            if parsed.path.startswith("/api/pairs/"):
                ident = unquote(parsed.path.removeprefix("/api/pairs/"))
                record = records.get(ident)
                if record and (partner := records.get(record["summary"].get("twin_id"))):
                    return self.send(trajectory_pairs.compare(record, partner))
            if parsed.path.startswith("/api/records/"):
                ident = unquote(parsed.path.removeprefix("/api/records/"))
                record = records.get(ident)
                if record:
                    return self.send(record_payload(record))
            self.send({"error": "Not found"}, 404)

    Handler.state = state
    return Handler


def default_catalogs(environ=os.environ, data_dir=DEFAULT_DATA):
    """Catalog files when --catalog is absent: those in $LOUPE_CATALOG, separated like PATH entries,
    or else datasets.yaml in the data directory, so the Datasets page is always reachable."""
    listed = [Path(p) for p in environ.get("LOUPE_CATALOG", "").split(os.pathsep) if p]
    return listed or [data_dir / "datasets.yaml"]


def resume_dataset(dataset, catalogs, data_dir):
    from loupe_core.datasets.opening import open_entry, open_location

    if "recent" in dataset:
        # A dataset reopened from the recent list resumes the way it was reopened.
        if not isinstance(dataset["recent"], dict):
            raise ValueError("The dataset's recent item is unreadable")
        return open_source(dataset["recent"], catalogs, data_dir)
    if "name" in dataset:
        project = next((catalog for catalog in catalogs if catalog.project == dataset["project"]), None)
        if project is None:
            raise ValueError("The dataset's catalog is unavailable")
        return open_entry(project.entry(dataset["name"]), project.base, data_dir)
    return open_location(dataset["location"], dataset.get("revision"), dataset.get("split"), data_dir)


def resumed_source(dataset, catalogs):
    """The recent-style source of a dataset an update resumes, so its files are watched as before the update."""
    if isinstance(dataset.get("recent"), dict):
        return dataset["recent"]
    if "name" in dataset:
        project = next((catalog for catalog in catalogs if catalog.project == dataset.get("project")), None)
        return None if project is None else {"kind": "catalog", "catalog": str(project.path), "name": dataset["name"]}
    return {"kind": "location", **{key: dataset.get(key) for key in ("location", "revision", "split")}}


def main():
    from loupe_core.formats.benchmark import CHOICES, DEFAULT_DATA as benchmark_data
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--data-dir", type=Path, help="Dataset directory (defaults to data/ or data/benchmark/ for --benchmark)")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--survey", type=Path, help="Open a loupe.survey.v1 JSON export")
    modes.add_argument("--conversations", type=Path, nargs="+", metavar="FILE",
                       help="Open CSV, TSV, JSON, JSON Lines, Parquet, or Inspect .eval files as one collection")
    modes.add_argument("--eval-results", type=Path, nargs="+", metavar="FILE",
                       help="Open judged results, one row per prompt and run, as a covariate breakdown and paired comparison "
                            "(JSON Lines, JSON, or CSV)")
    modes.add_argument("--benchmark", choices=CHOICES, help="Open the author release of STRIDE, Gloom, ControlArena, or all three")
    modes.add_argument("--hf", metavar="DATASET", help="Download and open a Hugging Face dataset (owner/name or its URL)")
    parser.add_argument("--id-field", help="For --eval-results: the field holding the prompt ID")
    parser.add_argument("--run-field", help="For --eval-results: the field naming the run or model")
    parser.add_argument("--outcome-field", help="For --eval-results: the field holding the judged outcome")
    parser.add_argument("--revision", help="Branch, tag, or commit for --hf (defaults to main or the URL's revision)")
    parser.add_argument("--split", help="Load only this split of --hf")
    parser.add_argument("--limit", type=int, help="Load at most this many records from --hf")
    parser.add_argument("--catalog", type=Path, nargs="+", metavar="FILE",
                        help="Dataset catalog YAML files, one per project, to list, edit, and open datasets from "
                             "at /catalog (defaults to $LOUPE_CATALOG, or else datasets.yaml in the data directory; "
                             "a missing file is created on first save)")
    parser.add_argument("--log", type=Path, metavar="FILE", default=os.environ.get("LOUPE_LOG") or None,
                        help="Append a JSON Lines record of requests, opened datasets, and what the pages report, "
                             "such as saved reviews and script errors (defaults to $LOUPE_LOG)")
    from loupe_core.formats.delimited import parse_columns
    parser.add_argument("--ids", type=Path, metavar="FILE",
                        help="Show only the records whose ID is listed in FILE: .json array, .jsonl/.ndjson objects "
                             "with an \"id\" field, .csv/.tsv with an \"id\" column, or literal lines for other suffixes")
    parser.add_argument("--columns", type=parse_columns, metavar="JSON", help="CSV/TSV columns, e.g. {\"prompt\":\"question\",\"response\":\"answer\"}")
    args = parser.parse_args()
    if not args.eval_results and (args.id_field or args.run_field or args.outcome_field):
        parser.error("--id-field, --run-field, and --outcome-field apply only to --eval-results")
    if args.columns is not None and not (args.conversations or args.hf):
        parser.error("--columns applies to --conversations or --hf")
    columns = {"*": args.columns} if args.columns is not None else None
    if not args.hf and (args.revision or args.split or args.limit is not None):
        parser.error("--revision, --split, and --limit apply only to --hf")
    if args.ids and (args.survey or args.eval_results):
        parser.error("--ids does not apply to --survey or --eval-results")
    ids = None
    if args.ids:
        try:
            ids = read_ids(args.ids)
        except (OSError, ValueError, TypeError) as exc:
            parser.error(f"Cannot read --ids: {exc}")
    if args.limit is not None and args.limit < 1:
        parser.error("--limit must be at least 1")
    catalog_paths = args.catalog or default_catalogs()
    if args.catalog and (args.survey or args.eval_results):
        parser.error("--catalog does not apply to --survey or --eval-results")
    catalogs = []
    if catalog_paths and not (args.survey or args.eval_results):
        from loupe_core.datasets.catalog import projects
        catalogs = projects(catalog_paths)
        unreadable = [(c, error) for c in catalogs if (error := c.listing().get("error"))]
        if len(catalogs) == 1 and unreadable:
            parser.error(f"Cannot read catalog: {unreadable[0][1]}")
        # With several projects, one broken file should not hide the others; its page shows the error.
        for c, error in unreadable:
            print(f"Cannot read the {c.project} catalog: {error}", flush=True)
    # Catalog datasets share the default data directory, whatever --data-dir names for the dataset opened at start.
    log = None
    if args.log:
        try:
            log = EventLog(args.log)
        except OSError as exc:
            parser.error(f"Cannot write the log: {exc}")
    resume_payload = os.environ.pop(RESUME_ENV, None)
    updater = None if args.survey or args.eval_results else Updater.for_service(ROOT)
    resume = {}
    update_notice = None
    if updater is not None and resume_payload is not None:
        update_notice = "Loupe updated."
        try:
            dataset = json.loads(resume_payload)
            if isinstance(dataset, dict):
                resume = dataset
        except ValueError:
            pass
    # The revisions of datasets that grow, kept beside the recent list (see file_watch.py).
    anchors = Anchors(recent_path().parent / "revisions.json")
    resumed, watch = None, None
    if resume.get("uploaded"):
        update_notice = "Loupe updated. Open your uploaded dataset again to continue."
    elif resume:
        watch = Watch.of(resumed_source(resume, catalogs), catalogs, anchors,
                         lambda: resume_dataset(resume, catalogs, DEFAULT_DATA))
        try:
            resumed = watch.load() if watch else resume_dataset(resume, catalogs, DEFAULT_DATA)
        except (OSError, ValueError, KeyError, TypeError, ImportError):
            update_notice = "Loupe updated, but could not reopen your dataset. Open it again to continue."

    recents = Recents(recent_path())
    served = {"catalogs": catalogs, "data_dir": DEFAULT_DATA, "log": log,
              "updater": updater, "update_notice": update_notice, "recents": recents, "anchors": anchors}

    def remember(source, meta):
        """List the dataset opened at startup among the recent ones, with full paths so any server can reopen it."""
        listed = None if args.ids is None else str(args.ids.expanduser().resolve())
        recents.add("datasets", {**source, "ids": listed}, meta["title"])

    def select(records, meta):
        if ids is None:
            return records, meta
        try:
            kept, meta, missing = keep_ids(records, meta, ids)
        except ValueError as exc:
            parser.error(str(exc))
        if missing:
            print(f"{missing:,} IDs listed in {args.ids} are not in the dataset", flush=True)
        return kept, meta

    if args.survey:
        from loupe_core.formats.survey import Survey
        try:
            survey = Survey.load(args.survey)
        except (OSError, ValueError, KeyError, TypeError) as exc:
            parser.error(f"Cannot open survey: {exc}")
        handler = make_handler(survey=survey, log=log)
        count = len(survey.respondents)
    elif args.eval_results:
        from loupe_core.tools import evalstats
        try:
            evals = evalstats.EvalPages.load(args.eval_results, args.id_field, args.run_field, args.outcome_field)
        except (OSError, ValueError, KeyError, TypeError) as exc:
            parser.error(f"Cannot open results: {exc}")
        handler, count = make_handler(evals=evals, log=log), len(evals.table.outcome)
    elif resumed is not None:
        records, meta = resumed
        handler, count = make_handler(records, meta=meta, dataset_source=resume, watch=watch, **served), len(records)
    elif args.conversations:
        paths = [str(path.expanduser().resolve()) for path in args.conversations]
        # One file with no column mapping is the same dataset `loupe.py open` would load, so both share one entry.
        source: dict[str, Any] = ({"kind": "location", "location": paths[0]} if len(paths) == 1 and args.columns is None
                                  else {"kind": "files", "paths": paths, "columns": args.columns})

        def listed():
            """The files' records, kept to the ID list read again from disk when --ids names one."""
            records, meta = load_conversations(*args.conversations, columns=columns)
            if args.ids is not None:
                records, meta, _ = keep_ids(records, meta, read_ids(args.ids))
            return records, meta

        def first():
            """The first load, which reports IDs the list names that the files lack, and stops when it names none of them."""
            return select(*load_conversations(*args.conversations, columns=columns))
        watch = Watch.of({**source, "ids": None if args.ids is None else str(args.ids.expanduser().resolve())},
                         catalogs, anchors, listed)
        try:
            records, meta = watch.load(first) if watch else first()
        except (OSError, ValueError, KeyError, TypeError) as exc:
            parser.error(f"Cannot open conversations: {exc}")
        remember(source, meta)
        handler, count = make_handler(records, meta=meta, watch=watch, **served), len(records)
    elif args.benchmark:
        try:
            records, meta = load_benchmark(args.data_dir or benchmark_data, args.benchmark)
        except (OSError, ValueError, KeyError, TypeError) as exc:
            parser.error(f"Cannot open benchmark: {exc}")
        records, meta = select(records, meta)
        remember({"kind": "benchmark", "selection": args.benchmark,
                  "directory": str((args.data_dir or benchmark_data).expanduser().resolve())}, meta)
        handler, count = make_handler(records, meta=meta, **served), len(records)
    elif args.hf:
        try:
            records, meta = load_hf(args.hf, args.data_dir or DEFAULT_DATA / "hf", args.revision, args.split, args.limit, columns=columns)
        except (OSError, ValueError, KeyError, TypeError) as exc:
            parser.error(f"Cannot open Hugging Face dataset: {exc}")
        records, meta = select(records, meta)
        # The download directory is kept when --data-dir names one, so reopening finds the files already there.
        remember({"kind": "hf", "dataset": args.hf, "revision": args.revision, "split": args.split, "limit": args.limit,
                  "columns": args.columns, "directory": str(args.data_dir.expanduser().resolve()) if args.data_dir else None}, meta)
        handler, count = make_handler(records, meta=meta, **served), len(records)
    elif args.data_dir or any((DEFAULT_DATA / f"gloom-{split}.parquet").exists() for split in ("train", "test")):
        records = load_records(args.data_dir or DEFAULT_DATA)
        records, meta = select(records, GLOOM_META)
        remember({"kind": "gloom", "directory": str((args.data_dir or DEFAULT_DATA).expanduser().resolve())}, meta)
        handler, count = make_handler(records, meta=meta, **served), len(records)
    else:
        # Without a dataset, Loupe starts empty and files are opened from the browser.
        if ids is not None:
            parser.error("--ids requires a dataset at startup; use --conversations, --benchmark, --hf, or --data-dir")
        handler, count = make_handler({}, meta=EMPTY_META, **served), None
    server = ThreadingHTTPServer(("127.0.0.1", args.port), handler)
    loaded = "No dataset open." if count is None else f"Loaded {count:,} records."
    start_path = "/oversight/overview" if count is None else ""
    print(f"{loaded} Loupe: http://127.0.0.1:{server.server_port}{start_path}", flush=True)
    for c in catalogs:
        print(f"Dataset catalog for {c.project}: http://127.0.0.1:{server.server_port}/catalog?project={quote(c.project)} "
              f"({c.path})", flush=True)
    if log:
        log("start", args=sys.argv[1:], url=f"http://127.0.0.1:{server.server_port}", records=count)
    if log:  # The first write can fail, as on a full disk.
        print(f"Logging events to {log.path}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    if updater is not None and updater.restart is not None:
        updater.restart_process()


if __name__ == "__main__":
    main()
