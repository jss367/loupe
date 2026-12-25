"""A catalog entry's counted stats: how many conversations, labels, messages, tool calls, and
tokens it holds, with histograms that line up across datasets, and whether the stats an
entry records still describe its pinned revision, split, columns, fields, and drop rules.
"""
import bisect
import json
from collections import Counter

from loupe_core.datasets import named_splits
from loupe_core.datasets.cards import card_splits
from loupe_core.datasets.entry_rows import fields_digest

TOKENIZER = "o200k_base"
SAFE_INTEGER = 2 ** 53 - 1
# Per-conversation measures that every count records with a histogram. Tokens have one too, but
# only when a tokenizer was installed.
MEASURES = ("messages", "tool_calls_per_conversation")


def token_counter():
    """(tokenizer name, count function), or (None, reason) when tiktoken cannot load its encoding."""
    try:
        import tiktoken
        encoding = tiktoken.get_encoding(TOKENIZER)
    except Exception as exc:  # Missing package, or no network for the first download of the encoding.
        return None, f"no token counts: {exc or type(exc).__name__}"
    return TOKENIZER, lambda text: len(encoding.encode(text, disallowed_special=()))


def spread(values):
    return {"min": min(values), "max": max(values), "mean": round(sum(values) / len(values), 1)}


def bucket_edges(top):
    """Lower edges of histogram buckets up to the first edge above top: each count to 4, then
    two buckets per doubling (4, 6, 8, 12, ...). Every dataset uses the same edges, so the
    histograms of a dataset and its parents line up."""
    edges = [0, 1, 2, 3, 4]
    while edges[-1] <= top:
        edges.append(edges[-2] * 2)
    return edges


def histogram(values):
    """Per-conversation counts (integers) bucketed from the lowest bucket used to the highest.
    edges holds each bucket's lower edge and, last, the upper edge of the final bucket."""
    edges = bucket_edges(max(values))
    counts = [0] * (len(edges) - 1)
    for value in values:
        counts[bisect.bisect_right(edges, value) - 1] += 1
    first = next(i for i, n in enumerate(counts) if n)
    last = max(i for i, n in enumerate(counts) if n)
    return {"edges": edges[first:last + 2], "counts": counts[first:last + 1]}


def readable_histogram(measure):
    """Whether a stored measure holds a well-formed histogram whose edges are a run of the
    shared edges. The page charts only these, and the file is hand-editable."""
    found = measure.get("histogram") if isinstance(measure, dict) else None
    edges, counts = (found.get("edges"), found.get("counts")) if isinstance(found, dict) else (None, None)
    # JavaScript's Number.isSafeInteger, which the page applies: a whole number within 2**53 - 1.
    # The bound comes first: float() of an integer past about 1e308 raises.
    whole = lambda n: isinstance(n, (int, float)) and not isinstance(n, bool) and abs(n) <= SAFE_INTEGER \
        and float(n).is_integer()
    if not isinstance(edges, list) or not isinstance(counts, list) or not counts or len(edges) != len(counts) + 1 \
            or not all(map(whole, edges)) or not all(whole(n) and n >= 0 for n in counts):
        return False
    shared = bucket_edges(edges[-1])
    return edges[0] in shared and shared[shared.index(edges[0]):][:len(edges)] == edges


def counted(entry, base=None):
    """Whether an entry's stats describe its pinned revision, split, columns, added fields, and drop rules and chart every
    measure they hold, so counting it again would load the whole dataset only to write the same stats. Given the
    catalog's directory, the added fields table must also hold what it held when counted."""
    stats = entry.get("stats")
    return bool(entry.get("revision")) and isinstance(stats, dict) \
        and isinstance(stats.get("examples"), (int, float)) and not isinstance(stats.get("examples"), bool) \
        and stats.get("revision") == entry["revision"] and stats.get("split") == entry.get("split") \
        and stats.get("inspect_manifest") == entry.get("inspect_manifest") \
        and stats.get("columns") == entry.get("columns") \
        and same_fields(stats.get("fields"), entry.get("fields"), base) \
        and same_rules(stats.get("drop"), entry.get("drop")) \
        and same_named_splits(stats.get("named_splits"), entry, base) \
        and complete_measures(stats)


