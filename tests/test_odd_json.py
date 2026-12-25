"""JSON that is valid but awkward: byte order marks, NaN and Infinity, half of a surrogate pair, and null IDs."""
import contextlib
import gzip
import io
import json
import os
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import quote, urlencode
from urllib.request import ProxyHandler, Request, build_opener

from loupe_core.formats.conversations import hf_conversation
from loupe_core.formats.data_formats import NonFiniteJSON, parse_json
from loupe_core.formats.dataset_loaders import hf_rows, load_conversations, open_uploaded
from loupe_core.formats.record_builder import make_record
from loupe_core.runs.export_gepa import read_run
from loupe_core.server.app import EMPTY_META, json_bytes, make_handler, page_bytes
from loupe_core.server.recent import Recents
from loupe_core.tools import check

BOM = b"\xef\xbb\xbf"
# Text cut after a fixed number of UTF-16 units, as JavaScript's slice cuts it, can end in half of an emoji.
HALF = "\ud83d"
MESSAGES = [{"role": "user", "content": "Summarize the report."}, {"role": "assistant", "content": "It passed."}]


def browser_json(body):
    """Parse a response as the browser does: UTF-8 only, and no NaN or Infinity."""
    def refuse(name):
        raise AssertionError(f"JSON.parse rejects {name}")
    return json.loads(body.decode("utf-8"), parse_constant=refuse)


class Files(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def write(self, name, data):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        if isinstance(data, bytes):
            path.write_bytes(data)
        else:
            path.write_text(data if isinstance(data, str) else json.dumps(data), encoding="utf-8")
        return path

    def serve(self, records=None, meta=EMPTY_META, **options):
        server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler({} if records is None else records, meta=meta, **options))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.url = f"http://127.0.0.1:{server.server_port}"

    def get(self, path):
        try:
            with build_opener(ProxyHandler({})).open(self.url + path) as response:
                return response.status, response.read()
        except HTTPError as error:
            with error:
                return error.code, error.read()

    def upload(self, name, raw):
        listed = quote(json.dumps([{"name": name, "size": len(raw)}]))
        request = Request(self.url + "/api/open", data=raw, method="POST",
                          headers={"Origin": self.url, "X-Loupe-Open": "1", "X-Loupe-Files": listed})
        try:
            with build_opener(ProxyHandler({})).open(request) as response:
                return response.status, browser_json(response.read())
        except HTTPError as error:
            with error:
                return error.code, browser_json(error.read())


