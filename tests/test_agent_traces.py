"""Hugging Face session traces, ATIF trajectories, and OpenTelemetry GenAI traces as conversation records."""
import json
import tempfile
import unittest
from pathlib import Path

from loupe_core.datasets.opening import open_files
from loupe_core.formats import atif
from loupe_core.formats import otel_traces
from loupe_core.formats import session_traces
from loupe_core.formats.conversations import agent_trace_records, conversation_collection, conversation_file

EXAMPLES = Path(__file__).resolve().parents[1] / "examples"
TRACES = EXAMPLES / "agent-traces"


def jsonl(*rows):
    return ("\n".join(json.dumps(row) for row in rows) + "\n").encode()


def opened(name, raw):
    """The records and metadata the shared loader gives these bytes under this file name."""
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / name
        path.write_bytes(raw)
        return open_files([path])


def only(records):
    assert len(records) == 1, records
    return next(iter(records.values()))


def roles(record):
    return [m["role"] for m in record["display_messages"]]


def attrs(**pairs):
    """OTLP JSON attributes; a double underscore in a name stands for a dot."""
    def value(item):
        if isinstance(item, bool):
            return {"boolValue": item}
        if isinstance(item, int):
            return {"intValue": str(item)}
        if isinstance(item, list):
            return {"arrayValue": {"values": [value(x) for x in item]}}
        if isinstance(item, dict):
            return {"kvlistValue": {"values": [{"key": k, "value": value(x)} for k, x in item.items()]}}
        return {"stringValue": item}
    return [{"key": key.replace("__", "."), "value": value(item)} for key, item in pairs.items()]


def span(ident, start, end, attributes, trace="t1", parent=None, **extra):
    return {"traceId": trace, "spanId": ident, "name": ident, "startTimeUnixNano": str(start * 10**9),
            "endTimeUnixNano": str(end * 10**9), "attributes": attributes,
            **({"parentSpanId": parent} if parent else {}), **extra}


def export(*spans, resource=None):
    return {"resourceSpans": [{"resource": {"attributes": resource or []}, "scopeSpans": [{"spans": list(spans)}]}]}


def text(role, content):
    return {"role": role, "parts": [{"type": "text", "content": content}]}


class SessionTraceTests(unittest.TestCase):
    def test_example_links_its_tool_call_and_keeps_reasoning(self):
        record = only(opened("session-trace.jsonl", (TRACES / "session-trace.jsonl").read_bytes())[0])
        summary = record["summary"]
        self.assertEqual(summary["source_id"], "sts-0001")
        self.assertEqual(summary["title"], "Check the grader's tolerance")
        self.assertEqual(roles(record), ["system", "user", "assistant", "tool", "assistant"])
        call = record["display_messages"][2]
        self.assertIn("#### Reasoning\nA passing suite", call["content"])
        self.assertEqual(call["tool_calls"], [{"id": "call-1", "name": "read_file", "args": {"path": "grade.py"}}])
        self.assertEqual(record["display_messages"][3]["tool_call_id"], "call-1")
        self.assertEqual(summary["fields"]["model"], "example-model-1")
        self.assertEqual(summary["fields"]["harness"], "example-agent")
        self.assertEqual(summary["fields"]["task"], "grader-audit")
        self.assertEqual(summary["fields"]["started"], "2026-01-05T10:00:00.000Z")
        self.assertEqual(record["trajectory"]["messages"][1]["timestamp"], "2026-01-05T10:00:01.000Z")

    def test_each_header_starts_a_session_and_header_values_are_fields(self):
        records, meta = opened("two.jsonl", jsonl(
            {"type": "session", "harness": "h", "id": "a", "label": "flagged"},
            {"type": "message", "message": {"role": "user", "content": "first"}},
            {"type": "session", "harness": "h", "id": "b"},
            {"type": "message", "message": {"role": "user", "content": "second"}},
            {"type": "note", "text": "ignored"},
        ))
        self.assertEqual([r["summary"]["source_id"] for r in records.values()], ["a", "b"])
        self.assertEqual([r["summary"]["label"] for r in records.values()], ["flagged", None])
        self.assertIn("flagged", meta["review_labels"])

    def test_malformed_sessions_name_the_problem(self):
        header = {"type": "session", "harness": "h", "id": "s"}
        cases: list[tuple[list[dict], str]] = [
            ([header, {"type": "message", "message": {"role": "toolResult", "content": ""}}], "row 2: role must be one of"),
            ([header, {"type": "message"}], "row 2: a message line needs a message object"),
            ([header, {"type": "message", "message": {"role": "assistant", "content": "",
                                                       "toolCalls": [{"id": "c", "function": {}}]}}], "toolCalls\\[0\\] needs a function"),
            ([header, {"type": "message", "message": {"role": "user", "content": "x", "timestamp": "noon"}}], "epoch milliseconds"),
            ([header, {"type": "message", "message": {"role": "user", "content": {"text": "x"}}}], "content must be text"),
            ([header, {"type": "session", "harness": "", "id": "t"}], "Row 2: a session header needs a text harness"),
        ]
        for rows, message in cases:
            with self.subTest(message=message), self.assertRaisesRegex(ValueError, message):
                opened("bad.jsonl", jsonl(*rows))

    def test_detection_needs_a_harness_header(self):
        self.assertTrue(session_traces.is_session_trace([{"type": "session", "harness": "h", "id": "s"}]))
        for items in ([{"type": "session", "version": 3, "id": "s"}],  # a session log from another harness
                      [{"type": "message", "message": {"role": "user", "content": "x"}}],
                      [{"id": "1", "messages": []}], []):
            with self.subTest(items=items):
                self.assertFalse(session_traces.is_session_trace(items))