def named_split_digests(entry, base):
    """The SHA-256 of each named split's map file, by handle, for the splits in the entry's card whose map reads,
    as a count would record them; None when the card cannot be read."""
    try:
        splits = card_splits(entry, base)
    except ValueError:
        return None
    return {split["handle"]: split["map"]["sha256"] for split in named_splits.with_maps(splits) if "map" in split}


def same_named_splits(recorded, entry, base=None):
    """Whether the named-split checks a count recorded cover the splits the entry's card lists now, each against
    its map file as it is now. Without the catalog's directory, or when the card cannot be read (opening the
    dataset reports that), the checks are taken as they are."""
    if base is None:
        return True
    current = named_split_digests(entry, base)
    if current is None:
        return True
    recorded = recorded if isinstance(recorded, dict) else {}
    return {handle: check.get("map_sha256") if isinstance(check, dict) else None
            for handle, check in recorded.items()} == current


def same_fields(recorded, spec, base=None):
    """Whether stats recorded with the added fields `recorded` (the spec and the table's sha256) describe the
    entry's fields spec, and, given the catalog's directory, the table as it is now."""
    if not spec:
        return recorded is None
    if not isinstance(recorded, dict) or {k: v for k, v in recorded.items() if k != "sha256"} != spec:
        return False
    return base is None or recorded.get("sha256") == fields_digest(spec, base)


def same_rules(one, other):
    """Whether two sets of drop rules read the same. A hand edit can reorder a rule's fields, which changes nothing,
    and can turn 1 into 1.0, which changes nothing either, or 1 into true, which does."""
    return rules_key(one) == rules_key(other)


def rules_key(rules):
    """Drop rules serialized so that rules which read the same (see same_rules) serialize the same."""
    def canonical(value):
        if isinstance(value, list):
            return [canonical(item) for item in value]
        if isinstance(value, dict):
            return {key: canonical(item) for key, item in value.items()}
        if isinstance(value, float) and value.is_integer():
            return int(value)
        return value
    return json.dumps(canonical(rules), sort_keys=True)


def complete_measures(stats):
    """Whether the stats hold a readable histogram for every measure a count records, and for
    tokens when they hold them; tokens are absent when no tokenizer was installed."""
    return all(readable_histogram(stats.get(key)) for key in MEASURES) \
        and (stats.get("tokens") is None or readable_histogram(stats["tokens"]))


def identity(entry):
    """Count identity includes the source, split, selected conversation columns, added fields, and drop rules."""
    key = (entry["location"], entry.get("revision"), entry.get("split"), json.dumps(entry.get("columns"), sort_keys=True),
           json.dumps(entry.get("fields"), sort_keys=True), rules_key(entry.get("drop")))
    if entry.get("inspect_manifest"):
        return (*key, json.dumps(entry["inspect_manifest"], sort_keys=True))
    return key


def distribution(values):
    return {**spread(values), "histogram": histogram(values)}


def declared_positive(meta):
    """The positive label the collection's metadata declares, spelled as `measure` counts labels:
    a label stored as a number is counted by its value, so a declared name maps back to it."""
    positive = meta.get("positive_label")
    if not isinstance(positive, str):
        return {}
    values = {name: value for value, name in (meta.get("label_names") or {}).items()}
    return {"positive_label": values.get(positive, positive)}


def measure(records):
    """Counts and per-conversation spreads for a loaded collection. Tokens cover each
    conversation's searchable text: message content, tool call names, and arguments."""
    summaries = [record["summary"] for record in records.values()]
    if not summaries:
        raise ValueError("The dataset holds no conversations to count")
    labels = Counter("unlabeled" if summary["label"] is None else str(summary["label"]) for summary in summaries)
    stats = {"examples": len(summaries), "splits": dict(Counter(str(summary["split"]) for summary in summaries)),
             "labels": dict(sorted(labels.items())),
             "messages": distribution([summary["message_count"] for summary in summaries]),
             "tool_calls": sum(summary["tool_call_count"] for summary in summaries),
             "tool_calls_per_conversation": distribution([summary["tool_call_count"] for summary in summaries])}
    tokenizer, count = token_counter()
    if tokenizer:
        tokens = [count("\n".join(record["segments"])) for record in records.values()]
        stats["tokens"] = {**distribution(tokens), "total": sum(tokens), "tokenizer": tokenizer}
    else:
        stats["note"] = count
    return stats
