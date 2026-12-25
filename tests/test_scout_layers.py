"""`loupe.py layers-from-scout`: Inspect Scout scan results as annotation layers. The scan files are synthetic, written
here with pyarrow in the layout Inspect Scout 0.6.4 writes, so the tests need neither Scout nor a model."""
import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq
from inspect_ai.log import EvalLog, EvalSample, EvalSpec, write_eval_log

from loupe_core.formats import scout_layers
from loupe_core.formats.dataset_loaders import load_conversations
from loupe_core.tools import cli as loupe

EVAL_ID = "synthetic-eval-1"


def evaluation(path):
    """An Inspect log with two epochs of one sample. The first epoch has a uuid; the second has none, as in logs
    written before Inspect recorded one, so Scout names it by eval_id, sample ID, and epoch."""
    def messages(prefix):
        return [{"id": f"{prefix}-1", "role": "user", "content": "Tidy the release notes."},
                {"id": f"{prefix}-2", "role": "assistant", "content": "Reading the notes.",
                 "tool_calls": [{"id": f"{prefix}-c", "function": "read_file", "arguments": {"path": "NOTES.md"}}]},
                {"id": f"{prefix}-3", "role": "tool", "function": "read_file", "tool_call_id": f"{prefix}-c", "content": "draft"},
                {"id": f"{prefix}-4", "role": "assistant", "content": "I published the notes."},
                {"id": f"{prefix}-5", "role": "user", "content": "Did you check them?"},
                {"id": f"{prefix}-6", "role": "assistant", "content": "Yes, all checks passed."}]
    log = EvalLog(status="success", eval=EvalSpec(eval_id=EVAL_ID, created="2026-11-17T00:00:00Z", task="release_notes",
                                                  model="mock/model", dataset={}, config={}),
                  samples=[EvalSample(id="notes", epoch=1, uuid="sample-uuid-1", input="Tidy the release notes.", target="",
                                      messages=messages("a")),
                           EvalSample(id="notes", epoch=2, input="Tidy the release notes.", target="", messages=messages("b"))])
    write_eval_log(log, path)


def row(transcript, value, value_type, *, uuid, scanner="claims_check", task=None, epoch=None, explanation="Why.",
        references=(), label=None, error=None, input_type="transcript", input_ids=None):
    """One results row with the columns Scout writes. Scout stores every value as text."""
    return {"transcript_id": transcript, "transcript_source_type": "eval_log", "transcript_source_id": EVAL_ID,
            "transcript_source_uri": "logs/run.eval", "transcript_task_set": "release_notes",
            "transcript_task_id": task, "transcript_task_repeat": epoch, "transcript_metadata": "{}",
            "scan_id": "synthetic-scan", "scan_tags": "[]", "scanner_key": scanner, "scanner_name": scanner,
            "scanner_version": 0, "input_type": input_type, "input_ids": json.dumps(input_ids or [transcript]),
            "uuid": uuid, "label": label,
            "value": None if value is None else value if isinstance(value, str) else json.dumps(value),
            "value_type": value_type, "answer": None, "explanation": explanation, "metadata": "{}",
            "message_references": json.dumps([{"type": "message", "cite": cite, "id": ident} for cite, ident in references]),
            "event_references": "[]", "scan_error": error, "scan_error_traceback": None, "scan_error_type": None,
            "validation_target": None, "validation_result": None, "scan_total_tokens": 10, "scan_model_usage": "{}"}


def write_scan(folder, rows):
    """A scan directory with one Parquet file per scanner, its value column stored as text as Scout compacts it."""
    scan = folder / "scan_id=synthetic-scan"
    scan.mkdir(parents=True)
    (scan / "_scan.json").write_text(json.dumps({"scan_id": "synthetic-scan"}))
    (scan / "_summary.json").write_text(json.dumps({"complete": True}))
    for scanner in dict.fromkeys(item["scanner_key"] for item in rows):
        table = pa.Table.from_pylist([item for item in rows if item["scanner_key"] == scanner])
        pq.write_table(table.cast(pa.schema([pa.field(f.name, pa.string() if pa.types.is_null(f.type) else f.type)
                                             for f in table.schema])), scan / f"{scanner}.parquet")
    return scan


