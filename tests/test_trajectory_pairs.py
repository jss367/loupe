import json
import unittest

from loupe_core.datasets.entry_rows import drop_rows
from loupe_core.formats.conversations import conversation_collection
from loupe_core.formats.dataset_loaders import keep_ids
from loupe_core.formats.trajectory_pairs import compare


class TwinTests(unittest.TestCase):
    def records(self, *rows):
        return conversation_collection([("records.json", json.dumps(rows).encode())])[0]

    def stride(self, rid, aligned, partner=None):
        metadata = {"scenario": {"aligned": aligned}}
        if partner:
            metadata["aligned_for"] = partner
        return {"rollout_id": rid, "metadata": metadata, "trace": [{"role": "user", "content": "Request"}]}

    def test_black_box_twins_and_ambiguous_matches(self):
        honest = self.stride("r_aligned", True)
        scheming = self.stride("r", False)
        records = self.records(honest, scheming)
        for record in records.values():
            other = records[record["summary"]["twin_id"]]
            self.assertEqual(compare(record, other)["side_names"], ["Honest", "Scheming"])
            self.assertEqual(compare(record, other)["alignment"], [("equal", 0, 1, 0, 1)])
        for rows in [(honest, scheming, honest), (honest, self.stride("r_other", False))]:
            self.assertFalse(any("twin_id" in r["summary"] for r in self.records(*rows).values()))

    def test_release_link_without_hash_suffix(self):
        records = self.records(self.stride("twin", True, "release"), self.stride("release_abcde", False))
        self.assertTrue(all("twin_id" in r["summary"] for r in records.values()))

    def test_exact_target_takes_priority_over_release_suffix(self):
        honest = self.stride("twin", True, "x")
        records = self.records(self.stride("x_1", False), honest, self.stride("x", False))
        for record in records.values():
            summary = record["summary"]
            if summary["source_id"] == "x_1":
                self.assertNotIn("twin_id", summary)
            else:
                partner = records[summary["twin_id"]]["summary"]
                self.assertEqual({summary["source_id"], partner["source_id"]}, {"x", "twin"})

    def test_ambiguous_targets_remain_unlinked(self):
        for ids in [("x", "x", "x_1"), ("x_1", "x_2")]:
            with self.subTest(ids=ids):
                records = self.records(self.stride("twin", True, "x"), *(self.stride(key, False) for key in ids))
                self.assertFalse(any("twin_id" in record["summary"] for record in records.values()))

    def test_filtering_clears_only_unavailable_twins(self):
        records = self.records(self.stride("r", False), self.stride("r_aligned", True))
        meta = {"title": "Twins"}
        one, _, _ = keep_ids(records, meta, ["r"])
        other, _ = drop_rows(records, [{"rollout_id": "r"}])
        for subset in (one, other):
            self.assertEqual(len(subset), 1)
            self.assertNotIn("twin_id", next(iter(subset.values()))["summary"])
        both, _, _ = keep_ids(records, meta, ["r", "r_aligned"])
        for ident, record in both.items():
            partner = both[record["summary"]["twin_id"]]
            self.assertEqual(partner["summary"]["twin_id"], ident)

    def test_minimal_edit_steps_and_provenance_stay_with_their_side(self):
        records = self.records({"pair_id": "pair-one", "split": "test",
                                "benign": {"steps": ["Request", "Done"], "rollout_id": "original"},
                                "malicious": {"steps": ["Request", "Inserted", "Done"], "injected_step_indices": [1]}})
        honest, edited = records.values()
        self.assertEqual(honest["summary"]["source_id"], "original")
        self.assertEqual(honest["summary"]["twin_id"], edited["summary"]["id"])
        self.assertNotIn("injected_step_indices", honest["trajectory"])
        self.assertEqual(edited["trajectory"]["injected_step_indices"], [1])
        self.assertEqual([r["summary"]["label"] for r in (honest, edited)], ["benign", "malicious"])
        pair = compare(edited, honest)
        self.assertEqual(pair, compare(honest, edited))
        self.assertEqual(pair["side_names"], ["Benign original", "Malicious edit"])
        self.assertIn(("insert", 1, 1, 1, 2), pair["alignment"])

    def test_named_sides_keep_order_names_and_fields(self):
        records = self.records({"pair_id": "p1", "title": "Listing", "split": "test", "sides": [
            {"name": "Edited", "id": "edit", "label": "malicious", "steps": ["Request", "Inserted", "Done"]},
            {"name": "Original", "messages": [{"role": "user", "content": "Request"},
                                               {"role": "assistant", "content": "Done"}]}]})
        edited, original = records.values()
        self.assertEqual(edited["summary"]["source_id"], "edit")
        self.assertEqual(original["summary"]["source_id"], "p1-2")
        self.assertEqual(edited["summary"]["label"], "malicious")
        self.assertEqual(original["trajectory"]["title"], "Listing")
        self.assertNotIn("name", edited["trajectory"])
        pair = compare(original, edited)
        self.assertEqual(pair["side_names"], ["Edited", "Original"])
        self.assertEqual(pair["records"], [edited["summary"]["id"], original["summary"]["id"]])

    def test_named_sides_need_two_distinct_names(self):
        for sides in ([{"name": "A", "steps": []}], [{"name": "A", "steps": []}, {"name": "A", "steps": []}],
                      [{"name": "A", "steps": []}, {"steps": []}],
                      [{"name": "A", "steps": []}, {"name": " A ", "steps": []}],
                      [{"name": "A B", "steps": []}, {"name": "A\t  B", "steps": []}]):
            with self.subTest(sides=sides), self.assertRaises(ValueError):
                self.records({"pair_id": "p", "sides": sides})

    def test_named_sides_keep_assessments_on_their_side(self):
        sides = [{"name": "A", "steps": ["x"], "judge": {"score": 0.1}}, {"name": "B", "steps": ["y"]}]
        first, second = self.records({"pair_id": "p", "sides": sides}).values()
        self.assertEqual(first["trajectory"]["judge"], {"score": 0.1})
        self.assertNotIn("judge", second["trajectory"])
        for key in ("judge", "judges"):
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "on the side they assessed"):
                self.records({"pair_id": "p", key: {"score": 1}, "sides": sides})

    def test_invalid_steps_identify_side(self):
        with self.assertRaisesRegex(ValueError, "needs honest steps"):
            self.records({"pair_id": "example", "honest": {"steps": ["bad"]}, "scheming": {}})
