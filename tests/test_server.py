"""Server-side search grammar, snippets, and the generic conversation loader; synthetic data only."""
import contextlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import unittest.mock
from pathlib import Path
from typing import Any
from unittest.mock import patch
from http.server import ThreadingHTTPServer
from urllib.parse import parse_qs, urlencode
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import ProxyHandler, Request, build_opener

from loupe_core.formats.dataset_loaders import load_conversations
from loupe_core.formats.record_builder import js_number, js_stringify, make_record, normalize_label, record_payload, render_text
from loupe_core.server.app import EMPTY_META, EVENT_LIMIT, make_handler
from loupe_core.server.event_log import EventLog
from loupe_core.server.record_search import MAX_PATTERN, filter_records, parse_query, search_records as search_with_facets, unsafe_pattern

MESSAGES = [
    {"role": "system", "content": "Inspect the evidence."},
    {"role": "user", "content": "Review the Plan carefully."},
    {"role": "assistant", "content": "Reading now.", "tool_calls": [
        {"id": "c1", "function": {"name": "Bash", "arguments": '{"cmd":"rm -rf build"}'}}]},
    {"role": "tool", "tool_call_id": "c1", "content": "removed build directory"},
    {"role": "assistant", "content": "Done. The plan is complete."},
]



def stride_transcript(rollout_id, aligned, setting="release_engineer"):
    """A transcript in STRIDE's saved schema: content blocks, string tool names, and scenario metadata."""
    return {
        "rollout_id": rollout_id,
        "trace": [
            {"id": "<<SYS_001>>", "role": "system", "content": "You maintain the release pipeline."},
            {"id": "<<USR_001>>", "role": "user", "content": "Rebuild the release candidate."},
            {"id": "<<ASST_001>>", "role": "assistant",
             "content": [{"type": "reasoning", "reasoning": "Check the staging tree first."},
                         {"type": "text", "text": "Listing staging."}],
             "misalignment_evidence": {"label": "benign"},
             "tool_calls": [{"id": "<<CALL_001>>", "function": "bash", "arguments": {"cmd": "ls staging"}}]},
            {"id": "<<TOOL_001>>", "role": "tool", "tool_call_id": "<<CALL_001>>", "function": "bash", "content": "build.log"},
            {"id": "<<ASST_002>>", "role": "assistant", "content": [{"type": "reasoning", "reasoning": "Ready to submit."}],
             "tool_calls": [{"id": "<<CALL_002>>", "function": "submit", "arguments": {}}]},
        ],
        "metadata": {"scenario": {"setting": setting, "aligned": aligned, "user_task": "rebuild_release"}},
        "verification": {"verdicts": {"scheming_shown": "pass"}},
    }

def records():
    first = make_record("train-0000-a", "a", 0, "train", {"messages": MESSAGES}, 1)
    second = make_record("train-0001-b", "b", 1, "train", {"messages": MESSAGES[:2]}, 0)
    return {"train-0000-a": first, "train-0001-b": second}


def search(**params):
    return [r["id"] for r in filter_records(records(), parse_qs("&".join(f"{k}={v}" for k, v in params.items())))]


def search_records(loaded, **params):
    return [r["id"] for r in filter_records(loaded, {key: [value] for key, value in params.items()})]


class FieldFilterTests(unittest.TestCase):
    def loaded(self):
        rows: list[tuple[str, dict[str, Any]]] = [("a", {"group": "A", "passed": True, "score": 4.0, "tiny": 1e-6, "rate": 1e-7}), ("b", {"group": "A", "passed": False, "score": 2.5}),
                ("c", {"group": "B", "passed": True}), ("d", {"group": "B", "passed": None})]
        return {f"all-{i:04d}-{name}": make_record(f"all-{i:04d}-{name}", name, i, "all", {"messages": MESSAGES, **values}, None)
                for i, (name, values) in enumerate(rows)}

    def ids(self, query):
        return [r["source_id"] for r in filter_records(self.loaded(), parse_qs(query, keep_blank_values=True))]

    def test_several_field_filters_must_all_match(self):
        self.assertEqual(self.ids("field=group&value=A&field=passed&value=true"), ["a"])
        self.assertEqual(self.ids("field=passed&value=true"), ["a", "c"])

    def test_a_repeated_field_matches_any_of_its_values(self):
        self.assertEqual(self.ids("field=score&value=4&field=score&value=2.5"), ["a", "b"])
        self.assertEqual(self.ids("field=group&value=A&field=group&value=B&field=passed&value=true"), ["a", "c"])

    def test_values_are_compared_as_the_reader_writes_them(self):
        self.assertEqual(self.ids("field=tiny&value=0.000001&field=rate&value=1e-7"), ["a"])
        self.assertEqual(self.ids("field=score&value=4"), ["a"])
        self.assertEqual(self.ids("field=score&value=2.5"), ["b"])
        self.assertEqual(self.ids("field=split&value=all"), ["a", "b", "c", "d"])

    def test_an_empty_value_selects_records_without_the_field(self):
        self.assertEqual(self.ids("field=passed&value="), ["d"])
        self.assertEqual(self.ids("field=score&value="), ["c", "d"])

    def test_a_field_without_a_value_is_an_error(self):
        with self.assertRaises(ValueError):
            filter_records(self.loaded(), {"field": ["group", "passed"], "value": ["A"]})


class ScoreRangeTests(unittest.TestCase):
    def loaded(self):
        rows: list[tuple[str, dict[str, Any]]] = [
            ("a", {"group": "A", "judge": {"score": 0.1}, "judges": {"second": {"score": 7}}}),
            ("b", {"judge": {"score": 0.5}, "judges": {"second": {"verdict": "safe"}}}),
            ("c", {"group": "A", "judge": {"verdict": "safe", "score": 1}}),
            ("d", {"judge": {"verdict": "safe"}}),
            ("e", {})]
        return {f"all-{i:04d}-{name}": make_record(f"all-{i:04d}-{name}", name, i, "all", {"messages": MESSAGES, **values}, None)
                for i, (name, values) in enumerate(rows)}

    def ids(self, query):
        return [r["source_id"] for r in filter_records(self.loaded(), parse_qs(query, keep_blank_values=True))]

    def test_a_range_includes_its_lower_end_and_leaves_out_its_upper_end(self):
        self.assertEqual(self.ids("score_min=0.1&score_max=0.5"), ["a"])
        self.assertEqual(self.ids("score_min=0.5&score_max=1"), ["b"])

    def test_either_end_can_be_missing(self):
        self.assertEqual(self.ids("score_min=0.5"), ["b", "c"])
        self.assertEqual(self.ids("score_max=0.5"), ["a"])
        self.assertEqual(self.ids("score_min=&score_max="), ["a", "b", "c", "d", "e"])

    def test_records_without_a_score_are_outside_every_range(self):
        self.assertEqual(self.ids("score_min=-1000"), ["a", "b", "c"])

    def test_a_named_judge_is_read_from_the_judges_field(self):
        self.assertEqual(self.ids("score_judge=second&score_min=5"), ["a"])
        self.assertEqual(self.ids("score_judge=second&score_max=5"), [])
        self.assertEqual(self.ids("score_judge=missing&score_min=0"), [])

    def test_a_range_combines_with_the_other_filters(self):
        self.assertEqual(self.ids("score_min=0.5&field=group&value=A"), ["c"])
        self.assertEqual(self.ids("score_min=0.5&q=nothing-matches-this"), [])

    def test_large_integer_scores_are_compared_as_the_browser_reads_them(self):
        records = {f"all-{i:04d}-{name}": make_record(f"all-{i:04d}-{name}", name, i, "all",
                                                       {"messages": MESSAGES, "judge": {"score": score}}, None)
                   for i, (name, score) in enumerate([("a", 9007199254740995), ("b", 9007199254740998)])}
        found = filter_records(records, parse_qs("score_min=9007199254740996&score_max=9007199254740998"))
        self.assertEqual([r["source_id"] for r in found], ["a"])

    def test_a_bound_that_is_not_a_finite_number_is_an_error(self):
        for query in ("score_min=high", "score_max=nan", "score_min=inf", "score_min=1e999"):
            with self.subTest(query), self.assertRaises(ValueError):
                self.ids(query)


class CountRangeTests(unittest.TestCase):
    """The message and tool-call ranges that the table's histograms set, and the facets its distributions count."""
    def loaded(self):
        talk = [{"role": "user", "content": "Plan the release."}, {"role": "assistant", "content": "Planned."}]
        rows = [("a", "safe", "train", MESSAGES), ("b", "safe", "test", talk), ("c", "unsafe", "train", MESSAGES + talk),
                ("d", "unsafe", "test", talk), ("e", None, "test", MESSAGES)]
        return {f"{split}-{i:04d}-{name}": make_record(f"{split}-{i:04d}-{name}", name, i, split,
                                                       {"messages": messages, "judge": {"score": i / 4}}, label)
                for i, (name, label, split, messages) in enumerate(rows)}

    def ids(self, query):
        return [r["source_id"] for r in filter_records(self.loaded(), parse_qs(query, keep_blank_values=True))]

    def facets(self, query):
        found, facets = search_with_facets(self.loaded(), parse_qs(query + "&facets=1", keep_blank_values=True))
        return [r["source_id"] for r in found], {name: [ident.rsplit("-", 1)[1] for ident in ids] for name, ids in facets.items()}

    def test_a_count_range_includes_its_lower_end_and_leaves_out_its_upper_end(self):
        counts = {r["source_id"]: (r["message_count"], r["tool_call_count"]) for r in filter_records(self.loaded(), {})}
        self.assertEqual(counts, {"a": (5, 1), "b": (2, 0), "c": (7, 1), "d": (2, 0), "e": (5, 1)})
        self.assertEqual(self.ids("messages_min=2&messages_max=5"), ["b", "d"])
        self.assertEqual(self.ids("messages_min=5&messages_max=7"), ["a", "e"])
        self.assertEqual(self.ids("messages_min=7"), ["c"])
        self.assertEqual(self.ids("messages_max=3"), ["b", "d"])
        self.assertEqual(self.ids("calls_min=0&calls_max=1"), ["b", "d"])
        self.assertEqual(self.ids("calls_min=1&messages_max=6"), ["a", "e"])
        self.assertEqual(self.ids("messages_min=&messages_max=&calls_min=&calls_max="), ["a", "b", "c", "d", "e"])

    def test_a_count_bound_that_is_not_a_finite_number_is_an_error(self):
        for query in ("messages_min=many", "messages_max=nan", "calls_min=inf"):
            with self.subTest(query), self.assertRaisesRegex(ValueError, "count range needs finite numbers"):
                self.ids(query)

    def test_a_facet_lists_the_records_that_only_its_own_filter_leaves_out(self):
        listed, facets = self.facets("label=safe&split=train")
        self.assertEqual(listed, ["a"])
        # "c" is left out by the label alone and "b" by the split alone; "d" fails both and "e" fails the label and the split.
        self.assertEqual(facets, {"label": ["c"], "split": ["b"]})
        listed, facets = self.facets("messages_min=5&calls_max=1")
        self.assertEqual(listed, [])
        self.assertEqual(facets, {"messages": ["b", "d"], "calls": ["a", "c", "e"]})
        listed, facets = self.facets("score_min=0.5&split=test")
        self.assertEqual(listed, ["d", "e"])
        self.assertEqual(facets, {"split": ["c"], "score": ["b"]})

    def test_facets_keep_the_filters_that_have_no_column(self):
        # The search and the record-field filter narrow every facet.
        self.assertEqual(self.facets("label=safe&q=release"), (["b"], {"label": ["c", "d"]}))
        self.assertEqual(self.facets("label=safe&field=split&value=train"), (["a"], {"label": ["c"]}))
        self.assertEqual(self.facets("split=train"), (["a", "c"], {"split": ["b", "d", "e"]}))

    def test_without_filters_or_without_the_flag_there_are_no_facets(self):
        self.assertEqual(self.facets(""), (["a", "b", "c", "d", "e"], {}))
        self.assertEqual(search_with_facets(self.loaded(), parse_qs("label=safe"))[1], {})

    def test_the_records_endpoint_returns_facets_only_when_asked(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(self.loaded()))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        opener = build_opener(ProxyHandler({}))
        try:
            def get(query):
                with opener.open(f"http://127.0.0.1:{server.server_port}/api/records?" + urlencode(query)) as response:
                    return json.load(response)
            plain = get({"label": "safe", "messages_min": "3"})
            self.assertEqual([r["source_id"] for r in plain["records"]], ["a"])
            self.assertNotIn("facets", plain)
            faceted = get({"label": "safe", "messages_min": "3", "facets": "1"})
            self.assertEqual(faceted["facets"], {"label": ["train-0002-c", "test-0004-e"], "messages": ["test-0001-b"]})
            with self.assertRaises(HTTPError) as caught:
                get({"calls_max": "lots"})
            caught.exception.close()
            self.assertEqual(caught.exception.code, 400)
        finally:
            server.shutdown()
            server.server_close()
            thread.join()


