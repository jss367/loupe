import copy
import json
from pathlib import Path
import unittest

from loupe_core.runs.linked_run import uploaded_linked_page


class LinkedRunTests(unittest.TestCase):
    def setUp(self):
        folder = Path(__file__).resolve().parents[1] / "examples" / "checkpoint-comparison"
        self.files = [(p.relative_to(folder).as_posix(), p.read_bytes()) for p in folder.rglob("*.json")]
        self.manifest = json.loads(dict(self.files)["run.json"])

    def test_reject_dangling_references_and_non_numeric_measurements(self):
        for key, index, changes in (
            ("resources", 0, {"candidate": 900}),
            ("resources", 1, {"inputs": ["missing"]}),
            ("resources", 0, {"file": "../prompts.json"}),
            ("checkpoints", 0, {"dataset": "prompt"}),
            ("checkpoints", 0, {"metrics": {"loss": False}}),
            ("checkpoints", 0, {"metrics": {"other": 10}}),
            ("events", 2, {"evidence": [{"id": "case", "dataset": "early", "record": "volume"}]}),
            ("events", 2, {"evidence": [{"id": "case", "dataset": "late", "record": "time", "message": 3}]}),
        ):
            with self.subTest(changes=changes):
                manifest = copy.deepcopy(self.manifest)
                manifest[key][index].update(changes)
                with self.assertRaises(ValueError):
                    uploaded_linked_page(self.files, manifest, "http://localhost")

    def test_reject_ambiguous_example_ids(self):
        files = dict(self.files)
        rows = json.loads(files["checkpoints/200/evaluations.json"])
        files["checkpoints/200/evaluations.json"] = json.dumps(rows + rows).encode()
        with self.assertRaisesRegex(ValueError, "unique string ID"):
            uploaded_linked_page(list(files.items()), self.manifest, "http://localhost")


class AgentLoopRunTests(unittest.TestCase):
    def setUp(self):
        from loupe_core.runs.linked_run import load_linked
        self.load_linked = load_linked
        folder = Path(__file__).resolve().parents[1] / "examples" / "agent-loop"
        self.files = {p.relative_to(folder).as_posix(): p.read_bytes() for p in folder.rglob("*") if p.is_file()}
        self.manifest = json.loads(self.files["run.json"])

    def load(self, manifest):
        return self.load_linked(manifest, lambda name: self.files[name])

    def test_example_loads_lineage_intervals_and_differences(self):
        linked = self.load(self.manifest)
        self.assertEqual(linked["interval_level"], 0.95)
        self.assertEqual(len(linked["differences"]), 3)
        by_id = {cp["id"]: cp for cp in linked["checkpoints"]}
        self.assertEqual(by_id["run-c"]["inputs"], ["run-a"])
        session = next(r for r in linked["resources"] if r["id"] == "session")
        self.assertEqual(len(next(iter(session["records"].values()))["messages"]), 7)

    def test_a_replay_frame_names_only_resources_the_run_lists(self):
        self.assertEqual(self.manifest["replay"]["steps"][0]["resources"], ["base"])
        for resources in (["missing"], "base", [7]):
            with self.subTest(resources=resources):
                manifest = copy.deepcopy(self.manifest)
                manifest["replay"]["steps"][0]["resources"] = resources
                with self.assertRaisesRegex(ValueError, "Replay step names an unknown resource"):
                    self.load(manifest)

    def test_reject_bad_lineage_intervals_and_differences(self):
        for changes in (
            {"checkpoints": {4: {"inputs": ["missing"]}}},
            {"checkpoints": {4: {"inputs": ["run-c"]}}},
            {"checkpoints": {4: {"inputs": ["run-a", "run-a"]}}},
            {"checkpoints": {4: {"inputs": "run-a"}}},
            {"checkpoints": {1: {"inputs": ["run-c"]}}},  # run-c already continues from run-a
            {"checkpoints": {0: {"inputs": ["run-a"]}, 1: {"inputs": ["run-b"]}, 2: {"inputs": ["base"]}}},
            {"checkpoints": {4: {"intervals": {"dev": [0.7, 0.6]}}}},
            {"checkpoints": {4: {"intervals": {"dev": [0.6]}}}},
            {"checkpoints": {4: {"intervals": {"other": [0.6, 0.7]}}}},
            {"differences": {0: {"metric": "other"}}},
            {"differences": {0: {"to": "base"}}},
            {"differences": {0: {"from": ["base"]}}},
            {"differences": {0: {"value": "0.25"}}},
            {"differences": {0: {"interval": [0.3, 0.1]}}},
            {"interval_level": 95},
        ):
            with self.subTest(changes=changes):
                manifest = copy.deepcopy(self.manifest)
                for key, edits in changes.items():
                    if isinstance(edits, dict):
                        for index, fields in edits.items():
                            manifest[key][index].update(fields)
                    else:
                        manifest[key] = edits
                with self.assertRaises(ValueError):
                    self.load(manifest)


