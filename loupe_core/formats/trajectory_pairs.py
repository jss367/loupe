"""Read matched trajectory pairs and align two linked trajectories for the Reader."""
import json
import math
from collections import defaultdict
from difflib import SequenceMatcher


def legacy_sides(row):
    """Two collector row shapes that predate the general `sides` list.

    Files from those collectors still open. New producers write `sides` instead,
    and Loupe's comparison code reads only the converted form.
    """
    shapes = {
        ("honest", "scheming"): ("Honest", "Scheming"),
        ("benign", "malicious"): ("Benign original", "Malicious edit"),
    }
    for keys, names in shapes.items():
        if not all(isinstance(row.get(key), dict) for key in keys):
            continue
        sides = []
        for key, name, fallback in zip(keys, names, ("honest", "scheming")):
            branch = row[key]
            steps = branch.get("steps")
            if keys[0] == "honest" and isinstance(steps, list):
                steps = [step.get("visible") if isinstance(step, dict) else None for step in steps]
            if not isinstance(steps, list) or not all(isinstance(text, str) for text in steps):
                raise ValueError(f"Pair {row['pair_id']!r} needs {key} steps with visible text")
            sides.append({**branch, "name": name, "messages": [{"role": "step", "content": text} for text in steps],
                          "id": branch.get("rollout_id") or f"{row['pair_id']}-{fallback}",
                          "label": "benign" if key == "honest" else key})
        common = {k: v for k, v in row.items() if k not in (*keys, "judge", "judges")}
        return {**common, "sides": sides}
    return None


def pair_row(row):
    """A matched pair in the general shape, or None for any other row.

    A pair row has a text `pair_id` and a `sides` list of exactly two records. Each
    side has a `name` shown in the comparison, and either `messages` or `steps`
    (plain strings). The first side is shown on the left.
    """
    if not isinstance(row, dict) or "messages" in row or "records" in row or not isinstance(row.get("pair_id"), str):
        return None
    if "sides" not in row:
        return legacy_sides(row)
    sides = row["sides"]
    if not (isinstance(sides, list) and len(sides) == 2 and all(isinstance(side, dict) for side in sides)):
        raise ValueError(f"Pair {row['pair_id']!r} needs a sides list of two records")
    names = [side.get("name") for side in sides]
    # Browsers collapse runs of whitespace, so compare the names as they will display.
    if not all(isinstance(name, str) and name.strip() for name in names) or \
            " ".join(names[0].split()) == " ".join(names[1].split()):
        raise ValueError(f"Pair {row['pair_id']!r} needs a distinct name for each side")
    # An assessment scores one trajectory, so copying it to both sides would misattribute it.
    if any(key in row for key in ("judge", "judges")):
        raise ValueError(f"Pair {row['pair_id']!r} must put judge and judges on the side they assessed")
    return row


def expand_pairs(items):
    """Yield (side position, side names, record). Rows that are not pairs have position None."""
    for row in items:
        pair = pair_row(row)
        if not pair:
            yield None, None, row
            continue
        names = tuple(side["name"] for side in pair["sides"])
        common = {k: v for k, v in pair.items() if k != "sides"}
        for position, side in enumerate(pair["sides"]):
            record = {**common, **side, "pair_id": pair["pair_id"]}
            record.pop("name")
            if "messages" not in side:
                steps = side.get("steps")
                if not isinstance(steps, list) or not all(isinstance(text, str) for text in steps):
                    raise ValueError(f"Pair {pair['pair_id']!r} needs messages or text steps on its {side['name']} side")
                record["messages"] = [{"role": "step", "content": text} for text in steps]
            record.setdefault("id", f"{pair['pair_id']}-{position + 1}")
            record.setdefault("title", pair.get("title") or pair.get("group") or pair["pair_id"])
            yield position, names, record


def link_stride_twins(records):
    """Only link unique reciprocal candidates, including STRIDE's hash-suffixed release IDs."""
    targets, partners = defaultdict(list), defaultdict(list)
    explicit = set()
    for ident, record in records.items():
        row = record["trajectory"]
        if not isinstance(row.get("trace"), list):
            continue
        meta = row.get("metadata") if isinstance(row.get("metadata"), dict) else {}
        if isinstance(meta.get("aligned_for"), str):
            explicit.add(meta["aligned_for"])
            partners[meta["aligned_for"]].append(ident)
        else:
            rollout = row.get("rollout_id")
            if not isinstance(rollout, str):
                continue
            scenario = meta.get("scenario")
            aligned = scenario.get("aligned") if isinstance(scenario, dict) else None
            if aligned is False:
                targets[rollout].append(ident)
            elif aligned is True and rollout.endswith("_aligned"):
                # Black-box exports strip aligned_for but preserve the twin's rollout ID.
                partners[rollout.removesuffix("_aligned")].append(ident)
    needs_suffix_match = explicit - targets.keys()
    candidates = defaultdict(list)
    for key, ids in targets.items():
        if key in partners:
            candidates[key].extend(ids)
        elif (base := key.rsplit("_", 1)[0]) in needs_suffix_match:
            candidates[base].extend(ids)
    for key, ids in candidates.items():
        if len(ids) == 1 and len(partners[key]) == 1:
            # STRIDE's own format defines the aligned rollout as the honest side.
            link(records, partners[key][0], ids[0], ("Honest", "Scheming"))


def link(records, first, second, names):
    """Link two records for side-by-side comparison, with `first` on the left."""
    for position, (ident, other) in enumerate(((first, second), (second, first))):
        records[ident]["summary"].update(twin_id=other, twin_side=names[position], twin_position=position)


def clear_missing_twins(selection):
    """Remove unavailable comparison links without modifying the source collection."""
    for ident, record in selection.items():
        summary = record["summary"]
        if "twin_id" in summary and summary["twin_id"] not in selection:
            summary = summary.copy()
            for key in ("twin_id", "twin_side", "twin_position"):
                summary.pop(key, None)
            selection[ident] = {**record, "summary": summary}


def comparison_text(message):
    """Compare content, calls and outputs, ignoring generated message and call identifiers."""
    text = message.get("content")
    pieces = [message.get("name"), text if isinstance(text, str) else json.dumps(text, ensure_ascii=False, sort_keys=True)]
    for call in message.get("tool_calls") or []:
        pieces.append(json.dumps({k: v for k, v in call.items() if k != "id"}, ensure_ascii=False, sort_keys=True, indent=2))
    if message.get("error") is not None:
        pieces.append(json.dumps(message["error"], ensure_ascii=False, sort_keys=True))
    return message.get("role", ""), "\n".join(str(p) for p in pieces if p)


def compare(record, twin):
    """Align two linked records. The side names come from the data that linked them."""
    if record["summary"]["twin_position"] > twin["summary"]["twin_position"]:
        record, twin = twin, record
    sides = [[comparison_text(m) for m in r["trajectory"]["messages"]] for r in (record, twin)]
    alignment = SequenceMatcher(None, sides[0], sides[1], autojunk=False).get_opcodes()
    scores = [side["trajectory"].get("score") for side in (record, twin)]
    return {"side_names": [r["summary"]["twin_side"] for r in (record, twin)],
            "record_scores": [s if type(s) is int or type(s) is float and math.isfinite(s) else None for s in scores],
            "records": [record["summary"]["id"], twin["summary"]["id"]],
            "messages": sides, "alignment": alignment}