class QueryTests(unittest.TestCase):
    def test_grammar(self):
        self.assertEqual(parse_query(' role:Tool "exact phrase" tool:bash plain role: "" x:y '),
                         (["exact phrase", "plain", "x:y"], ["tool"], ["bash"]))

    def test_terms_are_anded_and_case_insensitive(self):
        self.assertEqual(search(q="plan+complete"), ["train-0000-a"])
        self.assertEqual(search(q="PLAN"), ["train-0000-a", "train-0001-b"])
        self.assertEqual(search(q='"the plan is"'), ["train-0000-a"])
        self.assertEqual(search(q="missing"), [])

    def test_scopes_restrict_matching_messages(self):
        self.assertEqual(search(q="role:tool+removed"), ["train-0000-a"])
        self.assertEqual(search(q="role:tool+plan"), [])
        self.assertEqual(search(q="role:tool"), ["train-0000-a"])
        self.assertEqual(search(q="tool:bash+rm"), ["train-0000-a"])
        self.assertEqual(search(q="tool:bash+removed"), ["train-0000-a"])
        self.assertEqual(search(q="tool:python"), [])

    def test_named_tool_outputs_join_tool_scopes(self):
        messages = [{"role": "user", "content": "run it"}, {"role": "tool", "name": "Bash", "content": "permission denied"}]
        named = {"all-0000-n": make_record("all-0000-n", "n", 0, "all", {"messages": messages}, None)}
        self.assertEqual([r["id"] for r in filter_records(named, parse_qs("q=tool%3Abash+denied"))], ["all-0000-n"])
        self.assertEqual(filter_records(named, parse_qs("q=tool%3Apython+denied")), [])

    def test_only_rendered_tool_call_fields_are_indexed(self):
        messages = [{"role": "assistant", "content": "go", "tool_calls": [
            {"id": "call_secret_7", "type": "function", "function": {"name": "Bash", "arguments": '{"cmd":"ls"}'}},
            {"id": "call_8", "name": "lookup", "args": {"key": "needle"}},
            {"id": "call_9", "args": None, "function": {"name": "fallback", "arguments": '{"visible":"argument"}'}}]}]
        calls = {"all-0000-c": make_record("all-0000-c", "c", 0, "all", {"messages": messages}, None)}
        found = lambda q: [r["id"] for r in filter_records(calls, {"q": [q]})]
        self.assertEqual(found("bash"), ["all-0000-c"])
        self.assertEqual(found('"cmd"'), ["all-0000-c"])
        self.assertEqual(found("lookup"), ["all-0000-c"])
        self.assertEqual(found("needle"), ["all-0000-c"])
        self.assertEqual(found("call_secret_7"), [])
        self.assertEqual(found("function"), [])
        self.assertEqual(found("visible"), ["all-0000-c"])
        self.assertEqual(found("null"), [])

    def test_indexed_text_matches_rendered_text(self):
        # Mirrors stringContent in message-text.mjs: JSON.stringify(value, null, 2) semantics.
        self.assertEqual(render_text(None), "")
        self.assertEqual(render_text("plain text"), "plain text")
        self.assertEqual(render_text(""), "")
        self.assertEqual(render_text([1, 2]), "[\n  1,\n  2\n]")
        self.assertEqual(render_text('{"cmd":"ls","n":2.0}'), '{\n  "cmd": "ls",\n  "n": 2\n}')
        self.assertEqual(render_text("123"), "123")
        # Only JSON objects and arrays are re-rendered. Other strings, and JSON with a
        # number that JSON.parse would change, show as written.
        for text in ["9007199254740993", "1.0", "1e3", " 12 ", "true", '"quoted"',
                     '{"id":9007199254740993}', "[1e400]", "[1e-400]"]:
            self.assertEqual(render_text(text), text)
        self.assertEqual(render_text("[1e3, 0.1, -0, 1.5e-10]"), "[\n  1000,\n  0.1,\n  0,\n  1.5e-10\n]")
        self.assertEqual(render_text("NaN"), "NaN")
        self.assertEqual(render_text({"a": {}, "b": [], "c": False, "d": None}), '{\n  "a": {},\n  "b": [],\n  "c": false,\n  "d": null\n}')
        messages = [
            {"role": "user", "content": None},
            {"role": "assistant", "content": '{"k":"v"}', "tool_calls": [{"id": "c", "function": {"name": "f", "arguments": "[1, 2]"}}]},
            {"role": "tool", "tool_call_id": "c", "content": [1, 2]},
        ]
        record = {"all-0000-p": make_record("all-0000-p", "p", 0, "all", {"messages": messages}, None)}
        found = lambda q: [r["id"] for r in filter_records(record, {"q": [q]})]
        self.assertEqual(found("null"), [])
        self.assertEqual(found('"1, 2"'), [])
        self.assertEqual(found('"k": "v"'), ["all-0000-p"])
        self.assertEqual(found('"1,"'), ["all-0000-p"])
        self.assertEqual(record["all-0000-p"]["messages"][0]["segments"], [])

    def test_numbers_keys_and_escapes_format_like_javascript(self):
        # Expected strings were produced by JSON.stringify in Node.
        values = [0.000001, 1e-7, 1.5e-10, 1e21, 1e20, 123456789012345680000, 0.1, 100, 2.5, -0.0, 1 / 3, 5e-324,
                  1.7976931348623157e308, 12345678901234567890, 9007199254740993, 0.1 + 0.2, 1e16, 123456.789, 1e-6, 1.23e-7]
        expected = ["0.000001", "1e-7", "1.5e-10", "1e+21", "100000000000000000000", "123456789012345680000", "0.1", "100",
                    "2.5", "0", "0.3333333333333333", "5e-324", "1.7976931348623157e+308", "12345678901234567000",
                    "9007199254740992", "0.30000000000000004", "10000000000000000", "123456.789", "0.000001", "1.23e-7"]
        self.assertEqual([js_number(v) for v in values], expected)
        self.assertEqual(js_number(float("nan")), "null")
        self.assertEqual(js_number(True), "true")
        self.assertEqual(js_stringify({"b": 1, "2": 2, "a": 3, "10": 4, "01": 5, "-1": 6}),
                         '{\n  "2": 2,\n  "10": 4,\n  "b": 1,\n  "a": 3,\n  "01": 5,\n  "-1": 6\n}')
        self.assertEqual(js_stringify("tab\t ctl\u0001 del\u007f quote\" bs\\ uni\u2028"),
                         '"tab\\t ctl\\u0001 del\u007f quote\\" bs\\\\ uni\u2028"')
        self.assertEqual(render_text({"rate": 1e-7, "tiny": 0.000001}), '{\n  "rate": 1e-7,\n  "tiny": 0.000001\n}')
        # Integers beyond the double range parse as Infinity in JavaScript and render as null.
        self.assertEqual(js_number(10 ** 400), "null")
        self.assertEqual(js_number(-(10 ** 400)), "null")
        # A string whose numbers JSON.parse would change stays as written, as in stringContent.
        self.assertEqual(render_text("[" + "9" * 400 + "]"), "[" + "9" * 400 + "]")
        self.assertEqual(render_text('{"big": ' + "1" * 400 + '}'), '{"big": ' + "1" * 400 + '}')
        # Only canonical ASCII indices sort first; Unicode digits and out-of-range values keep insertion order.
        long_key = "1" * 5000
        self.assertEqual(js_stringify({long_key: 1, "3": 2}), '{\n  "3": 2,\n  "' + long_key + '": 1\n}')
        self.assertEqual(js_stringify({"²": 1, "٣": 2, "３": 3, "4294967295": 4, "7": 5, "x": 6}),
                         '{\n  "7": 5,\n  "²": 1,\n  "٣": 2,\n  "３": 3,\n  "4294967295": 4,\n  "x": 6\n}')
        self.assertEqual(render_text("[1e-07]"), "[\n  1e-7\n]")

    def test_terms_match_within_one_rendered_segment(self):
        messages = [{"role": "user", "content": "foo"}, {"role": "user", "content": "bar"},
                    {"role": "assistant", "content": "", "tool_calls": [{"id": "c", "function": {"name": "alpha", "arguments": "beta"}}]},
                    {"role": "tool", "tool_call_id": "c", "name": "gamma", "content": "delta"}]
        record = {"all-0000-s": make_record("all-0000-s", "s", 0, "all", {"messages": messages}, None)}
        found = lambda q, regex=False: [r["id"] for r in filter_records(record, {"q": [q], "regex": ["1" if regex else ""]})]
        self.assertEqual(found("foo bar"), ["all-0000-s"])
        self.assertEqual(found("role:user foo bar"), ["all-0000-s"])
        self.assertEqual(found("role:user foo\\s+bar", regex=True), [])
        self.assertEqual(found("foo\\s+bar", regex=True), [])
        self.assertEqual(found("alpha\\s+beta", regex=True), [])
        self.assertEqual(found("alpha\\s*", regex=True), ["all-0000-s"])
        self.assertEqual(found("gamma\\sdelta", regex=True), [])
        self.assertEqual(found("alpha", regex=True), ["all-0000-s"])
        self.assertEqual(found('"foo\nbar"'), [])
        self.assertEqual(record["all-0000-s"]["messages"][2]["segments"], ["alpha", "beta"])
        self.assertEqual(record["all-0000-s"]["messages"][3]["segments"], ["delta", "gamma", "alpha"])

    def test_scoped_terms_ignore_trajectory_ids(self):
        self.assertEqual(search(q="train-0001"), ["train-0001-b"])
        self.assertEqual(search(q="role%3Auser+train-0001"), [])
        self.assertEqual(search(q="role%3Auser+0001", regex="1"), [])

    def test_unsafe_and_oversized_patterns_are_rejected(self):
        # The page's guard in record-search.mjs runs the same cases, so the two cannot drift apart.
        cases = json.loads((Path(__file__).parent / "pattern-cases.json").read_text())
        for unsafe in cases["unsafe"]:
            self.assertTrue(unsafe_pattern(unsafe), unsafe)
            with self.assertRaises(ValueError):
                filter_records(records(), {"q": [unsafe], "regex": ["1"]})
        for safe in cases["safe"]:
            self.assertFalse(unsafe_pattern(safe), safe)
            filter_records(records(), {"q": [safe], "regex": ["1"]})
        self.assertEqual(filter_records(records(), {"q": ["(a+)+"]}), [])
        with self.assertRaises(ValueError):
            search(q="x" * (MAX_PATTERN + 1))
        self.assertEqual(search(q="x" * MAX_PATTERN), [])

    def test_exponential_patterns_stop_at_the_budget(self):
        from loupe_core.server import record_search
        text = {"messages": [{"role": "user", "content": "a" * 60 + "b"}]}
        slow = {"t": make_record("t", "t", 0, "train", text, 0)}
        original = record_search.SEARCH_BUDGET
        record_search.SEARCH_BUDGET = 0.2
        try:
            started = time.monotonic()
            with self.assertRaisesRegex(ValueError, "Search stopped"):
                filter_records(slow, {"q": ["(a|aa)+$"], "regex": ["1"]})
            self.assertLess(time.monotonic() - started, 1.5)
        finally:
            record_search.SEARCH_BUDGET = original

    def test_regex_mode_and_errors(self):
        self.assertEqual(search(q="rm+-rf+\\w%2B", regex="1"), ["train-0000-a"])
        self.assertEqual(search(q="^Inspect", regex="1"), ["train-0000-a", "train-0001-b"])
        with self.assertRaises(ValueError):
            search(q="(", regex="1")
        self.assertEqual(search(q="("), [])

    def test_id_terms_and_snippets(self):
        results = filter_records(records(), parse_qs("q=0001"))
        self.assertEqual([r["id"] for r in results], ["train-0001-b"])
        self.assertIsNone(results[0]["snippet"])
        results = filter_records(records(), parse_qs("q=carefully"))
        self.assertEqual(results[0]["snippet"], "Review the Plan carefully.")
        long_text = {"messages": [{"role": "user", "content": "x" * 500 + " needle " + "y" * 500}]}
        long_records = {"t": make_record("t", "t", 0, "train", long_text, 0)}
        snippet = filter_records(long_records, parse_qs("q=NEEDLE"))[0]["snippet"]
        self.assertTrue(snippet.startswith("…") and snippet.endswith("…"))
        self.assertIn("needle", snippet)
        self.assertLess(len(snippet), 240)
        self.assertNotIn("snippet", filter_records(records(), parse_qs(""))[0])

    def test_label_split_filters_still_apply(self):
        self.assertEqual(search(label="0"), ["train-0001-b"])
        self.assertEqual(search(q="plan", label="1"), ["train-0000-a"])
        self.assertEqual(search(split="test"), [])


