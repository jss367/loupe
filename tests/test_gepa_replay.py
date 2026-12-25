"""Exercise gepa_replay.py and the modules it builds on (gepa_facts.py, gepa_routes.py, gepa_lane.py): the facts a
run file states, the routes on the diagram, and the frames built from both."""
import itertools
import re
import json
import subprocess
import tempfile
import unittest
from collections import Counter
from pathlib import Path
from unittest.mock import patch

from loupe_core.runs import gepa_facts
from loupe_core.runs import gepa_lane
from loupe_core.runs import gepa_replay
from loupe_core.runs import gepa_routes
from loupe_core.runs.export_gepa import RunError, read_run
from loupe_core.runs.overview_counts import resolve_counts

ROOT = Path(__file__).resolve().parents[1]
DIAGRAM = json.loads((ROOT / "examples/oversight-run.json").read_text())
PARTS = {"examples": "existing_transcripts", "prompt": "monitor_prompt", "model": "monitor_model",
         "scorer": "scorer", "proposer": "monitor_rewrite"}
CONNECTIONS = {(s["id"], n["to"]) for s in DIAGRAM["stages"] for n in s.get("next", [])}


def candidate(cid, parents=(), score=0.5, examples=2):
    return {"id": cid, "parents": list(parents), "score": score, "text": f"prompt {cid}",
            "subscores": {f"e{n}": score for n in range(examples)}}


def step(parent, accepted, candidate=None, **more):
    made = {"parent": parent, "examples": 3, "accepted": accepted, **more}
    if candidate is not None:
        made["candidate"] = candidate
    return made



def short(label):
    """A frame's label with its step head shortened to "Step N", so tests of the text don't depend on the step count
    and the frame's place in its step, which test_frames_name_their_step_and_part checks."""
    return re.sub(r"^(Step [^\s,]+)(?: of \d+)?(?:, part \d+ of \d+)?", r"\1", label)

class Files(unittest.TestCase):
    maxDiff = None
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.folder = Path(self.tmp.name)

    def run_file(self, name="run.json", **fields):
        path = self.folder / name
        fields.setdefault("candidates", [candidate(0), candidate(1, [0], 0.7)])
        path.write_text(json.dumps(fields), encoding="utf-8")
        return path

    def frames(self, *names, parts=PARTS, **source):
        runs = [{"path": name, "lane": f"Run {n}"} if len(names) > 1 else {"path": name} for n, name in enumerate(names, 1)]
        item = {"id": "search", "count_source": {"url": "https://example.org", "gepa": {"runs": runs, **parts}, **source}}
        return resolve_counts([item], self.folder, DIAGRAM)[0]


class StepFactsTest(Files):
    def refuses(self, message, **fields):
        with self.assertRaisesRegex(RunError, message):
            read_run(self.run_file(**fields))

    def test_a_run_without_steps_still_opens(self):
        run = read_run(self.run_file())
        self.assertIsNone(run["replay"]["steps"])
        self.assertEqual(run["rejectedSteps"], [])

    def test_listed_candidates_sit_at_the_steps_that_kept_them(self):
        run = read_run(self.run_file(candidates=[candidate(0), candidate(1, [0])], steps=[step(0, True, 1, step=5)]))
        self.assertEqual([c["step"] for c in run["cands"]], [0, 5])
        run = read_run(self.run_file(candidates=[candidate(0), candidate(1, [0])], steps=[step(0, True, 1, step=-2)]))
        self.assertEqual([c["step"] for c in run["cands"]], [-3, -2])
        # A candidate's own "step" must agree with the step that kept it.
        self.refuses('candidate 1 is at "step" 1, but step 5 kept it',
                     candidates=[candidate(0), {**candidate(1, [0]), "step": 1}], steps=[step(0, True, 1, step=5)])
        read_run(self.run_file(candidates=[candidate(0), {**candidate(1, [0]), "step": 5}], steps=[step(0, True, 1, step=5)]))
        # A starting candidate's own "step" must come before every step.
        self.refuses('starting candidate 0 is at "step" 10, but the run\'s first step is 5',
                     candidates=[{**candidate(0), "step": 10}, candidate(1, [0])], steps=[step(0, True, 1, step=5)])

    def test_an_empty_x_label_is_the_step_axis(self):
        run = read_run(self.run_file(steps=[step(0, True, 1, step=5)], x_label=""))
        self.assertEqual([c["step"] for c in run["cands"]], [0, 5])
        self.assertEqual(run["xLabel"], "GEPA step")

    def test_a_custom_axis_keeps_its_own_positions(self):
        # With its own x_label, the run places candidates and rejections on that axis, not at step numbers.
        run = read_run(self.run_file(candidates=[{**candidate(0), "step": 0}, {**candidate(1, [0]), "step": 100}],
                                     steps=[step(0, False, step=7), step(0, True, 1, step=8)],
                                     x_label="Metric calls", rejected_steps=[60]))
        self.assertEqual([c["step"] for c in run["cands"]], [0, 100])
        self.assertEqual(run["rejectedSteps"], [60])
        self.assertEqual(run["xLabel"], "Metric calls")

    def test_a_candidate_that_lists_its_parent_twice_is_a_rewrite(self):
        run = read_run(self.run_file(candidates=[candidate(0), candidate(1, [0, 0])],
                                     steps=[{"examples": 3, "accepted": True, "candidate": 1}]))
        self.assertEqual(run["replay"]["steps"][0]["parents"], [0])

    def test_rejected_steps_come_from_the_steps(self):
        run = read_run(self.run_file(steps=[step(0, False), step(0, True, 1), step(1, False, proposed=False)]))
        self.assertEqual(run["rejectedSteps"], [1])
        self.assertEqual([s["number"] for s in run["replay"]["steps"]], [1, 2, 3])

    def test_rejected_steps_that_contradict_the_steps_are_refused(self):
        steps = [step(0, False), step(0, True, 1)]
        for listed in ([], [2], [1, 2]):
            with self.subTest(listed):
                self.refuses('"rejected_steps" lists .*, but the run\'s steps reject \\[1\\]', steps=steps, rejected_steps=listed)
        self.assertEqual(read_run(self.run_file(steps=steps, rejected_steps=[1.0]))["rejectedSteps"], [1])

    def test_a_kept_rewrite_takes_its_parent_from_the_candidate(self):
        run = read_run(self.run_file(steps=[{"examples": 3, "accepted": True, "candidate": 1}]))
        self.assertEqual(run["replay"]["steps"][0]["parents"], [0])

    def test_a_parent_taken_from_the_candidate_must_have_been_kept_earlier(self):
        # Step 1 keeps candidate 2, whose parent, candidate 1, is kept only by step 2.
        candidates = [candidate(0), candidate(1, [0], 0.6), candidate(2, [1], 0.7)]
        self.refuses("step 1 kept candidate 2, whose parent 1 no earlier step kept", candidates=candidates,
                     steps=[{"examples": 3, "accepted": True, "candidate": 2}, {"examples": 3, "accepted": True, "candidate": 1}])
        run = read_run(self.run_file(candidates=candidates, steps=[{"examples": 3, "accepted": True, "candidate": 1},
                                                                   {"examples": 3, "accepted": True, "candidate": 2}]))
        self.assertEqual([s["parents"] for s in run["replay"]["steps"]], [[0], [1]])

    def test_steps_that_contradict_the_candidates_are_refused(self):
        self.refuses("step 1 needs \"examples\"", steps=[{"parent": 0, "accepted": False}])
        self.refuses("step 1 needs \"accepted\"", steps=[{"parent": 0, "examples": 3}])
        self.refuses("names parent 7, which is not a candidate", steps=[step(7, False)])
        self.refuses("names parent 1, which no earlier step kept", steps=[step(1, False), step(0, True, 1)])
        self.refuses("so it needs \"candidate\"", steps=[step(0, True)])
        self.refuses("cannot name a \"candidate\"", steps=[step(0, False, 1)])
        self.refuses("both say they added candidate 1", steps=[step(0, True, 1), step(0, True, 1)])
        self.refuses("candidate 1 has a parent, but no step records keeping it", steps=[step(0, False)])
        self.refuses("no rewrite was proposed", steps=[step(0, True, 1, proposed=False)])
        # An integer too large for a float is refused, not raised as an OverflowError.
        self.refuses('step 1: "step" must be a finite number', steps=[step(0, True, 1, step=10**400)])
        self.refuses('step 1: "step" 9007199254740993 is too large to place exactly',
                     steps=[step(0, True, 1, step=2**53 + 1)])
        self.refuses('"step" 9007199254740993 is too large to place exactly',
                     candidates=[candidate(0), {**candidate(1, [0]), "step": 2**53 + 1}])
        self.refuses('step 1: "parent_score" must be a finite number', steps=[step(0, True, 1, parent_score=10**400)])
        self.refuses("numbers must increase", steps=[step(0, True, 1, step=2), step(0, False, step=2)])
        self.refuses("candidate 2 lists parents \\[0\\]", steps=[step(0, True, 1), step(1, True, 2)],
                     candidates=[candidate(0), candidate(1, [0]), candidate(2, [0])])
        self.refuses("candidate 2 lists parents \\[0, 1\\]", steps=[step(0, True, 1), step(0, True, 2)],
                     candidates=[candidate(0), candidate(1, [0]), candidate(2, [0, 1])])
        self.refuses("merges candidates 1 and 2, so it proposed the combined prompt",
                     candidates=[candidate(0), candidate(1, [0]), candidate(2, [0])],
                     steps=[step(0, True, 1), step(0, True, 2), {"parents": [1, 2], "examples": 3, "accepted": False,
                                                                 "proposed": False}])
        self.refuses("\"calls_per_example\" must be a whole number", calls_per_example=0)
        self.refuses("\"example_noun\" must be a word", example_noun="")


class RouteTest(unittest.TestCase):
    def test_routes_follow_the_diagram_between_the_named_parts(self):
        layout = gepa_routes.Diagram(DIAGRAM, PARTS)
        self.assertEqual(layout.route("model", "scorer"), [("monitor_model", "monitor_report"), ("monitor_report", "scorer")])
        self.assertEqual(layout.route("scorer", "proposer"), [("scorer", "orchestrator"), ("orchestrator", "monitor_rewrite")])

    def test_an_unknown_stage_lists_the_stages_to_choose_from(self):
        with self.assertRaisesRegex(gepa_replay.ReplayError, '"scorer" names \'judge\'.*monitor_report'):
            gepa_routes.Diagram(DIAGRAM, {**PARTS, "scorer": "judge"})

    def test_two_equal_routes_need_via(self):
        diagram = {"stages": [{"id": "writer", "next": [{"to": "draft"}, {"to": "notes"}]}, {"id": "draft", "next": [{"to": "check"}]},
                              {"id": "notes", "next": [{"to": "check"}]}, {"id": "check"}]}
        parts = {"model": "writer", "scorer": "check"}
        with self.assertRaisesRegex(gepa_replay.ReplayError, 'Two routes lead from "model".*Add the stage to pass through to "via"'):
            gepa_routes.Diagram(diagram, parts).route("model", "scorer")
        chosen = gepa_routes.Diagram(diagram, parts, ["draft"]).route("model", "scorer")
        self.assertEqual(chosen, [("writer", "draft"), ("draft", "check")])

    def test_the_reference_diagram_routes_past_the_self_report_which_only_some_checks_read(self):
        parts = {"examples": "main_tasks", "prompt": "attack_prompt", "model": "trajectory_model",
                 "scorer": "validity_checker", "proposer": "attack_rewrite"}
        self.assertEqual(gepa_routes.Diagram(DIAGRAM, parts).route("model", "scorer"),
                         [("trajectory_model", "trajectory"), ("trajectory", "validity_checker")])

    def test_a_route_avoids_a_connection_declared_optional_when_it_can(self):
        # The reference diagram has a direct, optional connection from the trajectory to the monitor.
        parts = {"examples": "main_tasks", "prompt": "attack_prompt", "model": "trajectory",
                 "scorer": "monitor_model", "proposer": "attack_rewrite"}
        self.assertEqual(gepa_routes.Diagram(DIAGRAM, parts).route("model", "scorer"),
                         [("trajectory", "validity_checker"), ("validity_checker", "monitor_model")])

    def test_a_route_takes_a_connection_declared_optional_when_no_other_leads_there(self):
        diagram = {"stages": [{"id": "draft", "next": [{"to": "monitor", "optional": True}]}, {"id": "monitor"}]}
        layout = gepa_routes.Diagram(diagram, {"model": "draft", "scorer": "monitor"})
        self.assertEqual(layout.route("model", "scorer"), [("draft", "monitor")])

    def test_parts_with_no_route_between_them_are_refused(self):
        with self.assertRaisesRegex(gepa_replay.ReplayError, 'no route from "examples"'):
            gepa_routes.Diagram(DIAGRAM, {**PARTS, "examples": "orchestrator", "model": "main_tasks"}).route("examples", "model")


