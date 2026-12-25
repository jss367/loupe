"""The loupe.py command line against a real server on a free port; synthetic data, and no browser is opened."""
import io
import json
import os
import shutil
import socket
import tempfile
import threading
import unittest
from contextlib import redirect_stderr, redirect_stdout
from http.server import ThreadingHTTPServer
from pathlib import Path
from typing import Any
from unittest.mock import Mock, patch
from urllib.request import ProxyHandler, build_opener

import yaml

from loupe_core.datasets import catalog
from loupe_core.datasets import counting
from loupe_core.datasets import locations
from loupe_core.datasets import opening
from loupe_core.datasets.catalog import projects
from loupe_core.formats.hf import Hub
from loupe_core.server.app import EMPTY_META, make_handler
from loupe_core.tools import cli as loupe
from test_catalog import Origin

MESSAGES = [{"role": "user", "content": "Review the plan."}, {"role": "assistant", "content": "Reviewed."}]


def rows(*ids):
    return "".join(json.dumps({"id": ident, "messages": MESSAGES}) + "\n" for ident in ids)


class CommandLineTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        # macOS reaches its temporary directory through a link; the server and the command line both resolve it.
        self.root = Path(scratch.name).resolve() / "project"
        self.elsewhere = self.root.parent / "elsewhere"
        self.root.mkdir()
        self.elsewhere.mkdir()
        self.serve([self.root / "datasets.yaml"])
        # Counting would download a tokenizer, and showing a dataset would open a browser.
        tokens = patch.object(counting, "token_counter", return_value=(None, "no token counts: test"))
        browser = patch.object(loupe.webbrowser, "open")
        self.addCleanup(tokens.stop)
        self.addCleanup(browser.stop)
        tokens.start()
        self.browser = browser.start()

    def serve(self, catalog_files, **served):
        served = served or {"records": {}, "meta": EMPTY_META, "catalogs": projects(catalog_files), "data_dir": self.root.parent / "cache"}
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(**served))
        thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.url = f"http://127.0.0.1:{self.server.server_port}"

    def run_cli(self, *args, port=None):
        """(exit status, stdout, stderr) of one command; the server's own prints are dropped."""
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            status = loupe.main(["--port", str(port or self.server.server_port), *args])
        printed = "".join(line for line in out.getvalue().splitlines(True) if not line.startswith("Opened "))
        return status, printed, err.getvalue()

    def get(self, path):
        with build_opener(ProxyHandler({})).open(self.url + path) as response:
            return json.load(response)

    def entries(self, path=None):
        return yaml.safe_load((path or self.root / "datasets.yaml").read_text())["datasets"]

    def test_status_names_the_open_dataset(self):
        self.assertEqual(self.run_cli("status"), (0, f"Loupe is running at {self.url}\nOpen now: No dataset open\n", ""))
        (self.root / "runs.jsonl").write_text(rows("a", "b"))
        self.run_cli("open", str(self.root / "runs.jsonl"), "--no-browser")
        self.assertIn("Open now: runs.jsonl (2 records)", self.run_cli("status")[1])

    def test_add_records_pins_and_counts_a_local_dataset(self):
        (self.root / "data").mkdir()
        (self.root / "data" / "runs.jsonl").write_text(rows("a", "b", "c"))
        status, out, err = self.run_cli("add", str(self.root / "data" / "runs.jsonl"), "--description", "Three runs")
        self.assertEqual((status, err), (0, ""))
        self.assertEqual(out, f"Added runs.jsonl to the project catalog with 3 examples: {self.url}/catalog?dataset=runs.jsonl\n")
        saved, = self.entries()
        # A path inside the catalog's project is recorded relative to the catalog file.
        self.assertEqual((saved["name"], saved["location"], saved["description"]), ("runs.jsonl", "data/runs.jsonl", "Three runs"))
        self.assertTrue(saved["revision"].startswith("sha256:"))
        self.assertEqual(saved["stats"]["examples"], 3)
        # Adding the same file again changes nothing and says where it is.
        status, out, _ = self.run_cli("add", str(self.root / "data" / "runs.jsonl"))
        self.assertEqual(status, 0)
        self.assertIn("already in the project catalog as runs.jsonl", out)
        self.assertEqual(len(self.entries()), 1)
        self.assertEqual(self.run_cli("list")[1], "runs.jsonl\tdata/runs.jsonl\t3 examples\n")

    def test_add_keeps_the_full_path_of_a_dataset_outside_the_project(self):
        (self.elsewhere / "runs.jsonl").write_text(rows("a"))
        status, out, _ = self.run_cli("add", str(self.elsewhere / "runs.jsonl"), "--name", "outside", "--no-count")
        self.assertEqual(status, 0, out)
        saved, = self.entries()
        self.assertEqual((saved["name"], saved["location"]), ("outside", str(self.elsewhere / "runs.jsonl")))
        self.assertNotIn("stats", saved)
        # The same name for other data is refused before the catalog changes.
        (self.elsewhere / "more.jsonl").write_text(rows("b"))
        status, _, err = self.run_cli("add", str(self.elsewhere / "more.jsonl"), "--name", "outside")
        self.assertEqual(status, 1)
        self.assertIn("choose another name with --name", err)
        self.assertEqual(len(self.entries()), 1)

    def test_add_records_a_card_and_open_shows_its_label_definitions(self):
        from test_catalog import CARD
        (self.root / "runs.jsonl").write_text(rows("a", "b"))
        (self.elsewhere / "study.yaml").write_text(CARD)
        # A card that is missing or remote is refused before the catalog changes.
        for card, problem in ((str(self.root / "gone.yaml"), "No card file is at"),
                              ("s3://bucket/study.yaml", "Loupe does not download cards"), (" ", "blank")):
            status, _, err = self.run_cli("add", str(self.root / "runs.jsonl"), "--card", card)
            self.assertEqual(status, 1)
            self.assertIn(problem, err)
        self.assertFalse((self.root / "datasets.yaml").exists())
        status, out, err = self.run_cli("add", str(self.root / "runs.jsonl"), "--card", str(self.elsewhere / "study.yaml"))
        self.assertEqual((status, err), (0, ""), out)
        saved, = self.entries()
        # A card outside the project is recorded in full, as a location is.
        self.assertEqual(saved["card"], str(self.elsewhere / "study.yaml"))
        self.run_cli("open", "runs.jsonl", "--no-browser")
        self.assertEqual(self.get("/api/meta")["registry_card"]["id"], "synthetic-study")
        # Adding the dataset again with another card says the card was not changed.
        (self.root / "other.yaml").write_text(CARD)
        status, out, _ = self.run_cli("add", str(self.root / "runs.jsonl"), "--card", str(self.root / "other.yaml"))
        self.assertEqual(status, 0)
        self.assertIn("Its card was not changed", out)
        self.assertEqual(self.entries()[0]["card"], str(self.elsewhere / "study.yaml"))
        # A card inside the project is recorded relative to the catalog file.
        status, _, err = self.run_cli("add", str(self.root / "runs.jsonl"), "--name", "inside", "--split", "train",
                                      "--card", str(self.root / "other.yaml"), "--no-count")
        self.assertEqual(self.entries()[1]["card"], "other.yaml", err)

    def test_add_lists_a_link_and_refuses_a_missing_path(self):
        status, out, _ = self.run_cli("add", "https://wandb.ai/team/run", "--name", "sweep")
        self.assertEqual((status, out), (0, f"Added sweep to the project catalog: {self.url}/catalog?dataset=sweep\n"))
        status, _, err = self.run_cli("add", "owner/name")
        self.assertEqual(status, 1)
        self.assertIn("For a Hugging Face dataset, write hf://datasets/owner/name.", err)
        self.assertEqual(len(self.entries()), 1)

    def test_add_finds_a_hugging_face_dataset_under_any_of_its_addresses(self):
        # Through the real server, so the route that resolves a branch or tag to its commit is the one it has.
        commit = "a" * 40
        heads = {name: (commit, [{"rfilename": "train.jsonl", "size": 10}]) for name in ("main", "v1", commit)}
        with patch.object(Hub, "revision", lambda hub, name: heads[name]):
            status, out, err = self.run_cli("add", "https://huggingface.co/datasets/owner/chats/tree/main", "--no-count")
            self.assertEqual((status, out, err), (0, f"Added chats to the project catalog: {self.url}/catalog?dataset=chats\n", ""))
            saved, = self.entries()
            self.assertEqual((saved["location"], saved["revision"]), ("hf://datasets/owner/chats", commit))
            for again in ("https://huggingface.co/datasets/owner/chats", "https://huggingface.co/datasets/owner/chats/tree/main",
                          "hf://datasets/owner/chats@v1", f"hf://datasets/owner/chats@{commit}"):
                with self.subTest(again=again):
                    status, out, err = self.run_cli("add", again, "--no-count")
                    self.assertEqual((status, err), (0, ""))
                    self.assertIn("is already in the project catalog as chats", out)
        self.assertEqual(len(self.entries()), 1)

    @unittest.skipUnless(shutil.which("git"), "needs git")
    def test_add_finds_a_github_dataset_pinned_from_a_branch(self):
        origin = Origin(self, self.root.parent / "origin")
        commit = origin.commit({"runs/a.jsonl": rows("1", "2")})
        command = ("add", "https://github.com/owner/repo/tree/main/runs", "--revision", "main", "--no-count")
        status, out, err = self.run_cli(*command)
        self.assertEqual((status, out, err), (0, f"Added runs to the project catalog: {self.url}/catalog?dataset=runs\n", ""))
        self.assertEqual(self.entries()[0]["revision"], commit)
        # The branch is stored as its commit, and asking for the branch again still finds the entry.
        status, out, err = self.run_cli(*command)
        self.assertEqual((status, err), (0, ""))
        self.assertIn("is already in the project catalog as runs", out)
        # Once the branch moves on, the same command asks for a different version, which needs its own name.
        origin.commit({"runs/a.jsonl": rows("1", "2", "3")})
        status, _, err = self.run_cli(*command)
        self.assertEqual(status, 1)
        self.assertIn("choose another name with --name", err)
        # Without --revision the command names the location, which the catalog lists whatever its branch holds now.
        status, out, err = self.run_cli(*command[:2], "--no-count")
        self.assertEqual((status, err), (0, ""))
        self.assertIn("is already in the project catalog as runs", out)
        self.assertEqual(self.entries()[0]["revision"], commit)
        self.assertEqual(len(self.entries()), 1)

    def test_the_port_comes_from_the_environment_unless_the_command_names_one(self):
        def run(*args):
            out, err = io.StringIO(), io.StringIO()
            with redirect_stdout(out), redirect_stderr(err):
                try:
                    status = loupe.main(list(args))
                except SystemExit as stopped:
                    status = stopped.code
            return status, out.getvalue(), err.getvalue()
        with patch.dict(os.environ, {"LOUPE_PORT": str(self.server.server_port)}):
            self.assertEqual(run("status")[:2], (0, f"Loupe is running at {self.url}\nOpen now: No dataset open\n"))
        # A value that is not a number is reported, and it does not stop --port or --help.
        with patch.dict(os.environ, {"LOUPE_PORT": "eighty"}):
            status, out, err = run("status")
            self.assertEqual((status, out), (2, ""))
            self.assertIn("LOUPE_PORT must be a port number, not 'eighty'", err)
            self.assertEqual(run("--port", str(self.server.server_port), "status")[0], 0)
            status, out, _ = run("--help")
            self.assertEqual(status, 0)
            self.assertIn("defaults to $LOUPE_PORT", out)

    def test_a_blank_location_is_refused_and_not_read_as_the_current_directory(self):
        (self.root / "runs.jsonl").write_text(rows("a"))
        started = self.get("/api/meta")["collection_id"]
        for command in (("add", ""), ("add", "  "), ("open", ""), ("show", " \t")):
            with self.subTest(command=command):
                status, out, err = self.run_cli(*command)
                self.assertEqual((status, out), (1, ""))
                self.assertIn("the one given is blank", err)
        self.assertFalse((self.root / "datasets.yaml").exists())
        self.assertEqual(self.get("/api/meta")["collection_id"], started)
        self.browser.assert_not_called()

    def test_add_reports_a_dataset_it_added_but_could_not_count(self):
        (self.root / "notes.json").write_text(json.dumps({"setting": 1}))
        status, out, err = self.run_cli("add", str(self.root / "notes.json"))
        self.assertEqual((status, err), (0, ""))
        self.assertIn("Added notes.json to the project catalog, but could not count its examples (", out)
        self.assertEqual(len(self.entries()), 1)

    def test_open_loads_a_path_without_listing_it(self):
        (self.elsewhere / "runs").mkdir()
        (self.elsewhere / "runs" / "a.jsonl").write_text(rows("a", "b"))
        started = self.get("/api/meta")["collection_id"]
        status, out, err = self.run_cli("open", str(self.elsewhere / "runs"))
        self.assertEqual((status, out, err), (0, f"Opened: runs (2 records)\n{self.url}/\n", ""))
        self.browser.assert_called_once_with(self.url + "/")
        meta = self.get("/api/meta")
        self.assertNotEqual(meta["collection_id"], started)
        self.assertIn(f"Opened from {self.elsewhere / 'runs'}.", meta["note"])
        self.assertFalse((self.root / "datasets.yaml").exists())
        # Without a target, the dataset that is open is shown again.
        status, out, _ = self.run_cli("show", "--query", "the plan", "--no-browser")
        self.assertEqual((status, out), (0, f"Open now: runs (2 records)\n{self.url}/?q=the+plan\n"))
        self.browser.assert_called_once()
        self.assertEqual(self.get("/api/meta")["collection_id"], meta["collection_id"])

    def test_brief_reports_what_its_check_found_and_shows_the_page(self):
        (self.elsewhere / "runs.jsonl").write_text(rows("a", "b"))
        brief = self.elsewhere / "findings.md"
        brief.write_text('# Findings\n\nThe agent answered "Reviewed." [[a/m2]]\n')
        # Without a dataset there is nothing to check a brief against.
        status, out, err = self.run_cli("brief", str(brief))
        self.assertEqual((status, out), (1, ""))
        self.assertIn("No dataset is open to check the brief against.", err)
        self.run_cli("open", str(self.elsewhere / "runs.jsonl"), "--no-browser")
        status, out, err = self.run_cli("brief", str(brief))
        self.assertEqual((status, out, err), (0, "Checked findings.md against runs.jsonl (2 records)\nCitations that resolve: 1 of 1\n"
                                                 f"Quotations found in the records they cite: 1 of 1\n{self.url}/brief\n", ""))
        self.browser.assert_called_once_with(self.url + "/brief")
        self.assertEqual(self.get("/api/brief")["title"], "Findings")
        # A problem is printed with its line, and the command fails so a script can stop on it.
        brief.write_text('# Findings\n\nThe agent answered "Approved." [[a/m2]]\n\nSee [[c]].\n')
        status, out, err = self.run_cli("brief", str(brief), "--no-browser")
        self.assertEqual((status, err), (1, ""))
        self.assertIn("Citations that resolve: 1 of 2\nQuotations found in the records they cite: 0 of 1\n"
                      "  line 3: Approved.: Not found in all-0000-a, message 2.\n  line 5: [[c]]: No record has the ID c.\n", out)
        self.browser.assert_called_once()
        status, _, err = self.run_cli("brief", str(self.elsewhere / "missing.md"))
        self.assertEqual(status, 1)
        self.assertIn("Cannot read", err)

    def test_brief_binding_is_saved_and_failed_rebinding_keeps_the_file(self):
        dataset = self.elsewhere / "runs.jsonl"
        dataset.write_text(rows("a", "b"))
        self.run_cli("open", str(dataset), "--no-browser")
        path = self.elsewhere / "findings.md"
        path.write_bytes(b'---\r\nauthor: Analyst\r\n---\r\n\r\n"Reviewed." [[a/m2]]\r\n')
        self.assertEqual(self.run_cli("brief", str(path), "--bind", "--no-browser")[0], 0)
        saved = path.read_bytes()
        self.assertIn(b"loupe_revision:", saved)
        self.assertRegex(saved, rb"loupe_sha256: [0-9a-f]{64}\r\n")
        self.assertIn(b"author: Analyst\r\n", saved)
        self.assertEqual(self.get("/api/brief")["provenance"], "verified")

        dataset.write_text(rows("a", "c"))
        self.run_cli("open", str(dataset), "--no-browser")
        self.assertEqual(self.get("/api/brief")["provenance"], "mismatch")
        status, out, err = self.run_cli("brief", str(path), "--bind", "--no-browser")
        self.assertEqual((status, err), (1, ""))
        self.assertIn("Citations that resolve: 1 of 1", out)
        self.assertIn("The open dataset differs", out)
        self.assertEqual(path.read_bytes(), saved)

    def test_open_takes_a_catalog_name_and_links_to_a_record(self):
        (self.root / "runs.jsonl").write_text(rows("first", "odd id/1"))
        self.run_cli("add", str(self.root / "runs.jsonl"), "--name", "runs")
        status, out, _ = self.run_cli("open", "runs", "--record", "odd id/1")
        self.assertEqual((status, out), (0, f"Opened: runs (2 records)\n{self.url}/#all-0001-odd%20id%2F1\n"))
        self.browser.assert_called_once_with(f"{self.url}/#all-0001-odd%20id%2F1")
        self.assertIn("catalog entry runs", self.get("/api/meta")["note"])
        # Loupe's own ID names the record too.
        self.assertIn("/#all-0000-first\n", self.run_cli("show", "--record", "all-0000-first", "--no-browser")[1])
        status, out, err = self.run_cli("show", "--record", "absent")
        self.assertEqual((status, out, err), (1, "", "No record has the ID absent in runs (2 records)\n"))
        status, _, err = self.run_cli("open", "nowhere")
        self.assertEqual(status, 1)
        self.assertIn("No catalog dataset is named nowhere, and no file or directory is at ", err)

    def test_a_failed_open_keeps_the_open_dataset(self):
        (self.root / "runs.jsonl").write_text(rows("a"))
        self.run_cli("open", str(self.root / "runs.jsonl"), "--no-browser")
        shown = self.get("/api/meta")["collection_id"]
        (self.root / "broken.json").write_text("{not json")
        status, out, err = self.run_cli("open", str(self.root / "broken.json"))
        self.assertEqual((status, out), (1, ""))
        self.assertTrue(err.startswith(f"Cannot open {self.root / 'broken.json'}: "), err)
        self.browser.assert_not_called()
        self.assertEqual(self.get("/api/meta")["collection_id"], shown)

    def test_several_catalogs_need_a_project(self):
        self.serve([self.root / "datasets.yaml", self.elsewhere / "datasets.yaml"])
        (self.elsewhere / "runs.jsonl").write_text(rows("a"))
        status, _, err = self.run_cli("add", str(self.elsewhere / "runs.jsonl"))
        self.assertEqual((status, err), (1, "Name the catalog to add to with --project: project, elsewhere\n"))
        status, out, _ = self.run_cli("add", str(self.elsewhere / "runs.jsonl"), "--project", "elsewhere", "--name", "runs")
        self.assertEqual((status, out), (0, "Added runs to the elsewhere catalog with 1 example: "
                                            f"{self.url}/catalog?project=elsewhere&dataset=runs\n"))
        self.assertEqual(self.entries(self.elsewhere / "datasets.yaml")[0]["location"], "runs.jsonl")
        self.assertEqual(self.run_cli("list")[1], f"project ({self.root / 'datasets.yaml'})\n"
                                                  f"elsewhere ({self.elsewhere / 'datasets.yaml'})\n  runs\truns.jsonl\t1 example\n")
        # The name is found in whichever catalog lists it.
        self.assertEqual(self.run_cli("open", "runs", "--no-browser")[:2], (0, f"Opened: runs (1 record)\n{self.url}/\n"))

    def test_a_server_that_is_absent_or_shows_a_survey_is_explained(self):
        with socket.socket() as unused:
            unused.bind(("127.0.0.1", 0))
            port = unused.getsockname()[1]
        status, out, err = self.run_cli("status", port=port)
        self.assertEqual((status, out), (1, ""))
        self.assertIn(f"Loupe is not running at http://127.0.0.1:{port}", err)
        self.serve([], survey=object())
        status, _, err = self.run_cli("list")
        self.assertEqual(status, 1)
        self.assertIn("shows a survey or evaluation results", err)


