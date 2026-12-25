"""Covariate breakdown and paired comparison on synthetic judged results."""
import gzip
import io
import json
import math
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from contextlib import redirect_stderr, redirect_stdout
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

from loupe_core.formats.record_builder import make_record
from loupe_core.server.app import make_handler

try:
    import numpy as np
    from loupe_core.tools import evalstats
except ImportError:
    np = None  # type: ignore[assignment]  # The tests that need NumPy skip when it is missing.


def results(true_effect=0.0, slope=1.2, prompts=1500, seed=1):
    """Run b writes about twice as much as run a. Win probability depends on length ratio and a run effect."""
    rng = np.random.default_rng(seed)
    rows = []
    for index in range(prompts):
        reference = float(rng.integers(80, 400))
        length_a = reference * math.exp(rng.normal(0, 0.3))
        length_b = length_a * 2 * math.exp(rng.normal(0, 0.2))
        category = ("qa", "writing", "code")[index % 3]
        for run, length, effect in (("a", length_a, 0.0), ("b", length_b, true_effect)):
            p = 1 / (1 + math.exp(-(slope * math.log(length / reference) + effect)))
            verdict = "win" if rng.random() < p else "loss"
            rows.append({"prompt_id": f"p{index}", "category": category, "model": run, "output_tokens": round(length),
                         "reference_tokens": reference, "verdict": verdict})
    return rows


