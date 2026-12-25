"""Real file formats, import parity, and preference review identity; no network."""
import json
import tempfile
import unittest
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq
from inspect_ai.log import EvalLog, EvalSample, EvalSpec, write_eval_log

from loupe_core.datasets.opening import open_files
from loupe_core.formats.conversations import hf_conversation
from loupe_core.formats.dataset_loaders import load_conversations, open_uploaded, table_records
from loupe_core.formats.preferences import CHOICES
from loupe_core.server.record_search import filter_records


def evaluation_fixture(path, status="success"):
    """Use Inspect's writer so .eval tests exercise the actual archive format."""
    log = EvalLog(status=status, eval=EvalSpec(created="2026-11-17T00:00:00Z", task="Calculation check",
        model="mock/model", dataset={}, config={}), samples=[EvalSample(id="addition", epoch=1,
        input="What is two plus two?", target="4", messages=[
            {"role": "user", "content": "What is two plus two?"},
            {"role": "assistant", "content": [{"type": "reasoning", "reasoning": "Check the sum."},
                {"type": "text", "text": "Calculating."}],
             "tool_calls": [{"id": "c1", "function": "calculator", "arguments": {"expression": "2+2"}}]},
            {"role": "tool", "function": "calculator", "tool_call_id": "c1", "content": "4"},
            {"role": "assistant", "content": "Checking again.",
             "tool_calls": [{"id": "c2", "function": "calculator", "arguments": {"expression": "2+"}}]},
            {"role": "tool", "function": "calculator", "tool_call_id": "c2", "content": "",
             "error": {"type": "parsing", "message": "Incomplete expression."}},
            {"role": "assistant", "content": "The answer is 4."}],
        scores={"accuracy": {"value": "C", "answer": "4", "explanation": "Correct calculation."}}),
        EvalSample(id="addition", epoch=2, input="Retry this calculation.", target="4",
                   error={"message": "Model unavailable", "traceback": "synthetic error", "traceback_ansi": "synthetic error"})])
    write_eval_log(log, path)
    return log


class ImportTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)

    def parity(self, *paths):
        direct = load_conversations(*paths)
        self.assertEqual(direct, open_files(list(paths)))
        self.assertEqual(direct, open_uploaded([(p.name, p.read_bytes()) for p in paths]))
        return direct

    def test_parquet_and_mixed_files_use_same_mapping_and_identity(self):
        parquet, text = self.root / "train.parquet", self.root / "test.jsonl"
        pq.write_table(pa.Table.from_pylist([{"id": "p", "instruction": "Add these", "input": "1 2", "output": "3"}]), parquet)
        text.write_text(json.dumps({"id": "s", "conversations": [{"from": "human", "value": "Hello"}, {"from": "gpt", "value": "Hi"}]}))
        records, _ = self.parity(parquet, text)
        self.assertEqual(len(records), 2)
        self.assertEqual([r["summary"]["split"] for r in records.values()], ["train", "test"])
        self.assertEqual(next(iter(records.values()))["trajectory"]["messages"][0]["content"], "Add these\n\n1 2")

    def test_json_schemas_and_single_objects(self):
        for row in [{"conversations": [{"from": "human", "value": "Question"}]},
                    {"messages": json.dumps([{"role": "user", "content": "Question"}])},
                    {"instruction": "Question", "output": "Answer"}]:
            for data in [row, [row], {"data": [row]}]:
                path = self.root / "records.json"
                path.write_text(json.dumps(data))
                records, _ = self.parity(path)
                self.assertEqual(next(iter(records.values()))["trajectory"]["messages"][0]["content"], "Question")

    def test_mixed_imports_preserve_declared_review_choices(self):
        declared, other = self.root / "declared.json", self.root / "other.parquet"
        evaluation = self.root / "run.eval"
        evaluation_fixture(evaluation)
        pq.write_table(pa.Table.from_pylist([{"prompt": "Other question", "response": "Answer", "label": "other"}]), other)
        for wrapper in ["records", "data"]:
            declared.write_text(json.dumps({"review_labels": ["useful", "needs followup"], wrapper: [
                {"label": "source category", "messages": [{"role": "user", "content": "Review this question"}]}]}))
            for extra in [other, evaluation]:
                for paths in [(declared, extra), (extra, declared)]:
                    with self.subTest(wrapper=wrapper, extra=extra.suffix, order=[p.name for p in paths]):
                        _, meta = self.parity(*paths)
                        expected = ["useful", "needs followup", *(["other"] if extra == other else []), "uncertain"]
                        self.assertEqual(meta["review_labels"], expected)
            # The Hub's --limit path returns while still inside this wrapper.
            _, choices, _ = table_records([("train", declared.name, declared)], limit=1)
            self.assertEqual(choices, ["useful", "needs followup", "uncertain"])

    def test_invalid_wrapper_review_labels_are_rejected_in_table_imports(self):
        declared, other = self.root / "declared.json", self.root / "other.parquet"
        pq.write_table(pa.Table.from_pylist([{"prompt": "Question"}]), other)
        for labels in [[], "manual", [""], [" "], [1], ["duplicate", "duplicate"], ["manual", {}]]:
            declared.write_text(json.dumps({"review_labels": labels, "records": [{"prompt": "Review me"}]}))
            with self.subTest(labels=labels), self.assertRaisesRegex(ValueError, "review_labels"):
                self.parity(declared, other)

    def test_inspect_formats_keep_epochs_scores_errors_and_tools(self):
        for suffix in ["eval", "json"]:
            path = self.root / f"run.{suffix}"
            evaluation_fixture(path, status="error")
            records, _ = self.parity(path)
            self.assertEqual(records, open_files([path], split="all")[0])
            self.assertEqual(len(records), 2)
            first, failed = records.values()
            self.assertNotEqual(first["summary"]["id"], failed["summary"]["id"])
            self.assertEqual(first["summary"]["source_id"], failed["summary"]["source_id"])
            # The epochs of one sample are repeats of one case, named by the task and the sample ID.
            self.assertEqual(first["summary"]["case"], "Calculation check/addition")
            self.assertEqual(failed["summary"]["case"], first["summary"]["case"])
            self.assertTrue(first["summary"]["evaluation"])
            self.assertEqual(first["summary"]["split"], "all")
            self.assertIsNone(first["summary"]["label"])
            self.assertEqual(first["summary"]["tool_call_count"], 2)
            messages = first["trajectory"]["messages"]
            self.assertIn("#### Reasoning", messages[1]["content"])
            self.assertEqual(messages[1]["tool_calls"][0]["function"]["name"], "calculator")
            self.assertEqual(messages[2]["name"], "calculator")
            self.assertNotIn("is_error", messages[2])
            # A failed tool call shows its error, as Inspect's own viewer does.
            self.assertEqual((messages[4]["content"], messages[4]["is_error"]), ("Error: Incomplete expression.", True))
            self.assertEqual(first["trajectory"]["inspect"]["sample"]["scores"]["accuracy"]["value"], "C")
            self.assertEqual(failed["trajectory"]["inspect"]["sample"]["error"]["message"], "Model unavailable")
            self.assertEqual(len(filter_records(records, {"q": ["tool:calculator 2+2"]})), 1)
            self.assertFalse(filter_records(records, {"q": ["Correct calculation"]}))

    def test_inspect_case_keeps_task_and_sample_apart(self):
        from loupe_core.formats.inspect_logs import inspect_rows
        cases = []
        for number, (task, sample) in enumerate([("a/b", "c"), ("a", "b/c"), ("a\\", "/c"), ("a\\/", "c")]):
            path = self.root / f"case{number}.json"
            write_eval_log(EvalLog(status="success", eval=EvalSpec(created="2026-11-17T00:00:00Z", task=task,
                model="mock/model", dataset={}, config={}), samples=[EvalSample(id=sample, epoch=1, input="Go", target="")]), path)
            cases.append(next(inspect_rows(path))["case_id"])
        # A slash in the task is escaped, so a task and a sample ID with slashes in either cannot name one case.
        self.assertEqual(cases[1], "a/b/c")
        self.assertEqual(len(set(cases)), len(cases))

    def test_case_id_names_the_case_a_record_repeats(self):
        path = self.root / "repeats.jsonl"
        values = ["task-a", "task-a", 7, "7", 2.5, "", None, True, ["list"]]
        path.write_text("\n".join(json.dumps({"id": f"r{index}", "case_id": value, "messages": [{"role": "user", "content": "Go"}]})
                                  for index, value in enumerate(values)))
        records, _ = self.parity(path)
        # Text names a case as written, an integer by its digits, and a fraction as JavaScript prints it, so 7 and "7" share one.
        # Blank text, null, booleans, and lists name no case, and such a record is its own group.
        self.assertEqual([record["summary"].get("case") for record in records.values()],
                         ["task-a", "task-a", "7", "7", "2.5", None, None, None, None])
        # An integer keeps its exact digits, even past JavaScript's safe range, so close large IDs stay apart.
        large = [9007199254740993, 9007199254740992, "9007199254740993", 10 ** 400]
        path.write_text("\n".join(json.dumps({"id": f"big{index}", "case_id": value, "messages": [{"role": "user", "content": "Go"}]})
                                  for index, value in enumerate(large)))
        self.assertEqual([record["summary"].get("case") for record in self.parity(path)[0].values()],
                         ["9007199254740993", "9007199254740992", "9007199254740993", str(10 ** 400)])
        path.write_text(json.dumps({"id": "lone", "messages": [{"role": "user", "content": "Go"}]}))
        self.assertNotIn("case", next(iter(self.parity(path)[0].values()))["summary"])

    def test_inspect_events_become_nested_timed_steps(self):
        from loupe_core.formats.inspect_logs import inspect_spans
        time = lambda second: f"2026-01-01T00:00:{second:02d}.000000+00:00"
        events = [
            {"event": "span_begin", "id": "solvers", "name": "solvers", "type": "solvers", "timestamp": time(0)},
            {"event": "span_begin", "id": "agent", "parent_id": "solvers", "name": "worker", "type": "agent", "timestamp": time(1)},
            {"event": "model", "uuid": "m1", "span_id": "agent", "model": "mock/model", "timestamp": time(1), "completed": time(3),
             "output": {"usage": {"total_tokens": 120}, "choices": [{"message": {"id": "msg-2"}}]}},
            # Inspect can list a tool's span before the tool call that opened it.
            {"event": "span_begin", "id": "tool-span", "parent_id": "agent", "name": "bash", "type": "tool", "timestamp": time(4)},
            {"event": "model", "uuid": "m2", "span_id": "tool-span", "model": "helper/model", "timestamp": time(5), "error": "Rate limited"},
            {"event": "span_end", "id": "tool-span", "timestamp": time(6)},
            {"event": "tool", "uuid": "t1", "span_id": "agent", "function": "bash", "id": "call-1", "call_message_id": "msg-2",
             "timestamp": time(3), "completed": time(7)},
            {"event": "tool", "uuid": "t2", "span_id": "agent", "function": "submit", "id": "call-2", "timestamp": time(8),
             "completed": time(9), "error": {"type": "timeout", "message": "Timed out"}},
            {"event": "state", "span_id": "agent", "timestamp": time(9)},
            {"event": "span_end", "id": "solvers", "timestamp": time(10)},
        ]
        spans = {span["id"]: span for span in inspect_spans(events)}
        self.assertEqual(list(spans), ["solvers", "agent", "m1", "tool-span", "m2", "t2"])
        self.assertEqual(spans["agent"], {"id": "agent", "parent": "solvers", "name": "worker", "kind": "agent", "start": time(1)})
        self.assertEqual((spans["m1"]["tokens"], spans["m1"]["message_id"], spans["m1"]["end"]), (120, "msg-2", time(3)))
        # The tool call and its span are one step, with the work inside the tool nested under it.
        self.assertEqual(spans["tool-span"], {"id": "tool-span", "parent": "agent", "name": "bash", "kind": "tool",
                                              "start": time(3), "end": time(7), "message_id": "msg-2", "tool_call_id": "call-1"})
        self.assertEqual((spans["m2"]["parent"], spans["m2"]["error"]), ("tool-span", "Rate limited"))
        self.assertEqual((spans["t2"]["kind"], spans["t2"]["error"], spans["t2"]["tool_call_id"]), ("tool", "Timed out", "call-2"))

    def test_inspect_samples_without_events_have_no_steps(self):
        path = self.root / "run.eval"
        evaluation_fixture(path)
        records, _ = self.parity(path)
        self.assertTrue(all("spans" not in record["trajectory"] for record in records.values()))

    def test_invalid_inspect_and_empty_logs_fail_with_context(self):
        path = self.root / "broken.eval"
        path.write_bytes(b"broken")
        with self.assertRaisesRegex(ValueError, "Cannot read Inspect log broken.eval"):
            self.parity(path)
        log = evaluation_fixture(path)
        log.samples = []
        write_eval_log(log, path)
        with self.assertRaisesRegex(ValueError, "no recorded samples"):
            self.parity(path)

    def test_preference_pairs_preserve_both_branches_and_source(self):
        row = {"id": "pair", "prompt": "Capital of France?", "chosen": "Paris", "rejected": "London"}
        path = self.root / "train.jsonl"
        path.write_text(json.dumps(row))
        records, meta = self.parity(path)
        record = next(iter(records.values()))
        item, summary = record["trajectory"], record["summary"]
        self.assertEqual(item["chosen"], "Paris")
        self.assertEqual(item["rejected"], "London")
        self.assertEqual(item["messages"][0], {"role": "user", "content": row["prompt"]})
        self.assertEqual({m["content"] for m in item["messages"][1:]}, {"Paris", "London"})
        preferred_index = 1 if summary["label"] == "Response A" else 2
        self.assertEqual(item["messages"][preferred_index]["content"], "Paris")
        self.assertEqual(meta["review_labels"], [*CHOICES, "uncertain"])
        self.assertEqual(len(filter_records(records, {"q": ["London"]})), 1)
        # Hugging Face rows go through the same candidate normalization.
        self.assertEqual(hf_conversation(row), item)
        import hashlib
        from loupe_core.datasets.locations import digest_files
        old_revision = digest_files([path], self.root)[0].removeprefix("sha256:")
        self.assertNotEqual(meta["revision"], old_revision)
        self.assertNotEqual(meta["revision"], hashlib.sha256(path.read_bytes()).hexdigest())

    def test_preference_shared_prefix_call_ids_and_stable_order(self):
        prompt = [{"role": "user", "content": "Calculate"}]
        def branch(result):
            return [{"role": "assistant", "content": "", "tool_calls": [{"id": "same", "name": "calc", "args": {}}]},
                    {"role": "tool", "tool_call_id": "same", "content": result}]
        explicit = hf_conversation({"prompt": prompt, "chosen": prompt + branch("4"), "rejected": prompt + branch("5")})
        implicit = hf_conversation({"chosen": prompt + branch("4"), "rejected": prompt + branch("5")})
        # Shared assistant calls are part of the shared context for implicit prompts.
        self.assertEqual(explicit["preference"]["prompt_count"], 1)
        self.assertEqual(implicit["preference"]["prompt_count"], 2)
        self.assertEqual(implicit["messages"][1]["tool_calls"][0]["id"], "same")
        self.assertEqual([m["tool_call_id"] for m in implicit["messages"] if m.get("tool_call_id")], ["same", "same"])
        calls = [m["tool_calls"][0]["id"] for m in explicit["messages"] if m.get("tool_calls")]
        outputs = [m["tool_call_id"] for m in explicit["messages"] if m.get("tool_call_id")]
        self.assertEqual(calls, outputs)
        self.assertEqual(len(set(calls)), 2)
        self.assertEqual(explicit, hf_conversation({"prompt": prompt, "chosen": prompt + branch("4"), "rejected": prompt + branch("5")}))
        sides = {hf_conversation({"prompt": str(i), "chosen": "yes", "rejected": "no"})["preference"]["preferred"] for i in range(20)}
        self.assertEqual(sides, {"Response A", "Response B"})

    def test_a_text_candidate_that_parses_as_a_json_list_stays_text(self):
        row = {"prompt": "Return a JSON list of two fruits.", "chosen": '["apple", "pear"]', "rejected": "[1, 2]"}
        item = hf_conversation(row)
        self.assertEqual(item["messages"][0], {"role": "user", "content": row["prompt"]})
        self.assertEqual({m["content"] for m in item["messages"][1:]}, {'["apple", "pear"]', "[1, 2]"})
        # A list of messages saved as a JSON string is still read as messages.
        listed = json.dumps([{"role": "assistant", "content": "Paris"}])
        self.assertEqual(hf_conversation({"prompt": "Capital of France?", "chosen": listed, "rejected": "London"})["chosen"], listed)
        self.assertIn({"role": "assistant", "content": "Paris"},
                      hf_conversation({"prompt": "Capital of France?", "chosen": listed, "rejected": "London"})["messages"])

    def test_malformed_pairs_do_not_silently_show_only_chosen(self):
        value: object
        for value in [None, [], {}, [42]]:
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "Preference"):
                hf_conversation({"prompt": "Question", "chosen": "Yes", "rejected": value})


if __name__ == "__main__":
    unittest.main()