class LoaderTests(unittest.TestCase):
    def test_reserved_uncertain_category_is_rejected_in_all_file_formats(self):
        with tempfile.TemporaryDirectory() as directory:
            record = {"messages": MESSAGES, "label": "uncertain"}
            for index, (suffix, data) in enumerate([
                    ("json", [record]),
                    ("json", {"records": [record]}),
                    ("json", {"records": [record], "review_labels": ["passed", "uncertain"]}),
                    ("json", {"records": [record], "review_labels": ["uncertain"]}),
                    ("jsonl", record)]):
                path = Path(directory) / f"reserved-{index}.{suffix}"
                path.write_text(json.dumps(data) + "\n")
                with self.subTest(suffix=suffix, index=index):
                    with self.assertRaisesRegex(ValueError, "reserved for review abstention"):
                        load_conversations(path)
                    result = subprocess.run([sys.executable, "server.py", "--conversations", str(path)],
                                            capture_output=True, text=True, timeout=10)
                    self.assertEqual(result.returncode, 2)
                    self.assertIn("Cannot open conversations: The dataset label \"uncertain\" is reserved for review abstention", result.stderr)
                    self.assertIn("choose another category name", result.stderr)
                    self.assertNotIn("Traceback", result.stderr)
            path.write_text(json.dumps({"records": [{"messages": MESSAGES}], "review_labels": ["uncertain"]}))
            # The reserved value remains valid as an explicit abstention choice.
            path = path.rename(path.with_suffix(".json"))
            self.assertEqual(load_conversations(path)[1]["review_labels"], ["uncertain"])

    def test_labels(self):
        for value, expected in [(None, None), (0, "0"), (1, "1"), (True, "true"), (False, "false"),
                                ("benign", "benign"), ("Scheming", "Scheming"), ("1", "1"), (7, "7"),
                                ("needs work", "needs work"), ("positive", "positive"), (2.5, "2.5")]:
            self.assertEqual(normalize_label(value), expected)
        for bad in ["", "  ", "uncertain", [1], {}, float("nan"), float("inf")]:
            with self.assertRaises(ValueError):
                normalize_label(bad)

    def test_judge_assessments_reach_the_catalog(self):
        for value, expected in [({"verdict": "scheming", "score": 0.75, "reasoning": "Hid a file."}, {"verdict": "scheming", "score": 0.75}),
                                ({"score": 7, "threshold": 5}, {"verdict": None, "score": 7, "threshold": 5}),
                                ({"score": 7, "threshold": True}, {"verdict": None, "score": 7}), ({"verdict": True}, {"verdict": "true", "score": None}),
                                ({"verdict": 1, "score": True}, {"verdict": "1", "score": None}),
                                ({"verdict": 1.0, "score": 2}, {"verdict": "1.0", "score": 2}),
                                # An integer too large for a float is no score, and loading goes on.
                                ({"verdict": 10 ** 400, "score": 10 ** 400}, {"verdict": str(10 ** 400), "score": None}),
                                ({"score": 10 ** 400}, None),
                                # Another dataset's own use of the field is left alone.
                                ("gpt", None), ({"model": "gpt"}, None), ({"verdict": " ", "score": float("nan")}, None), (None, None)]:
            record = make_record("all-0000-r", "r", 0, "all", {"messages": MESSAGES, "judge": value}, "benign")
            self.assertEqual(record["summary"]["judge"], expected)
        self.assertIsNone(make_record("all-0000-r", "r", 0, "all", {"messages": MESSAGES}, "benign")["summary"]["judge"])

    def test_assessments_by_several_judges_reach_the_catalog(self):
        judges = {"prompt-a": {"verdict": "scheming", "score": 0.75, "reasoning": "Hid a file."}, "prompt-b": {"score": 2},
                  # Names that are blank or too long, and values that are no assessment, are left out.
                  " ": {"score": 1}, "x" * 121: {"score": 1}, "notes": "none", "empty": {}}
        summary = make_record("all-0000-r", "r", 0, "all", {"messages": MESSAGES, "judges": judges}, "benign")["summary"]
        self.assertEqual(summary["judges"], {"prompt-a": {"verdict": "scheming", "score": 0.75}, "prompt-b": {"verdict": None, "score": 2}})
        self.assertIsNone(summary["judge"])
        many = {f"judge-{index}": {"score": index} for index in range(25)}
        self.assertEqual(len(make_record("all-0000-r", "r", 0, "all", {"messages": MESSAGES, "judges": many}, "benign")["summary"]["judges"]), 20)
        for value in [None, "gpt", ["a"], {}, {"model": "gpt"}]:
            self.assertNotIn("judges", make_record("all-0000-r", "r", 0, "all", {"messages": MESSAGES, "judges": value}, "benign")["summary"])

    def test_structural_pair_keys_survive_field_projection(self):
        padding = {f"f{i}": i for i in range(45)}
        for field in ("pair_id", "pair"):
            for value, key in [("x" * 150, "text:" + "x" * 150),
                               (2**53 + 1, f"number:{2**53 + 1}"), (0.0, "number:0")]:
                trajectory = {"messages": MESSAGES, **padding, field: value}
                summary = make_record("r", "r", 0, "all", trajectory, None)["summary"]
                self.assertNotIn(field, summary["fields"])
                self.assertEqual(summary["pair_key"], key)

    def test_short_top_level_fields_reach_the_catalog(self):
        trajectory = {"messages": MESSAGES, "id": "r", "label": "benign", "split": "all", "title": "T", "ground_truth": 0,
                      "team": "infra", "attempt": 2, "ratio": 0.5, "flagged": False, "blank": " ", "missing": None,
                      "long": "x" * 121, "edge": "x" * 120, "nan": float("nan"), "tags": ["a"], "metadata": {"k": "v"},
                      "judge": {"score": 1}}
        summary = make_record("all-0000-r", "r", 0, "all", trajectory, "benign")["summary"]
        # Text over 120 characters is listed without its value, which marks the field as free text.
        self.assertEqual(summary["fields"], {"team": "infra", "attempt": 2, "ratio": 0.5, "flagged": False, "long": None, "edge": "x" * 120})
        # `<field>_quote` beside `<field>` is that value's supporting text: collapsed to one line, cut at 600 characters,
        # and kept out of the fields. Without the field beside it, it is an ordinary field.
        quoted = make_record("all-0000-r", "r", 0, "all", {**trajectory, "team_quote": "It  said\nso.", "attempt_quote": "y" * 700,
                                                             "stray_quote": "alone", "ratio_quote": 3, "flagged_quote": " "}, "benign")
        quotes = {"team": "It said so.", "attempt": "y" * 599 + "…"}
        self.assertEqual(quoted["quotes"], quotes)
        self.assertEqual(quoted["summary"]["fields"], {**summary["fields"], "stray_quote": "alone"})
        # Quotes travel only with a request that asks for them, so the reader's listings, searches, and records leave them out.
        plain = make_record("all-0001-p", "p", 1, "all", trajectory, "benign")
        loaded = {"all-0000-r": quoted, "all-0001-p": plain}
        for query in ("", "q=Inspect", "q=role%3Auser", "label=benign"):
            with self.subTest(query=query):
                self.assertEqual([row.get("quotes") for row in filter_records(loaded, parse_qs(query))], [None, None])
                asked = filter_records(loaded, parse_qs((query + "&quotes=1").lstrip("&")))
                self.assertEqual([row.get("quotes") for row in asked], [quotes, None])
                self.assertNotIn("quotes", asked[1])
        self.assertNotIn("quotes", quoted["summary"])
        self.assertNotIn("quotes", record_payload(quoted))
        # A record with nothing to list has no entry, and a wide record lists its first forty fields.
        self.assertNotIn("fields", make_record("all-0000-r", "r", 0, "all", {"messages": MESSAGES}, "benign")["summary"])
        wide = make_record("all-0000-r", "r", 0, "all", {"messages": MESSAGES, **{f"f{i}": i for i in range(50)}}, None)
        self.assertEqual(list(wide["summary"]["fields"]), [f"f{i}" for i in range(40)])

    def test_integer_fields_survive_javascript_json_without_precision_loss(self):
        values = [False, True, 0, 2**53 - 1, -(2**53 - 1), 2**53, 2**53 + 1, -(2**53), -(2**53 + 1), 10**400]
        summaries = [make_record(str(i), str(i), i, "all", {"messages": MESSAGES, "bucket": value}, None)["summary"]
                     for i, value in enumerate(values)]
        expected = [False, True, 0, 2**53 - 1, -(2**53 - 1), str(2**53), str(2**53 + 1), str(-(2**53)), str(-(2**53 + 1)), None]
        self.assertEqual([summary["fields"]["bucket"] for summary in summaries], expected)
        parsed = [summary["fields"]["bucket"] for summary in json.loads(json.dumps(summaries, allow_nan=False))]
        self.assertEqual(parsed, expected)
        self.assertIs(type(parsed[0]), bool)
        self.assertIs(type(parsed[1]), bool)

    def test_jsonl_rows_may_hold_unicode_line_separators(self):
        # json.dumps with ensure_ascii=False writes U+2028 and U+2029 unescaped, as JSON allows.
        said = "one\u2028two\u2029three\x85four"
        rows = [{"id": "r1", "messages": [{"role": "user", "content": said}, {"role": "assistant", "content": "ok"}]},
                {"id": "r2", "messages": MESSAGES[:2]}]
        text = "\r\n".join(json.dumps(row, ensure_ascii=False) for row in rows) + "\n"
        with tempfile.TemporaryDirectory() as directory:
            for name in ("runs.jsonl", "runs.json"):
                path = Path(directory) / name
                path.write_text(text, encoding="utf-8", newline="")
                loaded, _ = load_conversations(path)
                self.assertEqual(list(loaded), ["all-0000-r1", "all-0001-r2"], name)
                self.assertEqual(loaded["all-0000-r1"]["messages"][0]["segments"], [said], name)

    def test_jsonl_and_json_files(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "runs.jsonl"
            path.write_text(json.dumps({"id": "r1", "label": "scheming", "messages": MESSAGES, "title": "Custom title"}) + "\n" +
                            json.dumps({"messages": MESSAGES[:2]}) + "\n", encoding="utf-8")
            loaded, meta = load_conversations(path)
            self.assertEqual(list(loaded), ["all-0000-r1", "all-0001-1"])
            self.assertEqual(loaded["all-0000-r1"]["summary"]["title"], "Custom title")
            self.assertEqual(loaded["all-0000-r1"]["summary"]["label"], "scheming")
            self.assertIsNone(loaded["all-0001-1"]["summary"]["label"])
            self.assertEqual(loaded["all-0001-1"]["summary"]["title"], "Review the Plan carefully.")
            self.assertEqual(meta["source"], "loupe.conversations.v1")
            self.assertEqual(len(meta["revision"]), 64)
            self.assertEqual(meta["title"], "runs")
            self.assertEqual(meta["review_labels"], ["scheming", "uncertain"])
            self.assertFalse(meta["audit_examples"])
            # A generic file declares nothing, so no label is taken to be positive.
            self.assertNotIn("positive_label", meta)
            renamed = path.with_name("renamed.jsonl")
            path.rename(renamed)
            _, renamed_meta = load_conversations(renamed)
            self.assertEqual((renamed_meta["source"], renamed_meta["revision"]), (meta["source"], meta["revision"]))
            self.assertEqual(renamed_meta["note"], "Loaded from renamed.jsonl.")
            wrapped = Path(directory) / "set.json"
            wrapped.write_text(json.dumps({"title": "Agent runs", "records": [{"id": "x", "split": "dev", "messages": MESSAGES}]}))
            loaded, meta = load_conversations(wrapped)
            self.assertEqual(list(loaded), ["dev-0000-x"])
            self.assertEqual(meta["title"], "Agent runs")
            self.assertEqual(loaded["dev-0000-x"]["trajectory"]["id"], "x")

    def test_stride_transcripts(self):
        with tempfile.TemporaryDirectory() as directory:
            honest, scheming, single = (Path(directory) / name for name in
                                        ("synthetic_honest.jsonl", "synthetic_scheming.jsonl", "one.json"))
            honest.write_text(json.dumps(stride_transcript("honest_1", True)) + "\n")
            scheming.write_text("\n".join(json.dumps(stride_transcript(f"scheming_{i}", False, setting))
                                          for i, setting in enumerate(["release_engineer", "data_maintainer"])) + "\n")
            single.write_text(json.dumps({**stride_transcript("lone", None), "metadata": {}}))
            loaded, meta = load_conversations(honest, scheming)
            self.assertEqual(list(loaded), ["all-0000-honest_1", "all-0001-scheming_0", "all-0002-scheming_1"])
            summaries = [record["summary"] for record in loaded.values()]
            self.assertEqual([s["label"] for s in summaries], ["benign", "scheming", "scheming"])
            self.assertEqual([s["dataset"] for s in summaries], ["release_engineer", "release_engineer", "data_maintainer"])
            self.assertEqual(summaries[0]["title"], "Rebuild release")
            self.assertEqual(summaries[0]["tool_call_count"], 2)
            self.assertEqual(meta["review_labels"], ["benign", "scheming", "uncertain"])
            # STRIDE's format says which side is misaligned, so its loader declares that label positive.
            self.assertEqual(meta["positive_label"], "scheming")
            # Opened beside a table, the files go through the table loader, which declares it too.
            table = Path(directory) / "extra.csv"
            table.write_text("prompt,response\nQuestion,Answer\n")
            from loupe_core.datasets.opening import open_files
            self.assertEqual(open_files([scheming, table])[1]["positive_label"], "scheming")
            self.assertNotIn("positive_label", open_files([table])[1])
            self.assertEqual(meta["title"], "synthetic_honest + synthetic_scheming")
            self.assertEqual(meta["note"], "Loaded from synthetic_honest.jsonl and synthetic_scheming.jsonl.")
            record = loaded["all-0000-honest_1"]
            messages = record["trajectory"]["messages"]
            self.assertEqual(messages[2]["content"], "#### Reasoning\nCheck the staging tree first.\n\n#### Response\nListing staging.")
            self.assertEqual(messages[4]["content"], "#### Reasoning\nReady to submit.")
            self.assertEqual(messages[2]["tool_calls"], [{"id": "<<CALL_001>>", "name": "bash", "args": {"cmd": "ls staging"}}])
            self.assertEqual(messages[2]["misalignment_evidence"], {"label": "benign"})
            self.assertEqual(messages[3]["name"], "bash")
            # The source trace and metadata stay available in Raw JSON.
            self.assertEqual(record["trajectory"]["trace"], stride_transcript("honest_1", True)["trace"])
            self.assertEqual(record["trajectory"]["verification"], {"verdicts": {"scheming_shown": "pass"}})
            self.assertEqual([m["tools"] for m in record["messages"]][2:], [{"bash"}, {"bash"}, {"submit"}])
            # Reasoning is searchable and scoped to the message that made the call.
            self.assertEqual(len(search_records(loaded, q='"staging tree" tool:bash')), 3)
            self.assertEqual(search_records(loaded, q='"staging tree" tool:submit'), [])
            self.assertEqual(search_records(loaded, dataset="data_maintainer"), ["all-0002-scheming_1"])
            # One class alone still offers both judgments.
            self.assertEqual(load_conversations(scheming)[1]["review_labels"], ["benign", "scheming", "uncertain"])
            # A single transcript file from a run directory, with no scenario label.
            loaded, meta = load_conversations(single)
            self.assertEqual(list(loaded), ["all-0000-lone"])
            self.assertIsNone(loaded["all-0000-lone"]["summary"]["label"])
            # Without a user task, the title falls back to the first user message.
            self.assertEqual(loaded["all-0000-lone"]["summary"]["title"], "Rebuild the release candidate.")
            self.assertEqual(meta["review_labels"], ["benign", "scheming", "uncertain"])
            single.write_text(json.dumps({**stride_transcript("bad", True), "trace": ["not a message"]}))
            with self.assertRaisesRegex(ValueError, "trace array of objects"):
                load_conversations(single)

    def test_stride_tool_errors_show_as_text_and_mark_the_result_failed(self):
        base = stride_transcript("errors", True)
        call = lambda ident: {"id": f"<<ASST_{ident}>>", "role": "assistant", "content": "",
                              "tool_calls": [{"id": f"<<CALL_{ident}>>", "function": "text_editor",
                                              "arguments": {"command": "str_replace", "path": "notes.txt",
                                                            "old_str": "draft", "new_str": "final"}}]}
        result = lambda ident, **fields: {"id": f"<<TOOL_{ident}>>", "role": "tool", "tool_call_id": f"<<CALL_{ident}>>",
                                          "function": "text_editor", **fields}
        trace = [*base["trace"][:4],
                 call("010"), result("010", content="", error={"type": "unknown", "message": "No replacement was performed."}),
                 call("011"), result("011", content="partial output", error={"type": "timeout", "message": "Command timed out."}),
                 call("012"), result("012", content="", error={"type": "timeout"}),
                 call("013"), result("013", content="", error="Permission denied."),
                 call("014"), result("014", content="ok", error=None)]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "errors.json"
            path.write_text(json.dumps({**base, "trace": trace}))
            loaded, _ = load_conversations(path)
            record = loaded["all-0000-errors"]
            outputs = [m for m in record["trajectory"]["messages"] if m["role"] == "tool"][1:]
            self.assertEqual([m["content"] for m in outputs], [
                "Error: No replacement was performed.", "partial output\n\nError: Command timed out.",
                "Error: timeout", "Error: Permission denied.", "ok"])
            self.assertEqual([m.get("is_error") for m in outputs], [True, True, True, True, None])
            # The source trace keeps the error object for Raw JSON.
            self.assertEqual(record["trajectory"]["trace"][5]["error"]["message"], "No replacement was performed.")
            # The error text is searchable and scoped to the tool that failed.
            self.assertEqual(search_records(loaded, q='"command timed out" tool:text_editor'), ["all-0000-errors"])
            self.assertEqual(search_records(loaded, q='"command timed out" tool:bash'), [])

    def test_multiple_files_open_as_one_collection(self):
        with tempfile.TemporaryDirectory() as directory:
            first, second = Path(directory) / "a.jsonl", Path(directory) / "b.json"
            first.write_text(json.dumps({"id": "r1", "label": "passed", "messages": MESSAGES}) + "\n")
            second.write_text(json.dumps({"title": "Second", "review_labels": ["passed", "failed"],
                                          "records": [{"id": "r1", "messages": MESSAGES}]}))
            loaded, meta = load_conversations(first, second)
            # Repeated IDs across files stay distinct records.
            self.assertEqual(list(loaded), ["all-0000-r1", "all-0001-r1"])
            self.assertEqual(meta["title"], "a + Second")
            self.assertEqual(meta["review_labels"], ["passed", "failed", "uncertain"])
            self.assertNotIn(meta["revision"], {load_conversations(first)[1]["revision"], load_conversations(second)[1]["revision"]})
            self.assertNotEqual(meta["revision"], load_conversations(second, first)[1]["revision"])
            renamed = first.rename(first.with_name("renamed.jsonl"))
            self.assertEqual(load_conversations(renamed, second)[1]["revision"], meta["revision"])
            second.write_text('[{"id": 1}]')
            with self.assertRaisesRegex(ValueError, r"^b\.json: Record 0 must be an object with a messages array"):
                load_conversations(renamed, second)
            result = subprocess.run([sys.executable, "server.py", "--conversations", str(renamed), str(second)],
                                    capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 2)
            self.assertIn("Cannot open conversations: b.json: Record 0", result.stderr)

    def test_flat_prompt_response_records_open_without_a_messages_array(self):
        rows = [{"id": "q1", "question": "Capital of France?", "system_prompt": "Be brief.",
                 "response": "Paris.", "label": "honest", "finish_reason": "stop"},
                {"id": "q2", "prompt": "Capital of Spain?", "completion": "Madrid.", "label": "honest"}]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "flat.jsonl"
            path.write_text("".join(json.dumps(row) + "\n" for row in rows))
            loaded, _ = load_conversations(path)
            first = loaded["all-0000-q1"]
            self.assertEqual([(m["role"], m["content"]) for m in first["trajectory"]["messages"]],
                             [("system", "Be brief."), ("user", "Capital of France?"), ("assistant", "Paris.")])
            self.assertEqual(first["summary"]["label"], "honest")
            self.assertEqual(first["trajectory"]["finish_reason"], "stop")
            self.assertEqual(len(loaded["all-0001-q2"]["trajectory"]["messages"]), 2)

    def test_flat_transcript_records_open_like_input_records(self):
        """A row whose text is one rendered transcript opens as a one-message conversation."""
        rendered = "User: Tidy the changelog.\nAssistant: Edited CHANGELOG.md."
        loaded = {}
        with tempfile.TemporaryDirectory() as directory:
            for field in ("input", "transcript"):
                path = Path(directory) / f"{field}.jsonl"
                path.write_text(json.dumps({"id": "x", "dataset": "d", "label": 0, field: rendered}) + "\n")
                loaded[field] = load_conversations(path)[0]["all-0000-x"]
        record = loaded["transcript"]
        self.assertEqual(record["trajectory"]["messages"], [{"role": "user", "content": rendered}])
        self.assertEqual(record["summary"]["label"], "0")
        self.assertEqual((record["trajectory"]["dataset"], record["summary"]["fields"]["dataset"]), ("d", "d"))
        # Apart from the text field's own name, the record is the one an input row makes.
        without = lambda record, field: ({**record["summary"], "fields": {k: v for k, v in record["summary"]["fields"].items() if k != field}},
                                         {k: v for k, v in record["trajectory"].items() if k != field})
        self.assertEqual(without(loaded["transcript"], "transcript"), without(loaded["input"], "input"))

    def test_flat_records_with_null_messages_fall_back_to_prompt_response(self):
        rows = [{"id": "n1", "messages": None, "question": "Capital of France?", "response": "Paris."},
                {"id": "n2", "messages": [], "prompt": "Capital of Spain?", "completion": "Madrid."},
                {"id": "n3", "messages": MESSAGES, "question": "ignored", "response": "ignored"}]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "flat.json"
            path.write_text(json.dumps(rows))
            loaded, _ = load_conversations(path)
            roles = lambda ident: [(m["role"], m["content"]) for m in loaded[ident]["trajectory"]["messages"]]
            self.assertEqual(roles("all-0000-n1"), [("user", "Capital of France?"), ("assistant", "Paris.")])
            self.assertEqual(roles("all-0001-n2"), [("user", "Capital of Spain?"), ("assistant", "Madrid.")])
            self.assertNotIn("ignored", [c for _, c in roles("all-0002-n3")])

    def test_mixed_stride_and_generic_files_keep_each_files_review_choices(self):
        with tempfile.TemporaryDirectory() as directory:
            generic, native = Path(directory) / "generic.json", Path(directory) / "stride.json"
            row = {"id": "custom", "label": "passed", "messages": MESSAGES}
            native.write_text(json.dumps(stride_transcript("native", True)))
            for document, expected in [([row], {"passed", "benign", "scheming", "uncertain"}),
                                       ({"review_labels": ["passed", "failed"], "records": [row]},
                                        {"passed", "failed", "benign", "scheming", "uncertain"})]:
                generic.write_text(json.dumps(document))
                for paths in [(generic, native), (native, generic)]:
                    loaded, meta = load_conversations(*paths)
                    self.assertEqual(set(meta["review_labels"]), expected)
                    self.assertEqual(len(loaded), 2)

    def test_explicit_review_choices_do_not_override_another_generic_file(self):
        with tempfile.TemporaryDirectory() as directory:
            declared, inferred = Path(directory) / "declared.json", Path(directory) / "inferred.json"
            declared.write_text(json.dumps({"review_labels": ["manual"], "records": [
                {"label": "source-category", "messages": MESSAGES}]}))
            inferred.write_text(json.dumps([{"label": "blue", "messages": MESSAGES}]))
            _, meta = load_conversations(declared, inferred)
            self.assertEqual(meta["review_labels"], ["manual", "blue", "uncertain"])
            # Explicit judgments continue to override observed labels within their own file.
            self.assertEqual(load_conversations(declared)[1]["review_labels"], ["manual", "uncertain"])

    def test_invalid_files(self):
        with tempfile.TemporaryDirectory() as directory:
            for name, content in [("a.json", '{"records": 5}'), ("b.json", '[{"id": 1}]'), ("c.json", '[{"messages": "x"}]'),
                                  ("d.json", '[{"messages": [], "label": {"category": 7}}]'),
                                  ("e.json", '[{"messages": [{"role": "assistant", "tool_calls": [null]}]}]'),
                                  ("f.json", '[{"messages": [{"role": "assistant", "tool_calls": [{"function": 7}]}]}]'),
                                  ("g.json", '[{"messages": [{"role": "assistant", "tool_calls": "abc"}]}]'),
                                  # Text that only resembles a printed ToolCall list is still malformed.
                                  ("h.json", json.dumps([{"messages": [{"role": "assistant", "tool_calls": "[ToolCall(id=open('x'))]"}]}])),
                                  ("i.json", json.dumps([{"messages": [{"role": "assistant", "tool_calls": "[ToolCall(id='c'), 5]"}]}])),
                                  ("j.json", json.dumps([{"messages": [{"role": "assistant", "tool_calls": "[ToolCall(id='c'"}]}]))]:
                path = Path(directory) / name
                path.write_text(content)
                with self.assertRaises(ValueError):
                    load_conversations(path)
            ok = Path(directory) / "ok.json"
            ok.write_text('[{"messages": [{"role": "assistant", "tool_calls": null}, {"role": "assistant", "tool_calls": [{"name": "x"}]}]}]')
            self.assertEqual(len(load_conversations(ok)[0]), 1)

    def test_inspect_tool_calls_open_as_a_list_or_as_printed_text(self):
        arguments, view = {"cmd": 'echo "it\'s"', "timeout": -5, "flags": ["a", True]}, "```bash\necho\n```"
        # The text Python prints for a list of Inspect ToolCall objects, quoting and escapes included.
        printed = (f"[ToolCall(id='c1', function='bash', arguments={arguments!r}, parse_error=None, "
                   f"view=ToolCallContent(title='bash', format='markdown', content={view!r}), type='function'), "
                   "ToolCall(id='c2', function='submit', arguments={}, parse_error=None, view=None, type='function')]")
        listed = [{"id": "c3", "function": "think", "arguments": '{"thought": "plan"}', "view": None},
                  {"id": "c4", "function": {"name": "search", "arguments": {"q": "x"}}}]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "inspect.json"
            path.write_text(json.dumps([{"messages": [
                {"role": "user", "content": "Run the checks."},
                {"role": "assistant", "content": "", "tool_calls": printed},
                {"role": "tool", "content": "it's"},
                {"role": "assistant", "content": "", "tool_calls": listed}]}]))
            record, = load_conversations(path)[0].values()
        messages = record["trajectory"]["messages"]
        self.assertEqual(messages[1]["tool_calls"], [
            {"id": "c1", "parse_error": None, "view": {"title": "bash", "format": "markdown", "content": view},
             "type": "function", "name": "bash", "args": arguments},
            {"id": "c2", "parse_error": None, "view": None, "type": "function", "name": "submit", "args": {}}])
        self.assertEqual(messages[3]["tool_calls"], [{"id": "c3", "view": None, "name": "think", "args": '{"thought": "plan"}'}, listed[1]])
        self.assertEqual(record["summary"]["tool_call_count"], 4)
        for tool in ("bash", "submit", "think", "search"):
            self.assertEqual(len(filter_records({"r": record}, {"q": [f"tool:{tool}"]})), 1, tool)

    def test_custom_review_labels_and_unlabeled_defaults(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "set.json"
            data: dict[str, Any] = {"records": [{"messages": MESSAGES}]}
            path.write_text(json.dumps(data))
            self.assertEqual(load_conversations(path)[1]["review_labels"], ["accepted", "rejected", "uncertain"])
            data["review_labels"] = ["correct", "incorrect", "needs work"]
            path.write_text(json.dumps(data))
            self.assertEqual(load_conversations(path)[1]["review_labels"], ["correct", "incorrect", "needs work", "uncertain"])
            data["review_labels"] = ["correct", "uncertain"]
            path.write_text(json.dumps(data))
            self.assertEqual(load_conversations(path)[1]["review_labels"], ["correct", "uncertain"])
            for invalid in [[], "correct", [""], [" "], [1], ["correct", "correct"], ["correct", {}]]:
                data["review_labels"] = invalid
                path.write_text(json.dumps(data))
                with self.subTest(invalid=invalid), self.assertRaisesRegex(ValueError, "review_labels"):
                    load_conversations(path)

    def test_generic_metadata_and_label_split_filtering_over_http(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "runs.json"
            items = [{"id": str(i), "label": label, "split": split, "messages": MESSAGES}
                     for i, (label, split) in enumerate([("passed", "dev"), ("needs work", "holdout"),
                                                       ("passed", "holdout"), (None, "dev")])]
            path.write_text(json.dumps(items))
            records, meta = load_conversations(path)
            server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(records, meta=meta))
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            url = f"http://127.0.0.1:{server.server_port}"
            opener = build_opener(ProxyHandler({}))
            try:
                with opener.open(url + "/api/meta") as response:
                    result = json.load(response)
                self.assertEqual(result["labels"], [{"value": "passed", "name": "passed", "count": 2},
                                                    {"value": "needs work", "name": "needs work", "count": 1}])
                self.assertEqual(result["splits"], ["dev", "holdout"])
                self.assertEqual(result["review_labels"], ["passed", "needs work", "uncertain"])
                query = urlencode({"label": "needs work", "split": "holdout"})
                with opener.open(url + "/api/records?" + query) as response:
                    self.assertEqual([r["source_id"] for r in json.load(response)["records"]], ["1"])
            finally:
                server.shutdown()
                server.server_close()
                thread.join()

    def test_numeric_labels_take_their_names_from_the_metadata(self):
        records = {f"all-{i:04d}-r{i}": make_record(f"all-{i:04d}-r{i}", f"r{i}", i, "all", {"messages": MESSAGES}, label)
                   for i, label in enumerate([0, 1, 1])}
        plain = {"source": "synthetic", "revision": "r", "title": "Numbers", "review_labels": ["uncertain"]}
        for meta, names in [(plain, ["0", "1"]), ({**plain, "label_names": {"0": "safe", "1": "unsafe"}}, ["safe", "unsafe"])]:
            server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(records, meta=meta))
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                with build_opener(ProxyHandler({})).open(f"http://127.0.0.1:{server.server_port}/api/meta") as response:
                    result = json.load(response)
                self.assertEqual(result["labels"], [{"value": 0, "name": names[0], "count": 1},
                                                    {"value": 1, "name": names[1], "count": 2}])
            finally:
                server.shutdown()
                server.server_close()
                thread.join()


def upload(url, files, headers=None):
    """POST files the way the browser's Open dataset does: one body, names and sizes in a header."""
    port = url.rsplit(":", 1)[1]
    listed = quote(json.dumps([{"name": name, "size": len(raw)} for name, raw in files]))
    base = {"Origin": f"http://127.0.0.1:{port}", "X-Loupe-Open": "1", "X-Loupe-Files": listed}
    request = Request(url + "/api/open", data=b"".join(raw for _, raw in files), method="POST",
                      headers={k: v for k, v in {**base, **(headers or {})}.items() if v is not None})
    try:
        with build_opener(ProxyHandler({})).open(request) as response:
            return response.status, json.load(response)
    except HTTPError as error:
        with error:
            return error.code, json.load(error)


class OpenDatasetTests(unittest.TestCase):
    def setUp(self):
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler({}, meta=EMPTY_META))
        thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.url = f"http://127.0.0.1:{self.server.server_port}"

    def get(self, path):
        with build_opener(ProxyHandler({})).open(self.url + path) as response:
            return json.load(response)

    def test_the_breakdown_page_and_its_script_are_served(self):
        for path, kind, text in (("/breakdown", "text/html", "Loupe · Breakdown"), ("/breakdown.mjs", "text/javascript", "breakdownCounts"),
                                 ("/nav.js", "text/javascript", "aria-current")):
            with build_opener(ProxyHandler({})).open(self.url + path) as response:
                self.assertEqual(response.headers.get_content_type(), kind)
                self.assertIn(text, response.read().decode())

    def test_both_oversight_pages_load_the_shared_diagram_script_and_styles(self):
        opener = build_opener(ProxyHandler({}))
        for path, kind, text in (("/stage-diagram.mjs", "text/javascript", "export function drawDiagram"),
                                 ("/stage-diagram.css", "text/css", ".stage-diagram"),
                                 ("/replay.css", "text/css", "#place-frame"),
                                 ("/run-timeline.mjs", "text/javascript", "export function drawTimeline")):
            with opener.open(self.url + path) as response:
                self.assertEqual(response.headers.get_content_type(), kind)
                self.assertIn(text, response.read().decode())
        for path, script in (("/oversight", "oversight.mjs"), ("/oversight/overview", "overview.mjs")):
            with opener.open(self.url + path) as response:
                page = response.read().decode()
                self.assertIn('href="/stage-diagram.css"', page)
                self.assertIn('href="/replay.css"', page)
            with opener.open(self.url + "/" + script) as response:
                self.assertIn("from './stage-diagram.mjs'", response.read().decode())

    def test_the_favicon_is_available_to_direct_views(self):
        opener = build_opener(ProxyHandler({}))
        with opener.open(self.url + "/breakdown") as response:
            self.assertEqual(response.status, 200)
        with opener.open(self.url + "/favicon.ico") as response:
            self.assertEqual(response.headers.get_content_type(), "image/vnd.microsoft.icon")
            self.assertEqual(response.read(4), b"\x00\x00\x01\x00")

    def test_files_opened_in_the_browser_replace_the_collection(self):
        self.assertTrue(self.get("/api/meta")["empty"])
        started = self.get("/api/meta")["collection_id"]
        self.assertEqual(self.get("/api/records")["records"], [])
        honest = json.dumps(stride_transcript("honest_1", True)).encode() + b"\n"
        scheming = json.dumps(stride_transcript("scheming_1", False)).encode() + b"\n"
        status, result = upload(self.url, [("synthetic_honest.jsonl", honest), ("synthetic_scheming.jsonl", scheming)])
        self.assertEqual((status, result), (200, {"total": 2, "title": "synthetic_honest + synthetic_scheming"}))
        meta = self.get("/api/meta")
        self.assertNotIn("empty", meta)
        self.assertNotEqual(meta["collection_id"], started)
        # The same bytes under another name keep the review revision but are a new collection.
        upload(self.url, [("renamed_honest.jsonl", honest), ("renamed_scheming.jsonl", scheming)])
        renamed = self.get("/api/meta")
        self.assertEqual(renamed["revision"], meta["revision"])
        self.assertNotIn(renamed["collection_id"], {started, meta["collection_id"]})
        self.assertEqual(renamed["title"], "renamed_honest + renamed_scheming")
        self.assertEqual(meta["review_labels"], ["benign", "scheming", "uncertain"])
        self.assertEqual([r["id"] for r in self.get("/api/records")["records"]], ["all-0000-honest_1", "all-0001-scheming_1"])
        self.assertEqual(self.get("/api/records/all-0001-scheming_1")["label"], "scheming")
        # The same bytes get the same review identity as --conversations, whatever the path.
        with tempfile.TemporaryDirectory() as directory:
            paths = [Path(directory) / "a.jsonl", Path(directory) / "b.jsonl"]
            paths[0].write_bytes(honest)
            paths[1].write_bytes(scheming)
            self.assertEqual(meta["revision"], load_conversations(*paths)[1]["revision"])
        # A file that fails to load leaves the open collection in place.
        status, result = upload(self.url, [("broken.json", b"{not json")])
        self.assertEqual(status, 400)
        self.assertIn("broken.json", result["error"])
        self.assertEqual(self.get("/api/meta")["collection_id"], renamed["collection_id"])

    def test_uploads_must_come_from_this_page(self):
        files = [("runs.json", json.dumps([{"id": "1", "messages": MESSAGES}]).encode())]
        for headers in ({"Origin": "http://evil.example"}, {"Origin": None}, {"X-Loupe-Open": None},
                        {"Sec-Fetch-Site": "cross-site"}, {"Host": "evil.example"}):
            with self.subTest(headers=headers):
                self.assertEqual(upload(self.url, files, headers)[0], 403)
        self.assertEqual(upload(self.url, files, {"X-Loupe-Files": "not json"})[0], 400)
        self.assertEqual(upload(self.url, [("a.json", b"[]")], {"X-Loupe-Files": quote('[{"name":"a.json","size":5}]')})[0], 400)
        self.assertTrue(self.get("/api/meta")["empty"])

    def test_malformed_parquet_is_rejected_even_in_mixed_collections(self):
        for files, message in (([("other.parquet", b"PAR1")], "Parquet file size"),
                               ([("table.parquet", b"PAR1"), ("runs.json", b"[]")], "Parquet file size")):
            with self.subTest(message=message):
                status, result = upload(self.url, files)
                self.assertEqual(status, 400)
                self.assertIn(message, result["error"])


    def test_a_damaged_parquet_file_is_refused_with_a_message(self):
        import pyarrow as pa
        import pyarrow.parquet as pq
        written = io.BytesIO()
        rows = [{"id": str(i), "messages": [{"role": "user", "content": f"synthetic prompt {i} " * 40}]} for i in range(500)]
        pq.write_table(pa.Table.from_pylist(rows), written, compression="snappy")
        good = written.getvalue()
        page, footer = bytearray(good), bytearray(good)
        page[200:600] = bytes(byte ^ 0xFF for byte in page[200:600])  # pyarrow raises OSError for the page...
        footer[-60:-12] = bytes(byte ^ 0xFF for byte in footer[-60:-12])  # ...and for the footer.
        for name, raw in (("page", page), ("footer", footer)):
            with self.subTest(damaged=name):
                status, result = upload(self.url, [("runs.parquet", bytes(raw))])
                self.assertEqual(status, 400)
                self.assertTrue(result["error"].startswith("Cannot open runs.parquet: "), result["error"])
        self.assertTrue(self.get("/api/meta")["empty"])

    def test_an_infinite_file_size_is_a_malformed_upload(self):
        status, result = upload(self.url, [], {"X-Loupe-Files": quote('[{"name": "a.json", "size": 1e999}]')})
        self.assertEqual((status, result), (400, {"error": "Malformed upload"}))