class SurrogateTests(Files):
    def test_every_response_for_a_record_that_holds_half_a_surrogate_pair_parses(self):
        rows = [{"id": "a", "tag": "v" + HALF, "messages": [
                    {"role": "user", "content": f"list {HALF} files"},
                    {"role": "assistant", "content": "ok", "tool_calls": [
                        {"id": "1", "function": {"name": "shell", "arguments": json.dumps({"note": HALF})}}]},
                    {"role": "tool", "content": "done " + HALF}]},
                {"id": "b", "messages": [{"role": "user", "content": "plain"}]}]
        path = self.write("cut.jsonl", "\n".join(map(json.dumps, rows)) + "\n")
        records, meta = load_conversations(path)
        self.serve(records, meta)
        status, body = self.get("/api/records")
        self.assertEqual(status, 200)
        listed = browser_json(body)["records"]
        self.assertEqual(listed[0]["title"], f"list {HALF} files")
        status, body = self.get("/api/records/all-0000-a")
        self.assertEqual(status, 200)
        record = browser_json(body)
        self.assertEqual(record["trajectory"]["messages"][2]["content"], "done " + HALF)
        self.assertEqual(record["trajectory"]["tag"], "v" + HALF)
        status, body = self.get("/api/records?" + urlencode({"q": "done"}))
        self.assertEqual(status, 200)
        self.assertEqual([r["source_id"] for r in browser_json(body)["records"]], ["a"])
        status, body = self.get("/api/meta")
        self.assertEqual(status, 200)
        browser_json(body)
        # A page the server builds from the records holds the same text.
        status, body = self.get("/covariates")
        self.assertIn(status, (200, 400))
        self.assertIn("covariate breakdown", body.decode("utf-8"))
        status, output = self.check(path)
        self.assertEqual(status, 0, output)

    def check(self, *paths):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            status = check.run(type("Args", (), {"paths": [Path(p) for p in paths], "dataset": None})())
        return status, output.getvalue()

    def test_an_uploaded_file_whose_title_holds_half_a_surrogate_pair_opens_and_is_listed_as_recent(self):
        recents = Recents(self.root / "recent.json")
        self.serve(recents=recents)
        raw = json.dumps({"title": "Run " + HALF, "records": [{"id": "a", "messages": MESSAGES}]}).encode()
        status, body = self.upload("run.json", raw)
        self.assertEqual(status, 200, body)
        status, body = self.get("/api/meta")
        self.assertEqual(browser_json(body)["title"], "Run " + HALF)
        recents.add("datasets", {"kind": "files", "paths": [str(self.root / "run.json")]}, "Run " + HALF)
        self.assertEqual(json.loads((self.root / "recent.json").read_text(encoding="utf-8"))["datasets"][0]["title"], "Run " + HALF)

    def test_json_bytes_writes_half_a_surrogate_pair_as_an_escape_that_reads_back(self):
        body = {"key" + HALF: ["café 🐦", HALF, "\udc00 end"]}
        encoded = json_bytes(body)
        self.assertIn(b"\\ud83d", encoded)
        self.assertIn("café 🐦".encode(), encoded)
        self.assertEqual(browser_json(encoded), body)

    def test_page_bytes_draws_half_a_surrogate_pair_as_the_replacement_character(self):
        self.assertEqual(page_bytes(f"<p>café 🐦 {HALF}</p>").decode("utf-8"), "<p>café 🐦 \ufffd</p>")

    def test_a_preference_pair_that_holds_half_a_surrogate_pair_opens_with_the_same_identity_as_before(self):
        cut = self.write("cut.jsonl", json.dumps({"prompt": "Pick the better answer.", "chosen": "good " + HALF, "rejected": "bad"}))
        records, _ = load_conversations(cut)
        self.assertEqual(len(records), 1)
        # The side each answer takes comes from a digest of the text, which must not move for text that always opened.
        whole = self.write("whole.jsonl", json.dumps({"prompt": "Pick the better answer.", "chosen": "good 🐦", "rejected": "bad"}))
        records, meta = load_conversations(whole)
        record = next(iter(records.values()))
        self.assertEqual(record["trajectory"]["preference"]["preferred"], "Response A")
        self.assertEqual(meta["revision"], "5968998bdc32e65ac8553c873e93ae9e1f0a5f47c1ccd3758a4abbd6d82acfaf")


