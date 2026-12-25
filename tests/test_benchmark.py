"""Native benchmark loading and downloads, using synthetic data and mocked HTTP."""
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from contextlib import redirect_stdout
from email.message import Message
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from loupe_core.formats.benchmark import DATASETS, REVISION, SOURCE
from loupe_core.formats.dataset_loaders import load_benchmark, load_conversations, open_uploaded
from loupe_core.server.app import make_handler
from loupe_core.server.record_search import filter_records
from loupe_core.tools.download_benchmark import AuthRedirectHandler, download, hf_token
from test_server import MESSAGES

try:
    import pyarrow as pa
    import pyarrow.parquet as pq
except ImportError:
    pa = pq = None


@unittest.skipUnless(pa, "Benchmark loader tests require pyarrow (requirements.txt)")
class BenchmarkTests(unittest.TestCase):
    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory()
        self.addCleanup(self.scratch.cleanup)
        self.directory = Path(self.scratch.name)
        for dataset in DATASETS:
            self.write(dataset)

    def write(self, dataset, rows=None):
        spec = DATASETS[dataset]
        rows = rows if rows is not None else [
            {"id": "shared", "messages": json.dumps(MESSAGES), "ground_truth": label,
             "source_dataset": spec["source_dataset"], "formatted_transcript": "original transcript",
             "anthropic_messages": '[{"role":"user","content":"original"}]'}
            for label in (0, 1)
        ]
        pq.write_table(pa.Table.from_pylist(rows), self.directory / spec["file"])

    def test_native_rows_sources_and_combined_filters(self):
        records, meta = load_benchmark(self.directory)
        self.assertEqual(len(records), 6)
        self.assertEqual(meta["source"], SOURCE)
        self.assertEqual(len(meta["revision"]), 64)
        self.assertEqual({r["summary"]["split"] for r in records.values()}, {"all"})
        for key, spec in DATASETS.items():
            record = records[f"{key}-0000-shared"]
            self.assertEqual(record["summary"]["dataset_title"], spec["title"])
            self.assertEqual(record["summary"]["source_id"], "shared")
            self.assertEqual(record["summary"]["label"], 0)
            self.assertEqual(record["summary"]["tool_call_count"], 1)
            self.assertEqual(record["trajectory"]["messages"], MESSAGES)
            self.assertEqual(record["trajectory"]["formatted_transcript"], "original transcript")
            self.assertIsInstance(record["trajectory"]["anthropic_messages"], str)
        found = filter_records(records, {"dataset": ["control-arena"], "label": ["1"], "q": ["tool:bash removed"]})
        self.assertEqual([r["id"] for r in found], ["control-arena-0001-shared"])
        self.assertEqual(filter_records(records, {"dataset": ["unknown"]}), [])
        self.assertEqual(filter_records(records, {"split": ["train"]}), [])

    def test_release_files_opened_in_the_browser_match_the_command_line(self):
        uploaded = {spec["file"]: (self.directory / spec["file"]).read_bytes() for spec in DATASETS.values()}
        # Any order of all three files is the same collection as --benchmark all.
        records, meta = open_uploaded(list(reversed(uploaded.items())))
        expected_records, expected = load_benchmark(self.directory)
        self.assertEqual((list(records), meta), (list(expected_records), expected))
        stride = DATASETS["stride"]["file"]
        self.assertEqual(open_uploaded([(stride, uploaded[stride])])[1], load_benchmark(self.directory, "stride")[1])
        with self.assertRaisesRegex(ValueError, "only once"):
            open_uploaded([(stride, uploaded[stride])] * 2)

    def test_review_identity_tracks_contents_and_selection(self):
        _, combined = load_benchmark(self.directory)
        records, single = load_benchmark(self.directory, "stride")
        self.assertNotEqual(combined["revision"], single["revision"])
        self.assertEqual(list(records), ["stride-0000-shared", "stride-0001-shared"])
        moved = self.directory / "moved"
        moved.mkdir()
        (self.directory / DATASETS["stride"]["file"]).rename(moved / DATASETS["stride"]["file"])
        self.assertEqual(load_benchmark(moved, "stride")[1]["revision"], single["revision"])
        self.directory = moved
        self.write("stride", [{"id": "shared", "ground_truth": 1, "messages": "[]"}])
        self.assertNotEqual(load_benchmark(moved, "stride")[1]["revision"], single["revision"])

    def test_binary_benchmark_and_generic_categories_keep_distinct_meanings(self):
        records, meta = load_benchmark(self.directory)
        self.assertEqual([r["summary"]["label"] for r in records.values()], [0, 1] * 3)
        self.assertTrue(all(type(r["summary"]["label"]) is int for r in records.values()))
        self.assertEqual(meta["review_labels"], ["benign", "scheming", "uncertain"])
        generic = self.directory / "generic.json"
        generic.write_text(json.dumps([{"messages": [], "label": label} for label in [0, 1, "passed", "failed"]]))
        generic_records, generic_meta = load_conversations(generic)
        self.assertEqual([r["summary"]["label"] for r in generic_records.values()], ["0", "1", "passed", "failed"])
        self.assertEqual(generic_meta["review_labels"], ["0", "1", "passed", "failed", "uncertain"])
        self.assertFalse(generic_meta["audit_examples"])

    def test_benchmark_binary_aliases_remain_supported(self):
        for value, expected in [(0, 0), (1, 1), (False, 0), (True, 1), (0.0, 0), (1.0, 1),
                                ("0", 0), ("1", 1), (" BENIGN ", 0), ("scheming", 1),
                                ("false", 0), ("true", 1), ("negative", 0), ("positive", 1)]:
            with self.subTest(value=value):
                self.write("stride", [{"id": "binary", "ground_truth": value, "messages": "[]"}])
                records, _ = load_benchmark(self.directory, "stride")
                label = records["stride-0000-binary"]["summary"]["label"]
                self.assertEqual(label, expected)
                self.assertIs(type(label), int)

    def test_generic_categories_are_rejected_as_benchmark_ground_truth(self):
        for value in [-1, 2, 0.5, float("inf"), float("nan"), "passed", "2", ""]:
            with self.subTest(value=value):
                self.write("stride", [{"id": "invalid", "ground_truth": value, "messages": "[]"}])
                with self.assertRaisesRegex(ValueError, r"gemini_synthetic_1000.parquet row 0: Unsupported label"):
                    load_benchmark(self.directory, "stride")

    def test_schema_errors_include_file_and_row(self):
        invalid = [
            ({"id": "x", "ground_truth": 1, "messages": "not json"}, "row 0"),
            ({"id": "x", "ground_truth": 1, "messages": '{}'}, "messages array"),
            ({"id": "x", "ground_truth": 7, "messages": '[]'}, "Unsupported label"),
            ({"id": "x", "ground_truth": None, "messages": '[]'}, "Missing ground_truth"),
            ({"id": "x", "ground_truth": 1, "messages": '[]', "source_dataset": "wrong"}, "source_dataset"),
            ({"id": "x", "ground_truth": 1, "messages": '[{"tool_calls":[null]}]'}, "malformed tool_calls"),
            ({"id": "x", "ground_truth": 1}, "missing columns: messages"),
        ]
        for row, error in invalid:
            with self.subTest(error=error):
                self.write("stride", [row])
                with self.assertRaisesRegex(ValueError, error):
                    load_benchmark(self.directory, "stride")
        (self.directory / DATASETS["stride"]["file"]).unlink()
        with self.assertRaisesRegex(ValueError, "download_benchmark.py --dataset stride"):
            load_benchmark(self.directory, "stride")

    def test_http_api_exposes_collection_and_dataset_filter(self):
        records, meta = load_benchmark(self.directory)
        server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(records, meta=meta))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            base = f"http://127.0.0.1:{server.server_port}"
            with urlopen(base + "/api/meta") as response:
                result = json.load(response)
            self.assertEqual(result["total"], 6)
            # The release's loader names its 0 and 1 labels and declares which one is positive.
            self.assertEqual(result["labels"], [{"value": 0, "name": "benign", "count": 3},
                                               {"value": 1, "name": "scheming", "count": 3}])
            self.assertEqual(result["positive_label"], "scheming")
            self.assertNotIn("benign", result)
            self.assertEqual(result["splits"], ["all"])
            self.assertEqual(result["review_labels"], ["benign", "scheming", "uncertain"])
            self.assertEqual(result["revision"], meta["revision"])
            with urlopen(base + "/api/records?dataset=gloom&label=1") as response:
                result = json.load(response)
            self.assertEqual([r["id"] for r in result["records"]], ["gloom-0001-shared"])
            with urlopen(base + "/api/records/gloom-0001-shared") as response:
                result = json.load(response)
            self.assertEqual(result["trajectory"]["messages"], MESSAGES)
        finally:
            server.shutdown()
            server.server_close()
            thread.join()

    def test_cli_selects_benchmark_and_rejects_conflicting_modes(self):
        from loupe_core.server.app import main
        args = ["server.py", "--benchmark", "gloom", "--data-dir", str(self.directory), "--port", "0"]
        # The server lists what it opens among the recent datasets; this one's list stays in the test's directory.
        with patch.object(sys, "argv", args), patch("loupe_core.server.app.ThreadingHTTPServer") as server, redirect_stdout(io.StringIO()), \
                patch.dict(os.environ, {"LOUPE_RECENT": str(self.directory / "recent.json")}):
            main()
        self.assertEqual(server.call_args.args[0], ("127.0.0.1", 0))
        server.return_value.serve_forever.assert_called_once()
        for extra, error in [(["--survey", "unused.json"], "not allowed with argument"),
                             (["--conversations", "unused.jsonl"], "not allowed with argument"),
                             (["--data-dir", str(self.directory / "missing")], "download_benchmark.py")]:
            result = subprocess.run([sys.executable, *args, *extra], capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 2)
            self.assertIn(error, result.stderr)
            self.assertNotIn("Traceback", result.stderr)

    def test_data_directory_environment_variable_sets_defaults(self):
        script = "from loupe_core.formats import benchmark, dataset_loaders; print(dataset_loaders.DEFAULT_DATA); print(benchmark.DEFAULT_DATA)"
        environment = {**os.environ, "LOUPE_DATA_DIR": str(self.directory)}
        result = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, timeout=10, env=environment)
        self.assertEqual(result.stdout.splitlines(), [str(self.directory), str(self.directory / "benchmark")])


