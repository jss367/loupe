"""The recent list: its file, reopening what it names, and the server routes around it. Synthetic data in temporary directories only."""
import contextlib
import io
import json
import os
import stat
import sys
import tempfile
import threading
import unittest
from datetime import datetime, timedelta, timezone
from http.server import ThreadingHTTPServer
from pathlib import Path
from typing import Any
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from loupe_core.datasets.catalog import Catalog
from loupe_core.server import recent
from loupe_core.server.app import EMPTY_META, make_handler, resume_dataset
from loupe_core.server.recent import Missing, Recents, default_path, describe, open_source

MESSAGES = [{"role": "user", "content": "Summarize the meeting."}, {"role": "assistant", "content": "Three decisions were made."}]
START = datetime(2026, 3, 1, 12, 0, tzinfo=timezone.utc)


def rows(*ids):
    return "".join(json.dumps({"id": ident, "messages": MESSAGES}) + "\n" for ident in ids)


class Scratch(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        # macOS reaches its temporary directory through a link, and the server resolves the paths it keeps.
        self.root = Path(scratch.name).resolve()
        self.recents = Recents(self.root / "state" / "recent.json")

    def write(self, name, text):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
        return path


class StoreTests(Scratch):
    def titles(self, kind="datasets"):
        return [entry["title"] for entry in self.recents.listing()[kind]]

    def test_the_default_file_is_in_the_configuration_directory_unless_the_environment_names_one(self):
        self.assertEqual(default_path({}), Path.home() / ".config/loupe/recent.json")
        self.assertEqual(default_path({"LOUPE_RECENT": str(self.root / "list.json")}), self.root / "list.json")

    def test_the_newest_item_is_first_and_an_item_opened_again_moves_up_without_a_duplicate(self):
        for minutes, name in enumerate(["a", "b", "c"]):
            self.recents.add("datasets", {"kind": "location", "location": f"/data/{name}.jsonl"}, name, START + timedelta(minutes=minutes))
        self.assertEqual(self.titles(), ["c", "b", "a"])
        # Unset fields do not make a second entry for the same dataset, and the newer title replaces the older.
        self.recents.add("datasets", {"kind": "location", "location": "/data/a.jsonl", "split": None}, "a again", START + timedelta(hours=1))
        self.assertEqual(self.titles(), ["a again", "c", "b"])
        first = self.recents.listing()["datasets"][0]
        self.assertEqual((first["origin"], first["opened"], first["kind"]), ("/data/a.jsonl", "2026-03-01T13:00:00+00:00", "location"))
        # The same location at another split is another dataset.
        self.recents.add("datasets", {"kind": "location", "location": "/data/a.jsonl", "split": "test"}, "a test")
        self.assertEqual(len(self.titles()), 4)

    def test_the_list_keeps_only_the_most_recent_items_and_each_kind_has_its_own(self):
        recents = Recents(self.recents.path, limit=3)
        for index in range(5):
            recents.add("datasets", {"kind": "location", "location": f"/data/{index}.jsonl"}, str(index))
        recents.add("runs", {"kind": "work", "work": "round-review"}, "Round review")
        listing = recents.listing()
        self.assertEqual([entry["title"] for entry in listing["datasets"]], ["4", "3", "2"])
        self.assertEqual([(entry["title"], entry["origin"], entry["work"]) for entry in listing["runs"]],
                         [("Round review", "Work index · round-review", "round-review")])
        self.assertEqual(len(json.loads(recents.path.read_text())["datasets"]), 3)

    def test_a_missing_corrupt_or_malformed_file_is_an_empty_list_that_the_next_item_replaces(self):
        empty: dict[str, list] = {"datasets": [], "runs": []}
        self.assertEqual(self.recents.listing(), empty)
        for text in ("{not json", "[]", '"text"', '{"datasets": "many", "runs": 3}', ""):
            self.write("state/recent.json", text)
            with self.subTest(text=text):
                self.assertEqual(self.recents.listing(), empty)
        good = {"source": {"kind": "location", "location": "/data/kept.jsonl"}, "title": "kept", "opened": "2026-03-01T12:00:00+00:00"}
        self.write("state/recent.json", json.dumps({"datasets": [
            "text", {"title": "no source", "opened": "x"}, {"source": "text", "title": "t", "opened": "x"},
            {"source": {"kind": "location"}, "title": 3, "opened": "x"}, good, dict(good)], "runs": None}))
        self.assertEqual(self.titles(), ["kept"])
        self.write("state/recent.json", "{not json")
        self.recents.add("datasets", {"kind": "location", "location": "/data/new.jsonl"}, "new")
        self.assertEqual(self.titles(), ["new"])
        self.assertEqual(json.loads(self.recents.path.read_text())["format"], recent.FORMAT)

    def test_an_item_that_cannot_be_described_is_still_listed(self):
        self.write("state/recent.json", json.dumps({"datasets": [
            {"source": {"kind": "files", "paths": ["/data/a.jsonl", "relative.jsonl"]}, "title": "mixed", "opened": "x"},
            {"source": {"kind": "telepathy"}, "title": "odd", "opened": "x"}]}))
        self.assertEqual([(entry["title"], entry["origin"]) for entry in self.recents.listing()["datasets"]],
                         [("mixed", "Unknown source"), ("odd", "Unknown source")])

    def test_items_are_removed_one_at_a_time_or_all_at_once(self):
        for name in ("a", "b"):
            self.recents.add("datasets", {"kind": "location", "location": f"/data/{name}.jsonl"}, name)
        self.recents.add("runs", {"kind": "work", "work": "w"}, "Run")
        ident = self.recents.listing()["datasets"][1]["id"]
        self.assertEqual(self.recents.find("datasets", ident)["title"], "a")
        self.recents.remove("datasets", ident)
        self.assertIsNone(self.recents.find("datasets", ident))
        self.assertEqual(self.titles(), ["b"])
        self.recents.remove("datasets", "absent")
        self.recents.remove("datasets")
        self.assertEqual((self.titles(), self.titles("runs")), ([], ["Run"]))
        # Clearing for one work index keeps the runs of another.
        self.recents.add("runs", {"kind": "work", "work": "w", "index": "/first/index.json"}, "First")
        self.recents.add("runs", {"kind": "work", "work": "w", "index": "/second/index.json"}, "Second")
        self.recents.remove("runs", index="/first/index.json")
        self.assertEqual(self.titles("runs"), ["Second", "Run"])

    @unittest.skipIf(recent.fcntl is None, "flock is not available here")
    def test_a_change_waits_while_another_server_holds_the_shared_file(self):
        # Another server is another Recents with its own thread lock, so only the lock on the file keeps them apart.
        other = Recents(self.recents.path)
        self.recents.add("datasets", {"kind": "location", "location": "/data/a.jsonl"}, "a")
        with other.locked():
            lists = other.read()
            adding = threading.Thread(target=self.recents.add, args=("datasets", {"kind": "location", "location": "/data/b.jsonl"}, "b"))
            adding.start()
            adding.join(0.3)
            self.assertTrue(adding.is_alive())
            lists["datasets"] = []
            other.write(lists)
        adding.join()
        self.assertEqual(self.titles(), ["b"])

    def test_the_file_is_private_and_a_list_that_cannot_be_saved_does_not_raise(self):
        self.recents.add("datasets", {"kind": "location", "location": "/data/a.jsonl"}, "a")
        if os.name == "posix":
            self.assertEqual(stat.S_IMODE(self.recents.path.stat().st_mode), 0o600)
        self.assertEqual([path.name for path in self.recents.path.parent.iterdir()], ["recent.json"])
        # A file where the directory should be: nothing can be written there.
        blocked = Recents(self.write("blocker", "") / "recent.json")
        with contextlib.redirect_stdout(io.StringIO()) as printed:
            blocked.add("datasets", {"kind": "location", "location": "/data/a.jsonl"}, "a")
        self.assertIn("Cannot save the recent list", printed.getvalue())
        self.assertEqual(blocked.listing(), {"datasets": [], "runs": []})

    def test_each_kind_of_source_says_where_it_comes_from(self):
        home = str(Path.home())
        for source, expected in [
                ({"kind": "location", "location": f"{home}/runs/eval.jsonl"}, "~/runs/eval.jsonl"),
                ({"kind": "location", "location": "hf://datasets/owner/name", "split": "test", "revision": "main"},
                 "hf://datasets/owner/name · split test · revision main"),
                ({"kind": "files", "paths": ["/data/run/a.jsonl"]}, "/data/run/a.jsonl"),
                ({"kind": "files", "paths": ["/data/run/a.jsonl", "/data/run/b.jsonl"], "ids": "/data/keep.txt"},
                 "2 files in /data/run · ID list keep.txt"),
                ({"kind": "catalog", "catalog": f"{home}/project/datasets.yaml", "name": "runs"}, "Catalog dataset in ~/project/datasets.yaml"),
                ({"kind": "hf", "dataset": "owner/name", "split": "train", "limit": 2000}, "Hugging Face · owner/name · split train · first 2,000 rows"),
                ({"kind": "benchmark", "selection": "all", "directory": "/data/benchmark"}, "Benchmark release in /data/benchmark"),
                ({"kind": "gloom", "directory": "/data"}, "Gloom release in /data"),
                ({"kind": "work", "work": "round-review"}, "Work index · round-review")]:
            with self.subTest(source=source):
                self.assertEqual(describe(source), expected)


class OpenSourceTests(Scratch):
    def open(self, source, catalogs=()):
        return open_source(source, list(catalogs), self.root / "cache")

    def test_a_location_and_a_set_of_files_open_again_with_their_id_list(self):
        one, two = self.write("runs/one.jsonl", rows("a", "b")), self.write("runs/two.jsonl", rows("c"))
        records, meta = self.open({"kind": "location", "location": str(one)})
        self.assertEqual((len(records), meta["title"]), (2, "one.jsonl"))
        records, meta = self.open({"kind": "files", "paths": [str(one), str(two)]})
        self.assertEqual(len(records), 3)
        ids = self.write("keep.txt", "a\nc\n")
        records, meta = self.open({"kind": "files", "paths": [str(one), str(two)], "ids": str(ids)})
        self.assertEqual(sorted(record["summary"]["source_id"] for record in records.values()), ["a", "c"])
        self.assertIn("2 listed", meta["title"])

    def test_a_table_opens_again_with_its_column_mapping(self):
        table = self.write("answers.csv", "question,answer\nCapital of France?,Paris\n")
        records, _ = self.open({"kind": "files", "paths": [str(table)], "columns": {"prompt": "question", "response": "answer"}})
        self.assertEqual(len(records), 1)

    def test_a_catalog_dataset_opens_again_whether_or_not_this_server_lists_its_catalog(self):
        self.write("project/runs.jsonl", rows("a", "b"))
        catalog_file = self.write("project/datasets.yaml", "datasets:\n- name: runs\n  location: runs.jsonl\n")
        source = {"kind": "catalog", "catalog": str(catalog_file), "name": "runs"}
        for catalogs in ([], [Catalog(catalog_file)]):
            records, meta = self.open(source, catalogs)
            self.assertEqual((len(records), meta["title"]), (2, "runs"))
        with self.assertRaisesRegex(Missing, "no longer lists a dataset named gone"):
            self.open({**source, "name": "gone"})
        catalog_file.unlink()
        with self.assertRaisesRegex(Missing, "No catalog file is at .*datasets.yaml"):
            self.open(source)

    def test_a_hugging_face_dataset_and_a_benchmark_release_open_again_with_their_settings(self):
        loaded: tuple[dict, dict] = ({"r": {}}, {"title": "owner/name"})
        with patch("loupe_core.formats.dataset_loaders.load_hf", return_value=loaded) as load_hf:
            self.open({"kind": "hf", "dataset": "owner/name", "split": "test", "limit": 50, "columns": {"prompt": "q"}})
            self.open({"kind": "hf", "dataset": "owner/name", "directory": str(self.root / "downloads")})
        self.assertEqual(load_hf.call_args_list[0].args, ("owner/name", self.root / "cache" / "hf", None, "test", 50))
        self.assertEqual(load_hf.call_args_list[0].kwargs, {"columns": {"*": {"prompt": "q"}}})
        # A download directory named with --data-dir is used again, so the files are not fetched twice.
        self.assertEqual(load_hf.call_args_list[1].args[1], self.root / "downloads")
        with patch("loupe_core.formats.dataset_loaders.load_benchmark", return_value=loaded) as load_benchmark:
            self.open({"kind": "benchmark", "selection": "gloom", "directory": str(self.root)})
        self.assertEqual(load_benchmark.call_args.args, (self.root, "gloom"))

    def test_what_has_moved_is_reported_as_missing_and_other_failures_keep_their_reason(self):
        gone = self.root / "runs" / "gone.jsonl"
        for source in ({"kind": "location", "location": str(gone)}, {"kind": "files", "paths": [str(gone)]},
                       {"kind": "files", "paths": ["relative.jsonl"]}, {"kind": "benchmark", "directory": str(gone.parent)},
                       {"kind": "gloom", "directory": str(gone.parent)}):
            with self.subTest(source=source), self.assertRaisesRegex(Missing, "It may have been moved, renamed, or deleted"):
                self.open(source)
        present = self.write("runs/one.jsonl", rows("a"))
        with self.assertRaisesRegex(Missing, "No ID list is at"):
            self.open({"kind": "location", "location": str(present), "ids": str(self.root / "keep.txt")})
        # A directory without the release files is missing its data, not a crash.
        with self.assertRaisesRegex(Missing, "gloom-train.parquet"):
            self.open({"kind": "gloom", "directory": str(present.parent)})
        broken = self.write("runs/broken.jsonl", "{not json\n")
        with self.assertRaises(ValueError) as raised:
            self.open({"kind": "location", "location": str(broken)})
        self.assertNotIsInstance(raised.exception, Missing)
        with self.assertRaisesRegex(ValueError, "cannot open this kind"):
            self.open({"kind": "telepathy"})

    def test_a_dataset_reopened_from_the_list_resumes_after_an_update(self):
        path = self.write("runs/one.jsonl", rows("a", "b"))
        records, _ = resume_dataset({"recent": {"kind": "location", "location": str(path)}}, [], self.root / "cache")
        self.assertEqual(len(records), 2)
        with self.assertRaises(ValueError):
            resume_dataset({"recent": "text"}, [], self.root / "cache")


class RouteTests(Scratch):
    def setUp(self):
        super().setUp()
        self.catalog = Catalog(self.root / "project" / "datasets.yaml")
        self.serve(recents=self.recents)

    def serve(self, **served):
        handler = make_handler({}, meta=EMPTY_META, catalogs=[self.catalog], data_dir=self.root / "cache", **served)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.url = f"http://127.0.0.1:{self.server.server_port}"

    def get(self, path):
        with build_opener(ProxyHandler({})).open(self.url + path) as response:
            return json.load(response)

    def post(self, path, body, headers=None):
        base = {"Origin": self.url, "X-Loupe-Open": "1", "Content-Type": "application/json"}
        for name, value in (headers or {}).items():
            if value is None:
                base.pop(name, None)
            else:
                base[name] = value
        raw = body if isinstance(body, bytes) else json.dumps(body).encode()
        try:
            # The server prints a line for each dataset it opens.
            with contextlib.redirect_stdout(io.StringIO()), build_opener(ProxyHandler({})).open(Request(self.url + path, raw, base)) as response:
                return response.status, json.load(response)
        except HTTPError as error:
            with error:
                return error.code, json.load(error)

    def titles(self, kind="datasets"):
        return [entry["title"] for entry in self.get("/api/recent")[kind]]

    def test_datasets_opened_by_location_or_from_the_catalog_are_listed_and_uploads_are_not(self):
        self.assertEqual(self.get("/api/recent"), {"datasets": [], "runs": []})
        path = self.write("runs/one.jsonl", rows("a", "b"))
        self.assertEqual(self.post("/api/catalog/open", {"location": str(path)})[0], 200)
        self.write("project/listed.jsonl", rows("c"))
        self.write("project/datasets.yaml", "datasets:\n- name: listed\n  location: listed.jsonl\n")
        self.assertEqual(self.post("/api/catalog/open", {"name": "listed"})[0], 200)
        listing = self.get("/api/recent")["datasets"]
        self.assertEqual([(entry["title"], entry["kind"]) for entry in listing], [("listed", "catalog"), ("one.jsonl", "location")])
        self.assertTrue(listing[1]["origin"].endswith("runs/one.jsonl"))
        # A failed open is not remembered.
        self.assertEqual(self.post("/api/catalog/open", {"location": str(self.root / "absent.jsonl")})[0], 400)
        # Files sent from the browser have no path to open again.
        raw = rows("u").encode()
        files = json.dumps([{"name": "upload.jsonl", "size": len(raw)}])
        status, _ = self.post("/api/open", raw, {"X-Loupe-Files": files, "Content-Type": None})
        self.assertEqual((status, self.get("/api/meta")["title"]), (200, "upload"))
        self.assertEqual(self.titles(), ["listed", "one.jsonl"])

    def test_one_request_reopens_a_recent_dataset_and_moves_it_to_the_top(self):
        first, second = self.write("runs/one.jsonl", rows("a", "b")), self.write("runs/two.jsonl", rows("c"))
        for path in (first, second):
            self.post("/api/catalog/open", {"location": str(path)})
        self.assertEqual(self.titles(), ["two.jsonl", "one.jsonl"])
        before = self.get("/api/meta")["collection_id"]
        ident = self.get("/api/recent")["datasets"][1]["id"]
        self.assertEqual(self.post("/api/recent/open", {"id": ident}), (200, {"total": 2, "title": "one.jsonl"}))
        meta = self.get("/api/meta")
        self.assertEqual((meta["title"], meta["total"]), ("one.jsonl", 2))
        self.assertNotEqual(meta["collection_id"], before)
        self.assertEqual(self.titles(), ["one.jsonl", "two.jsonl"])

    def test_a_dataset_that_moved_says_so_stays_closed_and_can_be_removed(self):
        path = self.write("runs/one.jsonl", rows("a"))
        self.post("/api/catalog/open", {"location": str(path)})
        kept = self.write("runs/kept.jsonl", rows("b", "c"))
        self.post("/api/catalog/open", {"location": str(kept)})
        path.rename(path.with_name("renamed.jsonl"))
        ident = self.get("/api/recent")["datasets"][1]["id"]
        before = self.get("/api/meta")["collection_id"]
        status, reply = self.post("/api/recent/open", {"id": ident})
        self.assertEqual((status, reply["missing"]), (404, True))
        self.assertRegex(reply["error"], r"^No file or folder is at .*one\.jsonl\. It may have been moved, renamed, or deleted\.$")
        self.assertEqual(self.get("/api/meta")["collection_id"], before)
        # A file that is there but unreadable keeps the loader's reason.
        kept.write_text("{not json\n")
        status, reply = self.post("/api/recent/open", {"id": self.get("/api/recent")["datasets"][0]["id"]})
        self.assertEqual(status, 400)
        self.assertTrue(reply["error"].startswith("Cannot open kept.jsonl: "), reply)
        status, listing = self.post("/api/recent/remove", {"list": "datasets", "id": ident})
        self.assertEqual((status, [entry["title"] for entry in listing["datasets"]]), (200, ["kept.jsonl"]))
        self.assertEqual(self.post("/api/recent/open", {"id": ident}), (404, {"error": "This dataset is no longer in the recent list."}))
        self.assertEqual(self.post("/api/recent/remove", {"list": "datasets"})[1], {"datasets": [], "runs": []})

    def test_the_example_dataset_opens_and_is_listed(self):
        status, reply = self.post("/api/open-example", {})
        self.assertEqual((status, reply["title"]), (200, "conversations.json"))
        listing = self.get("/api/recent")["datasets"]
        self.assertEqual([entry["title"] for entry in listing], ["conversations.json"])
        self.assertTrue(listing[0]["origin"].endswith("examples/conversations.json"))

    def test_requests_from_other_origins_and_malformed_requests_are_refused(self):
        self.post("/api/catalog/open", {"location": str(self.write("runs/one.jsonl", rows("a")))})
        ident = self.get("/api/recent")["datasets"][0]["id"]
        for path, body in (("/api/recent/open", {"id": ident}), ("/api/recent/remove", {"list": "datasets"}), ("/api/open-example", {})):
            for headers in ({"Origin": "http://evil.example"}, {"X-Loupe-Open": None}, {"Sec-Fetch-Site": "cross-site"},
                            {"Host": "evil.example"}):
                with self.subTest(path=path, headers=headers):
                    self.assertEqual(self.post(path, body, headers)[0], 403)
        self.assertEqual(self.titles(), ["one.jsonl"])
        malformed: list[tuple[str, Any]] = [
            ("/api/recent/open", b"[]"), ("/api/recent/open", b"{not json"), ("/api/recent/open", {"id": 7}),
            ("/api/recent/remove", {"list": "everything"}), ("/api/recent/remove", {"id": ident})]
        for path, sent in malformed:
            with self.subTest(path=path, sent=sent):
                self.assertEqual(self.post(path, sent)[0], 400)
        # A request cannot name a path: only an ID from the server's own list opens anything.
        self.assertEqual(self.post("/api/recent/open", {"id": str(self.root / "runs/one.jsonl")})[0], 404)
        self.assertEqual(self.post("/api/recent/open", {"location": str(self.root / "runs/one.jsonl")})[0], 404)
        self.assertEqual(self.titles(), ["one.jsonl"])
        opener = build_opener(ProxyHandler({}))
        with self.assertRaises(HTTPError) as refused:
            opener.open(Request(self.url + "/api/recent", headers={"Sec-Fetch-Site": "cross-site"}))
        refused.exception.close()
        self.assertEqual(refused.exception.code, 403)

    def test_a_server_without_a_list_remembers_nothing_and_still_opens_datasets(self):
        self.serve()
        path = self.write("runs/one.jsonl", rows("a"))
        self.assertEqual(self.post("/api/catalog/open", {"location": str(path)})[0], 200)
        self.assertEqual(self.get("/api/recent"), {"datasets": [], "runs": []})
        self.assertEqual(self.post("/api/recent/remove", {"list": "runs"}), (200, {"datasets": [], "runs": []}))
        self.assertEqual(self.post("/api/recent/open", {"id": "0" * 16})[0], 404)
        self.assertEqual(self.post("/api/open-example", {})[0], 200)

    def test_the_pages_get_their_scripts_and_covariates_says_when_no_dataset_is_open(self):
        opener = build_opener(ProxyHandler({}))
        for name, text in (("recent-list.mjs", "renderRecent"), ("reader-start.mjs", "showStart"), ("oversight-start.mjs", "Recent runs")):
            with self.subTest(name=name), opener.open(f"{self.url}/{name}") as response:
                self.assertTrue(response.headers["Content-Type"].startswith("text/javascript"))
                self.assertIn(text, response.read().decode())
        with opener.open(self.url + "/covariates") as response:
            page = response.read().decode()
        self.assertIn("<h1>No dataset is open</h1>", page)
        self.assertIn('<a href="/">Open a dataset in Trajectories</a>', page)
        self.assertNotIn("Cannot break this dataset down", page)

    def test_a_run_opened_from_the_work_index_is_listed(self):
        run = {"name": "Round review", "events": [{"iteration": "1", "stage": "monitor", "status": "passed", "summary": "Flagged."}]}
        self.write("work/run.json", json.dumps(run))
        self.write("work/folder/run.json", json.dumps({**run, "name": "Checkpoints", "format": "loupe.run.v1", "resources": []}))
        index = self.write("work/index.json", json.dumps([
            {"id": "plain", "title": "Plain run", "run": {"path": "run.json"}},
            {"id": "folder", "title": "Experiment folder", "run": {"path": "folder"}},
            {"id": "broken", "title": "No such file", "run": {"path": "absent.json"}}]))
        opener = build_opener(ProxyHandler({}))
        with patch.dict(os.environ, {"LOUPE_OVERSIGHT_WORK": str(index)}):
            # Reading a run, as the overview does to count its events, doesn't list it; opening its page does.
            self.assertEqual(self.get("/api/work-run?work=plain")["name"], "Round review")
            self.assertEqual(self.titles("runs"), [])
            with opener.open(self.url + "/oversight?work=plain") as response:
                response.read()
            # An experiment folder is embedded in the page, so the page request is what opens it.
            with opener.open(self.url + "/oversight?work=folder") as response:
                self.assertIn(b'id="embedded-run"', response.read())
            with self.assertRaises(HTTPError) as failed:
                opener.open(self.url + "/api/work-run?work=broken")
            failed.exception.close()
            with opener.open(self.url + "/oversight?work=broken") as response:
                self.assertIn(b"data-work-error", response.read())
            self.assertEqual([(entry["title"], entry["origin"], entry["work"]) for entry in self.get("/api/recent")["runs"]],
                             [("Checkpoints", "Work index · folder", "folder"), ("Round review", "Work index · plain", "plain")])
            self.assertEqual({entry["source"]["index"] for entry in self.recents.read()["runs"]}, {str(index)})
            status, listing = self.post("/api/recent/remove", {"list": "runs", "id": self.get("/api/recent")["runs"][0]["id"]})
            self.assertEqual([entry["title"] for entry in listing["runs"]], ["Round review"])

    def test_a_run_from_another_work_index_is_not_listed_where_its_id_would_name_another_run(self):
        run = {"name": "Round review", "events": [{"iteration": "1", "stage": "monitor", "status": "passed", "summary": "Flagged."}]}
        self.write("first/run.json", json.dumps(run))
        self.write("second/run.json", json.dumps({**run, "name": "Other review"}))
        first = self.write("first/index.json", json.dumps([{"id": "plain", "title": "Plain run", "run": {"path": "run.json"}}]))
        second = self.write("second/index.json", json.dumps([{"id": "plain", "title": "Other run", "run": {"path": "run.json"}}]))
        def open_run():
            with build_opener(ProxyHandler({})).open(self.url + "/oversight?work=plain") as response:
                response.read()
        with patch.dict(os.environ, {"LOUPE_OVERSIGHT_WORK": str(first)}):
            open_run()
        with patch.dict(os.environ, {"LOUPE_OVERSIGHT_WORK": str(second)}):
            self.assertEqual(self.titles("runs"), [])
            open_run()
            self.assertEqual(self.titles("runs"), ["Other review"])
        with patch.dict(os.environ, {"LOUPE_OVERSIGHT_WORK": str(first)}):
            self.assertEqual(self.titles("runs"), ["Round review"])
        # Both runs stay in the shared file, each with the index its ID belongs to.
        self.assertEqual([entry["source"]["index"] for entry in self.recents.read()["runs"]], [str(second), str(first)])
        # Clearing the runs one server shows leaves the runs of the other index for its server.
        with patch.dict(os.environ, {"LOUPE_OVERSIGHT_WORK": str(first)}):
            self.assertEqual(self.post("/api/recent/remove", {"list": "runs"}), (200, {"datasets": [], "runs": []}))
        self.assertEqual([entry["source"]["index"] for entry in self.recents.read()["runs"]], [str(second)])
        with patch.dict(os.environ, {"LOUPE_OVERSIGHT_WORK": str(second)}):
            self.assertEqual(self.titles("runs"), ["Other review"])


class StartupTests(Scratch):
    def start(self, *args):
        """Run the server's start to the point where it would listen, with its list in the scratch directory."""
        from loupe_core.server import app as server
        with patch.object(sys, "argv", ["server.py", *map(str, args)]), patch.object(server, "ThreadingHTTPServer") as http, \
                patch.object(server, "DEFAULT_DATA", self.root / "data"), patch.object(server, "default_catalogs", return_value=[]), \
                patch.dict(os.environ, {"LOUPE_RECENT": str(self.recents.path)}), contextlib.redirect_stdout(io.StringIO()):
            server.main()
        return http.call_args.args[1]

    def sources(self):
        return [entry["source"] for entry in self.recents.read()["datasets"]]

    def test_files_named_on_the_command_line_are_listed_with_full_paths(self):
        one, two = self.write("runs/one.jsonl", rows("a", "b")), self.write("runs/two.jsonl", rows("c"))
        self.start("--conversations", one)
        # One file is the dataset `loupe.py open` would load, so the two ways of opening it share an entry.
        self.assertEqual(self.sources(), [{"kind": "location", "location": str(one)}])
        ids = self.write("keep.txt", "a\n")
        self.start("--conversations", one, two, "--ids", ids)
        self.assertEqual(self.sources()[0], {"kind": "files", "paths": [str(one), str(two)], "ids": str(ids)})
        self.assertIn("1 listed", self.recents.listing()["datasets"][0]["title"])
        table = self.write("answers.csv", "question,answer\nCapital of France?,Paris\n")
        self.start("--conversations", table, "--columns", '{"prompt":"question","response":"answer"}')
        self.assertEqual(self.sources()[0]["kind"], "files")
        self.assertEqual({key: value for key, value in self.sources()[0]["columns"].items() if value}, {"prompt": "question", "response": "answer"})
        # Every entry opens again from the list alone.
        for source in self.sources():
            with self.subTest(source=source):
                self.assertTrue(open_source(source, [], self.root / "cache")[0])

    def test_a_start_with_no_dataset_lists_nothing(self):
        self.start()
        self.assertFalse(self.recents.path.exists())


if __name__ == "__main__":
    unittest.main()
