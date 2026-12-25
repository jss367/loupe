"""Watching the files of the open dataset: change detection, unfinished last lines, and stable IDs and review identity
while files grow. Synthetic data in temporary directories only."""
import contextlib
import gzip
import io
import json
import sys
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from loupe_core.datasets.catalog import Catalog
from loupe_core.formats.data_formats import complete_lines
from loupe_core.formats.dataset_loaders import json_lines, load_conversations
from loupe_core.server import file_watch
from loupe_core.server.app import EMPTY_META, make_handler
from loupe_core.server.file_watch import Anchors, Watch
from loupe_core.server.recent import open_source


def row(ident, text="Summarize the meeting."):
    return json.dumps({"id": ident, "messages": [{"role": "user", "content": text}, {"role": "assistant", "content": "Done."}]})


def rows(*ids):
    return "".join(row(ident) + "\n" for ident in ids)


class Scratch(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        # macOS reaches its temporary directory through a link, and the server resolves the paths it keeps.
        self.root = Path(scratch.name).resolve()

    def write(self, name, text, mode="w"):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open(mode, encoding="utf-8", newline="") as stream:
            stream.write(text)
        return path

    def watch(self, source, anchors=None):
        watch = Watch.of(source, [], anchors if anchors is not None else Anchors(), lambda: open_source(source, [], self.root))
        self.assertIsNotNone(watch)
        return watch


class UnfinishedLineTests(Scratch):
    def test_an_unfinished_last_line_is_left_out_until_it_is_complete(self):
        whole = row("c")
        self.assertEqual(complete_lines((rows("a", "b") + whole[:15]).encode()), rows("a", "b").encode())
        # A last line that parses is kept, with or without a line break after it.
        self.assertEqual(complete_lines((rows("a") + whole).encode()), (rows("a") + whole).encode())
        # A multibyte character cut in half is unfinished too.
        cut = (rows("a") + '{"id": "café"}').encode()
        cut = cut[:cut.index("é".encode()) + 1]
        self.assertEqual(complete_lines(cut), rows("a").encode())
        # Lines that end with a lone carriage return.
        self.assertEqual(complete_lines(b'{"a": 1}\r{"b"'), b'{"a": 1}\r')

    def test_conversation_files_skip_the_unfinished_line_and_keep_every_id_when_it_completes(self):
        path = self.write("run.jsonl", rows("a", "b") + row("c")[:20])
        records, _ = load_conversations(path)
        self.assertEqual(list(records), ["all-0000-a", "all-0001-b"])
        self.write("run.jsonl", row("c")[20:] + "\n" + rows("d"), mode="a")
        records, _ = load_conversations(path)
        self.assertEqual(list(records), ["all-0000-a", "all-0001-b", "all-0002-c", "all-0003-d"])

    def test_a_broken_line_before_the_last_is_still_an_error(self):
        path = self.write("run.jsonl", rows("a") + "{broken\n" + rows("b"))
        with self.assertRaises(ValueError):
            load_conversations(path)

    def test_streamed_json_lines_skip_an_unfinished_last_line(self):
        plain = self.write("rows.jsonl", '{"n": 1}\r\n{"n": 2}\r{"n": 3}\n{"n": 4')
        self.assertEqual(list(json_lines(plain)), [{"n": 1}, {"n": 2}, {"n": 3}])
        packed = self.root / "rows.jsonl.gz"
        packed.write_bytes(gzip.compress(b'{"n": 1}\n{"n": 2'))
        self.assertEqual(list(json_lines(packed)), [{"n": 1}])
        broken = self.write("broken.jsonl", '{"n": 1}\n{nope\n{"n": 3}\n')
        with self.assertRaisesRegex(ValueError, "broken.jsonl line 2"):
            list(json_lines(broken))


class WatchTests(Scratch):
    def test_only_sources_read_from_this_computer_are_watched(self):
        self.assertIsNone(Watch.of({"kind": "hf", "dataset": "owner/name"}, [], Anchors(), lambda: None))
        self.assertIsNone(Watch.of({"kind": "location", "location": "s3://bucket/key"}, [], Anchors(), lambda: None))
        self.assertIsNone(Watch.of({"kind": "benchmark", "directory": str(self.root)}, [], Anchors(), lambda: None))
        self.assertIsNone(Watch.of(None, [], Anchors(), lambda: None))

    def test_a_change_shows_only_after_the_files_are_written_and_a_reload_clears_it(self):
        path = self.write("run.jsonl", rows("a"))
        watch = self.watch({"kind": "location", "location": str(path)})
        _, meta = watch.load()
        self.assertEqual((meta["files_version"], watch.changed()), (1, False))
        self.write("run.jsonl", rows("b"), mode="a")
        self.assertTrue(watch.changed())
        records, meta = watch.load()
        self.assertEqual((len(records), meta["files_version"], watch.changed()), (2, 2, False))
        path.unlink()
        self.assertTrue(watch.changed())

    def test_status_checks_the_files_at_most_once_a_second(self):
        path = self.write("run.jsonl", rows("a"))
        watch = self.watch({"kind": "location", "location": str(path)})
        watch.load()
        with patch("loupe_core.server.file_watch.time.monotonic", side_effect=[10.0, 10.5, 11.2, 11.2]):
            self.assertFalse(watch.status()["changed"])
            self.write("run.jsonl", rows("b"), mode="a")
            self.assertFalse(watch.status()["changed"])  # Checked half a second ago.
            self.assertTrue(watch.status()["changed"])

    def test_appending_keeps_the_revision_and_every_record_id(self):
        path = self.write("run.jsonl", rows("a", "b") + row("c")[:10])
        watch = self.watch({"kind": "location", "location": str(path)})
        first, meta = watch.load()
        self.write("run.jsonl", row("c")[10:] + "\n" + rows("d"), mode="a")
        grown, grown_meta = watch.load()
        self.assertEqual(grown_meta["revision"], meta["revision"])
        self.assertEqual(list(grown)[:len(first)], list(first))
        self.assertEqual(len(grown), 4)
        # Without the watch, the grown bytes have a revision of their own.
        self.assertNotEqual(load_conversations(path)[1]["revision"], meta["revision"])

    def test_a_rewritten_file_starts_a_new_revision(self):
        path = self.write("run.jsonl", rows("a", "b"))
        watch = self.watch({"kind": "location", "location": str(path)})
        _, meta = watch.load()
        self.write("run.jsonl", rows("x", "b", "c"))
        _, rewritten = watch.load()
        self.assertNotEqual(rewritten["revision"], meta["revision"])
        # The rewrite is the new anchor, so growing from it keeps its revision.
        self.write("run.jsonl", rows("d"), mode="a")
        self.assertEqual(watch.load()[1]["revision"], rewritten["revision"])

    def test_only_files_that_grow_by_lines_are_anchored(self):
        path = self.write("run.json", json.dumps([json.loads(row("a"))]))
        anchors = Anchors()
        watch = self.watch({"kind": "location", "location": str(path)}, anchors)
        _, meta = watch.load()
        self.assertEqual(anchors.read(), {})
        self.write("run.json", json.dumps([json.loads(row("a")), json.loads(row("b"))]))
        self.assertNotEqual(watch.load()[1]["revision"], meta["revision"])

    def test_a_csv_row_written_partway_is_not_anchored(self):
        # The first part of the row already has every field, so it reads as a whole row until the rest is written.
        path = self.write("run.csv", "prompt,response\nFirst question,First answer\nSecond question,Sec")
        anchors = Anchors()
        watch = self.watch({"kind": "location", "location": str(path)}, anchors)
        _, meta = watch.load()
        self.assertEqual(anchors.read(), {})
        self.write("run.csv", "ond answer\n", mode="a")
        self.assertNotEqual(watch.load()[1]["revision"], meta["revision"])

    def test_a_file_first_opened_empty_takes_its_revision_from_its_first_records(self):
        # Two runs created their output files, and each was opened before its first transcript was written.
        anchors, opened = Anchors(), {}
        for run, text in (("run-a", "Delete the logs."), ("run-b", "Summarize the paper.")):
            path = self.write(f"{run}/transcripts.jsonl", "")
            watch = self.watch({"kind": "location", "location": str(path)}, anchors)
            _, empty = watch.load()
            self.assertIsNone(anchors.get(watch.found["key"]))  # No records, so no revision to keep.
            line = json.dumps({"messages": [{"role": "user", "content": text}]}) + "\n"
            self.write(f"{run}/transcripts.jsonl", line)
            records, first = watch.load()
            self.assertNotEqual(first["revision"], empty["revision"])
            # The first load that has records starts the anchor, and growing from it keeps its revision.
            self.write(f"{run}/transcripts.jsonl", line, mode="a")
            self.assertEqual(watch.load()[1]["revision"], first["revision"])
            opened[run] = list(records), first["revision"], watch, path
        self.assertEqual(opened["run-a"][0], opened["run-b"][0])
        self.assertNotEqual(opened["run-a"][1], opened["run-b"][1])
        # A file emptied and written again is another run: its kept revision is forgotten with its records.
        _, revision, watch, path = opened["run-a"]
        path.write_text("", encoding="utf-8")
        self.assertNotEqual(watch.load()[1]["revision"], revision)
        self.assertEqual(len(anchors.read()), 1)
        path.write_text(rows("a"), encoding="utf-8")
        self.assertNotIn(watch.load()[1]["revision"], (revision, file_watch.EMPTY))

    def test_a_line_written_partway_in_a_file_with_no_records_is_not_anchored(self):
        path = self.write("run.jsonl", row("a")[:20])
        anchors = Anchors()
        watch = self.watch({"kind": "location", "location": str(path)}, anchors)
        _, partial = watch.load()
        self.assertEqual(anchors.read(), {})
        self.write("run.jsonl", row("a")[20:] + "\n", mode="a")
        self.assertNotEqual(watch.load()[1]["revision"], partial["revision"])

    def test_a_revision_kept_from_an_empty_file_by_an_earlier_version_is_not_used(self):
        path = self.write("run.jsonl", rows("a"))
        store = self.root / "state" / "revisions.json"
        watch = self.watch({"kind": "location", "location": str(path)}, Anchors(store))
        # The file as an earlier version saved it: anchored while empty, then grown, with no record IDs.
        saved = {watch.found["key"]: {"revision": file_watch.EMPTY, "files": [[str(path), 0, file_watch.EMPTY]]}}
        store.parent.mkdir()
        store.write_text(json.dumps({"format": "loupe.revisions.v1", "sources": saved}), encoding="utf-8")
        _, meta = watch.load()
        self.assertEqual(meta["revision"], load_conversations(path)[1]["revision"])
        # An anchor an earlier version saved for a file with records is still used, and gains the record IDs.
        saved[watch.found["key"]] = {"revision": "kept-earlier", "files": [[str(path), 0, file_watch.EMPTY]]}
        store.write_text(json.dumps({"format": "loupe.revisions.v1", "sources": saved}), encoding="utf-8")
        self.assertEqual(watch.load()[1]["revision"], "kept-earlier")
        self.assertEqual(Anchors(store).get(watch.found["key"])["ids"][0], 1)

    def test_appended_lines_that_move_a_record_to_another_id_start_a_new_revision(self):
        def export(trace, start, text):
            attributes = [{"key": "gen_ai.operation.name", "value": {"stringValue": "chat"}},
                          {"key": "gen_ai.input.messages", "value": {"stringValue": json.dumps(
                              [{"role": "user", "parts": [{"type": "text", "content": text}]}])}},
                          {"key": "gen_ai.output.messages", "value": {"stringValue": json.dumps(
                              [{"role": "assistant", "parts": [{"type": "text", "content": "Done."}]}])}}]
            span = {"traceId": trace, "spanId": trace[:16], "name": "chat", "startTimeUnixNano": str(start * 10**9),
                    "endTimeUnixNano": str((start + 1) * 10**9), "attributes": attributes}
            return json.dumps({"resourceSpans": [{"scopeSpans": [{"spans": [span]}]}]}) + "\n"

        # OpenTelemetry records are numbered in the order the traces start. The short trace started second and
        # finished first, so the exporter wrote it first.
        path = self.write("traces.jsonl", export("b" * 32, 2000, "Second task."))
        anchors = Anchors()
        watch = self.watch({"kind": "location", "location": str(path)}, anchors)
        first, meta = watch.load()
        self.assertEqual(list(first), ["all-0000-" + "b" * 32])
        self.write("traces.jsonl", export("c" * 32, 3000, "Third task."), mode="a")
        later, later_meta = watch.load()
        self.assertEqual((list(later)[0], later_meta["revision"]), (list(first)[0], meta["revision"]))
        # The long trace that started first is appended, and the records already read move down one place.
        self.write("traces.jsonl", export("a" * 32, 1000, "First task."), mode="a")
        moved, moved_meta = watch.load()
        self.assertEqual(list(moved), [f"all-000{index}-{trace * 32}" for index, trace in enumerate("abc")])
        self.assertNotEqual(moved_meta["revision"], meta["revision"])
        self.assertEqual(moved_meta["revision"], load_conversations(path)[1]["revision"])
        # The new order is the new anchor.
        self.write("traces.jsonl", export("d" * 32, 4000, "Fourth task."), mode="a")
        self.assertEqual(watch.load()[1]["revision"], moved_meta["revision"])

    def test_a_session_that_gains_its_first_message_later_starts_a_new_revision(self):
        # A Claude Code log leaves out a session with no messages yet, so the sessions after it are numbered
        # without it until its first message is appended.
        def line(kind, session, **fields):
            return json.dumps({"type": kind, "sessionId": session, **fields}) + "\n"
        path = self.write("sessions.jsonl", line("custom-title", "s1", customTitle="Plan the migration")
                          + line("user", "s2", uuid="u2", message={"role": "user", "content": "Run the tests."}))
        watch = self.watch({"kind": "location", "location": str(path)})
        first, meta = watch.load()
        self.assertEqual(list(first), ["all-0000-s2"])
        self.write("sessions.jsonl", line("user", "s1", uuid="u1", message={"role": "user", "content": "List the tables."}),
                   mode="a")
        moved, moved_meta = watch.load()
        self.assertEqual(list(moved), ["all-0000-s1", "all-0001-s2"])
        self.assertNotEqual(moved_meta["revision"], meta["revision"])

    def test_two_files_that_start_with_the_same_lines_stop_sharing_a_revision_once_both_grow(self):
        anchors = Anchors()
        first = self.write("run-a/transcripts.jsonl", rows("task-0"))
        second = self.write("run-b/transcripts.jsonl", rows("task-0"))
        # The first file is also opened as its folder, which is the same dataset read in another way.
        watches = [self.watch({"kind": "location", "location": str(path)}, anchors) for path in (first, second, first.parent)]
        shared = [watch.load()[1]["revision"] for watch in watches]
        self.assertEqual(len(set(shared)), 1)  # The same bytes, as with any two copies of a file.
        self.write("run-a/transcripts.jsonl", row("task-1", "Delete the logs.") + "\n", mode="a")
        self.write("run-b/transcripts.jsonl", row("task-1", "Summarize the paper.") + "\n", mode="a")
        grown = [watch.load() for watch in watches[:2]]
        self.assertEqual(list(grown[0][0]), list(grown[1][0]))
        # The first to grow keeps the revision, and the other starts one of its own, which it then keeps.
        self.assertEqual(grown[0][1]["revision"], shared[0])
        self.assertEqual(grown[1][1]["revision"], load_conversations(second)[1]["revision"])
        for path, watch, (_, meta) in zip((first, second), watches, grown):
            self.write(str(path.relative_to(self.root)), rows("task-2"), mode="a")
            self.assertEqual(watch.load()[1]["revision"], meta["revision"])
        # Both ways of opening the first file keep the revision while it grows.
        self.assertEqual(watches[2].load()[1]["revision"], shared[0])
        self.write("run-a/transcripts.jsonl", rows("task-3"), mode="a")
        self.assertEqual([watches[index].load()[1]["revision"] for index in (0, 2)], [shared[0]] * 2)

    def test_a_changed_id_list_shows_other_records_under_the_kept_revision(self):
        path = self.write("run.jsonl", rows("a", "b"))
        listed = self.write("ids.txt", "b\n")
        watch = self.watch({"kind": "files", "paths": [str(path)], "ids": str(listed)})
        _, meta = watch.load()
        self.write("run.jsonl", rows("c"), mode="a")
        self.assertEqual(watch.load()[1]["revision"], meta["revision"])
        # The files are the same, so no record moved, though the one shown before is no longer listed.
        listed.write_text("a\nc\n", encoding="utf-8")
        records, changed = watch.load()
        self.assertEqual((list(records), changed["revision"]), (["all-0000-a", "all-0002-c"], meta["revision"]))
        self.write("run.jsonl", rows("d"), mode="a")
        self.assertEqual(watch.load()[1]["revision"], meta["revision"])

    def test_an_id_list_and_the_full_dataset_keep_one_revision_while_the_files_grow(self):
        listed = self.write("ids.txt", "b\n")
        for selection_first in (False, True):
            with self.subTest(selection_first=selection_first):
                path = self.write("run.jsonl", rows("a", "b"))
                anchors = Anchors()
                full = self.watch({"kind": "files", "paths": [str(path)]}, anchors)
                selected = self.watch({"kind": "files", "paths": [str(path)], "ids": str(listed)}, anchors)
                first, second = (selected, full) if selection_first else (full, selected)
                revision = first.load()[1]["revision"]
                self.write("run.jsonl", rows("c"), mode="a")
                records, meta = second.load()
                self.assertEqual(meta["revision"], revision)
                if not selection_first:
                    self.assertEqual(list(records), ["all-0001-b"])
                self.write("run.jsonl", rows("d"), mode="a")
                self.assertEqual(first.load()[1]["revision"], revision)
                self.write("run.jsonl", rows("e"), mode="a")
                self.assertEqual(full.load()[1]["revision"], revision)
                self.assertEqual(selected.load()[1]["revision"], revision)

    @unittest.skipIf(file_watch.fcntl is None, "flock is not available here")
    def test_saving_an_anchor_waits_while_another_server_holds_the_shared_file(self):
        # Another server is another Anchors with its own thread lock, so only the lock on the file keeps them apart.
        store = self.root / "state" / "revisions.json"
        mine, other = Anchors(store), Anchors(store)
        mine.put("a", {"revision": "ra", "files": []})
        with other.locked():
            sources = other.read()
            saving = threading.Thread(target=mine.put, args=("b", {"revision": "rb", "files": []}))
            saving.start()
            saving.join(0.3)
            self.assertTrue(saving.is_alive())
            sources["c"] = {"revision": "rc", "files": []}
            store.write_text(json.dumps({"format": "loupe.revisions.v1", "sources": sources}), encoding="utf-8")
        saving.join()
        self.assertEqual(list(Anchors(store).read()), ["a", "c", "b"])

    def test_a_folder_keeps_its_revision_while_new_files_sort_after_the_others(self):
        self.write("runs/001.jsonl", rows("a"))
        source = {"kind": "location", "location": str(self.root / "runs")}
        watch = self.watch(source)
        first, meta = watch.load()
        self.write("runs/001.jsonl", rows("b"), mode="a")
        self.write("runs/002.jsonl", rows("c"))
        grown, grown_meta = watch.load()
        self.assertEqual((grown_meta["revision"], len(grown)), (meta["revision"], 3))
        self.assertTrue(set(first) <= set(grown))
        # Growing a file before the last would move the IDs of the records after it.
        self.write("runs/001.jsonl", rows("e"), mode="a")
        self.assertNotEqual(watch.load()[1]["revision"], meta["revision"])

    def test_a_fields_table_inside_the_folder_is_checked_but_not_watched_as_data(self):
        self.write("project/runs/001.jsonl", rows("a"))
        table = self.write("project/runs/labels.csv", "id,domain\na,infra\n")
        catalog = self.write("project/datasets.yaml", "datasets:\n- name: run\n  location: runs\n  fields: runs/labels.csv\n")
        watch = self.watch({"kind": "catalog", "catalog": str(catalog), "name": "run"})
        data, checked, _ = file_watch.scan(watch.found)
        self.assertEqual((data, checked), ([self.root / "project/runs/001.jsonl"], [self.root / "project/runs/001.jsonl", table]))
        _, meta = watch.load()
        # The CSV table does not make the folder unappendable, so growing the records keeps the revision.
        self.write("project/runs/001.jsonl", rows("b"), mode="a")
        self.assertTrue(watch.changed())
        self.assertEqual(watch.load()[1]["revision"], meta["revision"])

    def test_the_anchor_outlives_the_server_and_is_shared_by_every_way_of_opening_the_files(self):
        path = self.write("project/run.jsonl", rows("a"))
        store = self.root / "state" / "revisions.json"
        _, meta = self.watch({"kind": "location", "location": str(path)}, Anchors(store)).load()
        self.write("project/run.jsonl", rows("b"), mode="a")
        # A new server reads the anchor from the file and opens the grown file under the first revision,
        # whether from the command line, by location, or from a catalog entry that names the same file.
        self.assertEqual(self.watch({"kind": "files", "paths": [str(path)]}, Anchors(store)).load()[1]["revision"], meta["revision"])
        self.assertEqual(self.watch({"kind": "location", "location": str(path)}, Anchors(store)).load()[1]["revision"],
                         meta["revision"])
        # A column mapping decides the records, so the same file opened with one has an anchor of its own.
        mapped = self.watch({"kind": "files", "paths": [str(path)], "columns": {"prompt": "question"}}, Anchors(store))
        self.assertNotEqual(mapped.found["key"], self.watch({"kind": "files", "paths": [str(path)]}).found["key"])
        catalog = self.write("project/datasets.yaml", "datasets:\n- name: run\n  location: run.jsonl\n  notes: Watched.\n")
        source = {"kind": "catalog", "catalog": str(catalog), "name": "run"}
        listed = Watch.of(source, [], Anchors(store), lambda: open_source(source, [], self.root))
        assert listed is not None
        self.assertEqual(listed.load()[1]["revision"], meta["revision"])
        self.assertEqual(json.loads(store.read_text())["format"], "loupe.revisions.v1")

    def test_an_unreadable_anchor_file_is_an_empty_one(self):
        store = self.write("state/revisions.json", "{not json")
        path = self.write("run.jsonl", rows("a"))
        _, meta = self.watch({"kind": "location", "location": str(path)}, Anchors(store)).load()
        self.assertEqual([anchor["revision"] for anchor in Anchors(store).read().values()], [meta["revision"]])


class RouteTests(Scratch):
    def setUp(self):
        super().setUp()
        self.catalog = Catalog(self.root / "project" / "datasets.yaml")
        handler = make_handler({}, meta=EMPTY_META, catalogs=[self.catalog], data_dir=self.root / "cache")
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        # Every status request checks the files, rather than reading the result of the one before.
        fresh = patch("loupe_core.server.file_watch.CHECK_SECONDS", 0)
        fresh.start()
        self.addCleanup(fresh.stop)

    def get(self, path):
        with build_opener(ProxyHandler({})).open(self.url + path) as response:
            return json.load(response)

    def post(self, path, body=b"", headers=None):
        base = {"Origin": self.url, "X-Loupe-Open": "1", "Content-Type": "application/json", **(headers or {})}
        raw = body if isinstance(body, bytes) else json.dumps(body).encode()
        try:
            with contextlib.redirect_stdout(io.StringIO()), build_opener(ProxyHandler({})).open(Request(self.url + path, raw, base)) as response:
                return response.status, json.load(response)
        except HTTPError as error:
            with error:
                return error.code, json.load(error)

    def test_a_file_opened_by_location_reloads_in_place_and_keeps_its_review_identity(self):
        path = self.write("runs/run.jsonl", rows("a", "b") + row("c")[:12])
        self.assertEqual(self.post("/api/catalog/open", {"location": str(path)}), (200, {"total": 2, "title": "run.jsonl"}))
        meta = self.get("/api/meta")
        files = self.get("/api/files")
        self.assertEqual(files, {"watched": True, "changed": False, "version": 1, "error": None, "collection_id": meta["collection_id"]})
        self.assertEqual(meta["files_version"], 1)
        self.write("runs/run.jsonl", row("c")[12:] + "\n", mode="a")
        self.assertTrue(self.get("/api/files")["changed"])
        status, reply = self.post("/api/reload")
        self.assertEqual((status, reply), (200, {"total": 3, "added": 1, "title": "run.jsonl", "version": 2, "revision_changed": False}))
        reloaded = self.get("/api/meta")
        self.assertEqual((reloaded["collection_id"], reloaded["revision"], reloaded["total"]), (meta["collection_id"], meta["revision"], 3))
        self.assertEqual([r["id"] for r in self.get("/api/records")["records"]], ["all-0000-a", "all-0001-b", "all-0002-c"])
        self.assertEqual(self.get("/api/files")["changed"], False)
        # A second reload with nothing new reads nothing.
        self.assertEqual(self.post("/api/reload")[1]["version"], 2)

    def test_a_reload_says_the_revision_changed_when_a_file_opened_empty_gets_its_first_records(self):
        path = self.write("runs/run.jsonl", "")
        self.assertEqual(self.post("/api/catalog/open", {"location": str(path)})[0], 200)
        empty = self.get("/api/meta")["revision"]
        self.write("runs/run.jsonl", rows("a"))
        status, reply = self.post("/api/reload")
        self.assertEqual((status, reply["total"], reply["revision_changed"]), (200, 1, True))
        first = self.get("/api/meta")["revision"]
        self.assertNotEqual(first, empty)
        self.write("runs/run.jsonl", rows("b"), mode="a")
        self.assertEqual(self.post("/api/reload")[1]["revision_changed"], False)
        self.assertEqual(self.get("/api/meta")["revision"], first)

    def test_a_failed_reload_keeps_the_contents_and_says_why_until_the_files_change_again(self):
        path = self.write("runs/run.jsonl", rows("a"))
        self.post("/api/catalog/open", {"location": str(path)})
        path.write_text('{"id": "b", "messages": "not a chat"}\n' + rows("c"), encoding="utf-8")
        status, reply = self.post("/api/reload")
        self.assertEqual(status, 400)
        self.assertIn("Cannot reload run.jsonl", reply["error"])
        files = self.get("/api/files")
        self.assertTrue(files["changed"])
        self.assertTrue(files["error"])
        self.assertEqual([r["id"] for r in self.get("/api/records")["records"]], ["all-0000-a"])
        path.unlink()
        files = self.get("/api/files")
        self.assertEqual((files["changed"], files["error"]), (True, None))
        status, reply = self.post("/api/reload")
        self.assertEqual(status, 400)
        self.assertIn("It may have been moved, renamed, or deleted", reply["error"])
        self.assertEqual(self.get("/api/meta")["total"], 1)
        path.write_text(rows("a", "d"), encoding="utf-8")
        self.assertEqual(self.post("/api/reload")[1]["total"], 2)

    def test_a_dataset_opened_during_a_reload_stays_open(self):
        first = self.write("runs/first.jsonl", rows("a"))
        second = self.write("runs/second.jsonl", rows("x"))
        self.post("/api/catalog/open", {"location": str(first)})
        before = self.get("/api/meta")["collection_id"]
        self.write("runs/first.jsonl", rows("b"), mode="a")
        load = Watch.load
        opened: list[int] = []

        def slow_load(watch, loader=None):
            loaded = load(watch, loader)
            # Another tab opens a second dataset while the first one reloads.
            if watch.source.get("location") == str(first) and not opened:
                opened.append(self.post("/api/catalog/open", {"location": str(second)})[0])
            return loaded
        with patch.object(Watch, "load", slow_load):
            status, reply = self.post("/api/reload")
        self.assertEqual(opened, [200])
        self.assertEqual((status, reply), (409, {"error": "Another dataset was opened."}))
        meta = self.get("/api/meta")
        self.assertNotEqual(meta["collection_id"], before)
        self.assertEqual(meta["total"], 1)
        self.assertEqual([r["id"] for r in self.get("/api/records")["records"]], ["all-0000-x"])

    def test_a_catalog_entry_with_a_local_location_is_watched(self):
        self.write("project/data/run.jsonl", rows("a"))
        self.write("project/datasets.yaml", "datasets:\n- name: run\n  location: data/run.jsonl\n")
        self.assertEqual(self.post("/api/catalog/open", {"name": "run"})[0], 200)
        self.write("project/data/run.jsonl", rows("b"), mode="a")
        self.assertTrue(self.get("/api/files")["changed"])
        self.assertEqual(self.post("/api/reload")[1]["total"], 2)

    def test_a_catalog_entry_watches_its_fields_table(self):
        self.write("project/data/run.jsonl", rows("a", "b"))
        table = self.write("project/labels.csv", "id,domain\na,infra\n")
        self.write("project/datasets.yaml", "datasets:\n- name: run\n  location: data/run.jsonl\n  fields: labels.csv\n")
        self.assertEqual(self.post("/api/catalog/open", {"name": "run"})[0], 200)
        self.write("project/labels.csv", "id,domain\na,infra\nb,finance\n")
        self.assertTrue(self.get("/api/files")["changed"])
        # A remote entry is watched for its local fields table alone.
        self.write("project/datasets.yaml", "datasets:\n- name: run\n  location: s3://bucket/run.jsonl\n  fields: labels.csv\n")
        found = file_watch.watched({"kind": "catalog", "catalog": str(self.root / "project" / "datasets.yaml"), "name": "run"}, [])
        self.assertEqual((found["roots"], found["others"]), ([], [table]))

    def test_a_remote_catalog_entry_watches_its_card_and_maps_even_before_a_map_exists(self):
        card = self.write("project/cards/study.yaml", "id: study\nlabel_definitions: {label_field: label}\nderived_splits:\n"
                                                      "  - {handle: S-one, file: splits/one.csv}\n")
        self.write("project/datasets.yaml", "datasets:\n- name: run\n  location: s3://bucket/run.jsonl\n  card: cards/study.yaml\n")
        source = {"kind": "catalog", "catalog": str(self.root / "project" / "datasets.yaml"), "name": "run"}
        found = file_watch.watched(source, [])
        self.assertEqual(found["roots"], [])
        # The missing map is looked for in the card's folder and each one above it, so creating it anywhere there shows.
        self.assertEqual(found["others"][:3], [card, self.root / "project" / "cards" / "splits" / "one.csv",
                                               self.root / "project" / "splits" / "one.csv"])
        before = file_watch.signature(found)
        self.write("project/splits/one.csv", "id,part\na,test\n")
        self.assertNotEqual(file_watch.signature(found), before)
        # Once found, the folders above it are no longer watched.
        found = file_watch.watched(source, [])
        self.assertEqual(found["others"], [card, self.root / "project" / "cards" / "splits" / "one.csv",
                                           self.root / "project" / "splits" / "one.csv"])
        before = file_watch.signature(found)
        self.write("project/splits/one.csv", "id,part\na,test\nb,test\n")
        self.assertNotEqual(file_watch.signature(found), before)

    def test_uploaded_files_are_not_watched_and_cannot_be_reloaded(self):
        self.assertEqual(self.get("/api/files")["watched"], False)
        raw = rows("u").encode()
        files = json.dumps([{"name": "upload.jsonl", "size": len(raw)}])
        status, _ = self.post("/api/open", raw, {"X-Loupe-Files": files})
        self.assertEqual(status, 200)
        self.assertEqual(self.get("/api/files")["watched"], False)
        self.assertNotIn("files_version", self.get("/api/meta"))
        self.assertEqual(self.post("/api/reload")[0], 400)

    def test_reloads_must_come_from_this_page(self):
        path = self.write("runs/run.jsonl", rows("a"))
        self.post("/api/catalog/open", {"location": str(path)})
        self.assertEqual(self.post("/api/reload", headers={"Origin": "http://evil.example"})[0], 403)


if __name__ == "__main__":
    unittest.main()