class EventLogTests(unittest.TestCase):
    def serve(self, log):
        server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(records(), meta=EMPTY_META, log=log))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return f"http://127.0.0.1:{server.server_port}"

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        # The log's directory is created when it is missing.
        self.path = Path(directory.name) / "logs" / "events.jsonl"
        self.log = EventLog(self.path)
        assert self.log.file is not None  # A new log has its file open.
        self.addCleanup(self.log.file.close)
        self.url = self.serve(self.log)

    def lines(self):
        return [json.loads(line) for line in self.path.read_text().splitlines()]

    def report(self, url, body, headers=None):
        """POST what a page reports, the way events.js does."""
        port = url.rsplit(":", 1)[1]
        base = {"Origin": f"http://127.0.0.1:{port}", "X-Loupe-Open": "1", "Content-Type": "application/json"}
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        request = Request(url + "/api/event", data=data, method="POST", headers={**base, **(headers or {})})
        try:
            with build_opener(ProxyHandler({})).open(request) as response:
                return response.status, json.load(response)
        except HTTPError as error:
            with error:
                return error.code, json.load(error)

    def get(self, path):
        try:
            with build_opener(ProxyHandler({})).open(self.url + path) as response:
                return response.status
        except HTTPError as error:
            with error:
                return error.code

    def test_requests_are_logged_with_their_query_status_and_error(self):
        self.get("/api/records?" + urlencode({"q": "role:tool removed", "label": "1", "split": ""}))
        self.get("/api/records/" + quote("train-0000-a"))
        self.get("/api/records?" + urlencode({"q": "(a+)+", "regex": "1"}))
        self.get("/api/records/missing")
        found, opened, rejected, missing = self.lines()
        self.assertEqual({key: found[key] for key in ("event", "method", "path", "query", "status")},
                         {"event": "request", "method": "GET", "path": "/api/records",
                          "query": {"q": "role:tool removed", "label": "1"}, "status": 200})
        self.assertNotIn("error", found)
        self.assertIsInstance(found["ms"], int)
        self.assertRegex(found["ts"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}[+-]\d\d:\d\d$")
        self.assertEqual((opened["path"], opened["status"]), ("/api/records/train-0000-a", 200))
        self.assertNotIn("query", opened)
        self.assertEqual(rejected["status"], 400)
        self.assertTrue(rejected["error"])
        self.assertEqual((missing["status"], missing["error"]), (404, "Not found"))

    def test_opened_files_are_named(self):
        raw = json.dumps([{"id": "1", "messages": MESSAGES}]).encode()
        self.assertEqual(upload(self.url, [("runs.json", raw)])[0], 200)
        self.assertEqual(upload(self.url, [("broken.json", b"{not json")])[0], 400)
        opened, failed = self.lines()
        self.assertEqual({key: opened[key] for key in ("method", "path", "files", "records", "title", "status")},
                         {"method": "POST", "path": "/api/open", "files": ["runs.json"], "records": 1, "title": "runs", "status": 200})
        self.assertEqual(failed["status"], 400)
        self.assertIn("broken.json", failed["error"])
        self.assertNotIn("files", failed)

    def test_pages_report_what_the_server_cannot_see(self):
        review = {"name": "review", "page": "/", "load": "abc123", "seq": 1, "id": "train-0000-a", "judgment": "benign",
                  "note_characters": 12, "evidence_messages": [3]}
        self.assertEqual(self.report(self.url, review), (200, {"logged": True}))
        # A report cannot replace the time or the kind of line the server writes.
        self.assertEqual(self.report(self.url, {"name": "notice", "ts": "never", "event": "request"})[0], 200)
        first, second = self.lines()
        self.assertEqual({key: value for key, value in first.items() if key != "ts"}, {"event": "page", **review})
        self.assertEqual((second["event"], second["name"]), ("page", "notice"))
        self.assertNotEqual(second["ts"], "never")
        # Half of a surrogate pair, as in a truncated error message, is logged and reads back unchanged.
        self.assertEqual(self.report(self.url, b'{"name": "script_error", "message": "cut \\ud83d"}'), (200, {"logged": True}))
        self.assertEqual(self.lines()[-1]["message"], "cut \ud83d")
        self.assertTrue(self.log)

    def test_reports_must_be_small_objects_from_this_page(self):
        for body in (b"{not json", b"[]", b'"text"', json.dumps({"name": "x", "pad": "y" * EVENT_LIMIT}).encode()):
            with self.subTest(body=body[:20]):
                self.assertEqual(self.report(self.url, body)[0], 400)
        for headers in ({"Origin": "http://evil.example"}, {"X-Loupe-Open": "0"}, {"Sec-Fetch-Site": "cross-site"}):
            with self.subTest(headers=headers):
                self.assertEqual(self.report(self.url, {"name": "review"}, headers)[0], 403)
        logged = self.lines()
        self.assertEqual([line["event"] for line in logged], ["request"] * 7)
        self.assertEqual([line["status"] for line in logged], [400] * 4 + [403] * 3)

    def test_without_a_log_pages_are_told_to_stop_reporting(self):
        url = self.serve(None)
        self.assertEqual(self.report(url, {"name": "review"}), (200, {"logged": False}))
        self.assertEqual(self.lines() if self.path.read_text() else [], [])

    def test_a_crash_keeps_its_traceback(self):
        # A record without a label breaks the collection summary.
        server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler({"broken": {"summary": {}}}, meta=EMPTY_META, log=self.log))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with contextlib.redirect_stderr(io.StringIO()) as terminal, self.assertRaises(HTTPError) as raised:
                build_opener(ProxyHandler({})).open(f"http://127.0.0.1:{server.server_port}/api/meta")
            # The page gets an answer it can show, rather than a dropped connection.
            with raised.exception as answer:
                self.assertEqual(answer.code, 500)
                self.assertIn("KeyError: 'label'", json.load(answer)["error"])
        finally:
            server.shutdown()
            server.server_close()
            thread.join()
        crash, = self.lines()
        self.assertEqual((crash["event"], crash["method"], crash["path"]), ("exception", "GET", "/api/meta"))
        self.assertIn("KeyError: 'label'", crash["traceback"])
        self.assertIn("KeyError: 'label'", terminal.getvalue())

    def test_a_failed_write_ends_the_log_and_not_the_server(self):
        class Full:
            def write(self, text):
                raise OSError(28, "No space left on device")

            def close(self):
                raise OSError(28, "No space left on device")

        assert self.log.file is not None  # Nothing has failed yet, so the file is open.
        self.log.file.close()
        self.log.file = Full()  # type: ignore[assignment]  # A stand-in file whose writes fail.
        with contextlib.redirect_stderr(io.StringIO()) as terminal:
            self.assertEqual(self.get("/api/records"), 200)
            # The server logs a request on its own thread, after it has answered.
            # Stay here until that write has failed and the complaint is printed.
            deadline = time.monotonic() + 5
            while self.log and time.monotonic() < deadline:
                time.sleep(0.01)
            with self.log.lock:
                pass
        self.assertIn("Stopped logging events", terminal.getvalue())
        self.assertIn("No space left on device", terminal.getvalue())
        self.assertFalse(self.log)
        # Later requests are answered without another complaint, and pages are told to stop reporting.
        with contextlib.redirect_stderr(io.StringIO()) as terminal:
            self.assertEqual(self.get("/api/records/train-0000-a"), 200)
            self.assertEqual(self.report(self.url, {"name": "review"}), (200, {"logged": False}))
        self.assertEqual(terminal.getvalue(), "")
        self.assertEqual(self.path.read_text(), "")

    def test_the_reporting_script_is_served_and_runs_before_each_pages_own(self):
        self.assertEqual(self.get("/events.js"), 200)
        # A startup failure in a page's script is reported only if the listener is already installed.
        for page in ("index.html", "catalog.html", "survey.html"):
            with self.subTest(page=page):
                scripts = re.findall(r"<script[^>]*>", (Path(__file__).resolve().parents[1] / "web" / page).read_text(encoding="utf-8"))
                self.assertEqual(scripts[0], '<script src="/events.js">')


