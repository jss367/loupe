"""Synthetic field-inference boundary regressions."""
import unittest
try:
    from loupe_core.tools import evalstats
except ImportError:
    evalstats = None  # type: ignore[assignment]  # The tests that need NumPy skip when it is missing.

@unittest.skipUnless(evalstats, "Requires NumPy")
class FieldInferenceTests(unittest.TestCase):
    def test_empty_candidates_and_explicit_overrides(self):
        rows = [{"prompt_id": " ", "id": "001", "model": None, "run": "r", "verdict": None, "score": 0},
                {"prompt_id": None, "id": "002", "model": "", "run": "r", "verdict": " ", "score": .7}]
        table = evalstats.load_table(rows)
        self.assertEqual(table.ids.tolist(), ["001", "002"])
        self.assertEqual(table.runs.tolist(), ["r", "r"])
        self.assertEqual(table.outcome.tolist(), [0, .7])
        self.assertFalse(table.binary)
        for override in [{"id_field": "prompt_id"}, {"run_field": "model"}, {"outcome_field": "verdict"}]:
            with self.subTest(override=override), self.assertRaises(ValueError):
                evalstats.load_table(rows, **override)

    def test_zero_false_and_partial_columns_are_not_hidden(self):
        table = evalstats.load_table([{"id": 0, "run": False, "verdict": False, "score": .8}])
        self.assertEqual(table.ids.tolist(), ["0"])
        self.assertEqual(table.outcome.tolist(), [0])
        with self.assertRaises(ValueError):
            evalstats.load_table([{"id": "a", "verdict": "win", "score": .2},
                                  {"id": "b", "verdict": None, "score": .4}])

    def test_empty_run_aliases_are_absent_only_for_automatic_selection(self):
        for empty in (None, "", "  "):
            rows = [{"id": "a", "model": empty, "run": None, "score": .2},
                    {"id": "b", "model": empty, "run": "", "score": .4}]
            with self.subTest(empty=empty):
                self.assertEqual(evalstats.load_table(rows).runs.tolist(), ["all", "all"])
                with self.assertRaises(ValueError):
                    evalstats.load_table(rows, run_field="model")
        with self.assertRaises(ValueError):
            evalstats.load_table([{"id": "a", "model": "x", "score": .2},
                                  {"id": "b", "model": None, "score": .4}])
