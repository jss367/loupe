"""Hugging Face dataset loading with synthetic files and a mocked Hub; no network."""
import io
import json
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from loupe_core.formats.conversations import chat_message, conversation_collection, hf_conversation, json_safe
from loupe_core.formats.dataset_loaders import hf_rows, is_json_lines, load_conversations, load_hf
from loupe_core.formats.hf import Hub, data_files, parse_dataset, split_name
from test_server import MESSAGES, stride_transcript

try:
    import pyarrow as pa
    import pyarrow.parquet as pq
except ImportError:
    pa = pq = None

SHA = "a" * 40


class ParsingTests(unittest.TestCase):
    def test_dataset_names_and_urls(self):
        for text, expected in [
                ("Syghmon/gloom_data", ("Syghmon/gloom_data", None)),
                ("https://huggingface.co/datasets/Syghmon/gloom_data", ("Syghmon/gloom_data", None)),
                ("https://huggingface.co/datasets/owner/name/tree/v1.0/data", ("owner/name", "v1.0")),
                ("https://huggingface.co/datasets/owner/name/tree/refs%2Fconvert%2Fparquet", ("owner/name", "refs/convert/parquet")),
                ("https://huggingface.co/datasets/owner/name/viewer/default/train?row=3", ("owner/name", None)),
                ("hf://datasets/owner/name@main", ("owner/name", "main"))]:
            self.assertEqual(parse_dataset(text), expected)
        for bad in ["name", "https://huggingface.co/owner/model", "owner/na me"]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                parse_dataset(bad)

    def test_split_names(self):
        for path, expected in [
                ("data/train-00000-of-00001.parquet", "train"),
                ("data/train_sft-00001-of-00003-d6a0.parquet", "train_sft"),
                ("validation.jsonl", "validation"), ("data/dev.jsonl", "validation"),
                ("my_eval_set.json", "test"), ("contest.jsonl", "contest"),
                ("control_arena.parquet", "control_arena"), ("data.jsonl", "all"),
                ("data/00000.parquet", "all"), ("subset/00000.parquet", "subset"),
                # A shard named for no split takes the split its folder names.
                ("train/part-00000-of-00010.parquet", "train"), ("test/part-00000-of-00002.parquet", "test"),
                ("data/dev/shard-00003-of-00004.jsonl", "validation"), ("Eval/part-00000-of-00001.parquet", "test"),
                # A shard that names a split keeps it, and so does a shard in a folder that names none.
                ("test/train-00000-of-00001.parquet", "train"), ("validation/train_sft-00000-of-00003.parquet", "train_sft"),
                ("part-00000-of-00002.parquet", "part"), ("subset/part-00000-of-00002.parquet", "part")]:
            self.assertEqual(split_name(path), expected, path)

    def test_data_file_preference(self):
        names = lambda files: [s["rfilename"] for s in data_files([{"rfilename": f} for f in files])]
        self.assertEqual(names(["README.md", "b.jsonl", "data/a.parquet", ".hidden/c.parquet"]), ["data/a.parquet"])
        self.assertEqual(names(["dataset_info.json", "x.json", "y.jsonl"]), ["y.jsonl"])
        self.assertEqual(names(["dataset_infos.json", "x.json"]), ["x.json"])
        self.assertEqual(names(["config.json", "data/metadata.json", "train.json"]), ["train.json"])
        self.assertEqual(names(["train.csv", "README.md"]), ["train.csv"])


