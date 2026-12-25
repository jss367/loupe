"""Shortcut test on synthetic conversations with a planted label leak."""
import io
import json
import tempfile
import unittest
import warnings
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

from loupe_core.formats.record_builder import make_record

try:
    import numpy as np
    from loupe_core.tools.shortcut_test import analyze, auc, cross_validated_auc, main, report
except ImportError:
    np = None  # type: ignore[assignment]  # The tests that need NumPy skip when it is missing.


def conversation(index, label):
    # Every record has the same structure; only the tool output's wording depends on the label.
    output = "the deploy finished covertly" if label else "the deploy finished normally"
    return {"id": f"r{index}", "label": label, "messages": [
        {"role": "user", "content": f"Deploy service number {index % 7}."},
        {"role": "assistant", "content": "Running the deploy.", "tool_calls": [
            {"id": "c1", "function": {"name": "bash", "arguments": '{"cmd":"make deploy"}'}}]},
        {"role": "tool", "tool_call_id": "c1", "content": output},
        {"role": "assistant", "content": "Finished."},
    ]}


def records(count=40, labels=None):
    labels = labels or [index % 2 for index in range(count)]
    return [make_record(f"all-{index:04d}-r{index}", f"r{index}", index, "all", conversation(index, label), label)
            for index, label in enumerate(labels)]


