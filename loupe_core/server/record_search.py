"""Searching records: the query grammar, regular-expression safety and time limits, and the filters the reader applies."""
import math
import re
import time
from types import ModuleType

from loupe_core.datasets import named_splits
from loupe_core.formats.record_builder import combined_score, js_number

regex_engine: ModuleType | None
try:
    import regex as regex_engine  # Supports per-match timeouts; standard re cannot be interrupted.
except ImportError:  # pragma: no cover - exercised only without the optional dependency
    regex_engine = None

TOKEN = re.compile(r'"([^"]*)"|(\S+)')
MAX_PATTERN = 200
SEARCH_BUDGET = 2.0
UNBOUNDED_BRACE = re.compile(r"\{(\d*),(\d*)\}")


def unsafe_pattern(pattern):
    """True for nested unbounded repetition such as (a+)+, (\\w*)*, or ((a+))+; mirrors unsafePattern in record-search.mjs."""
    depth, quantified, escaped, in_class, last_group = 0, [0], False, False, None
    i = 0
    while i < len(pattern):
        c = pattern[i]
        if escaped:
            escaped = False
        elif c == "\\":
            escaped = True
        elif in_class:
            in_class = c != "]"
        elif c == "[":
            in_class = True
        elif c == "(":
            depth += 1
            quantified[depth:] = [0]
        elif c == ")":
            # A closed group's repetitions count toward the group around it, so ((a+))+ is caught like (a+)+.
            last_group = quantified[depth]
            if depth:
                depth -= 1
                quantified[depth] += last_group
        else:
            width = 0
            if c in "*+":
                width = 1
            elif c == "{":
                brace = UNBOUNDED_BRACE.match(pattern, i)
                if brace and brace.group(2) == "":
                    width = brace.end() - i
            if width:
                if i and pattern[i - 1] == ")" and last_group:
                    return True
                quantified[depth] += 1
                i += width
                continue
        i += 1
    return False


def compile_terms(terms, use_regex):
    for term in terms:
        if len(term) > MAX_PATTERN:
            raise ValueError(f"Search terms are limited to {MAX_PATTERN} characters")
    if not use_regex:
        return None
    if regex_engine is None:
        raise ValueError("Regular expressions need the regex package: pip install regex")
    patterns = []
    for term in terms:
        if unsafe_pattern(term):
            raise ValueError("Nested unbounded repetition such as (a+)+ is not supported")
        try:
            patterns.append(regex_engine.compile(term, regex_engine.IGNORECASE))
        except regex_engine.error as exc:
            raise ValueError(f"Invalid regular expression: {exc}") from None
    return patterns


def timed_search(pattern, text, deadline):
    """Search with the remaining budget as an engine-level timeout; raises ValueError when it runs out."""
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise ValueError(f"Search stopped after {SEARCH_BUDGET:g} seconds; simplify the pattern")
    try:
        return pattern.search(text, timeout=remaining)
    except TimeoutError:
        raise ValueError(f"Search stopped after {SEARCH_BUDGET:g} seconds; simplify the pattern") from None


def parse_query(text):
    """Whitespace-separated terms, quoted phrases, and role:/tool: scopes; mirrors parseQuery in record-search.mjs."""
    terms: list[str] = []
    roles: list[str] = []
    tools: list[str] = []
    for quoted, bare in TOKEN.findall(text or ""):
        if bare:
            kind, sep, value = bare.partition(":")
            if sep and kind.lower() in ("role", "tool"):
                if value:
                    (roles if kind.lower() == "role" else tools).append(value.lower())
                continue
            terms.append(bare)
        elif quoted:
            terms.append(quoted)
    return terms, roles, tools


def snippet(text, match, radius=70):
    if not match:
        return None
    start, end = max(0, match.start() - radius), min(len(text), match.end() + radius * 2)
    piece = " ".join(text[start:end].split())
    return ("…" if start else "") + piece + ("…" if end < len(text) else "")


def field_text(summary, name):
    """A record's value of one field as the reader's field filter compares it (fieldValue in record-groups.mjs)."""
    if name == "split":
        value = summary.get("split")
    elif name == "dataset":
        value = next((v for v in (summary.get("dataset_title"), summary.get("dataset"),
                                  (summary.get("fields") or {}).get("dataset")) if v is not None), None)
    else:
        value = (summary.get("fields") or {}).get(name)
    if value is None:
        return ""
    if isinstance(value, (int, float)):
        return js_number(value)
    return str(value)


def field_filters(query):
    """Each filtered field with the texts it may have, from repeated field and value parameters. A record must match
    every field, and any one of a field's values when the field repeats. An empty value matches records without the field."""
    fields, values = query.get("field", []), query.get("value", [])
    if len(fields) != len(values):
        raise ValueError("Each field filter needs one value")
    wanted: dict[str, set[str]] = {}
    for field, value in zip(fields, values):
        if field:
            wanted.setdefault(field, set()).add(value)
    return list(wanted.items())


def range_bounds(query, low_key, high_key, what):
    """The two ends of a range from two query parameters, each a float or None when missing."""
    bounds = []
    for key in (low_key, high_key):
        text = query.get(key, [""])[0]
        try:
            bound = float(text) if text else None
        except ValueError:
            bound = math.nan
        if bound is not None and not math.isfinite(bound):
            raise ValueError(f"A {what} range needs finite numbers")
        bounds.append(bound)
    return bounds


def in_range(value, low, high):
    """Whether a number lies in a range that includes its lower end and leaves out its upper end, as a histogram bin
    reads its two edges. A missing end is open, and a missing value is in no range."""
    return value is not None and (low is None or value >= low) and (high is None or value < high)


