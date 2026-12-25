import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from loupe_core.runs.overview_counts import resolve_counts


class RecordedCountsTest(unittest.TestCase):
    def item(self, *metrics):
        return {"id": "review", "count_source": {
            "checkout": "/local/experiment", "revision": "a" * 40, "path": "results.json",
            "url": "https://example.org/results", "metrics": metrics,
        }}

    @patch("loupe_core.runs.work_files.subprocess.check_output", return_value=b'{"n":0,"pairs":["a","b"]}')
    def test_zero_and_collection_length_are_read_from_the_pinned_artifact(self, read):
        item = self.item({"stage": "writer", "label": "Failures", "field": ["n"]},
                         {"stage": "monitor", "to": "score", "label": "Pairs", "field": ["pairs"], "length": True})
        result = resolve_counts([item])[0]
        self.assertEqual(read.call_args.args[0][-1], "a" * 40 + ":results.json")
        self.assertNotIn("count_source", result)
        steps = result["recorded_flow"]["steps"]
        self.assertEqual([s["transfers"][0]["count"] for s in steps], [0, 2])

    @patch("loupe_core.runs.work_files.subprocess.check_output", return_value=b'{"score":0.75}')
    def test_invalid_count_does_not_block_other_work_or_become_zero(self, read):
        items = [self.item({"stage": "monitor", "label": "Cases", "field": ["score"]}), {"id": "other"}]
        first, second = resolve_counts(items)
        self.assertIn("count_error", first)
        self.assertNotIn("recorded_flow", first)
        self.assertEqual(second, {"id": "other"})

    @patch("loupe_core.runs.work_files.subprocess.check_output", return_value=b'{"n":4}')
    def test_metric_url_is_kept_and_must_be_text(self, read):
        linked = resolve_counts([self.item({"stage": "monitor", "label": "Cases", "field": ["n"], "url": "/?q=late"})])[0]
        self.assertEqual(linked["recorded_flow"]["steps"][0]["transfers"], [{"source": "monitor", "count": 4, "url": "/?q=late"}])
        for url in ("", 7, None):
            with self.subTest(url=url):
                broken = resolve_counts([self.item({"stage": "monitor", "label": "Cases", "field": ["n"], "url": url})])[0]
                self.assertIn("count_error", broken)


class UnpinnedFileTest(unittest.TestCase):
    def test_a_source_without_a_commit_reads_a_file_beside_the_work_index(self):
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "counts.json").write_text(json.dumps({"n": 5}))
            item = {"id": "example", "count_source": {"path": "counts.json", "url": "https://example.org/counts",
                                                       "metrics": [{"stage": "data", "label": "Rows", "field": ["n"]}]}}
            with patch("loupe_core.runs.work_files.subprocess.check_output") as git:
                result = resolve_counts([item], folder)[0]
            git.assert_not_called()
        self.assertEqual(result["recorded_flow"]["steps"][0]["transfers"][0]["count"], 5)

    def test_a_commit_still_needs_its_checkout(self):
        item = {"id": "half", "count_source": {"revision": "c" * 40, "path": "counts.json", "url": "https://example.org",
                                               "metrics": [{"stage": "data", "label": "Rows", "field": ["n"]}]}}
        self.assertIn("count_error", resolve_counts([item])[0])

    def test_an_entry_that_is_not_an_object_passes_through(self):
        items = resolve_counts(["not an item", None, {"id": "kept", "count_source": None}])
        self.assertEqual(items, ["not an item", None, {"id": "kept"}])

    def test_the_bundled_example_resolves_with_links(self):
        folder = Path(__file__).resolve().parents[1] / "examples"
        items = resolve_counts(json.loads((folder / "oversight-work.json").read_text()), folder)
        flows = [item["recorded_flow"] for item in items if "recorded_flow" in item]
        self.assertTrue(flows)
        self.assertFalse([item for item in items if "count_error" in item])
        self.assertTrue(any("url" in t for flow in flows for step in flow["steps"] for t in step["transfers"]))
        self.assertTrue(any("detail" in step and "links" in step for flow in flows for step in flow["steps"]))
        self.assertTrue(any("links" in mark for flow in flows for step in flow["steps"] for mark in step.get("marks", [])))


