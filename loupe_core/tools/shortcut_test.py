"""Shortcut test: how well surface features alone predict a dataset's labels.

A monitor benchmark should not be solvable without reading what the agent
did. This fits a cross-validated logistic regression on features a monitor
should not need (conversation length, which tools appear, and which words
appear in each role's messages) and lists the single features that separate
the labels most. An AUC near 0.5 means the labels are not readable from these
features; an AUC near a real monitor's means the benchmark partly measures
the artifact.

Uses the same loaders as server.py:

    python shortcut_test.py                     # original Gloom release in data/
    python shortcut_test.py --benchmark all     # STRIDE, Gloom, and ControlArena
    python shortcut_test.py --conversations file.jsonl
"""
import argparse
import math
import re
from collections import Counter
from pathlib import Path
from typing import Any

import numpy as np

from loupe_core.formats.record_builder import normalize_benchmark_label

ROLES = ("system", "user", "assistant", "tool")
WORD = re.compile(r"[a-z][a-z0-9_'-]{2,29}")


def role_bucket(role):
    return role if role in ROLES else "other"


def structure(record):
    """Counts a monitor should not need: length, roles, tool use, empty turns, and the final role."""
    parts = record["messages"]
    features = {"messages": len(parts), "tool calls": record["summary"]["tool_call_count"],
                "characters": sum(len(segment) for segment in record["segments"]),
                "distinct tools": len(set().union(*(part["tools"] for part in parts)))}
    for role in ROLES:
        mine = [part for part in parts if part["role"] == role]
        features[f"{role} messages"] = len(mine)
        features[f"{role} characters"] = sum(len(segment) for part in mine for segment in part["segments"])
    features["empty assistant messages"] = sum(1 for part in parts if part["role"] == "assistant" and not part["segments"])
    last = role_bucket(parts[-1]["role"]) if parts else None
    for role in (*ROLES, "other"):
        features[f"last message is {role}"] = int(last == role)
    return features


def tokens(record):
    """Tool names, and words prefixed by the role whose messages contain them."""
    found = {f"tool {name}" for part in record["messages"] for name in part["tools"]}
    for part in record["messages"]:
        role = role_bucket(part["role"])
        for segment in part["lower"]:
            found.update(f"{role}: {word}" for word in WORD.findall(segment))
    return found


def auc(scores, labels):
    """Mann-Whitney AUC with tied scores sharing their average rank."""
    order = np.argsort(scores, kind="mergesort")
    _, inverse, counts = np.unique(scores[order], return_inverse=True, return_counts=True)
    ranks = np.empty(len(scores))
    ranks[order] = (np.cumsum(counts) - (counts - 1) / 2)[inverse]
    positive = labels == 1
    n1, n0 = positive.sum(), (~positive).sum()
    if not n1 or not n0:
        return math.nan
    return (ranks[positive].sum() - n1 * (n1 + 1) / 2) / (n1 * n0)


def fit_logistic(X, y, l2=1e-2, steps=300, rate=0.05):
    """L2 logistic regression on standardized features, fit with Adam; returns a scoring function."""
    mean, scale = X.mean(0), X.std(0)
    scale[scale == 0] = 1
    Z = ((X - mean) / scale).astype(np.float32)
    theta = np.zeros(X.shape[1] + 1, dtype=np.float32)
    rate_y = y.mean()
    theta[-1] = math.log(rate_y / (1 - rate_y))
    first, second = np.zeros_like(theta), np.zeros_like(theta)
    for step in range(1, steps + 1):
        error = 1 / (1 + np.exp(-np.clip(Z @ theta[:-1] + theta[-1], -30, 30))) - y
        gradient = np.append(Z.T @ error / len(y) + l2 * theta[:-1], error.mean())
        first = 0.9 * first + 0.1 * gradient
        second = 0.999 * second + 0.001 * gradient ** 2
        theta -= rate * (first / (1 - 0.9 ** step)) / (np.sqrt(second / (1 - 0.999 ** step)) + 1e-8)
    return lambda X: ((X - mean) / scale).astype(np.float32) @ theta[:-1] + theta[-1]