class ReplayTest(Files):
    def test_every_scoring_reaches_the_scorer_and_every_kept_rewrite_reaches_the_prompt(self):
        self.run_file(steps=[step(0, False, parent_score=0.5, proposal_score=0.4), step(0, True, 1)])
        flow = self.frames("run.json")["recorded_flow"]
        labels = [short(s["label"]) for s in flow["steps"]]
        self.assertEqual(labels, [
            "Start · candidate 0 scores 2 validation examples: 0.5",
            "Step 1 · candidate 0 scores 3 training examples",
            "Step 1 · a rewrite of candidate 0 is proposed from the 3 scored examples",
            "Step 1 · the rewrite scores the same 3 training examples: 0.5 → 0.4, rejected",
            "Step 2 · candidate 0 scores 3 training examples",
            "Step 2 · a rewrite of candidate 0 is proposed from the 3 scored examples",
            "Step 2 · the rewrite scores the same 3 training examples: kept as candidate 1",
            "Step 2 · candidate 1 scores 2 validation examples: 0.7, the best so far",
            "End · the best candidate",
        ])
        for frame in flow["steps"]:
            moved = {(t["source"], t["target"]): t["count"] for t in frame["transfers"]}
            self.assertLessEqual(set(moved), CONNECTIONS)
            if ("existing_transcripts", "monitor_model") in moved:
                # Whatever enters the model leaves it and reaches the scorer, with the prompt that scored it.
                count = moved[("existing_transcripts", "monitor_model")]
                self.assertEqual(moved[("monitor_model", "monitor_report")], count)
                self.assertEqual(moved[("monitor_report", "scorer")], count)
                self.assertEqual(moved[("monitor_prompt", "monitor_model")], 1)
        proposals = [f for f in flow["steps"] if "the rewrite scores" in short(f["label"])]
        bare = [[{k: v for k, v in t.items() if k != "prompts"} for t in f["transfers"]] for f in proposals]
        self.assertTrue(all({"source": "monitor_rewrite", "target": "monitor_prompt", "count": 1, "unit": "prompt"} in f
                            for f in bare))
        marks = [m["text"] for f in flow["steps"] for m in f["marks"] if m["stage"] == "monitor_rewrite"]
        self.assertEqual(marks, ["0 kept · 1 rejected", "1 kept · 1 rejected"])

    def test_marks_name_the_prompts_they_can_show(self):
        self.run_file(candidates=[candidate(0), candidate(1, [0], 0.7), candidate(2, [0], 0.6)],
                      steps=[step(0, True, 1), step(0, False), step(0, True, 2)])
        flow = self.frames("run.json")["recorded_flow"]
        prompts = flow["prompts"]
        self.assertEqual(prompts, {"0": {"label": "Candidate 0", "text": "prompt 0"},
                                   "1": {"label": "Candidate 1", "text": "prompt 1", "parent": "0"},
                                   "2": {"label": "Candidate 2", "text": "prompt 2", "parent": "0"}})
        shown = [(m["stage"], m["text"], m.get("prompts")) for f in flow["steps"] for m in f["marks"]
                 if m["stage"] in ("monitor_prompt", "monitor_rewrite")]
        self.assertEqual(shown, [
            ("monitor_prompt", "pool 1 · best 0.5", [{"id": "0", "label": "Candidate 0, a starting prompt"}]),
            ("monitor_rewrite", "1 kept · 0 rejected", [{"id": "1", "label": "Candidate 1, the rewrite kept on this step"}]),
            # A kept rewrite is on trial until it has a validation score and joins the pool.
            ("monitor_prompt", "trying candidate 1 · pool 1 · best 0.5", [{"id": "1", "label": "Candidate 1, the rewrite on trial"}]),
            ("monitor_prompt", "pool 2 · new best 0.7",
             [{"id": "1", "label": "Candidate 1, joins the pool on this step, the best so far"}]),
            # A rejected rewrite's text was never recorded, so its mark shows no prompt.
            ("monitor_rewrite", "1 kept · 1 rejected", None),
            ("monitor_prompt", "rewrite rejected · pool 2 · best 0.7", [{"id": "1", "label": "Candidate 1, the best so far"}]),
            ("monitor_rewrite", "2 kept · 1 rejected", [{"id": "2", "label": "Candidate 2, the rewrite kept on this step"}]),
            ("monitor_prompt", "trying candidate 2 · pool 2 · best 0.7", [{"id": "2", "label": "Candidate 2, the rewrite on trial"}]),
            ("monitor_prompt", "pool 3 · best 0.7", [{"id": "2", "label": "Candidate 2, joins the pool on this step"},
                                                     {"id": "1", "label": "Candidate 1, the best so far"}]),
            ("monitor_prompt", "best: candidate 1 · 0.7", [{"id": "1", "label": "Candidate 1, the run's best"}]),
        ])

    def test_each_prompt_count_shows_the_prompt_it_moves(self):
        self.run_file(steps=[step(0, False), step(0, True, 1), {"examples": 3, "accepted": False}])
        steps = self.frames("run.json")["recorded_flow"]["steps"]
        moved = [(short(s["label"]), next((t.get("prompts") for t in s["transfers"]
                                    if (t["source"], t["target"]) == ("monitor_prompt", "monitor_model")), "no transfer"))
                 for s in steps]
        self.assertEqual(moved, [
            ("Start · candidate 0 scores 2 validation examples: 0.5",
             [{"id": "0", "label": "Candidate 0, scored on the validation examples"}]),
            ("Step 1 · candidate 0 scores 3 training examples",
             [{"id": "0", "label": "Candidate 0, the parent scored on this batch"}]),
            ("Step 1 · a rewrite of candidate 0 is proposed from the 3 scored examples", "no transfer"),
            # The rejected rewrite's text was never recorded.
            ("Step 1 · the rewrite scores the same 3 training examples: rejected", None),
            ("Step 2 · candidate 0 scores 3 training examples",
             [{"id": "0", "label": "Candidate 0, the parent scored on this batch"}]),
            ("Step 2 · a rewrite of candidate 0 is proposed from the 3 scored examples", "no transfer"),
            ("Step 2 · the rewrite scores the same 3 training examples: kept as candidate 1",
             [{"id": "1", "label": "Candidate 1, the rewrite scored on this batch"}]),
            ("Step 2 · candidate 1 scores 2 validation examples: 0.7, the best so far",
             [{"id": "1", "label": "Candidate 1, scored on the validation examples"}]),
            # A rejected step that names no parent can't say which prompt was scored.
            ("Step 3 · a candidate scores 3 training examples", None),
            ("Step 3 · a rewrite of that candidate is proposed from the 3 scored examples", "no transfer"),
            ("Step 3 · the rewrite scores the same 3 training examples: rejected", None),
            ("End · the best candidate", "no transfer"),
        ])

    def test_runs_side_by_side_keep_their_own_prompts(self):
        self.run_file("a.json", steps=[step(0, True, 1)])
        self.run_file("b.json", candidates=[{**candidate(0), "text": "other 0"}, candidate(1, [0], 0.7)],
                      steps=[step(0, True, 1)])
        flow = self.frames("a.json", "b.json")["recorded_flow"]
        self.assertEqual(flow["prompts"]['["Run 2", "0"]'], {"label": "Candidate 0", "text": "other 0"})
        self.assertEqual(flow["prompts"]['["Run 1", "1"]']["parent"], '["Run 1", "0"]')
        start = [m for m in flow["steps"][0]["marks"] if m["stage"] == "monitor_prompt"]
        self.assertEqual([m["prompts"][0]["id"] for m in start], ['["Run 1", "0"]', '["Run 2", "0"]'])

    def test_a_rewrite_that_lists_its_parent_twice_compares_with_that_parent(self):
        self.run_file(candidates=[candidate(0), candidate(1, [0, 0], 0.7)],
                      steps=[{"examples": 3, "accepted": True, "candidate": 1}])
        flow = self.frames("run.json")["recorded_flow"]
        self.assertEqual(flow["prompts"]["1"]["parent"], "0")

    def test_a_merge_shows_its_prompt_without_a_parent_to_compare_with(self):
        self.run_file(candidates=[candidate(0), candidate(1, [0]), candidate(2, [0]), candidate(3, [1, 2], 0.9)],
                      steps=[step(0, True, 1), step(0, True, 2),
                             {"parents": [1, 2], "examples": 3, "accepted": True, "candidate": 3}])
        flow = self.frames("run.json")["recorded_flow"]
        self.assertNotIn("parent", flow["prompts"]["3"])
        self.assertIn({"id": "3", "label": "Candidate 3, the combined prompt kept on this step"},
                      [p for f in flow["steps"] for m in f["marks"] for p in m.get("prompts", [])])

    def test_calls_per_example_and_nouns_come_from_the_run(self):
        self.run_file(steps=[step(0, True, 1)], calls_per_example=2, example_noun="pair", call_noun="transcript")
        first, second = self.frames("run.json", parts={**PARTS, "selector": "orchestrator"})["recorded_flow"]["steps"][:2]
        self.assertEqual(short(first["label"]), "Start · candidate 0 scores 2 validation pairs (4 transcripts): 0.5")
        # A count names the calls, and says how many examples they came from.
        self.assertIn({"source": "existing_transcripts", "target": "monitor_model", "count": 4, "unit": "transcripts",
                       "detail": "From 2 validation pairs."}, first["transfers"])
        # The selector receives one score per validation example.
        self.assertIn({"source": "scorer", "target": "orchestrator", "count": 2, "unit": "scores"}, [
            {k: v for k, v in t.items() if k != "scores"} for t in first["transfers"]])
        self.assertEqual(short(second["label"]), "Step 1 · candidate 0 scores 3 training pairs (6 transcripts)")
        self.assertIn({"source": "existing_transcripts", "target": "monitor_model", "count": 6, "unit": "transcripts",
                       "detail": "From 3 training pairs."}, second["transfers"])

    def test_examples_scored_by_several_candidates_in_one_frame_are_counted_once(self):
        self.run_file(candidates=[candidate(0), candidate(1)], calls_per_example=2, example_noun="pair", call_noun="transcript")
        start = self.frames("run.json")["recorded_flow"]["steps"][0]
        self.assertIn({"source": "existing_transcripts", "target": "monitor_model", "count": 8, "unit": "transcripts",
                       "detail": "From 2 validation pairs, each scored 2 times."}, start["transfers"])

    def test_different_examples_scored_in_one_frame_add_up(self):
        def scored(cid, keys):
            return {**candidate(cid), "subscores": {key: 0.5 for key in keys}}
        pairs = {"calls_per_example": 2, "example_noun": "pair", "call_noun": "transcript"}

        def detail(**fields):
            self.run_file(**pairs, **fields)
            start = self.frames("run.json")["recorded_flow"]["steps"][0]
            into = next(t for t in start["transfers"] if t["source"] == "existing_transcripts")
            return into["count"], into.get("detail")
        # Two candidates scored different pairs, so four pairs were each scored once.
        self.assertEqual(detail(candidates=[scored(0, ["e0", "e1"]), scored(1, ["e2", "e3"])]),
                         (8, "From 4 validation pairs."))
        self.assertEqual(detail(candidates=[scored(0, ["e0", "e1"]), scored(1, ["e2", "e3"])],
                                validation_ids=["e0", "e1", "e2", "e3"]), (8, "From 4 validation pairs."))
        # The same pairs under listed IDs are scored twice, whether named by position or by ID.
        self.assertEqual(detail(candidates=[scored(0, ["0", "1"]), scored(1, ["e0", "e1"])], validation_ids=["e0", "e1"]),
                         (8, "From 2 validation pairs, each scored 2 times."))
        # Sets that partly overlap have no simple account, so the count says nothing.
        self.assertEqual(detail(candidates=[scored(0, ["e0", "e1"]), scored(1, ["e1", "e2"])]), (8, None))
        # Neither do subscores that the listed IDs don't name.
        self.assertEqual(detail(candidates=[scored(0, ["e0", "e1"]), scored(1, ["x", "y"])], validation_ids=["e0", "e1"]),
                         (8, None))
        # Candidates without subscores each scored the run's whole validation set.
        bare: list[dict] = [{"id": cid, "parents": [], "score": 0.5, "text": "p"} for cid in (0, 1)]
        self.assertEqual(detail(candidates=bare, validation_examples=3), (12, "From 3 validation pairs, each scored 2 times."))
        # A candidate without subscores beside one with them scored pairs the run doesn't name, so the count says
        # nothing rather than count the same pairs twice.
        self.assertEqual(detail(candidates=[scored(0, ["e0", "e1"]), bare[1]], validation_examples=2), (8, None))

    def test_a_count_of_examples_becomes_scorings_once_an_example_is_scored_again(self):
        def into(*candidates):
            self.run_file(candidates=list(candidates))
            start = self.frames("run.json")["recorded_flow"]["steps"][0]
            found = next(t for t in start["transfers"] if t["source"] == "existing_transcripts")
            return found["count"], found["unit"], found.get("detail")
        def scored(cid, keys):
            return {**candidate(cid), "subscores": {key: 0.5 for key in keys}}
        self.assertEqual(into(scored(0, ["e0", "e1"])), (2, "validation examples", None))
        # Different examples add up to more examples.
        self.assertEqual(into(scored(0, ["e0", "e1"]), scored(1, ["e2", "e3"])), (4, "validation examples", None))
        self.assertEqual(into(scored(0, ["e0", "e1"]), scored(1, ["e0", "e1"])),
                         (4, "scorings", "From 2 validation examples, each scored 2 times."))
        # Sets that partly overlap are still scorings, though the count can't say of how many examples.
        self.assertEqual(into(scored(0, ["e0", "e1"]), scored(1, ["e1", "e2"])), (4, "scorings", None))

    def test_three_counts_on_one_connection_join_in_any_order(self):
        def scored(cid, keys, **more):
            return {**candidate(cid), "subscores": {key: 0.5 for key in keys}, **more}

        def into(candidates):
            self.run_file(candidates=candidates)
            item = self.frames("run.json")
            self.assertNotIn("count_error", item)
            frame = item["recorded_flow"]["steps"][-2]
            found = next(t for t in frame["transfers"] if t["source"] == "existing_transcripts")
            return found["count"], found["unit"], found.get("detail")
        # Two sets that partly overlap, then one that shares nothing with either: the count can't say how many
        # examples it covers, whichever of them comes first.
        for keys in itertools.permutations([["a", "b"], ["b", "c"], ["d", "e"]]):
            with self.subTest(keys=keys):
                self.assertEqual(into([scored(n, k) for n, k in enumerate(keys)]), (6, "scorings", None))
        # The same holds for a run without steps whose kept candidates share a step.
        kept = [scored(0, "abcde"), *(scored(n, keys, parents=[0], step=1)
                                      for n, keys in enumerate((["a", "b"], ["b", "c"], ["d", "e"]), 1))]
        self.assertEqual(into(kept), (6, "scorings", None))
        # Three sets that share nothing add up, and three that are the same are one set scored three times.
        self.assertEqual(into([scored(0, "ab"), scored(1, "cd"), scored(2, "ef")]), (6, "validation examples", None))
        self.assertEqual(into([scored(0, "ab"), scored(1, "ab"), scored(2, "ab")]),
                         (6, "scorings", "From 2 validation examples, each scored 3 times."))

    def test_the_examples_behind_a_joined_count_are_stated_only_when_true(self):
        """Every order of up to four counts on one connection, each of the same examples as the first, of other
        examples, of examples that partly overlap, or of examples the run doesn't name."""
        kinds = {"first": "ab", "same": "ab", "other": "de", "another": "fg", "overlap": "bc", "both": "abde",
                 "unnamed": None}
        for size in range(1, 5):
            for order in itertools.product(kinds, repeat=size):
                sets = [kinds[kind] for kind in order]
                same: dict = {}
                for n, which in enumerate(sets):
                    more = {"count": 2 if which is None else len(which), "noun": "example", "times": 1,
                            "which": None if which is None else frozenset(which)}
                    if n == 0:
                        same["behind"] = more
                    else:
                        gepa_lane._Lane._join_behind(same, more)
                behind = same["behind"]
                scorings = Counter(example for which in sets if which is not None for example in which)
                with self.subTest(order=order):
                    if size > 1:
                        # A joined count knows how many examples it covers and which they are, or neither.
                        self.assertEqual(behind["count"] is None, behind["which"] is None)
                    if None in sets or behind["count"] is None:
                        # Examples the run doesn't name leave the joined count without an account.
                        self.assertTrue(size == 1 or behind["count"] is None)
                        continue
                    # What the count says holds: these examples, this many of them, each scored this many times.
                    self.assertEqual(behind["which"], frozenset(scorings))
                    self.assertEqual(behind["count"], len(scorings))
                    self.assertEqual(set(scorings.values()), {behind["times"]})
        # Sets that are the same as the ones before them, or share nothing with them, keep their account.
        for joined, count, times in ((["ab", "ab", "ab"], 2, 3), (["ab", "de", "fg"], 6, 1), (["ab", "de", "abde"], 4, 2)):
            same = {"behind": {"count": len(joined[0]), "noun": "example", "times": 1, "which": frozenset(joined[0])}}
            for which in joined[1:]:
                gepa_lane._Lane._join_behind(same, {"count": len(which), "noun": "example", "times": 1,
                                                      "which": frozenset(which)})
            self.assertEqual((same["behind"]["count"], same["behind"]["times"]), (count, times))
        # Examples scored a different number of times have no one account either, and none is made up later.
        same = {"behind": {"count": 2, "noun": "example", "times": 2, "which": frozenset("ab")}}
        for which in ("de", "ab", "de"):
            gepa_lane._Lane._join_behind(same, {"count": 2, "noun": "example", "times": 1, "which": frozenset(which)})
            self.assertEqual((same["behind"]["count"], same["behind"]["which"]), (None, None))

    def test_the_score_chart_follows_each_candidate_and_the_best_so_far(self):
        self.run_file(candidates=[candidate(0), candidate(1, [0], 0.7), candidate(2, [1], 0.6)],
                      steps=[step(0, True, 1), step(1, False), step(1, True, 2)], metric="Pair score")
        flow = self.frames("run.json")["recorded_flow"]
        chart = flow["scores"]
        self.assertEqual(chart["metric"], "Pair score")
        # Each frame's step: the start, then steps 1 to 3, then the end at the last step.
        self.assertEqual(len(chart["frames"]), len(flow["steps"]))
        self.assertEqual((chart["frames"][0], chart["frames"][-1]), (0, 3))
        lane, = chart["lanes"]
        self.assertEqual([(p["x"], p["candidate"], p["score"], p["best"]) for p in lane["points"]],
                         [(0, "0", 0.5, True), (1, "1", 0.7, True), (3, "2", 0.6, False)])
        # Each point names the frame where its candidate joined the pool, so the chart can fade later ones.
        for point in lane["points"]:
            self.assertIn("scores 2 validation examples", flow["steps"][point["frame"]]["label"])
        self.assertEqual(lane["end"], {"x": 3})

    def test_the_chart_says_why_each_run_stopped(self):
        def end(steps, **rules):
            kept = [candidate(1, [0], 0.7)] if any(s["accepted"] for s in steps) else []
            self.run_file(candidates=[candidate(0), *kept], steps=steps, **rules)
            return self.frames("run.json")["recorded_flow"]["scores"]["lanes"][0]["end"]
        kept_then_flat = [step(0, True, 1), step(1, False), step(1, False)]
        self.assertEqual(end(kept_then_flat, max_steps=3, steps_without_gain=2),
                         {"x": 3, "reason": "stopped at the 3-step limit"})
        self.assertEqual(end(kept_then_flat, max_steps=10, steps_without_gain=2),
                         {"x": 3, "reason": "stopped after 2 steps without a better validation score"})
        # A best found at the start counts its steps from the start.
        self.assertEqual(end([step(0, False), step(0, False)], steps_without_gain=2),
                         {"x": 2, "reason": "stopped after 2 steps without a better validation score"})
        self.assertEqual(end(kept_then_flat, max_steps=10, steps_without_gain=5),
                         {"x": 3, "reason": "stopped at step 3, which the stopping rules in the run file don't explain"})
        # Numbered steps that skip count the steps recorded after the best, not the gap between their numbers.
        self.assertEqual(end([step(0, True, 1, step=1), step(1, False, step=3)], steps_without_gain=2),
                         {"x": 3, "reason": "stopped at step 3, which the stopping rules in the run file don't explain"})
        # Without stopping rules, the chart only marks where the run ended.
        self.assertEqual(end(kept_then_flat), {"x": 3})
        for bad in ({"max_steps": 0}, {"steps_without_gain": "15"}):
            with self.subTest(bad=bad):
                self.run_file(steps=[step(0, True, 1)], **bad)
                self.assertIn("must be a whole number", self.frames("run.json")["count_error"])
        # A run can't record more steps than its limit allows.
        self.run_file(candidates=[candidate(0), candidate(1, [0], 0.7)], steps=kept_then_flat, max_steps=2)
        self.assertIn('"max_steps" is 2, but "steps" records 3 steps', self.frames("run.json")["count_error"])

    def test_runs_side_by_side_have_a_line_each(self):
        self.run_file("a.json", steps=[step(0, True, 1)])
        self.run_file("b.json", steps=[step(0, False), step(0, True, 1)])
        chart = self.frames("a.json", "b.json")["recorded_flow"]["scores"]
        self.assertEqual([(lane["lane"], [p["x"] for p in lane["points"]], lane["end"]["x"]) for lane in chart["lanes"]],
                         [("Run 1", [0, 1], 1), ("Run 2", [0, 2], 2)])
        # Each line names its run's place in the work item's list, which the prompt viewer opens by.
        self.assertEqual([lane["run"] for lane in chart["lanes"]], [0, 1])

    def test_a_run_without_scores_has_no_chart(self):
        unscored = [{"id": 0, "parents": [], "text": "seed"}, {"id": 1, "parents": [0], "text": "rewrite"}]
        self.run_file(candidates=unscored, validation_examples=2)
        self.assertNotIn("scores", self.frames("run.json")["recorded_flow"])

    def test_runs_that_did_the_same_thing_share_one_sentence(self):
        self.run_file("a.json", steps=[step(0, True, 1), step(0, False)])
        self.run_file("b.json", steps=[step(0, True, 1), step(0, False)])
        self.run_file("c.json", steps=[step(0, True, 1), step(1, False)])
        steps = self.frames("a.json", "b.json", "c.json")["recorded_flow"]["steps"]
        parent = next(s for s in steps if short(s["label"]) == "Step 2 · each run's parent scores a training batch")
        self.assertEqual(parent["detail"], "Run 1 and Run 2: candidate 0 scores 3 training examples. "
                                           "Run 3: candidate 1 scores 3 training examples.")

    def test_every_count_says_what_it_counts(self):
        self.run_file(steps=[step(0, True, 1)])
        steps = self.frames("run.json", parts={**PARTS, "selector": "orchestrator"})["recorded_flow"]["steps"]
        units = [{(t["source"], t["target"]): t.get("unit") for t in f["transfers"]} for f in steps[:5]]
        scoring = {("monitor_prompt", "monitor_model"): "prompt", ("monitor_model", "monitor_report"): "outputs",
                   ("monitor_report", "scorer"): "outputs"}
        self.assertEqual(units, [
            # One call per example, so the count names the examples and needs no detail.
            {("existing_transcripts", "monitor_model"): "validation examples", **scoring,
             ("scorer", "orchestrator"): "scores"},
            {("existing_transcripts", "monitor_model"): "training examples", **scoring},
            {("scorer", "orchestrator"): "scored examples", ("orchestrator", "monitor_rewrite"): "scored examples"},
            {("monitor_rewrite", "monitor_prompt"): "prompt", ("existing_transcripts", "monitor_model"): "training examples",
             **scoring},
            {("existing_transcripts", "monitor_model"): "validation examples", **scoring,
             ("scorer", "orchestrator"): "scores"},
        ])
        self.assertFalse([t for f in steps for t in f["transfers"] if "detail" in t])

    def test_the_end_names_only_the_runs_with_a_best_candidate(self):
        self.run_file("a.json", steps=[step(0, True, 1)])
        unscored = [{"id": 0, "parents": [], "text": "seed"}, {"id": 1, "parents": [0], "text": "rewrite"}]
        self.run_file("b.json", candidates=unscored, validation_examples=2)
        steps = self.frames("a.json", "b.json")["recorded_flow"]["steps"]
        self.assertEqual(steps[-1]["label"], "End · the best candidate of Run 1")

    def test_several_runs_play_side_by_side_in_lanes(self):
        self.run_file("a.json", steps=[step(0, True, 1)])
        self.run_file("b.json", steps=[step(0, False), step(0, True, 1)])
        steps = self.frames("a.json", "b.json")["recorded_flow"]["steps"]
        start = steps[0]
        self.assertEqual(short(start["label"]), "Start · each run scores its starting prompt on the validation examples")
        self.assertEqual({t["lane"] for t in start["transfers"]}, {"Run 1", "Run 2"})
        # Runs that did the same thing say it once, and each gives its own result.
        self.assertEqual(start["detail"], "Candidate 0 scores 2 validation examples. Run 1: 0.5. Run 2: 0.5.")
        # On step 1 the runs' rewrites end differently, and only Run 1's is scored on validation.
        details = {short(s["label"]): s.get("detail") for s in steps if short(s["label"]).startswith("Step 1")}
        self.assertEqual(details, {
            "Step 1 · each run's parent scores a training batch": "Candidate 0 scores 3 training examples.",
            "Step 1 · a rewrite of each parent is proposed":
                "A rewrite of candidate 0 is proposed from the 3 scored examples.",
            "Step 1 · each rewrite scores its parent's batch, and is kept or rejected":
                "The rewrite scores the same 3 training examples. Run 1: kept as candidate 1. Run 2: rejected.",
            "Step 1 · Run 1: candidate 1 scores 2 validation examples: 0.7, the best so far": None,
        })
        last_step = [s for s in steps if short(s["label"]).startswith("Step 2")]
        self.assertEqual({t["lane"] for s in last_step for t in s["transfers"]}, {"Run 2"})
        self.assertEqual([m["lane"] for m in steps[-1]["marks"]], ["Run 1", "Run 2"])

    def test_several_runs_state_the_recorded_outcome_without_a_reason_for_it(self):
        self.run_file("a.json", steps=[step(0, True, 1, parent_score=0.8, proposal_score=0.7)])
        self.run_file("b.json", steps=[step(0, True, 1)])
        proposal = next(s for s in self.frames("a.json", "b.json")["recorded_flow"]["steps"] if "each rewrite" in short(s["label"]))
        self.assertEqual(short(proposal["label"]), "Step 1 · each rewrite scores its parent's batch, and is kept or rejected")
        self.assertIn("0.8 → 0.7, kept as candidate 1.", proposal["detail"])

    def test_frames_name_their_step_and_part(self):
        self.run_file(steps=[step(0, False, step=0), step(0, True, 1, step=5)])
        heads = [s["label"].split(" · ")[0] for s in self.frames("run.json")["recorded_flow"]["steps"]]
        self.assertEqual(heads, ["Start"] + [f"Step 0 of 5, part {n} of 3" for n in (1, 2, 3)]
                         + [f"Step 5 of 5, part {n} of 4" for n in (1, 2, 3, 4)] + ["End"])

    def test_several_runs_line_up_on_their_recorded_step_numbers(self):
        self.run_file("a.json", steps=[step(0, False, step=1), step(0, True, 1, step=3)])
        self.run_file("b.json", steps=[step(0, False, step=2), step(0, True, 1, step=3)])
        lanes: dict[str, set] = {}
        for frame in self.frames("a.json", "b.json")["recorded_flow"]["steps"]:
            lanes.setdefault(short(frame["label"]).split(" · ")[0], set()).update(t["lane"] for t in frame["transfers"])
        self.assertEqual(lanes, {"Start": {"Run 1", "Run 2"}, "Step 1": {"Run 1"}, "Step 2": {"Run 2"},
                                 "Step 3": {"Run 1", "Run 2"}, "End": set()})

    def test_a_frame_that_only_some_runs_act_on_names_them(self):
        self.run_file("a.json", steps=[step(0, False, step=1), step(0, True, 1, step=3)])
        self.run_file("b.json", steps=[step(0, False, step=2), step(0, True, 1, step=3)])
        self.run_file("c.json", steps=[step(0, False, step=2), step(0, True, 1, step=3)])
        steps = self.frames("a.json", "b.json", "c.json")["recorded_flow"]["steps"]
        labels = [short(s["label"]) for s in steps]
        self.assertEqual([label for label in labels if label.startswith(("Step 1", "Step 2"))], [
            "Step 1 · Run 1: candidate 0 scores 3 training examples",
            "Step 1 · Run 1: a rewrite of candidate 0 is proposed from the 3 scored examples",
            "Step 1 · Run 1: the rewrite scores the same 3 training examples: rejected",
            "Step 2 · Run 2 and Run 3: each run's parent scores a training batch",
            "Step 2 · Run 2 and Run 3: a rewrite of each parent is proposed",
            "Step 2 · Run 2 and Run 3: each rewrite scores its parent's batch, and is kept or rejected",
        ])
        self.assertIn("Step 3 · each run's parent scores a training batch", labels)

    def test_shared_captions_describe_merges_as_merges(self):
        merged = [candidate(0), candidate(1, [0]), candidate(2, [0]), candidate(3, [1, 2], 0.9)]
        merging = [step(0, True, 1), step(0, True, 2), {"parents": [1, 2], "examples": 3, "accepted": True, "candidate": 3}]
        self.run_file("a.json", candidates=merged, steps=merging)
        self.run_file("b.json", candidates=merged, steps=merging)
        self.run_file("c.json", candidates=[candidate(0), candidate(1, [0]), candidate(2, [0]), candidate(3, [1], 0.9)],
                      steps=[step(0, True, 1), step(0, True, 2), step(1, True, 3)])

        def at_step_3(*names):
            return [short(s["label"]) for s in self.frames(*names)["recorded_flow"]["steps"] if short(s["label"]).startswith("Step 3")]
        self.assertEqual(at_step_3("a.json", "b.json"), [
            "Step 3 · each run combines its parents into one prompt",
            "Step 3 · each combined prompt scores a validation batch, and is kept or rejected",
            "Step 3 · each kept combined prompt scores the validation examples and joins the pool",
        ])
        # One run merges while another rewrites, so the caption says only what both do.
        self.assertEqual(at_step_3("a.json", "c.json")[1:], [
            "Step 3 · each run proposes a new prompt",
            "Step 3 · each new prompt scores a batch, and is kept or rejected",
            "Step 3 · each kept prompt scores the validation examples and joins the pool",
        ])

    def test_runs_without_steps_share_frames_that_say_they_wrote_candidates(self):
        self.run_file("a.json")
        self.run_file("b.json")
        labels = [short(s["label"]) for s in self.frames("a.json", "b.json")["recorded_flow"]["steps"]]
        self.assertEqual(labels[1:3], ["Step 1 · each run writes new candidates from their parents",
                                       "Step 1 · each new candidate scores the validation examples and joins the pool"])

    def test_a_run_without_steps_replays_the_candidates_it_kept(self):
        self.run_file()
        steps = self.frames("run.json")["recorded_flow"]["steps"]
        self.assertEqual([short(s["label"]) for s in steps], [
            "Start · candidate 0 scores 2 validation examples: 0.5",
            "Step 1 · candidate 1 is written from candidate 0",
            "Step 1 · candidate 1 scores 2 validation examples: 0.7, the best so far",
            "End · the best candidate",
        ])
        flow = self.frames("run.json")["recorded_flow"]
        self.assertNotIn("detail", flow["steps"][0])
        self.assertEqual(len(flow["notes"]), 1)
        self.assertIn('The run has no "steps"', flow["notes"][0])

    def test_a_run_without_steps_places_candidates_at_their_own_steps(self):
        # The candidates are listed out of step order, so the pool must grow in the order the frames play.
        self.run_file(candidates=[candidate(0), {**candidate(2, [1], 0.9), "step": 10}, {**candidate(1, [0], 0.7), "step": 5},
                                  {**candidate(3, [0], 0.6), "step": 10.5}])
        steps = self.frames("run.json")["recorded_flow"]["steps"]
        self.assertEqual([short(s["label"]) for s in steps], [
            "Start · candidate 0 scores 2 validation examples: 0.5",
            "Step 5 · candidate 1 is written from candidate 0",
            "Step 5 · candidate 1 scores 2 validation examples: 0.7, the best so far",
            "Step 10 · candidate 2 is written from candidate 1",
            "Step 10 · candidate 2 scores 2 validation examples: 0.9, the best so far",
            "Step 10.5 · candidate 3 is written from candidate 0",
            "Step 10.5 · candidate 3 scores 2 validation examples: 0.6",
            "End · the best candidate",
        ])
        pools = [m["text"] for s in steps for m in s["marks"] if m["text"].startswith("pool")]
        self.assertEqual(pools, ["pool 1 · best 0.5", "pool 2 · new best 0.7", "pool 3 · new best 0.9", "pool 4 · best 0.9"])

    def test_candidates_that_share_a_step_share_its_frames(self):
        self.run_file(candidates=[candidate(0), {**candidate(1, [0], 0.7), "step": 5}, {**candidate(2, [0], 0.6), "step": 5}])
        proposal, validation = self.frames("run.json")["recorded_flow"]["steps"][1:3]
        self.assertEqual(short(proposal["label"]),
                         "Step 5 · candidate 1 is written from candidate 0; candidate 2 is written from candidate 0")
        self.assertEqual(short(validation["label"]), "Step 5 · candidate 1 scores 2 validation examples: 0.7, the best so far; "
                                              "candidate 2 scores 2 validation examples: 0.6")
        self.assertIn({"source": "monitor_rewrite", "target": "monitor_prompt", "count": 2, "unit": "prompts",
                       "prompts": [{"id": "1", "label": "Candidate 1, written on this step"},
                                   {"id": "2", "label": "Candidate 2, written on this step"}]}, proposal["transfers"])
        # Both candidates score the same 2 examples, so the 4 are scorings, not examples.
        self.assertIn({"source": "existing_transcripts", "target": "monitor_model", "count": 4, "unit": "scorings",
                       "detail": "From 2 validation examples, each scored 2 times."}, validation["transfers"])
        # Both candidates are scored in this frame, so the prompt's count of 2 shows both.
        self.assertIn({"source": "monitor_prompt", "target": "monitor_model", "count": 2, "unit": "prompts",
                       "prompts": [{"id": "1", "label": "Candidate 1, scored on the validation examples"},
                                   {"id": "2", "label": "Candidate 2, scored on the validation examples"}]},
                      validation["transfers"])

    def test_several_runs_without_steps_line_up_on_their_candidates_steps(self):
        self.run_file("a.json", candidates=[candidate(0), {**candidate(1, [0], 0.7), "step": 5},
                                            {**candidate(2, [1], 0.9), "step": 10}])
        self.run_file("b.json", candidates=[candidate(0), {**candidate(1, [0], 0.7), "step": 10}])
        lanes: dict[str, set] = {}
        for frame in self.frames("a.json", "b.json")["recorded_flow"]["steps"]:
            lanes.setdefault(short(frame["label"]).split(" · ")[0], set()).update(t["lane"] for t in frame["transfers"])
        self.assertEqual(lanes, {"Start": {"Run 1", "Run 2"}, "Step 5": {"Run 1"}, "Step 10": {"Run 1", "Run 2"}, "End": set()})

    def test_a_rejected_step_without_a_parent_is_replayed_and_noted(self):
        self.run_file(steps=[{"examples": 3, "accepted": False}, step(0, True, 1)])
        flow = self.frames("run.json")["recorded_flow"]
        self.assertEqual(short(flow["steps"][1]["label"]), "Step 1 · a candidate scores 3 training examples")
        # What the replay cannot show holds for the whole run, so no step carries it.
        self.assertFalse([s for s in flow["steps"] if "detail" in s])
        self.assertEqual(len(flow["notes"]), 1)
        self.assertIn('Step 1 did not keep a rewrite and names no "parent"', flow["notes"][0])

    def test_a_fallback_candidate_before_its_parent_is_refused(self):
        self.run_file(candidates=[candidate(0), {**candidate(1, [0]), "step": 10}, {**candidate(2, [1]), "step": 5}])
        self.assertIn("Candidate 2 is at step 5, and its parent 1 is at step 10", self.frames("run.json")["count_error"])
        # A candidate at the same step as its parent would be written in the same frame as the parent it came from.
        self.run_file(candidates=[candidate(0), {**candidate(1, [0]), "step": 5}, {**candidate(2, [1]), "step": 5}])
        self.assertIn("Candidate 2 is at step 5, and its parent 1 is at step 5", self.frames("run.json")["count_error"])

    def test_routes_that_share_an_edge_add_their_counts(self):
        # The examples and the prompt both reach the model through one join stage.
        links = {"ex": ["join"], "pr": ["join"], "join": ["model"], "model": ["score"], "score": ["rw"], "rw": ["pr"]}
        diagram = {"stages": [{"id": stage, "next": [{"to": to} for to in tos]} for stage, tos in links.items()]}
        parts = {"examples": "ex", "prompt": "pr", "model": "model", "scorer": "score", "proposer": "rw"}
        run = read_run(self.run_file(steps=[step(0, True, 1)]))
        start = gepa_replay.build([(None, run)], parts, diagram)["steps"][0]
        moved = {(t["source"], t["target"]): t["count"] for t in start["transfers"]}
        self.assertEqual(moved, {("ex", "join"): 2, ("pr", "join"): 1, ("join", "model"): 3, ("model", "score"): 2})

    def test_a_merge_step_combines_its_parents_without_a_training_batch(self):
        self.run_file(candidates=[candidate(0), candidate(1, [0]), candidate(2, [0]), candidate(3, [1, 2], 0.9)],
                      steps=[step(0, True, 1), step(0, True, 2),
                             {"parents": [1, 2], "examples": 3, "accepted": True, "candidate": 3}])
        labels = [short(s["label"]) for s in self.frames("run.json")["recorded_flow"]["steps"] if short(s["label"]).startswith("Step 3")]
        self.assertEqual(labels, ["Step 3 · candidate 1 and candidate 2 are combined into one prompt",
                                  "Step 3 · the combined prompt scores 3 validation examples: kept as candidate 3",
                                  "Step 3 · candidate 3 scores 2 validation examples: 0.9, the best so far"])

    def test_a_missing_fact_is_named_in_the_error(self):
        self.run_file(candidates=[{"id": 0, "score": 0.5, "text": "seed"}])
        self.assertIn('does not say how many validation examples', self.frames("run.json")["count_error"])
        self.run_file(steps=[step(0, True, 1)])
        missing = self.frames("run.json", parts={k: v for k, v in PARTS.items() if k != "scorer"})
        self.assertIn('must name the stage that plays "scorer"', missing["count_error"])
        self.assertIn("missing.json", self.frames("missing.json")["count_error"])
        self.run_file(steps=[step(0, True)])
        self.assertIn('so it needs "candidate"', self.frames("run.json")["count_error"])

    def test_a_gepa_result_beside_the_run_file_is_read(self):
        (self.folder / "result.json").write_text(json.dumps({
            "candidates": [{"prompt": "seed"}, {"prompt": "rewrite"}], "parents": [[None], [0]],
            "val_aggregate_scores": [0.5, 0.7], "val_subscores": [[0.5, 0.5], [0.7, 0.7]], "best_idx": 1}))
        self.run_file(candidates=None, gepa_result="result.json", steps=[step(0, True, 1)])
        steps = self.frames("run.json")["recorded_flow"]["steps"]
        self.assertEqual(steps[-1]["marks"][0]["text"], "best: candidate 1 · 0.7")
        # The starting candidate comes before the first step, which may be numbered 0 or lower.
        for first, seed in ((1, 0), (0, -1), (-3, -4)):
            self.run_file(candidates=None, gepa_result="result.json", steps=[step(0, True, 1, step=first)])
            self.assertEqual([c["step"] for c in read_run(self.folder / "run.json")["cands"]], [seed, first])

    def test_the_overview_reads_the_files_a_run_names_only_from_its_folder(self):
        outside = self.folder / "outside"
        outside.mkdir()
        (outside / "result.json").write_text(json.dumps({
            "candidates": [{"prompt": "seed"}, {"prompt": "rewrite"}], "parents": [[None], [0]],
            "val_aggregate_scores": [0.5, 0.7], "val_subscores": [[0.5, 0.5], [0.7, 0.7]]}))
        (outside / "log.json").write_text(json.dumps([{"i": 0, "selected_program_candidate": 0, "subsample_ids": [0, 1],
                                                       "subsample_scores": [0.5, 0.5], "new_subsample_scores": [1, 0.5],
                                                       "new_program_idx": 1}]))
        work = self.folder / "work"
        (work / "logs").mkdir(parents=True)
        for name in ("result.json", "log.json"):
            (work / "logs" / name).write_bytes((outside / name).read_bytes())
            (work / f"link-{name}").symlink_to(outside / name)

        def replay(**fields):
            fields.setdefault("candidates", [candidate(0), candidate(1, [0], 0.7)])
            (work / "run.json").write_text(json.dumps(fields))
            item = {"id": "search", "count_source": {"url": "https://example.org", "gepa": {"runs": [{"path": "run.json"}], **PARTS}}}
            return resolve_counts([item], work, DIAGRAM)[0]
        for key, name, more in (("gepa_result", "result.json", {"candidates": None}), ("gepa_run_log", "log.json", {})):
            self.assertIn("recorded_flow", replay(**{key: f"logs/{name}"}, **more))
            # By a full path, by a path that climbs out of the folder, and through a symbolic link.
            for path in (str(outside / name), f"../outside/{name}", f"logs/../../outside/{name}", f"link-{name}"):
                with self.subTest(key=key, path=path):
                    self.assertIn("is outside", replay(**{key: path}, **more).get("count_error", ""))

    def test_the_end_names_the_best_candidate_the_run_declares(self):
        def end():
            return self.frames("run.json")["recorded_flow"]["steps"][-1]["marks"][0]["text"]
        self.run_file(steps=[step(0, True, 1)], best=0)
        self.assertEqual(end(), "best: candidate 0 · 0.5")
        self.run_file(candidates=[candidate(0), {"id": 1, "parents": [0], "text": "unscored"}], best=1)
        self.assertEqual(end(), "best: candidate 1")
        (self.folder / "result.json").write_text(json.dumps({
            "candidates": [{"prompt": "seed"}, {"prompt": "rewrite"}], "parents": [[None], [0]],
            "val_aggregate_scores": [0.5, 0.7], "val_subscores": [[0.5, 0.5], [0.7, 0.7]], "best_idx": 0}))
        path = self.run_file(candidates=None, gepa_result="result.json", best=None)
        self.assertEqual(read_run(path)["best"], 0)
        self.assertEqual(end(), "best: candidate 0 · 0.5")

    def test_gepa_s_own_run_log_gives_the_steps(self):
        """examples/gepa/logged_* are the files GEPA 0.1.4 wrote for one offline run."""
        run = read_run(ROOT / "examples/gepa/logged_run.json")
        steps = run["replay"]["steps"]
        self.assertEqual([(s["number"], s["parents"], s["accepted"], s["candidate"]) for s in steps][:3],
                         [(1, [0], True, 1), (2, [1], False, None), (3, [1], False, None)])
        self.assertEqual(run["rejectedSteps"], [2, 3, 7, 9])
        # Each candidate sits at the step that kept it, on the same axis as the rejected steps.
        self.assertEqual([c["step"] for c in run["cands"]], [0, 1, 4, 5, 6, 8])
        self.assertEqual(run["xLabel"], "GEPA step")
        item = {"id": "logged", "count_source": {"url": "https://example.org", "gepa": {
            "runs": [{"path": "gepa/logged_run.json"}], **PARTS}}}
        flow = resolve_counts([item], ROOT / "examples", DIAGRAM)[0]["recorded_flow"]
        scored = sum(t["count"] for s in flow["steps"] for t in s["transfers"] if t["source"] == "existing_transcripts")
        result = json.loads((ROOT / "examples/gepa/logged_gepa_result.json").read_text())
        # The replay shows as many scorings as GEPA counted metric calls.
        self.assertEqual(scored, result["total_metric_calls"])

    def test_run_log_entries_become_steps(self):
        log = [
            {"i": 0, "selected_program_candidate": 0, "subsample_ids": [4, 5], "subsample_scores": [0.5, 0.5],
             "new_subsample_scores": [1, 0.5], "new_program_idx": 1},
            {"i": 1},
            {"i": 2, "selected_program_candidate": 1, "subsample_ids": [1, 2]},
            {"i": 3, "merged": True, "merged_entities": [0, 1, 0], "subsample_ids": [1, 2, 3], "id1_subsample_scores": [0, 0, 0],
             "id2_subsample_scores": [1, 1, 0.25], "new_program_subsample_scores": [1, 1, 1], "new_program_idx": 2},
        ]
        self.assertEqual(gepa_facts.steps_from_run_log(log), [
            {"step": 1, "accepted": True, "candidate": 1, "parent": 0, "parent_score": 0.5, "proposal_score": 0.75, "examples": 2,
             "parent_scores": [0.5, 0.5], "proposal_scores": [1, 0.5]},
            {"step": 3, "accepted": False, "parent": 1, "proposed": False, "examples": 2},
            {"step": 4, "accepted": True, "candidate": 2, "parents": [0, 1], "parent_score": 0.75, "proposal_score": 1.0,
             "examples": 3, "proposal_scores": [1, 1, 1]},
        ])
        # The log names candidates by position, so a run file with its own IDs gets them by position.
        named = gepa_facts.steps_from_run_log(log, ["seed", "first", "merged"])
        self.assertEqual([(s.get("parent", s.get("parents")), s.get("candidate")) for s in named],
                         [("seed", "first"), ("first", None), (["seed", "first"], "merged")])
        with self.assertRaisesRegex(gepa_replay.ReplayError, "lists 1 candidates. List the candidates in the order"):
            gepa_facts.steps_from_run_log(log, ["seed"])
        with self.assertRaisesRegex(gepa_replay.ReplayError, "made 2 proposals at once"):
            gepa_facts.steps_from_run_log([{"i": 0, "n_tasks": 2}])
        with self.assertRaisesRegex(gepa_replay.ReplayError, "records no step"):
            gepa_facts.steps_from_run_log([{"i": 0}])

    def test_a_run_file_names_its_steps_once(self):
        (self.folder / "log.json").write_text("[]")
        for fields, message in (({"gepa_run_log": "log.json", "steps": [step(0, True, 1)]}, 'use "steps" or "gepa_run_log"'),
                                ({"gepa_run_log": "missing.json"}, "cannot read gepa_run_log missing.json"),
                                ({"gepa_run_log": "log.json"}, "records no step")):
            with self.subTest(message), self.assertRaisesRegex(RunError, message):
                read_run(self.run_file(**fields))

    def test_the_example_work_item_replays_on_the_example_diagram(self):
        items = json.loads((ROOT / "examples/oversight-work.json").read_text())
        item = next(i for i in resolve_counts(items, ROOT / "examples") if i["id"] == "gepa-replay")
        steps = item["recorded_flow"]["steps"]
        self.assertEqual(len(steps), 21)
        self.assertLessEqual({(t["source"], t["target"]) for s in steps for t in s["transfers"]}, CONNECTIONS)