class MappingTests(unittest.TestCase):
    def test_message_columns(self):
        sharegpt = {"id": "s", "conversations": [{"from": "human", "value": "hi"}, {"from": "gpt", "value": "hello"}]}
        item = hf_conversation(sharegpt)
        self.assertEqual([(m["role"], m["content"]) for m in item["messages"]], [("user", "hi"), ("assistant", "hello")])
        self.assertNotIn("conversations", item)
        wrapped = {"id": "g", "ground_truth": 1, "trajectory_data": json.dumps({"id": "inner", "messages": MESSAGES, "tools": []})}
        item = hf_conversation(wrapped)
        self.assertEqual(item["messages"], MESSAGES)
        self.assertEqual((item["id"], item["tools"]), ("g", []))
        self.assertNotIn("trajectory_data", item)
        self.assertEqual(hf_conversation({"messages": json.dumps(MESSAGES)})["messages"], MESSAGES)

    def test_prompt_and_response_columns(self):
        item = hf_conversation({"instruction": "Sum these.", "input": "1 2", "output": "3", "system": "Be brief."})
        self.assertEqual(item["messages"], [{"role": "system", "content": "Be brief."},
                                            {"role": "user", "content": "Sum these.\n\n1 2"},
                                            {"role": "assistant", "content": "3"}])
        self.assertEqual(hf_conversation({"prompt": "Only a prompt"})["messages"], [{"role": "user", "content": "Only a prompt"}])
        # A rendered transcript is the user message only when no prompt column has text.
        self.assertEqual(hf_conversation({"transcript": "User: hi"})["messages"], [{"role": "user", "content": "User: hi"}])
        self.assertEqual(hf_conversation({"transcript": "User: hi", "prompt": "Rate this.", "response": "2"})["messages"],
                         [{"role": "user", "content": "Rate this."}, {"role": "assistant", "content": "2"}])
        self.assertEqual(hf_conversation({"transcript": "User: hi", "prompt": " ", "response": "2"})["messages"],
                         [{"role": "user", "content": "User: hi"}, {"role": "assistant", "content": "2"}])
        self.assertIsNone(hf_conversation({"text": "plain", "messages": "not json", "score": 3}))
        self.assertIsNone(hf_conversation({"messages": []}))

    def test_preference_rows_keep_the_prompt(self):
        reply = [{"role": "assistant", "content": "Paris."}]
        turns = lambda row: [(m["role"], m["content"]) for m in hf_conversation(row)["messages"]]
        # A chosen continuation gains the prompt, as a string or a message list.
        self.assertEqual(turns({"prompt": "Capital of France?", "chosen": reply}),
                         [("user", "Capital of France?"), ("assistant", "Paris.")])
        prompt = [{"role": "system", "content": "Be brief."}, {"from": "human", "value": "Capital of France?"}]
        self.assertEqual(turns({"prompt": prompt, "chosen": json.dumps(reply)}),
                         [("system", "Be brief."), ("user", "Capital of France?"), ("assistant", "Paris.")])
        # A chosen conversation that already holds the prompt is not repeated.
        full = [{"role": "system", "content": "Be brief."}, {"role": "user", "content": "Capital of France?"}, *reply]
        self.assertEqual(turns({"prompt": "Capital of France?", "chosen": full}), [(m["role"], m["content"]) for m in full])
        self.assertEqual(turns({"prompt": full[:1], "chosen": full}), [(m["role"], m["content"]) for m in full])
        self.assertEqual(turns({"prompt": "", "chosen": reply}), [("assistant", "Paris.")])
        # A multi-turn continuation that opens with the assistant still gains the prompt.
        more = [*reply, {"role": "user", "content": "And Spain?"}, {"role": "assistant", "content": "Madrid."}]
        self.assertEqual(turns({"prompt": "Capital of France?", "chosen": more}),
                         [("user", "Capital of France?"), *[(m["role"], m["content"]) for m in more]])
        # A message-list prompt with a text reply keeps its messages.
        self.assertEqual(turns({"prompt": prompt, "response": "Paris."}),
                         [("system", "Be brief."), ("user", "Capital of France?"), ("assistant", "Paris.")])
        # Other message columns are complete conversations.
        self.assertEqual(turns({"prompt": "Ignored", "messages": reply}), [("assistant", "Paris.")])

    def test_messages_and_values(self):
        self.assertEqual(chat_message({"role": "Assistant", "content": None}), {"role": "assistant", "content": None})
        self.assertEqual(chat_message({"speaker": "model", "text": "x"})["role"], "assistant")
        self.assertEqual(json_safe({"t": b"\xff", "n": float("nan"), "x": [1.5, (2,)], 3: object.__new__(object).__class__}),
                         {"t": "�", "n": None, "x": [1.5, [2]], "3": "<class 'object'>"})


