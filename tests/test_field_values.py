"""Field values that a catalog count records for the coverage heatmap, and the route that sums them; synthetic data only."""
import gzip
import io
import json
import tempfile
import threading
import unittest
from contextlib import redirect_stdout
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.request import ProxyHandler, Request, build_opener

from loupe_core.datasets import counting
from loupe_core.datasets import field_values
from loupe_core.datasets import opening
from loupe_core.datasets.catalog import Catalog
from loupe_core.datasets.field_values import DATASET_AXIS, entry_key, field_axis, field_columns, heatmap, read_table, table_path
from loupe_core.server.app import EMPTY_META, make_handler

MESSAGES = [{"role": "user", "content": "Review the plan."}, {"role": "assistant", "content": "Reviewed."}]
NO_TOKENS = (None, "no token counts: test")


def write_rows(path, rows):
    path.write_text("".join(json.dumps({"messages": MESSAGES, **row}) + "\n" for row in rows))


def summaries(*fields_list, label=None):
    return {str(i): {"summary": {"split": "all", "label": label, **({"fields": fields} if fields else {})}}
            for i, fields in enumerate(fields_list)}


class FieldColumnTests(unittest.TestCase):
    def test_short_categorical_fields_are_stored_by_column_with_codes(self):
        records = summaries({"agent": "alpha", "turns": 3, "flag": True}, {"agent": "beta", "turns": 3}, {"turns": 4, "flag": False})
        columns = field_columns(records, {})
        self.assertEqual(columns["agent"], {"values": ["alpha", "beta"], "codes": [0, 1, -1]})
        self.assertEqual(columns["turns"], {"values": ["3", "4"], "codes": [0, 0, 1]})
        self.assertEqual(columns["flag"], {"values": ["true", "false"], "codes": [0, -1, 1]})
        # The split and the label are always axes, even when no record has a label.
        self.assertEqual(columns["split"], {"values": ["all"], "codes": [0, 0, 0]})
        self.assertEqual(columns["label"], {"values": [], "codes": [-1, -1, -1]})

    def test_labels_use_their_names_and_free_text_identifiers_and_measures_are_left_out(self):
        many = [{"note": None if i == 0 else "short", "key": f"k{i}", "score": i / 10, "group": f"g{i % 3}"} for i in range(20)]
        records = summaries(*many, label=1)
        columns = field_columns(records, {"label_names": {"1": "unsafe"}})
        self.assertEqual(columns["label"]["values"], ["unsafe"])
        # Long text is free text, every key differs, and twenty different scores are a measure.
        self.assertEqual(sorted(columns), ["group", "label", "split"])
        # A field with many values is still a category up to the limit, once some values repeat.
        with patch.object(field_values, "MAX_VALUES", 2):
            self.assertNotIn("group", field_columns(records, {}))

    def test_a_table_round_trips_and_a_damaged_or_other_version_reads_as_none(self):
        with tempfile.TemporaryDirectory() as scratch:
            key = ("runs.jsonl", "sha256:1", None, "null", "null")
            path = table_path(scratch, key)
            written = field_values.write_table(path, key, summaries({"agent": "alpha"}, {"agent": "alpha"}), {})
            self.assertEqual(read_table(path, key), written)
            self.assertIsNone(read_table(path, ("runs.jsonl", "sha256:2", None, "null", "null")))
            table = json.loads(gzip.decompress(path.read_bytes()))
            table["fields"]["agent"]["codes"] = [0, 5]
            path.write_bytes(gzip.compress(json.dumps(table).encode()))
            self.assertIsNone(read_table(path, key))
            path.write_bytes(b"not gzip")
            self.assertIsNone(read_table(path, key))


class CountTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.cache = self.root / "cache"
        self.catalog = Catalog(self.root / "datasets.yaml")
        write_rows(self.root / "first.jsonl", [{"id": "a", "label": "ok", "agent": "alpha", "topic": "files"},
                                               {"id": "b", "label": "bad", "agent": "alpha", "topic": "network"},
                                               {"id": "c", "label": "ok", "agent": "beta"}])
        write_rows(self.root / "second.jsonl", [{"id": "d", "label": "ok", "agent": "beta", "topic": "files"},
                                                {"id": "e", "label": "ok", "topic": "files"}])
        for name in ("first", "second"):
            self.catalog.save(self.catalog.listing()["version"], None, {"name": name, "location": name + ".jsonl"}, False)

    def count(self, name):
        with patch.object(counting, "token_counter", return_value=NO_TOKENS), redirect_stdout(io.StringIO()):
            return self.catalog.count(name, self.cache)

    def entries(self):
        return {entry["name"]: entry for entry in self.catalog.read()[1]["datasets"]}

    def test_a_count_records_field_values_and_the_heatmap_sums_them_across_datasets(self):
        self.count("first")
        result = heatmap(self.entries(), ["first", "second"], "agent", "topic", self.cache, self.root)
        # The second dataset is not counted yet, so it is left out and named.
        self.assertEqual((result["datasets"], result["uncounted"], result["missing"]), ([{"name": "first", "examples": 3}], ["second"], []))
        self.assertEqual(sorted(result["cells"]), [["alpha", "files", 1], ["alpha", "network", 1], ["beta", "", 1]])
        self.count("second")
        result = heatmap(self.entries(), ["first", "second"], "agent", "topic", self.cache, self.root)
        self.assertEqual(sorted(result["cells"]), [["", "files", 1], ["alpha", "files", 1], ["alpha", "network", 1], ["beta", "", 1], ["beta", "files", 1]])
        self.assertEqual([field["name"] for field in result["fields"]], ["label", "split", "agent", "topic"])
        self.assertEqual(result["fields"][2], {"name": "agent", "datasets": 2})
        # The catalog dataset itself can be an axis.
        by_dataset = heatmap(self.entries(), ["first", "second"], DATASET_AXIS, "label", self.cache, self.root)
        self.assertEqual(sorted(by_dataset["cells"]), [["first", "bad", 1], ["first", "ok", 2], ["second", "ok", 2]])
        # Without two fields the reply lists the fields and the datasets only.
        self.assertNotIn("cells", heatmap(self.entries(), ["first"], "agent", "", self.cache, self.root))
        self.assertEqual(result["folded"], {"rows": 0, "columns": 0})

    def test_an_axis_with_too_many_values_is_folded_before_the_reply(self):
        write_rows(self.root / "first.jsonl", [{"id": str(i), "agent": "alpha", **({"topic": topic} if topic else {})}
                                               for i, topic in enumerate(["c", "c", "c", "b", "b", "a", None])])
        self.count("first")
        with patch.object(field_values, "MAX_AXIS", 2):
            result = heatmap(self.entries(), ["first"], "topic", "agent", self.cache, self.root)
        # The most common value stays, the two others share one Other cell, and records without a value stay apart.
        self.assertCountEqual(result["cells"], [["c", "alpha", 3], [None, "alpha", 3], ["", "alpha", 1]])
        self.assertEqual(result["folded"], {"rows": 2, "columns": 0})

    def test_a_dataset_counted_before_field_values_is_listed_and_counting_it_again_loads_it_once(self):
        self.count("first")
        entry = self.entries()["first"]
        table_path(self.cache, entry_key(entry)).unlink()
        self.assertEqual(heatmap(self.entries(), ["first"], "agent", "topic", self.cache, self.root)["missing"], ["first"])
        opened, open_entry = [], opening.open_entry

        def counting_open(*args):
            opened.append(args[0]["name"])
            return open_entry(*args)
        with patch.object(opening, "open_entry", counting_open):
            self.count("first")
            self.count("first")
        self.assertEqual(opened, ["first"])
        self.assertEqual(heatmap(self.entries(), ["first"], "agent", "topic", self.cache, self.root)["missing"], [])

    def test_the_file_follows_the_version_and_drop_rules_the_stats_describe(self):
        self.count("first")
        before = entry_key(self.entries()["first"])
        text = self.catalog.path.read_text().replace("name: first\n", "name: first\n  drop:\n  - agent: beta\n", 1)
        self.catalog.path.write_text(text)
        # The stats no longer describe the entry, so the dataset is uncounted until it is counted again.
        self.assertEqual(heatmap(self.entries(), ["first"], "agent", "topic", self.cache, self.root)["uncounted"], ["first"])
        self.count("first")
        self.assertNotEqual(entry_key(self.entries()["first"]), before)
        result = heatmap(self.entries(), ["first"], "agent", "topic", self.cache, self.root)
        self.assertEqual(sorted(result["cells"]), [["alpha", "files", 1], ["alpha", "network", 1]])

    def test_fields_added_from_a_table_are_axes_and_a_changed_table_needs_a_new_count(self):
        (self.root / "labels.csv").write_text("id,theme\na,storage\nb,storage\nc,access\n")
        text = self.catalog.path.read_text().replace("name: first\n", "name: first\n  fields:\n    file: labels.csv\n    key: id\n"
                                                    "    columns: [theme]\n", 1)
        self.catalog.path.write_text(text)
        self.count("first")
        result = heatmap(self.entries(), ["first"], "theme", "agent", self.cache, self.root)
        self.assertEqual(sorted(result["cells"]), [["access", "beta", 1], ["storage", "alpha", 2]])
        (self.root / "labels.csv").write_text("id,theme\na,storage\nb,access\nc,access\n")
        self.assertEqual(heatmap(self.entries(), ["first"], "theme", "agent", self.cache, self.root)["uncounted"], ["first"])
        self.count("first")
        result = heatmap(self.entries(), ["first"], "theme", "agent", self.cache, self.root)
        self.assertEqual(sorted(result["cells"]), [["access", "alpha", 1], ["access", "beta", 1], ["storage", "alpha", 1]])

    def test_a_record_field_named_like_the_dataset_axis_is_its_own_axis(self):
        write_rows(self.root / "first.jsonl", [{"id": "a", "label": "ok", "@dataset": "upstream"},
                                               {"id": "b", "label": "ok", "@dataset": "upstream"},
                                               {"id": "c", "label": "bad", "@dataset": "mirror"}])
        self.count("first")
        result = heatmap(self.entries(), ["first"], field_axis("@dataset"), "label", self.cache, self.root)
        self.assertIn("@dataset", [field["name"] for field in result["fields"]])
        self.assertEqual(sorted(result["cells"]), [["mirror", "bad", 1], ["upstream", "ok", 2]])
        by_dataset = heatmap(self.entries(), ["first"], DATASET_AXIS, "label", self.cache, self.root)
        self.assertEqual(sorted(by_dataset["cells"]), [["first", "bad", 1], ["first", "ok", 2]])