def scored_on(cid, scores, parents=()):
    """A candidate whose per-example validation scores are `scores`, and whose score is their mean."""
    return {"id": cid, "parents": list(parents), "score": sum(scores) / len(scores), "text": f"prompt {cid}",
            "subscores": {f"e{n}": value for n, value in enumerate(scores)}}


class ProgressTest(Files):
    """The marks that follow a run's progress: a new best score, the steps toward its stopping rules, and which
    candidate the selector picked as each step's parent, and why."""
    SELECTOR = {**PARTS, "selector": "orchestrator"}

    def marks(self, stage, parts=PARTS, **fields):
        self.run_file(**fields)
        steps = self.frames("run.json", parts=parts)["recorded_flow"]["steps"]
        return [(short(f["label"]), m) for f in steps for m in f["marks"] if m["stage"] == stage]

    def test_a_new_best_score_is_highlighted_on_the_frame_that_sets_it(self):
        marks = self.marks("monitor_prompt", candidates=[candidate(0), candidate(1, [0], 0.7), candidate(2, [1], 0.6)],
                           steps=[step(0, True, 1), step(1, True, 2)])
        self.assertEqual([(m["text"], m.get("highlight", False)) for _, m in marks], [
            # The starting prompt is the first best, so it isn't news.
            ("pool 1 · best 0.5", False), ("trying candidate 1 · pool 1 · best 0.5", False), ("pool 2 · new best 0.7", True),
            ("trying candidate 2 · pool 2 · best 0.7", False), ("pool 3 · best 0.7", False),
            ("best: candidate 1 · 0.7", False)])

    def test_a_rewrite_on_trial_claims_only_what_the_run_file_records(self):
        # A kept rewrite that scored below its parent on the batch, and one with no validation score.
        cand = {**candidate(2, [1]), "score": None, "subscores": None}
        marks = self.marks("monitor_prompt", candidates=[candidate(0), candidate(1, [0], 0.7), cand],
                           steps=[step(0, True, 1, parent_score=0.8, proposal_score=0.6), step(1, True, 2)])
        self.assertEqual(marks[1][1]["detail"].split(" Candidate 0")[0],
                         "Candidate 1, the rewrite, was kept on this batch. It joins the pool on the next frame, after "
                         "it is scored on the validation examples.")
        self.assertNotIn("beats", marks[1][1]["detail"])
        self.assertTrue(marks[3][1]["detail"].startswith(
            "Candidate 2, the rewrite, was kept on this batch. It joins the pool on the next frame, without a "
            "validation score."))

    def test_the_prompt_mark_counts_the_steps_without_a_better_score(self):
        marks = self.marks("monitor_prompt", candidates=[candidate(0), candidate(1, [0], 0.7), candidate(2, [1], 0.6)],
                           steps=[step(0, True, 1), step(1, False), step(1, True, 2), step(1, False, proposed=False)],
                           steps_without_gain=3, max_steps=4)
        self.assertEqual([m["text"] for _, m in marks], [
            "pool 1 · best 0.5", "trying candidate 1 · pool 1 · best 0.5", "pool 2 · new best 0.7",
            # A rejected rewrite ends its step on the proposal, and a step that proposed nothing on its parent.
            "rewrite rejected · pool 2 · best 0.7 · 1 of 3 steps without a better score",
            # A rewrite on trial keeps the count from the steps before it.
            "trying candidate 2 · pool 2 · best 0.7 · 1 of 3 steps without a better score",
            "pool 3 · best 0.7 · 2 of 3 steps without a better score",
            "pool 3 · best 0.7 · 3 of 3 steps without a better score",
            "best: candidate 1 · 0.7"])
        self.assertIn("the rewrite scores", marks[3][0])
        self.assertIn("no rewrite is proposed", marks[6][0])
        self.assertEqual(marks[1][1]["detail"], "Candidate 1, the rewrite, was kept on this batch. It joins the pool on "
                                                "the next frame, after it is scored on the validation examples. Candidate 0 has the best validation score. The run stops "
                                                "after 3 steps without a better one, or at 4 steps.")
        self.assertEqual(marks[3][1]["detail"], "Candidate 1 has the best validation score. The run stops after 3 steps "
                                                "without a better one, or at 4 steps.")
        self.assertEqual(marks[-1][1]["detail"], "3 candidates in the pool at the end of the run. The run stopped at "
                                                 "the 4-step limit.")
        # Without stopping rules, every step still ends by restating the pool, so "new best" lasts only one step.
        plain = self.marks("monitor_prompt", candidates=[candidate(0), candidate(1, [0], 0.7)],
                           steps=[step(0, True, 1), step(1, False)])
        self.assertEqual([m["text"] for _, m in plain], ["pool 1 · best 0.5", "trying candidate 1 · pool 1 · best 0.5",
                                                         "pool 2 · new best 0.7", "rewrite rejected · pool 2 · best 0.7",
                                                         "best: candidate 1 · 0.7"])

    def test_pareto_selection_says_which_candidates_could_be_picked(self):
        # Candidate 1 is top on e0 and e1, and candidate 2 on e2. Candidate 0 ties candidate 1 on e1 only, so it is
        # left out: every example it is top on has another candidate on top.
        cands = [scored_on(0, [0.2, 0.9, 0.1]), scored_on(1, [0.8, 0.9, 0.1], [0]), scored_on(2, [0.1, 0.1, 0.7], [1])]
        self.assertEqual(gepa_lane.pareto_front({c["id"]: c["subscores"] for c in cands},
                                                  {c["id"]: c["score"] for c in cands}), {1: 2, 2: 1})
        marks = self.marks("orchestrator", parts=self.SELECTOR, candidates=cands, example_noun="pair",
                           candidate_selection_strategy="pareto",
                           steps=[step(0, True, 1), step(1, True, 2), step(2, False)])
        picks = [m for _, m in marks if "detail" in m and m["text"].startswith("picks")]
        self.assertEqual([m["text"] for m in picks], ["picks candidate 0 · top on 3 of 3 pairs",
                                                      "picks candidate 1 · top on 3 of 3 pairs",
                                                      "picks candidate 2 · top on 1 of 3 pairs"])
        # Candidate 0 drops out as soon as candidate 1 ties or beats it on every example.
        self.assertTrue(picks[0]["detail"].endswith("Only candidate 0 qualified."))
        self.assertTrue(picks[1]["detail"].endswith("Only candidate 1 qualified."))
        self.assertTrue(picks[2]["detail"].endswith(
            "2 candidates qualified, with the pairs each is top on: candidate 1 (2), candidate 2 (1). "
            "Candidate 2 had a 33% chance."))
        self.assertTrue(picks[1]["detail"].startswith("GEPA draws each step's parent from the candidates with the top "
                                                      "validation score on at least one pair"))

    def test_a_parent_off_the_front_or_without_scores_is_still_named(self):
        cands = [scored_on(0, [0.2, 0.2]), scored_on(1, [0.8, 0.9], [0])]
        marks = self.marks("orchestrator", parts=self.SELECTOR, candidates=cands, candidate_selection_strategy="pareto",
                           steps=[step(0, True, 1), step(0, False)])
        last = [m for _, m in marks if m["text"].startswith("picks")][-1]
        self.assertEqual(last["text"], "picks candidate 0")
        self.assertTrue(last["detail"].endswith("Candidate 0 is not among them, so the run file's scores differ from the "
                                                "ones GEPA used."))
        bare = [{"id": 0, "parents": [], "score": 0.5, "text": "p"}, {"id": 1, "parents": [0], "score": 0.6, "text": "q"}]
        marks = self.marks("orchestrator", parts=self.SELECTOR, candidates=bare, validation_examples=2,
                           candidate_selection_strategy="pareto", steps=[step(0, True, 1)])
        self.assertIn("have no per-example scores", [m for _, m in marks if m["text"].startswith("picks")][0]["detail"])
        # A candidate with per-example scores but no overall score is ordered by their mean, as GEPA scores it.
        unscored = [{**scored_on(0, [0.2, 0.2]), "score": None}, scored_on(1, [0.8, 0.9], [0])]
        marks = self.marks("orchestrator", parts=self.SELECTOR, candidates=unscored, candidate_selection_strategy="pareto",
                           steps=[step(0, True, 1), step(0, False)])
        self.assertEqual([m["text"] for _, m in marks if m["text"].startswith("picks")],
                         ["picks candidate 0 · top on 2 of 2 examples", "picks candidate 0"])

    def test_other_ways_of_picking(self):
        cands = [candidate(0), candidate(1, [0], 0.7)]
        steps = [step(0, True, 1), step(1, False), step(0, False)]
        best = self.marks("orchestrator", parts=self.SELECTOR, candidates=cands, steps=steps,
                          candidate_selection_strategy="current_best")
        picks = [m for _, m in best if m["text"].startswith("picks")]
        self.assertEqual([m["text"] for m in picks], ["picks candidate 0, the best so far",
                                                      "picks candidate 1, the best so far", "picks candidate 0"])
        self.assertIn("which was candidate 1", picks[2]["detail"])
        # A run file that doesn't say how GEPA picks only names the parent.
        unstated = self.marks("orchestrator", parts=self.SELECTOR, candidates=cands, steps=steps)
        self.assertEqual([m for _, m in unstated if m["text"].startswith("picks")][0], {"stage": "orchestrator",
                                                                                        "text": "picks candidate 0"})
        # Without a selector stage, no mark names the pick.
        self.assertFalse([m for _, m in self.marks("monitor_prompt", candidates=cands, steps=steps)
                          if m["text"].startswith("picks")])
        # GEPA's other strategies are accepted, and the replay only names the parent they picked.
        other = self.marks("orchestrator", parts=self.SELECTOR, candidates=cands, steps=steps,
                           candidate_selection_strategy="epsilon_greedy")
        self.assertEqual([m for _, m in other if m["text"].startswith("picks")][0], {"stage": "orchestrator",
                                                                                      "text": "picks candidate 0"})
        for bad in ("", 3):
            with self.subTest(bad=bad):
                self.run_file(candidates=cands, steps=steps, candidate_selection_strategy=bad)
                self.assertIn('"candidate_selection_strategy" must be the name', self.frames("run.json")["count_error"])