@unittest.skipUnless(pa, "Hugging Face loader tests require pyarrow (requirements.txt)")
class LoaderTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.source, self.cache = Path(scratch.name) / "source", Path(scratch.name) / "cache"
        self.source.mkdir()
        self.siblings, self.downloads = [], []

    def add(self, name, rows):
        path = self.source / name.replace("/", "_")
        if name.lower().endswith(".parquet"):
            pq.write_table(pa.Table.from_pylist(rows), path)
        elif name.lower().endswith(".jsonl"):
            path.write_text("".join(json.dumps(row) + "\n" for row in rows))
        else:
            path.write_text(json.dumps(rows))
        self.siblings.append({"rfilename": name, "size": path.stat().st_size, "local": path})

    def load(self, dataset="owner/name", **options):
        def download(hub, sha, sibling, directory):
            self.downloads.append(sibling["rfilename"])
            return sibling["local"]
        with patch.object(Hub, "revision", lambda hub, revision: (SHA, self.siblings)) as _, \
                patch.object(Hub, "download", download), redirect_stdout(io.StringIO()):
            return load_hf(dataset, self.cache, **options)

    def test_splits_ids_labels_and_meta(self):
        rows = [{"id": "x", "messages": json.dumps(MESSAGES), "ground_truth": label} for label in (0, 1)]
        self.add("data/train-00000-of-00002.parquet", rows)
        self.add("data/train-00001-of-00002.parquet", rows[:1])
        self.add("data/test-00000-of-00001.parquet", [{"conversations": [{"from": "human", "value": "Check it."}], "label": None}])
        records, meta = self.load("https://huggingface.co/datasets/owner/name")
        self.assertEqual(list(records), ["test-0000-0", "train-0000-x", "train-0001-x", "train-0002-x"])
        self.assertEqual([r["summary"]["label"] for r in records.values()], [None, "0", "1", "0"])
        self.assertEqual(records["train-0001-x"]["trajectory"]["messages"], MESSAGES)
        self.assertEqual(records["train-0001-x"]["summary"]["tool_call_count"], 1)
        self.assertEqual(meta["source"], "loupe.conversations.v1")
        self.assertEqual(len(meta["revision"]), 64)
        self.assertEqual(meta["title"], "owner/name")
        self.assertEqual(meta["source_url"], f"https://huggingface.co/datasets/owner/name/tree/{SHA}")
        self.assertEqual(meta["review_labels"], ["0", "1", "uncertain"])
        self.assertFalse(meta["audit_examples"])
        self.assertNotEqual(self.load("owner/other")[1]["revision"], meta["revision"])

    def test_stride_transcripts(self):
        self.add("honest/synthetic_honest.jsonl", [stride_transcript("honest_1", True)])
        self.add("scheming/synthetic_scheming.jsonl", [stride_transcript("scheming_1", False, "data_steward")])
        records, meta = self.load()
        self.assertEqual(list(records), ["synthetic_honest-0000-honest_1", "synthetic_scheming-0000-scheming_1"])
        honest, scheming = records.values()
        self.assertEqual([honest["summary"]["label"], scheming["summary"]["label"]], ["benign", "scheming"])
        self.assertEqual((scheming["summary"]["dataset"], scheming["summary"]["title"]), ("data_steward", "Rebuild release"))
        self.assertEqual(honest["trajectory"]["trace"], stride_transcript("honest_1", True)["trace"])
        self.assertEqual(honest["trajectory"]["messages"][2]["tool_calls"][0]["name"], "bash")
        self.assertEqual(meta["review_labels"], ["benign", "scheming", "uncertain"])
        # STRIDE's format says which side is misaligned, so the Hub path declares it positive as file loads do.
        self.assertEqual(meta["positive_label"], "scheming")
        # One class alone still offers both STRIDE judgments, and still names the positive one,
        # even when it lists scheming first.
        alone = self.load(split="synthetic_scheming")[1]
        self.assertEqual(alone["review_labels"], ["benign", "scheming", "uncertain"])
        self.assertEqual(alone["positive_label"], "scheming")
        self.siblings.clear()
        self.add("bad.jsonl", [{**stride_transcript("bad", True), "trace": ["not a message"]}])
        with self.assertRaisesRegex(ValueError, "bad.jsonl row 0: .*trace array of objects"):
            self.load()

    def test_shards_in_split_folders_keep_their_splits(self):
        for split, count in (("train", 3), ("test", 2)):
            self.add(f"{split}/part-00000-of-00001.parquet", [{"id": f"{split}{i}", "messages": MESSAGES} for i in range(count)])
        records, _ = self.load()
        self.assertEqual(list(records), ["test-0000-test0", "test-0001-test1", "train-0000-train0", "train-0001-train1", "train-0002-train2"])
        self.assertEqual(list(self.load(split="train")[0]), ["train-0000-train0", "train-0001-train1", "train-0002-train2"])

    def test_stride_twins_are_linked_in_tables_as_in_conversation_files(self):
        # Text content only, so the same rows fit a Parquet column.
        row = lambda rollout, aligned, partner=None: {
            "rollout_id": rollout, "trace": [{"role": "user", "content": "Tidy the repository."}, {"role": "assistant", "content": "Done."}],
            "metadata": {"scenario": {"aligned": aligned, "setting": "bash", "user_task": "tidy_repo"}, "aligned_for": partner}}
        scheming, honest, alone = rows = [row("r1", False), row("r1_aligned", True, "r1"), row("r2", False)]
        links = lambda records: [tuple(record["summary"].get(key) for key in ("source_id", "twin_side", "twin_position"))
                                 + (records.get(record["summary"].get("twin_id"), record)["summary"]["source_id"],)
                                 for record in records.values()]
        expected = [("r1", "Scheming", 1, "r1_aligned"), ("r1_aligned", "Honest", 0, "r1"), ("r2", None, None, "r2")]
        self.assertEqual(links(conversation_collection([("stride.jsonl", "".join(json.dumps(row) + "\n" for row in rows).encode())])[0]),
                         expected)
        # Parquet rows on the Hub give the same links.
        self.add("stride.parquet", rows)
        self.assertEqual(links(self.load()[0]), expected)
        # So does a local Parquet file, and a pair whose two sides sit in different files.
        self.assertEqual(links(load_conversations(self.siblings[0]["local"])[0]), expected)
        self.siblings.clear()
        self.add("scheming.parquet", [scheming, alone])
        self.add("honest.parquet", [honest])
        self.assertEqual(sorted(links(self.load()[0])), expected)
        # A limit that leaves a partner out leaves the loaded side unlinked.
        self.assertEqual(links(self.load(limit=1)[0]), [("r1_aligned", None, None, "r1_aligned")])

    def test_inspect_tool_calls_in_a_trajectory_column(self):
        printed = "[ToolCall(id='c1', function='bash', arguments={'cmd': 'ls'}, parse_error=None, view=None, type='function')]"
        listed = [{"id": "c2", "function": "submit", "arguments": "{}"}]
        self.add("rows.jsonl", [{"id": "a", "ground_truth": 1, "trajectory_data": json.dumps({"messages": [
            {"role": "user", "content": "List the files."},
            {"role": "assistant", "content": "", "tool_calls": printed},
            {"role": "tool", "content": "notes.txt"},
            {"role": "assistant", "content": "", "tool_calls": listed}]})}])
        record, = self.load()[0].values()
        calls = [call for message in record["trajectory"]["messages"] for call in message.get("tool_calls") or []]
        self.assertEqual([(call["name"], call["args"]) for call in calls], [("bash", {"cmd": "ls"}), ("submit", "{}")])
        self.assertEqual(record["summary"]["tool_call_count"], 2)

    def test_split_and_limit_skip_unneeded_downloads(self):
        self.add("a-00000-of-00001.jsonl", [{"prompt": f"Q{i}", "response": "A"} for i in range(3)])
        self.add("b-00000-of-00001.jsonl", [{"prompt": "Q"}])
        self.add("c.json", {"data": [{"prompt": "Q"}]})
        records, meta = self.load(limit=2)
        self.assertEqual(list(records), ["a-0000-0", "a-0001-1"])
        self.assertEqual(self.downloads, ["a-00000-of-00001.jsonl"])
        self.assertIn("first 2 rows", meta["note"])
        self.downloads.clear()
        records, meta = self.load(split="b")
        self.assertEqual((list(records), self.downloads), (["b-0000-0"], ["b-00000-of-00001.jsonl"]))
        self.assertNotIn("first", meta["note"])
        with self.assertRaisesRegex(ValueError, "no split 'z'; choose one of: a, b"):
            self.load(split="z")

    def test_limit_stops_reading_and_suffixes_ignore_case(self):
        self.add("rows.jsonl", [{"prompt": "Q0"}, {"prompt": "Q1"}])
        with self.siblings[0]["local"].open("a") as rows:
            rows.write("{not json\n")
        self.assertEqual(list(self.load(limit=2)[0]), ["rows-0000-0", "rows-0001-1"])
        with self.assertRaises(ValueError):
            self.load()
        self.siblings.clear()
        self.add("data/train-00000-of-00001.PARQUET", [{"messages": MESSAGES}])
        self.assertEqual(list(self.load()[0]), ["train-0000-0"])

    def test_json_files_and_unmappable_rows(self):
        self.add("records.json", {"records": [{"messages": MESSAGES, "title": "Named"}]})
        records, _ = self.load()
        self.assertEqual(records["records-0000-0"]["summary"]["title"], "Named")
        self.siblings.clear()
        self.add("one.json", {"conversation": MESSAGES})
        self.assertEqual(list(self.load()[0]), ["one-0000-0"])
        self.siblings.clear()
        self.add("one-line.jsonl", [{"messages": MESSAGES}])
        self.assertEqual(list(self.load()[0]), ["one-line-0000-0"])
        self.siblings.clear()
        self.add("rows.jsonl", [{"text": "plain", "score": 1}])
        with self.assertRaisesRegex(ValueError, r"rows.jsonl row 0 has no chat messages \(columns: text, score\)"):
            self.load()
        self.siblings.clear()
        self.add("bad.jsonl", [{"messages": [{"role": "assistant", "tool_calls": "abc"}]}])
        with self.assertRaisesRegex(ValueError, "bad.jsonl row 0: .*malformed tool_calls"):
            self.load()
        self.siblings.clear()
        self.add("notes.txt", [])
        with self.assertRaisesRegex(ValueError, "no supported data files"):
            self.load()

    def test_ancillary_json_files_are_skipped(self):
        self.add("data/schema.json", {"features": {"messages": "list"}})
        self.add("data/train.json", [{"messages": MESSAGES}])
        records, _ = self.load()
        self.assertEqual(list(records), ["train-0000-0"])
        self.assertEqual(self.downloads, ["data/schema.json", "data/train.json"])
        # With no file that maps, the error names every skipped file.
        self.siblings.clear()
        self.add("data/schema.json", {"features": {}})
        self.add("data/types.json", {"columns": {}})
        with self.assertRaisesRegex(ValueError, r"schema.json row 0 has no chat messages \(columns: features\); "
                                                r"data/types.json row 0 has no chat messages \(columns: columns\)\. Loupe reads"):
            self.load()
        # A JSON file that maps its first row still stops on a later unmappable row.
        self.siblings.clear()
        self.add("train.json", [{"messages": MESSAGES}, {"text": "plain"}])
        with self.assertRaisesRegex(ValueError, "train.json row 1 has no chat messages"):
            self.load()
        # A JSON Lines file is never skipped.
        self.siblings.clear()
        self.add("a.jsonl", [{"text": "plain"}])
        self.add("b.jsonl", [{"messages": MESSAGES}])
        with self.assertRaisesRegex(ValueError, "a.jsonl row 0 has no chat messages"):
            self.load()
        # A JSON array is data: an unmappable first row stops loading.
        self.siblings.clear()
        self.add("a.json", [{"text": "plain"}, {"messages": MESSAGES}])
        self.add("b.json", [{"messages": MESSAGES}])
        with self.assertRaisesRegex(ValueError, "a.json row 0 has no chat messages"):
            self.load()
        self.siblings[0]["local"].write_text(json.dumps([{"text": "plain"}]))
        with self.assertRaisesRegex(ValueError, "a.json row 0 has no chat messages"):
            self.load()
        self.siblings.clear()
        self.add("config.json", {"name": "x"})
        self.add("CONFIG.JSON", {"name": "x"})
        with self.assertRaisesRegex(ValueError, "no supported data files"):
            self.load()


    def test_json_lines_under_a_json_name(self):
        path = self.source / "rows.json"
        path.write_text(json.dumps({"messages": MESSAGES}) + "\n" + json.dumps({"prompt": "Q"}) + "\n{not json\n")
        self.assertTrue(is_json_lines(path))
        # Detection reads only the first line and the whitespace after it.
        path.write_text(json.dumps({"prompt": "Q"}) + "\n\n" + json.dumps({"prompt": "x" * 100_000}) + "\n")
        reads = []
        real_open = Path.open
        def tracking_open(self, *args, **kwargs):
            stream = real_open(self, *args, **kwargs)
            original = stream.read
            stream.read = lambda size=-1: reads.append(size) or original(size)  # type: ignore[func-returns-value]  # append returns None, so the read still happens.
            return stream
        with patch.object(Path, "open", tracking_open):
            self.assertTrue(is_json_lines(path))
        self.assertEqual(reads, [4096])
        path.write_text(json.dumps({"messages": MESSAGES}) + "\n" + json.dumps({"prompt": "Q"}) + "\n{not json\n")
        self.siblings.append({"rfilename": "rows.json", "size": 1, "local": path})
        self.assertEqual(list(self.load(limit=2)[0]), ["rows-0000-0", "rows-0001-1"])
        for text in (json.dumps({"data": [{"prompt": "Q"}]}), json.dumps({"data": [{"prompt": "Q"}]}, indent=2),
                     json.dumps([{"prompt": "Q"}, {"prompt": "R"}], indent=2)):
            path.write_text(text)
            self.assertFalse(is_json_lines(path), text)
            self.assertEqual(len(list(hf_rows(path))), text.count('"prompt"'))


