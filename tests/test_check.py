"""`loupe.py check`, and its agreement with the browser's run and annotation-layer rules."""
import contextlib
import hashlib
import io
import json
import re
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from loupe_core.runs import gepa_lane
from loupe_core.runs import gepa_replay
from loupe_core.tools import check
from loupe_core.tools import cli as loupe

ROOT = Path(__file__).resolve().parents[1]


def outcome(validate, *args):
    try:
        validate(*args)
    except check.CheckError as error:
        return str(error)
    return None


class SharedCases(unittest.TestCase):
    """tests/run-format.test.mjs runs the same cases through run-format.mjs and annotations-model.mjs."""

    def test_run_cases(self):
        for case in json.loads((ROOT / "tests/run-format-cases.json").read_text()):
            with self.subTest(case["name"]):
                self.assertEqual(outcome(check.validate_run, case["run"]), case["error"])

    def test_layer_cases(self):
        layers = json.loads((ROOT / "tests/layer-cases.json").read_text())
        for case in layers["cases"]:
            with self.subTest(case["name"]):
                self.assertEqual(outcome(check.validate_layers, case["bundle"], layers["revision"], layers["records"]),
                                 case["error"])


class Command(unittest.TestCase):
    def setUp(self):
        self.folder = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: __import__("shutil").rmtree(self.folder))

    def write(self, name, value):
        path = self.folder / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(value if isinstance(value, str) else json.dumps(value))
        return path

    def run_check(self, *args):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            status = loupe.main(["check", *map(str, args)])
        return status, output.getvalue()

    def test_examples_open(self):
        status, output = self.run_check(ROOT / "examples/oversight-run.json", ROOT / "examples/checkpoint-comparison",
                                        ROOT / "examples/gepa/seed_run.json", ROOT / "examples/conversations.json")
        self.assertEqual(status, 0, output)
        self.assertIn('Oversight run "Example run · Meeting summary oversight": 24 events in 2 iterations', output)
        self.assertIn("Experiment folder", output)
        self.assertIn("GEPA run", output)
        self.assertIn("3 records", output)

    def test_seeded_gepa_run_needs_its_source(self):
        seed, followup = ROOT / "examples/gepa/seed_run.json", ROOT / "examples/gepa/followup_run.json"
        status, output = self.run_check(followup)
        self.assertEqual(status, 1, output)
        self.assertIn(f"FAIL {followup}: run 'followup' is seeded from unknown run 'seed-run'", output)
        status, output = self.run_check(followup, seed)
        self.assertEqual(status, 0, output)
        self.assertIn(f"OK   {followup}: GEPA run", output)

    def test_gepa_seed_with_null_parents(self):
        # GEPAResult.to_dict() gives the seed the parents [None].
        run = self.write("run.json", {"candidates": [{"id": 0, "parents": [None], "score": 0.4, "text": "seed"},
                                                     {"id": 1, "parents": [0], "score": 0.6, "text": "rewrite"}]})
        status, output = self.run_check(run)
        self.assertEqual(status, 0, output)
        self.assertIn("2 candidates", output)

    def test_gepa_metric_intervals_are_checked(self):
        run = self.write("run.json", {"candidates": [{"id": 0, "score": 0.4, "text": "seed", "metrics": {"m": 0.5},
                                                      "metric_intervals": {"m": [0.6, 0.4]}}]})
        status, output = self.run_check(run)
        self.assertEqual(status, 1, output)
        self.assertIn("lists its high end before its low end", output)

    def test_gepa_run_says_what_a_replay_would_leave_out(self):
        status, output = self.run_check(ROOT / "examples/gepa/seed_run.json")
        self.assertEqual(status, 0, output)
        self.assertIn("5 candidates, 5 steps", output)
        self.assertNotIn("warning", output)
        bare = self.write("bare.json", {"candidates": [{"score": 1, "text": "Rate it."}]})
        status, output = self.run_check(bare)
        self.assertEqual(status, 0, output)
        self.assertIn("warning: The overview cannot replay this run. The run does not say how many validation examples",
                      output)
        self.assertIn('warning: The run has no "steps"', output)
        wrong = self.write("wrong.json", {"candidates": [{"score": 1, "text": "Rate it."}],
                                          "steps": [{"parent": 0, "examples": 3, "accepted": True}]})
        status, output = self.run_check(wrong)
        self.assertEqual(status, 1, output)
        self.assertIn('step 1 kept a rewrite, so it needs "candidate"', output)

    def test_gepa_run_is_replayed_to_find_what_stops_it(self):
        # Three starting prompts scored on validation examples that partly overlap.
        seeds = [{"id": n, "score": 0.5, "text": f"Prompt {n}.", "subscores": dict.fromkeys(keys, 0.5)}
                 for n, keys in enumerate(("ab", "bc", "de"))]
        path = self.write("seeds.json", {"candidates": seeds})
        status, output = self.run_check(path)
        self.assertEqual(status, 0, output)
        self.assertIn("3 candidates", output)
        self.assertNotIn("cannot replay", output)
        # The check builds the replay, so it reports a run whose frames can't be built.
        with patch.object(gepa_lane._Lane, "_join_behind", side_effect=gepa_replay.ReplayError("The counts differ.")):
            status, output = self.run_check(path)
        self.assertEqual(status, 0, output)
        self.assertIn("warning: The overview cannot replay this run. The counts differ.", output)
        with patch.object(gepa_lane._Lane, "_join_behind", side_effect=TypeError("no sum")):
            status, output = self.run_check(path)
        self.assertEqual(status, 1, output)
        self.assertIn(f"FAIL {path}: no sum", output)

    def test_work_index_is_read_as_the_overview_reads_it(self):
        status, output = self.run_check(ROOT / "examples/oversight-work.json")
        self.assertEqual(status, 0, output)
        self.assertIn("Work index: 4 work items, 4 with recorded counts", output)
        self.write("run.json", {"candidates": [{"score": 1, "text": "Rate it.", "subscores": {"a": 1}}]})
        index = self.write("work.json", [{"id": "search", "title": "Search", "annotations": [], "count_source": {
            "url": "https://example.org", "gepa": {"runs": [{"path": "run.json"}], "examples": "existing_transcripts",
                                                   "prompt": "monitor_prompt", "model": "monitor_model",
                                                   "scorer": "judge", "proposer": "monitor_rewrite"}}}])
        status, output = self.run_check(index)
        self.assertEqual(status, 1, output)
        self.assertIn("search: The GEPA replay could not be built. \"scorer\" names 'judge', which is not a stage", output)

    def test_work_index_that_the_overview_refuses(self):
        def item(**fields):
            return {"id": "a", "title": "Work", "annotations": [], **fields}

        def note(**fields):
            return {"stage": "monitor_report", "role": "used", "summary": "Read it.", **fields}

        metric = {"label": "Recall", "value": 0.5}
        unique = "Each work item needs a unique ID, title, and annotations."
        refused = [([item(), item()], unique), ([item(id="")], unique), ([item(title="")], unique),
                   ([item(date=2026)], "Invalid date in Work")]
        refused += [([item(outcome=outcome)], "Invalid outcome in Work") for outcome in (
            None, {}, {"status": "done"}, {"status": "worked", "summary": None}, {"status": "worked", "metric": None},
            {"status": "worked", "metric": {**metric, "label": ""}}, {"status": "worked", "metric": {**metric, "value": "0.5"}},
            {"status": "worked", "metric": {**metric, "baseline": None}}, {"status": "worked", "metric": {**metric, "better": "more"}})]
        bad_annotations: tuple[object, ...] = (
            None, "note", {}, note(stage="judge"), note(stage=["scorer"]), note(to="monitor_model"), note(to=[]),
            note(role="seen"), note(role=None), note(summary=""))
        refused += [([item(annotations=[bad])], "Invalid annotation in Work") for bad in bad_annotations]
        for items, message in refused:
            with self.subTest(items=items):
                path = self.write("work.json", items)
                status, output = self.run_check(path)
                self.assertEqual(status, 1, output)
                self.assertEqual(output, f"FAIL {path}: {message}\n")
        status, output = self.run_check(self.write("work.json", [
            item(date="2026-03-02", annotations=[note(), note(to="scorer"), note(to=None), note(to="")],
                 outcome={"status": "failed", "summary": "", "metric": {**metric, "baseline": 0, "better": "higher"}}),
            item(id="b")]))
        self.assertEqual(status, 0, output)
        self.assertIn("Work index: 2 work items, 0 with recorded counts", output)

    def test_gepa_seed_references(self):
        def gepa(name, seeded_from=None):
            return self.write(f"{name}.json", {"candidates": [{"score": 1, "text": "Rate it."}],
                                               **({"seeded_from": seeded_from} if seeded_from else {})})

        root, child = gepa("root"), gepa("child", {"run": "root", "candidate": 0})
        grandchild = gepa("grandchild", {"run": "child", "candidate": 0})
        status, output = self.run_check(grandchild, child, root)
        self.assertEqual(status, 0, output)
        status, output = self.run_check(grandchild, child)
        self.assertEqual(status, 1, output)
        self.assertIn(f"FAIL {grandchild}: run 'child' is seeded from unknown run 'root'", output)
        wrong = gepa("wrong", {"run": "root", "candidate": 5})
        status, output = self.run_check(wrong, root)
        self.assertEqual(status, 1, output)
        self.assertIn(f"FAIL {wrong}: run 'wrong' is seeded from unknown candidate 5", output)
        a, b = gepa("a", {"run": "b", "candidate": 0}), gepa("b", {"run": "a", "candidate": 0})
        status, output = self.run_check(a, b)
        self.assertEqual(status, 1, output)
        self.assertEqual(output.count("seeded_from references contain a cycle"), 2)

    def test_integer_too_large_for_a_float(self):
        path = self.write("run.json", {"name": "Run", "events": [
            {"stage": "Review", "iteration": "1", "summary": "Done.", "status": "passed",
             "evidence": [{"id": "t1", "record": "r", "message": 10 ** 400}]}]})
        status, output = self.run_check(path)
        self.assertEqual(status, 1)
        self.assertIn(f"FAIL {path}: Evidence needs trajectory IDs and optional reader locations.", output)

    def test_batch_summary_and_refusal(self):
        good = self.write("batch.json", {"name": "Batch", "batch": [
            {"id": "p1", "outcome": "kept", "attempts": [{"stage": "Review", "verdict": "Passed"}]}]})
        bad = self.write("bad.json", {"name": "Batch", "batch": [{"id": "p1", "outcome": "done", "attempts": []}]})
        status, output = self.run_check(good, bad)
        self.assertEqual(status, 1)
        self.assertIn(f'OK   {good}: Oversight run "Batch": 1 batch row', output)
        self.assertIn(f"FAIL {bad}: Each row needs a unique ID and a kept, lost, or pending outcome.", output)

    def test_batch_summaries_count_in_the_run_s_own_unit(self):
        row = {"outcome": "kept", "attempts": [{"stage": "Review", "verdict": "Passed"}]}
        batch = [{"id": "p1", **row}, {"id": "p2", **row}]
        comparison = self.write("cmp.json", {"name": "C", "batches": [{"name": "A", "batch": batch}, {"name": "B", "batch": batch}]})
        pairs = self.write("pairs.json", {"name": "P", "unit": "pair", "batch": batch})
        people = self.write("people.json", {"name": "Q", "unit": "person", "unit_plural": "people",
                                            "batches": [{"name": "A", "batch": batch}, {"name": "B", "batch": batch[:1]}]})
        status, output = self.run_check(comparison, pairs, people)
        self.assertEqual(status, 0, output)
        self.assertIn(f'OK   {comparison}: Batch comparison "C": 2 batches, 4 rows', output)
        self.assertIn(f'OK   {pairs}: Oversight run "P": 2 pairs', output)
        self.assertIn(f'OK   {people}: Batch comparison "Q": 2 batches, 3 people', output)

    def test_dataset_wrapper_with_run_like_metadata(self):
        records = [{"id": "a", "messages": [{"role": "user", "content": "hi"}]}]
        for key, value in (("events", ["exported"]), ("batch", "nightly"), ("batches", 3), ("candidates", ["draft"]),
                           ("gepa_result", "missing.json"), ("val_aggregate_scores", [0.5])):
            with self.subTest(key):
                path = self.write(f"{key}.json", {"title": "Wrapped", key: value, "records": records})
                status, output = self.run_check(path)
                self.assertEqual(status, 0, output)
                self.assertIn(f'OK   {path}: Dataset "Wrapped": 1 record', output)

    def test_other_dataset_objects_with_run_like_metadata(self):
        messages = [{"role": "user", "content": "hi"}]
        sides = [{"name": name, "messages": messages} for name in ("Left", "Right")]
        shapes = (("data", {"data": [{"id": "a", "messages": messages}]}, "1 record"),
                  ("conversation", {"id": "a", "messages": messages}, "1 record"),
                  ("prompt", {"prompt": "hi", "response": "hello"}, "1 record"),
                  ("stride", {"rollout_id": "a", "trace": messages}, "1 record"),
                  ("pair", {"pair_id": "a", "sides": sides}, "2 records"))
        for name, value, count in shapes:
            for key, metadata in (("events", ["exported"]), ("candidates", ["draft"])):
                with self.subTest(name, key=key):
                    path = self.write(f"{name}.json", {**value, key: metadata})
                    status, output = self.run_check(path)
                    self.assertEqual(status, 0, output)
                    self.assertEqual(output, f'OK   {path}: Dataset "{name}": {count}\n')

    def test_refused_run_that_is_not_a_dataset(self):
        run = self.write("run.json", {"name": "Run", "events": ["exported"], "data": {"rows": 1}})
        gepa = self.write("gepa.json", {"candidates": ["draft"], "messages": []})
        status, output = self.run_check(run, gepa)
        self.assertEqual(status, 1, output)
        self.assertIn(f"FAIL {run}: Event 1 needs a stage from the run’s stages", output)
        self.assertIn(f"FAIL {gepa}: {gepa}: candidate 0 must be an object", output)

    def test_run_with_records_metadata(self):
        path = self.write("run.json", {"name": "Run", "records": ["a"], "events": [
            {"stage": "Review", "iteration": "1", "summary": "Done.", "status": "passed"}]})
        status, output = self.run_check(path)
        self.assertEqual(status, 0, output)
        self.assertIn('Oversight run "Run": 1 event in 1 iteration', output)

    def test_constants_that_json_parse_rejects(self):
        for name in ("NaN", "Infinity", "-Infinity"):
            with self.subTest(name):
                run = self.write("run.json", {"name": "Run", "events": [
                    {"stage": "Review", "iteration": "1", "summary": "Done.", "status": "passed", "artifact": float(name)}]})
                layers = self.write("layers.json", {"format": "loupe-annotation-layers", "version": 1, "revision": "r",
                                                    "layers": [], "extra": float(name)})
                status, output = self.run_check(run, layers)
                self.assertEqual(status, 1)
                self.assertIn(f"FAIL {run}: JSON.parse rejects {name}.", output)
                self.assertIn(f"FAIL {layers}: JSON.parse rejects {name}.", output)

    def test_dataset_constants_that_json_parse_rejects(self):
        record = {"id": "a", "messages": [{"role": "user", "content": "hi"}]}
        for name in ("NaN", "Infinity", "-Infinity"):
            row = {**record, "artifact": {"loss": float(name)}}
            for path in (self.write("rows.jsonl", json.dumps(row)), self.write("wrapped.json", {"records": [row]})):
                with self.subTest(name, path=path.name):
                    status, output = self.run_check(path)
                    self.assertEqual(status, 1, output)
                    self.assertIn(f"FAIL {path}: Record 'a' holds NaN or Infinity, which JSON.parse rejects.", output)
        dropped = self.write("dropped.json", {"exported_loss": float("nan"), "records": [record]})
        status, output = self.run_check(dropped)
        self.assertEqual(status, 0, output)

    def test_prompt_response_rows_with_work_item_fields_are_checked_as_a_dataset(self):
        # These rows have an ID, a title and annotations, as work items do, but the conversation reader opens them.
        row = {"id": "a", "title": "Row", "annotations": [{"note": "fine"}], "prompt": "hi", "response": "hello"}
        status, output = self.run_check(self.write("rows.json", [row]))
        self.assertEqual(status, 0, output)
        self.assertNotIn("work item", output.lower())
        sides = [{"name": "Left", "messages": [{"role": "user", "content": "hi"}]},
                 {"name": "Right", "messages": [{"role": "user", "content": "hello"}]}]
        pair = {"id": "p", "title": "Pair", "annotations": [{"note": "fine"}], "pair_id": "p1", "sides": sides}
        status, output = self.run_check(self.write("pairs.json", [pair]))
        self.assertEqual(status, 0, output)
        self.assertNotIn("work item", output.lower())

    def test_work_index_constants_that_json_parse_rejects(self):
        item = {"id": "a", "title": "Work", "annotations": []}
        # The server reads 1e400 as infinity and would send it as Infinity.
        for number in ("NaN", "Infinity", "-Infinity", "1e400"):
            note = {"stage": "monitor_report", "role": "used", "summary": "NUMBER"}
            for field, value in (("summary", {**item, "annotations": [note]}), ("extra", {**item, "extra": "NUMBER"})):
                with self.subTest(number, field=field):
                    path = self.write("work.json", json.dumps([value]).replace('"NUMBER"', number))
                    status, output = self.run_check(path)
                    self.assertEqual(status, 1, output)
                    self.assertEqual(output, f"FAIL {path}: The work index holds NaN or Infinity, which JSON.parse rejects.\n")
        # The server replaces this field, so the browser never sees what the file holds.
        dropped = self.write("dropped.json", [{**item, "run_error": float("nan")}])
        status, output = self.run_check(dropped)
        self.assertEqual(status, 0, output)

    def test_gepa_evidence_constants_that_json_parse_rejects(self):
        def evidence_run(loss=0.5, coverage=0.5):
            record = {"id": "a", "messages": [{"role": "user", "content": "hi"}], "artifact": {"loss": loss}}
            dataset = self.write("evidence/conversations.json", {"records": [record]})
            revision = hashlib.sha256(dataset.read_bytes()).hexdigest()
            layers = self.write("evidence/monitor-findings.json", {"revision": revision, "layers": []})
            files = {path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in (
                dataset, layers, self.write("evidence/coverage.json", {"rate": coverage}))}
            return self.write("evidence/run.json", {"candidates": [{"score": 1, "text": "Rate it."}], "evidence": {
                "version": 1, "examples": {"e": ["a"]}, "files": files}})

        path = evidence_run()
        status, output = self.run_check(path)
        self.assertEqual(status, 0, output)
        self.assertIn(f'OK   {path}: GEPA run "run": 1 candidate', output)
        for name in ("NaN", "Infinity", "-Infinity"):
            for field in ("loss", "coverage"):
                with self.subTest(name, field=field):
                    path = evidence_run(**{field: float(name)})
                    status, output = self.run_check(path)
                    self.assertEqual(status, 1, output)
                    self.assertIn(f"FAIL {path}: the page data holds NaN or Infinity, which JSON.parse rejects", output)

    def test_judges_that_loupe_ignores_are_warnings(self):
        rows = [{"id": "a", "messages": [{"role": "user", "content": "hi"}],
                 "judges": {"monitor": {"score": 80}, "other": {"score": "high"}}},
                {"id": "b", "messages": [{"role": "user", "content": "hi"}], "judge": {"score": None}}]
        path = self.write("judged.jsonl", "\n".join(map(json.dumps, rows)))
        status, output = self.run_check(path)
        self.assertEqual(status, 0, output)
        self.assertIn("2 records, 1 with judge assessments", output)
        self.assertIn("1 record(s) have a judges entry with no verdict, finite numeric score, or samples, which Loupe ignores: 'a'", output)
        self.assertIn("1 record(s) have a judge with no verdict, finite numeric score, or samples, which Loupe ignores: 'b'", output)

    def test_judge_samples_that_loupe_cannot_read_are_warnings(self):
        message = [{"role": "user", "content": "hi"}]
        rows = [{"id": "a", "messages": message, "judges": {"m": {"samples": [0.2, {"valid": False}, {"score": 0.4}]}}},
                {"id": "b", "messages": message, "judges": {"m": {"samples": [0.2, "high"]}}},
                {"id": "c", "messages": message, "judge": {"samples": [{"score": 0.1, "valid": "yes"}]}},
                {"id": "d", "messages": message, "judges": {"m": {"samples": {"first": 0.2}}}},
                {"id": "e", "messages": message, "judges": {"m": {"sampled_scores": [0.1, 0.2], "sampled_valid": [True]}}},
                {"id": "f", "messages": message, "judges": {"m": {"sampled_scores": [0.1], "sampled_cut_off": [False]}}}]
        path = self.write("sampled.jsonl", "\n".join(map(json.dumps, rows)))
        status, output = self.run_check(path)
        self.assertEqual(status, 0, output)
        self.assertIn("6 records, 5 with judge assessments", output)
        self.assertIn("1 record(s) have a judge sample with no finite numeric score that is not marked \"valid\": false, which Loupe ignores: 'b'", output)
        self.assertIn("1 record(s) have a judge sample whose \"valid\" is not true or false, which Loupe ignores: 'c'", output)
        self.assertIn("1 record(s) have a judges entry with no verdict, finite numeric score, or samples, which Loupe ignores: 'd'", output)
        self.assertIn("1 record(s) have a sampled_valid field that is not a list of true or false, one per sampled score", output)
        self.assertNotIn("'a'", output)
        self.assertNotIn("'f'", output)

    def test_layers_need_their_dataset(self):
        dataset = self.write("records.jsonl", json.dumps({"id": "a", "messages": [{"role": "user", "content": "hi"}]}))
        from loupe_core.formats.dataset_loaders import load_conversations
        records, meta = load_conversations(dataset)
        layers = self.write("layers.json", {"format": "loupe-annotation-layers", "version": 1, "revision": meta["revision"],
                                            "layers": [{"id": "l", "name": "Findings", "annotations": [
                                                {"id": "f", "trajectory_id": next(iter(records)), "range": {"start": 0, "end": 0},
                                                 "explanation": "Why.", "source": "Reviewer", "evidence": "Seen."}]}]})
        status, output = self.run_check(layers)
        self.assertEqual(status, 1)
        self.assertIn("Pass that dataset with --dataset.", output)
        status, output = self.run_check(layers, "--dataset", dataset)
        self.assertEqual(status, 0, output)
        self.assertIn("1 layer, 1 finding, for records.jsonl", output)

    def test_refused_layer_with_a_lone_surrogate_in_its_name(self):
        dataset = self.write("records.jsonl", json.dumps({"id": "a", "messages": [{"role": "user", "content": "hi"}]}))
        from loupe_core.formats.dataset_loaders import load_conversations
        _, meta = load_conversations(dataset)
        layers = self.write("layers.json", {"format": "loupe-annotation-layers", "version": 1, "revision": meta["revision"],
                                            "layers": [{"id": "l", "name": "\ud800", "annotations": [{}]}]})
        status, output = self.run_check(layers, "--dataset", dataset)
        self.assertEqual(status, 1, output)
        self.assertIn(f"FAIL {layers}: Invalid finding in \\ud800: check unique IDs", output)

    def test_run_with_a_lone_surrogate_in_its_name(self):
        run = json.loads((ROOT / "examples/oversight-run.json").read_text())
        run["name"] = "\ud800"
        path = self.write("run.json", json.dumps(run))
        status, output = self.run_check(path)
        self.assertEqual(status, 0, output)
        self.assertIn(f'OK   {path}: Oversight run "\\ud800"', output)
        output.encode("utf-8")

    def test_dataset_without_records(self):
        for name, value in (("rows", []), ("wrapped", {"records": []})):
            with self.subTest(name):
                path = self.write(f"{name}.json", value)
                status, output = self.run_check(path)
                self.assertEqual(status, 0, output)
                self.assertIn(f'OK   {path}: Dataset "{name}": 0 records', output)

    def test_folder_without_manifest(self):
        status, output = self.run_check(self.folder)
        self.assertEqual(status, 1)
        self.assertIn("A folder must contain run.json.", output)

    def test_experiment_resource_missing(self):
        folder = self.folder / "experiment"
        manifest = json.loads((ROOT / "examples/checkpoint-comparison/run.json").read_text())
        self.write("experiment/run.json", manifest)
        status, output = self.run_check(folder)
        self.assertEqual(status, 1)
        self.assertIn("Missing resource inside the run folder", output)


