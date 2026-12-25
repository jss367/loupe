import contextlib
import csv
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from loupe_core.formats.dataset_loaders import keep_ids, load_conversations, read_ids

MESSAGES = [{"role": "user", "content": "hello"}, {"role": "assistant", "content": "hi"}]


class IdListTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.dir = Path(self.directory.name)
        self.data = self.dir / "runs.jsonl"
        self.data.write_text("".join(json.dumps({"id": f"r{i}", "label": "benign", "messages": MESSAGES}) + "\n"
                                     for i in range(5)))

    def tearDown(self):
        self.directory.cleanup()

    def write(self, name, text):
        path = self.dir / name
        path.write_text(text)
        return path

    def test_every_file_format_gives_the_same_ids(self):
        expected = ["r1", "r3"]
        for name, text in [("ids.txt", "r1\n\nr3\n"),
                           ("ids.json", '["r1", "r3"]'),
                           ("scores.jsonl", '{"id": "r1", "score": 3}\n{"id": "r3", "score": null}\n'),
                           ("scores.csv", "id,score\nr1,3\nr3,\n"),
                           ("scores.tsv", "id\tscore\nr1\t3\nr3\t\n")]:
            with self.subTest(name=name):
                self.assertEqual(read_ids(self.write(name, text)), expected)

    def test_malformed_lists_are_rejected(self):
        for name, text, message in [("empty.txt", "\n", "lists no IDs"),
                                    ("rows.jsonl", '{"name": "r1"}\n', 'no "id" field'),
                                    ("rows.csv", "name\nr1\n", 'needs an "id" column'),
                                    ("ids.json", '[{"id": "r1"}]', "strings or numbers")]:
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, message):
                read_ids(self.write(name, text))

    def test_plain_line_ids_remain_literal_even_when_they_look_like_json(self):
        expected = ['[task-1]', '["repo","task"]', '{"id":"literal"}', 'null', '1.5']
        source = self.write("literal-runs.jsonl", "".join(
            json.dumps({"id": value, "messages": MESSAGES}) + "\n" for value in expected))
        records, meta = load_conversations(source)
        for name in ["ids.txt", "ids.list", "ids"]:
            with self.subTest(name=name):
                ids = read_ids(self.write(name, "\n".join(expected)))
                self.assertEqual(ids, expected)
                selected, _, missing = keep_ids(records, meta, ids)
                self.assertEqual(list(selected), list(records))
                self.assertEqual(missing, 0)
        self.assertEqual(read_ids(self.write("one.txt", '["repo","task"]')), ['["repo","task"]'])
        self.assertEqual(read_ids(self.write("one.txt", '{"id":"literal"}')), ['{"id":"literal"}'])
        self.assertEqual(read_ids(self.write("ids.json", '["repo","task"]')), ["repo", "task"])
        self.assertEqual(read_ids(self.write("ids.JSON", '["repo","task"]')), ["repo", "task"])
        for name in ["scores.jsonl", "scores.ndjson"]:
            with self.subTest(name=name):
                self.assertEqual(read_ids(self.write(name, '{"id":"[task-1]"}\n')), ["[task-1]"])

    def test_structured_id_files_do_not_fall_back_to_literal_lines(self):
        for text in ['{"id":"r1"}', 'null', '1.5', '"r1"']:
            with self.subTest(text=text), self.assertRaisesRegex(ValueError, "JSON array"):
                read_ids(self.write("ids.json", text))
        for name in ["scores.jsonl", "scores.ndjson"]:
            for text in ['["r1","r2"]', 'null', '1.5', '"r1"']:
                with self.subTest(name=name, text=text), self.assertRaisesRegex(ValueError, "objects"):
                    read_ids(self.write(name, text))
            for text in ['{"id":', '{"id":"r1"}\nbroken']:
                with self.subTest(name=name, text=text), self.assertRaises(json.JSONDecodeError):
                    read_ids(self.write(name, text))

    def test_literal_lines_preserve_identity_whitespace_and_only_skip_empty_lines(self):
        values = ["task", " task ", " leading", "trailing ", "\ttask\t", " ", "\t", '["repo","task"]', "inside\u2028id", "inside\vid", ""]
        source = self.write("whitespace-runs.jsonl", "".join(
            json.dumps({"id": value, "messages": MESSAGES}) + "\n" for value in values))
        records, meta = load_conversations(source)
        wanted = values[1:-1]
        for ending in ["\n", "\r\n", "\r"]:
            path = self.dir / "ids.txt"
            path.write_bytes(("\ufeff" + ending + ending.join(wanted) + ending + ending).encode("utf-8"))
            with self.subTest(ending=repr(ending)):
                ids = read_ids(path)
                self.assertEqual(ids, wanted)
                selected, _, missing = keep_ids(records, meta, ids)
                self.assertEqual([row["summary"]["source_id"] for row in selected.values()], wanted)
                self.assertEqual(missing, 0)
        for text in ["", "\n\n", "\r\n\r\n"]:
            with self.subTest(empty=repr(text)), self.assertRaisesRegex(ValueError, "lists no IDs"):
                read_ids(self.write("empty.txt", text))
        self.assertEqual(read_ids(self.write("spaces.txt", " \n\t\n")), [" ", "\t"])
        # Empty lines are separators, not empty IDs. A record's empty id is no ID either, so the record takes its
        # row number, and a structured list that names an empty ID matches nothing.
        self.assertEqual(list(records)[-1], "all-0010-10")
        with self.assertRaisesRegex(ValueError, "None of the 1 listed IDs are in this dataset"):
            keep_ids(records, meta, read_ids(self.write("empty-id.json", '[""]')))

    def test_structured_parsers_ignore_syntax_whitespace_but_preserve_id_values(self):
        values = [" task ", "\ttask\t", "", "inside\u2028id", "inside\r\nid"]
        self.assertEqual(read_ids(self.write("ids.json", " \r\n" + json.dumps(values) + " \r\n")), values)
        rows = " \t\r\n" + "".join(" \t" + json.dumps({"id": value}, ensure_ascii=False) + " \t\r\n" for value in values)
        self.assertEqual(read_ids(self.write("ids.jsonl", rows)), values)
        with self.assertRaises(json.JSONDecodeError):
            read_ids(self.write("bad.jsonl", '{"id":"r1"}\n\u2028'))
        for name, delimiter in [("ids.csv", ","), ("ids.tsv", "\t")]:
            stream = io.StringIO()
            writer = csv.writer(stream, delimiter=delimiter, lineterminator="\r\n")
            writer.writerow(["id", "score"])
            writer.writerows((value, 1) for value in values)
            with self.subTest(name=name):
                self.assertEqual(read_ids(self.write(name, stream.getvalue())), values)

    def test_finite_numeric_ids_select_the_same_records_in_every_format(self):
        values = [1.5, -2.75, 1e20, 1e-7, 0.0, -0.0, 1e308]
        expected = [str(value) for value in values]
        source = self.write("numeric-runs.jsonl", "".join(
            json.dumps({"id": value, "messages": MESSAGES}) + "\n" for value in values))
        records, meta = load_conversations(source)
        self.assertEqual([record["summary"]["source_id"] for record in records.values()], expected)
        for name, text in [
            ("ids.txt", "\n".join(expected)),
            ("ids.json", json.dumps(values)),
            ("scores.jsonl", "".join(json.dumps({"id": value, "score": 1}) + "\n" for value in values)),
            ("scores.csv", "id,score\n" + "".join(value + ",1\n" for value in expected)),
            ("scores.tsv", "id\tscore\n" + "".join(value + "\t1\n" for value in expected)),
        ]:
            with self.subTest(name=name):
                ids = read_ids(self.write(name, text))
                self.assertEqual(ids, expected)
                selected, selected_meta, missing = keep_ids(records, meta, ids)
                self.assertEqual(list(selected), list(records))
                self.assertEqual(missing, 0)
                self.assertEqual(selected_meta["revision"], meta["revision"])

    def test_json_array_numeric_validation_preserves_existing_scalar_behavior(self):
        # Booleans already stringify like the source loader; null and containers
        # are not accepted array IDs. Strings remain literal, even numeric-looking ones.
        self.assertEqual(read_ids(self.write("scalars.json", '[true, false, 2, "1.5", "NaN", "Infinity"]')),
                         ["True", "False", "2", "1.5", "NaN", "Infinity"])
        for text in ['[NaN]', '[Infinity]', '[-Infinity]', '[1e400]', '[null]', '[[]]', '[{}]', '["valid", null]']:
            with self.subTest(text=text), self.assertRaisesRegex(ValueError, "strings or numbers"):
                read_ids(self.write("invalid.json", text))
        for text in ['[1.5,', '[1.5,,2]']:
            with self.subTest(text=text), self.assertRaises(json.JSONDecodeError):
                read_ids(self.write("broken.json", text))

    def test_keeps_listed_records_and_the_review_revision(self):
        records, meta = load_conversations(self.data)
        kept, selected, missing = keep_ids(records, meta, ["r1", "r3", "absent"])
        self.assertEqual(sorted(r["summary"]["source_id"] for r in kept.values()), ["r1", "r3"])
        self.assertEqual(missing, 1)
        # Same revision, so reviews made on the selection also show on the full collection.
        self.assertEqual(selected["revision"], meta["revision"])
        self.assertIn("2 listed", selected["title"])
        self.assertIn("Showing 2 of 5 records", selected["note"])
        self.assertIn("1 listed IDs are not in the dataset", selected["note"])
        # Loupe's own IDs work too.
        ident = next(iter(records))
        self.assertEqual(list(keep_ids(records, meta, [ident])[0]), [ident])
        with self.assertRaisesRegex(ValueError, "None of the 1 listed IDs"):
            keep_ids(records, meta, ["absent"])

    def test_command_line_errors(self):
        none = self.write("none.txt", "absent\n")
        for args, message in [(["--conversations", str(self.data), "--ids", str(none)], "None of the 1 listed IDs"),
                              (["--eval-results", str(self.data), "--ids", str(none)], "--ids does not apply"),
                              (["--conversations", str(self.data), "--ids", str(self.dir / "missing.txt")], "Cannot read --ids")]:
            with self.subTest(args=args):
                result = subprocess.run([sys.executable, "server.py", *args], capture_output=True, text=True, timeout=10,
                                        cwd=Path(__file__).resolve().parents[1])
                self.assertEqual(result.returncode, 2)
                self.assertIn(message, result.stderr)
                self.assertNotIn("Traceback", result.stderr)

    def test_ids_require_a_startup_dataset_even_when_a_catalog_is_available(self):
        from loupe_core.server import app as server
        ids = self.write("ids.txt", "r1\n")
        empty = self.dir / "empty"
        empty.mkdir()
        catalog = Mock(project="synthetic", path=self.dir / "catalog.yaml", base=self.dir)
        catalog.listing.return_value = {}
        for extra in [[], ["--catalog", str(catalog.path)]]:
            with self.subTest(extra=extra), patch.object(sys, "argv", ["server.py", "--ids", str(ids), *extra]), \
                    patch.object(server, "DEFAULT_DATA", empty), patch.object(server, "default_catalogs", return_value=[]), \
                    patch("loupe_core.datasets.catalog.projects", return_value=[catalog]), patch.object(server, "make_handler") as handler, \
                    patch.object(server, "ThreadingHTTPServer") as http, contextlib.redirect_stderr(io.StringIO()) as error:
                with self.assertRaises(SystemExit) as raised:
                    server.main()
                self.assertEqual(raised.exception.code, 2)
                self.assertIn("--ids requires a dataset at startup", error.getvalue())
                handler.assert_not_called()
                http.assert_not_called()

    def test_empty_startup_without_ids_can_still_open_a_catalog_dataset(self):
        from loupe_core.server import app as server
        empty = self.dir / "empty"
        empty.mkdir()
        catalog = Mock(project="synthetic", path=self.dir / "catalog.yaml", base=self.dir)
        catalog.listing.return_value = {}
        # The server lists what it opens among the recent datasets; this one's list stays in the test's directory.
        recent = patch.dict(os.environ, {"LOUPE_RECENT": str(self.dir / "recent.json")})
        recent.start()
        self.addCleanup(recent.stop)
        with patch.object(sys, "argv", ["server.py", "--catalog", str(catalog.path)]), \
                patch.object(server, "DEFAULT_DATA", empty), patch("loupe_core.datasets.catalog.projects", return_value=[catalog]), \
                patch.object(server, "ThreadingHTTPServer") as http, contextlib.redirect_stdout(io.StringIO()):
            server.main()
        # Invoke the real catalog handler in memory; no listener or browser exists.
        handler = http.call_args.args[1]
        request = object.__new__(handler)
        body = b'{"name":"synthetic"}'
        request.headers = {"Content-Length": str(len(body))}
        request.rfile = io.BytesIO(body)
        request.detail = {}
        request.send = Mock()
        records, meta = load_conversations(self.data)
        with patch("loupe_core.datasets.opening.open_entry", return_value=(records, meta)), contextlib.redirect_stdout(io.StringIO()):
            request.catalog_post("open")
        self.assertEqual(request.send.call_args.args[0]["total"], 5)
        request.path = "/api/records"
        request.local_request = lambda: True
        request.do_GET()
        self.assertEqual([r["source_id"] for r in request.send.call_args.args[0]["records"]], [f"r{i}" for i in range(5)])


if __name__ == "__main__":
    unittest.main()