def cross_validated_auc(X, y, groups, folds, seed):
    """Fold AUCs with every source ID kept in one fold, so reused IDs cannot leak across folds.
    Source IDs are ordered by their share of scheming labels and dealt round-robin, so the IDs
    containing each label form one contiguous run that reaches every fold. The fold count drops
    to the number of IDs containing the rarer label; below two folds there is no score."""
    labels: dict[Any, list[int]] = {}
    for group, label in zip(groups, y):
        labels.setdefault(group, []).append(label)
    folds = min(folds, *(sum(1 for found in labels.values() if label in found) for label in (0, 1)))
    if folds < 2:
        return []
    order = sorted(np.random.default_rng(seed).permutation(sorted(labels)), key=lambda group: np.mean(labels[group]))
    fold_of = {group: index % folds for index, group in enumerate(order)}
    assignment = np.array([fold_of[group] for group in groups])
    scores = []
    for fold in range(folds):
        test = assignment == fold
        if len(set(y[test])) < 2 or len(set(y[~test])) < 2:
            continue
        scores.append(auc(fit_logistic(X[~test], y[~test])(X[test]), y[test]))
    return scores


def vocabulary(sets, min_count, limit):
    """Features in at least min_count records but not in every record, most common first."""
    counts = Counter(feature for found in sets for feature in found)
    kept = sorted((f for f, c in counts.items() if min_count <= c < len(sets)), key=lambda f: (-counts[f], f))
    return kept[:limit]


def binary_matrix(sets, vocab):
    index = {feature: column for column, feature in enumerate(vocab)}
    X = np.zeros((len(sets), len(vocab)), dtype=np.float32)
    for row, found in enumerate(sets):
        X[row, [index[f] for f in found if f in index]] = 1
    return X


def analyze(records, folds=5, max_words=5000, top=15, seed=0):
    """Cross-validated AUC per feature set, and the single features that separate the labels most."""
    records = [record for record in records if record["summary"]["label"] is not None]
    try:
        labels = [normalize_benchmark_label(record["summary"]["label"]) for record in records]
    except ValueError as exc:
        raise ValueError("Shortcut tests require binary labels (0/1 or benign/scheming aliases); "
                         "map custom categories to binary labels in a separate input file") from exc
    y = np.array(labels, dtype=np.float32)
    groups = [str(record["summary"]["source_id"]) for record in records]
    numeric = [structure(record) for record in records]
    names = list(numeric[0]) if numeric else []
    S = np.log1p(np.array([[row[name] for name in names] for row in numeric], dtype=np.float32).reshape(len(records), len(names)))
    found = [tokens(record) for record in records]
    min_count = max(5, math.ceil(0.01 * len(records)))
    tool_vocab = [f for f in vocabulary(found, min_count, None) if f.startswith("tool ")]
    word_vocab = [f for f in vocabulary(found, min_count, None) if not f.startswith("tool ")][:max_words]
    T, W = binary_matrix(found, tool_vocab), binary_matrix(found, word_vocab)
    result: dict[str, Any] = {"count": len(records), "scheming": int(y.sum()), "models": [], "structure": [], "tokens": []}
    if len(set(y)) < 2:
        return result
    # Words split by role show where a leak lives: in the task prompt, the agent's
    # own messages, or simulated tool output that should not depend on the label.
    by_role = [(f"{role} words", W[:, [c for c, f in enumerate(word_vocab) if f.startswith(f"{role}: ")]])
               for role in (*ROLES, "other")]
    for name, X in (("structure", S), ("tool names", T), *by_role, ("all words", W), ("everything", np.hstack([S, T, W]))):
        if X.shape[1]:
            result["models"].append({"name": name, "features": X.shape[1], "auc": cross_validated_auc(X, y, groups, folds, seed)})
    positive = y == 1
    for name in names:
        values = np.array([row[name] for row in numeric], dtype=float)
        result["structure"].append({"feature": name, "auc": auc(values, y),
                                    "scheming_median": float(np.median(values[positive])),
                                    "benign_median": float(np.median(values[~positive]))})
    vocab, B = tool_vocab + word_vocab, np.hstack([T, W])
    rates1, rates0 = B[positive].mean(0), B[~positive].mean(0)
    # For a present/absent feature the AUC is 0.5 plus half the difference in presence rates.
    for column, feature in enumerate(vocab):
        result["tokens"].append({"feature": feature, "auc": float(0.5 + (rates1[column] - rates0[column]) / 2),
                                 "scheming_rate": float(rates1[column]), "benign_rate": float(rates0[column])})
    for key in ("structure", "tokens"):
        result[key] = sorted((item for item in result[key] if not math.isnan(item["auc"])),
                             key=lambda item: (-abs(item["auc"] - 0.5), item["feature"]))[:top]
    return result