class LineageMatchupsTests(unittest.TestCase):
    def setUp(self):
        from loupe_core.runs.linked_run import load_linked
        self.load_linked = load_linked
        folder = Path(__file__).resolve().parents[1] / "examples" / "lineage-matchups"
        self.files = {p.relative_to(folder).as_posix(): p.read_bytes() for p in folder.rglob("*") if p.is_file()}
        self.manifest = json.loads(self.files["run.json"])

    def load(self, manifest):
        return self.load_linked(manifest, lambda name: self.files[name])

    def test_example_loads_groups_splits_and_matchups(self):
        linked = self.load(self.manifest)
        self.assertEqual(linked["splits"], ["validation", "test"])
        self.assertEqual([cp["group"] for cp in linked["checkpoints"][:2]], ["Red team", "Blue team"])
        self.assertEqual([e["split"] for e in linked["checkpoints"][0]["evaluations"]], ["validation", "test"])
        self.assertEqual([d["split"] for d in linked["differences"]], ["test", "validation"])
        self.assertEqual([m["id"] for m in linked["matchup_metrics"]], ["caught", "false_alarms"])
        self.assertEqual(len(linked["matchups"]), 12)
        self.assertEqual(linked["stage_groups"], ["Red team", "Blue team"])
        self.assertEqual(linked["group_colors"]["Red team"], "#cf3940")
        self.assertIn("evaluations", self.manifest["checkpoints"][0])

    def test_single_evaluation_checkpoints_keep_working(self):
        folder = Path(__file__).resolve().parents[1] / "examples" / "checkpoint-comparison"
        files = {p.relative_to(folder).as_posix(): p.read_bytes() for p in folder.rglob("*.json")}
        manifest = json.loads(files["run.json"])
        linked = self.load_linked(manifest, lambda name: files[name])
        self.assertEqual(linked["splits"], [None])
        self.assertEqual(linked["checkpoints"][0]["evaluations"],
                         [{"split": None, "dataset": "early", "metrics": {"loss": 0.6, "accuracy": 0.5},
                           "intervals": {}}])
        self.assertNotIn("dataset", linked["checkpoints"][0])
        self.assertEqual(manifest["checkpoints"][0]["dataset"], "early")  # The manifest is left as the file gave it.
        self.assertEqual(linked["matchups"], [])

    def test_matchup_metrics_need_not_be_declared(self):
        manifest = copy.deepcopy(self.manifest)
        del manifest["matchup_metrics"]
        self.assertEqual(self.load(manifest)["matchup_metrics"], [{"id": "caught"}, {"id": "false_alarms"}])

    def test_reject_bad_groups_splits_and_matchups(self):
        evaluation = {"split": "validation", "dataset": "red-1-validation"}
        cases: tuple[dict, ...] = (
            {"checkpoints": {0: {"group": ""}}},
            {"checkpoints": {0: {"evaluations": []}}},
            {"checkpoints": {0: {"evaluations": [evaluation, evaluation]}}},
            {"checkpoints": {0: {"evaluations": [{"dataset": "red-1-validation"}]}}},
            {"checkpoints": {0: {"evaluations": [{"split": "validation", "dataset": "missing"}]}}},
            {"checkpoints": {0: {"evaluations": [{**evaluation, "metrics": {"other": 1}}]}}},
            {"checkpoints": {0: {"evaluations": [{**evaluation, "intervals": {"evasion_rate": [2, 1]}}]}}},
            {"checkpoints": {0: {"dataset": "red-1-validation"}}},
            {"differences": {0: {"split": "train"}}},
            {"differences": {0: {"split": ""}}},
            {"matchup_metrics": {0: {"higher_is_better": "yes"}}},
            {"matchup_metrics": {0: {"label": ""}}},
            {"matchup_metrics": []},  # Declared, yet the matchups give metrics it leaves out.
            {"matchups": {0: {"checkpoints": ["red-1"]}}},
            {"matchups": {0: {"checkpoints": ["red-1", "missing"]}}},
            {"matchups": {0: {"checkpoints": ["red-1", "red-2"]}}},
            {"matchups": {0: {"checkpoints": ["blue-1", "red-1"]}}},
            {"matchups": {1: {"metric": "caught"}}},  # A second "caught" for red-1 against blue-1.
            {"matchups": {0: {"metric": "undeclared"}}},
            {"matchups": {0: {"value": None}}},
            {"matchups": {0: {"interval": [0.7, 0.5]}}},
            {"matchups": {0: {"count": -1}}},
            {"matchups": {0: {"count": 2.5}}},
            {"matchups": {0: {"count": 2**53}}},
            {"matchups": {0: {"evidence": [{"dataset": "games", "record": "missing"}]}}},
            {"matchups": {0: {"evidence": [{"dataset": "games", "record": "red-3-blue-2-game-7", "message": 9}]}}},
            {"matchups": {0: {"evidence": "games"}}},
            {"matchups": "all"},
        )
        for changes in cases:
            with self.subTest(changes=changes):
                manifest = copy.deepcopy(self.manifest)
                for key, edits in changes.items():
                    if isinstance(edits, dict):
                        for index, fields in edits.items():
                            manifest[key][index].update(fields)
                    else:
                        manifest[key] = edits
                with self.assertRaises(ValueError):
                    self.load(manifest)

    def test_ungrouped_checkpoint_cannot_play_a_matchup(self):
        manifest = copy.deepcopy(self.manifest)
        del manifest["checkpoints"][0]["group"]
        with self.assertRaisesRegex(ValueError, "need groups"):
            self.load(manifest)
