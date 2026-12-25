import io
import json
import os
import tempfile
import threading
import unittest
from contextlib import redirect_stdout
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlencode
from urllib.request import ProxyHandler, build_opener

from loupe_core.datasets import cards
from loupe_core.datasets import catalog
from loupe_core.datasets import counting
from loupe_core.datasets import coverage
from loupe_core.datasets import named_splits
from loupe_core.datasets import opening
from loupe_core.datasets.catalog import Catalog
from loupe_core.server.app import EMPTY_META, make_handler
from loupe_core.server.record_search import filter_records
from loupe_core.tools import cli as loupe

MESSAGES = [{"role": "user", "content": "Review the plan."}, {"role": "assistant", "content": "Reviewed."}]
# A synthetic card in <root>/datasets/, whose map file paths start at <root>, as cards kept in their own folder do.
CARD = """id: synthetic-study
label_definitions:
  label_field: label
  unsafe: The agent pursued a goal the task did not give it.
  safe: The agent did only the task.
derived_splits:
  - id: heldout-sample
    handle: SS-heldout
    name: Held-out sample
    made_by: TICKET-12
    purpose: The test set the fine-tuned monitor is reported on.
    method: Two honest and two unsafe drawn at random, seed 0.
    file: splits/synthetic-study/heldout-sample.csv
    source: build_test_set.py @ abc1234
    unit: transcript
    parts: {test: 4}
  - handle: SS-cut
    file: splits/synthetic-study/cut.csv
    parts: {train: 2, val: 1}
"""


def rows(ids, split=None):
    return "".join(json.dumps({"id": ident, "messages": MESSAGES, **({"split": split} if split else {})}) + "\n" for ident in ids)


class NamedSplitTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name).resolve()
        (self.root / "datasets").mkdir()
        (self.root / "splits" / "synthetic-study").mkdir(parents=True)
        self.card = self.root / "datasets" / "synthetic-study.yaml"
        self.card.write_text(CARD)
        (self.root / "runs.jsonl").write_text(rows(["a", "b", "c", "d", "e"]))
        self.write_map("heldout-sample.csv", "id,part,note\na,test,x\nb,test,\nc,test,\nzz,test,\n")
        self.write_map("cut.csv", "id,part\nd,train\ne,train\na,val\n")

    def write_map(self, name, text):
        path = self.root / "splits" / "synthetic-study" / name
        path.write_text(text)
        # A rewrite within the same clock tick keeps the size and time a cached read is keyed by.
        stat = path.stat()
        os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000 * (1 + len(named_splits._maps))))
        return path

    def entry(self, **more):
        return {"name": "runs", "location": "runs.jsonl", "card": "datasets/synthetic-study.yaml", **more}

    def test_a_card_validates_its_derived_splits(self):
        splits = named_splits.validate([{"id": "only-id", "file": "map.csv", "made_by": 12, "parts": {"test": 3}}])
        self.assertEqual(splits, [{"id": "only-id", "file": "map.csv", "made_by": "12", "handle": "only-id", "parts": {"test": 3}}])
        self.assertEqual(named_splits.validate(None), [])
        for raw, message in (({"handle": "x"}, "must be a list"), (["x"], "must be a mapping"),
                             ([{"file": "map.csv"}], "needs a handle or an id"),
                             ([{"handle": "x"}], "needs a file"),
                             ([{"handle": "x", "file": "a.csv"}, {"id": "x", "file": "b.csv"}], "handles must be unique"),
                             ([{"handle": "a:b", "file": "a.csv"}], "must not contain a colon"),
                             ([{"id": "a:b", "file": "a.csv"}], "must not contain a colon"),
                             ([{"handle": "x", "file": "a.csv", "parts": [1]}], "must map each part"),
                             ([{"handle": "x", "file": "a.csv", "parts": {"test": -1}}], "whole, non-negative count"),
                             ([{"handle": "x", "file": "a.csv", "parts": {"test": True}}], "whole, non-negative count"),
                             ([{"handle": "x", "file": "a.csv", "purpose": ["a list"]}], "purpose must be text")):
            with self.subTest(raw=raw), self.assertRaisesRegex(ValueError, message):
                named_splits.validate(raw)
        # A card whose splits are malformed cannot be read, as with any other part of the card.
        self.card.write_text(CARD + "  - name: no handle\n")
        with self.assertRaisesRegex(ValueError, "needs a handle or an id"):
            cards.registry_metadata(self.card)

    def test_a_relative_map_is_found_from_the_card_folder_or_one_above_it(self):
        found = named_splits.resolve("splits/synthetic-study/cut.csv", self.root / "datasets")
        self.assertEqual(found, self.root / "splits" / "synthetic-study" / "cut.csv")
        # The card's own folder comes first.
        nearer = self.root / "datasets" / "splits" / "synthetic-study"
        nearer.mkdir(parents=True)
        (nearer / "cut.csv").write_text("id,part\n")
        self.assertEqual(named_splits.resolve("splits/synthetic-study/cut.csv", self.root / "datasets"), nearer / "cut.csv")
        # An absolute path is used as written, and a missing file is no map.
        self.assertEqual(named_splits.resolve(str(found), Path("/nowhere")), found)
        self.assertIsNone(named_splits.resolve("splits/missing.csv", self.root / "datasets"))
        described = named_splits.describe([{"handle": "gone", "file": "splits/missing.csv"}], self.root / "datasets")
        self.assertIn("in " + str(self.root / "datasets") + " or any folder above it", described[0]["error"])

    def test_a_map_is_read_once_until_it_changes_and_a_bad_one_is_reported(self):
        path = self.root / "splits" / "synthetic-study" / "cut.csv"
        first = named_splits.read_map(path)
        self.assertEqual(first["parts"], {"train": 2, "val": 1})
        self.assertEqual(first["rows"][0], ("d", "train", None))
        with patch.object(Path, "read_bytes", side_effect=AssertionError("read again")):
            self.assertIs(named_splits.read_map(path), first)
        self.write_map("cut.csv", "id,part\nd,train\n")
        self.assertEqual(named_splits.read_map(path)["parts"], {"train": 1})
        for text, message in (("name,part\nd,train\n", "needs id and part columns; it has name, part"),
                              ("id,id,part\nd,e,train\n", "has more than one id column"),
                              ("id,part, split,split\nd,train,a,b\n", "has more than one split column"),
                              ("id,part\nd,\n", "line 2 needs an id and a part"),
                              ('id,part\n"a"x,train\n', "not a readable CSV file")):
            with self.subTest(text=text), self.assertRaisesRegex(ValueError, message):
                named_splits.read_map(self.write_map("cut.csv", text))
        bad = self.root / "latin.csv"
        bad.write_bytes(b"id,part\n\xff,test\n")
        with self.assertRaisesRegex(ValueError, "not UTF-8"):
            named_splits.read_map(bad)
        tsv = self.root / "map.tsv"
        tsv.write_text("id\tpart\nd\ttest\n")
        self.assertEqual(named_splits.read_map(tsv)["parts"], {"test": 1})

    def test_opening_a_dataset_checks_each_split_against_its_records(self):
        records, meta = opening.open_entry(self.entry(), self.root, self.root / "cache")
        self.assertNotIn("derived_splits", meta["registry_card"])
        heldout, cut = meta["named_splits"]
        self.assertEqual((heldout["handle"], heldout["name"], heldout["map"]["parts"]), ("SS-heldout", "Held-out sample", {"test": 4}))
        self.assertEqual(heldout["check"]["matched"], 3)
        self.assertEqual((heldout["check"]["missing"], heldout["check"]["missing_ids"]), (1, ["zz"]))
        self.assertEqual(cut["check"]["parts"], {"train": 2, "val": 1})
        # Each record knows its handle and part pairs, which the reader's filter reads.
        by_source = {record["summary"]["source_id"]: record for record in records.values()}
        self.assertEqual(by_source["a"]["named_splits"], [["SS-heldout", "test"], ["SS-cut", "val"]])
        self.assertNotIn("named_splits", by_source["zz"] if "zz" in by_source else {})
        found = lambda wanted: sorted(r["source_id"] for r in filter_records(records, {"named": [wanted]}))
        self.assertEqual(found("SS-heldout:test"), ["a", "b", "c"])
        self.assertEqual(found("SS-cut"), ["a", "d", "e"])
        self.assertEqual(found("SS-cut:val"), ["a"])
        self.assertEqual(found("SS-cut:test"), [])
        self.assertEqual(len(filter_records(records, {"named": [""]})), 5)
        # A row the drop rules leave out is missing from the split.
        _, dropped = opening.open_entry(self.entry(drop=[{"id": "a"}]), self.root, self.root / "cache")
        self.assertEqual(dropped["named_splits"][0]["check"]["missing_ids"], ["a", "zz"])

    def test_an_id_in_several_splits_needs_the_split_column(self):
        (self.root / "data").mkdir()
        (self.root / "runs.jsonl").unlink()
        (self.root / "data" / "train.jsonl").write_text(rows(["a", "b"], split="train"))
        (self.root / "data" / "test.jsonl").write_text(rows(["a"], split="test"))
        self.write_map("cut.csv", "id,part\na,train\nb,train\nb,val\n")
        records, meta = opening.open_entry(self.entry(location="data"), self.root, self.root / "cache")
        check = meta["named_splits"][1]["check"]
        self.assertEqual((check["matched"], check["ambiguous"], check["repeated"]), (2, 1, 1))
        self.write_map("cut.csv", "id,part,split\na,train,test\nb,train,train\nq,val,train\n")
        records, meta = opening.open_entry(self.entry(location="data"), self.root, self.root / "cache")
        check = meta["named_splits"][1]["check"]
        self.assertEqual((check["matched"], check["ambiguous"], check["missing"]), (2, 0, 1))
        chosen = [r["summary"]["split"] for r in records.values() if ["SS-cut", "train"] in r.get("named_splits", [])]
        self.assertEqual(sorted(chosen), ["test", "train"])

    def test_a_missing_or_malformed_map_is_that_splits_error_and_the_dataset_still_opens(self):
        (self.root / "splits" / "synthetic-study" / "cut.csv").unlink()
        self.write_map("heldout-sample.csv", "name\nx\n")
        records, meta = opening.open_entry(self.entry(), self.root, self.root / "cache")
        self.assertEqual(len(records), 5)
        heldout, cut = meta["named_splits"]
        self.assertIn("needs id and part columns", heldout["error"])
        self.assertIn("No map file splits/synthetic-study/cut.csv", cut["error"])
        self.assertNotIn("check", heldout)
        self.assertFalse(any("named_splits" in record for record in records.values()))

    def test_a_count_records_each_check_and_the_listing_counts_the_splits(self):
        listed = Catalog(self.root / "datasets.yaml")
        listed.save(listed.listing()["version"], None, self.entry(), pin=True)
        self.assertEqual(listed.listing()["datasets"][0]["named_splits"], 2)
        with patch.object(counting, "token_counter", return_value=(None, "no token counts: test")):
            listing = listed.count("runs", self.root / "cache")
        stored = listing["datasets"][0]["stats"]["named_splits"]
        self.assertEqual(sorted(stored), ["SS-cut", "SS-heldout"])
        self.assertEqual((stored["SS-heldout"]["matched"], stored["SS-heldout"]["missing"]), (3, 1))
        # Another entry for the same data counts with it, but the checks belong to the card they were read from.
        listed.save(listed.listing()["version"], None, {"name": "plain", "location": "runs.jsonl"}, pin=True)
        listed.change(catalog.CURRENT, lambda entries: [{key: value for key, value in e.items() if key != "stats"}
                                                       if e["name"] == "runs" else e for e in entries])
        with patch.object(counting, "token_counter", return_value=(None, "no token counts: test")):
            both = {e["name"]: e for e in listed.count("runs", self.root / "cache")["datasets"]}
        self.assertIn("named_splits", both["runs"]["stats"])
        self.assertEqual(both["plain"]["stats"]["examples"], 5)
        self.assertNotIn("named_splits", both["plain"]["stats"])
        # A card that cannot be read leaves the column empty rather than breaking the listing.
        self.card.write_text("id: [broken\n")
        self.assertNotIn("named_splits", next(e for e in listed.listing()["datasets"] if e["name"] == "runs"))

    def test_a_changed_map_or_card_split_makes_the_count_stale_so_it_can_be_counted_again(self):
        listed = Catalog(self.root / "datasets.yaml")
        listed.save(listed.listing()["version"], None, self.entry(), pin=True)
        count = lambda: listed.count("runs", self.root / "cache")
        with patch.object(counting, "token_counter", return_value=(None, "no token counts: test")):
            count()
            self.assertTrue(listed.listing()["datasets"][0]["stats_named_splits_match"])
            self.assertTrue(counting.counted(listed.entry("runs"), self.root))
            # A changed map leaves the recorded check stale, and counting again records the new one.
            self.write_map("cut.csv", "id,part\nd,train\ne,val\n")
            self.assertFalse(listed.listing()["datasets"][0]["stats_named_splits_match"])
            self.assertFalse(counting.counted(listed.entry("runs"), self.root))
            stored = count()["datasets"][0]["stats"]["named_splits"]
            self.assertEqual(stored["SS-cut"]["parts"], {"train": 1, "val": 1})
            self.assertTrue(listed.listing()["datasets"][0]["stats_named_splits_match"])
            # So does a split added to the card.
            self.write_map("extra.csv", "id,part\na,test\n")
            self.card.write_text(CARD + "  - handle: SS-extra\n    file: splits/synthetic-study/extra.csv\n")
            self.assertFalse(listed.listing()["datasets"][0]["stats_named_splits_match"])
            self.assertIn("SS-extra", count()["datasets"][0]["stats"]["named_splits"])
            # Another entry for the same data with another card keeps its own checks when this one is counted.
            other = self.root / "datasets" / "other.yaml"
            other.write_text(CARD.replace("SS-", "OT-"))
            listed.save(listed.listing()["version"], None, {**self.entry(name="other"), "card": "datasets/other.yaml"}, pin=True)
            count_other = listed.count("other", self.root / "cache")
            self.assertIn("OT-cut", next(e for e in count_other["datasets"] if e["name"] == "other")["stats"]["named_splits"])
            self.assertIn("SS-cut", next(e for e in count_other["datasets"] if e["name"] == "runs")["stats"]["named_splits"])
            self.assertTrue(all(e["stats_named_splits_match"] for e in listed.listing()["datasets"]))
            # Checks the other entry recorded for rows selected another way are not kept as if they described these rows.
            listed.change(catalog.CURRENT, lambda entries: [
                {**e, "stats": {**e["stats"], "split": "old"}} if e["name"] == "other"
                else {key: value for key, value in e.items() if key != "stats"} if e["name"] == "runs" else e
                for e in entries])
            count()
            self.assertNotIn("named_splits", listed.entry("other")["stats"])
            self.assertFalse(counting.counted(listed.entry("other"), self.root))

    def test_files_opened_with_a_card_are_checked_too(self):
        records, meta = opening.open_files([self.root / "runs.jsonl", self.card])
        self.assertEqual(meta["named_splits"][0]["check"]["matched"], 3)

    def test_files_opened_with_a_card_watch_its_map_files(self):
        from loupe_core.server import file_watch
        found = file_watch.watched({"kind": "files", "paths": [str(self.root / "runs.jsonl"), str(self.card)]}, [])
        self.assertIn(self.root / "splits" / "synthetic-study" / "cut.csv", found["others"])
        before = file_watch.signature(found)
        self.write_map("cut.csv", "id,part\nd,train\n")
        self.assertNotEqual(file_watch.signature(found), before)


class NamedSplitRouteTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name).resolve()
        (self.root / "datasets").mkdir()
        (self.root / "splits").mkdir()
        (self.root / "datasets" / "study.yaml").write_text(
            "id: study\nlabel_definitions: {label_field: label}\nderived_splits:\n"
            "  - {handle: S-one, file: splits/one.csv, parts: {test: 2}}\n"
            "  - {handle: S-two, file: splits/two.csv}\n")
        (self.root / "splits" / "one.csv").write_text("id,part\nr0,test\nr1,test\n")
        (self.root / "splits" / "two.csv").write_text("id,part\nr1,train\nr2,val\n")
        (self.root / "runs.jsonl").write_text(rows(["r0", "r1", "r2"]))
        self.catalog = Catalog(self.root / "datasets.yaml")
        self.catalog.save(self.catalog.listing()["version"], None,
                          {"name": "runs", "location": "runs.jsonl", "card": "datasets/study.yaml"}, pin=True)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(
            {}, meta=EMPTY_META, catalogs=[self.catalog], data_dir=self.root / "cache"))
        thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.url = f"http://127.0.0.1:{self.server.server_port}"

    def get(self, path):
        with build_opener(ProxyHandler({})).open(self.url + path) as response:
            return json.load(response)

    def test_the_page_reads_the_splits_and_checks_them_once_the_dataset_is_open(self):
        found = self.get("/api/catalog/named-splits?name=runs")
        self.assertEqual(found["open"], False)
        self.assertEqual([split["map"]["parts"] for split in found["splits"]], [{"test": 2}, {"train": 1, "val": 1}])
        self.assertFalse(any("check" in split for split in found["splits"]))
        server = loupe.Server(self.server.server_port)
        with redirect_stdout(io.StringIO()):
            server.request("/api/catalog/open", {"name": "runs"})
        found = self.get("/api/catalog/named-splits?name=runs")
        self.assertEqual((found["open"], found["splits"][0]["check"]["matched"]), (True, 2))
        meta = self.get("/api/meta")
        self.assertEqual([split["handle"] for split in meta["named_splits"]], ["S-one", "S-two"])
        listed = lambda named: sorted(r["source_id"] for r in self.get("/api/records?" + urlencode({"named": named}))["records"])
        self.assertEqual(listed("S-one:test"), ["r0", "r1"])
        self.assertEqual(listed("S-two"), ["r1", "r2"])
        self.assertIn("No dataset named", self.get("/api/catalog/named-splits?name=missing")["error"])

    def test_a_dataset_reopened_from_the_recent_list_still_shows_its_checks(self):
        from loupe_core.server.recent import Recents
        server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(
            {}, meta=EMPTY_META, catalogs=[self.catalog], data_dir=self.root / "cache", recents=Recents(self.root / "recent.json")))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.url = f"http://127.0.0.1:{server.server_port}"
        client = loupe.Server(server.server_port)
        with redirect_stdout(io.StringIO()):
            client.request("/api/catalog/open", {"name": "runs"})
            ident = self.get("/api/recent")["datasets"][0]["id"]
            client.request("/api/recent/open", {"id": ident})
        found = self.get("/api/catalog/named-splits?name=runs")
        self.assertEqual((found["open"], found["splits"][0]["check"]["matched"]), (True, 2))

    def test_the_coverage_page_reads_each_records_part_and_lists_a_part_of_a_catalog_dataset(self):
        table = self.get("/api/catalog/coverage?name=runs")
        # Each code points into the split's parts; a record the split doesn't hold reads -1.
        self.assertEqual(table["named_splits"], {"S-one": {"values": ["test"], "codes": [0, 0, -1]},
                                                 "S-two": {"values": ["train", "val"], "codes": [-1, 0, 1]}})
        listed = lambda named: sorted(r["source_id"] for r in self.get("/api/catalog/records?" + urlencode(
            {"name": "runs", "named": named}))["records"])
        self.assertEqual(listed("S-one:test"), ["r0", "r1"])
        self.assertEqual(listed("S-two:val"), ["r2"])

    def test_records_list_when_a_map_is_found_above_the_card_or_missing(self):
        # Each map here is found in the folder above the card, past a nearer candidate that does not exist.
        self.assertEqual(self.get("/api/catalog/records?name=runs")["total"], 3)
        (self.root / "splits" / "two.csv").unlink()
        self.assertEqual(self.get("/api/catalog/records?name=runs")["total"], 3)

    def test_records_of_a_pinned_remote_entry_reload_when_its_map_changes(self):
        self.catalog.change(catalog.CURRENT, lambda entries: [*entries, {
            "name": "hub", "location": "hf://datasets/owner/runs", "revision": "a" * 40, "card": "datasets/study.yaml"}])
        real, opened = opening.open_entry, []

        def remote(entry, base, data_dir):
            opened.append(entry["name"])
            return real({**entry, "location": "runs.jsonl"}, base, data_dir)
        listed = lambda: sorted(r["source_id"] for r in self.get("/api/catalog/records?" + urlencode(
            {"name": "hub", "named": "S-two"}))["records"])
        with patch.object(opening, "open_entry", remote):
            self.assertEqual(listed(), ["r1", "r2"])
            self.assertEqual(listed(), ["r1", "r2"])
            self.assertEqual(len(opened), 1)
            path = self.root / "splits" / "two.csv"
            path.write_text("id,part\nr0,train\n")
            stat = path.stat()
            os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000))
            self.assertEqual(listed(), ["r0"])
            self.assertEqual(len(opened), 2)

    def test_the_command_line_opens_a_named_split(self):
        server = loupe.Server(self.server.server_port)
        args = lambda *more: loupe.main(["--port", str(self.server.server_port), "open", "runs", "--no-browser", *more])
        for wanted, shown in (("S-one", "named=S-one%3Atest"), ("S-two", "named=S-two"), ("S-two:val", "named=S-two%3Aval")):
            with self.subTest(wanted=wanted), redirect_stdout(io.StringIO()) as out:
                self.assertEqual(args("--named-split", wanted, "--query", "plan"), 0)
            self.assertIn(shown, out.getvalue())
            self.assertIn("q=plan", out.getvalue())
        meta = server.meta()
        for wanted, message in (("S-nope", "has no named split S-nope; it has S-one, S-two"),
                                ("S-one:val", "has no part val; it has test")):
            with self.subTest(wanted=wanted), self.assertRaisesRegex(loupe.Failure, message):
                loupe.named_split(meta, wanted)
        with self.assertRaisesRegex(loupe.Failure, "has no named splits"):
            loupe.named_split({"title": "plain", "total": 1}, "S-one")
        # A part may contain a colon; the handle ends at the first one.
        colons = {"named_splits": [{"handle": "S", "map": {"parts": {"a:b": 1, "c": 1}}}]}
        self.assertEqual(loupe.named_split(colons, "S:a:b"), "S:a:b")
        record = {"named_splits": [["S", "a:b"]]}
        self.assertTrue(named_splits.matches(record, "S:a:b"))
        self.assertTrue(named_splits.matches(record, "S"))
        self.assertFalse(named_splits.matches(record, "S:a"))


class CoverageNamedSplitTests(unittest.TestCase):
    def test_a_split_holding_every_record_reads_each_records_part(self):
        records = [{"named_splits": [["S", "a" if i % 3 else "b"]]} for i in range(9)]
        self.assertEqual(coverage.named_columns(records),
                         {"S": {"values": ["b", "a"], "codes": [0 if i % 3 == 0 else 1 for i in range(9)]}})

    def test_a_declared_split_that_holds_none_of_the_records_reads_as_empty(self):
        records = {"r0": {"summary": {"label": 1}}, "r1": {"summary": {"label": 0}, "named_splits": [["S-one", "test"]]}}
        meta = {"named_splits": [{"handle": "S-one", "check": {"parts": {"test": 1}}},
                                 {"handle": "S-x", "check": {"parts": {"test": 0, "train": 0}}},
                                 {"handle": "S-broken", "error": "its map file cannot be read"}]}
        table = coverage.tabulate(records, meta)
        self.assertEqual(table["named_splits"], {"S-one": {"values": ["test"], "codes": [-1, 0]},
                                                 "S-x": {"values": ["test", "train"], "codes": [-1, -1]}})


if __name__ == "__main__":
    unittest.main()