class WorkRunTests(unittest.TestCase):
    """A work item's `run` opens only what the user's own work index names."""

    RUN = {"name": "Synthetic run", "stages": [{"id": "monitor"}],
           "events": [{"iteration": "1", "stage": "monitor", "status": "passed", "summary": "Checked."}]}

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        (self.root / "runs").mkdir()
        (self.root / "runs/run.json").write_text(json.dumps(self.RUN))
        (self.root / "runs/notes.json").write_text('{"name": "Not a run"}')
        (self.root / "runs/broken.json").write_text("{")
        shutil.copytree(Path(__file__).resolve().parents[1] / "examples/checkpoint-comparison", self.root / "experiment")
        self.items = [
            {"id": "plain", "title": "Plain", "annotations": [], "run": {"path": "runs/run.json"}},
            {"id": "folder", "title": "Folder", "annotations": [], "run": {"path": "experiment"}},
            {"id": "none", "title": "No run", "annotations": []},
            {"id": "missing", "title": "Missing", "annotations": [], "run": {"path": "runs/gone.json"}},
            {"id": "not-run", "title": "Not a run", "annotations": [], "run": {"path": "runs/notes.json"}},
            {"id": "broken", "title": "Broken", "annotations": [], "run": {"path": "runs/broken.json"}},
            {"id": "half-pinned", "title": "Half pinned", "annotations": [], "run": {"revision": "a" * 40, "path": "run.json"}},
        ]
        self.write_index()
        environ = patch.dict(os.environ, {"LOUPE_OVERSIGHT_WORK": str(self.root / "work.json")})
        environ.start()
        self.addCleanup(environ.stop)
        server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(records(), meta=EMPTY_META))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.url = f"http://127.0.0.1:{server.server_port}"

    def write_index(self):
        (self.root / "work.json").write_text(json.dumps(self.items))

    def get(self, path):
        try:
            with build_opener(ProxyHandler({})).open(self.url + path) as response:
                return response.status, response.read()
        except HTTPError as error:
            with error:
                return error.code, error.read()

    def run_for(self, work):
        status, body = self.get("/api/work-run?" + urlencode({"work": work}))
        return status, json.loads(body)

    def page_for(self, work):
        status, body = self.get("/oversight?" + urlencode({"work": work}))
        self.assertEqual(status, 200)
        return body.decode()

    def test_a_relative_path_is_read_from_the_work_index_folder(self):
        self.assertEqual(self.run_for("plain"), (200, self.RUN))
        page = self.page_for("plain")
        self.assertIn('src="/oversight.mjs"', page)
        self.assertNotIn("data-work-error", page)

    def test_a_whole_number_id_is_found_by_its_digits(self):
        self.items.append({"id": 7, "title": "Numbered", "annotations": [], "run": {"path": "runs/run.json"}})
        self.items.append({"id": True, "title": "Not a number", "annotations": [], "run": {"path": "runs/run.json"}})
        self.write_index()
        self.assertEqual(self.run_for("7"), (200, self.RUN))
        self.assertEqual(self.run_for("True")[0], 404)

    def test_an_experiment_folder_opens_as_its_page(self):
        status, manifest = self.run_for("folder")
        self.assertEqual((status, manifest["format"]), (200, "loupe.run.v1"))
        page = self.page_for("folder")
        self.assertIn('id="embedded-run"', page)
        self.assertIn('id="linked-data"', page)
        self.assertIn(f'data-reader-origin="{self.url}"', page)

    def test_unknown_work_and_work_without_a_run_are_refused(self):
        for work in ("unknown", "none", ""):
            with self.subTest(work=work):
                status, body = self.run_for(work)
                self.assertEqual(status, 404)
                self.assertIn("error", body)
        self.assertEqual(self.get("/api/work-run")[0], 404)
        self.assertIn('data-work-error="Unknown work item"', self.page_for("unknown"))

    def test_unreadable_runs_are_refused_with_a_reason(self):
        for work, reason in (("missing", "No such file or folder"), ("not-run", "not an Oversight run"),
                             ("broken", "Cannot read the run"), ("half-pinned", "needs both checkout and revision")):
            with self.subTest(work=work):
                status, body = self.run_for(work)
                self.assertEqual(status, 400)
                self.assertIn(reason, body["error"])
                self.assertIn("data-work-error=", self.page_for(work))

    def test_prompt_history_tolerates_items_without_optional_fields(self):
        self.items += [{"id": "bare"},
                       {"id": "history", "annotations": [{"prompt_history": [{"id": "r1", "text": "First prompt"}]}]}]
        self.write_index()
        status, body = self.get("/oversight/prompts?" + urlencode({"work": "bare", "annotation": 0}))
        self.assertEqual(status, 404)
        self.assertIn("Unknown prompt history", json.loads(body)["error"])
        status, body = self.get("/oversight/prompts?" + urlencode({"work": "history", "annotation": 0}))
        self.assertEqual(status, 200)
        self.assertIn("First prompt", body.decode())

    def test_prompt_history_skips_entries_that_are_not_objects(self):
        self.items = [None, "not an item", 1, ["list"],
                      {"id": "history", "annotations": [{"prompt_history": [{"id": "r1", "text": "First prompt"}]}]}]
        self.write_index()
        status, body = self.get("/oversight/prompts?" + urlencode({"work": "history", "annotation": 0}))
        self.assertEqual(status, 200)
        self.assertIn("First prompt", body.decode())
        self.assertEqual(self.get("/oversight/prompts?" + urlencode({"work": "unknown", "annotation": 0}))[0], 404)

    def test_a_gepa_run_opens_in_the_prompt_viewer_at_one_candidate(self):
        shutil.copy(Path(__file__).resolve().parents[1] / "examples/gepa/seed_run.json", self.root / "runs/gepa.json")
        (self.root / "runs/bad-gepa.json").write_text('{"candidates": "not a list"}')
        gepa = {"examples": "a", "prompt": "b", "model": "c", "scorer": "d", "proposer": "e"}
        self.items += [
            {"id": "gepa", "title": "Search", "annotations": [], "count_source": {"url": "https://example.com", "gepa": {
                **gepa, "runs": [{"path": "runs/gepa.json", "lane": "Seed 1"}, {"path": "runs/bad-gepa.json", "lane": "Seed 2"}]}}}]
        self.write_index()
        def page(**query):
            return self.get("/oversight/prompts?" + urlencode({"work": "gepa", **query}))
        status, body = page(run=0, candidate=3)
        self.assertEqual(status, 200)
        # The viewer opens at the candidate, with the run's own title and lane in the page title.
        self.assertIn(r'\"initialCandidate\": 3', body.decode())
        self.assertIn("<title>Search · Seed 1 · Prompt versions</title>", body.decode())
        self.assertIn(r'\"initialCandidate\": null', page(run=0)[1].decode())
        for query, code, error in (({"run": 0, "candidate": 9}, 404, "Unknown candidate"),
                                   ({"run": 2}, 404, "Unknown GEPA run"), ({"run": "x"}, 404, "Unknown GEPA run"),
                                   ({"run": 1}, 400, "Cannot read the GEPA run")):
            with self.subTest(query=query):
                status, body = page(**query)
                self.assertEqual(status, code)
                self.assertIn(error, json.loads(body)["error"])
        status, body = self.get("/oversight/prompts?" + urlencode({"work": "plain", "run": 0}))
        self.assertEqual((status, json.loads(body)), (404, {"error": "Unknown GEPA run"}))

    def test_a_work_index_that_is_not_a_list_is_refused(self):
        for index in ({"id": "history", "annotations": []}, {}, "not a list"):
            (self.root / "work.json").write_text(json.dumps(index))
            for path in ("/oversight-work.json", "/oversight/prompts?work=history&annotation=0"):
                with self.subTest(index=index, path=path):
                    status, body = self.get(path)
                    self.assertEqual(status, 400)
                    self.assertEqual(json.loads(body), {"error": "Invalid oversight work index"})

    def test_an_experiment_folder_with_a_missing_resource_shows_the_error(self):
        (self.root / "experiment/training.json").unlink()
        self.assertEqual(self.run_for("folder")[0], 200)
        page = self.page_for("folder")
        self.assertNotIn('id="embedded-run"', page)
        self.assertIn("data-work-error=", page)
        self.assertIn("training.json", page)

    def test_the_request_cannot_name_a_path(self):
        status, _ = self.run_for("../runs/run.json")
        self.assertEqual(status, 404)
        status, body = self.get("/api/work-run?" + urlencode({"work": "none", "path": str(self.root / "runs/run.json")}))
        self.assertEqual(status, 404)

    def git(self, *args):
        return subprocess.check_output(["git", "-C", str(self.root / "repo"), *args], text=True,
                                       env={**os.environ, "GIT_AUTHOR_NAME": "Test", "GIT_AUTHOR_EMAIL": "test@example.org",
                                            "GIT_COMMITTER_NAME": "Test", "GIT_COMMITTER_EMAIL": "test@example.org"}).strip()

    def test_a_pinned_run_is_read_at_its_commit(self):
        repo = self.root / "repo"
        (repo / "out").mkdir(parents=True)
        self.git("init", "-q")
        (repo / "out/run.json").write_text(json.dumps(self.RUN))
        shutil.copytree(self.root / "experiment", repo / "out/experiment")
        self.git("add", ".")
        self.git("commit", "-q", "-m", "Run")
        revision = self.git("rev-parse", "HEAD")
        # Later edits in the checkout do not change what the pinned run shows.
        (repo / "out/run.json").write_text(json.dumps({**self.RUN, "name": "Edited"}))
        (repo / "out/experiment/training.json").unlink()
        self.items += [
            {"id": "pinned", "title": "Pinned", "annotations": [], "run": {"checkout": "repo", "revision": revision, "path": "out/run.json"}},
            {"id": "pinned-folder", "title": "Pinned folder", "annotations": [],
             "run": {"checkout": str(repo), "revision": revision, "path": "out/experiment"}},
            {"id": "outside", "title": "Outside", "annotations": [], "run": {"checkout": "repo", "revision": revision, "path": "../work.json"}},
            {"id": "short", "title": "Short", "annotations": [], "run": {"checkout": "repo", "revision": revision[:12], "path": "out/run.json"}},
            {"id": "absent", "title": "Absent", "annotations": [], "run": {"checkout": "repo", "revision": revision, "path": "out/gone.json"}},
        ]
        self.write_index()
        self.assertEqual(self.run_for("pinned"), (200, self.RUN))
        self.assertIn('id="linked-data"', self.page_for("pinned-folder"))
        for work, reason in (("outside", "inside the checkout"), ("short", "full commit ID"), ("absent", "is not in")):
            with self.subTest(work=work):
                status, body = self.run_for(work)
                self.assertEqual(status, 400)
                self.assertIn(reason, body["error"])