class OfflinePage(unittest.TestCase):
    def test_run_rules_are_inlined(self):
        page = loupe.oversight_page({"name": "Run", "events": []}, "http://127.0.0.1:8787")
        self.assertNotIn("run-format.mjs", page)
        self.assertIn("function validate(run)", page)
        self.assertNotIn("export function", page)

    def test_the_shared_diagram_is_inlined_with_its_styles(self):
        page = loupe.oversight_page({"name": "Run", "events": []}, "http://127.0.0.1:8787")
        self.assertNotIn("stage-diagram.mjs'", page)
        self.assertNotIn('href="/stage-diagram.css"', page)
        self.assertIn("function drawDiagram(", page)
        self.assertIn(".diagram-layout", page)
        self.assertNotIn("export const", page)

    def test_the_replay_is_inlined_with_its_styles_and_no_import_is_left(self):
        page = loupe.oversight_page({"name": "Run", "events": []}, "http://127.0.0.1:8787")
        script = page[page.index('<script type="module">'):]
        for name in ("function setupFlow(", "function showFrameCaption(", "function drawTimeline(", "function diffTokens("):
            self.assertEqual(script.count(name), 1, name)
        # A module that two files import is pasted once, and every import of it is removed.
        self.assertIsNone(re.search(r"^import ", script, flags=re.MULTILINE))
        self.assertNotIn('href="/replay.css"', page)
        self.assertIn("#place-frame", page)

    def test_the_inlined_modules_share_one_scope_without_repeating_a_name(self):
        # loupe.py pastes these files into one script, where a name declared twice is a syntax error.
        declared = re.compile(r"^(?:export )?(?:async )?(?:function\*?|const|let|class) +([A-Za-z_$][\w$]*)", re.MULTILINE)
        names: dict[str, str] = {}
        for module in ("oversight.mjs", "batch-compare.mjs", "batch-pairs.mjs", "run-format.mjs", "stage-diagram.mjs",
                       "prompt-diff.mjs", "linked-run.mjs", "overview-flow.mjs", "overview-frame.mjs", "run-timeline.mjs"):
            for name in declared.findall((ROOT / "web" / module).read_text()):
                self.assertNotIn(name, names, f"{name} is declared in {module} and {names.get(name)}")
                names[name] = module
        self.assertIn("drawDiagram", names)


if __name__ == "__main__":
    unittest.main()