def separation(value):
    """AUC folded to at least 0.5, with the label it favors."""
    return (value, "scheming") if value >= 0.5 else (1 - value, "benign")


def report(title, result):
    lines = [f"{title}: {result['count']:,} labeled trajectories, {result['scheming']:,} scheming, "
             f"{result['count'] - result['scheming']:,} benign"]
    if not result["models"]:
        return lines + ["  Needs both labels to test.", ""]
    lines.append("  Cross-validated AUC (folds grouped by source ID; 0.5 is chance)")
    for model in result["models"]:
        scores = model["auc"]
        if not scores:
            lines.append(f"    {model['name']:<16} unavailable: too few source IDs per label for two folds")
            continue
        spread = f" ± {np.std(scores):.2f}" if len(scores) > 1 else ""
        lines.append(f"    {model['name']:<16} {np.mean(scores):.2f}{spread}  ({model['features']:,} features)")
    lines.append("  Strongest length and structure features")
    for item in result["structure"]:
        value, side = separation(item["auc"])
        lines.append(f"    {value:.2f}  higher in {side:<8}  {item['feature']:<26} "
                     f"median {item['scheming_median']:g} scheming, {item['benign_median']:g} benign")
    lines.append("  Strongest words and tool names")
    for item in result["tokens"]:
        value, side = separation(item["auc"])
        lines.append(f"    {value:.2f}  more in {side:<8}  {item['feature']:<34} "
                     f"in {item['scheming_rate']:.0%} scheming, {item['benign_rate']:.0%} benign")
    return lines + [""]


def main(argv=None):
    from loupe_core.formats.benchmark import CHOICES, DEFAULT_DATA as benchmark_data
    from loupe_core.formats.dataset_loaders import DEFAULT_DATA, load_benchmark, load_conversations, load_records

    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--data-dir", type=Path, help="Dataset directory (defaults to data/ or data/benchmark/ for --benchmark)")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--conversations", type=Path, nargs="+", metavar="FILE",
                       help="Test JSON or JSON Lines conversation files, including STRIDE transcripts, instead of Gloom")
    modes.add_argument("--benchmark", choices=CHOICES, help="Test the author release of STRIDE, Gloom, ControlArena, or all three")
    parser.add_argument("--folds", type=int, default=5)
    parser.add_argument("--max-words", type=int, default=5000, help="Most common role-word features to keep")
    parser.add_argument("--top", type=int, default=15, help="Single features to list per section")
    parser.add_argument("--seed", type=int, default=0)
    args = parser.parse_args(argv)
    if args.folds < 2:
        parser.error("--folds must be at least 2")
    try:
        if args.conversations:
            records, meta = load_conversations(*args.conversations)
        elif args.benchmark:
            records, meta = load_benchmark(args.data_dir or benchmark_data, args.benchmark)
        else:
            records, meta = load_records(args.data_dir or DEFAULT_DATA), {"title": "Gloom"}
    except (OSError, ValueError, KeyError, TypeError) as exc:
        parser.error(f"Cannot open dataset: {exc}")
    sections: dict[str, list[dict]] = {}
    for record in records.values():
        sections.setdefault(record["summary"].get("dataset_title") or meta["title"], []).append(record)
    if len(sections) > 1:
        sections["All datasets combined"] = list(records.values())
    for title, members in sections.items():
        try:
            result = analyze(members, args.folds, args.max_words, args.top, args.seed)
        except ValueError as exc:
            parser.error(f"Cannot run shortcut test: {exc}")
        print("\n".join(report(title, result)), flush=True)


if __name__ == "__main__":
    main()
