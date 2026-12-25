import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

from loupe_core.datasets.catalog import clean_entry
from loupe_core.datasets.opening import open_entry
from loupe_core.datasets.counting import identity
from loupe_core.datasets.coverage import tabulate
from loupe_core.formats.hf import Hub
from loupe_core.formats.inspect_manifest import selected_rows


class InspectManifestTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.manifest = self.root / "index.jsonl"
        self.archive = self.root / "runs.zip"
        self.spec = dict(file=self.manifest.name, archive=self.archive.name, log_column="path", uuid_column="sample")
        self.entry = clean_entry(dict(name="subset", location="hf://datasets/example/runs", inspect_manifest=self.spec))
        with ZipFile(self.archive, "w") as bundle:
            bundle.writestr("logs/a.eval", "a")
            bundle.writestr("logs/b.eval", "b")

    def write(self, *refs):
        self.manifest.write_text("".join(json.dumps(dict(path=p, sample=u)) + "\n" for p, u in refs))

    def rows(self, path):
        for suffix in ("1", "2", "3"):
            uuid = path.read_text() + suffix
            yield {"id": suffix, "messages": [{"role": "user", "content": uuid}], "inspect": {"sample": {"uuid": uuid}}}

    def test_open_selected_samples_in_manifest_order(self):
        self.write(("a.eval", "a2"), ("logs/b.eval", "b1"), ("logs/a.eval", "a1"))
        siblings = [{"rfilename": f} for f in ("runs.zip", "unrelated.jsonl", "index.jsonl")]
        with patch.object(Hub, "revision", return_value=("a" * 40, siblings)), \
                patch.object(Hub, "download", side_effect=lambda sha, file, folder: self.root / file["rfilename"]), \
                patch("loupe_core.formats.inspect_manifest.inspect_rows", side_effect=self.rows) as read:
            records, meta = open_entry(self.entry, self.root, self.root)
        self.assertEqual(list(records), ["all-0000-a2", "all-0001-b1", "all-0002-a1"])
        self.assertEqual(tabulate(records, meta)["records"], 3)
        self.assertEqual(read.call_count, 2)
        self.assertNotEqual(identity(self.entry), identity({**self.entry, "inspect_manifest": {**self.spec, "uuid_column": "other"}}))

    def test_invalid_references_fail_the_load(self):
        with ZipFile(self.archive, "a") as bundle:
            bundle.writestr("more/a.eval", "other")
        for refs, error in [
                ([("a.eval", "a1")], "found 2"), ([("missing.eval", "a1")], "found 0"),
                ([("logs/a.eval", "absent")], "no sample"), ([("b.eval", "b2")] * 2, "repeats sample")]:
            with self.subTest(refs=refs), patch("loupe_core.formats.inspect_manifest.inspect_rows", side_effect=self.rows):
                self.write(*refs)
                with self.assertRaisesRegex(ValueError, error):
                    list(selected_rows(self.manifest, self.archive, self.spec))