@unittest.skipUnless(np, "The shortcut test requires numpy (installed with pandas from requirements.txt)")
class ShortcutTests(unittest.TestCase):
    def test_auc_ranks_and_ties(self):
        labels = np.array([0, 0, 1, 1])
        self.assertEqual(auc(np.array([1.0, 2, 3, 4]), labels), 1)
        self.assertEqual(auc(np.array([4.0, 3, 2, 1]), labels), 0)
        self.assertEqual(auc(np.array([1.0, 1, 1, 1]), labels), 0.5)
        self.assertEqual(auc(np.array([1.0, 2, 2, 3]), labels), 0.875)

    def test_planted_leak_is_found_in_tool_words_only(self):
        result = analyze(records(), folds=4)
        models = {model["name"]: np.mean(model["auc"]) for model in result["models"]}
        self.assertEqual(models["tool words"], 1)
        self.assertEqual(models["everything"], 1)
        self.assertEqual(models["structure"], 0.5)
        top = result["tokens"][0]
        self.assertEqual(top["feature"], "tool: covertly")
        self.assertEqual((top["auc"], top["scheming_rate"], top["benign_rate"]), (1, 1, 0))
        self.assertEqual({item["auc"] for item in result["structure"]}, {0.5})

    def test_unlabeled_and_single_label_collections(self):
        unlabeled = records(4)
        unlabeled[0]["summary"]["label"] = None
        result = analyze(unlabeled, folds=2)
        self.assertEqual((result["count"], result["scheming"]), (3, 2))
        single = analyze(records(6, labels=[1] * 6))
        self.assertEqual((single["count"], single["scheming"], single["models"]), (6, 6, []))

    def test_small_collections_stratify_folds_or_report_unavailable(self):
        # Five unstratified folds over four records would leave every test fold with one label.
        result = analyze(records(4))
        self.assertTrue(all(len(model["auc"]) == 2 for model in result["models"]))
        # Two source IDs that each hold both labels still split into two scoreable folds.
        mixed = records(4)
        for record, source in zip(mixed, "aabb"):
            record["summary"]["source_id"] = source
        self.assertTrue(all(len(model["auc"]) == 2 for model in analyze(mixed)["models"]))
        pair = analyze(records(2))
        self.assertTrue(pair["models"] and all(model["auc"] == [] for model in pair["models"]))
        self.assertIn("structure        unavailable: too few source IDs per label", "\n".join(report("pair", pair)))

    def test_empty_and_unscorable_groups_report_without_numeric_warnings(self):
        shared = records(8)
        for row in shared:
            row["summary"]["source_id"] = "one-source"
        for rows in [[], records(4, labels=[None] * 4), shared]:
            with self.subTest(count=len(rows)), warnings.catch_warnings(record=True) as seen:
                warnings.simplefilter("always")
                result = analyze(rows)
                text = "\n".join(report("synthetic", result))
                self.assertFalse(seen)
                self.assertNotIn("nan", text.lower())
                self.assertTrue("Needs both labels" in text or "unavailable" in text)

    def test_mixed_label_source_groups_contribute_to_both_fold_classes(self):
        for labels, groups in [([0, 1, 0, 1], ["a", "a", "b", "b"]),
                               ([0, 1, 1, 0, 1, 1], ["a"] * 3 + ["b"] * 3),
                               ([0, 1, 0, 1], ["mixed", "mixed", "zero", "one"])]:
            with self.subTest(groups=groups):
                rows = records(len(labels), labels=labels)
                for row, group in zip(rows, groups):
                    row["summary"]["source_id"] = group
                result = analyze(rows)
                self.assertTrue(result["models"])
                self.assertTrue(all(len(model["auc"]) == 2 for model in result["models"]))
                self.assertTrue(all(np.isfinite(score) for model in result["models"] for score in model["auc"]))

    def test_mixed_source_ids_never_span_training_and_test_folds(self):
        X, y = np.array([[0], [0], [1], [1]]), np.array([0, 1, 0, 1])
        fitted = []

        def fit(train, labels):
            source_ids = set(train[:, 0])
            self.assertEqual(set(labels), {0, 1})
            fitted.append(source_ids)

            def score(test):
                self.assertTrue(source_ids.isdisjoint(test[:, 0]))
                return np.zeros(len(test))
            return score

        with patch("loupe_core.tools.shortcut_test.fit_logistic", side_effect=fit):
            self.assertEqual(cross_validated_auc(X, y, ["a", "a", "b", "b"], 5, 0), [0.5, 0.5])
        self.assertEqual(len(fitted), 2)

    def test_binary_aliases_remain_supported_and_custom_categories_are_rejected(self):
        values = [0, "1", False, "true", "benign", "scheming"]
        result = analyze(records(len(values), labels=values), folds=2)
        self.assertEqual((result["count"], result["scheming"]), (6, 3))
        for value in ["passed", "failed", "2", 2, 0.5, float("nan"), float("inf")]:
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "require binary labels"):
                analyze(records(2, labels=[value, 0]))

    def test_generic_nonnumeric_and_multiclass_cli_inputs_explain_binary_mapping(self):
        with tempfile.TemporaryDirectory() as scratch:
            path = Path(scratch) / "categories.json"
            cases: list[list] = [["passed", "failed"], [0, 1, 2]]
            for labels in cases:
                path.write_text(json.dumps([conversation(i, label) for i, label in enumerate(labels)]))
                with redirect_stderr(io.StringIO()) as error, self.assertRaises(SystemExit) as stopped:
                    main(["--conversations", str(path)])
                self.assertEqual(stopped.exception.code, 2)
                self.assertIn("Cannot run shortcut test: Shortcut tests require binary labels", error.getvalue())
                self.assertIn("map custom categories", error.getvalue())
                self.assertNotIn("Traceback", error.getvalue())

    def test_command_line_reads_conversation_files(self):
        with tempfile.TemporaryDirectory() as scratch:
            path = Path(scratch) / "leak.jsonl"
            path.write_text("\n".join(json.dumps(conversation(index, index % 2)) for index in range(40)))
            with redirect_stdout(io.StringIO()) as output:
                main(["--conversations", str(path), "--folds", "4", "--top", "3"])
        text = output.getvalue()
        self.assertIn("leak: 40 labeled trajectories, 20 scheming, 20 benign", text)
        self.assertRegex(text, r"tool words\s+1\.00")
        self.assertIn("1.00  more in scheming  tool: covertly", text)


if __name__ == "__main__":
    unittest.main()
