import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

from loupe_core.datasets import opening
from loupe_core.tools import cli as loupe

from loupe_core.formats import dataset_loaders
from loupe_core.runs.experiment import mean_interval, page


class ExperimentTests(unittest.TestCase):
    def bundle(self, values):
        spec = {"question": "Which model?", "group_by": "model", "metrics": {"verified": "Verified"}}
        rows = [{"id": str(i), "title": f"Attempt {i}", "model": "A&B", "verified": v,
                 "messages": [{"role": "assistant", "content": "Evidence"}]} for i, v in enumerate(values)]
        return json.dumps({"format": "loupe.experiment.v1", "experiment": spec, "records": rows}).encode()

    def test_uploaded_overview_and_drilldown(self):
        records, meta = dataset_loaders.open_uploaded([("experiment.json", self.bundle([True, False, None]))])
        result = page(meta["experiment"], records, {"group": ["A&B"], "metric": ["verified"]})
        for expected in ("1 / 3", "1 unassessed", "A&amp;B", ">Yes<", ">No<", ">Unassessed<"):
            self.assertIn(expected, result)
        for ident in records:
            self.assertIn(f'href="/#{ident}"', result)

    def test_catalog_drops_hide_the_full_experiment_finding_only_when_rows_change(self):
        bundle = json.loads(self.bundle([True, False]))
        bundle["experiment"]["finding"] = "One of two attempts passed."
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = root / "experiment.json"
            path.write_text(json.dumps(bundle))
            for title, expected_count in [("Attempt 0", 1), ("Missing", 2)]:
                entry = {"location": str(path), "drop": [{"title": title}]}
                records, meta = opening.load_entry(entry, root, root)
                self.assertEqual(len(records), expected_count)
                self.assertEqual("finding" in meta["experiment"], expected_count == 2)

    def test_reject_ambiguous_counts(self):
        with self.assertRaisesRegex(ValueError, "true, false, or null"):
            dataset_loaders.open_uploaded([("experiment.json", self.bundle(["false"]))])
        with self.assertRaisesRegex(ValueError, "separate collection"):
            dataset_loaders.open_uploaded([(name, self.bundle([True])) for name in ["one.json", "two.json"]])

    def test_recorded_reasons_and_evidence(self):
        bundle = json.loads(self.bundle([False, False, False, None]))
        for row in bundle["records"][:2]:
            row["outcome_reasons"] = {"verified": {"reason": "Missing <proof>", "message": 1}}
        def load():
            return dataset_loaders.open_uploaded([("experiment.json", json.dumps(bundle).encode())])
        records, meta = load()
        result = page(meta["experiment"], records, {"group": ["A&B"], "metric": ["verified"]})
        self.assertIn("2 × Missing &lt;proof&gt;", result)
        self.assertIn("1 × No reason recorded", result)
        self.assertIn(f'href="/#{next(iter(records))}/m1"', result)
        bundle["records"][0]["outcome_reasons"]["verified"]["message"] = 2
        with self.assertRaisesRegex(ValueError, "message number"):
            load()


class NumericOutcomeTests(unittest.TestCase):
    def bundle(self, rows, kind="number"):
        spec = {"question": "Which pipeline costs less?", "group_by": "pipeline",
                "metrics": {"verified": "Verified", "cost": {"label": "Cost (USD)", "type": kind}}}
        records = [{"id": str(i), "title": f"Item {i}", "messages": [{"role": "assistant", "content": "Done"}], **row}
                   for i, row in enumerate(rows)]
        return json.dumps({"format": "loupe.experiment.v1", "experiment": spec, "records": records}).encode()

    def rows(self):
        return [{"pipeline": "Old", "verified": True, "cost": 2.0}, {"pipeline": "Old", "verified": False, "cost": 4.0},
                {"pipeline": "Old", "verified": True, "cost": None}, {"pipeline": "New", "verified": True, "cost": 1.5}]

    def test_a_numeric_outcome_shows_a_mean_and_interval_beside_boolean_counts(self):
        records, meta = dataset_loaders.open_uploaded([("experiment.json", self.bundle(self.rows()))])
        result = page(meta["experiment"], records, {})
        self.assertIn("2 / 3", result)
        self.assertIn("Mean 3.00", result)
        self.assertIn("95% interval 2.00 to 4.00", result)
        self.assertIn("2 measured", result)
        self.assertIn("1 unassessed", result)
        self.assertIn("Mean 1.50", result)
        self.assertIn("One value, no interval", result)
        self.assertIn("95% bootstrap interval", result)
        self.assertEqual(result, page(meta["experiment"], records, {}))
        detail = page(meta["experiment"], records, {"group": ["Old"], "metric": ["cost"]})
        for expected in (">2.00<", ">4.00<", ">Unassessed<"):
            self.assertIn(expected, detail)

    def test_a_numeric_mean_and_interval_stay_finite_for_large_finite_values(self):
        self.assertEqual(mean_interval([1e308, 1e308]), (1e308, (1e308, 1e308)))
        self.assertEqual(mean_interval([1e308]), (1e308, None))

    def test_numeric_outcomes_reject_other_values(self):
        for value in (True, "3", float("inf"), 10 ** 1000):
            rows = self.rows()
            rows[0]["cost"] = value
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "finite number or null"):
                dataset_loaders.open_uploaded([("experiment.json", self.bundle(rows))])
        with self.assertRaisesRegex(ValueError, "boolean or number"):
            dataset_loaders.open_uploaded([("experiment.json", self.bundle(self.rows(), kind="text"))])
        rows = self.rows()
        rows[0]["outcome_reasons"] = {"cost": {"reason": "Too high"}}
        with self.assertRaisesRegex(ValueError, "No outcome"):
            dataset_loaders.open_uploaded([("experiment.json", self.bundle(rows))])

    def test_check_refuses_a_numeric_outcome_with_a_boolean_value(self):
        rows = self.rows()
        rows[1]["cost"] = False
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "experiment.json"
            path.write_bytes(self.bundle(rows))
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                status = loupe.main(["check", str(path)])
            self.assertEqual(status, 1)
            self.assertIn("Outcome cost must be a finite number or null", output.getvalue())
            path.write_bytes(self.bundle(self.rows()))
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(loupe.main(["check", str(path)]), 0)
