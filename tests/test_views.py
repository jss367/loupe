"""Pinned datasets keep immutable snapshots, including when the shared reader moves on."""
import tempfile
import unittest
from pathlib import Path

from loupe_core.server.app import EMPTY_META, make_handler
from loupe_core.server.brief import dataset_binding
from loupe_core.server.recent import Recents, open_source, source_id

from loupe_core.server.views import Views


class ViewTests(unittest.TestCase):
    def setUp(self):
        self.views = Views(limit=2)
        self.records: dict = {"a": {}, "b": {}, "c": {}}
        self.source: dict = {"collection": (self.records, {"revision": "r1", "files_version": 4}, "source", {})}
        self.selection = {"collection": "source", "revision": "r1", "name": "Sample", "investigation": "id", "ids": ["c", "a"]}

    def test_order_and_full_collection_survive_a_dataset_switch(self):
        key = self.views.create(self.source, self.selection)
        self.source["collection"] = {}, {}, "new", {}
        view = self.views.find(key)
        records, meta, ident, _ = view["collection"]
        self.assertEqual(list(records), ["c", "a"])
        self.assertIs(records["a"], self.records["a"])
        self.assertNotIn("files_version", meta)
        self.assertEqual(meta["scope"]["whole_total"], 3)
        full = self.views.create(view, {"collection": ident, "revision": "r1"})
        self.assertIs(self.views.find(full)["collection"][0], self.records)

    def test_invalid_and_stale_membership_is_rejected(self):
        change: dict
        for change in ({"ids": []}, {"ids": ["a", "a"]}, {"ids": ["gone"]}, {"ids": [1]},
                       {"revision": "r2"}, {"collection": "new"}, {"name": ""}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.views.create(self.source, {**self.selection, **change})

    def test_oldest_unused_view_expires_without_falling_back_to_the_current_dataset(self):
        first, second = [self.views.create(self.source, self.selection) for _ in range(2)]
        self.assertIsNotNone(self.views.find(first))
        self.views.create(self.source, self.selection)
        self.assertIsNone(self.views.find(second))
        self.assertIsNotNone(self.views.find(first))

    def test_recover_local_file_after_restart_without_switching_the_shared_reader(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            path = root / "synthetic.jsonl"
            path.write_text('{"id":"one","messages":[{"role":"user","content":"First"}]}\n')
            source = {"kind": "location", "location": str(path)}
            recents = Recents(root / "recent.json")
            recents.add("datasets", source, "Synthetic")
            records, meta = open_source(source, [], root)
            request = {**self.selection, "action": "recover", "recent": source_id(source),
                       "ids": list(records), "revision": meta["revision"], "binding": dataset_binding(records, meta["revision"])}

            def recover():
                handler = make_handler(meta=EMPTY_META, recents=recents, data_dir=root)
                route = handler.__new__(handler)
                result = route.pin_view(route.state.current.copy(), request.copy())
                self.assertFalse(route.state.current["collection"][0])
                return route.state.views.find(result["view"])["collection"][0]

            self.assertEqual(list(recover()), list(records))
            with path.open("a") as out:
                out.write('{"id":"two","messages":[{"role":"user","content":"Second"}]}\n')
            with self.assertRaises(ValueError):
                recover()
            path.unlink()
            with self.assertRaises(ValueError):
                recover()
