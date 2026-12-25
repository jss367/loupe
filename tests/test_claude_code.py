import json
from pathlib import Path
import unittest

from loupe_core.formats import claude_code
from loupe_core.formats.conversations import conversation_collection, conversation_file

EXAMPLE = Path(__file__).resolve().parents[1] / "examples" / "agent-loop" / "session.jsonl"


def line(kind, message, **extra):
    return {"type": kind, "sessionId": extra.pop("session", "s1"), "uuid": extra.pop("uuid", "u"), "message": message, **extra}


class ClaudeCodeSessionTests(unittest.TestCase):
    def test_example_session_reads_as_one_conversation(self):
        _, _, rows, _, _ = conversation_file(EXAMPLE.name, EXAMPLE.read_bytes())
        self.assertEqual(len(rows), 1)
        session = rows[0]
        self.assertEqual(session["title"], "Improve the review monitor")
        self.assertEqual([m["role"] for m in session["messages"]],
                         ["user", "assistant", "user", "assistant", "assistant", "user", "assistant"])
        # The thinking and tool_use lines of response m1 are one message again.
        self.assertEqual([b["type"] for b in session["messages"][1]["content"]], ["thinking", "tool_use"])
        text = json.dumps(session["messages"])
        self.assertNotIn("system-reminder", text)
        self.assertNotIn("Subagent notes", text)
        self.assertEqual(session["claude_code"]["cost_usd"], 4.75)
        self.assertEqual(session["claude_code"]["gitBranch"], "agent-loop")
        self.assertEqual(session["claude_code"]["started"], "2026-01-05T10:00:00Z")

    def test_collection_opens_with_tool_results(self):
        records, meta = conversation_collection([(EXAMPLE.name, EXAMPLE.read_bytes())])
        record = next(iter(records.values()))
        self.assertIn("recall@10 = 0.41", json.dumps(record["display_messages"]))

    def test_title_falls_back_to_the_first_prompt(self):
        rows = claude_code.session_records([
            line("user", {"role": "user", "content": "  \nFix the flaky test in the parser module"}),
            line("assistant", {"id": "a", "role": "assistant", "content": "Done."}),
        ])
        self.assertEqual(rows[0]["title"], "Fix the flaky test in the parser module")
        self.assertEqual(rows[0]["messages"][1]["content"], [{"type": "text", "text": "Done."}])

    def test_a_rewound_prompt_keeps_only_the_active_branch(self):
        def chat(uuid, parent, role, text, **extra):
            return line(role, {"role": role, "content": text, **({"id": uuid} if role == "assistant" else {})},
                        uuid=uuid, parentUuid=parent, **extra)
        rows = claude_code.session_records([
            chat("u1", None, "user", "Train run A"),
            chat("a1", "u1", "assistant", "Training A."),
            chat("u2", "a1", "user", "Now try B"),
            chat("a2", "u2", "assistant", "Abandoned answer about B."),
            # The user rewound to a1 and asked something else instead.
            chat("u3", "a1", "user", "Try C instead"),
            {"type": "system", "subtype": "compact_boundary", "sessionId": "s1", "uuid": "c1", "parentUuid": None,
             "logicalParentUuid": "u3"},
            chat("a3", "c1", "assistant", "Training C."),
        ])
        texts = [m["content"] if isinstance(m["content"], str) else m["content"][0]["text"] for m in rows[0]["messages"]]
        self.assertEqual(texts, ["Train run A", "Training A.", "Try C instead", "Training C."])
        self.assertEqual(rows[0]["claude_code"]["abandoned_lines"], 2)

    def test_parallel_tool_results_and_side_compaction_stay(self):
        def chat(uuid, parent, role, content, message_id=None, **extra):
            message = {"role": role, "content": content, **({"id": message_id} if message_id else {})}
            return line(role, message, uuid=uuid, parentUuid=parent, **extra)

        def call(name):
            return [{"type": "tool_use", "id": name, "name": "Bash", "input": {}}]

        def result(name):
            return [{"type": "tool_result", "tool_use_id": name, "content": "out " + name}]

        rows = claude_code.session_records([
            chat("u1", None, "user", "Check both files"),
            chat("a1", "u1", "assistant", call("t1"), "m1"),
            chat("a2", "a1", "assistant", call("t2"), "m1"),
            chat("r1", "a1", "user", result("t1")),  # off the walk: hangs off the first call
            chat("r2", "a2", "user", result("t2")),
            {"type": "system", "subtype": "compact_boundary", "sessionId": "s1", "uuid": "c1", "parentUuid": None,
             "logicalParentUuid": "r2"},
            chat("s", "c1", "user", "Summary of the earlier conversation", isCompactSummary=True),
            chat("x", "c1", "user", "Abandoned prompt after the compaction"),
            chat("a3", "r2", "assistant", [{"type": "text", "text": "Both files are fine."}], "m2"),
        ])
        messages = rows[0]["messages"]
        self.assertEqual(len(messages[1]["content"]), 2)
        self.assertIn("out t1", json.dumps(messages))
        self.assertIn("Summary of the earlier conversation", json.dumps(messages))
        self.assertNotIn("Abandoned prompt", json.dumps(messages))
        self.assertEqual(rows[0]["claude_code"]["abandoned_lines"], 1)

    def test_each_session_in_a_file_is_a_record(self):
        rows = claude_code.session_records([
            line("user", {"role": "user", "content": "first"}, session="a"),
            line("user", {"role": "user", "content": "second"}, session="b"),
            {"type": "custom-title", "sessionId": "c", "customTitle": "No messages"},
        ])
        self.assertEqual([r["id"] for r in rows], ["a", "b"])

    def test_other_json_lines_are_not_session_logs(self):
        for items in (
            [{"id": "1", "messages": [{"role": "user", "content": "hi"}]}],
            [{"type": "user", "message": {"role": "user", "content": "hi"}}],
            [{"type": "summary", "sessionId": "s"}],
            [],
        ):
            with self.subTest(items=items):
                self.assertFalse(claude_code.is_session_log(items))


if __name__ == "__main__":
    unittest.main()