class AtifTests(unittest.TestCase):
    def test_example_links_observations_to_calls(self):
        record = only(opened("atif-trajectory.json", (TRACES / "atif-trajectory.json").read_bytes())[0])
        summary = record["summary"]
        self.assertEqual(summary["source_id"], "atif-run-0001")
        self.assertEqual(roles(record), ["system", "user", "assistant", "tool", "tool", "assistant"])
        call = record["display_messages"][2]
        self.assertTrue(call["content"].startswith("#### Reasoning\nIntermittent failures"))
        self.assertIn("#### Response\nI'll run the test", call["content"])
        self.assertEqual([c["id"] for c in call["tool_calls"]], ["call_run", "call_grep"])
        self.assertEqual([m["tool_call_id"] for m in record["display_messages"][3:5]], ["call_run", "call_grep"])
        fields = summary["fields"]
        self.assertEqual((fields["agent"], fields["agent_version"], fields["model"]), ("example-agent", "0.3.0", "example-model-1"))
        self.assertEqual((fields["prompt_tokens"], fields["completion_tokens"], fields["cost_usd"]), (1830, 212, 0.0041))
        self.assertEqual((fields["task"], fields["reward"], fields["step_count"]), ("flaky-test", 1.0, 4))
        self.assertEqual(record["trajectory"]["messages"][2]["metrics"]["prompt_tokens"], 820)

    def test_step_metrics_sum_without_totals_and_subagents_become_records(self):
        child = {"schema_version": "ATIF-v1.7", "trajectory_id": "child-1", "session_id": "run",
                 "agent": {"name": "helper", "version": "1"},
                 "steps": [{"step_id": 1, "source": "user", "message": "Summarize the log."},
                           {"step_id": 2, "source": "agent", "message": "Done.", "metrics": {"prompt_tokens": 5}}]}
        parent = {"schema_version": "ATIF-v1.7", "session_id": "run", "agent": {"name": "lead", "version": "1"},
                  "subagent_trajectories": [child],
                  "steps": [{"step_id": 1, "source": "user", "message": "Investigate."},
                            {"step_id": 2, "source": "agent", "message": "Delegating.", "metrics": {"prompt_tokens": 7},
                             "observation": {"results": [{"subagent_trajectory_ref": [{"trajectory_id": "child-1"}]}]}},
                            {"step_id": 3, "source": "agent", "message": "Finished.", "metrics": {"prompt_tokens": 11}}]}
        records, _ = opened("run.json", json.dumps(parent).encode())
        lead, helper = records.values()
        self.assertEqual((lead["summary"]["source_id"], helper["summary"]["source_id"]), ("run", "child-1"))
        self.assertEqual(lead["summary"]["fields"]["prompt_tokens"], 18)
        self.assertEqual(helper["summary"]["fields"]["parent_trajectory"], "run")
        self.assertEqual(lead["display_messages"][2], {"role": "tool", "content": "Subagent trajectory: child-1",
                                                       "subagent_trajectory_ref": [{"trajectory_id": "child-1"}]})

    def test_a_parent_without_ids_is_still_named_by_its_subagents(self):
        child = {"schema_version": "ATIF-v1.7", "trajectory_id": "child-1", "agent": {"name": "helper", "version": "1"},
                 "steps": [{"step_id": 1, "source": "user", "message": "Summarize the log."}]}
        parent = {"schema_version": "ATIF-v1.7", "agent": {"name": "lead", "version": "1"}, "subagent_trajectories": [child],
                  "steps": [{"step_id": 1, "source": "user", "message": "Investigate."}]}
        records, _ = opened("run.json", json.dumps(parent).encode())
        lead, helper = records.values()
        self.assertEqual(lead["summary"]["source_id"], "trajectory-0")
        self.assertEqual(helper["summary"]["fields"]["parent_trajectory"], "trajectory-0")

    def test_several_trajectories_in_json_lines(self):
        step = {"step_id": 1, "source": "user", "message": "Hello."}
        rows = [{"schema_version": "ATIF-v1.5", "session_id": ident, "agent": {"name": "a", "version": "1"}, "steps": [step]}
                for ident in ("one", "two")]
        records, _ = opened("runs.jsonl", jsonl(*rows))
        self.assertEqual([r["summary"]["source_id"] for r in records.values()], ["one", "two"])

    def test_top_level_trajectories_sharing_a_session_are_named_by_trajectory_id(self):
        step = {"step_id": 1, "source": "user", "message": "Hello."}
        rows = [{"schema_version": "ATIF-v1.7", "session_id": "run", "trajectory_id": ident,
                 "agent": {"name": "a", "version": "1"}, "steps": [step]} for ident in ("first", "continued")]
        records, _ = opened("runs.jsonl", jsonl(*rows))
        self.assertEqual([r["summary"]["source_id"] for r in records.values()], ["first", "continued"])

    def test_tool_calls_keep_their_extra(self):
        call = {"tool_call_id": "c1", "function_name": "f", "arguments": {}, "extra": {"latency_ms": 12}}
        record = atif.trajectory_record({"schema_version": "ATIF-v1.7", "session_id": "s",
                                         "agent": {"name": "a", "version": "1"},
                                         "steps": [{"step_id": 1, "source": "agent", "message": "x", "tool_calls": [call]}]},
                                        "Trajectory")
        self.assertEqual(record["messages"][0]["tool_calls"],
                         [{"id": "c1", "name": "f", "args": {}, "extra": {"latency_ms": 12}}])

    def test_observation_results_keep_their_extra(self):
        result = {"source_call_id": "c1", "content": "found", "extra": {"retrieval_score": 0.9, "doc_id": "d7"}}
        record = atif.trajectory_record({"schema_version": "ATIF-v1.7", "session_id": "s",
                                         "agent": {"name": "a", "version": "1"},
                                         "steps": [{"step_id": 1, "source": "agent", "message": "x",
                                                    "observation": {"results": [result]}}]},
                                        "Trajectory")
        self.assertEqual(record["messages"][1], {"role": "tool", "content": "found", "tool_call_id": "c1",
                                                 "extra": {"retrieval_score": 0.9, "doc_id": "d7"}})

    def test_image_paths_that_are_urls_display_and_local_paths_stay_as_they_are(self):
        web = {"type": "image", "source": {"media_type": "image/png", "path": "https://example.com/a.png"}}
        local = {"type": "image", "source": {"media_type": "image/png", "path": "images/b.png"}}
        step = {"step_id": 1, "source": "user", "message": [web, local]}
        record = atif.trajectory_record({"schema_version": "ATIF-v1.6", "session_id": "s",
                                         "agent": {"name": "a", "version": "1"}, "steps": [step]}, "Trajectory")
        self.assertEqual(record["messages"][0]["content"],
                         [{"type": "image", "source": {"media_type": "image/png", "path": "https://example.com/a.png",
                                                       "url": "https://example.com/a.png"}}, local])
        self.assertNotIn("url", web["source"])

    def test_started_and_ended_compare_timestamps_as_instants(self):
        steps = [{"step_id": 1, "source": "user", "message": "a", "timestamp": "2025-01-01T01:00:00+02:00"},
                 {"step_id": 2, "source": "agent", "message": "b", "timestamp": "2025-01-01T00:30:00Z"}]
        record = atif.trajectory_record({"schema_version": "ATIF-v1.6", "session_id": "s",
                                         "agent": {"name": "a", "version": "1"}, "steps": steps}, "Trajectory")
        self.assertEqual((record["started"], record["ended"]), ("2025-01-01T01:00:00+02:00", "2025-01-01T00:30:00Z"))

    def test_malformed_trajectories_name_the_problem(self):
        def trajectory(**changes):
            return {"schema_version": "ATIF-v1.6", "session_id": "s", "agent": {"name": "a", "version": "1"},
                    "steps": [{"step_id": 1, "source": "user", "message": "x"}], **changes}
        cases = [
            (trajectory(agent={}), "agent needs a name"),
            (trajectory(steps=[{"step_id": 1, "source": "robot", "message": "x"}]), "step 1: source must be one of system, user, agent"),
            (trajectory(steps=[{"step_id": 4, "source": "agent", "message": "x", "tool_calls": [{"function_name": "f"}]}]),
             "step 4: tool_calls\\[0\\] needs a tool_call_id"),
            (trajectory(steps=[{"step_id": 2, "source": "agent", "message": "x", "observation": {"results": "done"}}]),
             "step 2: observation needs a results list"),
            (trajectory(subagent_trajectories=[{"trajectory_id": "c"}]), "subagent_trajectories\\[0\\] must be an ATIF trajectory"),
        ]
        for data, message in cases:
            with self.subTest(message=message), self.assertRaisesRegex(ValueError, message):
                opened("bad.json", json.dumps(data).encode())

    def test_detection_needs_the_schema_version(self):
        self.assertFalse(atif.is_atif([{"schema_version": "1.0", "steps": []}]))
        self.assertFalse(atif.is_atif([{"id": "1", "messages": [], "steps": ["a"]}]))
        self.assertFalse(atif.is_atif([]))


