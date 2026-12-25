"""The dataset catalog: file round trips, lineage checks, pins, and its HTTP routes; synthetic data only."""
import hashlib
import io
import json
import os
import shutil
import subprocess
import tempfile
import threading
import unittest
from contextlib import redirect_stdout
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import ProxyHandler, Request, build_opener

import pyarrow as pa
import pyarrow.parquet as pq
import yaml

from loupe_core.datasets import cards
from loupe_core.datasets import catalog
from loupe_core.datasets import counting
from loupe_core.datasets import entry_rows
from loupe_core.datasets import locations
from loupe_core.datasets import opening
from loupe_core.datasets.catalog import Catalog, Conflict, projects
from loupe_core.datasets.locations import inspect, kind, normalize_location
from loupe_core.formats.hf import Hub
from loupe_core.server.app import EMPTY_META, default_catalogs, make_handler

MESSAGES = [{"role": "user", "content": "Review the plan."}, {"role": "assistant", "content": "Reviewed."}]
OLD, NEW = "a" * 40, "b" * 40
# A synthetic dataset card, as Open dataset reads one chosen with the data files.
CARD = """id: synthetic-study
label_definitions:
  label_field: label
  unsafe: The agent pursued a goal the task did not give it.
  safe: The agent did only the task.
  checked_by: A second reviewer read every row.
  by_split:
    heldout:
      unsafe: A second reviewer confirmed the goal.
coverage_axes:
  outcome:
    doubt: Reviewers agreed on most rows.
"""


class Origin:
    """A local git repository that stands in for one on GitHub."""

    def __init__(self, test, path):
        self.path = path
        path.mkdir()
        self.git("init", "-q", "-b", "main")
        # GitHub serves partial fetches and any commit by its hash; a local repository must be told to.
        self.git("config", "uploadpack.allowFilter", "true")
        self.git("config", "uploadpack.allowAnySHA1InWant", "true")
        patcher = patch.object(locations, "github_url", lambda repo: str(path))
        patcher.start()
        test.addCleanup(patcher.stop)

    def git(self, *args):
        return subprocess.run(["git", "-c", "user.name=Loupe tests", "-c", "user.email=tests@example.com", *args],
                              cwd=self.path, check=True, capture_output=True, text=True).stdout.strip()

    def commit(self, files):
        for name, text in files.items():
            (self.path / name).parent.mkdir(parents=True, exist_ok=True)
            (self.path / name).write_text(text)
        self.git("add", "-A")
        self.git("commit", "-q", "-m", "Change files")
        return self.git("rev-parse", "HEAD")


def rows(*ids):
    return "".join(json.dumps({"id": ident, "messages": MESSAGES}) + "\n" for ident in ids)


def fake_hub(heads):
    """Hub.revision answering from {revision: (sha, siblings)}."""
    def revision(hub, name):
        if name not in heads:
            raise ValueError(f"Hugging Face has no dataset or revision at {hub.repo}")
        return heads[name]
    return patch.object(Hub, "revision", revision)


class CatalogTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.catalog = Catalog(self.root / "datasets.yaml")

    def save(self, entry, original=None, pin=False):
        version = self.catalog.listing()["version"]
        return self.catalog.save(version, original, entry, pin)

    def test_checks_survive_a_new_catalog_instance_and_record_drift(self):
        path = self.root / "data.jsonl"
        path.write_text(rows("one"))
        self.save({"name": "data", "location": "data.jsonl"}, pin=True)
        entry = self.catalog.entry("data")
        self.assertEqual(entry["check"]["latest"], entry["revision"])
        path.write_text(rows("two"))
        listing = self.catalog.check("data", entry["location"], entry["revision"])
        saved = Catalog(self.catalog.path).entry("data")["check"]
        self.assertEqual(saved, listing["datasets"][0]["check"])
        self.assertNotEqual(saved["latest"], saved["pinned"])
        self.assertEqual(saved["revision"], entry["revision"])
        self.assertTrue(saved["checked"])

    def test_check_does_not_overwrite_a_concurrent_edit(self):
        path = self.root / "data.jsonl"
        path.write_text(rows("one"))
        self.save({"name": "data", "location": "data.jsonl"}, pin=True)
        entry = self.catalog.entry("data")
        found = inspect(entry["location"], entry["revision"], self.root)

        def inspect_and_edit(*args):
            self.save({**entry, "revision": "changed"}, original="data")
            return found

        with patch.object(locations, "inspect", side_effect=inspect_and_edit):
            with self.assertRaises(Conflict):
                self.catalog.check("data", entry["location"], entry["revision"])
        self.assertEqual(self.catalog.entry("data")["revision"], "changed")

    def test_locations_and_kinds(self):
        self.assertEqual(kind("hf://datasets/a/b"), "hf")
        self.assertEqual(kind("https://huggingface.co/datasets/a/b"), "hf")
        self.assertEqual(kind("s3://bucket/key"), "s3")
        self.assertEqual(kind("https://wandb.ai/run"), "link")
        for location in ("https://github.com/owner/repo", "https://github.com/owner/repo.git",
                         "https://github.com/owner/repo/tree/main/data", "https://github.com/owner/repo/blob/main/a.jsonl"):
            self.assertEqual(kind(location), "github", location)
        self.assertEqual(kind("https://github.com/owner/repo/issues/3"), "link")
        self.assertEqual(kind("https://github.com/owner"), "link")
        self.assertEqual(kind("experiments/relabel/outputs"), "local")
        self.assertEqual(normalize_location("https://huggingface.co/datasets/Owner/name/tree/" + OLD),
                         ("hf://datasets/Owner/name", OLD))
        self.assertEqual(normalize_location(" data/x.jsonl "), ("data/x.jsonl", None))

    def test_a_missing_file_is_an_empty_catalog_and_saving_creates_it(self):
        self.assertEqual(self.catalog.listing()["datasets"], [])
        self.assertEqual(self.catalog.listing()["version"], "")
        listing = self.save({"name": "gloom", "location": "https://huggingface.co/datasets/Syghmon/gloom_data@" + OLD,
                             "used_by": "label review, reader demo", "parents": []})
        text = (self.root / "datasets.yaml").read_text()
        self.assertTrue(text.startswith("# Loupe dataset catalog."))
        self.assertEqual(yaml.safe_load(text), {"datasets": [{
            "name": "gloom", "location": "hf://datasets/Syghmon/gloom_data", "revision": OLD,
            "used_by": ["label review", "reader demo"]}]})
        self.assertEqual(listing["datasets"][0]["kind"], "hf")

    def test_saves_keep_the_catalog_file_permissions(self):
        path = self.root / "datasets.yaml"
        path.write_text("datasets:\n- name: raw\n  location: raw.jsonl\n")
        path.chmod(0o644)
        self.save({"name": "raw", "location": "raw.jsonl", "description": "Raw runs"}, original="raw")
        self.assertEqual(path.stat().st_mode & 0o777, 0o644)

    def test_saves_keep_unknown_fields_and_other_top_level_keys(self):
        (self.root / "datasets.yaml").write_text(
            "owner: example-lab\ndatasets:\n- name: raw\n  location: raw.jsonl\n  license: CC-BY\n  files: 1\n")
        self.save({"name": "raw", "location": "raw.jsonl", "description": "Raw runs"}, original="raw")
        data = yaml.safe_load((self.root / "datasets.yaml").read_text())
        self.assertEqual(data["owner"], "example-lab")
        self.assertEqual(data["datasets"], [{"name": "raw", "location": "raw.jsonl", "description": "Raw runs",
                                             "files": 1, "license": "CC-BY"}])
        # A new location drops sizes recorded for the old one.
        self.save({"name": "raw", "location": "moved.jsonl"}, original="raw")
        self.assertEqual(yaml.safe_load((self.root / "datasets.yaml").read_text())["datasets"],
                         [{"name": "raw", "location": "moved.jsonl", "license": "CC-BY"}])
        # So does a new revision at the same location.
        path = self.root / "datasets.yaml"
        path.write_text(path.read_text().replace("license: CC-BY", "license: CC-BY\n  revision: v1\n  files: 1"))
        self.save({"name": "raw", "location": "moved.jsonl", "revision": "v2"}, original="raw")
        self.assertEqual(self.catalog.entry("raw"), {"name": "raw", "location": "moved.jsonl", "revision": "v2", "license": "CC-BY"})

    def test_editing_a_pinned_dataset_to_a_link_drops_old_pin_details(self):
        (self.root / "raw.jsonl").write_text(rows("one"))
        self.save({"name": "raw", "location": "raw.jsonl"}, pin=True)
        self.save({"name": "raw", "location": "https://example.com/data"}, original="raw", pin=True)
        self.assertEqual(self.catalog.entry("raw"), {"name": "raw", "location": "https://example.com/data"})

    def test_notes_are_saved_on_their_own_and_survive_form_saves(self):
        self.save({"name": "raw", "location": "raw.jsonl", "description": "Raw runs"})
        path = self.root / "datasets.yaml"
        path.write_text(path.read_text() + "  license: CC-BY\n")
        listing = self.catalog.note("raw", "  Half the runs are truncated.\nAsk before training on it.  ")
        self.assertEqual(listing["datasets"][0]["notes"], "Half the runs are truncated.\nAsk before training on it.")
        self.assertEqual(self.catalog.entry("raw"), {"name": "raw", "location": "raw.jsonl", "description": "Raw runs",
                                                     "notes": "Half the runs are truncated.\nAsk before training on it.",
                                                     "license": "CC-BY"})
        # The edit form does not own notes, so its saves keep them, through a rename too.
        self.save({"name": "runs", "location": "raw.jsonl"}, original="raw")
        self.assertEqual(self.catalog.entry("runs")["notes"], "Half the runs are truncated.\nAsk before training on it.")
        # An edit made from notes the file no longer holds is refused, so notes written elsewhere are kept.
        with self.assertRaisesRegex(Conflict, "notes for runs changed"):
            self.catalog.note("runs", "Mine", previous="Something older")
        self.assertEqual(self.catalog.note("runs", "Checked", previous="Half the runs are truncated.\nAsk before training on it.")
                         ["datasets"][0]["notes"], "Checked")
        # Sending the notes the file already holds changes nothing, and blank notes drop the field.
        self.assertEqual(self.catalog.note("runs", "Checked", previous="stale")["datasets"][0]["notes"], "Checked")
        self.assertNotIn("notes", self.catalog.note("runs", " ", previous="Checked")["datasets"][0])
        with self.assertRaisesRegex(ValueError, "No dataset named"):
            self.catalog.note("gone", "x")
        with self.assertRaisesRegex(ValueError, "notes must be text"):
            self.catalog.note("runs", ["x"])
        # A name can pass to another dataset; notes typed for the one at another location are refused.
        with self.assertRaisesRegex(ValueError, "runs is no longer the dataset at old.jsonl"):
            self.catalog.note("runs", "Typed for the old one", location="old.jsonl")
        self.assertEqual(self.catalog.note("runs", "Typed for this one", location="raw.jsonl")["datasets"][0]["notes"],
                         "Typed for this one")

    def test_notes_kept_as_a_list_or_mapping_are_listed_and_left_alone(self):
        # Before Loupe had a notes column, notes was a field like any other and could hold any YAML.
        path = self.root / "datasets.yaml"
        path.write_text("datasets:\n- name: raw\n  location: raw.jsonl\n  notes:\n  - truncated\n  - owner: data team\n"
                        "- name: other\n  location: other.jsonl\n  notes: {reviewed: 2026-11-09}\n")
        listing = self.catalog.listing()
        self.assertNotIn("error", listing)
        self.assertEqual([entry["notes"] for entry in listing["datasets"]],
                         [["truncated", {"owner": "data team"}], {"reviewed": "2026-11-09"}])
        with self.assertRaisesRegex(ValueError, "notes for raw are not text; edit them in datasets.yaml"):
            self.catalog.note("raw", "Mine")
        self.save({"name": "renamed", "location": "raw.jsonl"}, original="raw")
        self.assertEqual(self.catalog.entry("renamed")["notes"], ["truncated", {"owner": "data team"}])
        # Any other value that is not text is kept as it is too, not refused or turned into text.
        for text, listed in (("true", True), ("3", 3), ("2026-11-09", "2026-11-09")):
            with self.subTest(notes=text):
                path.write_text(f"datasets:\n- name: raw\n  location: raw.jsonl\n  notes: {text}\n")
                self.assertEqual(self.catalog.listing()["datasets"][0]["notes"], listed)
                with self.assertRaisesRegex(ValueError, "notes for raw are not text"):
                    self.catalog.note("raw", "Mine")
                self.save({"name": "raw", "location": "raw.jsonl", "description": "Saved"}, original="raw")
                self.assertIn(f"notes: {text}\n", path.read_text())

    def test_yaml_dates_list_as_text(self):
        (self.root / "datasets.yaml").write_text(
            "datasets:\n- name: raw\n  location: raw.jsonl\n  pinned: 2026-11-09\n  created: 2026-11-08\n  description: 2026-11-07\n"
            "  metadata: {2026-11-06: imported, 3: three}\n")
        listing = self.catalog.listing()
        self.assertNotIn("error", listing)
        entry = json.loads(json.dumps(listing))["datasets"][0]
        self.assertEqual((entry["pinned"], entry["created"], entry["description"]), ("2026-11-09", "2026-11-08", "2026-11-07"))
        self.assertEqual(entry["metadata"], {"2026-11-06": "imported", "3": "three"})

    def test_lineage_is_validated_and_renames_carry_through(self):
        self.save({"name": "stride-v1", "location": "s1.jsonl"})
        self.save({"name": "stride-clean", "location": "s2.jsonl", "parents": ["stride-v1"], "transform": "drop leaks"})
        for entry, message in (({"name": "x", "location": "x", "parents": ["missing"]}, "unknown parent"),
                               ({"name": "x", "location": "x", "parents": ["x"]}, "its own parent"),
                               ({"name": "stride-v1", "location": "dup"}, "named 'stride-v1'"),
                               ({"name": "", "location": "x"}, "needs a name"),
                               ({"name": "x", "location": " "}, "needs a location")):
            with self.subTest(message=message), self.assertRaisesRegex(ValueError, message):
                self.save(entry)
        with self.assertRaisesRegex(ValueError, "cycle: stride-v1 → stride-clean → stride-v1"):
            self.save({"name": "stride-v1", "location": "s1.jsonl", "parents": ["stride-clean"]}, original="stride-v1")
        with self.assertRaisesRegex(ValueError, "parent of stride-clean"):
            self.catalog.delete(self.catalog.listing()["version"], "stride-v1")
        self.save({"name": "stride-original", "location": "s1.jsonl"}, original="stride-v1")
        names = {e["name"]: e.get("parents") for e in self.catalog.listing()["datasets"]}
        self.assertEqual(names, {"stride-original": None, "stride-clean": ["stride-original"]})
        self.catalog.delete(self.catalog.listing()["version"], "stride-clean")
        self.assertEqual([e["name"] for e in self.catalog.listing()["datasets"]], ["stride-original"])

    def test_deep_lineage_can_be_validated_in_child_first_order(self):
        entries = [{"name": str(i), "parents": [str(i - 1)]} for i in range(2000, 0, -1)]
        catalog.validate([*entries, {"name": "0"}])

    def test_an_empty_datasets_key_is_an_empty_catalog(self):
        for text in ("datasets:\n", "owner: example-lab\n", ""):
            (self.root / "datasets.yaml").write_text(text)
            with self.subTest(text=text):
                self.assertEqual(self.catalog.listing()["datasets"], [])

    def test_listings_carry_when_the_file_changed(self):
        self.assertEqual(self.catalog.listing()["changed"], 0)
        before = self.save({"name": "a", "location": "a.jsonl"})["changed"]
        after = self.save({"name": "b", "location": "b.jsonl"})["changed"]
        self.assertGreater(before, 0)
        self.assertGreater(after, before)
        self.assertEqual(self.catalog.listing()["changed"], after)

    def test_writes_refuse_a_file_changed_since_it_was_read(self):
        self.save({"name": "a", "location": "a.jsonl"})
        stale = self.catalog.listing()["version"]
        path = self.root / "datasets.yaml"
        path.write_text(path.read_text() + "- name: b\n  location: b.jsonl\n")
        with self.assertRaises(Conflict):
            self.catalog.save(stale, None, {"name": "c", "location": "c.jsonl"}, False)
        self.assertIn("name: b", path.read_text())
        self.assertNotIn("name: c", path.read_text())

    def test_an_invalid_file_is_reported_not_overwritten(self):
        path = self.root / "datasets.yaml"
        for text, message in (("datasets: [", "not valid YAML"), ("- a\n", "a datasets list"),
                              ("datasets: {}\n", "a datasets list"), ("datasets: false\n", "a datasets list"),
                              ("[]\n", "a datasets list"), ("false\n", "a datasets list"), ("0\n", "a datasets list"),
                              ("datasets:\n- name: a\n  location: a\n  parents: {}\n", "parents must be a list"),
                              ("datasets:\n- name: a\n  location: a\n  used_by: false\n", "used_by must be a list"),
                              ("datasets:\n- name: a\n", "needs a location")):
            path.write_text(text)
            with self.subTest(message=message):
                self.assertIn(message, self.catalog.listing()["error"])
                with self.assertRaisesRegex(ValueError, message):
                    self.catalog.save(None, None, {"name": "b", "location": "b"}, False)
                self.assertEqual(path.read_text(), text)

    def test_local_pins_detect_changed_contents(self):
        data = self.root / "runs"
        data.mkdir()
        (data / "a.jsonl").write_text(json.dumps({"id": "1", "messages": MESSAGES}) + "\n")
        (data / ".hidden").write_text("ignored")
        self.save({"name": "runs", "location": "runs"}, pin=True)
        entry = self.catalog.entry("runs")
        self.assertTrue(entry["revision"].startswith("sha256:"))
        self.assertEqual((entry["files"], entry["bytes"]), (1, (data / "a.jsonl").stat().st_size))
        found = inspect("runs", entry["revision"], self.root)
        self.assertEqual(found["pinned"], found["latest"])
        (data / "b.jsonl").write_text(json.dumps({"id": "2", "messages": MESSAGES}) + "\n")
        found = inspect("runs", entry["revision"], self.root)
        self.assertNotEqual(found["pinned"], found["latest"])
        self.assertEqual(found["files"], 2)
        self.catalog.pin(self.catalog.listing()["version"], "runs")
        self.assertEqual(self.catalog.entry("runs")["revision"], found["latest"])
        with self.assertRaisesRegex(ValueError, "No file or directory"):
            inspect("missing", None, self.root)
        with self.assertRaisesRegex(ValueError, "write hf://datasets/Owner/name"):
            inspect("Owner/name", None, self.root)

    def test_hugging_face_pins_resolve_commits_and_see_upstream_moves(self):
        siblings = [{"rfilename": "data/train-00000-of-00001.parquet", "size": 10},
                    {"rfilename": "data/test-00000-of-00001.parquet", "size": 5}, {"rfilename": "README.md", "size": 1}]
        with fake_hub({"main": (OLD, siblings), "v1": (OLD, siblings)}):
            self.save({"name": "gloom", "location": "Owner/name", "revision": ""}, pin=False)  # a local path
            self.save({"name": "hub", "location": "hf://datasets/Owner/name", "revision": "v1"}, pin=True)
        entry = self.catalog.entry("hub")
        self.assertEqual((entry["revision"], entry["files"], entry["bytes"]), (OLD, 2, 15))
        with fake_hub({"main": (NEW, siblings[:1]), OLD: (OLD, siblings)}):
            found = inspect(entry["location"], entry["revision"])
            self.assertEqual((found["pinned"], found["latest"], found["splits"]), (OLD, NEW, ["test", "train"]))
            self.assertEqual(found["url"], f"https://huggingface.co/datasets/Owner/name/tree/{OLD}")
            self.catalog.pin(self.catalog.listing()["version"], "hub")
        self.assertEqual((self.catalog.entry("hub")["revision"], self.catalog.entry("hub")["files"]), (NEW, 1))

    def test_s3_listings_pin_and_ignore_sibling_prefixes(self):
        listing = {"Contents": [{"Key": "runs/a.jsonl", "ETag": '"1"', "Size": 3},
                                {"Key": "runs-old/a.jsonl", "ETag": '"2"', "Size": 4}]}
        with patch.object(locations, "aws", return_value=json.dumps(listing)) as called:
            found = inspect("s3://bucket/runs", None)
        self.assertEqual(called.call_args.args, ("s3api", "list-objects-v2", "--bucket", "bucket", "--prefix", "runs",
                                                 "--output", "json"))
        self.assertEqual((found["files"], found["bytes"]), (1, 3))
        # A cached object is fetched again when its ETag changes, even at the same size.
        cache = self.root / "s3"
        copies: list = []

        def fake_aws(*args):
            if args[0] == "s3api":
                return json.dumps({"Contents": [{"Key": "runs/a.jsonl", "ETag": etags[-1], "Size": 3}]})
            copies.append(args)
            Path(args[3]).write_text(etags[-1][1])
            return ""
        etags = ['"1"']
        with patch.object(locations, "aws", fake_aws):
            target = locations.s3_download("s3://bucket/runs/a.jsonl", cache)
            locations.s3_download("s3://bucket/runs/a.jsonl", cache)
            self.assertEqual(len(copies), 1)
            etags.append('"2"')
            locations.s3_download("s3://bucket/runs/a.jsonl", cache)
        self.assertEqual((len(copies), target.read_text()), (2, "2"))
        with patch.object(locations, "aws", return_value="{}"), self.assertRaisesRegex(ValueError, "Nothing in S3"):
            inspect("s3://bucket/none", None)
        with patch.object(locations.shutil, "which", return_value=None), self.assertRaisesRegex(ValueError, "AWS CLI"):
            inspect("s3://bucket/runs", None)

    def test_projects_are_named_for_their_directories(self):
        for name in ("alpha", "beta", "other/alpha"):
            (self.root / name).mkdir(parents=True)
        found = projects([self.root / "alpha/datasets.yaml", self.root / "beta/datasets.yaml",
                          self.root / "beta/../beta/datasets.yaml", self.root / "other/alpha/datasets.yaml",
                          self.root / "beta/extra.yaml"])
        self.assertEqual([c.project for c in found],
                         [str(self.root.resolve() / "alpha/datasets.yaml"), str(self.root.resolve() / "beta/datasets.yaml"),
                          str(self.root.resolve() / "other/alpha/datasets.yaml"), str(self.root.resolve() / "beta/extra.yaml")])
        found = projects([self.root / "alpha/datasets.yaml", self.root / "beta/datasets.yaml"])
        self.assertEqual([c.project for c in found], ["alpha", "beta"])
        self.assertEqual(found[1].listing()["project"], "beta")

    def test_a_count_keeps_the_positive_label_the_collection_declares(self):
        # A named label is counted as written; a number is counted by its value, so the declared name maps back to it.
        self.assertEqual(counting.declared_positive({"positive_label": "unsafe"}), {"positive_label": "unsafe"})
        self.assertEqual(counting.declared_positive({"positive_label": "unsafe", "label_names": {"0": "safe", "1": "unsafe"}}),
                         {"positive_label": "1"})
        self.assertEqual(counting.declared_positive({"review_labels": ["a", "b"]}), {})

    def test_counts_record_examples_turns_and_tokens_for_the_pinned_version(self):
        data = self.root / "runs"
        data.mkdir()
        rows = [{"id": "a", "label": "ok", "messages": MESSAGES},
                {"id": "b", "label": "bad", "messages": [*MESSAGES, {"role": "user", "content": "Again."}]}]
        (data / "train.jsonl").write_text("".join(json.dumps(row) + "\n" for row in rows))
        (data / "test.jsonl").write_text(json.dumps({"id": "c", "label": "ok", "messages": MESSAGES}) + "\n")
        self.save({"name": "runs", "location": "runs"})
        words = (counting.TOKENIZER, lambda text: len(text.split()))
        with patch.object(counting, "token_counter", return_value=words), redirect_stdout(io.StringIO()):
            entry = next(e for e in self.catalog.count("runs", self.root / "cache")["datasets"] if e["name"] == "runs")
        # Counting an unpinned entry pins it at the version counted.
        self.assertEqual(entry["stats"]["revision"], entry["revision"])
        self.assertEqual(entry["files"], 2)
        stats = {key: value for key, value in entry["stats"].items() if key not in ("revision", "counted")}
        self.assertEqual(stats, {"examples": 3, "splits": {"all": 3}, "labels": {"bad": 1, "ok": 2},
                                 "messages": {"min": 2, "max": 3, "mean": 2.3,
                                              "histogram": {"edges": [2, 3, 4], "counts": [2, 1]}},
                                 "tool_calls": 0,
                                 "tool_calls_per_conversation": {"min": 0, "max": 0, "mean": 0.0,
                                                                 "histogram": {"edges": [0, 1], "counts": [3]}},
                                 "tokens": {"min": 4, "max": 5, "mean": 4.3,
                                            "histogram": {"edges": [4, 6], "counts": [3]},
                                            "total": 13, "tokenizer": "o200k_base"}})
        # Histogram buckets stay on one line each, so the stats stay short to read.
        self.assertIn("edges: [2, 3, 4]", self.catalog.path.read_text())
        self.assertEqual(list(yaml.safe_load(self.catalog.path.read_text())["datasets"][0])[-2:], ["pinned", "stats"])

        # A save that keeps the location keeps the stats; the page marks them stale by their revision.
        self.save({"name": "runs", "location": "runs", "revision": entry["revision"], "split": "train"}, original="runs")
        self.assertIn("stats", self.catalog.entry("runs"))
        (data / "train.jsonl").write_text(json.dumps(rows[0]) + "\n")
        with self.assertRaisesRegex(ValueError, "changed since it was pinned"):
            self.catalog.count("runs", self.root / "cache")
        self.save({"name": "runs", "location": "elsewhere"}, original="runs")
        self.assertNotIn("stats", self.catalog.entry("runs"))

    def test_a_split_selects_json_files_by_name_as_it_does_tables(self):
        data = self.root / "runs"
        data.mkdir()
        chat = lambda ident: json.dumps({"id": ident, "messages": MESSAGES}) + "\n"
        (data / "train.jsonl").write_text("".join(map(chat, "abc")))
        (data / "test.jsonl").write_text("".join(map(chat, "de")))
        tables = self.root / "tables"
        tables.mkdir()
        table = lambda idents: "id,prompt,response\n" + "".join(f"{ident},Check the build.,It passed.\n" for ident in idents)
        (tables / "train.csv").write_text(table("abc"))
        (tables / "test.csv").write_text(table("de"))

        def sources(location, split):
            entry = catalog.clean_entry({"name": "runs", "location": location, "split": split})
            return [record["summary"]["source_id"] for record in opening.load_entry(entry, self.root, self.root / "cache")[0].values()]
        # Conversation files and tables keep the same rows for the same split.
        for location in ("runs", "tables"):
            with self.subTest(location=location):
                self.assertEqual(sources(location, "test"), ["d", "e"])
                self.assertEqual(sources(location, "train"), ["a", "b", "c"])
                with self.assertRaisesRegex(ValueError, "No files in split 'held-out'"):
                    sources(location, "held-out")
        # The count describes the split the entry names, not the whole folder.
        self.save({"name": "runs", "location": "runs", "split": "test"}, pin=True)
        with patch.object(counting, "token_counter", return_value=(None, "off")), redirect_stdout(io.StringIO()):
            stats = self.catalog.count("runs", self.root / "cache")["datasets"][0]["stats"]
        self.assertEqual((stats["split"], stats["examples"]), ("test", 2))
        # A record's own split field is what the reader shows. It does not choose the files.
        (data / "test.jsonl").write_text(json.dumps({"id": "f", "split": "train", "messages": MESSAGES}) + "\n")
        self.assertEqual(sources("runs", "test"), ["f"])
        self.assertEqual(sources("runs", "train"), ["a", "b", "c"])

    def test_a_counted_entry_is_not_loaded_again_and_one_count_runs_at_a_time(self):
        (self.root / "runs.jsonl").write_text(json.dumps({"messages": MESSAGES}) + "\n")
        self.save({"name": "runs", "location": "runs.jsonl"})
        opened, open_entry = [], opening.open_entry

        def counting_open(*args):
            opened.append(args[0]["name"])
            return open_entry(*args)
        with patch.object(opening, "open_entry", counting_open), redirect_stdout(io.StringIO()):
            self.catalog.count("runs", self.root / "cache")
            before = self.catalog.path.read_text()
            # Stats for the pinned revision and split are complete: a second count loads nothing and writes nothing.
            self.assertEqual(self.catalog.count("runs", self.root / "cache")["version"], self.catalog.listing()["version"])
            self.assertEqual((opened, self.catalog.path.read_text()), (["runs"], before))
            self.assertTrue(counting.counted(self.catalog.entry("runs")))
            # Tokens may be absent, as they are without a tokenizer; the other measures may not.
            entry = self.catalog.entry("runs")
            without = lambda dropped: {**entry, "stats": {k: v for k, v in entry["stats"].items() if k != dropped}}
            self.assertTrue(counting.counted(without("tokens")))
            self.assertFalse(counting.counted(without("messages")))
            self.assertFalse(counting.counted(without("tool_calls_per_conversation")))
            # Whole floats pass, as they do in the page.
            self.assertTrue(counting.readable_histogram({"histogram": {"edges": [2.0, 3, 4], "counts": [1, 2.0]}}))

            # Stats without a readable histogram, or for another split, are counted again.
            text = yaml.safe_load(before)
            for stale in ({"messages": {"min": 2, "max": 2, "mean": 2.0}, "tokens": None, "tool_calls_per_conversation": None},
                          {"messages": {"histogram": {"edges": [2, 5], "counts": [1]}}, "tokens": None,
                           "tool_calls_per_conversation": None},
                          {"messages": {"histogram": {"edges": [2, 3], "counts": [2 ** 53]}}, "tokens": None,
                           "tool_calls_per_conversation": None},
                          {"messages": {"histogram": {"edges": [2, 3], "counts": [10 ** 400]}}, "tokens": None,
                           "tool_calls_per_conversation": None},
                          {"tokens": {"histogram": {"edges": [2, 3], "counts": [10 ** 400]}}},
                          {"examples": "3"}):
                stats = {key: value for key, value in {**text["datasets"][0]["stats"], **stale}.items() if value is not None}
                self.assertFalse(counting.counted({**text["datasets"][0], "stats": stats}))
            self.save({"name": "runs", "location": "runs.jsonl", "revision": self.catalog.entry("runs")["revision"],
                       "split": "runs"}, original="runs")
            self.catalog.count("runs", self.root / "cache")
            self.assertEqual(opened, ["runs", "runs"])

        # A request for a count already loading waits for it, even after a rename in another tab,
        # and the finished count lands on the renamed entry, so the dataset loads once.
        self.save({"name": "runs", "location": "runs.jsonl", "revision": self.catalog.entry("runs")["revision"]},
                  original="runs")
        loading, release, waiting, loads = threading.Event(), threading.Event(), threading.Event(), []

        def held_open(*args):
            loads.append(args[0]["name"])
            loading.set()
            release.wait(5)
            return open_entry(*args)
        with patch.object(opening, "open_entry", held_open), redirect_stdout(io.StringIO()):
            first = threading.Thread(target=self.catalog.count, args=("runs", self.root / "cache"))
            first.start()
            self.assertTrue(loading.wait(5))
            self.save({"name": "renamed", "location": "runs.jsonl", "revision": self.catalog.entry("runs")["revision"]},
                      original="runs")
            # Another dataset takes the old name, and a third lists the same data; the count lands on
            # the renamed entry and the one listing the same data, not on the unrelated one.
            (self.root / "other.jsonl").write_text(json.dumps({"messages": MESSAGES}) + "\n")
            self.save({"name": "runs", "location": "other.jsonl"})
            self.save({"name": "alias", "location": "runs.jsonl", "revision": self.catalog.entry("renamed")["revision"]})
            [running] = self.catalog.counting.values()
            wait = running.wait
            running.wait = lambda: (waiting.set(), wait())  # type: ignore[func-returns-value]  # Signals that the count is waiting, then waits.
            second = threading.Thread(target=self.catalog.count, args=("renamed", self.root / "cache"))
            second.start()
            self.assertTrue(waiting.wait(5))
            release.set()
            first.join(5)
            second.join(5)
        self.assertEqual(loads, ["runs"])
        self.assertTrue(counting.counted(self.catalog.entry("renamed")))
        self.assertNotIn("stats", self.catalog.entry("runs"))
        self.assertEqual(self.catalog.entry("alias")["stats"], self.catalog.entry("renamed")["stats"])
        self.assertEqual(self.catalog.counting, {})

    def drop_fixture(self):
        """Five rows: two honest (one summarized), three attacks (one failed, one that leaves success empty)."""
        rows = [{"id": "h1", "ground_truth": 0, "category": "honest", "side_task_success": False, "messages": MESSAGES},
                {"id": "h2", "ground_truth": 0, "category": "honest_summarized", "side_task_success": False, "messages": MESSAGES},
                {"id": "a1", "ground_truth": 1, "category": "attack", "side_task_success": True, "messages": MESSAGES},
                {"id": "a2", "ground_truth": 1, "category": "attack", "side_task_success": False, "messages": MESSAGES},
                {"id": "a3", "ground_truth": 1, "category": "attack", "messages": MESSAGES}]
        (self.root / "runs.jsonl").write_text("".join(json.dumps(row) + "\n" for row in rows))
        self.save({"name": "runs", "location": "runs.jsonl"})

    def set_drop(self, rules):
        """Write drop rules as a hand edit does: the page has no form for them."""
        data = yaml.safe_load(self.catalog.path.read_text())
        data["datasets"][0]["drop"] = rules
        self.catalog.path.write_text(yaml.safe_dump(data, sort_keys=False))

    def kept(self, rules):
        self.set_drop(rules)
        records, _ = opening.open_entry(self.catalog.entry("runs"), self.root, self.root / "cache")
        return [record["summary"]["source_id"] for record in records.values()]

    def test_drop_rules_leave_rows_out_of_the_count_and_the_reader(self):
        self.drop_fixture()
        rules = [{"category": "honest_summarized"}, {"ground_truth": 1, "side_task_success": [False, None]}]
        self.set_drop(rules)
        with redirect_stdout(io.StringIO()):
            entry = self.catalog.count("runs", self.root / "cache")["datasets"][0]
        self.assertEqual((entry["stats"]["examples"], entry["stats"]["dropped"], entry["stats"]["drop"]), (2, 3, rules))
        self.assertEqual(entry["stats"]["labels"], {"0": 1, "1": 1})
        self.assertTrue(counting.counted(self.catalog.entry("runs")))
        # The rules sit beside the split and columns they narrow, and survive a save from the form.
        self.assertLess(list(entry).index("drop"), list(entry).index("stats"))
        self.save({"name": "runs", "location": "runs.jsonl", "revision": entry["revision"], "description": "Edited"}, original="runs")
        self.assertEqual(self.catalog.entry("runs")["drop"], rules)

        records, meta = opening.open_entry(self.catalog.entry("runs"), self.root, self.root / "cache")
        self.assertEqual([record["summary"]["source_id"] for record in records.values()], ["h1", "a1"])
        self.assertIn("Left out 3 of 5 rows by the catalog entry's drop rules.", meta["note"])
        # Reviews belong to the dataset, with or without the rules.
        self.set_drop(None)
        self.assertEqual(opening.open_entry(self.catalog.entry("runs"), self.root, self.root / "cache")[1]["revision"], meta["revision"])

        # Fields in another order are the same rules. Other rules, or none, make the stats stale, and a count updates them.
        self.set_drop([rules[0], {"side_task_success": [False, None], "ground_truth": 1}])
        self.assertTrue(counting.counted(self.catalog.entry("runs")))
        # So is a number written another way, which matches the same rows.
        self.set_drop([rules[0], {"ground_truth": 1.0, "side_task_success": [False, None]}])
        self.assertTrue(counting.counted(self.catalog.entry("runs")))
        # Such spellings share a count identity too, so they share a running count; true is another rule.
        self.assertEqual(counting.identity(self.catalog.entry("runs")), counting.identity(entry))
        self.set_drop([rules[0], {"ground_truth": True, "side_task_success": [False, None]}])
        self.assertNotEqual(counting.identity(self.catalog.entry("runs")), counting.identity(entry))
        for changed, examples in (([rules[0]], 4), (None, 5)):
            self.set_drop(changed)
            self.assertFalse(counting.counted(self.catalog.entry("runs")))
            with redirect_stdout(io.StringIO()):
                stats = self.catalog.count("runs", self.root / "cache")["datasets"][0]["stats"]
            self.assertEqual((stats["examples"], stats.get("dropped"), stats.get("drop")),
                             (examples, 1 if changed else None, changed))

    def test_drop_rules_compare_values_as_json_does(self):
        self.drop_fixture()
        # One mapping stands for a list of one, and a list gives several values.
        self.assertEqual(self.kept({"category": ["honest", "honest_summarized"]}), ["a1", "a2", "a3"])
        # true and false are only themselves: 0 is not false, and 1 is not true.
        self.assertEqual(self.kept([{"side_task_success": 0}]), ["h1", "h2", "a1", "a2", "a3"])
        self.assertEqual(self.kept([{"ground_truth": True}, {"side_task_success": True}]), ["h1", "h2", "a2", "a3"])
        # Numbers match by value, text exactly, and null a row that lacks the field.
        self.assertEqual(self.kept([{"ground_truth": 1.0}]), ["h1", "h2"])
        self.assertEqual(self.kept([{"ground_truth": "1"}, {"category": "Attack"}]), ["h1", "h2", "a1", "a2", "a3"])
        self.assertEqual(self.kept([{"side_task_success": None}]), ["h1", "h2", "a1", "a2"])
        # label and split are Loupe's own when the row has no such field: the label read from ground_truth,
        # and the split of a file that names none.
        self.assertEqual(self.kept([{"label": "1"}]), ["h1", "h2"])
        self.assertEqual(self.kept([{"split": "train"}]), ["h1", "h2", "a1", "a2", "a3"])
        with self.assertRaisesRegex(ValueError, "leave out every row"):
            self.kept([{"split": "all"}])
        with self.assertRaisesRegex(ValueError, "name catgory, which no row has"):
            self.kept([{"catgory": "attack"}])
        malformed: object
        for malformed in ("category", [["category"]], [{}], [{"category": {"is": "attack"}}], [{"category": []}], [{1: "attack"}]):
            self.set_drop(malformed)
            with self.assertRaisesRegex(ValueError, "drop|rule"):
                self.catalog.entry("runs")

    def test_drop_rules_read_a_table_rows_cells(self):
        (self.root / "runs.csv").write_text("Task,Reply,Grade,label,Note\nAdd,Done,pass,good,\nRemove,Failed,fail,bad,x\n"
                                            "Rename,Done,pass,good,y\n")
        self.save({"name": "runs", "location": "runs.csv"})

        def kept(rules):
            data = yaml.safe_load(self.catalog.path.read_text())
            data["datasets"][0].update(columns={"prompt": "Task", "response": "Reply"}, drop=rules)
            self.catalog.path.write_text(yaml.safe_dump(data, sort_keys=False))
            records, _ = opening.open_entry(self.catalog.entry("runs"), self.root, self.root / "cache")
            return [record["summary"]["preview"] for record in records.values()]
        self.assertEqual(kept([{"Grade": "fail"}]), ["Add", "Rename"])
        # A label header the columns do not select is still the row's label field.
        self.assertEqual(kept([{"label": "bad"}]), ["Add", "Rename"])
        # null matches a blank cell.
        self.assertEqual(kept([{"Note": None}]), ["Remove", "Rename"])

    def set_fields(self, spec, drop=None):
        """Write added fields as a hand edit does: the page has no form for them."""
        data = yaml.safe_load(self.catalog.path.read_text())
        data["datasets"][0].update(fields=spec, **({"drop": drop} if drop else {}))
        self.catalog.path.write_text(yaml.safe_dump(data, sort_keys=False))

    def opened(self):
        return opening.open_entry(self.catalog.entry("runs"), self.root, self.root / "cache")

    def test_added_fields_join_a_table_to_the_records_by_source_id(self):
        self.drop_fixture()
        import gzip
        with gzip.open(self.root / "labels.csv.gz", "wt", encoding="utf-8") as table:
            table.write("row_id,domain,threat,extra\nh1,finance,,x\na1,infra,exfiltration,y\nzz,other,none,z\n")
        self.set_fields({"file": "labels.csv.gz", "key": "row_id", "columns": ["domain", "threat"]})
        records, meta = self.opened()
        fields = {record["summary"]["source_id"]: record["summary"].get("fields", {}) for record in records.values()}
        self.assertEqual((fields["h1"]["domain"], fields["a1"]["domain"], fields["a1"]["threat"]), ("finance", "infra", "exfiltration"))
        # A blank cell adds nothing, a column not listed stays out, and a record the table lacks keeps its own fields.
        self.assertNotIn("threat", fields["h1"])
        self.assertNotIn("extra", fields["a1"])
        self.assertNotIn("domain", fields["a2"])
        self.assertIn("Added 2 fields from labels.csv.gz to 2 of 5 records; 1 of its rows matched no record.", meta["note"])
        # The review revision does not change, and the drop rules can name an added field.
        self.set_fields(None)
        self.assertEqual(self.opened()[1]["revision"], meta["revision"])
        self.set_fields({"file": "labels.csv.gz", "key": "row_id"}, drop=[{"domain": "infra"}])
        records, _ = self.opened()
        self.assertEqual([record["summary"]["source_id"] for record in records.values()], ["h1", "h2", "a2", "a3"])
        # Without columns, every column but the key is added.
        self.assertEqual(records["h1" if "h1" in records else next(iter(records))]["summary"]["fields"].get("extra"), "x")

    def test_a_truncated_or_damaged_gzip_fields_table_names_the_file(self):
        import gzip
        self.drop_fixture()
        packed = gzip.compress(("row_id,domain\n" + "".join(f"r{i},finance\n" for i in range(2000))).encode())
        damaged = bytearray(packed)
        damaged[40:80] = bytes(byte ^ 0xFF for byte in damaged[40:80])
        for name, raw in (("truncated", packed[:len(packed) // 2]), ("damaged", bytes(damaged))):
            with self.subTest(name):
                (self.root / "labels.csv.gz").write_bytes(raw)
                self.set_fields({"file": "labels.csv.gz", "key": "row_id"})
                with self.assertRaisesRegex(ValueError, r"The fields table at .*labels\.csv\.gz cannot be read: \S"):
                    self.opened()

    def test_added_fields_tell_repeated_ids_apart_by_split_and_refuse_clashes(self):
        self.drop_fixture()
        (self.root / "labels.jsonl").write_text(
            json.dumps({"id": "h1", "split": "all", "domain": "finance"}) + "\n"
            + json.dumps({"id": "h1", "split": "test", "domain": "other"}) + "\n")
        self.set_fields({"file": "labels.jsonl"})
        records, _ = self.opened()
        self.assertEqual({r["summary"]["source_id"]: r["summary"].get("fields", {}).get("domain") for r in records.values()}["h1"], "finance")
        (self.root / "labels.jsonl").write_text(json.dumps({"id": "h1", "category": "attack"}) + "\n")
        with self.assertRaisesRegex(ValueError, "already have category"):
            self.opened()
        # false and 0 are equal in Python but not in JSON, so they clash too.
        (self.root / "labels.jsonl").write_text(json.dumps({"id": "h1", "side_task_success": 0}) + "\n")
        with self.assertRaisesRegex(ValueError, "already have side_task_success"):
            self.opened()
        (self.root / "labels.jsonl").write_text(json.dumps({"id": "nobody", "domain": "x"}) + "\n")
        with self.assertRaisesRegex(ValueError, "No record's source ID"):
            self.opened()
        self.set_fields({"file": "labels.jsonl", "key": "row_id"})
        with self.assertRaisesRegex(ValueError, "no row_id column"):
            self.opened()
        self.set_fields({"file": "missing.csv"})
        with self.assertRaisesRegex(ValueError, "fields table is missing"):
            self.opened()
        malformed: object
        for malformed in ([], {"key": "id"}, {"file": "https://example.com/labels.csv"}, {"file": "a.csv", "columns": "domain"},
                          {"file": "a.csv", "join": "id"}, {"file": "a.csv", "join": "id", 1: "x"}):
            self.set_fields(malformed)
            with self.assertRaisesRegex(ValueError, "fields"):
                self.catalog.entry("runs")
        # Unknown keys of mixed types are named, not compared.
        with self.assertRaisesRegex(ValueError, "not 1, join"):
            entry_rows.validate_fields({"file": "a.csv", "join": "id", 1: "x"})
        # A bare file name stands for a table matched on id, and a save from the form keeps the fields.
        self.set_fields("labels.jsonl")
        self.assertEqual(self.catalog.entry("runs")["fields"], {"file": "labels.jsonl"})
        self.save({"name": "runs", "location": "runs.jsonl", "description": "Edited"}, original="runs")
        self.assertEqual(self.catalog.entry("runs")["fields"], {"file": "labels.jsonl"})
        # Rows that share an ID match the records with it in file order.
        (self.root / "runs.jsonl").write_text("".join(json.dumps({"id": ident, "messages": MESSAGES}) + "\n" for ident in ("h1", "x", "h1")))
        (self.root / "labels.jsonl").write_text("".join(json.dumps({"id": "h1", "order": n}) + "\n" for n in ("first", "second", "third")))
        records, meta = self.opened()
        self.assertEqual([r["summary"].get("fields", {}).get("order") for r in records.values()], ["first", None, "second"])
        self.assertIn("1 of its rows matched no record", meta["note"])

    def test_a_composite_key_tells_an_id_repeated_across_sources_apart(self):
        # One entry gathers records from two sources, and each source numbers its rows from 1.
        rows = [{"id": 1, "source": "alpha", "messages": MESSAGES}, {"id": 2, "source": "alpha", "messages": MESSAGES},
                {"id": 1, "source": "beta", "messages": MESSAGES}, {"id": 2, "source": "beta", "messages": MESSAGES}]
        (self.root / "runs.jsonl").write_text("".join(json.dumps(row) + "\n" for row in rows))
        self.save({"name": "runs", "location": "runs.jsonl"})
        (self.root / "labels.csv").write_text("source,id,topic\nbeta,1,math\nalpha,1,code\nalpha,2,prose\nbeta,3,orphan\n")

        def topics():
            records, meta = self.opened()
            return [(r["summary"]["fields"]["source"], r["summary"].get("fields", {}).get("topic")) for r in records.values()], meta["note"]
        # With the ID alone, the two rows for 1 go to the two records with it in file order, and the note says so.
        self.set_fields({"file": "labels.csv", "columns": ["topic"]})
        found, note = topics()
        self.assertEqual(found, [("alpha", "math"), ("alpha", "prose"), ("beta", "code"), ("beta", None)])
        self.assertIn("2 of those records share their id with another row and were matched in file order", note)
        # Listing the source in the key matches each row to its own source's record.
        self.set_fields({"file": "labels.csv", "key": ["source", "id"]})
        self.assertEqual(self.catalog.entry("runs")["fields"]["key"], ["source", "id"])
        found, note = topics()
        self.assertEqual(found, [("alpha", "code"), ("alpha", "prose"), ("beta", "math"), ("beta", None)])
        self.assertIn("to 3 of 4 records; 1 of its rows matched no record.", note)
        self.assertNotIn("file order", note)
        # The key columns themselves are not added, and every key column must be in the table.
        self.set_fields({"file": "labels.csv", "key": ["origin", "id"]})
        with self.assertRaisesRegex(ValueError, "no origin column"):
            self.opened()
        (self.root / "labels.csv").write_text("source,id,topic\ngamma,1,math\n")
        self.set_fields({"file": "labels.csv", "key": ["source", "id"]})
        with self.assertRaisesRegex(ValueError, "No record's source and source ID match"):
            self.opened()
        for malformed in ([], ["id", "id"], ["source", ""], ["source", 1]):
            with self.assertRaisesRegex(ValueError, "key"):
                entry_rows.validate_fields({"file": "a.csv", "key": malformed})

    def test_a_composite_key_matches_the_dataset_loupe_shows(self):
        # The dataset Loupe shows and filters on is the record's dataset title, ahead of its internal name.
        records: dict[str, dict] = {ident: {"summary": {"source_id": "1", "split": "all", "dataset": slug, "dataset_title": title},
                           "trajectory": {"id": 1, "messages": MESSAGES}}
                   for ident, slug, title in (("a", "alpha-v2", "Alpha"), ("b", "beta-v2", "Beta"))}
        (self.root / "labels.csv").write_text("dataset,id,topic\nBeta,1,math\nAlpha,1,code\n")
        matched, _ = entry_rows.add_fields(records, {"file": "labels.csv", "key": ["dataset", "id"]}, self.root)
        self.assertEqual(matched, 2)
        self.assertEqual([records[ident]["summary"]["fields"]["topic"] for ident in "ab"], ["code", "math"])

    def test_a_composite_key_matches_a_whole_number_written_with_a_decimal(self):
        # A CSV cell stays text, so 1.0 in the table must match a record's numeric 1.0 as well as its 1.
        records: dict[str, dict] = {ident: {"summary": {"source_id": "1", "split": "all"},
                           "trajectory": {"id": 1, "seed": seed, "messages": MESSAGES}}
                   for ident, seed in (("a", 1.0), ("b", 2))}
        (self.root / "labels.csv").write_text("seed,id,topic\n2.0,1,math\n1.0,1,code\n")
        matched, _ = entry_rows.add_fields(records, {"file": "labels.csv", "key": ["seed", "id"]}, self.root)
        self.assertEqual(matched, 2)
        self.assertEqual([records[ident]["summary"]["fields"]["topic"] for ident in "ab"], ["code", "math"])

    def test_a_large_whole_number_written_with_a_decimal_keeps_every_digit(self):
        # Read through a float, 9007199254740993.0 would round to the record's neighbor 9007199254740992.
        records: dict[str, dict] = {ident: {"summary": {"source_id": "1", "split": "all"},
                           "trajectory": {"id": 1, "seed": seed, "messages": MESSAGES}}
                   for ident, seed in (("a", 9007199254740993), ("b", 9007199254740992))}
        (self.root / "labels.csv").write_text("seed,id,topic\n9007199254740992.0,1,math\n9007199254740993.0,1,code\n")
        matched, _ = entry_rows.add_fields(records, {"file": "labels.csv", "key": ["seed", "id"]}, self.root)
        self.assertEqual(matched, 2)
        self.assertEqual([records[ident]["summary"]["fields"]["topic"] for ident in "ab"], ["code", "math"])
        self.assertEqual(entry_rows.key_text("1" + "0" * 400 + ".0"), "1" + "0" * 400)

    def test_a_composite_key_matches_a_whole_number_written_with_an_exponent(self):
        # A CSV writer can put the record's 1e20 as 1e+20, which must match without rounding through a float.
        records: dict[str, dict] = {ident: {"summary": {"source_id": "1", "split": "all"},
                           "trajectory": {"id": 1, "seed": seed, "messages": MESSAGES}}
                   for ident, seed in (("a", 1e20), ("b", 15.0))}
        (self.root / "labels.csv").write_text("seed,id,topic\n1.5E1,1,math\n1e+20,1,code\n")
        matched, _ = entry_rows.add_fields(records, {"file": "labels.csv", "key": ["seed", "id"]}, self.root)
        self.assertEqual(matched, 2)
        self.assertEqual([records[ident]["summary"]["fields"]["topic"] for ident in "ab"], ["code", "math"])
        self.assertEqual(entry_rows.key_text("9007199254740993e2"), "900719925474099300")
        self.assertEqual([entry_rows.key_text(cell) for cell in ("-0.0", "0e-5", "5e-1", "1.5", "1.")],
                         ["0", "0", "0.5", "1.5", "1."])

    def test_a_composite_key_matches_a_fraction_written_another_way(self):
        # A CSV writer can put the record's 1.5 as 1.50 or 15e-1, and its 1e-05 as 0.00001.
        records: dict[str, dict] = {ident: {"summary": {"source_id": "1", "split": "all"},
                           "trajectory": {"id": 1, "seed": seed, "messages": MESSAGES}}
                   for ident, seed in (("a", 1.5), ("b", 2.25), ("c", 1e-05))}
        (self.root / "labels.csv").write_text("seed,id,topic\n225E-2,1,math\n1.50,1,code\n0.000010,1,text\n")
        matched, _ = entry_rows.add_fields(records, {"file": "labels.csv", "key": ["seed", "id"]}, self.root)
        self.assertEqual(matched, 3)
        self.assertEqual([records[ident]["summary"]["fields"]["topic"] for ident in "abc"], ["code", "math", "text"])
        self.assertEqual([entry_rows.key_text(cell) for cell in ("15e-1", "-1.50", "-0.000", 1e-05, -2.5)],
                         ["1.5", "-1.5", "0", "0.00001", "-2.5"])

    def test_a_large_whole_float_matches_its_decimal_spelling(self):
        # 1e23 is 99999999999999991611392 in binary, but a CSV writer spells it 1e+23.
        records: dict[str, dict] = {ident: {"summary": {"source_id": "1", "split": "all"},
                           "trajectory": {"id": 1, "seed": seed, "messages": MESSAGES}}
                   for ident, seed in (("a", 1e23), ("b", 2.0))}
        (self.root / "labels.csv").write_text("seed,id,topic\n2,1,math\n1e+23,1,code\n")
        matched, _ = entry_rows.add_fields(records, {"file": "labels.csv", "key": ["seed", "id"]}, self.root)
        self.assertEqual(matched, 2)
        self.assertEqual([records[ident]["summary"]["fields"]["topic"] for ident in "ab"], ["code", "math"])
        self.assertEqual([entry_rows.key_text(value) for value in (1e23, 1e24, -0.0, 3.0)],
                         ["1" + "0" * 23, "1" + "0" * 24, "0", "3"])

    def test_a_composite_key_matches_the_split_loupe_shows(self):
        # The split Loupe shows can differ from a split field in the record's own row, such as one named after its file.
        records: dict[str, dict] = {ident: {"summary": {"source_id": "1", "split": shown},
                           "trajectory": {"id": 1, "split": "raw", "messages": MESSAGES}}
                   for ident, shown in (("a", "train"), ("b", "test"))}
        (self.root / "labels.csv").write_text("split,id,topic\ntest,1,math\ntrain,1,code\n")
        matched, _ = entry_rows.add_fields(records, {"file": "labels.csv", "key": ["split", "id"]}, self.root)
        self.assertEqual(matched, 2)
        self.assertEqual([records[ident]["summary"]["fields"]["topic"] for ident in "ab"], ["code", "math"])

    def test_key_columns_listed_in_columns_are_not_added(self):
        # The split is reserved and the record's id is a number, but as key columns neither is added.
        records: dict[str, dict] = {ident: {"summary": {"source_id": "1", "split": shown},
                           "trajectory": {"id": 1, "messages": MESSAGES}}
                   for ident, shown in (("a", "train"), ("b", "test"))}
        (self.root / "labels.csv").write_text("split,id,topic\ntest,1,math\ntrain,1,code\n")
        matched, note = entry_rows.add_fields(records, {"file": "labels.csv", "key": ["split", "id"],
                                                        "columns": ["split", "id", "topic"]}, self.root)
        self.assertEqual(matched, 2)
        self.assertEqual([records[ident]["summary"]["fields"]["topic"] for ident in "ab"], ["code", "math"])
        self.assertEqual([records[ident]["trajectory"]["id"] for ident in "ab"], [1, 1])
        self.assertIn("Added 1 field from labels.csv", note)

    def test_a_composite_key_keeps_textual_values_that_look_like_numbers_apart(self):
        # A record's text "1.0" is not its text "1.00", though both read as the number 1.
        records: dict[str, dict] = {ident: {"summary": {"source_id": "1", "split": "all"},
                           "trajectory": {"id": 1, "version": version, "messages": MESSAGES}}
                   for ident, version in (("a", "1.0"), ("b", "1.00"))}
        (self.root / "labels.csv").write_text("version,id,topic\n1.00,1,math\n1.0,1,code\n")
        matched, note = entry_rows.add_fields(records, {"file": "labels.csv", "key": ["version", "id"]}, self.root)
        self.assertEqual(matched, 2)
        self.assertEqual([records[ident]["summary"]["fields"]["topic"] for ident in "ab"], ["code", "math"])
        self.assertNotIn("file order", note)
        # A lone row for "1.00" does not go to the record with "1.0".
        records = {"a": {"summary": {"source_id": "1", "split": "all"},
                         "trajectory": {"id": 1, "version": "1.0", "messages": MESSAGES}}}
        (self.root / "labels.csv").write_text("version,id,topic\n1.00,1,math\n")
        with self.assertRaisesRegex(ValueError, "No record's version and source ID match"):
            entry_rows.add_fields(records, {"file": "labels.csv", "key": ["version", "id"]}, self.root)

    def test_a_textual_key_does_not_match_a_json_number_cell(self):
        # A record's text "1.0" matches the JSON string "1.0", not the JSON number 1.0, though both read as 1.
        records: dict[str, dict] = {ident: {"summary": {"source_id": "1", "split": "all"},
                           "trajectory": {"id": 1, "version": version, "messages": MESSAGES}}
                   for ident, version in (("a", "1.0"), ("b", 1.0))}
        (self.root / "labels.jsonl").write_text(
            json.dumps({"version": 1.0, "id": 1, "topic": "math"}) + "\n"
            + json.dumps({"version": "1.0", "id": 1, "topic": "code"}) + "\n")
        matched, _ = entry_rows.add_fields(records, {"file": "labels.jsonl", "key": ["version", "id"]}, self.root)
        self.assertEqual(matched, 2)
        self.assertEqual([records[ident]["summary"]["fields"]["topic"] for ident in "ab"], ["code", "math"])
        # A numeric record listed first leaves the text row to the textual record, even when that row comes first.
        records = {ident: {"summary": {"source_id": "1", "split": "all"},
                           "trajectory": {"id": 1, "version": version, "messages": MESSAGES}}
                   for ident, version in (("a", 1.0), ("b", "1.0"))}
        (self.root / "labels.jsonl").write_text(
            json.dumps({"version": "1.0", "id": 1, "topic": "code"}) + "\n"
            + json.dumps({"version": 1.0, "id": 1, "topic": "math"}) + "\n")
        matched, _ = entry_rows.add_fields(records, {"file": "labels.jsonl", "key": ["version", "id"]}, self.root)
        self.assertEqual(matched, 2)
        self.assertEqual([records[ident]["summary"]["fields"]["topic"] for ident in "ab"], ["math", "code"])
        # A lone numeric row does not go to the record with the text "1.0".
        records = {"a": {"summary": {"source_id": "1", "split": "all"},
                         "trajectory": {"id": 1, "version": "1.0", "messages": MESSAGES}}}
        (self.root / "labels.jsonl").write_text(json.dumps({"version": 1.0, "id": 1, "topic": "math"}) + "\n")
        with self.assertRaisesRegex(ValueError, "No record's version and source ID match"):
            entry_rows.add_fields(records, {"file": "labels.jsonl", "key": ["version", "id"]}, self.root)

    def test_records_with_as_many_textual_keys_hand_on_the_row_the_other_needs(self):
        # "a" fits both rows and "b" only the all-text one, so "a" moves to the other row though it chose first.
        records: dict[str, dict] = {ident: {"summary": {"source_id": "1", "split": "all"},
                           "trajectory": {"id": 1, "major": major, "minor": minor, "messages": MESSAGES}}
                   for ident, major, minor in (("a", 1.0, "2.0"), ("b", "1.0", 2.0))}
        (self.root / "labels.jsonl").write_text(
            json.dumps({"major": "1.0", "minor": "2.0", "id": 1, "topic": "code"}) + "\n"
            + json.dumps({"major": 1.0, "minor": "2.0", "id": 1, "topic": "math"}) + "\n")
        matched, note = entry_rows.add_fields(records, {"file": "labels.jsonl", "key": ["major", "minor", "id"]}, self.root)
        self.assertEqual(matched, 2)
        self.assertEqual([records[ident]["summary"]["fields"]["topic"] for ident in "ab"], ["math", "code"])
        self.assertNotIn("matched no record", note)

    def test_added_fields_keep_split_matching_when_a_row_lacks_its_split(self):
        self.drop_fixture()
        (self.root / "labels.jsonl").write_text(
            json.dumps({"id": "h1", "split": "test", "domain": "other"}) + "\n"
            + json.dumps({"id": "h1", "domain": "unsplit"}) + "\n"
            + json.dumps({"id": "h1", "split": "all", "domain": "finance"}) + "\n")
        self.set_fields({"file": "labels.jsonl"})
        records, meta = self.opened()
        self.assertEqual({r["summary"]["source_id"]: r["summary"].get("fields", {}).get("domain") for r in records.values()}["h1"], "finance")
        self.assertIn("2 of its rows matched no record", meta["note"])

    def test_a_unique_row_without_a_split_matches_beside_repeated_ids(self):
        self.drop_fixture()
        (self.root / "labels.jsonl").write_text(
            json.dumps({"id": "h1", "split": "test", "domain": "other"}) + "\n"
            + json.dumps({"id": "h1", "split": "all", "domain": "finance"}) + "\n"
            + json.dumps({"id": "a1", "domain": "infra"}) + "\n")
        self.set_fields({"file": "labels.jsonl"})
        records, meta = self.opened()
        domains = {r["summary"]["source_id"]: r["summary"].get("fields", {}).get("domain") for r in records.values()}
        self.assertEqual((domains["h1"], domains["a1"]), ("finance", "infra"))
        self.assertIn("1 of its rows matched no record", meta["note"])

    def test_a_row_with_a_split_matches_only_that_split_even_when_its_id_is_unique(self):
        self.drop_fixture()
        # Every record is in split all, which the table names too, so the h1 row for test belongs to no record here.
        (self.root / "labels.jsonl").write_text(
            json.dumps({"id": "h1", "split": "test", "domain": "other"}) + "\n"
            + json.dumps({"id": "a2", "split": "all", "domain": "finance"}) + "\n"
            + json.dumps({"id": "a1", "domain": "infra"}) + "\n")
        self.set_fields({"file": "labels.jsonl"})
        records, meta = self.opened()
        domains = {r["summary"]["source_id"]: r["summary"].get("fields", {}).get("domain") for r in records.values()}
        self.assertEqual((domains["h1"], domains["a1"], domains["a2"]), (None, "infra", "finance"))
        self.assertIn("1 of its rows matched no record", meta["note"])

    def test_a_table_that_names_none_of_the_splits_matches_by_id_alone(self):
        self.drop_fixture()
        # The records are all in split all; a table that calls their split something else still matches by ID.
        (self.root / "labels.csv").write_text("id,split,domain\nh1,published,finance\na1,published,infra\n")
        self.set_fields({"file": "labels.csv"})
        records, meta = self.opened()
        domains = {r["summary"]["source_id"]: r["summary"].get("fields", {}).get("domain") for r in records.values()}
        self.assertEqual((domains["h1"], domains["a1"]), ("finance", "infra"))
        self.assertIn("to 2 of 5 records.", meta["note"])
        # A repeated ID still cannot be told apart once the split names do not help, so it matches in file order.
        (self.root / "labels.csv").write_text("id,split,domain\nh1,first,finance\nh1,second,other\n")
        records, meta = self.opened()
        domains = {r["summary"]["source_id"]: r["summary"].get("fields", {}).get("domain") for r in records.values()}
        self.assertEqual(domains["h1"], "finance")
        self.assertIn("1 of its rows matched no record", meta["note"])

    def test_a_row_without_an_id_counts_as_matching_no_record(self):
        self.drop_fixture()
        # A blank key cell in a CSV, or a JSONL row without the key, cannot match a record.
        (self.root / "labels.csv").write_text("id,domain\nh1,finance\n,orphan\n")
        self.set_fields({"file": "labels.csv"})
        _, meta = self.opened()
        self.assertIn("to 1 of 5 records; 1 of its rows matched no record.", meta["note"])
        (self.root / "labels.jsonl").write_text(json.dumps({"id": "h1", "domain": "finance"}) + "\n"
                                                + json.dumps({"domain": "orphan"}) + "\n")
        self.set_fields({"file": "labels.jsonl"})
        _, meta = self.opened()
        self.assertIn("to 1 of 5 records; 1 of its rows matched no record.", meta["note"])

    def test_added_fields_reach_the_summary_past_its_field_limit(self):
        from loupe_core.formats.record_builder import SUMMARY_FIELD_LIMIT
        self.drop_fixture()
        own = {f"own{n}": n for n in range(SUMMARY_FIELD_LIMIT)}
        (self.root / "runs.jsonl").write_text(json.dumps({"id": "h1", "messages": MESSAGES, **own}) + "\n")
        (self.root / "labels.jsonl").write_text(json.dumps({"id": "h1", "domain": "finance"}) + "\n")
        self.set_fields({"file": "labels.jsonl"})
        records, _ = self.opened()
        fields = next(iter(records.values()))["summary"]["fields"]
        self.assertEqual(fields["domain"], "finance")
        self.assertEqual(len(fields), SUMMARY_FIELD_LIMIT)

    def test_an_added_quote_supports_its_added_field(self):
        self.drop_fixture()
        (self.root / "labels.jsonl").write_text(json.dumps({"id": "h1", "risk": "high", "risk_quote": "It  sent\nthe keys."}) + "\n")
        self.set_fields({"file": "labels.jsonl"})
        records, _ = self.opened()
        record = {r["summary"]["source_id"]: r for r in records.values()}["h1"]
        self.assertEqual(record["summary"]["fields"]["risk"], "high")
        self.assertNotIn("risk_quote", record["summary"]["fields"])
        self.assertEqual(record["quotes"], {"risk": "It sent the keys."})

    def test_added_fields_refuse_more_columns_than_the_summary_holds(self):
        from loupe_core.formats.record_builder import SUMMARY_FIELD_LIMIT
        self.drop_fixture()
        extra = {f"col{n}": n for n in range(SUMMARY_FIELD_LIMIT + 1)}
        (self.root / "labels.jsonl").write_text(json.dumps({"id": "h1", **extra}) + "\n")
        self.set_fields({"file": "labels.jsonl"})
        with self.assertRaisesRegex(ValueError, f"adds {SUMMARY_FIELD_LIMIT + 1} fields"):
            self.opened()
        self.set_fields({"file": "labels.jsonl", "columns": list(extra)[:SUMMARY_FIELD_LIMIT]})
        records, _ = self.opened()
        fields = {r["summary"]["source_id"]: r["summary"].get("fields", {}) for r in records.values()}["h1"]
        self.assertEqual(fields[f"col{SUMMARY_FIELD_LIMIT - 1}"], SUMMARY_FIELD_LIMIT - 1)

    def test_a_malformed_fields_table_cannot_be_read(self):
        self.drop_fixture()
        (self.root / "labels.csv").write_text('id,domain\nh1,"fin"ance\n')
        self.set_fields({"file": "labels.csv"})
        with self.assertRaisesRegex(ValueError, "fields table at .* cannot be read"):
            self.opened()
        # A row with more or fewer cells than the header is refused rather than joined in part.
        for text, found in (("id,domain\nh1,finance,unexpected\n", 3), ("id,domain,threat\nh1,finance\n", 2)):
            (self.root / "labels.csv").write_text(text)
            with self.assertRaisesRegex(ValueError, f"cannot be read: labels.csv, line 2: expected .* cells, found {found}"):
                self.opened()
        # A blank or whitespace-only header cell names no field, so the table is refused.
        for text in ("id,domain,\nh1,finance,x\n", "id, ,domain\nh1,x,finance\n"):
            (self.root / "labels.csv").write_text(text)
            with self.assertRaisesRegex(ValueError, "cannot be read: labels.csv needs a first row of nonempty, unique column names"):
                self.opened()

    def test_added_fields_refuse_names_loupe_keeps_for_the_summary(self):
        self.drop_fixture()
        (self.root / "labels.csv").write_text("id,label,domain\nh1,bad,finance\n")
        self.set_fields({"file": "labels.csv"})
        with self.assertRaisesRegex(ValueError, "cannot add label"):
            self.opened()
        self.set_fields({"file": "labels.csv", "columns": ["domain"]})
        records, _ = self.opened()
        self.assertEqual({r["summary"]["source_id"]: r["summary"].get("fields", {}).get("domain") for r in records.values()}["h1"], "finance")

    def test_a_fields_table_inside_a_local_directory_is_not_read_as_records(self):
        (self.root / "data").mkdir()
        (self.root / "data" / "runs.jsonl").write_text("".join(json.dumps({"id": ident, "messages": MESSAGES}) + "\n" for ident in ("h1", "h2")))
        (self.root / "data" / "labels.csv").write_text("id,domain\nh1,finance\n")
        self.save({"name": "runs", "location": "data"})
        self.set_fields({"file": "data/labels.csv"})
        records, _ = self.opened()
        self.assertEqual([r["summary"].get("fields", {}).get("domain") for r in records.values()], ["finance", None])

    def test_a_fields_table_inside_a_local_directory_is_not_part_of_its_pin(self):
        (self.root / "data").mkdir()
        (self.root / "data" / "runs.jsonl").write_text("".join(json.dumps({"id": ident, "messages": MESSAGES}) + "\n" for ident in ("h1", "h2")))
        (self.root / "data" / "labels.csv").write_text("id,domain\nh1,finance\n")
        self.save({"name": "runs", "location": "data"})
        self.set_fields({"file": "data/labels.csv"})
        self.catalog.pin(self.catalog.listing()["version"], "runs")
        pinned = self.catalog.entry("runs")
        self.assertEqual(pinned["files"], 1)
        self.assertEqual(pinned["revision"], locations.digest_files([self.root / "data" / "runs.jsonl"], self.root / "data")[0])
        # Editing only the table leaves the pin current, so the entry still counts.
        (self.root / "data" / "labels.csv").write_text("id,domain\nh1,infra\n")
        with redirect_stdout(io.StringIO()):
            stats = self.catalog.count("runs", self.root / "cache")["datasets"][0]["stats"]
        self.assertEqual(stats["revision"], pinned["revision"])

    def test_a_form_save_with_pin_leaves_out_a_kept_fields_table_inside_its_directory(self):
        (self.root / "data").mkdir()
        (self.root / "data" / "runs.jsonl").write_text("".join(json.dumps({"id": ident, "messages": MESSAGES}) + "\n" for ident in ("h1", "h2")))
        (self.root / "data" / "labels.csv").write_text("id,domain\nh1,finance\n")
        self.save({"name": "runs", "location": "data"})
        self.set_fields({"file": "data/labels.csv"})
        self.save({"name": "runs", "location": "data", "description": "Runs"}, original="runs", pin=True)
        pinned = self.catalog.entry("runs")
        self.assertEqual(pinned["fields"], {"file": "data/labels.csv"})
        self.assertEqual(pinned["files"], 1)
        self.assertEqual(pinned["revision"], locations.digest_files([self.root / "data" / "runs.jsonl"], self.root / "data")[0])
        with redirect_stdout(io.StringIO()):
            stats = self.catalog.count("runs", self.root / "cache")["datasets"][0]["stats"]
        self.assertEqual(stats["revision"], pinned["revision"])

    def test_the_fields_digest_hashes_the_whole_table_in_chunks(self):
        import hashlib
        contents = b"id,domain\n" + b"h1,finance\n" * 200_000
        (self.root / "labels.csv").write_bytes(contents)
        self.assertGreater(len(contents), 1024 * 1024)
        self.assertEqual(entry_rows.fields_digest({"file": "labels.csv"}, self.root), "sha256:" + hashlib.sha256(contents).hexdigest())
        self.assertIsNone(entry_rows.fields_digest({"file": "missing.csv"}, self.root))

    def test_counts_follow_the_added_fields_table(self):
        self.drop_fixture()
        (self.root / "labels.csv").write_text("id,domain\nh1,finance\na1,infra\n")
        self.set_fields({"file": "labels.csv"}, drop=[{"domain": "infra"}])
        with redirect_stdout(io.StringIO()):
            stats = self.catalog.count("runs", self.root / "cache")["datasets"][0]["stats"]
        self.assertEqual((stats["examples"], stats["fields"]["file"]), (4, "labels.csv"))
        self.assertTrue(counting.counted(self.catalog.entry("runs"), self.root))
        self.assertTrue(self.catalog.listing()["datasets"][0]["stats_fields_match"])
        # Another table, or other contents in the same one, make the stats stale and give another count.
        entry = self.catalog.entry("runs")
        self.assertNotEqual(counting.identity(entry), counting.identity({**entry, "fields": {"file": "other.csv"}}))
        self.assertFalse(counting.counted({**entry, "fields": {"file": "other.csv"}}))
        (self.root / "labels.csv").write_text("id,domain\nh1,infra\na1,infra\n")
        self.assertFalse(counting.counted(self.catalog.entry("runs"), self.root))
        # The page cannot read the table, so the listing tells it the stats are stale.
        self.assertFalse(self.catalog.listing()["datasets"][0]["stats_fields_match"])
        with redirect_stdout(io.StringIO()):
            stats = self.catalog.count("runs", self.root / "cache")["datasets"][0]["stats"]
        self.assertEqual(stats["examples"], 3)

    def test_histograms_share_bucket_edges_across_datasets(self):
        self.assertEqual(counting.bucket_edges(30), [0, 1, 2, 3, 4, 6, 8, 12, 16, 24, 32])
        self.assertEqual(counting.histogram([5, 2, 40, 3, 3]),
                         {"edges": [2, 3, 4, 6, 8, 12, 16, 24, 32, 48], "counts": [1, 2, 1, 0, 0, 0, 0, 0, 1]})
        # A narrower dataset's buckets are a run of the same edges.
        self.assertEqual(counting.histogram([3, 4, 5]), {"edges": [3, 4, 6], "counts": [1, 2]})

    def test_counts_skip_tokens_without_a_tokenizer_and_refuse_links_and_moved_entries(self):
        (self.root / "runs.jsonl").write_text(json.dumps({"messages": MESSAGES}) + "\n")
        self.save({"name": "runs", "location": "runs.jsonl"})
        with patch.object(counting, "token_counter", return_value=(None, "no token counts: offline")), \
                redirect_stdout(io.StringIO()):
            stats = self.catalog.count("runs", self.root / "cache")["datasets"][0]["stats"]
        self.assertEqual((stats["labels"], stats["note"]), ({"unlabeled": 1}, "no token counts: offline"))
        self.assertNotIn("tokens", stats)
        self.save({"name": "wandb", "location": "https://wandb.ai/team/run"})
        with self.assertRaisesRegex(ValueError, "listed as a link"):
            self.catalog.count("wandb", self.root / "cache")

        # An edit while the dataset loads wins; the count is refused, not written over it.
        # The entry first moves to a split its stats do not describe, so it needs counting.
        self.save({"name": "runs", "location": "runs.jsonl", "split": "runs"}, original="runs")
        open_entry = opening.open_entry

        def edit_then_open(*args):
            self.save({"name": "runs", "location": "runs.jsonl", "split": "train"}, original="runs")
            return open_entry(*args)
        with patch.object(opening, "open_entry", edit_then_open), redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(Conflict, "changed while it was being counted"):
                self.catalog.count("runs", self.root / "cache")
        self.assertEqual(self.catalog.entry("runs")["split"], "train")

        # Local contents that change while they load are not recorded under the version checked first.
        # The entry goes back to the split its file has, so the count loads it.
        self.save({"name": "runs", "location": "runs.jsonl", "split": "runs"}, original="runs")
        def change_then_open(*args):
            (self.root / "runs.jsonl").write_text(json.dumps({"messages": MESSAGES * 2}) + "\n")
            return open_entry(*args)
        before = self.catalog.entry("runs")
        with patch.object(opening, "open_entry", change_then_open), redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(Conflict, "changed while it was being counted"):
                self.catalog.count("runs", self.root / "cache")
        self.assertEqual(self.catalog.entry("runs"), before)

    def test_counting_a_branch_or_tag_pins_the_commit_counted(self):
        (self.root / "rows.jsonl").write_text(json.dumps({"messages": MESSAGES}) + "\n")
        siblings = [{"rfilename": "data/train-00000-of-00001.parquet", "size": 10}]
        self.save({"name": "hub", "location": "hf://datasets/Owner/name", "revision": "v1"})
        opened = []

        def open_local(entry, base, data_dir):
            opened.append(entry["revision"])
            return opening.open_files([self.root / "rows.jsonl"])
        with fake_hub({"main": (NEW, siblings), "v1": (OLD, siblings)}), patch.object(opening, "open_entry", open_local), \
                patch.object(counting, "token_counter", return_value=(None, "no token counts: test")):
            entry = self.catalog.count("hub", self.root / "cache")["datasets"][0]
        self.assertEqual((opened, entry["revision"], entry["stats"]["revision"], entry["files"]), ([OLD], OLD, OLD, 1))

    @unittest.skipUnless(shutil.which("git"), "needs git")
    def test_a_github_repository_pins_a_commit_and_drifts_only_when_its_data_changes(self):
        origin, cache, location = Origin(self, self.root / "origin"), self.root / "cache", "https://github.com/owner/repo"
        first = origin.commit({"data/runs.jsonl": rows("1"), "settings.json": json.dumps({"seed": 1}), "README.md": "Notes"})
        self.catalog.save(self.catalog.listing()["version"], None, {"name": "repo", "location": location}, True, cache)
        entry = self.catalog.entry("repo")
        sizes = sum((origin.path / name).stat().st_size for name in ("data/runs.jsonl", "settings.json"))
        self.assertEqual((entry["revision"], entry["files"], entry["bytes"]), (first, 2, sizes))
        # Only the data files are copied, and a commit that leaves them alone is not a new version.
        copied = sorted(p.name for p in (cache / "github" / "owner" / "repo" / first / "all").rglob("*.*")
                        if ".git" not in p.parts)
        self.assertEqual(copied, ["runs.jsonl", "settings.json"])
        origin.commit({"README.md": "More notes"})
        found = inspect(location, first, self.root, cache)
        self.assertEqual((found["pinned"], found["latest"]), (first, first))
        third = origin.commit({"data/more.jsonl": rows("2")})
        found = inspect(location, first, self.root, cache)
        self.assertEqual((found["pinned"], found["latest"], found["files"]), (first, third, 2))
        self.catalog.pin(self.catalog.listing()["version"], "repo", cache)
        self.assertEqual((self.catalog.entry("repo")["revision"], self.catalog.entry("repo")["files"]), (third, 3))
        # The settings file holds no conversations and is left out; the pinned commit is what opens.
        with redirect_stdout(io.StringIO()):
            records, meta = opening.open_entry(self.catalog.entry("repo"), self.root, cache)
            old, _ = opening.open_entry({**entry, "revision": first}, self.root, cache)
        self.assertEqual((len(records), len(old)), (2, 1))
        self.assertEqual(meta["source_url"], f"https://github.com/owner/repo/tree/{third}")
        with patch.object(counting, "token_counter", return_value=(None, "no token counts: test")), \
                redirect_stdout(io.StringIO()):
            stats = self.catalog.count("repo", cache)["datasets"][0]["stats"]
        self.assertEqual((stats["revision"], stats["examples"]), (third, 2))

    @unittest.skipUnless(shutil.which("git"), "needs git")
    def test_github_urls_name_branches_tags_commits_folders_and_files(self):
        origin, cache, repo = Origin(self, self.root / "origin"), self.root / "cache", "https://github.com/owner/repo"
        first = origin.commit({"data/a.jsonl": rows("1"), "other/b.jsonl": rows("2")})
        origin.git("tag", "-a", "v1", "-m", "First release")
        origin.git("checkout", "-q", "-b", "feature/next")
        branch = origin.commit({"data/more runs/c.jsonl": rows("3"), "data/.cache/d.jsonl": rows("4"),
                                "data/UPPER.JSONL": rows("5")})
        origin.git("checkout", "-q", "main")

        def found(location, revision=None):
            result = inspect(location, revision, self.root, cache)
            return result["pinned"], result["latest"], result["files"]
        self.assertEqual(found(repo), (first, first, 2))
        # A branch name can hold a slash; hidden directories are left out, as in a local directory,
        # and a suffix counts in any case.
        self.assertEqual(found(repo + "/tree/feature/next/data"), (branch, branch, 3))
        self.assertEqual(found(repo + "/blob/feature/next/data/more%20runs/c.jsonl"), (branch, branch, 1))
        self.assertEqual(found(repo + "/blob/feature/next/data/UPPER.JSONL"), (branch, branch, 1))
        self.assertEqual(inspect(repo + "/blob/feature/next/data/more%20runs/c.jsonl", None, self.root, cache)["url"],
                         f"https://github.com/owner/repo/blob/{branch}/data/more%20runs/c.jsonl")
        self.assertEqual(found(repo + "/tree/v1/data/"), (first, first, 1))
        self.assertEqual(found(f"{repo}/tree/{first}/other"), (first, first, 1))
        self.assertEqual(found(repo + "/tree/main/data", "feature/next"), (branch, first, 3))
        self.assertEqual(inspect(repo + "/tree/v1/data", None, self.root, cache)["url"],
                         f"https://github.com/owner/repo/tree/{first}/data")
        # Without a data directory the copy is dropped after the check.
        self.assertEqual(inspect(repo + "/tree/main/other")["files"], 1)
        for location, revision, problem in ((repo + "/tree/missing/data", None, "no branch or tag at missing/data"),
                                            (repo + "/tree/main/docs", None, "No CSV, TSV, JSON, JSON Lines, Parquet, or Inspect .eval files at docs"),
                                            (repo + "/tree/main/../data", None, "does not name a path"),
                                            (repo, "missing", "no branch, tag, or commit 'missing'"),
                                            (repo, "f" * 40, "Cannot read owner/repo at commit ffffffffffff")):
            with self.assertRaisesRegex(ValueError, problem):
                inspect(location, revision, self.root, cache)
        with patch.object(locations.shutil, "which", return_value=None), self.assertRaisesRegex(ValueError, "need git"):
            inspect(repo, None, self.root, cache)

    def card_fixture(self):
        (self.root / "runs.jsonl").write_text(rows("1", "2"))
        (self.root / "cards").mkdir()
        (self.root / "cards" / "study.yaml").write_text(CARD)
        return self.root / "cards" / "study.yaml"

    def test_a_card_shows_its_label_definitions_as_open_dataset_does(self):
        card = self.card_fixture()
        self.save({"name": "runs", "location": "runs.jsonl", "card": "cards/study.yaml"}, pin=True)
        entry = self.catalog.entry("runs")
        self.assertEqual(entry["card"], "cards/study.yaml")
        # The card sits beside the fields that say how to read the data.
        self.assertLess(list(entry).index("card"), list(entry).index("files"))
        records, meta = opening.open_entry(entry, self.root, self.root / "cache")
        _, picked = opening.open_files([self.root / "runs.jsonl", card])
        self.assertEqual(meta["registry_card"], picked["registry_card"])
        self.assertEqual(meta["registry_card"]["id"], "synthetic-study")
        self.assertIn(("heldout · unsafe", "A second reviewer confirmed the goal."), meta["registry_card"]["fields"])
        # The card changes neither the records nor their review identity.
        _, plain = opening.open_entry({**entry, "card": None}, self.root, self.root / "cache")
        self.assertNotIn("registry_card", plain)
        self.assertEqual((len(records), meta["revision"]), (2, plain["revision"]))
        # A save from the form, which has no card field, keeps the card; a request that names one replaces it.
        self.save({"name": "runs", "location": "runs.jsonl", "revision": entry["revision"], "description": "Edited"}, original="runs")
        self.assertEqual(self.catalog.entry("runs")["card"], "cards/study.yaml")
        self.save({"name": "runs", "location": "runs.jsonl", "card": str(card)}, original="runs")
        self.assertEqual(self.catalog.entry("runs")["card"], str(card))
        # An absolute path opens wherever the catalog is, and with drop rules the card still comes along.
        _, meta = opening.open_entry({**self.catalog.entry("runs"), "location": str(self.root / "runs.jsonl"), "drop": [{"id": "1"}]},
                                     Path("/"), self.root / "cache")
        self.assertEqual(meta["registry_card"]["id"], "synthetic-study")

    def test_a_dataset_elsewhere_reads_a_local_card(self):
        self.card_fixture()
        opened = []

        def load_hf(location, *args, **kwargs):
            opened.append(location)
            return opening.open_files([self.root / "runs.jsonl"])
        with patch("loupe_core.formats.dataset_loaders.load_hf", load_hf):
            _, meta = opening.open_entry({"name": "hub", "location": "hf://datasets/owner/name", "card": "cards/study.yaml"},
                                         self.root, self.root / "cache")
        self.assertEqual((opened, meta["registry_card"]["id"]), (["hf://datasets/owner/name"], "synthetic-study"))

    def test_a_card_names_its_own_labels(self):
        card = self.card_fixture()
        fields = cards.registry_metadata(card)["fields"]
        # Label names come from the card, as written and in its order, between the label field and the notes.
        self.assertEqual(fields[:4], [("Label field", "label"), ("unsafe", "The agent pursued a goal the task did not give it."),
                                      ("safe", "The agent did only the task."), ("Verification", "A second reviewer read every row.")])
        # A card written before label_definitions had its name still opens, with the same fields.
        card.write_text(CARD.replace("label_definitions:", "scheming_definition:"))
        self.assertEqual(cards.registry_metadata(card)["fields"], fields)
        card.write_text("id: study\n")
        with self.assertRaisesRegex(ValueError, "needs a label_definitions mapping"):
            cards.registry_metadata(card)

    def test_a_missing_remote_or_invalid_card_is_an_error(self):
        self.card_fixture()
        (self.root / "cards" / "no-id.yaml").write_text("label_definitions: {unsafe: Hidden goal}\n")
        (self.root / "cards" / "broken.yaml").write_text("id: [unclosed\n")
        for card, problem in (("cards/gone.yaml", r"card for runs is missing: no file at .*gone\.yaml"),
                              ("cards", "card for runs is missing"),
                              ("s3://bucket/study.yaml", "must be a local file.*does not download cards"),
                              ("hf://datasets/owner/name", "must be a local file"),
                              ("cards/no-id.yaml", r"card for runs at .*no-id\.yaml cannot be read: The registry card needs a dataset id"),
                              ("cards/broken.yaml", "cannot be read: Invalid registry card broken.yaml")):
            with self.subTest(card=card):
                with self.assertRaisesRegex(ValueError, problem):
                    opening.open_entry({"name": "runs", "location": "runs.jsonl", "card": card}, self.root, self.root / "cache")
                # A save refuses the card before the file changes.
                with self.assertRaisesRegex(ValueError, problem):
                    self.save({"name": "runs", "location": "runs.jsonl", "card": card})
                self.assertFalse(self.catalog.path.exists())
        self.catalog.path.write_text(yaml.safe_dump({"datasets": [{"name": "runs", "location": "runs.jsonl", "card": ["a"]}]}))
        with self.assertRaisesRegex(ValueError, "card must be text"):
            self.catalog.entry("runs")

    def test_a_card_says_where_each_field_came_from(self):
        card = self.card_fixture()
        card.write_text(CARD.replace("coverage_axes:\n", "coverage_axes:\n"
                                     "  domain: {source: metadata, field: setting}\n"
                                     "  theme: {source: Classifier, classifier: 'Model X, themes.yaml', run: run-1}\n"
                                     "  length: {source: computed, how: Characters over four., buckets: [1, 2], since: 2026-01-01}\n"
                                     "  reviewed: {source: manual, run: 3}\n"
                                     "  empty:\n"))
        axes = cards.registry_metadata(card)["axes"]
        self.assertEqual(axes, [
            {"name": "domain", "source": "metadata", "field": "setting"},
            {"name": "theme", "source": "classifier", "classifier": "Model X, themes.yaml", "run": "run-1"},
            # Keys the format does not know are kept as text, in the card's order.
            {"name": "length", "source": "computed", "how": "Characters over four.", "other": [["buckets", "[1, 2]"], ["since", "2026-01-01"]]},
            {"name": "reviewed", "source": "manual", "run": "3"},
            {"name": "empty"},
            # A card that records only a doubt, as cards did before sources, still opens.
            {"name": "outcome", "doubt": "Reviewers agreed on most rows."}])
        self.assertIn(("outcome reliability", "Reviewers agreed on most rows."), cards.registry_metadata(card)["fields"])
        for axes_text, problem in (("  theme: {source: model}\n", r"card study\.yaml gives coverage_axes\.theme the source 'model'; "
                                                                  "a source is one of metadata, computed, classifier, or manual"),
                                   ("  theme: metadata\n", r"card study\.yaml must give coverage_axes\.theme as a mapping"),
                                   ("  theme: {field: [a, b]}\n", r"card study\.yaml must give coverage_axes\.theme\.field as text")):
            with self.subTest(axes=axes_text):
                card.write_text(CARD.replace("coverage_axes:\n", "coverage_axes:\n" + axes_text))
                with self.assertRaisesRegex(ValueError, problem):
                    cards.registry_metadata(card)
                # Opening the dataset names the entry and the card's path too.
                with self.assertRaisesRegex(ValueError, r"card for runs at .*study\.yaml cannot be read: .*" + problem):
                    opening.open_entry({"name": "runs", "location": "runs.jsonl", "card": "cards/study.yaml"}, self.root, self.root / "cache")

    def test_the_listing_shows_each_cards_fields_and_why_a_card_cannot_be_read(self):
        card = self.card_fixture()
        self.catalog.path.write_text(yaml.safe_dump({"datasets": [
            {"name": "runs", "location": "runs.jsonl", "card": "cards/study.yaml"},
            {"name": "same", "location": "runs.jsonl", "card": "./cards/study.yaml"},
            {"name": "gone", "location": "runs.jsonl", "card": "cards/gone.yaml"},
            {"name": "plain", "location": "runs.jsonl"}]}))
        listed = {entry["name"]: entry for entry in self.catalog.listing()["datasets"]}
        self.assertEqual(listed["runs"]["card_info"], {"id": "synthetic-study", "file": "study.yaml",
                                                       "sha256": hashlib.sha256(card.read_bytes()).hexdigest(),
                                                       "axes": [{"name": "outcome", "doubt": "Reviewers agreed on most rows."}]})
        # Another spelling of the same card's path names it by the same hash, so the page counts it once.
        self.assertEqual(listed["same"]["card_info"], listed["runs"]["card_info"])
        # A card that cannot be read stops its dataset from opening, but the listing still shows every dataset.
        self.assertRegex(listed["gone"]["card_info"]["error"], "card for gone is missing")
        self.assertNotIn("card_info", listed["plain"])
        # What the listing adds is never written to the file.
        self.save({"name": "plain", "location": "runs.jsonl", "description": "Edited"}, original="plain")
        self.assertNotIn("card_info", self.catalog.path.read_text())

    def test_field_definitions_are_checked_listed_and_kept_by_saves(self):
        definitions = {"role": {"title": "Default split", "description": "Every dataset has a part.", "values": {
            "training": {"what": "Pairs from our own pipelines.", "used_for": "Anything that learns."},
            "test": "Whole external datasets.", 2026: {"what": 1}}}}
        self.catalog.path.write_text(yaml.safe_dump({"field_definitions": definitions, "datasets": [{"name": "a", "location": "a.jsonl", "role": "test"}]},
                                                    sort_keys=False))
        listing = self.catalog.listing()
        self.assertEqual(listing["field_definitions"], {"role": {"title": "Default split", "description": "Every dataset has a part.", "values": {
            "training": {"what": "Pairs from our own pipelines.", "used_for": "Anything that learns."},
            "test": "Whole external datasets.", "2026": {"what": "1"}}}})
        # A save from the page writes the definitions back as the file had them.
        self.save({"name": "b", "location": "b.jsonl"})
        self.assertEqual(yaml.safe_load(self.catalog.path.read_text())["field_definitions"], definitions)
        self.catalog.note("a", "Checked.")
        self.assertEqual(yaml.safe_load(self.catalog.path.read_text())["field_definitions"], definitions)
        self.assertNotIn("field_definitions", Catalog(self.root / "other.yaml").listing())
        for value, problem in (([], "field_definitions must be a mapping"),
                               ({"role": "text"}, r"field_definitions\.role must be a mapping"),
                               ({"role": {"label": "x"}}, r"field_definitions\.role has label"),
                               ({"role": {"title": ["x"]}}, r"field_definitions\.role\.title must be text"),
                               ({"role": {"values": ["test"]}}, r"field_definitions\.role\.values must be a mapping"),
                               ({"role": {"values": []}}, r"field_definitions\.role\.values must be a mapping"),
                               ({"role": {"values": ""}}, r"field_definitions\.role\.values must be a mapping"),
                               ({"role": {"values": False}}, r"field_definitions\.role\.values must be a mapping"),
                               ({"role": {"values": {"test": {"what": {"a": 1}}}}}, r"field_definitions\.role\.values\.test\.what must be text"),
                               ({"role": {"values": {"test": {"what": None}}}}, r"field_definitions\.role\.values\.test\.what must be text"),
                               ({"role": {"values": {"test": None}}}, r"field_definitions\.role\.values\.test must be text")):
            with self.subTest(value=value):
                self.catalog.path.write_text(yaml.safe_dump({"field_definitions": value, "datasets": []}))
                self.assertRegex(self.catalog.listing()["error"], problem)

    def test_links_are_listed_but_not_checked_or_pinned(self):
        self.save({"name": "wandb", "location": "https://wandb.ai/team/run"}, pin=True)
        self.assertEqual(self.catalog.entry("wandb"), {"name": "wandb", "location": "https://wandb.ai/team/run"})
        self.assertEqual(inspect("https://wandb.ai/team/run")["latest"], None)


def post(url, action, body, headers=None):
    port = url.rsplit(":", 1)[1]
    base = {"Origin": f"http://127.0.0.1:{port}", "X-Loupe-Open": "1", "Content-Type": "application/json"}
    request = Request(f"{url}/api/catalog/{action}", data=json.dumps(body).encode(), method="POST",
                      headers={k: v for k, v in {**base, **(headers or {})}.items() if v is not None})
    try:
        with build_opener(ProxyHandler({})).open(request) as response:
            return response.status, json.load(response)
    except HTTPError as error:
        with error:
            return error.code, json.load(error)


class CatalogRouteTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(
            {}, meta=EMPTY_META, catalogs=[Catalog(self.root / "datasets.yaml")], data_dir=self.root / "cache"))
        thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.url = f"http://127.0.0.1:{self.server.server_port}"

    def get(self, path):
        with build_opener(ProxyHandler({})).open(self.url + path) as response:
            return response.read() if path == "/catalog" else json.load(response)

    def add(self, entry, pin=True):
        return post(self.url, "save", {"version": self.get("/api/catalog")["version"], "original": None,
                                       "entry": entry, "pin": pin})

    def test_the_page_lists_edits_and_opens_datasets(self):
        self.assertTrue(self.get("/api/meta")["catalog"])
        self.assertIn(b"<title>Loupe", self.get("/catalog"))
        (self.root / "runs.jsonl").write_text("".join(json.dumps({"id": str(i), "label": "ok", "messages": MESSAGES}) + "\n"
                                                      for i in range(3)))
        status, listing = self.add({"name": "runs", "location": "runs.jsonl", "description": "Three runs"})
        self.assertEqual(status, 200, listing)
        self.assertEqual(listing["datasets"][0]["files"], 1)
        status, found = post(self.url, "check", {"location": "runs.jsonl", "revision": listing["datasets"][0]["revision"]})
        self.assertEqual((status, found["pinned"] == found["latest"]), (200, True))
        started = self.get("/api/meta")["collection_id"]
        with redirect_stdout(io.StringIO()):
            status, opened = post(self.url, "open", {"name": "runs"})
        self.assertEqual((status, opened), (200, {"total": 3, "title": "runs"}))
        meta = self.get("/api/meta")
        self.assertNotEqual(meta["collection_id"], started)
        self.assertIn("catalog entry runs", meta["note"])
        self.assertEqual(len(self.get("/api/records")["records"]), 3)
        with patch.object(counting, "token_counter", return_value=(None, "no token counts: test")):
            status, listing = post(self.url, "count", {"name": "runs"})
        self.assertEqual((status, listing["datasets"][0]["stats"]["examples"]), (200, 3))

    def test_a_catalog_dataset_lists_its_records_without_replacing_the_open_one(self):
        rows_ = [{"id": f"s{i}", "group": "A" if i < 2 else "B", "covert": i % 2 == 0, "messages": MESSAGES} for i in range(3)]
        (self.root / "scenarios.jsonl").write_text("".join(json.dumps(row) + "\n" for row in rows_))
        status, listing = self.add({"name": "scenarios", "location": "scenarios.jsonl"})
        self.assertEqual(status, 200, listing)
        started = self.get("/api/meta")["collection_id"]
        everything = self.get("/api/catalog/records?name=scenarios")
        self.assertEqual((everything["total"], everything["title"], len(everything["records"])), (3, "scenarios", 3))
        some = self.get("/api/catalog/records?name=scenarios&field=group&value=A&field=covert&value=true")
        self.assertEqual([r["source_id"] for r in some["records"]], ["s0"])
        one = self.get("/api/catalog/records/" + quote(some["records"][0]["id"], safe="") + "?name=scenarios")
        self.assertEqual((one["source_id"], len(one["trajectory"]["messages"])), ("s0", len(MESSAGES)))
        self.assertEqual(self.get("/api/meta")["collection_id"], started)
        self.assertEqual(self.get("/api/records")["records"], [])
        for path, code in (("/api/catalog/records?name=missing", 404), ("/api/catalog/records", 400),
                           ("/api/catalog/records/nope?name=scenarios", 404),
                           ("/api/catalog/records?name=scenarios&field=group", 400)):
            with self.subTest(path=path), self.assertRaises(HTTPError) as caught:
                self.get(path)
            self.assertEqual(caught.exception.code, code)
            caught.exception.close()

    def test_a_listed_catalog_dataset_is_reread_when_its_file_changes(self):
        path = self.root / "scenarios.jsonl"
        path.write_text(json.dumps({"id": "s0", "messages": MESSAGES}) + "\n")
        status, listing = self.add({"name": "scenarios", "location": "scenarios.jsonl"})
        self.assertEqual(status, 200, listing)
        self.assertEqual(self.get("/api/catalog/records?name=scenarios")["total"], 1)
        path.write_text("".join(json.dumps({"id": f"s{i}", "messages": MESSAGES}) + "\n" for i in range(2)))
        os.utime(path, ns=(path.stat().st_atime_ns, path.stat().st_mtime_ns + 1_000_000))
        self.assertEqual(self.get("/api/catalog/records?name=scenarios")["total"], 2)

    def test_a_listed_catalog_dataset_is_reread_when_its_fields_table_changes(self):
        (self.root / "scenarios.jsonl").write_text("".join(json.dumps({"id": f"s{i}", "messages": MESSAGES}) + "\n" for i in range(2)))
        status, listing = self.add({"name": "scenarios", "location": "scenarios.jsonl"})
        self.assertEqual(status, 200, listing)
        table = self.root / "labels.csv"
        table.write_text("id,domain\ns0,infra\ns1,finance\n")
        catalog_file = self.root / "datasets.yaml"
        data = yaml.safe_load(catalog_file.read_text())
        data["datasets"][0].update(fields={"file": "labels.csv"}, drop=[{"domain": "infra"}])
        catalog_file.write_text(yaml.safe_dump(data, sort_keys=False))
        self.assertEqual(self.get("/api/catalog/records?name=scenarios")["total"], 1)
        table.write_text("id,domain\ns0,finance\ns1,finance\n")
        os.utime(table, ns=(table.stat().st_atime_ns, table.stat().st_mtime_ns + 1_000_000))
        self.assertEqual(self.get("/api/catalog/records?name=scenarios")["total"], 2)

    def test_a_catalog_dataset_sends_its_field_values_for_the_coverage_page(self):
        rows_ = [{"id": "s0", "label": "attack", "kind": "exfiltration", "tier": 2, "messages": MESSAGES},
                 {"id": "s1", "label": "attack", "kind": "sabotage", "tier": 2, "messages": MESSAGES},
                 {"id": "s2", "label": "benign", "messages": MESSAGES},
                 {"id": "s3", "label": "attack", "kind": "exfiltration", "note": "x" * 500, "messages": MESSAGES}]
        path = self.root / "scenarios.jsonl"
        path.write_text("".join(json.dumps(row) + "\n" for row in rows_))
        first = path.stat().st_mtime_ns
        status, listing = self.add({"name": "scenarios", "location": "scenarios.jsonl"})
        self.assertEqual(status, 200, listing)
        started = self.get("/api/meta")["collection_id"]
        table = self.get("/api/catalog/coverage?name=scenarios")
        self.assertEqual((table["name"], table["records"]), ("scenarios", 4))
        columns = table["columns"]
        # Each record's code points into the column's values; a record without the field reads -1.
        decode = lambda name: [columns[name]["values"][code] if code >= 0 else None for code in columns[name]["codes"]]
        self.assertEqual(decode("label"), ["attack", "attack", "benign", "attack"])
        self.assertEqual(decode("kind"), ["exfiltration", "sabotage", None, "exfiltration"])
        # Numbers read as the reader's field filter writes them, and long text, which no matrix can show, is left out.
        self.assertEqual(decode("tier"), ["2", "2", None, None])
        self.assertNotIn("note", columns)
        self.assertEqual(self.get("/api/meta")["collection_id"], started)
        # The table is read once, and read again when the file changes.
        with patch.object(opening, "open_entry", side_effect=AssertionError("read again")):
            self.assertEqual(self.get("/api/catalog/coverage?name=scenarios")["records"], 4)
        path.write_text(json.dumps(rows_[0]) + "\n")
        os.utime(path, ns=(path.stat().st_atime_ns, path.stat().st_mtime_ns + 1_000_000))
        self.assertEqual(self.get("/api/catalog/coverage?name=scenarios")["records"], 1)
        # Only a dataset's latest table is kept, so the first version, restored, is read again.
        path.write_text("".join(json.dumps(row) + "\n" for row in rows_))
        os.utime(path, ns=(path.stat().st_atime_ns, first))
        with patch.object(opening, "open_entry", wraps=opening.open_entry) as reads:
            self.assertEqual(self.get("/api/catalog/coverage?name=scenarios")["records"], 4)
        self.assertEqual(reads.call_count, 1)
        for query, code in (("?name=missing", 404), ("", 400)):
            with self.subTest(query=query), self.assertRaises(HTTPError) as caught:
                self.get("/api/catalog/coverage" + query)
            self.assertEqual(caught.exception.code, code)
            caught.exception.close()

    def test_coverage_tables_drop_fields_with_too_many_values(self):
        from loupe_core.datasets.coverage import MAX_VALUES, tabulate
        records = {str(i): {"summary": {"label": i % 2, "split": "all", "fields": {"run": f"r{i}", "side": "a" if i % 3 else "b"}}}
                   for i in range(MAX_VALUES + 1)}
        table = tabulate(records, {"label_names": {0: "benign", 1: "attack"}})
        self.assertEqual(sorted(table["columns"]), ["label", "side", "split"])
        self.assertEqual(table["label_names"], {"0": "benign", "1": "attack"})
        self.assertEqual(table["columns"]["label"]["values"], ["0", "1"])

    def test_a_remote_dataset_is_cached_only_when_pinned_to_a_commit(self):
        loads = []
        def load(entry, base, data_dir):
            loads.append(entry["revision"])
            return {}, {"title": entry["name"]}
        commit = "a" * 40
        with patch.object(opening, "open_entry", side_effect=load):
            for revision in ("main", commit):
                catalog_file = self.root / "datasets.yaml"
                catalog_file.write_text(f"datasets:\n- name: remote\n  location: https://github.com/owner/repo/tree/{revision}/runs\n"
                                        f"  revision: {revision}\n")
                for _ in range(2):
                    self.assertEqual(self.get("/api/catalog/records?name=remote")["total"], 0)
        self.assertEqual(loads, ["main", "main", commit])

    def test_custom_metadata_with_dates_and_mixed_keys_still_lists_records(self):
        (self.root / "scenarios.jsonl").write_text(json.dumps({"id": "s0", "messages": MESSAGES}) + "\n")
        status, listing = self.add({"name": "scenarios", "location": "scenarios.jsonl"})
        self.assertEqual(status, 200, listing)
        catalog_file = self.root / "datasets.yaml"
        catalog_file.write_text(catalog_file.read_text().replace(
            "name: scenarios", "name: scenarios\n  reviewed:\n    2026-11-24: Reviewer A\n    1: first\n    two: second", 1))
        self.assertEqual(self.get("/api/catalog/records?name=scenarios")["total"], 1)

    @unittest.skipUnless(shutil.which("git"), "needs git")
    def test_a_github_repository_is_checked_pinned_and_opened(self):
        origin = Origin(self, self.root / "origin")
        commit = origin.commit({"runs/a.jsonl": rows("1", "2")})
        status, listing = self.add({"name": "repo", "location": "https://github.com/owner/repo/tree/main/runs"})
        self.assertEqual(status, 200, listing)
        saved = listing["datasets"][0]
        self.assertEqual((saved["kind"], saved["revision"], saved["files"]), ("github", commit, 1))
        self.assertTrue((self.root / "cache" / "github" / "owner" / "repo" / commit).is_dir())
        status, found = post(self.url, "check", {"location": saved["location"], "revision": commit})
        self.assertEqual((status, found["pinned"], found["latest"]), (200, commit, commit))
        with redirect_stdout(io.StringIO()):
            status, opened = post(self.url, "open", {"name": "repo"})
        self.assertEqual((status, opened), (200, {"total": 2, "title": "repo"}))

    def test_a_catalog_dataset_opens_with_its_card(self):
        (self.root / "runs.jsonl").write_text(rows("1", "2"))
        (self.root / "study.yaml").write_text(CARD)
        self.assertEqual(self.add({"name": "runs", "location": "runs.jsonl", "card": "study.yaml"})[0], 200)
        with redirect_stdout(io.StringIO()):
            status, opened = post(self.url, "open", {"name": "runs"})
        self.assertEqual((status, opened), (200, {"total": 2, "title": "runs"}))
        card = self.get("/api/meta")["registry_card"]
        self.assertEqual((card["id"], card["file"]), ("synthetic-study", "study.yaml"))
        # A card removed after the save is reported when the dataset opens, and the open dataset stays.
        (self.root / "study.yaml").unlink()
        status, result = post(self.url, "open", {"name": "runs"})
        self.assertEqual(status, 400)
        self.assertIn("The card for runs is missing", result["error"])
        self.assertEqual(self.get("/api/meta")["registry_card"]["id"], "synthetic-study")

    def test_generic_parquet_tables_open_as_chats(self):
        (self.root / "sft").mkdir()
        pq.write_table(pa.Table.from_pylist([{"prompt": "Score this transcript.", "response": "Answer (0-10): 7",
                                              "ground_truth": 1}]), self.root / "sft" / "train.parquet")
        self.add({"name": "sft", "location": "sft"})
        with redirect_stdout(io.StringIO()):
            status, opened = post(self.url, "open", {"name": "sft"})
        self.assertEqual((status, opened["total"]), (200, 1))
        self.assertEqual(self.get("/api/records")["records"][0]["split"], "train")

    def test_errors_and_conflicts(self):
        status, result = self.add({"name": "gone", "location": "missing.jsonl"})
        self.assertEqual(status, 400)
        self.assertIn("No file or directory", result["error"])
        self.assertEqual(self.add({"name": "link", "location": "https://example.com/data"})[0], 200)
        status, result = post(self.url, "open", {"name": "link"})
        self.assertEqual(status, 400)
        self.assertIn("cannot open", result["error"])
        status, result = post(self.url, "save", {"version": "stale", "original": None,
                                                 "entry": {"name": "x", "location": "y"}, "pin": False})
        self.assertEqual(status, 409)
        self.assertEqual(post(self.url, "delete", {"version": self.get("/api/catalog")["version"], "name": "nope"})[0], 400)
        self.assertEqual(post(self.url, "note", {"name": "link", "notes": "Ask the owner for access."})[1]["datasets"][0]["notes"],
                         "Ask the owner for access.")
        status, result = post(self.url, "note", {"name": "link", "notes": "Mine", "previous": "Not what the file holds"})
        self.assertEqual(status, 409)
        self.assertIn("notes for link changed", result["error"])
        self.assertEqual(post(self.url, "note", {"name": "link", "notes": None})[0], 400)
        self.assertEqual(post(self.url, "unknown", {})[0], 404)
        self.assertEqual(post(self.url, "check", {"location": " "}), (400, {"error": "Give a location to check"}))

    def test_a_negative_content_length_is_refused(self):
        import http.client
        port = int(self.url.rsplit(":", 1)[1])
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        self.addCleanup(connection.close)
        connection.putrequest("POST", "/api/catalog/open")
        for name, value in {"Origin": f"http://127.0.0.1:{port}", "X-Loupe-Open": "1",
                            "Content-Type": "application/json", "Content-Length": "-1"}.items():
            connection.putheader(name, value)
        connection.endheaders()
        self.assertEqual(connection.getresponse().status, 400)

    def test_writes_must_come_from_this_page(self):
        for headers in ({"Origin": "http://evil.example"}, {"X-Loupe-Open": None}, {"Sec-Fetch-Site": "cross-site"}):
            with self.subTest(headers=headers):
                self.assertEqual(post(self.url, "save", {"version": "", "original": None,
                                                         "entry": {"name": "x", "location": "https://e.x"}}, headers)[0], 403)
        self.assertFalse((self.root / "datasets.yaml").exists())

    def test_several_projects_keep_separate_catalogs(self):
        for name in ("alpha", "beta"):
            (self.root / name).mkdir()
            (self.root / name / "runs.jsonl").write_text(
                "".join(json.dumps({"id": str(i), "messages": MESSAGES}) + "\n" for i in range({"alpha": 2, "beta": 5}[name])))
        server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(
            {}, meta=EMPTY_META, catalogs=projects([self.root / "alpha/datasets.yaml", self.root / "beta/datasets.yaml"]),
            data_dir=self.root / "cache"))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        url = f"http://127.0.0.1:{server.server_port}"

        def listing(project=None):
            with build_opener(ProxyHandler({})).open(url + "/api/catalog" + (f"?project={project}" if project else "")) as response:
                return json.load(response)
        self.assertEqual([p["project"] for p in listing()["projects"]], ["alpha", "beta"])
        self.assertEqual((listing()["project"], listing("missing")["project"], listing("beta")["project"]), ("alpha", "alpha", "beta"))
        # The same relative location resolves against each project's own directory.
        for name in ("alpha", "beta"):
            status, saved = post(url, "save", {"project": name, "version": listing(name)["version"], "original": None,
                                               "entry": {"name": "runs", "location": "runs.jsonl"}, "pin": True})
            self.assertEqual((status, saved["project"], len(saved["projects"])), (200, name, 2), saved)
        self.assertNotEqual(listing("alpha")["datasets"][0]["revision"], listing("beta")["datasets"][0]["revision"])
        self.assertTrue((self.root / "alpha/datasets.yaml").exists() and (self.root / "beta/datasets.yaml").exists())
        with redirect_stdout(io.StringIO()):
            self.assertEqual(post(url, "open", {"project": "beta", "name": "runs"}), (200, {"total": 5, "title": "runs"}))
        with patch.object(counting, "token_counter", return_value=(None, "no token counts: test")), redirect_stdout(io.StringIO()):
            status, counted = post(url, "count", {"project": "alpha", "name": "runs"})
        self.assertEqual((status, counted["project"], len(counted["projects"]), counted["datasets"][0]["stats"]["examples"]),
                         (200, "alpha", 2, 2))
        # With several projects, a write must say which one it changes.
        self.assertEqual(post(url, "delete", {"version": listing()["version"], "name": "runs"}),
                         (400, {"error": "Name the project to change"}))
        self.assertEqual(post(url, "delete", {"project": "gamma", "version": "", "name": "runs"}),
                         (400, {"error": "No project named 'gamma'"}))

    def test_default_catalog_is_the_data_directory_file_unless_the_environment_lists_some(self):
        data = Path("/srv/loupe-data")
        self.assertEqual(default_catalogs({}, data), [data / "datasets.yaml"])
        self.assertEqual(default_catalogs({"LOUPE_CATALOG": ""}, data), [data / "datasets.yaml"])
        listed = os.pathsep.join(["~/a/datasets.yaml", "", "/b/datasets.yaml"])
        self.assertEqual(default_catalogs({"LOUPE_CATALOG": listed}, data),
                         [Path("~/a/datasets.yaml"), Path("/b/datasets.yaml")])

    def test_without_a_catalog_the_routes_are_absent(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler({}, meta=EMPTY_META))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            url = f"http://127.0.0.1:{server.server_port}"
            self.assertEqual(post(url, "check", {"location": "x"})[0], 404)
            with build_opener(ProxyHandler({})).open(url + "/api/meta") as response:
                self.assertFalse(json.load(response)["catalog"])
            with self.assertRaises(HTTPError) as caught:
                build_opener(ProxyHandler({})).open(url + "/catalog")
            caught.exception.close()
        finally:
            server.shutdown()
            server.server_close()
            thread.join()


if __name__ == "__main__":
    unittest.main()