class RecordedStepsTest(unittest.TestCase):
    def item(self, field):
        return {"id": "review", "count_source": {
            "checkout": "/local/experiment", "revision": "b" * 40, "path": "flow.json",
            "url": "https://example.org/flow", "steps": field,
        }}

    def read(self, artifact):
        return patch("loupe_core.runs.work_files.subprocess.check_output", return_value=json.dumps(artifact).encode())

    def test_steps_keep_lanes_and_marks(self):
        frames = [
            {"label": "Start", "transfers": [{"source": "data", "target": "monitor", "count": 4, "lane": "Run A"}],
             "marks": [{"stage": "prompt", "text": "best 0.5", "lane": "Run A"}]},
            {"label": "Only a mark", "marks": [{"stage": "prompt", "text": "stopped"}]},
        ]
        with self.read({"replay": {"frames": frames}}):
            result = resolve_counts([self.item(["replay", "frames"])])[0]
        steps = result["recorded_flow"]["steps"]
        self.assertEqual(steps[0]["transfers"], [{"source": "data", "count": 4, "target": "monitor", "lane": "Run A"}])
        self.assertEqual(steps[0]["marks"], [{"stage": "prompt", "text": "best 0.5", "lane": "Run A"}])
        self.assertEqual(steps[1], {"label": "Only a mark", "transfers": [], "marks": [{"stage": "prompt", "text": "stopped"}]})

    def test_a_transfer_keeps_what_it_carries_and_an_unknown_kind_is_refused(self):
        move = lambda carries: {"source": "training", "target": "monitor", "count": 1, "carries": carries}
        with self.read({"frames": [{"label": "Train", "transfers": [move("model")]}]}):
            result = resolve_counts([self.item(["frames"])])[0]
        self.assertEqual(result["recorded_flow"]["steps"][0]["transfers"],
                         [{"source": "training", "count": 1, "target": "monitor", "carries": "model"}])
        with self.read({"frames": [{"label": "Train", "transfers": [move("weights")]}]}):
            result = resolve_counts([self.item(["frames"])])[0]
        self.assertNotIn("recorded_flow", result)
        self.assertEqual(result["count_error"], "The configured count artifact could not be read.")

    def test_a_transfer_keeps_its_url(self):
        frames = [{"label": "Score", "transfers": [{"source": "data", "target": "monitor", "count": 2, "url": "/catalog?dataset=d"}]}]
        with self.read({"frames": frames}):
            result = resolve_counts([self.item(["frames"])])[0]
        self.assertEqual(result["recorded_flow"]["steps"][0]["transfers"][0]["url"], "/catalog?dataset=d")

    def test_a_transfer_keeps_the_records_it_names(self):
        wanted = {"group": "A", "passed": True, "score": 4, "note": None, "serial": 2**53 + 1}
        frames = [{"label": "Score", "transfers": [{"source": "data", "count": 2, "records": wanted,
                                                    "dataset": "scenarios", "project": "runs"}]}]
        with self.read({"frames": frames}):
            result = resolve_counts([self.item(["frames"])])[0]
        transfer = result["recorded_flow"]["steps"][0]["transfers"][0]
        self.assertEqual((transfer["records"], transfer["dataset"], transfer["project"]),
                         ({**wanted, "serial": str(2**53 + 1)}, "scenarios", "runs"))

    def test_a_list_of_values_selects_records_with_any_of_them(self):
        frames: list[dict] = [{"label": "Score", "transfers": [{"source": "data", "count": 4,
                                                    "records": {"pair_id": ["p1", "p2"], "serial": [1, 2**53 + 1]}}]}]
        with self.read({"frames": frames}):
            result = resolve_counts([self.item(["frames"])])[0]
        self.assertEqual(result["recorded_flow"]["steps"][0]["transfers"][0]["records"],
                         {"pair_id": ["p1", "p2"], "serial": [1, str(2**53 + 1)]})
        for wrong in ([], [["p1"]], [{"id": 1}]):
            frames[0]["transfers"][0]["records"] = {"pair_id": wrong}
            with self.read({"frames": frames}):
                self.assertIn("count_error", resolve_counts([self.item(["frames"])])[0])

    def drops(self, *frames):
        steps = [{"label": "Step " + str(i), "transfers": transfers} for i, transfers in enumerate(frames, 1)]
        with self.read({"frames": steps}):
            return resolve_counts([self.item(["frames"])])[0]["recorded_flow"].get("drops", [])

    def test_a_replay_loses_items_where_fewer_leave_a_stage_than_arrived(self):
        move = lambda source, target, count, lane="A": {"source": source, "target": target, "count": count, "lane": lane}
        drops = self.drops([move("tasks", "writer", 24), move("tasks", "writer", 24, "B")],
                           [move("writer", "draft", 21), move("writer", "draft", 24, "B")],
                           [move("draft", "checker", 21), move("draft", "checker", 24, "B")],
                           [move("checker", "verifier", 20), move("checker", "fixer", 1),
                            move("checker", "verifier", 22, "B")])
        self.assertEqual(drops, [
            {"stage": "writer", "count": 21, "total": 24, "step": 1, "replay": True, "lane": "A"},
            {"stage": "checker", "count": 22, "total": 24, "step": 3, "replay": True, "lane": "B"}])

    def test_another_round_on_the_same_items_neither_adds_nor_loses_them(self):
        move = lambda source, target, count: {"source": source, "target": target, "count": count}
        drops = self.drops([move("draft", "finder", 20)], [move("finder", "finder", 20)],
                           [move("finder", "finder", 20)], [{"source": "finder", "count": 16}])
        self.assertEqual(drops, [{"stage": "finder", "count": 16, "total": 20, "step": 3, "replay": True}])

    def test_items_that_leave_beyond_those_that_arrived_are_counted_twice(self):
        drops = self.drops([{"source": "tasks", "target": "writer", "count": 3}],
                           [{"source": "writer", "target": "draft", "count": 5}])
        self.assertEqual(drops, [{"stage": "writer", "count": 5, "total": 3, "step": 1, "replay": True}])

    def test_copies_retries_ends_and_named_units_balance(self):
        move = lambda source, target, count, **more: {"source": source, "target": target, "count": count, **more}
        drops = self.drops(
            # A stage that sends before anything reaches it is where the items start.
            [move("tasks", "writer", 4)],
            # The same run is recorded twice: a trajectory and its self-report.
            [move("writer", "trajectory", 4), move("writer", "report", 4)],
            [move("trajectory", "checker", 4)],
            # One goes back for a retry and returns; the others pass.
            [move("checker", "fixer", 1), move("checker", "monitor", 3)],
            [move("fixer", "writer", 1)],
            [move("writer", "trajectory", 1)], [move("trajectory", "checker", 1)], [move("checker", "monitor", 1)],
            # Each transcript becomes five sampled answers, and their mean is one score again.
            [move("monitor", "reports", 20, unit="answers")], [move("reports", "scorer", 4)],
            # Items that end at a stage have left it.
            [{"source": "scorer", "count": 4}])
        self.assertEqual(drops, [])

    def test_a_stage_fed_again_settles_its_earlier_batch(self):
        drops = self.drops([{"source": "drafts", "target": "finder", "count": 20}], [{"source": "finder", "count": 16}],
                           [{"source": "drafts", "target": "finder", "count": 20}],
                           [{"source": "finder", "target": "fixer", "count": 20}])
        self.assertEqual(drops, [{"stage": "finder", "count": 16, "total": 20, "step": 1, "replay": True}])

    def test_a_loss_repeated_on_every_round_is_one_finding(self):
        rounds = [[{"source": "scores", "target": "coach", "count": 3}], [{"source": "coach", "target": "rewrite", "count": 1}]]
        drops = self.drops(*rounds, *rounds, *rounds)
        self.assertEqual(drops, [{"stage": "coach", "count": 3, "total": 9, "step": 1, "replay": True,
                                  "batches": 3, "last_step": 5}])

    def test_a_loss_after_a_balanced_batch_of_another_unit_is_found(self):
        move = lambda source, target, count, unit: {"source": source, "target": target, "count": count, "unit": unit}
        drops = self.drops([move("data", "checker", 10, "transcripts")], [move("checker", "monitor", 10, "transcripts")],
                           [move("data", "checker", 5, "answers")], [move("checker", "monitor", 4, "answers")])
        self.assertEqual(drops, [{"stage": "checker", "count": 4, "total": 5, "step": 3, "replay": True, "unit": "answers"}])

    def test_a_conversion_is_not_a_loss_in_any_batch(self):
        rounds = [[{"source": "data", "target": "monitor", "count": 4}],
                  [{"source": "monitor", "target": "reports", "count": 20, "unit": "answers"}],
                  [{"source": "reports", "target": "scorer", "count": 4}]]
        self.assertEqual(self.drops(*rounds, *rounds), [])

    def test_losses_of_different_units_are_separate_findings(self):
        batch = lambda arrived, left, unit: [[{"source": "data", "target": "checker", "count": arrived, "unit": unit}],
                                             [{"source": "checker", "target": "monitor", "count": left, "unit": unit}]]
        drops = self.drops(*batch(10, 9, "transcripts"), *batch(100, 90, "answers"), *batch(10, 8, "transcripts"))
        self.assertEqual(drops, [
            {"stage": "checker", "count": 17, "total": 20, "step": 1, "replay": True, "unit": "transcripts",
             "batches": 2, "last_step": 5},
            {"stage": "checker", "count": 90, "total": 100, "step": 3, "replay": True, "unit": "answers"}])

    def test_a_transfer_unit_must_be_text(self):
        with self.read({"frames": [{"label": "A", "transfers": [{"source": "a", "count": 1, "unit": 5}]}]}):
            self.assertIn("count_error", resolve_counts([self.item(["frames"])])[0])

    def test_malformed_steps_are_an_error(self):
        for frames in ([], [{"label": "Empty"}], [{"label": "Bad", "transfers": [{"source": "a", "count": -1}]}],
                       [{"label": "Bad", "marks": [{"stage": "a", "text": 3}]}], ["not a step"],
                       [{"label": "Bad", "transfers": [{"source": "a", "count": 1, "url": ["/"]}]}],
                       [{"label": "Bad", "transfers": [{"source": "a", "count": 1, "records": {}}]}],
                       [{"label": "Bad", "transfers": [{"source": "a", "count": 1, "records": {"group": {"A": 1}}}]}],
                       [{"label": "Bad", "transfers": [{"source": "a", "count": 1, "dataset": ""}]}]):
            with self.subTest(frames=frames), self.read({"frames": frames}):
                result = resolve_counts([self.item(["frames"])])[0]
                self.assertIn("count_error", result)
                self.assertNotIn("recorded_flow", result)

    def test_metrics_and_steps_together_are_an_error(self):
        item = self.item(["frames"])
        item["count_source"]["metrics"] = []
        with self.read({"frames": [{"label": "A", "marks": [{"stage": "a", "text": "x"}]}]}):
            self.assertIn("count_error", resolve_counts([item])[0])

    def test_steps_and_marks_keep_their_detail_and_links(self):
        link = {"label": "Candidate prompt", "url": "/oversight/prompts?work=review&annotation=0"}
        frames = [{"label": "Score", "detail": "Scored 40 records.", "links": [link],
                   "transfers": [{"source": "data", "target": "monitor", "count": 40}],
                   "marks": [{"stage": "prompt", "text": "0.75", "detail": "Kept the candidate.", "links": [link]}]}]
        with self.read({"frames": frames}):
            step = resolve_counts([self.item(["frames"])])[0]["recorded_flow"]["steps"][0]
        self.assertEqual(step["detail"], "Scored 40 records.")
        self.assertEqual(step["links"], [link])
        self.assertEqual(step["marks"], [{"stage": "prompt", "text": "0.75", "detail": "Kept the candidate.", "links": [link]}])

    def test_a_mark_can_be_highlighted(self):
        marks = [{"stage": "prompt", "text": "new best", "highlight": True}, {"stage": "prompt", "text": "best", "highlight": False}]
        with self.read({"frames": [{"label": "Score", "marks": marks}]}):
            step = resolve_counts([self.item(["frames"])])[0]["recorded_flow"]["steps"][0]
        self.assertEqual(step["marks"], [{"stage": "prompt", "text": "new best", "highlight": True},
                                         {"stage": "prompt", "text": "best"}])
        with self.read({"frames": [{"label": "Score", "marks": [{"stage": "prompt", "text": "x", "highlight": "yes"}]}]}):
            self.assertIn("count_error", resolve_counts([self.item(["frames"])])[0])

    def test_marks_name_prompts_from_the_artifact_s_prompt_table(self):
        frames = [{"label": "Score", "marks": [{"stage": "prompt", "text": "best", "prompts": [{"id": "p1", "label": "Prompt 1"}]}]}]
        table = {"p0": {"text": "first"}, "p1": {"label": "Rewrite", "text": "second", "parent": "p0"}}
        item = self.item(["frames"])
        item["count_source"]["prompts"] = ["prompts"]
        with self.read({"frames": frames, "prompts": table}):
            flow = resolve_counts([item])[0]["recorded_flow"]
        self.assertEqual(flow["prompts"], table)
        self.assertEqual(flow["steps"][0]["marks"][0]["prompts"], [{"id": "p1", "label": "Prompt 1"}])

    def test_a_mark_naming_an_unknown_prompt_is_an_error(self):
        mark = {"stage": "prompt", "text": "best", "prompts": [{"id": "p9", "label": "Prompt 9"}]}
        for table in (None, {"p1": {"text": "x"}}, {"p9": {"label": "no text"}}, {"p9": {"text": "x", "parent": "p0"}}):
            item = self.item(["frames"])
            if table is not None:
                item["count_source"]["prompts"] = ["prompts"]
            with self.subTest(table=table), self.read({"frames": [{"label": "A", "marks": [mark]}], "prompts": table}):
                result = resolve_counts([item])[0]
                self.assertIn("count_error", result)
                self.assertNotIn("recorded_flow", result)

    def test_malformed_detail_or_links_are_an_error(self):
        mark = {"stage": "a", "text": "x"}
        for extra in ({"detail": 3}, {"detail": ""}, {"links": "https://example.org"}, {"links": ["https://example.org"]},
                      {"links": [{"label": "Open"}]}, {"links": [{"label": "", "url": "/x"}]}):
            for frame in ({"label": "A", "marks": [mark], **extra}, {"label": "A", "marks": [{**mark, **extra}]}):
                with self.subTest(frame=frame), self.read({"frames": [frame]}):
                    result = resolve_counts([self.item(["frames"])])[0]
                    self.assertIn("count_error", result)
                    self.assertNotIn("recorded_flow", result)