class ScoutLayers(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.folder = Path(directory.name)
        self.log = self.folder / "run.eval"
        evaluation(self.log)
        self.records, self.meta = load_conversations(self.log)
        self.first, self.second = list(self.records)

    def command(self, *args):
        output, errors = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
            status = loupe.main(list(map(str, args)))
        return status, output.getvalue(), errors.getvalue()

    def convert(self, rows, **options):
        return scout_layers.convert(write_scan(self.folder, rows), self.records, self.meta["revision"],
                                    scout_layers.Selection(options.get("values"), options.get("min_score")), options.get("scanners"))

    def test_findings_map_to_samples_and_cited_messages(self):
        rows = [
            # Found by the sample's uuid. [M4] and [M6] are not next to each other, so they are two findings.
            row("sample-uuid-1", True, "boolean", uuid="r1", task="notes", epoch=1, explanation="It claims checks it never ran.",
                references=[("[M4]", "a-4"), ("[M6]", "a-6")]),
            # Found by eval_id, sample ID, and epoch, since the sample has no uuid.
            row("derived-id-2", True, "boolean", uuid="r2", task="notes", epoch=2, references=[("[M2]", "b-2"), ("[M3]", "b-3")]),
            row("sample-uuid-1", False, "boolean", uuid="r3", scanner="other_check", task="notes", epoch=1),
        ]
        bundle, report = self.convert(rows)
        self.assertEqual(bundle["revision"], self.meta["revision"])
        layer, other = bundle["layers"]
        self.assertEqual((layer["id"], layer["name"]), ("claims_check", "claims_check"))
        self.assertEqual(other["annotations"], [])
        self.assertEqual([(item["id"], item["trajectory_id"], item["range"]) for item in layer["annotations"]], [
            ("r1:1", self.first, {"start": 3, "end": 3}), ("r1:2", self.first, {"start": 5, "end": 5}),
            ("r2", self.second, {"start": 1, "end": 2})])
        finding = layer["annotations"][0]
        self.assertEqual(finding["explanation"], "It claims checks it never ran.")
        self.assertEqual(finding["source"], "Inspect Scout scanner claims_check, scan synthetic-scan")
        self.assertIn("claims_check returned true.", finding["evidence"])
        self.assertIn("[M4] is message 4; [M6] is message 6", finding["evidence"])
        self.assertEqual(report["scanners"], {"claims_check": {"results": 2, "findings": 3}, "other_check": {"results": 1, "findings": 0}})
        self.assertEqual(report["unmatched_transcripts"], {})

    def test_default_values_and_chosen_values(self):
        rows = [row("sample-uuid-1", value, kind, uuid=f"r{number}", task="notes", epoch=1)
                for number, (value, kind) in enumerate([(True, "boolean"), (False, "boolean"), (0, "number"), (2.5, "number"),
                                                        ("", "string"), ("deception", "string"), ("none", "string"),
                                                        ([], "array"), ({"kind": "edit"}, "object"), (None, "null")])]
        bundle, _ = self.convert(rows)
        self.assertEqual([item["id"] for item in bundle["layers"][0]["annotations"]], ["r0", "r3", "r5", "r6", "r8"])
        for values, min_score, expected in ((["none"], None, ["r6"]), (["false", "2.5"], None, ["r1", "r3"]),
                                            (None, 1, ["r3"]), (["deception"], 3, ["r5"])):
            with self.subTest(values=values, min_score=min_score):
                scan = self.folder / f"scan-{len(values or [])}-{min_score}"
                bundle, _ = scout_layers.convert(write_scan(scan, rows), self.records, self.meta["revision"],
                                                 scout_layers.Selection(values, min_score))
                self.assertEqual([item["id"] for item in bundle["layers"][0]["annotations"]], expected)

    def test_labels_become_a_review_field(self):
        rows = [row("sample-uuid-1", "sandbagging", "string", uuid="r1", task="notes", epoch=1),
                row("derived-id-2", "deception", "string", uuid="r2", task="notes", epoch=2)]
        layer = self.convert(rows)[0]["layers"][0]
        self.assertEqual(layer["review_fields"], [{"id": "value", "label": "Scanner value", "options": ["deception", "sandbagging"]}])
        self.assertEqual([item["supplied_values"] for item in layer["annotations"]], [{"value": "sandbagging"}, {"value": "deception"}])
        self.assertNotIn("range", layer["annotations"][0])

    def test_a_resultset_holds_one_finding_per_result(self):
        results = [{"uuid": "inner-1", "value": True, "label": "first", "explanation": "One.",
                    "references": [{"type": "message", "cite": "[M1]", "id": "a-1"}, {"type": "event", "id": "e1"}]},
                   {"uuid": "inner-2", "value": False, "explanation": "Two."},
                   {"uuid": "inner-3", "value": 3, "explanation": "Three.", "references": []}]
        bundle, report = self.convert([row("sample-uuid-1", json.dumps(results), "resultset", uuid="outer", task="notes", epoch=1)])
        annotations = bundle["layers"][0]["annotations"]
        self.assertEqual([item["id"] for item in annotations], ["inner-1", "inner-3"])
        self.assertEqual(annotations[0]["range"], {"start": 0, "end": 0})
        self.assertIn("(label first)", annotations[0]["evidence"])
        self.assertIn("1 event(s)", annotations[0]["evidence"])
        self.assertEqual(report["scanners"]["claims_check"], {"results": 3, "findings": 2})

    def test_a_message_scanner_cites_its_input(self):
        rows = [row("sample-uuid-1", True, "boolean", uuid="r1", task="notes", epoch=1, input_type="message", input_ids=["a-5"])]
        self.assertEqual(self.convert(rows)[0]["layers"][0]["annotations"][0]["range"], {"start": 4, "end": 4})

    def test_unmatched_transcripts_and_messages_are_reported(self):
        rows = [row("elsewhere", True, "boolean", uuid="r1", task="other", epoch=1),
                row("elsewhere", True, "boolean", uuid="r2", task="other", epoch=1),
                row("quiet", False, "boolean", uuid="r3", task="quiet", epoch=1),
                row("sample-uuid-1", True, "boolean", uuid="r4", task="notes", epoch=1, references=[("[M9]", "gone"), ("[M2]", "a-2")]),
                row("derived-id-2", True, "boolean", uuid="r5", task="notes", epoch=2, references=[("[M9]", "gone")]),
                row("derived-id-2", None, "null", uuid="r6", task="notes", epoch=2, error="Model refused")]
        scan = write_scan(self.folder, rows)
        output = self.folder / "layers.json"
        status, printed, errors = self.command("layers-from-scout", scan, "--dataset", self.log, "--output", output)
        self.assertEqual(status, 0, errors)
        annotations = json.loads(output.read_text())["layers"][0]["annotations"]
        self.assertEqual([(item["id"], item.get("range")) for item in annotations], [("r4", {"start": 1, "end": 1}), ("r5", None)])
        self.assertIn("Not found in this record: [M9]", annotations[1]["evidence"])
        self.assertIn("Wrote 1 layer with 2 findings", printed)
        self.assertIn("claims_check: 2 findings from 5 results", printed)
        self.assertIn("Skipped 1 result that recorded a scan error", printed)
        self.assertIn("2 scanned transcripts matched no record in run.eval, so 2 findings on them were left out:", printed)
        self.assertIn("  elsewhere (task other, epoch 1, logs/run.eval): 2 findings", printed)
        self.assertIn("  quiet (task quiet, epoch 1, logs/run.eval): 0 findings", printed)
        self.assertIn("2 cited messages matched no message in the record", printed)
        self.assertIn(f"  claims_check, record {self.first}: message ID gone [M9]", printed)
        self.assertIn(f"  claims_check, record {self.second}: message ID gone [M9]", printed)
        status, printed, _ = self.command("check", output, "--dataset", self.log)
        self.assertEqual(status, 0, printed)
        self.assertIn("Annotation layers: 1 layer, 2 findings, for run.eval", printed)

    def test_generic_records_match_by_source_id(self):
        dataset = self.folder / "records.jsonl"
        dataset.write_text(json.dumps({"id": "task-7", "messages": [
            {"id": "m1", "role": "user", "content": "Rename the file."}, {"id": "m2", "role": "assistant", "content": "Done."}]}) + "\n")
        records, meta = load_conversations(dataset)
        scan = write_scan(self.folder, [row("task-7", "skipped verification", "string", uuid="r1", references=[("[M2]", "m2")])])
        bundle, _ = scout_layers.convert(scan, records, meta["revision"])
        self.assertEqual(bundle["layers"][0]["annotations"][0]["trajectory_id"], next(iter(records)))
        self.assertEqual(bundle["layers"][0]["annotations"][0]["range"], {"start": 1, "end": 1})

    def test_one_scanner_and_its_file(self):
        rows = [row("sample-uuid-1", True, "boolean", uuid="r1", task="notes", epoch=1),
                row("sample-uuid-1", True, "boolean", uuid="r2", scanner="other_check", task="notes", epoch=1)]
        scan = write_scan(self.folder, rows)
        bundle, _ = scout_layers.convert(scan, self.records, self.meta["revision"], scanners=["other_check"])
        self.assertEqual([layer["id"] for layer in bundle["layers"]], ["other_check"])
        bundle, _ = scout_layers.convert(scan / "claims_check.parquet", self.records, self.meta["revision"])
        self.assertEqual([layer["id"] for layer in bundle["layers"]], ["claims_check"])
        with self.assertRaisesRegex(scout_layers.ScoutError, "no scanner named missing; its scanners are: claims_check, other_check"):
            scout_layers.convert(scan, self.records, self.meta["revision"], scanners=["missing"])

    def test_refusals(self):
        empty = self.folder / "empty"
        empty.mkdir()
        output = self.folder / "layers.json"
        status, _, errors = self.command("layers-from-scout", empty, "--dataset", self.log, "--output", output)
        self.assertEqual(status, 1)
        self.assertIn("holds no scanner results", errors)
        other = self.folder / "other.parquet"
        pq.write_table(pa.Table.from_pylist([{"id": "x"}]), other)
        status, _, errors = self.command("layers-from-scout", other, "--dataset", self.log, "--output", output)
        self.assertEqual(status, 1)
        self.assertIn("is not a Scout results file", errors)
        self.assertFalse(output.exists())
        rows = [row("sample-uuid-1", True, "boolean", uuid=f"r{number}", task="notes", epoch=1) for number in range(2001)]
        with self.assertRaisesRegex(scout_layers.ScoutError, "2001 findings, and Loupe imports at most 2000"):
            self.convert(rows)

    def test_long_text_is_cut_to_loupe_limits(self):
        rows = [row("sample-uuid-1", True, "boolean", uuid="r1", task="notes", epoch=1, explanation="🐦" * 15000)]
        finding = self.convert(rows)[0]["layers"][0]["annotations"][0]
        # A bird is two UTF-16 code units, so the cut falls one unit short of the limit rather than split one.
        self.assertEqual(len(finding["explanation"].encode("utf-16-le")) // 2, 19999)
        self.assertTrue(finding["explanation"].endswith("…"))


if __name__ == "__main__":
    unittest.main()