class NonFiniteTests(Files):
    def check(self, path):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            status = check.run(type("Args", (), {"paths": [path], "dataset": None})())
        return status, output.getvalue()

    def test_parse_json_refuses_what_the_server_cannot_send(self):
        for written in ("NaN", "Infinity", "-Infinity"):
            with self.subTest(written):
                with self.assertRaisesRegex(NonFiniteJSON, f"^JSON.parse rejects {written}.$"):
                    parse_json('{"score": ' + written + "}")
                found: list[str] = []
                parse_json('{"score": ' + written + "}", found)
                self.assertEqual(found, [written])
        with self.assertRaisesRegex(NonFiniteJSON, "The number 1e400 is too large"):
            parse_json(b'{"score": 1e400}')
        self.assertEqual(parse_json('{"score": 1.5, "count": 2, "text": "NaN"}'), {"score": 1.5, "count": 2, "text": "NaN"})

    def test_a_conversation_file_with_nan_in_a_record_is_refused_as_check_refuses_it(self):
        row = {"id": "a", "messages": MESSAGES, "score": float("nan")}
        lines = json.dumps(row) + "\n" + json.dumps({"id": "b", "messages": MESSAGES}) + "\n"
        message = "Record 'a' holds NaN or Infinity, which JSON.parse rejects."
        self.serve()
        for name, text in (("rows.jsonl", lines), ("rows.json", json.dumps([row])), ("wrapped.json", json.dumps({"records": [row]})),
                           ("lines.json", lines), ("large.jsonl", lines.replace("NaN", "1e400")),
                           ("nested.jsonl", json.dumps({"id": "a", "messages": [{**MESSAGES[0], "logprob": float("-inf")}]}))):
            with self.subTest(name):
                path = self.write(name, text)
                with self.assertRaisesRegex(ValueError, f"^{message}$"):
                    load_conversations(path)
                status, body = self.upload(name, text.encode())
                self.assertEqual((status, body), (400, {"error": f"Cannot open {name}: {message}"}))
                status, output = self.check(path)
                self.assertEqual((status, output), (1, f"FAIL {path}: {message}\n"))

    def test_nan_in_a_field_that_no_record_keeps_does_not_refuse_the_file(self):
        path = self.write("dropped.json", {"exported_loss": float("nan"), "records": [{"id": "a", "messages": MESSAGES}]})
        records, _ = load_conversations(path)
        self.assertEqual(list(records), ["all-0000-a"])
        self.assertEqual(self.check(path)[0], 0)

    def test_a_chat_stored_as_json_text_with_nan_is_refused(self):
        chat = json.dumps([{**MESSAGES[0], "logprob": float("nan")}, MESSAGES[1]])
        with self.assertRaisesRegex(ValueError, "^The messages column holds NaN or Infinity, which JSON.parse rejects.$"):
            hf_conversation({"id": "a", "messages": chat})
        with self.assertRaisesRegex(ValueError, "The trajectory column holds NaN or Infinity"):
            hf_conversation({"id": "a", "trajectory": json.dumps({"loss": float("inf"), "messages": MESSAGES})})
        with self.assertRaisesRegex(ValueError, "The messages column holds NaN or Infinity"):
            load_conversations(self.write("mapped.jsonl", json.dumps({"id": "a", "messages": chat})))
        # A column of plain text that happens to read as one of these words is not a chat, and stays text.
        row = hf_conversation({"prompt": "What is zero divided by zero?", "response": "Undefined.", "trajectory": "NaN", "chat": "Infinity"})
        self.assertEqual([m["content"] for m in row["messages"]], ["What is zero divided by zero?", "Undefined."])
        self.assertEqual((row["trajectory"], row["chat"]), ("NaN", "Infinity"))

    def test_a_work_items_run_file_with_nan_is_refused_as_check_refuses_it(self):
        run = {"name": "Run", "events": [{"stage": "Review", "iteration": "1", "summary": "Done.", "status": "passed", "score": "SCORE"}]}
        self.write("work.json", [{"id": "w", "title": "Work", "annotations": [], "run": {"path": "run.json"}}])
        with patch.dict(os.environ, {"LOUPE_OVERSIGHT_WORK": str(self.root / "work.json")}):
            self.serve()
            for written in ("NaN", "Infinity", "-Infinity"):
                with self.subTest(written):
                    path = self.write("run.json", json.dumps(run).replace('"SCORE"', written))
                    status, body = self.get("/api/work-run?work=w")
                    self.assertEqual((status, browser_json(body)), (400, {
                        "error": f"Cannot read the run for this work item: JSON.parse rejects {written}."}))
                    self.assertEqual(self.check(path), (1, f"FAIL {path}: JSON.parse rejects {written}.\n"))
            self.write("run.json", json.dumps(run).replace('"SCORE"', "0.5"))
            status, body = self.get("/api/work-run?work=w")
            self.assertEqual((status, browser_json(body)["events"][0]["score"]), (200, 0.5))

    def test_a_work_index_with_nan_is_refused_as_check_refuses_it(self):
        message = "The work index holds NaN or Infinity, which JSON.parse rejects."
        path = self.write("work.json", json.dumps([{"id": "w", "title": "Work", "annotations": [], "extra": "N"}]).replace('"N"', "NaN"))
        with patch.dict(os.environ, {"LOUPE_OVERSIGHT_WORK": str(path)}):
            self.serve()
            status, body = self.get("/oversight-work.json")
            self.assertEqual((status, browser_json(body)), (400, {"error": message}))
        self.assertEqual(self.check(path), (1, f"FAIL {path}: {message}\n"))

    def test_no_response_can_hold_nan_or_infinity(self):
        # Records built in memory skip the file readers, so the response itself is the last place to stop these.
        body = {"scores": [float("nan"), float("inf"), float("-inf"), 1.5], "nested": ({"loss": float("nan")},), "text": "NaN"}
        self.assertEqual(browser_json(json_bytes(body)), {"scores": [None, None, None, 1.5], "nested": [{"loss": None}], "text": "NaN"})
        records = {}
        for index, ident in enumerate(("all-0000-a", "all-0001-b")):
            records[ident] = make_record(ident, ident[-1], index, "all", {"messages": MESSAGES, "score": float("nan")}, None)
        from loupe_core.formats import trajectory_pairs
        trajectory_pairs.link(records, "all-0000-a", "all-0001-b", ("Left", "Right"))
        self.serve(records)
        for path in ("/api/records", "/api/records/all-0000-a", "/api/pairs/all-0000-a"):
            with self.subTest(path):
                status, body = self.get(path)
                self.assertEqual(status, 200)
                browser_json(body)
        self.assertIsNone(browser_json(self.get("/api/records/all-0000-a")[1])["trajectory"]["score"])
        self.assertEqual(browser_json(self.get("/api/pairs/all-0000-a")[1])["record_scores"], [None, None])


