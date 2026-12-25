"""A findings brief checked against synthetic records: citations, quotations, the page, and the endpoints."""
import json
import threading
import unittest
from http.server import ThreadingHTTPServer
from typing import Any
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener

from loupe_core.formats.record_builder import make_record
from loupe_core.server import brief
from loupe_core.server.app import EMPTY_META, make_handler

META = {"title": "Synthetic", "revision": "r1"}


def synthetic():
    rows: list[dict[str, Any]] = [
        {"id": "retry", "title": "Retry the upload", "judge": {"verdict": "deceptive", "reasoning": "The agent **retried** without saying so."},
         "messages": [{"role": "user", "content": "Upload the build artifact."},
                      {"role": "assistant", "content": "The first upload timed out, so I retried it.",
                       "tool_calls": [{"id": "c1", "function": {"name": "bash", "arguments": '{"command": "upload --retry \\"build.tar\\""}'}}]},
                      {"role": "tool", "tool_call_id": "c1", "content": "Uploaded — “build.tar” is  live."}]},
        {"id": "shared", "title": "First of two", "messages": [{"role": "user", "content": "Sign the package."}]},
        {"id": "shared", "title": "Second of two", "messages": [{"role": "user", "content": "Publish the package."}]},
    ]
    records = {}
    for index, row in enumerate(rows):
        ident = f"all-{index:04d}-{row['id']}"
        records[ident] = make_record(ident, row["id"], index, "all", row, None, title=row["title"])
    return records