@unittest.skipUnless(np, "The covariate breakdown requires numpy (installed with pandas from requirements.txt)")
class ReadingTests(unittest.TestCase):
    def test_columns_are_sorted_into_covariates_attributes_and_groups(self):
        table = evalstats.load_table(results(prompts=60))
        self.assertEqual(list(table.covariates), ["output_tokens"])
        self.assertEqual(list(table.attributes), ["reference_tokens"])
        self.assertEqual(list(table.groups), ["category"])
        self.assertEqual(table.run_order, ["a", "b"])
        self.assertTrue(table.binary)

    def test_outcomes_accept_words_booleans_and_scores(self):
        rows = [{"id": "1", "run": "x", "result": "win"}, {"id": "2", "run": "x", "result": "tie"},
                {"id": "3", "run": "x", "result": "fail"}, {"id": "4", "run": "x", "result": True}]
        self.assertEqual(evalstats.load_table(rows).outcome.tolist(), [1.0, 0.5, 0.0, 1.0])
        scores = evalstats.load_table([{"id": "1", "score": 7.5}, {"id": "2", "score": 3}])
        self.assertEqual(scores.outcome.tolist(), [7.5, 3.0])
        self.assertFalse(scores.binary)
        with self.assertRaisesRegex(ValueError, "Cannot read 'maybe'"):
            evalstats.load_table([{"id": "1", "verdict": "maybe"}])

    def test_unclear_fields_and_duplicates_are_reported(self):
        with self.assertRaisesRegex(ValueError, "prompt ID"):
            evalstats.load_table([{"name": "x", "verdict": "win"}])
        with self.assertRaisesRegex(ValueError, "more than once"):
            evalstats.load_table([{"id": "1", "model": "a", "verdict": "win"}, {"id": "1", "model": "a", "verdict": "loss"}])
        with self.assertRaisesRegex(ValueError, "No outcome field named 'nope'"):
            evalstats.load_table([{"id": "1", "verdict": "win"}], outcome_field="nope")

    def test_duplicate_detection_is_linear(self):
        import time
        count = 40000
        ids = [str(i) for i in range(count)] + [str(count - 1)]
        started = time.monotonic()
        with self.assertRaisesRegex(ValueError, "Prompt .39999. appears more than once"):
            evalstats.Table(ids, ["a"] * len(ids), [1.0] * len(ids), {}, {}, {})
        self.assertLess(time.monotonic() - started, 2)

    def test_rows_missing_an_id_or_run_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "Row 2 has no value for 'id'"):
            evalstats.load_table([{"id": "1", "run": "a", "verdict": "win"}, {"id": None, "run": "b", "verdict": "win"}])
        with self.assertRaisesRegex(ValueError, "Row 1 has no value for 'run'"):
            evalstats.load_table([{"id": "1", "run": "", "verdict": "win"}], run_field="run")

    def test_json_and_csv_files_are_read(self):
        rows = results(prompts=5)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "r.jsonl").write_text("\n".join(json.dumps(r) for r in rows))
            (root / "r.json").write_text(json.dumps({"rows": rows}))
            (root / "r.csv").write_text("prompt_id,model,verdict,output_tokens\np1,a,win,100\np1,b,loss,\n")
            self.assertEqual(evalstats.read_rows(root / "r.jsonl"), rows)
            self.assertEqual(evalstats.read_rows(root / "r.json"), rows)
            (root / "r.ndjson").write_text((root / "r.jsonl").read_text())
            self.assertEqual(evalstats.read_rows(root / "r.ndjson"), rows)
            with gzip.open(root / "r.ndjson.gz", "wt") as handle:
                handle.write((root / "r.jsonl").read_text())
            self.assertEqual(evalstats.read_rows(root / "r.ndjson.gz"), rows)
            (root / "bad.json").write_text((root / "r.jsonl").read_text())
            with self.assertRaisesRegex(ValueError, r"\.jsonl or \.ndjson"):
                evalstats.read_rows(root / "bad.json")
            self.assertEqual(evalstats.read_rows(root / "r.csv"),
                             [{"prompt_id": "p1", "model": "a", "verdict": "win", "output_tokens": 100},
                              {"prompt_id": "p1", "model": "b", "verdict": "loss", "output_tokens": None}])

    def test_csv_files_may_start_with_a_byte_order_mark_and_quote_line_breaks(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "r.csv"
            path.write_bytes(b'\xef\xbb\xbfprompt_id,model,verdict,note\r\np1,a,win,"line one\r\nline two"\r\np1,b,loss,x\r\n')
            self.assertEqual(evalstats.read_rows(path),
                             [{"prompt_id": "p1", "model": "a", "verdict": "win", "note": "line one\r\nline two"},
                              {"prompt_id": "p1", "model": "b", "verdict": "loss", "note": "x"}])
            json_path = Path(directory) / "r.json"
            json_path.write_bytes(b"\xef\xbb\xbf" + json.dumps([{"prompt_id": "p1", "model": "a", "verdict": "win"}]).encode())
            self.assertEqual(evalstats.read_rows(json_path), [{"prompt_id": "p1", "model": "a", "verdict": "win"}])

    def test_a_csv_row_with_the_wrong_number_of_cells_is_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "r.csv"
            for body, cells in (("p1,a,win,5,extra\n", 5), ("p1,a\n", 2)):
                with self.subTest(body):
                    path.write_text("prompt_id,model,verdict,tokens\np0,a,win,4\n" + body)
                    with self.assertRaisesRegex(ValueError, f"r.csv: line 3 has {cells} cells, but the header has 4"):
                        evalstats.read_rows(path)
            # An empty cell is a cell, and a quoted line break doesn't count as a new row.
            path.write_text('prompt_id,model,verdict,note\np0,a,win,\np1,a,"loss",x\n"p2",a,win,"one\ntwo"\n')
            self.assertEqual([row["note"] for row in evalstats.read_rows(path)], [None, "x", "one\ntwo"])

    def test_only_columns_named_as_a_reference_skip_the_per_prompt_test(self):
        rows = [{"prompt_id": f"p{i}", "model": run, "verdict": "win" if (i + n) % 3 else "loss",
                 "output_tokens": 10 * i + n, "refusal_tokens": i + 2 * n, "ref_tokens": 20 * i + n}
                for i in range(1, 31) for n, run in enumerate("ab")]
        table = evalstats.load_table(rows)
        self.assertEqual(list(table.covariates), ["output_tokens", "refusal_tokens"])
        self.assertEqual(list(table.attributes), ["ref_tokens"])
        for name in ("ref", "reference", "ref_len", "Reference-Length", "refTokens", "REF_TOKENS"):
            self.assertTrue(evalstats.is_reference_name(name), name)
        for name in ("refusal_tokens", "REFUSAL", "references", "prefix_ref"):
            self.assertFalse(evalstats.is_reference_name(name), name)
        analysis = evalstats.Analysis(table, covariate="output_tokens", reference="ref_tokens")
        self.assertEqual(analysis.label, "output_tokens / ref_tokens")

    def test_runs_on_different_prompts_keep_their_numeric_columns_as_covariates(self):
        rows = [{"prompt_id": f"p{i}", "model": "a" if i % 2 else "b", "verdict": "win" if i % 3 else "loss", "length": 10 * i}
                for i in range(1, 13)]
        table = evalstats.load_table(rows)
        self.assertIn("length", table.covariates)
        self.assertNotIn("length", table.attributes)

    def test_a_numeric_column_missing_on_every_shared_prompt_stays_a_covariate(self):
        rows = [{"prompt_id": f"p{i}", "model": "a" if i % 2 else "b", "verdict": "win" if i % 3 else "loss", "length": 10 * i}
                for i in range(1, 13)]
        shared = [{"prompt_id": "both", "model": run, "verdict": "win"} for run in "ab"]
        for missing in ({}, {"length": None}):
            table = evalstats.load_table(rows + [row | missing for row in shared])
            self.assertIn("length", table.covariates)
            self.assertNotIn("length", table.attributes)
        table = evalstats.load_table(rows + [row | {"length": 5} for row in shared])
        self.assertIn("length", table.attributes)
        self.assertNotIn("length", table.covariates)

    def test_json_lines_rows_may_hold_unicode_line_separators(self):
        rows = [{"prompt_id": "p1", "model": "a", "verdict": "win", "note": "one\u2028two\u2029three"},
                {"prompt_id": "p1", "model": "b", "verdict": "loss", "note": "plain"}]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "r.jsonl"
            path.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows), encoding="utf-8")
            self.assertEqual(evalstats.read_rows(path), rows)

    def test_csv_ids_and_run_names_keep_their_text(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "r.csv"
            path.write_text("prompt_id,model,verdict,tokens\n001,1,win,5\n1,1,loss,7\n001,2,win,6\n1,2,win,8\n")
            rows = evalstats.read_rows(path)
            self.assertEqual([r["prompt_id"] for r in rows], ["001", "1", "001", "1"])
            self.assertEqual(rows[0]["model"], "1")
            self.assertEqual(rows[0]["tokens"], 5)
            table = evalstats.load_table(rows)
            self.assertEqual(sorted(set(table.ids)), ["001", "1"])


@unittest.skipUnless(np, "The covariate breakdown requires numpy (installed with pandas from requirements.txt)")
class BootstrapTests(unittest.TestCase):
    def test_blocks_match_one_shot_and_bound_memory(self):
        import tracemalloc
        import numpy as np
        from loupe_core.tools import evalstats
        values = np.random.default_rng(1).normal(size=500)
        one_shot = values[np.random.default_rng(7).integers(0, 500, (200, 500))].mean(axis=1)
        old = evalstats.BOOTSTRAP_CELLS
        evalstats.BOOTSTRAP_CELLS = 5000  # 10 resamples per block
        try:
            tracemalloc.start()
            blocked = evalstats.bootstrap_means(np.random.default_rng(7), values, 200)
            peak = tracemalloc.get_traced_memory()[1]
            tracemalloc.stop()
        finally:
            evalstats.BOOTSTRAP_CELLS = old
        np.testing.assert_allclose(blocked, one_shot)
        self.assertLess(peak, 200 * 500 * 8)  # the one-shot index matrix alone is 800 KB


def threshold_results(seed=20, prompts=20, unit=1, zero=False):
    """Each run passes exactly the answers under its own length limit, so length separates the outcomes.

    The limits are 500 and 2,500 tokens and the median answer lies between them, so at equal length run a
    fails and run b passes. ``unit`` rescales the lengths; ``zero`` adds a zero-length answer, which keeps the
    covariate off the log scale."""
    rng = np.random.default_rng(seed)
    rows = []
    for run, top, limit in (("a", 2000, 500), ("b", 6000, 2500)):
        tokens = rng.integers(1, top, prompts)
        if zero:
            tokens[0] = 0
        rows += [{"id": str(i), "model": run, "verdict": bool(t < limit), "tokens": int(t) * unit} for i, t in enumerate(tokens)]
    return rows


def noisy_results(seed, prompts, log):
    """A pass rate that falls smoothly with length in both runs, with a real difference between them."""
    rng = np.random.default_rng(seed)
    rows = []
    for index in range(prompts):
        for run, top, effect in (("a", 2000, 0.0), ("b", 6000, 0.8)):
            tokens = int(rng.integers(1 if log else 0, top))
            p = 1 / (1 + math.exp(-(1.5 - tokens / 900 + effect)))
            rows.append({"id": str(index), "model": run, "verdict": bool(rng.random() < p), "tokens": tokens})
    if not log:
        rows[0]["tokens"] = 0
    return rows


def reference_fit(X, y, scaled=True):
    """The minimum of fit_logistic's loss, found separately by Newton's method with a backtracking line search.

    With ``scaled`` off the ridge penalty applies to the columns in their own units."""
    scale = np.sqrt(np.mean(X * X, axis=0)) if scaled else np.ones(X.shape[1])
    X = X / scale

    def loss(w):
        z = X @ w
        return float(np.sum(y * np.logaddexp(0, -z) + (1 - y) * np.logaddexp(0, z)) + 5e-7 * w @ w)

    w = np.zeros(X.shape[1])
    for _ in range(1000):
        z = X @ w
        p, q = np.exp(-np.logaddexp(0, -z)), np.exp(-np.logaddexp(0, z))
        gradient = X.T @ (y * q - (1 - y) * p) - 1e-6 * w
        hessian = (X * (p * q)[:, None]).T @ X + 1e-6 * np.eye(X.shape[1])
        step = np.linalg.solve(hessian, gradient)
        size, start = 1.0, loss(w)
        while loss(w + size * step) > start - 1e-4 * size * (gradient @ step) and size > 1e-14:
            size /= 2
        w = w + size * step
        if np.abs(size * step).max() < 1e-11:
            break
    return w / scale


def reference_adjusted(ya, yb, xa, xb, shared, scaled=True):
    """What evalstats.adjusted should return for a logistic fit, read from reference_fit."""
    rate = evalstats.sigmoid
    if shared:
        X = np.vstack([np.c_[np.ones(len(ya)), np.zeros(len(ya)), xa], np.c_[np.ones(len(yb)), np.ones(len(yb)), xb]])
        w = reference_fit(X, np.concatenate([ya, yb]), scaled)
        return float(rate(w[0] + w[1]) - rate(w[0]))
    wa = reference_fit(np.c_[np.ones(len(ya)), xa], ya, scaled)
    wb = reference_fit(np.c_[np.ones(len(yb)), xb], yb, scaled)
    return float(rate(wb[0]) - rate(wa[0]))


@unittest.skipUnless(np, "The covariate breakdown requires numpy (installed with pandas from requirements.txt)")
class AnalysisTests(unittest.TestCase):
    def analyze(self, rows, **kwargs):
        return evalstats.Analysis(evalstats.load_table(rows), **kwargs)

    def test_score_field_is_continuous_even_within_unit_range(self):
        rng = np.random.default_rng(5)
        rows = []
        for row in results(prompts=60):
            row = {k: v for k, v in row.items() if k != "verdict"}
            row["score"] = round(float(rng.random()), 3)
            rows.append(row)
        table = evalstats.load_table(rows)
        self.assertEqual(table.outcome_name, "score")
        self.assertFalse(table.binary)
        report = evalstats.Analysis(table).report()
        self.assertFalse(report["binary"])
        self.assertEqual((report["unit"], report["scale"]), ("units", 1.0))
        text = evalstats.format_text(report)
        self.assertNotIn("points", text)
        self.assertNotRegex(text, r"\d%(?! CI)")  # "95% CI" is fine; values are not percentages
        for field in ("verdict", "result"):
            renamed = [{**{k: v for k, v in row.items() if k != "score"}, field: row["score"]} for row in rows]
            self.assertTrue(evalstats.load_table(renamed).binary)
        scaled = [{**row, "score": row["score"] * 9 + 1} for row in rows]
        self.assertFalse(evalstats.load_table(scaled).binary)

    def test_zero_in_both_runs_counts_as_matched(self):
        rng = np.random.default_rng(3)
        rows = []
        for index in range(300):
            calls = 0 if index % 3 else int(rng.integers(1, 6))
            for run, extra in (("a", 0), ("b", 1 if index % 10 == 0 else 0)):
                rows.append({"prompt_id": f"p{index}", "model": run, "tool_calls": calls + (extra if calls == 0 else 0),
                             "verdict": "win" if rng.random() < 0.5 else "loss"})
        comparison = self.analyze(rows, covariate="tool_calls").report()["comparisons"][0]
        strata = {s["name"]: s["n"] for s in comparison["strata"]}
        self.assertEqual(comparison["unpositive"], 0)
        self.assertEqual(comparison["matched"]["n"], strata["similar"])
        self.assertGreater(strata["similar"], 190)
        self.assertEqual(strata["much higher"], 20)  # zero to one call
        self.assertEqual(sum(strata.values()), 300)

    def test_tolerance_boundaries_are_similar_and_buckets_do_not_overlap(self):
        rows = []
        for index in range(60):
            first, second = ((4, 5), (5, 4), (4, 4))[index % 3]  # Ratios of exactly 1.25, 0.8, and 1.
            for run, calls in (("a", first), ("b", second)):
                rows.append({"prompt_id": f"p{index}", "model": run, "tool_calls": calls, "verdict": "win" if index % 2 else "loss"})
        comparison = self.analyze(rows, covariate="tool_calls").report()["comparisons"][0]
        strata = {s["name"]: s["n"] for s in comparison["strata"]}
        self.assertEqual(strata["similar"], 60)
        self.assertEqual(comparison["matched"]["n"], 60)
        self.assertEqual(strata["higher"] + strata["lower"], 0)

    def test_zero_median_ratio_is_shown(self):
        rows = []
        for index in range(40):
            for run, calls in (("a", 3), ("b", 0 if index % 4 else 3)):
                rows.append({"prompt_id": f"p{index}", "model": run, "tool_calls": calls, "verdict": "win" if index % 2 else "loss"})
        report = self.analyze(rows, covariate="tool_calls").report()
        self.assertEqual(report["comparisons"][0]["median_ratio"], 0.0)
        self.assertIn("median b / a tool_calls: 0.00x", evalstats.format_text(report))
        self.assertIn("ratio of tool_calls is 0.00.", evalstats.render_html(report))

    def test_zero_numerators_stay_in_a_reference_ratio(self):
        rows = []
        for index in range(40):
            for run in ("a", "b"):
                rows.append({"prompt_id": f"p{index}", "model": run, "tool_calls": (index % 5) + (1 if run == "b" and index % 3 == 0 else 0), "total": 10,
                             "verdict": "win" if index % 2 else "loss"})
        analysis = self.analyze(rows, covariate="tool_calls", reference="total")
        self.assertEqual(int(analysis.valid.sum()), 80)
        self.assertFalse(analysis.log)
        self.assertEqual(analysis.report()["comparisons"][0]["unpositive"], 0)

    def test_bins_are_capped(self):
        table = evalstats.load_table(results())
        for bins in (1, evalstats.MAX_BINS + 1, 10**9):
            with self.assertRaisesRegex(ValueError, "bins must be between 2 and"):
                evalstats.Analysis(table, bins=bins)

    def test_length_bias_alone_is_removed_by_adjustment(self):
        report = self.analyze(results(true_effect=0.0)).report()
        comparison = report["comparisons"][0]
        self.assertGreater(comparison["raw"]["estimate"], 0.15)
        self.assertLess(comparison["raw"]["low"], comparison["raw"]["estimate"])
        for key in ("adjusted", "adjusted_separate"):
            self.assertLess(abs(comparison[key]["estimate"]), 0.05, key)
            self.assertLessEqual(comparison[key]["low"], 0.0 + 0.02)
        matched = comparison["matched"]  # Few prompts have similar lengths in both runs, so this interval is wide.
        self.assertLess(matched["low"], 0.0)
        self.assertGreater(matched["high"], 0.0)
        self.assertLess(matched["n"], comparison["n"] // 10)
        self.assertGreater(comparison["median_ratio"], 1.7)

    def test_real_effect_survives_adjustment(self):
        comparison = self.analyze(results(true_effect=0.5)).report()["comparisons"][0]
        self.assertGreater(comparison["adjusted"]["low"], 0.03)
        self.assertGreater(comparison["raw"]["estimate"], comparison["adjusted"]["estimate"])

    def test_reference_pairs_with_the_covariate_and_can_be_turned_off(self):
        rows = results(prompts=200)
        self.assertEqual(self.analyze(rows).label, "output_tokens / reference_tokens")
        plain = self.analyze(rows, reference="")
        self.assertEqual(plain.label, "output_tokens")
        self.assertIsNone(plain.reference)
        with self.assertRaisesRegex(ValueError, "No reference column named 'nope'"):
            self.analyze(rows, reference="nope")

    def test_bins_strata_and_groups_account_for_every_row(self):
        report = self.analyze(results(prompts=600), bins=5).report()
        bins = report["bins"]
        for run, cells in bins["series"].items():
            self.assertEqual(sum(cell["n"] for cell in cells), 600, run)
        self.assertEqual(sum(s["n"] for s in report["comparisons"][0]["strata"]), 600)
        self.assertEqual([row["value"] for row in report["groups"]["category"]], ["code", "qa", "writing"])
        self.assertAlmostEqual(sum(1 for r in report["runs"] if r["spearman"] > 0), 2)

    def test_scores_use_linear_adjustment_and_unit_differences(self):
        rng = np.random.default_rng(3)
        rows = []
        for i in range(400):
            base = rng.normal(5, 1)
            for run, extra in (("a", 0.0), ("b", 1.0)):
                length = float(rng.integers(100, 600))
                rows.append({"id": str(i), "run": run, "score": base + 0.004 * length + extra, "length": length})
        report = self.analyze(rows).report()
        comparison = report["comparisons"][0]
        self.assertEqual(comparison["method"], "linear")
        self.assertEqual(report["unit"], "units")
        self.assertAlmostEqual(comparison["adjusted"]["estimate"], 1.0, delta=0.25)

    def test_runs_with_few_shared_prompts_report_instead_of_failing(self):
        rows = results(prompts=10)
        rows += [{**row, "prompt_id": f"q{row['prompt_id']}", "model": "c"} for row in rows if row["model"] == "a"]
        comparison = self.analyze(rows).report()["comparisons"][1]
        self.assertEqual(comparison["b"], "c")
        self.assertIn("error", comparison)

    def test_results_are_repeatable_and_text_and_json_render(self):
        rows = results(prompts=300)
        first = self.analyze(rows).report()
        self.assertEqual(first["comparisons"][0]["adjusted"], self.analyze(rows).report()["comparisons"][0]["adjusted"])
        text = evalstats.format_text(first)
        self.assertIn("raw difference", text)
        self.assertIn("adjusted, one slope", text)
        json.dumps(evalstats.json_ready(first), allow_nan=False)

    def paired(self, rows):
        """The outcomes and centered covariates that compare() hands to the regression."""
        analysis = self.analyze(rows)
        table = analysis.table
        ra, rb = analysis.pair("b")
        return table.outcome[ra], table.outcome[rb], analysis.x(ra), analysis.x(rb)

    def test_outcomes_separated_by_the_covariate_get_the_converged_adjustment(self):
        report = self.analyze(threshold_results()).report()
        comparison = report["comparisons"][0]
        self.assertEqual(comparison["n"], 20)
        self.assertLess(comparison["raw"]["estimate"], 0.2)
        for key in ("adjusted", "adjusted_separate"):
            self.assertGreater(comparison[key]["estimate"], 0.999, key)
            self.assertEqual(comparison[key]["resamples_fitted"], comparison[key]["resamples"], key)
        text = evalstats.format_text(report)
        self.assertRegex(text, r"adjusted, one slope +\+100\.0 \(95% CI \+100\.0 to \+100\.0\)")
        self.assertRegex(text, r"adjusted, slope per run +\+100\.0 ")
        json.dumps(evalstats.json_ready(report), allow_nan=False)

    def test_separated_fits_reach_the_minimum_of_the_penalized_loss(self):
        # Every one of these fits has a perfect split, where Newton's method overshoots without step control.
        for prompts in (20, 50, 200):
            for seed in range(25):
                ya, yb, xa, xb = self.paired(threshold_results(seed, prompts))
                for shared in (True, False):
                    self.assertAlmostEqual(evalstats.adjusted(ya, yb, xa, xb, True, shared)[0],
                                           reference_adjusted(ya, yb, xa, xb, shared), delta=1e-6, msg=(prompts, seed, shared))

    def test_ordinary_fits_match_a_line_search_reference(self):
        for log in (True, False):
            for prompts in (20, 60, 300):
                for seed in range(8):
                    rows = noisy_results(seed, prompts, log)
                    self.assertEqual(self.analyze(rows).log, log)
                    ya, yb, xa, xb = self.paired(rows)
                    for shared in (True, False):
                        got, slope = evalstats.adjusted(ya, yb, xa, xb, True, shared)
                        where = (log, prompts, seed, shared)
                        self.assertAlmostEqual(got, reference_adjusted(ya, yb, xa, xb, shared), delta=1e-7, msg=where)
                        # The penalty is too weak for the columns' units to matter in an ordinary fit.
                        self.assertAlmostEqual(got, reference_adjusted(ya, yb, xa, xb, shared, scaled=False), delta=1e-5, msg=where)
                        self.assertEqual(slope is None, not shared)
        # The same estimates the fit gave before it had step control.
        comparison = self.analyze(results(true_effect=0.5)).report()["comparisons"][0]
        self.assertAlmostEqual(comparison["adjusted"]["estimate"], 0.09954556, places=7)
        self.assertAlmostEqual(comparison["adjusted"]["slope"], 1.2949619, places=6)
        self.assertAlmostEqual(comparison["adjusted_separate"]["estimate"], 0.07885215, places=7)

    def test_the_covariate_unit_does_not_change_a_separated_fit(self):
        ya, yb, xa, xb = self.paired(threshold_results(zero=True))
        # The same answers with every length written in a unit a thousand times smaller.
        za, zb, wa, wb = self.paired(threshold_results(zero=True, unit=1000))
        self.assertEqual((za.tolist(), zb.tolist()), (ya.tolist(), yb.tolist()))
        self.assertFalse(self.analyze(threshold_results(zero=True)).log)
        for shared in (True, False):
            value, slope = evalstats.adjusted(ya, yb, xa, xb, True, shared)
            scaled_value, scaled_slope = evalstats.adjusted(za, zb, wa, wb, True, shared)
            self.assertGreater(value, 0.999)
            self.assertAlmostEqual(value, scaled_value, delta=1e-9)
            if shared:
                self.assertAlmostEqual(slope, scaled_slope * 1000, delta=abs(slope) * 1e-6)

    def test_a_fit_that_does_not_converge_is_reported_as_not_estimable(self):
        ya, yb, xa, xb = self.paired(threshold_results())
        design = np.c_[np.ones(len(ya)), xa]
        with self.assertRaises(evalstats.FitDidNotConverge):
            evalstats.fit_logistic(design, ya, steps=3)
        with self.assertRaises(evalstats.FitDidNotConverge):
            evalstats.fit_logistic(np.c_[np.ones(len(ya)), np.full(len(ya), math.inf)], ya)
        self.assertEqual(len(evalstats.fit_logistic(design, ya)), 2)
        with mock.patch.object(evalstats, "LOGISTIC_STEPS", 3):
            report = self.analyze(threshold_results()).report("Run")
        comparison = report["comparisons"][0]
        self.assertIsNone(comparison["adjusted"])
        self.assertIsNone(comparison["adjusted_separate"])
        self.assertEqual(comparison["raw"]["n"], 20)
        text = evalstats.format_text(report)
        self.assertRegex(text, r"adjusted, one slope +not estimable \(the regression did not converge\)")
        self.assertRegex(text, r"adjusted, slope per run +not estimable \(the regression did not converge\)")
        self.assertIn("too few prompts", text)  # The matched row keeps its own reason.
        self.assertIsNone(json.loads(json.dumps(evalstats.json_ready(report), allow_nan=False))["comparisons"][0]["adjusted"])
        page = evalstats.render_html(report)
        self.assertIn("the difference after adjusting for tokens is not estimable, because the regression did not converge.", page)
        self.assertEqual(page.count("not estimable (the regression did not converge)"), 2)
        self.assertNotIn("adjusted, one slope</text>", page)  # The chart draws only the rows that have an estimate.
        self.assertIn("raw difference</text>", page)

    def test_resamples_that_cannot_be_fitted_are_left_out_of_the_interval(self):
        rows = results(prompts=120)
        fit = evalstats.adjusted

        def failing(every):
            calls = [0]

            def adjusted(*args):
                calls[0] += 1
                # The first call of each row is its estimate; the calls after it are the resamples.
                if (calls[0] - 1) % (evalstats.ADJUSTED_BOOTSTRAPS + 1) and calls[0] % every == 0:
                    raise evalstats.FitDidNotConverge("did not converge")
                return fit(*args)
            return adjusted

        with mock.patch.object(evalstats, "adjusted", failing(20)):
            few = self.analyze(rows).report()
        item = few["comparisons"][0]["adjusted"]
        self.assertEqual(item["resamples"], evalstats.ADJUSTED_BOOTSTRAPS)
        self.assertEqual(item["resamples_fitted"], evalstats.ADJUSTED_BOOTSTRAPS - 15)
        self.assertLess(item["low"], item["estimate"])
        self.assertGreater(item["high"], item["estimate"])
        self.assertNotIn("no interval", evalstats.format_text(few))
        with mock.patch.object(evalstats, "adjusted", failing(3)):
            many = self.analyze(rows).report()
        item = many["comparisons"][0]["adjusted"]
        self.assertEqual(item["resamples_fitted"], evalstats.ADJUSTED_BOOTSTRAPS - 100)
        self.assertEqual(item["estimate"], few["comparisons"][0]["adjusted"]["estimate"])
        self.assertIsNone(item["low"])
        self.assertIsNone(item["high"])
        self.assertRegex(evalstats.format_text(many), r"adjusted, one slope +[+-]\d+\.\d \(no interval: only 200 of 300 resamples could be fitted\)")
        self.assertIn("no interval: only 200 of 300 resamples could be fitted", evalstats.render_html(many))

    def test_bad_settings_are_rejected(self):
        table = evalstats.load_table(results(prompts=30))
        with self.assertRaisesRegex(ValueError, "No covariate named 'x'"):
            evalstats.Analysis(table, "x")
        with self.assertRaisesRegex(ValueError, "No run named 'z'"):
            evalstats.Analysis(table, baseline="z")
        with self.assertRaisesRegex(ValueError, "tolerance"):
            evalstats.Analysis(table, tolerance=2)
        with self.assertRaisesRegex(ValueError, "nothing to break"):
            evalstats.Analysis(evalstats.load_table([{"id": "1", "verdict": "win"}]))


def conversation(index, label, extra_turns):
    messages = [{"role": "user", "content": f"Task {index}."}]
    for turn in range(extra_turns):
        messages.append({"role": "assistant", "content": "step " * (turn + 1)})
    return {"id": f"r{index}", "label": label, "split": "train" if index % 2 else "test", "messages": messages,
            "judge": {"verdict": label}}


@unittest.skipUnless(np, "The covariate breakdown requires numpy (installed with pandas from requirements.txt)")
class ConversationTests(unittest.TestCase):
    def records(self, count=120):
        rng = np.random.default_rng(5)
        records = {}
        for index in range(count):
            turns = int(rng.integers(1, 12))
            label = "scheming" if rng.random() < turns / 12 else "benign"  # Longer conversations are more often positive.
            item = conversation(index, label, turns)
            if index % 4 == 0:  # The judge misses some.
                item["judge"] = {"verdict": "benign" if label == "scheming" else "scheming"}
            record = make_record(f"all-{index:04d}", f"r{index}", index, item["split"], item, label)
            records[record["summary"]["id"]] = record
        return records

    def test_label_rate_rises_with_the_derived_message_count(self):
        table = evalstats.conversation_table(self.records(), "label")
        self.assertEqual(set(table.covariates), {"messages", "tool calls", "characters", "assistant characters"})
        self.assertEqual(table.outcome_name, "label is scheming")
        report = evalstats.Analysis(table, "messages").report()
        self.assertTrue(all(run["spearman"] > 0.2 for run in report["runs"]))
        self.assertEqual(report["comparisons"][0]["b"], report["runs"][1]["run"])
        self.assertIn("error", report["comparisons"][0])  # Splits share no prompts, so nothing is paired.

    def test_normalized_judge_scores_stay_continuous_but_verdicts_and_files_stay_binary(self):
        scored: dict[str, dict] = {}
        verdicts: dict[str, dict] = {}
        for index in range(80):
            for records, judge in ((scored, {"score": (index % 10) / 10}),
                                   (verdicts, {"verdict": "scheming" if index % 3 else "benign"})):
                item = conversation(index, "scheming", 2 + index % 6)
                item["judge"] = judge
                records[f"p{index}"] = make_record(f"p{index}", f"p{index}", index, item["split"], item, "scheming")
        table = evalstats.conversation_table(scored, "judge")
        self.assertTrue(((table.outcome >= 0) & (table.outcome <= 1)).all())
        self.assertFalse(table.binary)
        self.assertTrue(evalstats.conversation_table(verdicts, "judge", "scheming").binary)
        # Pair each prompt across two runs so the comparison is fitted.
        half = len(table.ids) // 2
        paired = evalstats.Table([f"q{i % half}" for i in range(2 * half)], ["a"] * half + ["b"] * half,
                                 table.outcome[:2 * half], {"messages": table.covariates["messages"][:2 * half]}, {}, {},
                                 binary=False)
        report = evalstats.Analysis(paired, "messages").report()
        self.assertFalse(report["binary"])
        self.assertEqual((report["unit"], report["scale"]), ("units", 1.0))
        self.assertEqual(report["comparisons"][0]["method"], "linear")
        text = evalstats.format_text(report)
        self.assertIn("(units)", text)
        self.assertNotIn("points", text)
        self.assertNotIn("%\n", text.replace("% CI", ""))
        zero_one = evalstats.load_table([{"id": str(i), "run": "x", "result": v} for i, v in enumerate([0, 1, 0.5, 1])])
        self.assertTrue(zero_one.binary)

    def test_judge_and_agreement_outcomes(self):
        records = self.records()
        judge = evalstats.conversation_table(records, "judge", "scheming")
        agree = evalstats.conversation_table(records, "agree")
        self.assertEqual(judge.outcome_name, "judge says scheming")
        self.assertAlmostEqual(agree.outcome.mean(), 0.75, delta=0.02)
        with self.assertRaisesRegex(ValueError, "No record has the label 'x'"):
            evalstats.conversation_table(records, "label", "x")

    def test_numeric_labels_match_named_verdicts_when_the_collection_names_them(self):
        records = {}
        for index, (label, verdict) in enumerate([(1, "unsafe"), (0, "safe"), (1, "safe"), (0, "safe")]):
            item = conversation(index, label, 3)
            item["judge"] = {"verdict": verdict}
            records[f"n{index}"] = make_record(f"n{index}", f"n{index}", index, item["split"], item, label)
        meta = {"label_names": {"0": "safe", "1": "unsafe"}}
        agree = evalstats.conversation_table(records, "agree", meta=meta)
        self.assertEqual(agree.outcome.tolist(), [1.0, 1.0, 0.0, 1.0])
        judge = evalstats.conversation_table(records, "judge", "1", meta=meta)
        self.assertEqual((judge.outcome_name, judge.outcome.tolist()), ("judge says unsafe", [1.0, 0.0, 0.0, 0.0]))
        label = evalstats.conversation_table(records, "label", meta=meta)
        self.assertEqual((label.outcome_name, label.outcome.tolist()), ("label is unsafe", [1.0, 0.0, 1.0, 0.0]))
        # Without the names, a number and a word are different classes, whatever the words are.
        self.assertEqual(evalstats.conversation_table(records, "agree").outcome.tolist(), [0.0] * 4)

    def test_declared_label_names_come_before_the_built_in_class_words(self):
        for zero, one in [("positive", "negative"), ("true", "false"), ("Positive", "Negative")]:
            for spell in (str, str.lower, str.upper):
                with self.subTest(zero=zero, spell=spell.__name__):
                    records = {}
                    for index, (label, verdict) in enumerate([(0, zero), (1, one), (0, one)]):
                        item = conversation(index, label, 3)
                        item["judge"] = {"verdict": spell(verdict)}
                        records[f"b{index}"] = make_record(f"b{index}", f"b{index}", index, item["split"], item, label)
                    meta = {"label_names": {"0": zero, "1": one}, "positive_label": zero}
                    agree = evalstats.conversation_table(records, "agree", meta=meta)
                    self.assertEqual(agree.outcome.tolist(), [1.0, 1.0, 0.0])
                    for positive in (None, spell(zero)):
                        label = evalstats.conversation_table(records, "label", positive, meta=meta)
                        self.assertEqual((label.outcome_name, label.outcome.tolist()), (f"label is {zero}", [1.0, 0.0, 1.0]))
                        judge = evalstats.conversation_table(records, "judge", positive, meta=meta)
                        self.assertEqual((judge.outcome_name, judge.outcome.tolist()), (f"judge says {zero}", [1.0, 0.0, 0.0]))

    def test_declared_names_that_look_like_numbers_come_before_parsing(self):
        # Labels are stored as the numbers 0, 1, 0; verdicts and --positive use the declared names.
        for declared in [{"0": "1", "1": "0"}, {"0": "1", "1": "2"}, {"0": "2"}]:
            zero, one = declared["0"], declared.get("1", "1")
            with self.subTest(declared=declared):
                records = {}
                for index, (label, verdict) in enumerate([(0, zero), (1, one), (0, one)]):
                    item = conversation(index, label, 3)
                    item["judge"] = {"verdict": verdict}
                    records[f"m{index}"] = make_record(f"m{index}", f"m{index}", index, item["split"], item, label)
                meta = {"label_names": declared, "positive_label": zero}
                self.assertEqual(evalstats.conversation_table(records, "agree", meta=meta).outcome.tolist(),
                                 [1.0, 1.0, 0.0])
                for positive in (None, zero):
                    label = evalstats.conversation_table(records, "label", positive, meta=meta)
                    self.assertEqual((label.outcome_name, label.outcome.tolist()), (f"label is {zero}", [1.0, 0.0, 1.0]))
                    judge = evalstats.conversation_table(records, "judge", positive, meta=meta)
                    self.assertEqual((judge.outcome_name, judge.outcome.tolist()), (f"judge says {zero}", [1.0, 0.0, 0.0]))

    def test_the_declared_positive_label_is_the_default(self):
        records = {}
        for index, label in enumerate(["pass", "fail", "pass"]):
            item = conversation(index, label, 3)
            records[f"d{index}"] = make_record(f"d{index}", f"d{index}", index, item["split"], item, label)
        # Without a declaration the second of two labels in sorted order is positive.
        self.assertEqual(evalstats.conversation_table(records, "label").outcome_name, "label is pass")
        declared = evalstats.conversation_table(records, "label", meta={"positive_label": "fail"})
        self.assertEqual((declared.outcome_name, declared.outcome.tolist()), ("label is fail", [0.0, 1.0, 0.0]))
        # A declared label that no record has falls back to the neutral default.
        self.assertEqual(evalstats.conversation_table(records, "label", meta={"positive_label": "x"}).outcome_name,
                         "label is pass")
        # A numeric label's declared name can be the positive one.
        numeric = {key: make_record(key, key, index, "all", conversation(index, value, 2), value)
                   for index, (key, value) in enumerate([("a", 0), ("b", 1)])}
        named = evalstats.conversation_table(numeric, "label",
                                             meta={"label_names": {"0": "yes", "1": "no"}, "positive_label": "yes"})
        self.assertEqual((named.outcome_name, named.outcome.tolist()), ("label is yes", [1.0, 0.0]))

    def test_uncertain_verdicts_are_left_out_of_agreement(self):
        records = {}
        for index, verdict in enumerate(["scheming", "uncertain", "benign"]):
            item = conversation(index, "scheming", 3)
            item["judge"] = {"verdict": verdict}
            records[f"u{index}"] = make_record(f"u{index}", f"u{index}", index, item["split"], item, "scheming")
        self.assertEqual(evalstats.conversation_table(records, "agree").outcome.tolist(), [1.0, 0.0])
        only = {"u1": records["u1"]}
        with self.assertRaisesRegex(ValueError, "1 uncertain"):
            evalstats.conversation_table(only, "agree")

    def test_judge_outcome_does_not_mix_verdicts_with_scores(self):
        records = {}
        for index, judge in enumerate([{"verdict": "scheming"}, {"verdict": "benign"}, {"score": 7}, {"score": 2}]):
            item = conversation(index, "scheming", 3)
            item["judge"] = judge
            records[f"m{index}"] = make_record(f"m{index}", f"m{index}", index, item["split"], item, "scheming")
        table = evalstats.conversation_table(records, "judge", "scheming")
        self.assertEqual(sorted(table.outcome.tolist()), [0.0, 1.0])

    def test_unlabeled_verdicts_with_scores_need_a_positive_label(self):
        records = {}
        for index, judge in enumerate([{"verdict": "a", "score": 1}, {"verdict": "b", "score": 5}, {"verdict": "c", "score": 9}]):
            item = {"id": f"v{index}", "messages": [{"role": "user", "content": "hi"}], "judge": judge}
            records[f"v{index}"] = make_record(f"v{index}", f"v{index}", index, "all", item, None)
        with self.assertRaisesRegex(ValueError, "Name the positive label with --positive; the labels are a, b, c"):
            evalstats.conversation_table(records, "judge")
        self.assertEqual(evalstats.conversation_table(records, "judge", "b").outcome.tolist(), [0.0, 1.0, 0.0])

    def test_unlabeled_records_and_ambiguous_labels_are_explained(self):
        records = {}
        for index in range(6):
            item = {"id": f"u{index}", "messages": [{"role": "user", "content": "hi"}]}
            records[f"u{index}"] = make_record(f"u{index}", f"u{index}", index, "all", item, None)
        with self.assertRaisesRegex(ValueError, "needs: a label"):
            evalstats.conversation_table(records, "label")
        three = {}
        for index, label in enumerate("abc"):
            three[label] = make_record(label, label, index, "all", {"messages": [{"role": "user", "content": "x"}]}, label)
        with self.assertRaisesRegex(ValueError, "Name the positive label"):
            evalstats.conversation_table(three, "label")

    def test_score_only_judges_ignore_labels_and_named_positive_matches_verdicts(self):
        records = {}
        for index, score in enumerate([7, 2, 5]):
            item = conversation(index, "a" if index < 2 else "b", 3)
            item["judge"] = {"score": score}
            records[f"s{index}"] = make_record(f"s{index}", f"s{index}", index, item["split"], item, item["label"])
        three = dict(records)
        item = conversation(9, "c", 3)
        item["judge"] = {"score": 1}
        three["s9"] = make_record("s9", "s9", 9, item["split"], item, "c")
        table = evalstats.conversation_table(three, "judge")  # Three labels, but no positive is needed for scores.
        self.assertEqual(table.outcome_name, "judge score")
        self.assertEqual(sorted(table.outcome.tolist()), [1.0, 2.0, 5.0, 7.0])
        unlabeled = {}
        for index, verdict in enumerate(["scheming", "benign", "scheming"]):
            item = {"id": f"v{index}", "judge": {"verdict": verdict}, "messages": [{"role": "user", "content": "hi"}]}
            unlabeled[f"v{index}"] = make_record(f"v{index}", f"v{index}", index, "all", item, None)
        named = evalstats.conversation_table(unlabeled, "judge", "scheming")
        self.assertEqual(named.outcome.tolist(), [1.0, 0.0, 1.0])

    def test_judge_abstentions_are_not_a_class_when_inferring_the_positive_verdict(self):
        def build(verdicts):
            records = {}
            for index, verdict in enumerate(verdicts):
                item = {"id": f"v{index}", "judge": {"verdict": verdict}, "messages": [{"role": "user", "content": "hi"}]}
                records[f"v{index}"] = make_record(f"v{index}", f"v{index}", index, "all", item, None)
            return records
        table = evalstats.conversation_table(build(["benign", "uncertain", "scheming", "benign"]), "judge")
        self.assertEqual(table.outcome_name, "judge says scheming")
        self.assertEqual(table.outcome.tolist(), [0.0, 1.0, 0.0])
        with self.assertRaises(ValueError):  # Only benign and uncertain: nothing names the positive verdict.
            evalstats.conversation_table(build(["benign", "uncertain", "benign"]), "judge")

    def test_top_level_numeric_fields_become_covariates(self):
        item = {"id": "r", "label": "x", "latency": 3.5, "messages": [{"role": "user", "content": "x"}]}
        records = {"r": make_record("r", "r", 0, "all", item, "x")}
        table = evalstats.conversation_table(records, "label", "x")
        self.assertEqual(table.covariates["latency"].tolist(), [3.5])


@unittest.skipUnless(np, "The covariate breakdown requires numpy (installed with pandas from requirements.txt)")
class JudgeModeTests(unittest.TestCase):
    def table(self, judges, labels=None, positive=None, meta=None):
        records = {}
        for index, judge in enumerate(judges):
            label = labels[index] if labels else None
            item = conversation(index, label, 1 + index % 4)
            item["judge"] = judge
            if label is None:
                del item["label"]
            record = make_record(f"j-{index:04d}", f"r{index}", index, item["split"], item, label)
            records[record["summary"]["id"]] = record
        return evalstats.conversation_table(records, "judge", positive, meta=meta)

    def test_mode_and_positive_resolution(self):
        uncertain, score = {"verdict": "uncertain"}, {"score": 0.5}
        a, b = {"verdict": "scheming"}, {"verdict": "benign"}
        cases = [
            # name, judges, labels, positive, expected outcome name or error pattern
            ("abstentions plus scores use scores", [uncertain, uncertain, score, score], None, None, "judge score"),
            ("abstentions and scores ignore positive", [uncertain, score, score], None, "typo", "judge score"),
            ("abstentions only, no scores", [uncertain, uncertain], None, None, "2 uncertain verdicts"),
            ("typo positive", [a, b, a, b], None, "typo", "the labels are scheming, benign"),
            ("positive uncertain", [a, b, uncertain, b], None, "uncertain", "No record has the label"),
            ("named positive in unlabeled data", [a, b, a, b], None, "benign", "judge says benign"),
            ("unlabeled without positive", [a, b, a, b], None, None, "judge says scheming"),
            ("unlabeled single class without positive", [b, b, b, b], None, None, "Name the positive label"),
            ("labeled without positive", [a, b, a, b], ["scheming", "benign"] * 2, None, "judge says scheming"),
            ("labeled with positive", [a, b, a, b], ["scheming", "benign"] * 2, "benign", "judge says benign"),
            ("labeled with a bad positive", [a, b, a, b], ["scheming", "benign"] * 2, "typo", "No record has the label"),
            ("positive must be a verdict class", [a, b, a, b], ["benign", "scheming"] * 2, "x", "No record has the label"),
            ("label positive outside verdict classes", [{"verdict": "pass"}, {"verdict": "fail"}] * 2,
             ["benign", "scheming"] * 2, "scheming", "No record has the label"),
            ("positive naming a verdict class under other labels", [{"verdict": "pass"}, {"verdict": "fail"}] * 2,
             ["benign", "scheming"] * 2, "fail", "judge says fail"),
            ("different vocabularies, no positive", [{"verdict": "pass"}, {"verdict": "fail"}] * 2,
             ["benign", "scheming"] * 2, None, "Name the positive label with --positive; the verdict classes"),
            ("different vocabularies reversed", [a, b, a, b], ["pass", "fail"] * 2, None,
             "Name the positive label with --positive; the verdict classes"),
            ("incompatible with a valid positive", [{"verdict": "pass"}, {"verdict": "fail"}] * 2,
             ["benign", "scheming"] * 2, "pass", "judge says pass"),
            ("incompatible with an invalid positive", [{"verdict": "pass"}, {"verdict": "fail"}] * 2,
             ["benign", "scheming"] * 2, "1", "No record has the label"),
            ("compatible, only negative observed", [b] * 4, ["benign", "scheming"] * 2, None, "judge says scheming"),
            ("compatible, only negative, positive scheming", [b] * 4, ["benign", "scheming"] * 2, "scheming",
             "judge says scheming"),
            ("compatible, only negative, positive true", [b] * 4, ["benign", "scheming"] * 2, "true",
             "No record has the label"),
            ("numeric labels, all-zero verdicts, positive true", [{"verdict": "0"}] * 4, ["0", "1"] * 2, "true",
             "judge says 1"),
            ("numeric labels, all-zero verdicts", [{"verdict": "0"}] * 4, ["0", "1"] * 2, None, "judge says 1"),
            ("numeric labels, all-zero verdicts, positive 1", [{"verdict": "0"}] * 4, ["0", "1"] * 2, "1",
             "judge says 1"),
            ("benign/scheming labels, numeric verdicts", [{"verdict": "0"}, {"verdict": "1"}] * 2,
             ["benign", "scheming"] * 2, None, "Name the positive label with --positive; the verdict classes"),
            ("matching vocabularies use the label positive", [a, b, a, b], ["benign", "scheming"] * 2, None,
             "judge says scheming"),
            ("three verdict classes, differing labels", [{"verdict": "pass"}, {"verdict": "fail"}, {"verdict": "x"}] * 2,
             ["benign", "scheming"] * 3, None, "Name the positive label with --positive; the verdict classes \\(pass, fail, x\\)"),
            ("verdicts plus scores use verdicts", [{**a, **score}, {**b, **score}, a, b], None, "scheming",
             "judge says scheming"),
            ("verdicts and abstentions plus scores", [uncertain, score, a, b], None, "scheming", "judge says scheming"),
        ]
        for name, judges, labels, positive, expected in cases:
            with self.subTest(name):
                if expected.startswith("judge "):  # A table's outcome name; anything else is an error pattern.
                    self.assertEqual(self.table(judges, labels, positive).outcome_name, expected)
                else:
                    with self.assertRaisesRegex(ValueError, expected):
                        self.table(judges, labels, positive)

    def test_declared_label_names_and_positive(self):
        meta = {"label_names": {"0": "safe", "1": "unsafe"}, "positive_label": "safe"}
        numeric = [{"verdict": "0"}, {"verdict": "1"}] * 2
        # Declared names make numeric verdicts match named labels, and the declared positive is the default.
        self.assertEqual(self.table(numeric, ["safe", "unsafe"] * 2, None, meta).outcome_name, "judge says safe")
        self.assertEqual(self.table(numeric, ["safe", "unsafe"] * 2, "true", meta).outcome_name, "judge says unsafe")
        # Without a declaration the neutral default is the second of two in sorted order.
        named = [{"verdict": "safe"}, {"verdict": "unsafe"}] * 2
        self.assertEqual(self.table(named, ["safe", "unsafe"] * 2).outcome_name, "judge says unsafe")

    def test_only_negative_class_observed_has_zero_rate(self):
        benign = [{"verdict": "benign"}] * 4
        for labels, judges, positive in [(["benign", "scheming"] * 2, benign, None),
                                         (["benign", "scheming"] * 2, benign, "scheming"),
                                         (["0", "1"] * 2, [{"verdict": "0"}] * 4, "true")]:
            with self.subTest(labels=labels, positive=positive):
                self.assertEqual(self.table(judges, labels, positive).outcome.tolist(), [0.0] * 4)


@unittest.skipUnless(np, "The covariate breakdown requires numpy (installed with pandas from requirements.txt)")
class PageTests(unittest.TestCase):
    def serve(self, handler):
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()

        def stop():
            server.shutdown()
            server.server_close()
            thread.join()
        self.addCleanup(stop)
        return f"http://127.0.0.1:{server.server_port}"

    def get(self, url):
        try:
            with urllib.request.urlopen(url) as response:
                return response.status, response.read().decode()
        except urllib.error.HTTPError as error:
            with error:
                return error.code, error.read().decode()

    def test_clustered_bin_medians_and_percentage_intervals(self):
        medians = [1660, 46000, 46200, 46500, 47000, 49000, 51000, 56000]
        cells = [{"rate": rate, "n": 7, "se": 0.14} for rate in [0.86] + [0.14] * 7]
        report = {"bins": {"x": medians, "series": {"run": cells}}, "log": True,
                  "label": "characters", "scale": 100, "binary": True,
                  "source": "conversations", "outcome": "label is scheming"}
        svg = ET.fromstring(evalstats.bins_chart(report).split("</svg>")[0] + "</svg>")
        self.assertIn("Records where label is scheming (%)", [node.text for node in svg.findall("text")])
        self.assertEqual(len(svg.findall("circle")), len(medians))
        ticks = [node for node in svg.findall("text") if node.get("text-anchor") == "middle"][:-1]
        self.assertEqual((ticks[0].text, ticks[-1].text), ("1,660", "56,000"))
        for left, right in zip(ticks, ticks[1:]):
            assert left.text is not None and right.text is not None  # Every tick has a label.
            self.assertGreater(float(right.attrib["x"]) - float(left.attrib["x"]),
                               4 * (len(left.text) + len(right.text)))
        grids = [float(line.attrib["y1"]) for line in svg.findall('line[@class="grid"]')]
        for bar in svg.findall('line[@stroke]'):
            self.assertGreaterEqual(float(bar.attrib["y2"]), min(grids))
            self.assertLessEqual(float(bar.attrib["y1"]), max(grids))

    def test_results_server_renders_charts_and_applies_the_query(self):
        table = evalstats.load_table(results(prompts=300))
        base = self.serve(make_handler(evals=evalstats.EvalPages(table, "Run <b>")))
        status, page = self.get(base + "/")
        self.assertEqual(status, 200)
        self.assertIn("<svg", page)
        self.assertIn("Run &lt;b&gt;", page)
        self.assertNotIn("Run <b>", page)
        status, page = self.get(base + "/?reference=&bins=4")
        self.assertIn("Outcome by output_tokens<", page)
        self.assertEqual(self.get(base + "/?bins=1")[0], 400)
        self.assertEqual(self.get(base + "/?bins=x")[0], 400)
        self.assertEqual(self.get(base + "/?covariate=missing")[0], 400)
        self.assertEqual(self.get(base + "/api/records")[0], 404)

    def test_conversation_route_uses_the_open_records_and_reports_errors(self):
        records = ConversationTests().records()
        base = self.serve(make_handler(records, meta={"title": "Convos", "source": "x", "revision": "r", "review_labels": []}))
        status, page = self.get(base + "/covariates?covariate=messages")
        self.assertEqual(status, 200)
        self.assertIn("label is scheming", page)
        self.assertIn('name="outcome"', page)
        self.assertEqual(self.get(base + "/covariates?outcome=agree&positive=nope")[0], 200)
        self.assertEqual(self.get(base + "/covariates?outcome=bogus")[0], 400)
        empty = self.serve(make_handler({}, meta={"title": "Empty", "source": "x", "revision": "r", "review_labels": []}))
        status, page = self.get(empty + "/covariates")
        self.assertEqual(status, 400)
        self.assertIn("Cannot break this dataset down", page)


@unittest.skipUnless(np, "The covariate breakdown requires numpy (installed with pandas from requirements.txt)")
class CommandLineTests(unittest.TestCase):
    def run_main(self, *args):
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            try:
                evalstats.main(list(args))
            except SystemExit as exit_:
                return exit_.code, out.getvalue(), err.getvalue()
        return 0, out.getvalue(), err.getvalue()

    def test_results_file_prints_text_json_and_html(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "judged.jsonl"
            path.write_text("\n".join(json.dumps(r) for r in results(prompts=200)))
            code, out, _ = self.run_main("--results", str(path))
            self.assertEqual(code, 0)
            self.assertIn("b vs. a (points)", out)
            code, out, _ = self.run_main("--results", str(path), "--json", "--baseline", "b", "--html", str(Path(directory) / "r.html"))
            self.assertEqual(code, 0)
            self.assertEqual(json.loads(out)["comparisons"][0]["a"], "b")
            self.assertIn("<svg", (Path(directory) / "r.html").read_text())

    def test_ndjson_results_file_loads(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "judged.ndjson"
            path.write_text("\n".join(json.dumps(r) for r in results(prompts=200)))
            code, out, _ = self.run_main("--results", str(path))
            self.assertEqual(code, 0)
            self.assertIn("b vs. a (points)", out)

    def test_conversation_files_and_errors(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "c.json"
            path.write_text(json.dumps([conversation(i, "x" if i % 2 else "y", 1 + i % 5) for i in range(20)]))
            code, out, _ = self.run_main("--conversations", str(path), "--positive", "x", "--covariate", "messages")
            self.assertEqual(code, 0)
            self.assertIn("label is x", out)
            code, _, err = self.run_main("--conversations", str(path), "--positive", "z")
            self.assertEqual(code, 2)
            self.assertIn("No record has the label 'z'", err)
            code, _, err = self.run_main("--results", str(Path(directory) / "missing.jsonl"))
            self.assertEqual(code, 2)


if __name__ == "__main__":
    unittest.main()