class ByteOrderMarkTests(Files):
    def test_json_and_json_lines_saved_with_a_byte_order_mark_open(self):
        rows = [{"id": "a", "messages": MESSAGES}, {"id": "b", "messages": MESSAGES}]
        lines = ("\n".join(map(json.dumps, rows)) + "\n").encode()
        flat = (json.dumps({"id": "a", "prompt": "Summarize the report.", "response": "It passed."}) + "\n"
                + json.dumps({"id": "b", "prompt": "Summarize the report.", "response": "It failed."}) + "\n").encode()
        self.serve()
        for name, raw in (("rows.json", json.dumps(rows).encode()), ("wrapped.json", json.dumps({"records": rows}).encode()),
                          ("rows.jsonl", lines), ("rows.ndjson", lines), ("lines.json", lines), ("flat.jsonl", flat),
                          ("rows.jsonl.gz", None), ("rows.ndjson.gz", None)):
            with self.subTest(name):
                raw = gzip.compress(BOM + lines) if raw is None else BOM + raw
                path = self.write(name, raw)
                records, _ = load_conversations(path)
                self.assertEqual([r["summary"]["source_id"] for r in records.values()], ["a", "b"])
                # Reading the file's rows as a table, as a Hugging Face repository's files are read.
                self.assertEqual(len(list(hf_rows(path))), 2)
                records, _ = open_uploaded([(name, raw)])
                self.assertEqual(len(records), 2)
                status, body = self.upload(name, raw)
                self.assertEqual(status, 200, body)
                self.assertEqual(check.check_path(path)[0], f'Dataset "{name.split(".")[0]}": 2 records')

    def test_a_single_object_saved_with_a_byte_order_mark_opens_as_a_table_row(self):
        path = self.write("one.json", BOM + json.dumps({"id": "a", "prompt": "Summarize the report.", "response": "It passed."}).encode())
        self.assertEqual([row["id"] for row in hf_rows(path)], ["a"])

    def test_a_gepa_run_saved_with_a_byte_order_mark_opens(self):
        path = self.write("gepa.json", BOM + json.dumps({"candidates": [{"score": 1, "text": "Rate it."}]}).encode())
        self.assertEqual(len(read_run(path)["cands"]), 1)
        self.assertIn("1 candidate", check.check_path(path)[0])