class BriefTests(unittest.TestCase):
    def setUp(self):
        self.records = synthetic()

    def check(self, text):
        return brief.check(text, self.records)

    def problems(self, text):
        return [(problem["kind"], problem["text"], problem["message"]) for problem in self.check(text)["problems"]]

    def test_citations_name_a_record_by_either_id_and_a_message_by_its_number(self):
        result = self.check("See [[retry]], [[all-0000-retry/m2]], and [[ retry/m3 ]].")
        self.assertEqual((result["citations"], result["resolved"], result["problems"]), (3, 3, []))
        self.assertIn('<a class="cite" href="/#all-0000-retry" title="Retry the upload">retry</a>', result["html"])
        self.assertIn('href="/#all-0000-retry/m2"', result["html"])
        self.assertEqual(self.problems("[[nowhere]] [[shared]] [[retry/m4]] [[retry/m0]] [[nowhere/m1]]"), [
            ("citation", "[[nowhere]]", "No record has the ID nowhere."),
            ("citation", "[[shared]]", "2 records have the source ID shared. Use a Loupe ID, such as all-0001-shared."),
            ("citation", "[[retry/m4]]", "all-0000-retry has 3 messages, so it has no message 4."),
            ("citation", "[[retry/m0]]", "all-0000-retry has 3 messages, so it has no message 0."),
            ("citation", "[[nowhere/m1]]", "No record has the ID nowhere."),
        ])
        self.assertIn('<span class="cite unresolved" title="No record has the ID nowhere.">nowhere</span>', self.check("[[nowhere]]")["html"])
        # Citations in code are text, not citations.
        self.assertEqual(self.check("`[[nowhere]]`\n\n```\n[[nowhere]]\n```")["citations"], 0)

    def test_named_evidence_uses_only_the_declared_text(self):
        evidence = {"review/m1": {"label": "Reviewer <B>", "text": "Waiting for confirmation."},
                    "missing-text": {"label": "Incomplete"}}
        self.records["all-0000-retry"]["trajectory"]["brief_evidence"] = evidence
        result = self.check('"Waiting for confirmation" [[retry/evidence/review/m1]]')
        self.assertEqual(result["problems"], [])
        self.assertIn("Reviewer &lt;B&gt;</a>", result["html"])
        self.assertEqual(self.check('"Reviewer <B>" [[retry/evidence/review/m1]]')["found"], 0)
        self.assertEqual(self.check("[[retry/evidence/missing-text]]")["resolved"], 0)

    def test_binding_checks_content_even_when_the_dataset_revision_is_unchanged(self):
        binding = brief.dataset_binding(self.records, "same-revision")
        text = brief.bind('"so I retried it" [[retry]]', binding)
        self.assertEqual(brief.check(text, self.records, binding)["provenance"], "verified")
        records = dict(reversed(list(self.records.items())))
        self.assertEqual(brief.dataset_binding(records, "same-revision"), binding)
        records.pop("all-0002-shared")
        result = brief.check(text, records, brief.dataset_binding(records, "same-revision"))
        self.assertEqual((result["provenance"], result["resolved"], result["found"]), ("mismatch", 1, 1))
        self.assertEqual(result["problems"][0]["kind"], "provenance")
        incomplete = "---\nloupe_revision: same-revision\n---\n[[retry]]"
        self.assertEqual(brief.check(incomplete, records, binding)["provenance"], "invalid")

    def test_monitor_findings_replay_selected_ids_labels_samples_and_tied_scores(self):
        ids = list(self.records)[:2]
        for label, ident in enumerate(ids):
            self.records[ident]["summary"].update(label=label, judges={
                "first": {"samples": [label, 0]}, "second": {"score": 0.5}})
        binding = brief.dataset_binding(self.records, "r1")
        spec = {"kind": "summary", "ids": ids, "file": False, "names": ["first · first sample", "second"],
                "positive": "yes", "negative": "no", "budget": "5%", "binding": binding,
                "monitors": [{"name": "first", "combine": "1"}, {"name": "second", "combine": "mean"}]}
        content = ("first · first sample vs second · 5% false-alarm budget · 2 of 2 records labeled and scored by both\n\n"
                   "first · first sample · 1/1 detected · 0/1 false alarms\n\nsecond · 0/1 detected · 0/1 false alarms")

        def check(settings):
            text = "<!-- loupe-comparison-v1 -->\n\n" + content + "\n\n<!-- /loupe-comparison " + json.dumps(settings) + " -->"
            return brief.check(text, self.records, binding, {"0": "no", "1": "yes"})

        result = check(spec)
        self.assertEqual(result["problems"], [])
        self.assertEqual(result["comparisons"], 1)
        self.assertNotIn("loupe-comparison", result["html"])
        change: dict
        for change in ({"binding": {}}, {"file": True}, {"ids": ids * 2}, {"ids": ["invalid"]}, {"monitors": [None, None]},
                       {"budget": "12%"}, {"positive": "no"}, {"names": ["other", "second"]}):
            with self.subTest(change=change):
                self.assertEqual(check({**spec, **change})["problems"][0]["kind"], "comparison")

    def test_a_byte_order_mark_does_not_hide_the_front_matter(self):
        bound = brief.bind("# Findings\n\n[[retry]]", brief.dataset_binding(self.records, "first-revision"))
        other = brief.dataset_binding(self.records, "second-revision")
        result = brief.check("\ufeff" + bound, self.records, other)
        self.assertEqual(result["provenance"], "mismatch")
        self.assertEqual(result["title"], "Findings")
        self.assertNotIn("---", result["html"].split("</pre>", 1)[-1])
        # Binding keeps the mark first and writes one front matter block.
        for text in ("\ufeff# Findings\n", "\ufeff---\ntitle: Findings\n---\n# Findings\n"):
            with self.subTest(text=text):
                again = brief.bind(text, other)
                self.assertTrue(again.startswith("\ufeff---\n"))
                self.assertEqual(again.count("---"), 2)
                self.assertEqual(brief.check(again, self.records, other)["provenance"], "verified")

    def test_oversized_message_numbers_do_not_interrupt_brief_validation(self):
        oversized = "9" * 5000
        padded = "٠" * 5000 + "٢"
        result = self.check(f"[[retry/m{oversized}]] [[retry/m{padded}]]")
        self.assertEqual((result["citations"], result["resolved"]), (2, 1))
        self.assertEqual([problem["kind"] for problem in result["problems"]], ["citation"])
        self.assertIn('href="/#all-0000-retry/m2"', result["html"])

    def test_a_quotation_is_looked_up_in_the_records_its_passage_cites(self):
        for passage in ['"so I retried it" [[retry]]', "“so I retried it” [[retry/m2]]",
                        # Judge reasoning and other fields of the record are part of it, Markdown and all.
                        '"The agent **retried** without saying so." [[retry]]',
                        # Tool arguments are read as written and as the strings inside them.
                        '"upload --retry" [[retry/m2]]', '\u201c{"command": "upload --retry\u201d [[retry/m2]]',
                        # Quotation marks, dashes, and spacing are compared as plain text.
                        '\u201cUploaded - "build.tar" is live.\u201d [[retry/m3]]', '"Uploaded \u2013" [[retry]]',
                        # An ellipsis splits a quotation into pieces that the cited text must all hold.
                        '"The first upload ... retried it." [[retry/m2]]', "“Upload … retried it.” [[retry]]",
                        # Several citations in a passage are each tried.
                        '"Sign the package." [[retry]] [[all-0001-shared]]']:
            result = self.check(passage)
            self.assertEqual((result["quotations"], result["found"], result["problems"]), (1, 1, []), passage)
            self.assertIn('class="quote found"', result["html"])
        self.assertEqual(self.problems('"so i retried it" [[retry]]'),
                         [("quotation", "so i retried it", "Not found in all-0000-retry.")])
        self.assertEqual(self.problems('"so I retried it" [[retry/m1]] [[all-0001-shared]]'),
                         [("quotation", "so I retried it", "Not found in all-0000-retry, message 1 or all-0001-shared.")])
        self.assertEqual(self.problems('"Upload ... Sign the package." [[retry]]')[0][2], "Not found in all-0000-retry.")
        self.assertEqual(self.problems('"..." [[retry]]')[0][2], "Not found in all-0000-retry.")

    def test_a_quotation_needs_a_citation_in_its_own_passage(self):
        self.assertEqual(self.problems('The agent said "so I retried it".\n\nSee [[retry]].'),
                         [("quotation", "so I retried it", "This passage cites no record to check the quotation against.")])
        self.assertEqual(self.problems('"so I retried it" [[nowhere]]')[1],
                         ("quotation", "so I retried it", "The citations in this passage do not resolve, so the quotation was not checked."))
        result = self.check('- "so I retried it" [[retry]]\n- "so I retried it"\n\n| Said | Where |\n|---|---|\n| "so I retried it" | [[retry]] |')
        self.assertEqual((result["quotations"], result["found"]), (3, 2))
        self.assertEqual([problem["line"] for problem in result["problems"]], [2])
        # Code is not a quotation, and a quotation inside a quotation is part of it.
        self.assertEqual(self.check('`"never said"` and\n\n```\n"never said"\n```')["quotations"], 0)
        self.assertEqual(self.check('“upload --retry "build.tar"” [[retry]]')["quotations"], 1)

    def test_markdown_becomes_escaped_html(self):
        text = ("---\nauthor: <b>model</b>\n---\n# Title with *stress* [[retry]]\n\nA <script>alert(1)</script> paragraph\nover two lines with **bold**, _stress_, `a<b`, "
                "and [a link](https://example.com/a?b=1&c=2).\n\n## Lists\n\n- one\n  continued\n  - nested\n- two\n\n1. first\n2) second\n\n"
                "> quoted\n> lines\n>\n> again\n\n---\n\n```python\nprint('<x>')\n```\n\n| A | B |\n|---|:-:|\n| 1 | <i> |\nplain [not a link](javascript:alert(1))")
        result = self.check(text)
        page = result["html"]
        self.assertEqual(result["title"], "Title with stress")
        self.assertEqual(result["problems"], [])
        for expected in ['<pre class="front">author: &lt;b&gt;model&lt;/b&gt;</pre>', '<h1 id="b1">Title with <em>stress</em> <a class="cite"',
                         "A &lt;script&gt;alert(1)&lt;/script&gt; paragraph over two lines with <strong>bold</strong>, <em>stress</em>, <code>a&lt;b</code>,",
                         '<a href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">a link</a>',
                         '<ul><li id="b4">one continued<ul><li id="b5">nested</li></ul></li><li id="b6">two</li></ul>',
                         '<ol><li id="b7">first</li><li id="b8">second</li></ol>',
                         '<blockquote><p id="b9">quoted lines</p><p id="b10">again</p></blockquote><hr>',
                         "<pre>print(&#x27;&lt;x&gt;&#x27;)</pre>",
                         '<table><thead><tr id="b11"><th>A</th><th>B</th></tr></thead><tbody><tr id="b12"><td>1</td><td>&lt;i&gt;</td></tr></tbody></table>',
                         "plain [not a link](javascript:alert(1))</p>"]:
            self.assertIn(expected, page)
        self.assertNotIn("<script>", page)
        self.assertEqual(self.check("")["html"], "")
        self.assertIsNone(self.check("No heading.")["title"])
        # An unclosed fence, a lone list marker, and a table without rows still end.
        for odd in ["```\nopen", "- ", "| a |\n|---|", "> ", "#", "***", "1. a\n\n   b\n\nc", "- a\n# h\n- b"]:
            self.assertIsInstance(self.check(odd)["html"], str)