class RecordsTest(Files):
    """A run that says where its examples' records are and which examples each scoring used lets each count on the
    way to the model list its records."""
    WHERE = {"dataset": "Pairs", "field": "pair_id"}

    def into_model(self, frame):
        return next(t for t in frame["transfers"] if (t["source"], t["target"]) == ("existing_transcripts", "monitor_model"))

    def test_each_scoring_lists_the_examples_it_scored(self):
        self.run_file(example_records=self.WHERE, training_ids=["t1", "t2", "t3", "t4"], validation_ids=["e0", "e1"],
                      steps=[step(0, False, drawn=["t1", "t2", "t3"]), step(0, True, 1, drawn=["t2", "t3", "t4"])])
        flow = self.frames("run.json")["recorded_flow"]["steps"]
        listed = [(short(f["label"]).split(" · ")[0], self.into_model(f)["records"]) for f in flow if any(
            (t["source"], t["target"]) == ("existing_transcripts", "monitor_model") for t in f["transfers"])]
        self.assertEqual(listed, [
            ("Start", {"pair_id": ["e0", "e1"]}),
            ("Step 1", {"pair_id": ["t1", "t2", "t3"]}), ("Step 1", {"pair_id": ["t1", "t2", "t3"]}),
            ("Step 2", {"pair_id": ["t2", "t3", "t4"]}), ("Step 2", {"pair_id": ["t2", "t3", "t4"]}),
            ("Step 2", {"pair_id": ["e0", "e1"]}),
        ])
        self.assertEqual({k: v for k, v in self.into_model(flow[0]).items() if k != "records"},
                         {"source": "existing_transcripts", "target": "monitor_model", "count": 2, "dataset": "Pairs",
                          "unit": "validation examples"})
        # Only the examples reaching the model are records; the reports and scores are not.
        self.assertFalse([t for f in flow for t in f["transfers"] if "records" in t and t["source"] != "existing_transcripts"])

    def test_the_run_log_names_examples_by_their_position(self):
        log = [{"i": 0, "selected_program_candidate": 0, "subsample_ids": [3, 0], "subsample_scores": [0, 0],
                "new_subsample_scores": [1, 1], "new_program_idx": 1},
               {"i": 1, "merged": True, "merged_entities": [0, 1, 0], "subsample_ids": [1], "id1_subsample_scores": [0],
                "id2_subsample_scores": [1], "new_program_subsample_scores": [1], "new_program_idx": 2}]
        steps = gepa_facts.steps_from_run_log(log, None, (["t0", "t1", "t2", "t3"], ["e0", "e1"]))
        self.assertEqual([s["drawn"] for s in steps], [["t3", "t0"], ["e1"]])
        with self.assertRaisesRegex(gepa_replay.ReplayError, 'neither positions in "training_ids"'):
            gepa_facts.steps_from_run_log(log, None, (["t0"], ["e0", "e1"]))
        # A run that gave GEPA its own IDs finds them in the log as they are, with or without the ID lists.
        log[0]["subsample_ids"] = ["t2", "t1"]
        self.assertEqual(gepa_facts.steps_from_run_log(log[:1])[0]["drawn"], ["t2", "t1"])
        self.assertEqual(gepa_facts.steps_from_run_log(log[:1], None, (["t1", "t2"], None))[0]["drawn"], ["t2", "t1"])
        with self.assertRaisesRegex(gepa_replay.ReplayError, "nor IDs it lists"):
            gepa_facts.steps_from_run_log(log[:1], None, (["t1"], None))

    def test_a_batch_may_draw_an_example_twice(self):
        made = step(0, True, 1, drawn=["t1", "t2", "t2"])
        run = read_run(self.run_file(steps=[made], training_ids=["t1", "t2"]))
        self.assertEqual(run["replay"]["steps"][0]["drawn"], ["t1", "t2", "t2"])

    def test_a_merge_that_names_no_parents_draws_validation_examples(self):
        # The merge's parents come from the candidate it kept, and they decide which list its examples come from.
        made = {"accepted": True, "candidate": 2, "drawn": ["e1"]}
        run = read_run(self.run_file(training_ids=["t1"], validation_ids=["e0", "e1"],
                                     candidates=[candidate(0), candidate(1), candidate(2, [0, 1])], steps=[made]))
        self.assertEqual((run["replay"]["steps"][0]["parents"], run["replay"]["steps"][0]["drawn"]), ([0, 1], ["e1"]))

    def test_subscores_that_name_unlisted_examples_are_noted(self):
        self.run_file(example_records=self.WHERE, validation_ids=["e0", "e1"], candidates=[
            {"id": 0, "parents": [], "score": 0.5, "text": "p", "subscores": {"e2": 1}}])
        flow = self.frames("run.json")["recorded_flow"]
        self.assertNotIn("records", self.into_model(flow["steps"][0]))
        self.assertIn('Candidate 0 has "subscores" that name examples "validation_ids" does not list', flow["notes"][0])

    def test_positional_subscores_are_read_as_positions(self):
        # GEPA keys a list valset's subscores by position, even when the IDs look like numbers.
        run = read_run(self.run_file(validation_ids=["1", "0"], candidates=[
            {"id": 0, "parents": [], "score": 0.5, "text": "p", "subscores": {"0": 1, "1": 0}}]))
        self.assertEqual(gepa_facts._validation_ids(run, run["cands"][0]), ["1", "0"])
        named = read_run(self.run_file(validation_ids=["e1", "e0"], candidates=[candidate(0)]))
        self.assertEqual(gepa_facts._validation_ids(named, named["cands"][0]), ["e0", "e1"])
        superscript = read_run(self.run_file(validation_ids=["²", "e1"], candidates=[
            {"id": 0, "parents": [], "score": 0.5, "text": "p", "subscores": {"²": 1, "e1": 0}}]))
        self.assertEqual(gepa_facts._validation_ids(superscript, superscript["cands"][0]), ["²", "e1"])

    def test_facts_about_the_examples_must_agree(self):
        for fields, message in (
                ({"example_records": {"dataset": "Pairs"}}, '"example_records" needs "field"'),
                ({"training_ids": ["t1", "t1"]}, '"training_ids" lists an example twice'),
                ({"validation_ids": ["e0"], "validation_examples": 2}, '"validation_examples" is 2, but "validation_ids" lists 1'),
                ({"training_ids": ["t1"], "steps": [step(0, True, 1, drawn=["t9", "t1", "t1"])]}, 'drew example \'t9\', which "training_ids"'),
                ({"steps": [step(0, True, 1, drawn=["t1"])]}, 'scored 3 examples, but "drawn" lists 1')):
            with self.subTest(message), self.assertRaisesRegex(RunError, message):
                read_run(self.run_file(**fields))
        # "drawn" alone says how many examples a step scored.
        made = step(0, True, 1, drawn=["t1", "t2"])
        del made["examples"]
        run = read_run(self.run_file(steps=[made], validation_ids=["e0", "e1"]))
        self.assertEqual((run["replay"]["steps"][0]["examples"], run["replay"]["validation_examples"]), (2, 2))

    def test_a_count_without_known_examples_lists_no_records_and_says_why(self):
        self.run_file(example_records=self.WHERE, steps=[step(0, True, 1)])
        flow = self.frames("run.json")["recorded_flow"]
        self.assertFalse([t for f in flow["steps"] for t in f["transfers"] if "records" in t])
        self.assertIn('Step 1 does not say which examples were drawn', flow["notes"][0])
        self.assertIn('does not list "validation_ids"', flow["notes"][1])

    def test_two_starting_candidates_list_the_validation_examples_once(self):
        self.run_file(example_records=self.WHERE, validation_ids=["e0", "e1"], candidates=[candidate(0), candidate(1)])
        first = self.frames("run.json")["recorded_flow"]["steps"][0]
        self.assertEqual((self.into_model(first)["count"], self.into_model(first)["records"]), (4, {"pair_id": ["e0", "e1"]}))