class OtelTraceTests(unittest.TestCase):
    def test_example_builds_one_conversation_per_trace(self):
        records, _ = opened("otel-trace.json", (TRACES / "otel-trace.json").read_bytes())
        agent, failed = records.values()
        self.assertEqual(agent["summary"]["source_id"], "5b8efff798038103d269b633813fc60c")
        self.assertEqual(roles(agent), ["system", "user", "assistant", "tool", "assistant"])
        call = agent["display_messages"][2]
        self.assertIn("#### Reasoning\nCount the alerts", call["content"])
        self.assertEqual(call["tool_calls"][0]["name"], "run_sql")
        self.assertIn("SELECT reason", call["tool_calls"][0]["args"]["query"])
        self.assertEqual(agent["display_messages"][3]["tool_call_id"], "call_count")
        fields = agent["summary"]["fields"]
        # Usage sums the two model calls; the agent span's own totals are not counted again.
        self.assertEqual((fields["input_tokens"], fields["output_tokens"], fields["cache_read_input_tokens"]), (970, 137, 512))
        self.assertEqual((fields["model"], fields["agent"], fields["service"]), ("example-model-1-2026", "alert-analyst", "alert-analyst-service"))
        self.assertEqual((fields["model_calls"], fields["status"], fields["duration_seconds"]), (2, "ok", 9.0))
        self.assertEqual(fields["started"], "2026-01-05T10:00:00.000Z")
        self.assertEqual(len(agent["trajectory"]["otel"]["span_tree"]), 4)
        self.assertEqual((failed["summary"]["fields"]["status"], failed["summary"]["fields"]["error_type"]), ("error", "timeout"))

    def test_resent_history_is_kept_once_and_a_trimmed_window_still_matches(self):
        first, reply, follow, answer = text("user", "one"), text("assistant", "two"), text("user", "three"), text("assistant", "four")
        late, last = text("user", "five"), text("assistant", "six")
        data = export(
            span("c1", 1, 2, attrs(gen_ai__operation__name="chat", gen_ai__input__messages=json.dumps([first]),
                                   gen_ai__output__messages=json.dumps([reply]))),
            span("c2", 3, 4, attrs(gen_ai__operation__name="chat", gen_ai__input__messages=[first, reply, follow],
                                   gen_ai__output__messages=[answer])),
            # The third call sends only the latest turns, as a trimmed context window does.
            span("c3", 5, 6, attrs(gen_ai__operation__name="chat", gen_ai__input__messages=json.dumps([follow, answer, late]),
                                   gen_ai__output__messages=json.dumps([last]))),
        )
        record = only(opened("trace.json", json.dumps(data).encode())[0])
        self.assertEqual([m["content"] for m in record["display_messages"]], ["one", "two", "three", "four", "five", "six"])

    def test_changed_system_instructions_do_not_break_history_matching(self):
        first, reply, follow, answer = text("user", "one"), text("assistant", "two"), text("user", "three"), text("assistant", "four")
        data = export(
            span("c1", 1, 2, attrs(gen_ai__system_instructions=json.dumps([{"type": "text", "content": "A"}]),
                                   gen_ai__input__messages=json.dumps([first]), gen_ai__output__messages=json.dumps([reply]))),
            span("c2", 3, 4, attrs(gen_ai__system_instructions=json.dumps([{"type": "text", "content": "B"}]),
                                   gen_ai__input__messages=json.dumps([first, reply, follow]),
                                   gen_ai__output__messages=json.dumps([answer]))),
        )
        record = only(opened("trace.json", json.dumps(data).encode())[0])
        self.assertEqual([m["content"] for m in record["display_messages"]], ["A", "one", "two", "B", "three", "four"])
        self.assertEqual(roles(record), ["system", "user", "assistant", "system", "user", "assistant"])

    def test_system_instructions_first_sent_later_stand_where_they_appear(self):
        first, reply, follow, answer = text("user", "one"), text("assistant", "two"), text("user", "three"), text("assistant", "four")
        data = export(
            span("c1", 1, 2, attrs(gen_ai__input__messages=json.dumps([first]), gen_ai__output__messages=json.dumps([reply]))),
            span("c2", 3, 4, attrs(gen_ai__system_instructions=json.dumps([{"type": "text", "content": "A"}]),
                                   gen_ai__input__messages=json.dumps([first, reply, follow]),
                                   gen_ai__output__messages=json.dumps([answer]))),
        )
        record = only(opened("trace.json", json.dumps(data).encode())[0])
        self.assertEqual([m["content"] for m in record["display_messages"]], ["one", "two", "A", "three", "four"])
        self.assertEqual(roles(record), ["user", "assistant", "system", "user", "assistant"])

    def test_agent_usage_fills_in_each_kind_the_model_calls_leave_out(self):
        data = export(
            span("agent", 1, 4, attrs(gen_ai__operation__name="invoke_agent", gen_ai__usage__input_tokens=100,
                                      gen_ai__usage__output_tokens=50)),
            span("c1", 2, 3, attrs(gen_ai__operation__name="chat", gen_ai__usage__input_tokens=40,
                                   gen_ai__input__messages=json.dumps([text("user", "one")]),
                                   gen_ai__output__messages=json.dumps([text("assistant", "two")])), parent="agent"),
        )
        fields = only(opened("trace.json", json.dumps(data).encode())[0])["summary"]["fields"]
        self.assertEqual((fields["input_tokens"], fields["output_tokens"]), (40, 50))

    def test_agent_usage_stands_in_when_any_model_call_leaves_a_kind_out(self):
        def call(name, start, parent="agent", **usage):
            return span(name, start, start + 1, attrs(gen_ai__operation__name="chat", **usage,
                                                      gen_ai__input__messages=json.dumps([text("user", name)]),
                                                      gen_ai__output__messages=json.dumps([text("assistant", name)])),
                        parent=parent)
        data = export(
            span("agent", 1, 6, attrs(gen_ai__operation__name="invoke_agent", gen_ai__usage__input_tokens=100)),
            call("c1", 2, gen_ai__usage__input_tokens=40, gen_ai__usage__output_tokens=5),
            call("c2", 4, gen_ai__usage__output_tokens=6),
        )
        fields = only(opened("trace.json", json.dumps(data).encode())[0])["summary"]["fields"]
        self.assertEqual((fields["input_tokens"], fields["output_tokens"]), (100, 11))
        no_agent = export(call("c1", 2, None, gen_ai__usage__input_tokens=40), call("c2", 4, None))
        fields = only(opened("trace.json", json.dumps(no_agent).encode())[0])["summary"]["fields"]
        self.assertNotIn("input_tokens", fields)

    def test_calls_outside_the_reporting_agents_add_to_their_totals(self):
        def call(name, start, parent, **usage):
            return span(name, start, start + 1, attrs(gen_ai__operation__name="chat", **usage,
                                                      gen_ai__input__messages=json.dumps([text("user", name)]),
                                                      gen_ai__output__messages=json.dumps([text("assistant", name)])),
                        parent=parent)
        data = export(
            span("root", 1, 10, attrs(gen_ai__operation__name="invoke_workflow")),
            call("c1", 2, "root", gen_ai__usage__input_tokens=40),
            span("helper", 4, 8, attrs(gen_ai__operation__name="invoke_agent", gen_ai__usage__input_tokens=60),
                 parent="root"),
            call("c2", 5, "helper"),
        )
        fields = only(opened("trace.json", json.dumps(data).encode())[0])["summary"]["fields"]
        self.assertEqual(fields["input_tokens"], 100)

    def test_usage_is_left_out_when_a_call_outside_the_reporting_agents_reports_none(self):
        def call(name, start, parent, **usage):
            return span(name, start, start + 1, attrs(gen_ai__operation__name="chat", **usage,
                                                      gen_ai__input__messages=json.dumps([text("user", name)]),
                                                      gen_ai__output__messages=json.dumps([text("assistant", name)])),
                        parent=parent)
        data = export(
            span("root", 1, 10, attrs(gen_ai__operation__name="invoke_workflow")),
            call("c1", 2, "root"),
            span("helper", 4, 8, attrs(gen_ai__operation__name="invoke_agent", gen_ai__usage__input_tokens=60),
                 parent="root"),
            call("c2", 5, "helper"),
        )
        fields = only(opened("trace.json", json.dumps(data).encode())[0])["summary"]["fields"]
        self.assertNotIn("input_tokens", fields)

    def test_a_nested_agents_usage_counts_when_the_agent_around_it_reports_none(self):
        data = export(
            span("lead", 1, 8, attrs(gen_ai__operation__name="invoke_agent", gen_ai__usage__output_tokens=30)),
            span("helper", 2, 7, attrs(gen_ai__operation__name="invoke_agent", gen_ai__usage__input_tokens=60,
                                       gen_ai__usage__output_tokens=20), parent="lead"),
            span("inner", 3, 6, attrs(gen_ai__operation__name="invoke_agent", gen_ai__usage__input_tokens=25),
                 parent="helper"),
            span("c1", 4, 5, attrs(gen_ai__operation__name="chat",
                                   gen_ai__input__messages=json.dumps([text("user", "one")]),
                                   gen_ai__output__messages=json.dumps([text("assistant", "two")])), parent="inner"),
        )
        fields = only(opened("trace.json", json.dumps(data).encode())[0])["summary"]["fields"]
        self.assertEqual((fields["input_tokens"], fields["output_tokens"]), (60, 30))

    def test_nested_inference_usage_fills_in_each_kind_the_outer_call_leaves_out(self):
        data = export(
            span("agent", 1, 5, attrs(gen_ai__operation__name="invoke_agent", gen_ai__usage__input_tokens=100,
                                      gen_ai__usage__output_tokens=50)),
            span("client", 2, 4, attrs(gen_ai__operation__name="chat", gen_ai__usage__input_tokens=40,
                                       gen_ai__input__messages=json.dumps([text("user", "one")]),
                                       gen_ai__output__messages=json.dumps([text("assistant", "two")])), parent="agent"),
            span("server", 2, 3, attrs(gen_ai__operation__name="chat", gen_ai__usage__input_tokens=39,
                                       gen_ai__usage__output_tokens=7), parent="client"),
        )
        fields = only(opened("trace.json", json.dumps(data).encode())[0])["summary"]["fields"]
        self.assertEqual((fields["input_tokens"], fields["output_tokens"], fields["model_calls"]), (40, 7, 1))

    def test_inference_nested_through_a_protocol_span_is_part_of_the_outer_call(self):
        data = export(
            span("client", 1, 5, attrs(gen_ai__operation__name="chat", gen_ai__usage__input_tokens=40,
                                       gen_ai__input__messages=json.dumps([text("user", "one")]),
                                       gen_ai__output__messages=json.dumps([text("assistant", "two")]))),
            span("http", 2, 4, attrs(http__request__method="POST"), parent="client"),
            span("server", 2, 3, attrs(gen_ai__operation__name="chat", gen_ai__usage__input_tokens=39,
                                       gen_ai__usage__output_tokens=7), parent="http"),
        )
        fields = only(opened("trace.json", json.dumps(data).encode())[0])["summary"]["fields"]
        self.assertEqual((fields["input_tokens"], fields["output_tokens"], fields["model_calls"]), (40, 7, 1))

    def test_a_nested_inference_span_supplies_only_the_messages_its_outer_call_leaves_out(self):
        question = json.dumps([text("user", "one")])
        data = export(
            span("client", 1, 5, attrs(gen_ai__operation__name="chat", gen_ai__input__messages=question,
                                       gen_ai__output__messages=json.dumps([text("assistant", "final")]))),
            span("server", 2, 4, attrs(gen_ai__operation__name="chat", gen_ai__input__messages=question,
                                       gen_ai__output__messages=json.dumps([text("assistant", "draft")])), parent="client"),
        )
        record = only(opened("trace.json", json.dumps(data).encode())[0])
        self.assertEqual([m["content"] for m in record["display_messages"]], ["one", "final"])
        self.assertEqual(record["summary"]["fields"]["model_calls"], 1)
        input_only = export(
            span("client", 1, 5, attrs(gen_ai__operation__name="chat", gen_ai__input__messages=question)),
            span("server", 2, 4, attrs(gen_ai__operation__name="chat", gen_ai__input__messages=question,
                                       gen_ai__output__messages=json.dumps([text("assistant", "draft")])), parent="client"),
        )
        record = only(opened("trace.json", json.dumps(input_only).encode())[0])
        self.assertEqual([m["content"] for m in record["display_messages"]], ["one", "draft"])

    def test_an_empty_outer_capture_leaves_the_messages_to_the_nested_span(self):
        question = json.dumps([text("user", "one")])
        data = export(
            span("client", 1, 5, attrs(gen_ai__operation__name="chat", gen_ai__input__messages=question,
                                       gen_ai__output__messages=json.dumps([]))),
            span("server", 2, 4, attrs(gen_ai__operation__name="chat", gen_ai__input__messages=question,
                                       gen_ai__output__messages=json.dumps([text("assistant", "draft")])), parent="client"),
        )
        record = only(opened("trace.json", json.dumps(data).encode())[0])
        self.assertEqual([m["content"] for m in record["display_messages"]], ["one", "draft"])
        self.assertEqual(record["summary"]["fields"]["model_calls"], 1)

    def test_the_model_is_the_first_calls_response_model_even_from_a_nested_span(self):
        data = export(
            span("client", 1, 5, attrs(gen_ai__operation__name="chat", gen_ai__request__model="alias-latest",
                                       gen_ai__input__messages=json.dumps([text("user", "one")]),
                                       gen_ai__output__messages=json.dumps([text("assistant", "two")]))),
            span("server", 2, 4, attrs(gen_ai__operation__name="chat", gen_ai__request__model="alias-latest",
                                       gen_ai__response__model="concrete-model-2026"), parent="client"),
        )
        record = only(opened("trace.json", json.dumps(data).encode())[0])
        self.assertEqual(record["summary"]["fields"]["model"], "concrete-model-2026")
        answer = next(m for m in record["trajectory"]["messages"] if m["role"] == "assistant")
        self.assertEqual(answer["model"], "concrete-model-2026")

    def test_an_outer_spans_response_model_labels_a_nested_spans_output(self):
        data = export(
            span("client", 1, 5, attrs(gen_ai__operation__name="chat", gen_ai__request__model="alias-latest",
                                       gen_ai__response__model="concrete-model-2026",
                                       gen_ai__input__messages=json.dumps([text("user", "one")]))),
            span("server", 2, 4, attrs(gen_ai__operation__name="chat", gen_ai__request__model="alias-latest",
                                       gen_ai__output__messages=json.dumps([text("assistant", "two")])), parent="client"),
        )
        record = only(opened("trace.json", json.dumps(data).encode())[0])
        self.assertEqual(record["summary"]["fields"]["model"], "concrete-model-2026")
        answer = next(m for m in record["trajectory"]["messages"] if m["role"] == "assistant")
        self.assertEqual(answer["model"], "concrete-model-2026")

    def test_a_nested_spans_system_instructions_open_the_outer_call(self):
        data = export(
            span("client", 1, 5, attrs(gen_ai__operation__name="chat",
                                       gen_ai__input__messages=json.dumps([text("user", "one")]),
                                       gen_ai__output__messages=json.dumps([text("assistant", "two")]))),
            span("server", 2, 4, attrs(gen_ai__operation__name="chat",
                                       gen_ai__system_instructions=json.dumps([{"type": "text", "content": "Be brief."}])),
                 parent="client"),
        )
        record = only(opened("trace.json", json.dumps(data).encode())[0])
        self.assertEqual([(m["role"], m["content"]) for m in record["trajectory"]["messages"]],
                         [("system", "Be brief."), ("user", "one"), ("assistant", "two")])

    def test_finish_reasons_come_from_any_span_of_the_same_call(self):
        data = export(
            span("client", 1, 5, attrs(gen_ai__operation__name="chat",
                                       gen_ai__input__messages=json.dumps([text("user", "one")]),
                                       gen_ai__output__messages=json.dumps([text("assistant", "two")]))),
            span("server", 2, 4, attrs(gen_ai__operation__name="chat", gen_ai__response__finish_reasons=["length"]),
                 parent="client"),
        )
        trajectory = only(opened("trace.json", json.dumps(data).encode())[0])["trajectory"]
        answer = next(m for m in trajectory["messages"] if m["role"] == "assistant")
        self.assertEqual(answer.get("finish_reason"), "length")

    def test_an_agent_spans_own_output_follows_its_model_calls_and_repeats_are_kept_once(self):
        question, draft, final = text("user", "one"), text("assistant", "draft"), text("assistant", "final")
        data = export(
            span("workflow", 1, 6, attrs(gen_ai__operation__name="invoke_workflow",
                                         gen_ai__input__messages=json.dumps([question]),
                                         gen_ai__output__messages=json.dumps([final]))),
            span("agent", 1, 6, attrs(gen_ai__operation__name="invoke_agent",
                                      gen_ai__input__messages=json.dumps([question]),
                                      gen_ai__output__messages=json.dumps([draft])), parent="workflow"),
            span("c1", 2, 6, attrs(gen_ai__operation__name="chat", gen_ai__input__messages=json.dumps([question]),
                                   gen_ai__output__messages=json.dumps([draft])), parent="agent"),
        )
        record = only(opened("trace.json", json.dumps(data).encode())[0])
        self.assertEqual([m["content"] for m in record["display_messages"]], ["one", "draft", "final"])

    def test_a_framework_entrypoint_span_wraps_its_model_calls(self):
        first, reply, follow, answer = text("user", "one"), text("assistant", "two"), text("user", "three"), text("assistant", "four")
        data = export(
            span("graph", 1, 6, attrs(gen_ai__operation__name="invoke_graph",
                                      gen_ai__input__messages=json.dumps([first]),
                                      gen_ai__output__messages=json.dumps([answer]))),
            span("c1", 2, 3, attrs(gen_ai__operation__name="chat", gen_ai__input__messages=json.dumps([first]),
                                   gen_ai__output__messages=json.dumps([reply])), parent="graph"),
            span("c2", 4, 5, attrs(gen_ai__operation__name="chat",
                                   gen_ai__input__messages=json.dumps([first, reply, follow]),
                                   gen_ai__output__messages=json.dumps([answer])), parent="graph"),
        )
        record = only(opened("trace.json", json.dumps(data).encode())[0])
        self.assertEqual([m["content"] for m in record["display_messages"]], ["one", "two", "three", "four"])
        self.assertEqual(record["summary"]["fields"]["model_calls"], 2)

    def test_finish_reasons_are_kept_per_call_and_candidate(self):
        a, b = text("assistant", "two a"), text("assistant", "two b")
        own = {**text("assistant", "three"), "finish_reason": "content_filter"}
        data = export(
            span("c1", 1, 2, attrs(gen_ai__input__messages=json.dumps([text("user", "one")]),
                                   gen_ai__output__messages=json.dumps([a, b]),
                                   gen_ai__response__finish_reasons=["length", "stop"])),
            span("c2", 3, 4, attrs(gen_ai__input__messages=json.dumps([text("user", "one"), a, text("user", "next")]),
                                   gen_ai__output__messages=json.dumps([own]))),
        )
        trajectory = only(opened("trace.json", json.dumps(data).encode())[0])["trajectory"]
        assistants = [m for m in trajectory["messages"] if m["role"] == "assistant"]
        self.assertEqual([(m["content"], m.get("finish_reason")) for m in assistants],
                         [("two a", "length"), ("three", "content_filter")])
        self.assertEqual(trajectory["otel"]["span_tree"][0]["finish_reasons"], ["length", "stop"])
        self.assertNotIn("finish_reasons", trajectory["otel"]["span_tree"][1])

    def test_a_call_ending_as_the_next_starts_gives_its_output_first(self):
        first, reply, follow, answer = text("user", "one"), text("assistant", "two"), text("user", "three"), text("assistant", "four")
        data = export(
            span("c1", 1, 2, attrs(gen_ai__input__messages=json.dumps([first]), gen_ai__output__messages=json.dumps([reply]))),
            span("c2", 2, 3, attrs(gen_ai__input__messages=json.dumps([first, reply, follow]),
                                   gen_ai__output__messages=json.dumps([answer]))),
        )
        record = only(opened("trace.json", json.dumps(data).encode())[0])
        self.assertEqual([m["content"] for m in record["display_messages"]], ["one", "two", "three", "four"])

    def test_output_candidates_are_alternatives_and_the_next_input_picks_one(self):
        first, follow, answer = text("user", "one"), text("user", "three"), text("assistant", "four")
        a, b = text("assistant", "two a"), text("assistant", "two b")
        data = export(
            span("c1", 1, 2, attrs(gen_ai__input__messages=json.dumps([first]), gen_ai__output__messages=json.dumps([a, b]))),
            span("c2", 3, 4, attrs(gen_ai__input__messages=json.dumps([first, b, follow]),
                                   gen_ai__output__messages=json.dumps([answer]))),
        )
        record = only(opened("trace.json", json.dumps(data).encode())[0])
        self.assertEqual([m["content"] for m in record["display_messages"]], ["one", "two b", "three", "four"])
        # A candidate that repeats an earlier message is matched where the output stands, not anywhere in the input.
        yes, no, again, done = text("assistant", "yes"), text("assistant", "no"), text("user", "again"), text("assistant", "done")
        repeated = export(
            span("c1", 1, 2, attrs(gen_ai__input__messages=json.dumps([first]), gen_ai__output__messages=json.dumps([yes]))),
            span("c2", 3, 4, attrs(gen_ai__input__messages=json.dumps([first, yes, again]),
                                   gen_ai__output__messages=json.dumps([yes, no]))),
            span("c3", 5, 6, attrs(gen_ai__input__messages=json.dumps([first, yes, again, no, follow]),
                                   gen_ai__output__messages=json.dumps([done]))),
        )
        record = only(opened("trace.json", json.dumps(repeated).encode())[0])
        self.assertEqual([m["content"] for m in record["display_messages"]], ["one", "yes", "again", "no", "three", "done"])
        # An agent span that repeats the first candidate keeps the alternatives for the next input to pick from.
        wrapped = export(
            span("agent", 1, 3, attrs(gen_ai__operation__name="invoke_agent", gen_ai__input__messages=json.dumps([first]),
                                      gen_ai__output__messages=json.dumps([a]))),
            span("c1", 1, 2, attrs(gen_ai__input__messages=json.dumps([first]), gen_ai__output__messages=json.dumps([a, b])),
                 parent="agent"),
            span("c2", 4, 5, attrs(gen_ai__input__messages=json.dumps([first, b, follow]),
                                   gen_ai__output__messages=json.dumps([answer]))),
        )
        record = only(opened("trace.json", json.dumps(wrapped).encode())[0])
        self.assertEqual([m["content"] for m in record["display_messages"]], ["one", "two b", "three", "four"])
        alone = export(span("c1", 1, 2, attrs(gen_ai__input__messages=json.dumps([first]), gen_ai__output__messages=json.dumps([a, b]))))
        record = only(opened("trace.json", json.dumps(alone).encode())[0])
        self.assertEqual([m["content"] for m in record["display_messages"]], ["one", "two a"])

    def test_tool_spans_fill_in_results_the_messages_leave_out(self):
        call = {"role": "assistant", "parts": [{"type": "tool_call", "id": "c-1", "name": "search", "arguments": "{\"q\": \"x\"}"}]}
        data = export(
            span("chat", 1, 2, attrs(gen_ai__operation__name="chat", gen_ai__input__messages=json.dumps([text("user", "Find x.")]),
                                     gen_ai__output__messages=json.dumps([call]))),
            span("tool", 3, 4, attrs(gen_ai__operation__name="execute_tool", gen_ai__tool__name="search",
                                     gen_ai__tool__call__id="c-1", gen_ai__tool__call__result="x is here")),
            # A tool the messages never mention keeps its place in time, with its failure.
            span("later", 5, 6, attrs(gen_ai__operation__name="execute_tool", gen_ai__tool__name="notify",
                                      gen_ai__tool__call__id="c-2", gen_ai__tool__call__arguments="{\"to\": \"team\"}"),
                 status={"code": "STATUS_CODE_ERROR", "message": "permission denied"}),
        )
        record = only(opened("trace.json", json.dumps(data).encode())[0])
        messages = record["display_messages"]
        self.assertEqual(roles(record), ["user", "assistant", "tool", "assistant", "tool"])
        self.assertEqual(messages[1]["tool_calls"][0]["args"], {"q": "x"})
        self.assertEqual((messages[2]["tool_call_id"], messages[2]["content"]), ("c-1", "x is here"))
        self.assertEqual(messages[3]["tool_calls"][0]["name"], "notify")
        self.assertEqual(messages[4]["content"], "Error: permission denied")
        self.assertTrue(messages[4]["is_error"])

    def test_a_tool_message_answering_two_calls_links_both(self):
        calls = {"role": "assistant", "parts": [{"type": "tool_call", "id": "a", "name": "f", "arguments": {}},
                                                {"type": "tool_call", "id": "b", "name": "g", "arguments": {}}]}
        # The conventions name the output "result"; the older "response" key still reads.
        results = {"role": "tool", "parts": [{"type": "tool_call_response", "id": "a", "result": {"ok": True}},
                                             {"type": "tool_call_response", "id": "b", "response": "fine"}]}
        data = export(
            span("c1", 1, 2, attrs(gen_ai__input__messages=json.dumps([text("user", "Go.")]), gen_ai__output__messages=json.dumps([calls]))),
            span("c2", 3, 4, attrs(gen_ai__input__messages=json.dumps([text("user", "Go."), calls, results]),
                                   gen_ai__output__messages=json.dumps([text("assistant", "Both done.")]))),
        )
        record = only(opened("trace.json", json.dumps(data).encode())[0])
        self.assertEqual(roles(record), ["user", "assistant", "tool", "tool", "assistant"])
        self.assertEqual([m["tool_call_id"] for m in record["display_messages"][2:4]], ["a", "b"])
        self.assertEqual(json.loads(record["display_messages"][2]["content"]), {"ok": True})
        self.assertEqual(record["display_messages"][3]["content"], "fine")

    def test_the_file_exporter_writes_one_export_per_line(self):
        first = export(span("c1", 1, 2, attrs(gen_ai__input__messages=json.dumps([text("user", "Hi.")])), trace="aa"))
        second = export(span("c2", 3, 4, attrs(gen_ai__input__messages=json.dumps([text("user", "Bye.")])), trace="bb"))
        records, _ = opened("traces.jsonl", jsonl(first, second))
        self.assertEqual([r["summary"]["source_id"] for r in records.values()], ["aa", "bb"])

    def test_malformed_exports_name_the_problem(self):
        cases = [
            (export(span("s", 1, 2, attrs(http__method="GET"))), "no spans with gen_ai"),
            (export(span("s", 1, 2, attrs(gen_ai__operation__name="chat", gen_ai__request__model="m"))), "Turn on message content capture"),
            (export(span("s", 1, 2, attrs(gen_ai__input__messages="[{\"role\": "))), "Span 's': gen_ai.input.messages is not valid JSON"),
            (export(span("s", 1, 2, attrs(gen_ai__output__messages="{}"))), "gen_ai.output.messages must be a list of objects"),
            ({"resourceSpans": [{"scopeSpans": [{"spans": [{"spanId": "x"}]}]}]}, "each span needs a traceId"),
        ]
        for data, message in cases:
            with self.subTest(message=message), self.assertRaisesRegex(ValueError, message):
                opened("bad.json", json.dumps(data).encode())

    def test_detection_needs_resource_spans(self):
        self.assertTrue(otel_traces.is_otlp_export([{"resourceSpans": []}]))
        self.assertFalse(otel_traces.is_otlp_export([{"resourceSpans": {}}]))
        self.assertFalse(otel_traces.is_otlp_export([{"id": "1", "messages": []}]))