class RouteTests(unittest.TestCase):
    def test_the_route_answers_for_the_named_datasets(self):
        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch)
            write_rows(root / "runs.jsonl", [{"id": "a", "agent": "alpha"}, {"id": "b", "agent": "alpha"}, {"id": "c", "agent": "beta"}])
            listed = Catalog(root / "datasets.yaml")
            listed.save(listed.listing()["version"], None, {"name": "runs", "location": "runs.jsonl"}, False)
            with patch.object(counting, "token_counter", return_value=NO_TOKENS), redirect_stdout(io.StringIO()):
                listed.count("runs", root / "cache")
            server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler({}, meta=EMPTY_META, catalogs=[listed], data_dir=root / "cache"))
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                result = post_heatmap(server, {"names": ["runs", "unknown"], "rows": "agent", "columns": "@dataset"})
                # Names that would overflow a request line still arrive, since they go in the body.
                many = post_heatmap(server, {"names": ["runs", *("x" * 200 + str(i) for i in range(500))], "rows": "agent", "columns": "label"})
            finally:
                server.shutdown()
                server.server_close()
                thread.join()
        self.assertEqual(result["datasets"], [{"name": "runs", "examples": 3}])
        self.assertEqual(sorted(result["cells"]), [["alpha", "runs", 2], ["beta", "runs", 1]])
        self.assertEqual(many["datasets"], [{"name": "runs", "examples": 3}])


def post_heatmap(server, body):
    """The heatmap route's reply to body, posted as the catalog page posts it."""
    origin = f"http://127.0.0.1:{server.server_port}"
    request = Request(f"{origin}/api/catalog/heatmap", data=json.dumps(body).encode(), method="POST",
                      headers={"Content-Type": "application/json", "Origin": origin, "X-Loupe-Open": "1"})
    with build_opener(ProxyHandler({})).open(request) as response:
        return json.load(response)


if __name__ == "__main__":
    unittest.main()