class ListedRunTest(unittest.TestCase):
    def test_a_git_read_that_fails_or_times_out_is_a_replay_error(self):
        source = {"gepa": {"runs": [{"path": "run.json"}]}}
        for error in (subprocess.TimeoutExpired("git", 10), subprocess.CalledProcessError(1, "git")):
            with self.subTest(error=type(error).__name__), patch("loupe_core.runs.gepa_replay.load_run", side_effect=error), \
                    patch("loupe_core.runs.gepa_replay.work_files.locate"):
                with self.assertRaises(gepa_replay.ReplayError):
                    gepa_replay.listed_run(source, ".", 0)
        self.assertIsNone(gepa_replay.listed_run(source, ".", 1))


if __name__ == "__main__":
    unittest.main()


class ReportRecordsTest(Files):
    """A run that says where the model's reports are lets each count of reports list the ones its candidate wrote."""
    WHERE = {"dataset": "Reports", "example_field": "pair", "candidate_field": "candidate", "match": {"run": "A"}}

    def reports(self, frame, edge=("monitor_model", "monitor_report")):
        return next((t for t in frame["transfers"] if (t["source"], t["target"]) == edge), None)

    def test_each_scoring_lists_the_reports_its_candidate_wrote(self):
        self.run_file(report_records=self.WHERE, training_ids=["t1", "t2", "t3", "t4"], validation_ids=["e0", "e1"],
                      steps=[step(0, False, drawn=["t1", "t2", "t3"]), step(0, True, 1, drawn=["t2", "t3", "t4"])])
        flow = self.frames("run.json")["recorded_flow"]["steps"]
        listed = [(short(f["label"]).split(" · ")[0], (t := self.reports(f)).get("records"), t.get("dataset"))
                  for f in flow if self.reports(f)]
        self.assertEqual(listed, [
            ("Start", {"run": "A", "candidate": "0", "pair": ["e0", "e1"]}, "Reports"),
            ("Step 1", {"run": "A", "candidate": "0", "pair": ["t1", "t2", "t3"]}, "Reports"),
            # The rejected rewrite is no candidate, so its reports can't be found.
            ("Step 1", None, None),
            ("Step 2", {"run": "A", "candidate": "0", "pair": ["t2", "t3", "t4"]}, "Reports"),
            ("Step 2", {"run": "A", "candidate": "1", "pair": ["t2", "t3", "t4"]}, "Reports"),
            ("Step 2", {"run": "A", "candidate": "1", "pair": ["e0", "e1"]}, "Reports"),
        ])
        # Report links and the new labels must coexist on the same transfer.
        self.assertEqual(self.reports(flow[0])["unit"], "outputs")
        # The reports reach the scorer too, and the examples on their way to the model are not reports.
        self.assertEqual(self.reports(flow[0], ("monitor_report", "scorer"))["records"]["candidate"], "0")
        self.assertNotIn("records", self.reports(flow[0], ("existing_transcripts", "monitor_model")))

    def test_one_count_of_two_candidates_lists_no_reports(self):
        # Two candidates written at one step are scored in one frame. One filter can't select both candidates' reports.
        self.run_file(report_records=self.WHERE, example_records={"dataset": "Pairs", "field": "pair_id"},
                      validation_ids=["e0", "e1"],
                      candidates=[candidate(0), {**candidate(1, [0], 0.7), "step": 5}, {**candidate(2, [0], 0.6), "step": 5}])
        validation = self.frames("run.json")["recorded_flow"]["steps"][2]
        self.assertNotIn("records", self.reports(validation))
        # The examples are the same for both, so their count still lists them.
        self.assertEqual(self.reports(validation, ("existing_transcripts", "monitor_model"))["records"],
                         {"pair_id": ["e0", "e1"]})

    def test_a_malformed_report_records_is_refused(self):
        for bad in ({"dataset": "R", "example_field": "pair"},
                    {"dataset": "R", "example_field": "pair", "candidate_field": "pair"},
                    {**self.WHERE, "match": {"pair": "x"}}, {**self.WHERE, "match": {"run": ["A"]}},
                    {**self.WHERE, "extra": 1}):
            with self.subTest(bad=bad):
                self.run_file(report_records=bad)
                self.assertIn('"report_records"', self.frames("run.json")["count_error"])

    def test_steps_without_drawn_examples_are_noted(self):
        self.run_file(report_records=self.WHERE, validation_ids=["e0", "e1"], steps=[step(0, True, 1)])
        notes = self.frames("run.json")["recorded_flow"]["notes"]
        self.assertTrue(any("Step 1 does not say which examples were drawn" in note for note in notes))