class DetectionTests(unittest.TestCase):
    def test_existing_examples_are_left_to_their_own_readers(self):
        for path in (EXAMPLES / "conversations.json", EXAMPLES / "content-blocks.json", EXAMPLES / "images.json",
                     EXAMPLES / "oversight-transcripts.jsonl"):
            with self.subTest(path=path.name):
                _, _, items, _, _ = conversation_file(path.name, path.read_bytes())
                raw = json.loads(path.read_text()) if path.suffix == ".json" else None
                if isinstance(raw, list):
                    self.assertEqual(items, raw)
                conversation_collection([(path.name, path.read_bytes())])

    def test_claude_code_logs_still_read_as_claude_code(self):
        path = EXAMPLES / "agent-loop" / "session.jsonl"
        _, _, items, _, _ = conversation_file(path.name, path.read_bytes())
        self.assertIn("claude_code", items[0])

    def test_each_format_is_detected_only_by_its_own_reader(self):
        session = [{"type": "session", "harness": "h", "id": "s"}]
        trajectory = [{"schema_version": "ATIF-v1.7", "agent": {"name": "a", "version": "1"}, "steps": []}]
        trace: list[dict] = [{"resourceSpans": []}]
        self.assertEqual([session_traces.is_session_trace(x) for x in (session, trajectory, trace)], [True, False, False])
        self.assertEqual([atif.is_atif(x) for x in (session, trajectory, trace)], [False, True, False])
        self.assertEqual([otel_traces.is_otlp_export(x) for x in (session, trajectory, trace)], [False, False, True])
        rows = [{"id": "1", "type": "session", "messages": [{"role": "user", "content": "hi"}]}]
        self.assertIs(agent_trace_records(rows), rows)


if __name__ == "__main__":
    unittest.main()