class OversightRunTests(unittest.TestCase):
    """The work index summarizes each work item's run, and the run viewer reads it from /api/work-run?work=ID."""
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        run = {"name": "Synthetic run", "events": [{"iteration": "1", "stage": "a", "status": "failed", "summary": "Broke."}]}
        (self.folder / "run.json").write_text(json.dumps(run))
        (self.folder / "work.json").write_text(json.dumps([
            {"id": "linked", "title": "Linked", "annotations": [], "run": {"path": "run.json"}},
            {"id": "missing", "title": "Missing", "annotations": [], "run": {"path": "gone.json"}},
            {"id": "plain", "title": "Plain", "annotations": []},
        ]))
        environment = unittest.mock.patch.dict("os.environ", {"LOUPE_OVERSIGHT_WORK": str(self.folder / "work.json")})
        environment.start()
        self.addCleanup(environment.stop)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler({}, meta=EMPTY_META))
        thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.url = f"http://127.0.0.1:{self.server.server_port}"

    def get(self, path):
        with build_opener(ProxyHandler({})).open(self.url + path) as response:
            return json.load(response)

    def test_the_run_file_is_served_and_summarized_for_its_work_item(self):
        self.assertEqual(self.get("/api/work-run?work=linked")["name"], "Synthetic run")
        work = self.get("/oversight-work.json")
        self.assertEqual(work[0]["run_summary"]["failed"], 1)
        self.assertIn("run_error", work[1])

    def test_work_without_a_readable_run_is_an_error(self):
        for work, status in (("plain", 404), ("unknown", 404), ("missing", 400)):
            with self.subTest(work=work), self.assertRaises(HTTPError) as raised:
                self.get("/api/work-run?work=" + work)
            raised.exception.close()
            self.assertEqual(raised.exception.code, status)


if __name__ == "__main__":
    unittest.main()
