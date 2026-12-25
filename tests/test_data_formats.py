"""File-format discovery and ingestion use real gzip and Inspect files."""
import gzip
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from loupe_core.datasets.locations import github_listing
from loupe_core.datasets.opening import open_entry, open_files
from loupe_core.formats.data_formats import LINE_SUFFIXES
from loupe_core.formats.dataset_loaders import hf_rows, load_hf, open_uploaded
from loupe_core.formats.hf import data_files, split_name
from test_imports import evaluation_fixture


class DataFormatTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def test_lines_variants_import_and_review_identity(self):
        raw = b'\n' + json.dumps({"id": "a", "messages": [{"role": "user", "content": "A question about formats"}]}).encode() + b'\n'
        identities = set()
        for suffix in LINE_SUFFIXES:
            with self.subTest(suffix=suffix):
                path = self.root / ("data" + suffix.upper())
                path.write_bytes(gzip.compress(raw) if suffix.endswith(".gz") else raw)
                records, meta = open_files([path])
                self.assertEqual((records, meta), open_uploaded([(path.name, path.read_bytes())]))
                catalog_records, catalog_meta = open_entry({"name": "Formats", "location": str(path)}, self.root, self.root)
                self.assertEqual(catalog_records, records)
                self.assertEqual(catalog_meta["revision"], meta["revision"])
                identities.add(meta["revision"])
                self.assertEqual(meta["title"], "data")
        self.assertEqual(len(identities), 1)

    def test_hub_lines_family_keeps_all_shards_and_streams_limit(self):
        names = ["train.jsonl", "train-00001.ndjson.gz", "train-00002.jsonl.gz", "train-00003.ndjson"]
        siblings = [{"rfilename": name} for name in names + ["README.md", "run.eval", "export.json"]]
        self.assertEqual({s["rfilename"] for s in data_files(siblings)}, set(names))
        path = self.root / names[1]
        path.write_bytes(gzip.compress(b'{"prompt":"first","response":"answer"}\nnot valid json\n'))
        with patch("loupe_core.formats.hf.Hub") as cls:
            hub = cls.return_value
            hub.revision.return_value = ("a" * 40, [{"rfilename": names[1]}, {"rfilename": names[2]}])
            hub.download.return_value = path
            records, _ = load_hf("owner/data", self.root, limit=1)
            self.assertEqual(len(records), 1)
            self.assertEqual(hub.download.call_count, 1)
        with self.assertRaisesRegex(ValueError, "line 2"):
            list(hf_rows(path))

    def test_invalid_gzip_and_json_are_actionable(self):
        path = self.root / "broken.jsonl.gz"
        for raw in [b'not gzip', gzip.compress(b'{}\n')[:-5]]:
            path.write_bytes(raw)
            with self.assertRaisesRegex(ValueError, "broken.jsonl.gz"):
                open_files([path])
            with self.assertRaisesRegex(ValueError, "broken.jsonl.gz"):
                list(hf_rows(path))

    def test_hub_discovers_native_inspect_logs_with_all_split(self):
        path = self.root / "run.eval"
        evaluation_fixture(path)
        siblings = [{"rfilename": "run.eval"}, {"rfilename": "config.json"}, {"rfilename": "summary.json"}]
        self.assertEqual(data_files(siblings), siblings[:1])
        self.assertEqual(split_name("runs/run.eval"), "all")
        with patch("loupe_core.formats.hf.Hub") as cls:
            cls.return_value.revision.return_value = ("a" * 40, siblings)
            cls.return_value.download.return_value = path
            records, _ = load_hf("owner/evals", self.root, split="all")
        self.assertEqual(len(records), 2)
        self.assertTrue(all(r["summary"].get("evaluation") for r in records.values()))

    def test_github_listing_includes_compound_suffixes(self):
        listing = "\0".join("100644 blob abc\t" + name for name in ["data/a.NDJSON.GZ", "data/b.jsonl.gz", "data/.hidden/c.jsonl", "data/a.txt"])
        with patch("loupe_core.datasets.locations.git", return_value=listing):
            rows = github_listing(self.root, "a" * 40, "data")
        self.assertEqual(len(rows), 2)