class WorkFileFlowTest(unittest.TestCase):
    def test_a_work_file_cannot_supply_its_own_recorded_flow(self):
        item = {"id": "inline", "recorded_flow": {"steps": [{"label": "A", "marks": [{"stage": "a", "text": "<x>"}]}]}}
        self.assertEqual(resolve_counts([item])[0], {"id": "inline"})

    def test_a_work_file_cannot_supply_any_field_loupe_builds(self):
        stale = {"run_summary": {"name": "Stale", "events": 9, "failed": 9, "stages": {}}, "run_error": "Stale error.",
                 "recorded_flow": {"url": "/stale", "steps": []}, "count_error": "Stale error."}
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "run.json").write_text(json.dumps({"name": "Synthetic run", "events": [
                {"stage": "a", "status": "passed", "iteration": "1", "summary": "Ran."}]}))
            Path(folder, "counts.json").write_text(json.dumps({"n": 4}))
            linked, unlinked = resolve_counts([
                {"id": "linked", "run": {"path": "run.json"}, **stale,
                 "count_source": {"path": "counts.json", "url": "/counts", "metrics": [{"label": "Rows", "stage": "a", "field": ["n"]}]}},
                {"id": "unlinked", **stale}], folder)
        self.assertEqual(linked["run_summary"]["name"], "Synthetic run")
        self.assertEqual(linked["recorded_flow"]["url"], "/counts")
        self.assertNotIn("run_error", linked)
        self.assertNotIn("count_error", linked)
        self.assertEqual(unlinked, {"id": "unlinked"})