class ScoreTablesTest(Files):
    """Each scoring's per-example scores travel with the counts that leave the scorer and sit in the scorer's marks,
    and each row names the reports behind its scores when the run says where they are."""
    WHERE = {"dataset": "Reports", "example_field": "pair", "candidate_field": "candidate", "match": {"run": "A"}}
    SELECTOR = {**PARTS, "selector": "orchestrator"}

    def flow(self, parts=PARTS):
        return self.frames("run.json", parts=parts)["recorded_flow"]["steps"]

    def step_frames(self, parts=PARTS):
        """The frames of step 1 by what they show: the parent's batch, the rewrite proposed, and the rewrite scored."""
        frames = [f for f in self.flow(parts) if short(f["label"]).startswith("Step 1 ")]
        return frames[0], frames[1], frames[2]

    @staticmethod
    def out_of_scorer(frame, target="orchestrator"):
        return next(t for t in frame["transfers"] if (t["source"], t.get("target")) == ("scorer", target))

    @staticmethod
    def scorer_mark(frame):
        return next(m for m in frame["marks"] if m["stage"] == "scorer")

    def test_validation_scores_leave_the_scorer_with_their_reports(self):
        self.run_file(report_records=self.WHERE, validation_ids=["e0", "e1"],
                      candidates=[{**candidate(0), "subscores": {"0": 0.25, "1": 0.75}}])
        table = self.out_of_scorer(self.flow(self.SELECTOR)[0])["scores"]
        self.assertEqual(table["heading"], "Example")
        self.assertEqual(table["columns"], ["Candidate 0"])
        self.assertEqual(table["rows"], [
            {"label": "e0", "values": [0.25], "dataset": "Reports", "count": 1,
             "records": {"run": "A", "candidate": "0", "pair": "e0"}},
            {"label": "e1", "values": [0.75], "dataset": "Reports", "count": 1,
             "records": {"run": "A", "candidate": "0", "pair": "e1"}},
        ])

    def test_without_a_selector_the_validation_scores_sit_in_a_scorer_mark(self):
        self.run_file(candidates=[candidate(0, score=0.5)])
        mark = self.scorer_mark(self.flow()[0])
        self.assertEqual(mark["text"], "validation 0.5")
        # Without validation_ids, the rows take the subscores' keys and name no reports.
        self.assertEqual(mark["scores"]["rows"], [{"label": "e0", "values": [0.5]}, {"label": "e1", "values": [0.5]}])

    def test_two_candidates_scored_together_share_one_table(self):
        self.run_file(report_records=self.WHERE, validation_ids=["e0", "e1"], candidates=[
            {**candidate(0), "subscores": {"0": 0.25, "1": 0.5}}, {**candidate(1), "subscores": {"0": 1, "1": 0}}])
        table = self.out_of_scorer(self.flow(self.SELECTOR)[0])["scores"]
        self.assertEqual(table["columns"], ["Candidate 0", "Candidate 1"])
        self.assertEqual(table["rows"][0], {"label": "e0", "values": [0.25, 1], "dataset": "Reports", "count": 2,
                                            "records": {"run": "A", "candidate": ["0", "1"], "pair": "e0"}})

    def test_a_step_shows_each_example_scored_by_the_parent_and_the_rewrite(self):
        self.run_file(report_records=self.WHERE, training_ids=["t1", "t2", "t3", "t4"], validation_ids=["e0", "e1"],
                      candidates=[candidate(0)], steps=[step(0, False, drawn=["t1", "t2", "t3"], parent_scores=[0.5, 0.25, 1],
                                                         proposal_scores=[0.75, 0.25, 0.5])])
        _, rewrite, proposal = self.step_frames(self.SELECTOR)
        # The parent's scores go to the proposer, through the selector.
        sent = self.out_of_scorer(rewrite)["scores"]
        self.assertEqual([(short(r["label"]), r["values"], r["records"]["candidate"]) for r in sent["rows"]],
                         [("t1", [0.5], "0"), ("t2", [0.25], "0"), ("t3", [1], "0")])
        mark = self.scorer_mark(proposal)
        # The batch means come from the per-example scores when the step leaves them out.
        self.assertEqual(mark["text"], "batch 0.583 → 0.5")
        self.assertEqual(mark["scores"]["columns"], ["Candidate 0", "Rewrite"])
        # The rejected rewrite is no candidate, so a row lists only the parent's reports.
        self.assertEqual(mark["scores"]["rows"][0], {"label": "t1", "values": [0.5, 0.75], "dataset": "Reports",
                                                     "count": 1, "records": {"run": "A", "candidate": "0", "pair": "t1"}})

    def test_a_kept_rewrite_lists_both_candidates_reports(self):
        self.run_file(report_records=self.WHERE, training_ids=["t1", "t2", "t3"], validation_ids=["e0", "e1"],
                      steps=[step(0, True, 1, drawn=["t1", "t2", "t3"], parent_scores=[0, 0, 0], proposal_scores=[1, 1, 1])])
        mark = self.scorer_mark(self.step_frames()[2])
        self.assertEqual(mark["scores"]["columns"], ["Candidate 0", "Candidate 1"])
        self.assertEqual((mark["scores"]["rows"][2]["records"]["candidate"], mark["scores"]["rows"][2]["count"]),
                         (["0", "1"], 2))

    def test_a_batch_without_drawn_examples_numbers_its_rows(self):
        self.run_file(steps=[step(0, True, 1, parent_scores=[0, 0.5, 1])])
        rows = self.out_of_scorer(self.step_frames()[1])["scores"]["rows"]
        self.assertEqual([short(r["label"]) for r in rows], ["#1", "#2", "#3"])
        self.assertNotIn("records", rows[0])

    def test_malformed_per_example_scores_are_refused(self):
        for bad, message in ((step(0, True, 1, parent_scores=[1, 1]), "one score for each of the 3"),
                             (step(0, True, 1, proposal_scores=[1, "x", 1]), "must be a finite number"),
                             ({"parents": [0, 1], "examples": 3, "accepted": False, "parent_scores": [1, 1, 1]},
                              "merges candidates")):
            with self.subTest(message=message):
                self.run_file(steps=[bad], candidates=[candidate(0), candidate(1), candidate(2, [0], 0.7)]
                              if "parents" in bad else [candidate(0), candidate(1, [0], 0.7)])
                self.assertIn(message, self.frames("run.json")["count_error"])

    def test_a_steps_artifact_can_carry_score_tables(self):
        frames: list[dict] = [{"label": "Scored", "transfers": [{"source": "scorer", "target": "orchestrator", "count": 2, "scores": {
            "columns": ["A"], "rows": [{"label": "x", "values": [0.5], "records": {"id": "x"}, "count": 2},
                                       {"label": "y", "values": [None]}]}}],
            "marks": [{"stage": "scorer", "text": "done", "scores": {"heading": "Pair", "columns": ["A"],
                                                                    "rows": [{"label": "x", "values": [1]}]}}]}]
        (self.folder / "steps.json").write_text(json.dumps({"frames": frames}))
        def item():
            return {"id": "w", "count_source": {"path": "steps.json", "url": "https://example.org", "steps": ["frames"]}}
        resolved = resolve_counts([item()], self.folder, DIAGRAM)[0]
        step_ = resolved["recorded_flow"]["steps"][0]
        self.assertEqual(step_["transfers"][0]["scores"]["rows"][0], {"label": "x", "values": [0.5], "records": {"id": "x"},
                                                                      "count": 2})
        self.assertEqual(step_["marks"][0]["scores"]["heading"], "Pair")
        for bad in ({"columns": [], "rows": [{"label": "x", "values": []}]},
                    {"columns": ["A"], "rows": [{"label": "x", "values": [1, 2]}]},
                    {"columns": ["A"], "rows": [{"label": "x", "values": [True]}]},
                    {"columns": ["A"], "rows": [{"label": "", "values": [1]}]}):
            with self.subTest(bad=bad):
                frames[0]["marks"][0]["scores"] = bad
                (self.folder / "steps.json").write_text(json.dumps({"frames": frames}))
                self.assertIn("count_error", resolve_counts([item()], self.folder, DIAGRAM)[0])