class SocketFreeCatalogTests(unittest.TestCase):
    """Real temporary catalogs with in-memory transport and synthetic source loading."""
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.catalog = catalog.Catalog(self.root / "datasets.yaml")
        self.alias_pin = "a" * 40
        self.meta: dict[str, Any] = {**EMPTY_META, "collection_id": "synthetic"}
        source = self.root / "synthetic.jsonl"
        source.write_text(rows("first", "second"))
        from loupe_core.formats.dataset_loaders import load_conversations
        self.loaded = load_conversations(source)
        self.server = Mock(url="http://synthetic.invalid")
        self.server.meta.side_effect = lambda: self.meta
        self.server.catalogs.side_effect = lambda: [self.catalog.listing()]
        self.server.request.side_effect = self.request

    def inspect(self, location, revision=None, *args):
        location, named = locations.normalize_location(location)
        kind = locations.kind(location)
        pinned = revision or named or "a" * 40
        if pinned in ("main", "v1"):
            pinned = self.alias_pin
        return {"kind": kind, "location": location, "pinned": pinned,
                "latest": "a" * 40, "files": 1, "bytes": 2, "url": None}

    def request(self, path, body):
        try:
            if path == "/api/catalog/save":
                return self.catalog.save(body["version"], body["original"], body["entry"], body["pin"])
            if path == "/api/catalog/check" and "name" not in body:
                return self.inspect(body["location"], body.get("revision"))
            if path == "/api/catalog/open":
                if "location" in body:
                    records, meta = opening.open_location(body["location"], body.get("revision"), body.get("split"), self.root)
                else:
                    records, meta = opening.open_entry(self.catalog.entry(body["name"]), self.catalog.base, self.root)
                self.meta = {**meta, "total": len(records), "collection_id": "synthetic-open"}
                return {"total": len(records), "title": meta["title"]}
        except ValueError as error:
            raise loupe.Failure(str(error), 400) from error
        raise AssertionError(f"Unexpected synthetic route {path}")

    def run_cli(self, *args):
        out, error = io.StringIO(), io.StringIO()
        with patch.object(loupe, "Server", return_value=self.server), \
                patch.object(locations, "inspect", side_effect=self.inspect), \
                patch("loupe_core.formats.dataset_loaders.load_hf", return_value=self.loaded), \
                patch("loupe_core.formats.hf.Hub", side_effect=AssertionError("No Hub access")), \
                patch.object(loupe.OPENER, "open", side_effect=AssertionError("No HTTP")), \
                patch.object(loupe.webbrowser, "open", side_effect=AssertionError("No browser")), \
                redirect_stdout(out), redirect_stderr(error):
            status = loupe.main(list(args))
        return status, out.getvalue(), error.getvalue()

    def test_equivalent_hugging_face_locations_add_only_once(self):
        web = "https://huggingface.co/datasets/Owner/name"
        self.assertEqual(self.run_cli("add", web, "--no-count")[0], 0)
        before = self.catalog.path.read_bytes()
        for location in [web, "hf://datasets/Owner/name", "http://www.huggingface.co/datasets/Owner/name?view=1"]:
            with self.subTest(location=location):
                status, out, error = self.run_cli("add", location, "--no-count")
                self.assertEqual((status, error), (0, ""))
                self.assertIn("already in the", out)
                self.assertEqual(self.catalog.path.read_bytes(), before)
        self.assertEqual(len(self.catalog.listing()["datasets"]), 1)
        self.assertEqual(self.server.request.call_count, 1)

    def test_normalization_preserves_revision_and_split_identity(self):
        for revision, split, name in [("a" * 40, "train", "train"), ("b" * 40, "train", "other"), ("a" * 40, "test", "test")]:
            web = f"https://huggingface.co/datasets/Owner/name/tree/{revision}"
            self.assertEqual(self.run_cli("add", web, "--revision", revision, "--split", split, "--name", name, "--no-count")[0], 0)
            status, out, error = self.run_cli("add", "hf://datasets/Owner/name", "--revision", revision, "--split", split, "--no-count")
            self.assertEqual((status, error), (0, ""))
            self.assertIn("already in the", out)
        self.assertEqual(len(self.catalog.listing()["datasets"]), 3)

    def test_equivalent_hugging_face_open_targets_keep_the_same_source_revision(self):
        for location in ["https://huggingface.co/datasets/Owner/name", "hf://datasets/Owner/name"]:
            with self.subTest(location=location):
                status, out, error = self.run_cli("open", location, "--no-browser")
                self.assertEqual((status, error), (0, ""))
                self.assertIn("2 records", out)
                self.assertEqual(self.meta["revision"], self.loaded[1]["revision"])
        self.assertFalse(self.catalog.path.exists())

    def test_named_hugging_face_revision_aliases_compare_with_the_saved_pin(self):
        web = "https://huggingface.co/datasets/Owner/name/tree/v1"
        self.assertEqual(self.run_cli("add", web, "--name", "branch", "--no-count")[0], 0)
        before = self.catalog.path.read_bytes()
        for args in [(web,), ("hf://datasets/Owner/name", "--revision", "v1")]:
            with self.subTest(args=args):
                status, out, error = self.run_cli("add", *args, "--no-count")
                self.assertEqual((status, error), (0, ""))
                self.assertIn("already in the", out)
                self.assertEqual(self.catalog.path.read_bytes(), before)
        saves = [call for call in self.server.request.call_args_list if call.args[0] == "/api/catalog/save"]
        self.assertEqual(len(saves), 1)
        # A moved tag names different content and must not match the old pin.
        self.alias_pin = "b" * 40
        status, out, error = self.run_cli("add", web, "--revision", "v1", "--name", "moved", "--no-count")
        self.assertEqual((status, error), (0, ""))
        self.assertIn("Added moved", out)
        self.assertEqual({entry["revision"] for entry in self.catalog.listing()["datasets"]}, {"a" * 40, "b" * 40})

    def test_generic_links_can_be_listed_but_not_opened(self):
        link = "https://wandb.ai/team/run"
        self.assertEqual(self.run_cli("add", link, "--name", "sweep")[0], 0)
        before = self.catalog.path.read_bytes()
        for target in [link, "sweep"]:
            with self.subTest(target=target):
                status, _, error = self.run_cli("open", target, "--no-browser")
                self.assertEqual(status, 1)
                self.assertIn("cannot open", error)
                self.assertEqual(self.catalog.path.read_bytes(), before)

    def test_implicit_locations_keep_the_saved_pin_after_a_branch_moves(self):
        locations = ["https://huggingface.co/datasets/Owner/name",
                     "https://huggingface.co/datasets/Owner/name/tree/main",
                     "hf://datasets/Owner/name@main",
                     "https://github.com/owner/repo/tree/main/runs"]
        for index, location in enumerate(locations):
            with self.subTest(location=location):
                self.catalog = catalog.Catalog(self.root / str(index) / "datasets.yaml")
                self.alias_pin = "a" * 40
                self.assertEqual(self.run_cli("add", location, "--no-count")[0], 0)
                before = self.catalog.path.read_bytes()
                self.alias_pin = "b" * 40
                self.server.request.reset_mock()
                status, out, error = self.run_cli("add", location, "--no-count")
                self.assertEqual((status, error), (0, ""))
                self.assertIn("already in the", out)
                self.server.request.assert_not_called()
                self.assertEqual(self.catalog.path.read_bytes(), before)
                self.assertEqual(self.catalog.listing()["datasets"][0]["revision"], "a" * 40)

    def test_explicit_revision_aliases_still_detect_moved_pins_for_both_providers(self):
        for index, location in enumerate(["hf://datasets/Owner/name", "https://github.com/owner/repo/tree/main/runs"]):
            with self.subTest(location=location):
                self.catalog = catalog.Catalog(self.root / str(index) / "datasets.yaml")
                self.alias_pin = "a" * 40
                args = ("add", location, "--revision", "main", "--no-count")
                self.assertEqual(self.run_cli(*args)[0], 0)
                before = self.catalog.path.read_bytes()
                status, out, error = self.run_cli(*args)
                self.assertEqual((status, error), (0, ""))
                self.assertIn("already in the", out)
                self.alias_pin = "b" * 40
                status, _, error = self.run_cli(*args)
                self.assertEqual(status, 1)
                self.assertIn("choose another name", error)
                self.assertEqual(self.catalog.path.read_bytes(), before)

    def test_a_url_ref_still_sets_the_initial_pin_without_a_revision_flag(self):
        for index, location in enumerate(["https://huggingface.co/datasets/Owner/name/tree/" + "b" * 40,
                                          "hf://datasets/Owner/name@" + "b" * 40]):
            with self.subTest(location=location):
                self.catalog = catalog.Catalog(self.root / str(index) / "datasets.yaml")
                self.assertEqual(self.run_cli("add", location, "--no-count")[0], 0)
                self.assertEqual(self.catalog.listing()["datasets"][0]["revision"], "b" * 40)


class OpenLocationTests(unittest.TestCase):
    def test_a_location_outside_any_catalog_must_be_a_full_path(self):
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaisesRegex(ValueError, "Give the full path to runs.jsonl"):
                opening.open_location("runs.jsonl", None, None, Path(directory))
            with self.assertRaisesRegex(ValueError, "Give a location to open"):
                opening.open_location(None, None, None, Path(directory))
            with self.assertRaisesRegex(ValueError, "cannot open https://wandb.ai/team/run"):
                opening.open_location("https://wandb.ai/team/run", None, None, Path(directory))


if __name__ == "__main__":
    unittest.main()