class DropsTest(unittest.TestCase):
    def item(self, *metrics):
        return {"id": "review", "count_source": {"path": "counts.json", "url": "https://example.org/counts", "metrics": metrics}}

    def resolve(self, artifact, *metrics):
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "counts.json").write_text(json.dumps(artifact))
            return resolve_counts([self.item(*metrics)], folder)[0]

    def test_a_metric_of_an_earlier_metric_records_the_items_that_dropped_out(self):
        result = self.resolve(
            {"sent": 976, "scored": 812},
            {"label": "Sent", "stage": "data", "to": "monitor", "field": ["sent"]},
            {"label": "Scored", "stage": "report", "to": "scorer", "field": ["scored"], "of": "Sent", "dropped_url": "/?q=timeout"},
        )
        self.assertEqual(result["recorded_flow"]["drops"], [
            {"label": "Scored", "of": "Sent", "count": 812, "total": 976, "stage": "report", "to": "scorer", "url": "/?q=timeout"}])
        self.assertEqual(len(result["recorded_flow"]["steps"]), 2)

    def test_counts_without_of_record_no_drops(self):
        result = self.resolve({"n": 3}, {"label": "Rows", "stage": "data", "field": ["n"]})
        self.assertNotIn("drops", result["recorded_flow"])

    def test_of_must_name_an_earlier_metric(self):
        for of in ("Later", "Missing", 3):
            with self.subTest(of=of):
                result = self.resolve({"a": 3, "b": 2},
                                      {"label": "Earlier", "stage": "data", "field": ["a"], "of": of},
                                      {"label": "Later", "stage": "data", "field": ["b"]})
                self.assertIn("count_error", result)

    def test_metric_labels_must_be_unique(self):
        result = self.resolve({"a": 10, "b": 2, "c": 1},
                              {"label": "Sent", "stage": "data", "field": ["a"]},
                              {"label": "Sent", "stage": "data", "field": ["b"]},
                              {"label": "Scored", "stage": "report", "field": ["c"], "of": "Sent"})
        self.assertIn("count_error", result)
        self.assertNotIn("recorded_flow", result)

    def test_a_count_cannot_exceed_the_count_it_is_part_of(self):
        metrics = ({"label": "Sent", "stage": "data", "field": ["sent"]},
                   {"label": "Scored", "stage": "report", "field": ["scored"], "of": "Sent"})
        result = self.resolve({"sent": 3, "scored": 4}, *metrics)
        self.assertIn("count_error", result)
        self.assertNotIn("recorded_flow", result)
        self.assertNotIn("count_error", self.resolve({"sent": 3, "scored": 3}, *metrics))