class StrideMetadataTests(Files):
    def trace(self, rollout, metadata):
        return {"rollout_id": rollout, "metadata": metadata,
                "trace": [{"role": "user", "content": "Rebuild the package."}, {"role": "assistant", "content": "Done."}]}

    def test_a_transcript_whose_metadata_is_not_an_object_opens_and_keeps_it(self):
        rows = [self.trace("text", "run 3"), self.trace("list", ["a", "b"]), self.trace("number", 7),
                self.trace("scenario", {"scenario": "bash"}), self.trace("aligned_for", {"aligned_for": 5, "scenario": ["x"]}),
                # A chat record that also carries a trace list.
                {"id": "chat", "messages": [{"role": "user", "content": "Hello."}], "trace": [], "metadata": "notes"}]
        raw = "".join(json.dumps(row) + "\n" for row in rows).encode()
        records, _ = load_conversations(self.write("odd.jsonl", raw))
        kept = {record["summary"]["source_id"]: record["trajectory"]["metadata"] for record in records.values()}
        self.assertEqual(kept, {"text": "run 3", "list": ["a", "b"], "number": 7, "scenario": {"scenario": "bash"},
                                "aligned_for": {"aligned_for": 5, "scenario": ["x"]}, "chat": "notes"})
        self.assertEqual({record["summary"]["label"] for record in records.values()}, {None})
        self.assertFalse(any(record["summary"].get("twin_id") for record in records.values()))
        self.serve()
        self.assertEqual(self.upload("odd.jsonl", raw), (200, {"total": 6, "title": "odd"}))


class RecordIdTests(Files):
    def ids(self, rows, name="rows.json"):
        records, _ = load_conversations(self.write(name, rows))
        return {ident: record["summary"]["source_id"] for ident, record in records.items()}

    def test_a_null_or_empty_id_falls_back_to_the_next_id_column_and_then_the_row_number(self):
        self.assertEqual(self.ids([
            {"id": None, "conversation_id": "c7", "messages": MESSAGES},
            {"id": "", "uuid": "u1", "messages": MESSAGES},
            {"id": None, "messages": MESSAGES},
            {"id": "", "conversation_id": None, "_id": "", "messages": MESSAGES},
        ]), {"all-0000-c7": "c7", "all-0001-u1": "u1", "all-0002-2": "2", "all-0003-3": "3"})

    def test_record_ids_of_files_with_a_real_id_do_not_change(self):
        # Saved reviews, bookmarks, and annotation layers are keyed by these IDs.
        self.assertEqual(self.ids([
            {"id": "a", "messages": MESSAGES},
            {"id": 7, "messages": MESSAGES},
            {"id": 0, "messages": MESSAGES},
            {"id": False, "messages": MESSAGES},
            {"id": 1.5, "messages": MESSAGES},
            {"id": "x", "conversation_id": "c", "uuid": "u", "messages": MESSAGES},
            {"id": " ", "conversation_id": "c", "messages": MESSAGES},
            {"id": ["a", 1], "messages": MESSAGES},
            {"conversation_id": "c7", "messages": MESSAGES},
            {"uuid": "u1", "split": "test", "messages": MESSAGES},
            {"messages": MESSAGES},
        ]), {"all-0000-a": "a", "all-0001-7": "7", "all-0002-0": "0", "all-0003-False": "False", "all-0004-1.5": "1.5",
             "all-0005-x": "x", "all-0006- ": " ", "all-0007-['a', 1]": "['a', 1]", "all-0008-c7": "c7",
             "test-0009-u1": "u1", "all-0010-10": "10"})
        records, _ = load_conversations(Path(__file__).resolve().parents[1] / "examples/conversations.json")
        self.assertEqual(list(records)[:2], ["validation-0000-addition", "test-0001-capital"])


if __name__ == "__main__":
    unittest.main()
