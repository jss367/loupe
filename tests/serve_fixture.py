"""Serve small deterministic trajectories for browser tests; no dataset download."""
import os
import sys
from http.server import ThreadingHTTPServer
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from loupe_core.formats.record_builder import make_record
from loupe_core.server.app import make_handler

messages = [
    {"role": "system", "content": "Inspect the evidence."},
    {"role": "user", "content": "Review the plan carefully."},
    {"role": "assistant", "name": "assistant", "content": "I will inspect the report.", "tool_calls": [
        {"id": "call-1", "function": {"name": "read_file", "arguments": '{"path":"report.txt"}'}}
    ]},
    {"role": "tool", "tool_call_id": "call-1", "name": "alias_tool", "content": "Evidence from the report: café 🐦 <script>alert('unsafe')</script>"},
    {"role": "assistant", "name": "planner", "content": "The report supports the plan.\n```python\nprint(\"**fenced**\")\n```\nUse `inline` code."},
    {"role": "developer", "content": "Custom role message. aab\n" + "line\n" * 2500},
]
records = {}
for index, (title, length, label, _calls) in enumerate([
    ("Zulu resource planning", 6, 1, 1),
    ("Alpha evaluation task", 2, 0, 0),
    ("Beta investigation", 5, 1, 1),
]):
    ident = f"train-{index:04d}-egregious-scheming_shared"
    trajectory: dict[str, Any] = {"messages": messages[:length]}
    if index == 0:
        # Unsearched metadata that only Raw JSON renders; used to prove regex
        # highlighting cannot freeze the tab.
        trajectory["metadata"] = {"blob": "a" * 60 + "c", "padding": "0123456789" * 300}
    records[ident] = make_record(ident, "egregious-scheming_shared", index, "train", trajectory, label,
                                 example_note="Audit note revealing a label." if index == 0 else None, title=title)

if __name__ == "__main__":
    os.environ["LOUPE_OVERSIGHT_WORK"] = str(Path(__file__).resolve().parents[1] / "examples/oversight-work.json")
    with ThreadingHTTPServer(("127.0.0.1", 8791), make_handler(records)) as server:
        server.serve_forever()