class HeldOutTest(Files):
    METRIC = "pAUROC@20, external data"

    def chart(self, *names, **fields):
        for name in names or ("run.json",):
            self.run_file(name, **fields)
        return self.frames(*(names or ("run.json",)))

    def test_a_held_out_metric_charts_the_scored_candidates_against_the_starting_prompt(self):
        flow = self.chart(
            candidates=[candidate(0), candidate(1, [0], 0.7), candidate(2, [1], 0.6)],
            steps=[step(0, True, 1), step(1, True, 2)],
            candidate_metrics={"0": {self.METRIC: 0.84}, "1": {self.METRIC: 0.8}, "2": {self.METRIC: 0.86}},
            held_out=[{"metric": self.METRIC, "note": "Datasets the run never saw."}])["recorded_flow"]
        [panel] = flow["scores"]["held_out"]
        self.assertEqual(panel["metric"], self.METRIC)
        self.assertEqual(panel["note"], "Datasets the run never saw.")
        [lane] = panel["lanes"]
        # Each point keeps the validation chart's step and frame, so the panel fades and marks in step with it.
        main = {p["candidate"]: p for p in flow["scores"]["lanes"][0]["points"]}
        self.assertEqual([(p["candidate"], p["score"]) for p in lane["points"]], [("0", 0.84), ("1", 0.8), ("2", 0.86)])
        self.assertEqual([(p["x"], p["frame"]) for p in lane["points"]],
                         [(main[c]["x"], main[c]["frame"]) for c in ("0", "1", "2")])
        self.assertEqual(lane["start"], {"candidate": "0", "score": 0.84})
        # The run returns its best validation score, candidate 1, which scores below the starting prompt here.
        self.assertEqual(lane["pick"], {"candidate": "1", "score": 0.8})

    def test_candidates_without_the_metric_are_left_out_and_the_pick_may_have_no_score(self):
        flow = self.chart(candidates=[candidate(0), candidate(1, [0], 0.7)], steps=[step(0, True, 1)],
                          candidate_metrics={"0": {self.METRIC: 0.84}}, held_out=[{"metric": self.METRIC}])
        [lane] = flow["recorded_flow"]["scores"]["held_out"][0]["lanes"]
        self.assertEqual([p["candidate"] for p in lane["points"]], ["0"])
        self.assertEqual(lane["pick"], {"candidate": "1"})
        self.assertNotIn("note", flow["recorded_flow"]["scores"]["held_out"][0])

    def test_a_candidate_without_a_validation_score_still_charts_its_held_out_score(self):
        unscored = {"id": 2, "parents": [1], "score": None, "text": "prompt 2"}
        flow = self.chart(candidates=[candidate(0), candidate(1, [0], 0.7), unscored],
                          steps=[step(0, True, 1), step(1, True, 2)],
                          candidate_metrics={"0": {self.METRIC: 0.84}, "1": {self.METRIC: 0.8}, "2": {self.METRIC: 0.9}},
                          held_out=[{"metric": self.METRIC}])["recorded_flow"]
        main = {p["candidate"]: p for p in flow["scores"]["lanes"][0]["points"]}
        self.assertNotIn("2", main)
        [lane] = flow["scores"]["held_out"][0]["lanes"]
        self.assertEqual([(p["candidate"], p["score"]) for p in lane["points"]], [("0", 0.84), ("1", 0.8), ("2", 0.9)])
        # It sits at the step that added it to the pool, after candidate 1's.
        self.assertEqual(lane["points"][2]["x"], 2)
        self.assertGreater(lane["points"][2]["frame"], main["1"]["frame"])
        self.assertEqual(lane["start"], {"candidate": "0", "score": 0.84})

    def test_a_run_without_validation_scores_still_charts_its_held_out_scores(self):
        unscored = [{"id": 0, "parents": [], "score": None, "text": "prompt 0"},
                    {"id": 1, "parents": [0], "score": None, "text": "prompt 1"}]
        flow = self.chart(candidates=unscored, steps=[step(0, True, 1)],
                          candidate_metrics={"0": {self.METRIC: 0.84}, "1": {self.METRIC: 0.9}},
                          held_out=[{"metric": self.METRIC}])["recorded_flow"]
        self.assertEqual([lane["points"] for lane in flow["scores"]["lanes"]], [[]])
        [lane] = flow["scores"]["held_out"][0]["lanes"]
        self.assertEqual([(p["candidate"], p["score"]) for p in lane["points"]], [("0", 0.84), ("1", 0.9)])
        self.assertEqual(lane["start"], {"candidate": "0", "score": 0.84})

    def test_the_starting_prompt_is_the_validation_best_start_even_without_a_held_out_score(self):
        # Candidate 1 is the better of the two starting prompts on validation but has no score here, so the panel
        # has no line to beat rather than taking candidate 0's.
        flow = self.chart(candidates=[candidate(0), candidate(1, (), 0.9), candidate(2, [1], 0.95)],
                          steps=[step(1, True, 2)],
                          candidate_metrics={"0": {self.METRIC: 0.84}, "2": {self.METRIC: 0.8}},
                          held_out=[{"metric": self.METRIC}])["recorded_flow"]
        [lane] = flow["scores"]["held_out"][0]["lanes"]
        self.assertEqual([p["candidate"] for p in lane["points"]], ["0", "2"])
        self.assertIsNone(lane["start"])

    def test_a_held_out_label_names_the_panel(self):
        flow = self.chart(candidates=[candidate(0), candidate(1, [0], 0.7)], steps=[step(0, True, 1)],
                          candidate_metrics={"0": {self.METRIC: 0.84}},
                          held_out=[{"metric": self.METRIC, "label": "Outside detection"}])
        [panel] = flow["recorded_flow"]["scores"]["held_out"]
        self.assertEqual((panel["metric"], panel["label"]), (self.METRIC, "Outside detection"))

    def test_runs_side_by_side_share_a_panel_per_metric(self):
        flow = self.chart("a.json", "b.json", candidates=[candidate(0), candidate(1, [0], 0.7)], steps=[step(0, True, 1)],
                          candidate_metrics={"0": {self.METRIC: 0.84}, "1": {self.METRIC: 0.9}},
                          held_out=[{"metric": self.METRIC}])
        [panel] = flow["recorded_flow"]["scores"]["held_out"]
        self.assertEqual([(lane["lane"], lane["run"]) for lane in panel["lanes"]], [("Run 1", 0), ("Run 2", 1)])

    def test_runs_that_note_a_metric_differently_keep_their_own_panels(self):
        fields = {"candidates": [candidate(0), candidate(1, [0], 0.7)], "steps": [step(0, True, 1)],
                  "candidate_metrics": {"0": {self.METRIC: 0.84}, "1": {self.METRIC: 0.9}}}
        self.run_file("a.json", **fields, held_out=[{"metric": self.METRIC}])
        self.run_file("b.json", **fields, held_out=[{"metric": self.METRIC, "note": "Datasets the run never saw."}])
        panels = self.frames("a.json", "b.json")["recorded_flow"]["scores"]["held_out"]
        self.assertEqual([(panel.get("note"), [lane["lane"] for lane in panel["lanes"]]) for panel in panels],
                         [(None, ["Run 1"]), ("Datasets the run never saw.", ["Run 2"])])

    def test_without_held_out_metrics_the_chart_has_no_panels(self):
        flow = self.chart(candidates=[candidate(0), candidate(1, [0], 0.7)], steps=[step(0, True, 1)],
                          candidate_metrics={"0": {self.METRIC: 0.84}})
        self.assertNotIn("held_out", flow["recorded_flow"]["scores"])

    def test_a_malformed_held_out_list_is_refused(self):
        for bad, message in [
            ({"metric": self.METRIC}, "must be a list"),
            ([{"metric": ""}], 'needs "metric"'),
            ([{"metric": self.METRIC, "extra": 1}], "must be a list"),
            ([{"metric": self.METRIC}, {"metric": self.METRIC}], "twice"),
            ([{"metric": self.METRIC, "note": 3}], '"note" must be text'),
            ([{"metric": self.METRIC, "label": " "}], '"label" must be non-empty text'),
            ([{"metric": "unknown"}], "which no candidate has"),
        ]:
            with self.subTest(bad=bad):
                flow = self.chart(candidates=[candidate(0), candidate(1, [0], 0.7)], steps=[step(0, True, 1)],
                                  candidate_metrics={"0": {self.METRIC: 0.84}}, held_out=bad)
                self.assertIn(message, flow["count_error"])