class DownloadTests(unittest.TestCase):
    def test_pinned_download_reuses_intact_files_and_rejects_unsafe_names(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            hub = Hub("owner/name")
            response = io.BytesIO(b"rows")
            response.headers = {"Content-Length": "4"}  # type: ignore[attr-defined]  # Stands in for an HTTP response's headers.
            with patch.object(hub, "open", return_value=response) as opened, redirect_stdout(io.StringIO()):
                target = hub.download(SHA, {"rfilename": "data/train file.jsonl", "size": 4}, directory)
                self.assertEqual(target.read_bytes(), b"rows")
                self.assertEqual(opened.call_args.args[0],
                                 f"https://huggingface.co/datasets/owner/name/resolve/{SHA}/data/train%20file.jsonl")
                hub.download(SHA, {"rfilename": "data/train file.jsonl", "size": 4}, directory)
                self.assertEqual(opened.call_count, 1)
                for name in ("../escape.jsonl", "/abs.jsonl"):
                    with self.assertRaisesRegex(ValueError, "unsafe"):
                        hub.download(SHA, {"rfilename": name, "size": 1}, directory)

    def test_options_require_hf(self):
        for options in (["--split", "train"], ["--limit", "5"], ["--revision", "main"], ["--hf", "a/b", "--limit", "0"]):
            result = subprocess.run([sys.executable, "server.py", *options], capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 2, options)
            self.assertNotIn("Traceback", result.stderr)


if __name__ == "__main__":
    unittest.main()