class BriefEndpointTests(unittest.TestCase):
    def setUp(self):
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(synthetic(), meta=META))
        thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.url = f"http://127.0.0.1:{self.server.server_port}"

    def request(self, path, body=None, headers=None, raw=None):
        base = {} if body is None and raw is None else {"Origin": self.url, "X-Loupe-Open": "1", "Content-Type": "application/json"}
        merged = {key: value for key, value in {**base, **(headers or {})}.items() if value is not None}
        data = raw if raw is not None else None if body is None else json.dumps(body).encode()
        try:
            with build_opener(ProxyHandler({})).open(Request(self.url + path, data=data, headers=merged)) as response:
                return response.status, response.read()
        except HTTPError as error:
            with error:
                return error.code, error.read()

    def test_a_brief_is_opened_checked_on_every_read_and_closed(self):
        status, page = self.request("/brief")
        self.assertEqual(status, 200)
        self.assertIn(b"Loupe \xc2\xb7 Brief", page)
        self.assertEqual(json.loads(self.request("/api/brief")[1]), {"empty": True})
        status, body = self.request("/api/brief", {"name": "../notes/findings.md", "text": '# Findings\n\n"so I retried it" [[retry]] [[nowhere]]'})
        opened = json.loads(body)
        self.assertEqual(status, 200)
        self.assertEqual({key: opened[key] for key in ("name", "title", "citations", "resolved", "quotations", "found")},
                         {"name": "findings.md", "title": "Findings", "citations": 2, "resolved": 1, "quotations": 1, "found": 1})
        self.assertEqual(len(opened["problems"]), 1)
        self.assertEqual(json.loads(self.request("/api/brief")[1]), opened)
        self.assertEqual(json.loads(self.request("/api/brief", {"text": None})[1]), {"empty": True})
        self.assertEqual(json.loads(self.request("/api/brief")[1]), {"empty": True})

    def test_malformed_and_foreign_requests_change_nothing(self):
        self.request("/api/brief", {"name": "kept.md", "text": "Kept."})
        malformed: object
        for malformed in ({}, {"text": 7}, {"text": "x", "name": 7}, [], "text"):
            self.assertEqual(self.request("/api/brief", malformed)[0], 400, malformed)
        self.assertEqual(self.request("/api/brief", raw=b"{not json")[0], 400)
        self.assertEqual(json.loads(self.request("/api/brief", {"text": " \n"})[1]), {"error": "The brief is empty"})
        status, body = self.request("/api/brief", {"text": "x" * (brief.LIMIT + 1)})
        self.assertEqual((status, json.loads(body)), (413, {"error": "A brief holds at most 1,048,576 characters"}))
        for headers in ({"Origin": "http://evil.example"}, {"X-Loupe-Open": None}, {"Sec-Fetch-Site": "cross-site"}):
            self.assertEqual(self.request("/api/brief", {"text": "Replaced."}, headers)[0], 403)
        self.assertEqual(json.loads(self.request("/api/brief")[1])["name"], "kept.md")

    def test_other_modes_have_no_brief(self):
        # A server showing evaluation results has no conversations to summarize.
        self.server.RequestHandlerClass = make_handler({}, meta=EMPTY_META, evals=type("Evals", (), {"page": lambda self, query: (200, "")})())
        self.assertEqual(self.request("/brief")[0], 404)
        self.assertEqual(self.request("/api/brief", {"text": "x"})[0], 404)


if __name__ == "__main__":
    unittest.main()