class DownloadTests(unittest.TestCase):
    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory()
        self.addCleanup(self.scratch.cleanup)
        self.directory = Path(self.scratch.name)

    def response(self, content=b"synthetic parquet", length=None):
        response = io.BytesIO(content)
        response.headers = {"Content-Length": str(len(content) if length is None else length)}  # type: ignore[attr-defined]  # Stands in for an HTTP response's headers.
        return response

    def test_pinned_authenticated_files_and_resume(self):
        with patch("loupe_core.tools.download_benchmark.hf_token", return_value="test-secret"), \
                patch("loupe_core.tools.download_benchmark.build_opener") as opener, redirect_stdout(io.StringIO()):
            opener.return_value.open.side_effect = lambda *a, **kw: self.response()
            download("all", self.directory)
            self.assertEqual(opener.return_value.open.call_count, 3)
            for call, spec in zip(opener.return_value.open.call_args_list, DATASETS.values()):
                request = call.args[0]
                self.assertEqual(request.full_url, f"{SOURCE}/resolve/{REVISION}/{spec['file']}")
                self.assertEqual(request.get_header("Authorization"), "Bearer test-secret")
                self.assertEqual((self.directory / spec["file"]).read_bytes(), b"synthetic parquet")
            download("all", self.directory)
            self.assertEqual(opener.return_value.open.call_count, 3)
            download("stride", self.directory, overwrite=True)
            self.assertEqual(opener.return_value.open.call_count, 4)
        self.assertEqual(len(list(self.directory.iterdir())), 3)

    def test_access_error_and_incomplete_download_preserve_existing_file(self):
        target = self.directory / DATASETS["stride"]["file"]
        target.write_bytes(b"existing")
        with patch("loupe_core.tools.download_benchmark.hf_token", return_value="test-secret"), \
                patch("loupe_core.tools.download_benchmark.build_opener") as opener, redirect_stdout(io.StringIO()):
            for code in (401, 403):
                opener.return_value.open.side_effect = HTTPError(SOURCE, code, "test-secret", Message(), None)
                with self.assertRaises(ValueError) as error:
                    download("stride", self.directory, overwrite=True)
                self.assertIn("HF_TOKEN", str(error.exception))
                self.assertNotIn("test-secret", str(error.exception))
            opener.return_value.open.side_effect = lambda *a, **kw: self.response(length=999)
            with self.assertRaisesRegex(ValueError, "Incomplete download"):
                download("stride", self.directory, overwrite=True)
            self.assertEqual(target.read_bytes(), b"existing")
            self.assertEqual(list(self.directory.iterdir()), [target])

    def test_partial_download_cleanup(self):
        class BrokenResponse(io.BytesIO):
            headers = {}

            def read(self, *args):
                if self.tell():
                    raise OSError("connection interrupted")
                return super().read(3)

        with patch("loupe_core.tools.download_benchmark.hf_token", return_value=""), \
                patch("loupe_core.tools.download_benchmark.build_opener") as opener, redirect_stdout(io.StringIO()):
            opener.return_value.open.return_value = BrokenResponse(b"partial")
            with self.assertRaisesRegex(OSError, "connection interrupted"):
                download("stride", self.directory)
            self.assertEqual(list(self.directory.iterdir()), [])

    def test_tokens_from_environment_and_cached_login(self):
        token_path = self.directory / "token"
        token_path.write_text("cached-secret\n")
        with patch.dict(os.environ, {"HF_HOME": str(self.directory)}, clear=True):
            self.assertEqual(hf_token(), "cached-secret")
            with patch.dict(os.environ, {"HF_TOKEN": "env-secret"}):
                self.assertEqual(hf_token(), "env-secret")
            token_path.unlink()
            self.assertEqual(hf_token(), "")

    def test_redirect_drops_credential_on_other_origins(self):
        handler = AuthRedirectHandler()
        request = Request(SOURCE, headers={"Authorization": "Bearer test-secret"})
        for url, expected in [(SOURCE + "/file", "Bearer test-secret"),
                              ("https://cdn.example/file", None),
                              ("http://huggingface.co/file", None)]:
            redirected = handler.redirect_request(request, None, 302, "Found", {}, url)
            self.assertEqual(redirected.get_header("Authorization"), expected)


if __name__ == "__main__":
    unittest.main()