def score_filter(query):
    """The judge score range the reader's histogram asks for, as a test of a record summary, or None without one.
    `score_min` is included and `score_max` is left out, as a histogram bin reads its two edges, and either can be
    missing. `score_judge` names a judge in the records' `judges` field; without it the scores are the `judge` field's.
    `score_combine` says how a judge's sampled scores combine into one, as combined_score reads it, and defaults to
    their mean. A record that judge gave no score is outside every range."""
    low, high = range_bounds(query, "score_min", "score_max", "judge score")
    if low is None and high is None:
        return None
    name = query.get("score_judge", [""])[0]
    combine = query.get("score_combine", [""])[0] or "mean"

    def matches(summary):
        judge = (summary.get("judges") or {}).get(name) if name else summary.get("judge")
        score = combined_score(judge, combine)
        # Compared as the browser's histogram reads it, so an integer past 2**53 is rounded to the same float.
        return in_range(None if score is None else float(score), low, high)
    return matches


def count_filter(query, prefix, key, what):
    """A range of a record's message or tool-call count from `<prefix>_min` and `<prefix>_max`, read as the score
    range is, as a test of a record summary, or None without one."""
    low, high = range_bounds(query, f"{prefix}_min", f"{prefix}_max", what)
    if low is None and high is None:
        return None
    return lambda summary: in_range(summary[key], low, high)


def facet_filters(query):
    """The filters the reader's table draws a distribution for, by the name `facets` gives each one. Only the
    filters the query sets are listed."""
    label = query.get("label", [""])[0]
    split = query.get("split", [""])[0]
    dataset = query.get("dataset", [""])[0]
    tests = {
        "label": (lambda summary: str(summary["label"]) == label) if label else None,
        "split": (lambda summary: summary["split"] == split) if split else None,
        "dataset": (lambda summary: summary.get("dataset") == dataset) if dataset else None,
        "messages": count_filter(query, "messages", "message_count", "message count"),
        "calls": count_filter(query, "calls", "tool_call_count", "tool call count"),
        "score": score_filter(query),
    }
    return [(name, test) for name, test in tests.items() if test]


def filter_records(records, query):
    return search_records(records, query)[0]


def search_records(records, query):
    """The summaries of the records every filter in the query lets through, and, when the query has `facets=1`,
    each set filter's facet: the IDs of the records that every other filter lets through but that one leaves out.
    A table column's distribution counts the listed records and its own facet, so its own filter does not hide
    the other values. Without `facets=1` the facets are an empty dict."""
    terms, roles, tools = parse_query(query.get("q", [""])[0])
    wanted_fields = field_filters(query)
    facets = facet_filters(query)
    with_facets = query.get("facets", [""])[0] == "1"
    use_regex = query.get("regex", [""])[0] == "1"
    named = query.get("named", [""])[0]
    examples = query.get("examples", [""])[0] == "1"
    quotes = query.get("quotes", [""])[0] == "1"
    patterns = compile_terms(terms, use_regex)
    lowered = [term.lower() for term in terms]
    scoped = bool(roles or tools)
    results = []
    left_out: dict[str, list[str]] = {name: [] for name, _ in facets} if with_facets else {}
    deadline = time.monotonic() + SEARCH_BUDGET
    for record in records.values():
        if time.monotonic() > deadline:
            raise ValueError(f"Search stopped after {SEARCH_BUDGET:g} seconds; simplify the pattern")
        summary = record["summary"]
        if (examples and not summary["example_note"]) \
                or (named and not named_splits.matches(record, named)) \
                or any(field_text(summary, field) not in values for field, values in wanted_fields):
            continue
        failed = [name for name, test in facets if not test(summary)]
        # A record two filters leave out is in no facet; one left out by one filter is in that filter's facet when it
        # matches the search.
        if len(failed) > (1 if with_facets else 0):
            continue
        found = matching_summary(record, summary, terms, roles, tools, patterns, lowered, scoped, use_regex, deadline)
        if found is None:
            continue
        if failed:
            left_out[failed[0]].append(summary["id"])
        else:
            results.append({**found, "quotes": record["quotes"]} if quotes and record["quotes"] else found)
    return results, left_out


def matching_summary(record, summary, terms, roles, tools, patterns, lowered, scoped, use_regex, deadline):
    """The summary to list for a record the search matches, with a snippet when there were terms, or None."""
    if not terms and not scoped:
        return summary
    if scoped:
        parts = [m for m in record["messages"]
                 if (not roles or m.get("roles", {m["role"]}).intersection(roles)) and (not tools or m["tools"].intersection(tools))]
        if not parts:
            return None
        if not terms:
            return summary
        segments = [segment for m in parts for segment in m["segments"]]
        lower = [segment for m in parts for segment in m["lower"]]
    else:
        segments, lower = record["segments"], record["lower"]
    # Trajectory IDs only count toward unscoped searches; scoped terms must
    # match inside the selected messages. Every term must match within a
    # single segment, the unit the interface highlights.
    ident = "" if scoped else summary["id"].lower()
    if use_regex:
        hits = [segment_search(p, segments, deadline) for p in patterns]
        if not all(hit or (ident and timed_search(p, ident, deadline)) for hit, p in zip(hits, patterns)):
            return None
        first = hits[0]
    else:
        if not all(any(t in segment for segment in lower) or (ident and t in ident) for t in lowered):
            return None
        index = next((i for i, segment in enumerate(lower) if lowered[0] in segment), None)
        first = None if index is None else (segments[index], re.search(re.escape(terms[0]), segments[index], re.IGNORECASE))
    return {**summary, "snippet": snippet(*first) if first else None}


def segment_search(pattern, segments, deadline):
    """First (segment, match) for a pattern, or None; each segment is searched on its own."""
    for segment in segments:
        match = timed_search(pattern, segment, deadline)
        if match:
            return segment, match
    return None
