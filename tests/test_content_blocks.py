"""Native content blocks retain raw data and stable evidence indexes."""
import copy
import json
import unittest
from pathlib import Path

from loupe_core.formats.conversations import conversation_collection
from loupe_core.server.record_search import filter_records


def collection(messages):
    return conversation_collection([("blocks.json", json.dumps([{"id": "blocks", "messages": messages}]).encode())])


class ContentBlockTests(unittest.TestCase):
    def test_native_tools_search_and_source_preservation(self):
        raw = Path("examples/content-blocks.json").read_bytes()
        records, _ = conversation_collection([("blocks.json", raw)])
        record = next(iter(records.values()))
        self.assertEqual(record["trajectory"]["messages"], json.loads(raw)[0]["messages"])
        shown = record["display_messages"]
        self.assertEqual(len(shown), 4)
        self.assertEqual(record["summary"]["tool_call_count"], 2)
        self.assertEqual(record["summary"]["title"], "Calculate two plus two and check the weather.")
        self.assertIn("#### Reasoning\nCheck both", shown[1]["content"])
        self.assertEqual([c["id"] for c in shown[1]["tool_calls"]], ["calc", "weather"])
        self.assertEqual(shown[2]["tool_results"][1]["is_error"], True)
        for query in ["role:assistant sources", "tool:calculator expression", "role:tool sum", "tool:weather unavailable"]:
            self.assertEqual(len(filter_records(records, {"q": [query]})), 1, query)
        self.assertEqual(filter_records(records, {"q": ["signature"]}), [])
        self.assertEqual([p["kind"] for p in shown[2]["content_parts"]], ["result", "result", "text"])

    def test_unknown_blocks_remain_visible_and_plain_values_unchanged(self):
        values = ["plain", [1, 2], {"value": "object"},
                  [{"type": "image", "source": {"url": "https://example.com/image.png"}}],
                  [{"type": "thinking", "unexpected": "keep this"}],
                  [{"type": "input_text", "text": "Readable input"}]]
        records, _ = collection([{"role": "user", "content": value} for value in values])
        record = next(iter(records.values()))
        self.assertEqual([m["content"] for m in record["display_messages"][:3]], values[:3])
        self.assertEqual(record["display_messages"][3]["content_parts"][0]["src"], "https://example.com/image.png")
        self.assertTrue(record["display_messages"][3]["content_parts"][0]["external"])
        self.assertIn("keep this", record["display_messages"][4]["content"])
        self.assertEqual(record["display_messages"][5]["content"], "Readable input")

    def test_empty_tool_result_is_still_linkable(self):
        records, _ = collection([{"role": "user", "content": [{"type": "tool_result", "tool_use_id": "a"}]}])
        message = next(iter(records.values()))["display_messages"][0]
        self.assertEqual(message["role"], "tool")
        self.assertEqual(message["tool_results"][0]["content"], "")

    def test_duplicate_native_call_ids_remain_ambiguous(self):
        call = {"type": "tool_use", "id": "duplicate", "name": "calculator", "input": {}}
        records, _ = collection([{"role": "assistant", "content": [call, call]}])
        record = next(iter(records.values()))
        self.assertEqual(record["summary"]["tool_call_count"], 2)
        self.assertEqual([call["id"] for call in record["display_messages"][0]["tool_calls"]], ["duplicate", "duplicate"])

    def test_preference_pairs_can_mix_native_and_standard_tool_shapes(self):
        native_call = {"role": "assistant", "content": [{"type": "tool_use", "id": "c", "name": "tool", "input": {}}]}
        native_result = {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "c", "content": "ok"}]}
        standard_call = {"role": "assistant", "tool_calls": [{"id": "c", "name": "tool", "args": {}}]}
        standard_result = {"role": "tool", "tool_call_id": "c", "content": "ok"}
        for call, result in [(native_call, standard_result), (standard_call, native_result)]:
            row = {"prompt": "Question", "chosen": [call, result, {"role": "assistant", "content": "Yes"}],
                   "rejected": [call, result, {"role": "assistant", "content": "No"}]}
            records, _ = conversation_collection([("pair.json", json.dumps([row]).encode())])
            shown = next(iter(records.values()))["display_messages"]
            for start, prefix in [(1, "A:"), (4, "B:")]:
                result = shown[start + 1].get("tool_results", [shown[start + 1]])[0]
                self.assertEqual(result["tool_call_id"], prefix + "c")
                self.assertEqual(shown[start]["tool_calls"][0]["id"], prefix + "c")

    def test_preference_links_stay_inside_their_alternative(self):
        messages = json.loads(Path("examples/content-blocks.json").read_text())[0]["messages"]
        row = {"chosen": messages, "rejected": copy.deepcopy(messages)}
        row["rejected"][-1]["content"][0]["text"] = "An incorrect answer."
        # Keep the tool exchanges inside both branches.
        row["prompt"] = "Compare both approaches."
        records, _ = conversation_collection([("pair.json", json.dumps([row]).encode())])
        record = next(iter(records.values()))
        shown, pair = record["display_messages"], record["trajectory"]["preference"]
        for start, prefix in [(pair["prompt_count"], "A:"), (pair["prompt_count"] + pair["a_count"], "B:")]:
            self.assertEqual(shown[start + 1]["tool_calls"][0]["id"], prefix + "calc")
            self.assertEqual(shown[start + 2]["tool_results"][0]["tool_call_id"], prefix + "calc")
        self.assertEqual(len(shown), len(record["trajectory"]["messages"]))

