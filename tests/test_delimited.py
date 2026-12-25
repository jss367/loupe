"""Delimited imports, mapping identity, and cross-entry-point parity; no network."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from loupe_core.datasets.catalog import clean_entry
from loupe_core.datasets.opening import open_entry, open_files
from loupe_core.datasets.counting import counted, identity, measure
from loupe_core.formats.dataset_loaders import hf_rows, load_conversations, load_hf, open_uploaded
from loupe_core.formats.delimited import preview, validate_columns


class DelimitedTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def write(self, name, text):
        path = self.root / name
        path.write_text(text, encoding="utf-8")
        return path

    def test_csv_bom_quotes_newlines_and_faithful_strings(self):
        path = self.write("train.CSV", '\ufeffid,prompt,response,label\n001,"Hello, friend","Line one\nLine ""two""",0\n002,Question,Answer,\n')
        records, meta = open_files([path])
        self.assertEqual((records, meta), load_conversations(path))
        self.assertEqual((records, meta), open_uploaded([(path.name, path.read_bytes())]))
        first, second = records.values()
        self.assertEqual(first["summary"]["source_id"], "001")
        self.assertEqual(first["summary"]["label"], "0")
        self.assertIsNone(second["summary"]["label"])
        self.assertEqual(first["trajectory"]["messages"][1]["content"], 'Line one\nLine "two"')
        self.assertEqual(first["trajectory"]["table_row"]["id"], "001")

    def test_mapping_overrides_inference_and_is_part_of_identity(self):
        path = self.write("rows.tsv", 'question\tanswer\tother\tlabel\tid\nQuestion\tAnswer\tAlternative\tgood\t001\n')
        records, automatic = open_files([path])
        selected = {"prompt": "question", "response": "answer", "label": "label", "id": "id"}
        self.assertEqual((records, automatic), open_files([path], columns={"*": selected}))
        self.assertEqual((records, automatic), open_uploaded([(path.name, path.read_bytes())], {path.name: selected}))
        different, changed = open_files([path], columns={"*": {"prompt": "question", "response": "other"}})
        record = next(iter(different.values()))
        self.assertIsNone(record["summary"]["label"])
        self.assertEqual(record["summary"]["source_id"], "0")
        self.assertEqual(record["trajectory"]["messages"][1]["content"], "Alternative")
        self.assertNotEqual(automatic["revision"], changed["revision"])

    def test_mixed_files_have_independent_mappings(self):
        a = self.write("a.csv", 'Task,Reply\nFirst question,First answer\n')
        b = self.write("b.tsv", 'Query\tOutput\nSecond question\tSecond answer\n')
        native = self.write("c.json", json.dumps([{"messages": [{"role": "user", "content": "Native"}]}]))
        columns = {a.name: {"prompt": "Task", "response": "Reply"}, b.name: {"prompt": "Query", "response": "Output"}}
        records, meta = open_files([a, b, native], columns=columns)
        self.assertEqual((records, meta), open_uploaded([(p.name, p.read_bytes()) for p in (a, b, native)], columns))
        self.assertEqual(len(records), 3)
        self.assertEqual([r["summary"]["title"] for r in records.values()], ["First question", "Second question", "Native"])

    def test_transcript_column_is_suggested_as_the_prompt(self):
        path = self.write("rendered.csv", 'id,dataset,label,transcript\nx,d,0,"User: Tidy the changelog.\nAssistant: Done."\n')
        self.assertEqual(preview(path)["columns"], {"prompt": "transcript", "response": None, "label": "label", "id": "id"})
        records, _ = open_files([path])
        record, = records.values()
        self.assertEqual([(m["role"], m["content"]) for m in record["trajectory"]["messages"]],
                         [("user", "User: Tidy the changelog.\nAssistant: Done.")])
        self.assertEqual((record["summary"]["source_id"], record["summary"]["label"]), ("x", "0"))
        self.assertEqual(record["trajectory"]["table_row"]["dataset"], "d")
        # A prompt column is still suggested when the table also has a transcript.
        path = self.write("both.csv", "prompt,transcript,response\nRate this.,User: hi,2\n")
        self.assertEqual(preview(path)["columns"]["prompt"], "prompt")

    def test_preview_is_bounded_and_does_not_trim_imported_content(self):
        path = self.write("rows.csv", 'prompt,response\nQuestion,' + 'x' * 200000 + '\n' + 'Next,Answer\n' * 4)
        shown = preview(path)
        self.assertEqual(len(shown["sample"]), 3)
        self.assertEqual(len(shown["sample"][0]["response"]), 500)
        self.assertEqual(len(next(hf_rows(path))["messages"][1]["content"]), 200000)

    def test_invalid_inputs_fail_clearly(self):
        for text, error in [('prompt,prompt\na,b\n', 'unique'), (',response\na,b\n', 'nonempty'),
                            ('prompt,response\na,b,c\n', 'Expected 2'), ('prompt,response\na\n', 'Expected 2'),
                            ('prompt,response\n"unclosed,b\n', 'unexpected end'), ('prompt,response\n', 'no data rows'),
                            ('prompt,response\n,\n', 'empty'), ('x,y\na,b\n', 'Choose at least')]:
            with self.subTest(text=text), self.assertRaisesRegex(ValueError, error):
                open_files([self.write("bad.csv", text)])
        for mapping in [[], {"wrong": "x"}, {"prompt": 0}, {"prompt": "missing"},
                        {"prompt": "question", "response": "question"}, {}]:
            with self.subTest(mapping=mapping), self.assertRaises(ValueError):
                validate_columns(mapping, ["question"])
        path = self.root / "bad.csv"
        path.write_bytes(b'prompt,response\na,\xff\n')
        with self.assertRaisesRegex(ValueError, 'bad.csv'):
            open_files([path])

    def test_catalog_mapping_is_preserved_and_invalidates_counts(self):
        path = self.write("table.csv", 'Task,Reply,Alternate\nQuestion,Answer,Another answer\n')
        entry = clean_entry({"name": "Custom table", "location": str(path), "revision": "saved",
                             "columns": {"prompt": "Task", "response": "Reply"}})
        records, meta = open_entry(entry, self.root, self.root)
        self.assertEqual(records, open_files([path], columns={"*": entry["columns"]})[0])
        stats = {"revision": "saved", "columns": entry["columns"], **measure(records)}
        entry["stats"] = stats
        self.assertTrue(counted(entry))
        changed = {**entry, "columns": {**entry["columns"], "response": "Alternate"}}
        self.assertFalse(counted(changed))
        self.assertNotEqual(identity(entry), identity(changed))
        self.assertNotEqual(meta["revision"], open_entry(changed, self.root, self.root)[1]["revision"])

    def test_hub_csv_discovery_and_streaming_limit(self):
        path = self.write("train.csv", 'Task,Reply\nQuestion,Answer\ninvalid\n')
        with patch("loupe_core.formats.hf.Hub") as cls:
            hub = cls.return_value
            hub.revision.return_value = ('a' * 40, [{"rfilename": "train.csv"}, {"rfilename": "validation.tsv"}])
            hub.download.return_value = path
            records, _ = load_hf('owner/table', self.root, limit=1, columns={"*": {"prompt": "Task", "response": "Reply"}})
            self.assertEqual(len(records), 1)
            self.assertEqual(hub.download.call_count, 1)

    def test_export_cli_accepts_mapping(self):
        path = self.write("table.csv", 'Key,Task,Reply\n001,Question,Answer\n')
        args = [sys.executable, 'export_trajectory.py', '--conversations', str(path), '--columns',
                json.dumps({"id": "Key", "prompt": "Task", "response": "Reply"})]
        listing = subprocess.run([*args, '--list'], capture_output=True, text=True, check=True)
        self.assertEqual(json.loads(listing.stdout)[0]["source_id"], '001')
        output = self.root / 'export.html'
        subprocess.run([*args, '--id', '001', '--output', str(output)], capture_output=True, text=True, check=True)
        self.assertIn('Answer', output.read_text())
