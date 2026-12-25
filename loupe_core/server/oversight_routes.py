"""The routes of the Oversight pages and the prompt viewer: a run's page, the work index the overview reads, the run
files its items name, and the GEPA pages they link to. app.make_handler decides which requests reach them."""
import json
import os
from pathlib import Path
from urllib.parse import parse_qs

from loupe_core.formats.data_formats import require_finite
from loupe_core.paths import ROOT, WEB
from loupe_core.server.base_handler import BaseHandler, page_bytes


class OversightRoutes(BaseHandler):
    def send_prompts(self, query_string):
        """The prompt viewer, around the GEPA runs opened in the browser, or the example runs when none are open."""
        current = self.state.current
        shell = (WEB / "prompts.html").read_text(encoding="utf-8")
        query = parse_qs(query_string)
        if current.get("prompt_page") and (query.get("work") or query.get("run") == ["example"]):
            shell = shell.replace('href="/prompts" hidden', 'href="/prompts"')
        if not query.get("work"):
            page = current.get("prompt_page")
            if page is None or query.get("run") == ["example"]:
                from loupe_core.runs.export_gepa import build_page, load_themes, read_run
                folder = ROOT / "examples/gepa"
                themes = load_themes(folder / "themes.json")
                runs = [read_run(folder / name, themes) for name in ("seed_run.json", "followup_run.json")]
                page = build_page(runs, "Example GEPA runs", themes)
            from loupe_core.runs.export_gepa import prompt_workspace
            shell = prompt_workspace(shell, page)
        return self.send(page_bytes(shell), mime="text/html; charset=utf-8")

    def send_work_index(self, parsed):
        """The Oversight work index with its counts resolved, or, at /oversight/prompts, a page that one item links to."""
        work = Path(os.environ.get("LOUPE_OVERSIGHT_WORK") or Path.home() / ".config/loupe/oversight-work.json").expanduser()
        try:
            body = work.read_bytes()
        except FileNotFoundError:
            work = ROOT / "examples/oversight-work.json"
            body = work.read_bytes()
        except OSError:
            return self.send({"error": "Cannot read oversight work file"}, 500)
        from loupe_core.runs.overview_counts import resolve_counts
        try:
            items = json.loads(body)
            if not isinstance(items, list):
                raise ValueError("Expected a list of work items")
            if parsed.path == "/oversight/prompts":
                from loupe_core.runs.export_gepa import prompt_history_page
                query = parse_qs(parsed.query)
                from loupe_core.runs.work_run import find_item
                item = find_item(items, query.get("work", [None])[0])
                if "run" in query:
                    return self.send_listed_run(item, query, work.parent)
                index = int(query.get("annotation", ["-1"])[0])
                if item is None or not 0 <= index < len(item.get("annotations") or []):
                    return self.send({"error": "Unknown prompt history"}, 404)
                note = item["annotations"][index]
                if not note.get("prompt_history"):
                    return self.send({"error": "No recorded prompt history"}, 404)
                page = prompt_history_page(str(item.get("title") or item["id"]), note)
                return self.send(page_bytes(page), mime="text/html; charset=utf-8", allow_embedding=True)
            resolved = resolve_counts(items, work.parent)
            try:
                # `loupe.py check` refuses the index with the same message.
                require_finite(resolved, "The work index")
            except ValueError as error:
                return self.send({"error": str(error)}, 400)
            return self.send(resolved)
        except (ValueError, TypeError, AttributeError, KeyError):
            return self.send({"error": "Invalid oversight work index"}, 400)

    def send_listed_run(self, item, query, folder):
        """One GEPA run that a work item's replay plays, in the prompt viewer, opened at the candidate the query
        names. The score chart's dots link here by the run's place in the item's list, never by a path."""
        from loupe_core.runs import gepa_replay
        from loupe_core.runs.export_gepa import build_page
        try:
            index = int(query["run"][0])
        except ValueError:
            return self.send({"error": "Unknown GEPA run"}, 404)
        source = item.get("count_source") if item is not None else None
        try:
            listed = gepa_replay.listed_run(source, folder, index) if isinstance(source, dict) else None
        except ValueError as error:
            # ReplayError, RunError and a bad location are all ValueErrors that name what the run file got wrong.
            return self.send({"error": f"Cannot read the GEPA run: {error}"}, 400)
        if listed is None:
            return self.send({"error": "Unknown GEPA run"}, 404)
        lane, run = listed
        initial = None
        if "candidate" in query:
            wanted = query["candidate"][0]
            initial = next((c["id"] for c in run["cands"] if str(c["id"]) == wanted), None)
            if initial is None:
                return self.send({"error": "Unknown candidate"}, 404)
        title = str(item.get("title") or item["id"]) + (f" · {lane}" if lane else "")
        page = build_page([run], f"{title} · Prompt versions", initial_candidate=initial)
        return self.send(page_bytes(page), mime="text/html; charset=utf-8", allow_embedding=True)

    def send_oversight_page(self, work_id):
        """Inspect a run. A work item whose run is an experiment folder opens as that folder's page."""
        page = (WEB / "oversight.html").read_text(encoding="utf-8")
        if work_id is not None:
            from loupe_core.runs import work_run
            from html import escape
            try:
                # local_request has checked the Host header against this server's own addresses.
                linked = work_run.linked_page(work_id, f"http://{self.headers.get('Host')}")
                if linked is not None:
                    page = linked
                # Opening the page is what lists a run as recent. Pages that only read the run, such as the
                # overview counting its events, go through /api/work-run, which lists nothing.
                self.state.remember("runs", {"kind": "work", "work": work_id, "index": work_run.index_identity()},
                                    work_run.read_run(work_id)[0].get("name") or work_id)
            except work_run.RunError as error:
                # The page shows this error in place of the run.
                page = page.replace('<html lang="en">', '<html lang="en" data-work-error="'
                                    + escape(str(error), quote=True) + '">', 1)
        return self.send(page_bytes(page), mime="text/html; charset=utf-8")

    def send_work_run(self, work_id):
        """The run file, or experiment folder's run.json, that a work item names. Never a path from the request."""
        from loupe_core.runs import work_run
        try:
            run, _ = work_run.read_run(work_id)
        except work_run.RunError as error:
            return self.send({"error": str(error)}, error.status)
        return self.send(run)