class RunSummaryTest(unittest.TestCase):
    def resolve(self, run, source=None):
        with tempfile.TemporaryDirectory() as folder:
            if isinstance(run, dict) and "events" in run:
                run = {"name": "Synthetic run", **run}
            Path(folder, "run.json").write_text(json.dumps(run))
            return resolve_counts([{"id": "run", "run": source or {"path": "run.json"}}], folder)[0]

    def event(self, stage, status, iteration="1", summary="Done."):
        return {"iteration": iteration, "stage": stage, "status": status, "summary": summary}

    def test_the_summary_counts_failed_and_skipped_events_by_stage(self):
        run = {"name": "Synthetic run", "events": [
            self.event("writer", "passed"), self.event("checker", "failed", summary="Bad citation."),
            self.event("checker", "passed", "2"), self.event("monitor", "skipped"), self.event("scorer", "recorded")]}
        result = self.resolve(run)
        self.assertEqual(result["run"], {"path": "run.json"})
        summary = result["run_summary"]
        self.assertEqual((summary["name"], summary["events"], summary["failed"]), ("Synthetic run", 5, 1))
        self.assertEqual(summary["stages"]["checker"],
                         {"events": 2, "failed": 1, "skipped": 0, "failures": [{"iteration": "1", "summary": "Bad citation."}]})
        self.assertEqual(summary["stages"]["monitor"]["skipped"], 1)

    def test_a_run_needs_a_name_as_the_run_viewer_requires(self):
        events = [self.event("writer", "failed")]
        for name in ("", "  ", 3, None):
            with self.subTest(name=name):
                result = self.resolve({"name": name, "events": events})
                self.assertIn("run_error", result)
                self.assertNotIn("run_summary", result)
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "run.json").write_text(json.dumps({"events": events}))
            result = resolve_counts([{"id": "run", "run": {"path": "run.json"}}], folder)[0]
        self.assertIn("run_error", result)
        self.assertNotIn("run_summary", result)

    def test_a_stage_lists_only_its_first_failures(self):
        run = {"events": [self.event("checker", "failed", str(n)) for n in range(8)]}
        stage = self.resolve(run)["run_summary"]["stages"]["checker"]
        self.assertEqual(stage["failed"], 8)
        self.assertEqual([f["iteration"] for f in stage["failures"]], ["0", "1", "2", "3", "4"])

    def test_an_unreadable_run_is_an_error_on_that_item_only(self):
        run: object
        for run in ({"events": []}, {"events": [self.event("a", "exploded")]}, {"events": [{"stage": "a"}]}, [1, 2]):
            with self.subTest(run=run):
                result = self.resolve(run)
                self.assertIn("run_error", result)
                self.assertNotIn("run_summary", result)
        self.assertIn("run_error", self.resolve({"events": [self.event("a", "passed")]}, {"path": "missing.json"}))

    def test_every_event_needs_an_iteration_and_a_summary(self):
        for status in ("passed", "failed", "skipped", "recorded"):
            for field in ("iteration", "summary"):
                missing = self.event("writer", status)
                del missing[field]
                malformed = [{**missing, field: value} for value in ("", "  ", 3, None)]
                for event in (missing, *malformed):
                    with self.subTest(event=event):
                        result = self.resolve({"events": [self.event("writer", "passed"), event]})
                        self.assertIn("run_error", result)
                        self.assertNotIn("run_summary", result)

    def test_failures_past_the_listed_ones_need_an_iteration_and_a_summary(self):
        events = [self.event("checker", "failed", str(n)) for n in range(8)]
        del events[-1]["summary"]
        result = self.resolve({"events": events})
        self.assertIn("run_error", result)
        self.assertNotIn("run_summary", result)

    def test_events_must_name_a_stage_the_run_declares(self):
        events = [self.event("writer", "passed"), self.event("checker", "failed")]
        declared = self.resolve({"stages": [{"id": "writer"}, {"id": "checker"}], "events": events})
        self.assertEqual(declared["run_summary"]["stages"]["checker"]["failed"], 1)
        # The run viewer refuses duplicate stage IDs, so the overview does too.
        for stages in ([{"id": "writer"}, {"id": "chekcer"}], [], None, ["writer", "checker"],
                       [{"id": "writer"}, {"id": "checker"}, {"id": "writer"}]):
            with self.subTest(stages=stages):
                result = self.resolve({"stages": stages, "events": events})
                self.assertIn("run_error", result)
                self.assertNotIn("run_summary", result)

    def test_an_experiment_folder_with_events_needs_resources_the_run_viewer_accepts(self):
        def resolve(resource, files):
            run = {"format": "loupe.run.v1", "name": "Synthetic run", "resources": [resource],
                   "events": [{**self.event("writer", "failed"), "resources": ["notes"]}]}
            with tempfile.TemporaryDirectory() as folder:
                Path(folder, "run.json").write_text(json.dumps(run))
                for name, text in files.items():
                    Path(folder, name).write_text(text)
                return resolve_counts([{"id": "run", "run": {"path": "run.json"}}], folder)[0]

        notes = {"id": "notes", "label": "Notes", "kind": "artifact", "file": "notes.txt"}
        self.assertEqual(resolve(notes, {"notes.txt": "Synthetic notes."})["run_summary"]["failed"], 1)
        for resource, files in ((notes, {}), ({**notes, "kind": "unknown"}, {"notes.txt": "x"}),
                                ({**notes, "file": "../notes.txt"}, {"notes.txt": "x"})):
            with self.subTest(resource=resource, files=files):
                result = resolve(resource, files)
                self.assertIn("run_error", result)
                self.assertNotIn("run_summary", result)

    def test_a_work_file_cannot_supply_its_own_run_error(self):
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "run.json").write_text(json.dumps({"name": "Synthetic run", "events": [self.event("a", "passed")]}))
            items = resolve_counts([{"id": "linked", "run": {"path": "run.json"}, "run_error": "Stale error."},
                                    {"id": "unlinked", "run_error": "Stale error."}], folder)
        self.assertIn("run_summary", items[0])
        self.assertNotIn("run_error", items[0])
        self.assertEqual(items[1], {"id": "unlinked"})

    def test_a_valid_run_without_events_has_no_summary_and_no_error(self):
        batch = {"name": "Synthetic batch", "batch": [{"id": "a", "outcome": "kept", "attempts": [{"stage": "writer", "verdict": "kept"}]}]}
        result = self.resolve(batch)
        self.assertNotIn("run_summary", result)
        self.assertNotIn("run_error", result)
        # A valid experiment folder passes the same checks that its page runs.
        examples = Path(__file__).resolve().parents[1] / "examples"
        result = resolve_counts([{"id": "folder", "run": {"path": "checkpoint-comparison"}}], examples)[0]
        self.assertNotIn("run_error", result)

    def test_an_invalid_run_without_events_is_an_error_as_the_run_viewer_refuses_it(self):
        run: object
        for run in ({"format": "loupe.run.v1"}, {"batches": []}, {"name": "Synthetic batch", "batch": []}, {}):
            with self.subTest(run=run):
                result = self.resolve(run)
                self.assertIn("run_error", result)
                self.assertNotIn("run_summary", result)

    def test_the_bundled_example_links_a_run_with_failures(self):
        folder = Path(__file__).resolve().parents[1] / "examples"
        items = resolve_counts(json.loads((folder / "oversight-work.json").read_text()), folder)
        linked = [item for item in items if "run_summary" in item]
        self.assertTrue(linked)
        self.assertTrue(all(item["run_summary"]["failed"] for item in linked))
        self.assertTrue(any(item["recorded_flow"].get("drops") for item in items if "recorded_flow" in item))
