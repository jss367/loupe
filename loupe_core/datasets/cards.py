"""Dataset cards and field definitions: what a dataset's labels and fields mean.

A catalog entry, or the files chosen in Open dataset, can name a dataset card, a local YAML
file with the dataset's label definitions, the fields it describes, and its named splits.
The catalog itself can define what the values of a dataset field mean (field_definitions).
"""
import datetime
import hashlib
import json
from pathlib import Path

import yaml

from loupe_core.datasets import named_splits
from loupe_core.datasets.locations import kind


def entry_card(entry, base):
    """The label definitions in an entry's dataset card, read as Open dataset reads a card chosen with
    the data files, or None when the entry names no card. The card is a local file, relative to the
    catalog file or absolute, wherever the data lives: a remote card would not be covered by the
    entry's pin, so Loupe does not download one."""
    card = entry.get("card")
    if card is None:
        return None
    if kind(card) != "local":
        raise ValueError(f"The card for {entry['name']} must be a local file, relative to the catalog file or absolute, "
                         f"not {card}; Loupe does not download cards")
    path = (base / Path(card).expanduser()).resolve()
    if not path.is_file():
        raise ValueError(f"The card for {entry['name']} is missing: no file at {path}")
    try:
        return registry_metadata(path)
    except (OSError, ValueError) as exc:
        raise ValueError(f"The card for {entry['name']} at {path} cannot be read: {exc}") from None


def card_map_paths(card):
    """The paths a dataset card's named splits read their map files from, including where a missing map may yet be
    created, or none when the card cannot be read."""
    try:
        splits = registry_metadata(Path(card)).get("derived_splits", [])
    except (OSError, ValueError):
        return []
    card_dir = Path(card).resolve().parent
    return [path for split in splits for path in named_splits.watched_paths(split["file"], card_dir)]


def card_splits(entry, base):
    """The named splits in an entry's card, each with where its map file is but without reading it."""
    return (entry_card(entry, base) or {}).get("derived_splits") or []


def listed_card(entry, base):
    """What the catalog page shows of an entry's card: its id, its file's name and hash, and the fields it describes,
    or the reason it cannot be read. A card Loupe cannot read stops the dataset from opening, not the listing.
    The hash names the card however the catalog spells its path, so the page counts it once."""
    try:
        card = entry_card(entry, base)
    except ValueError as exc:
        return {"error": str(exc)}
    return {"id": card["id"], "file": card["file"], "sha256": card["sha256"], "axes": card["axes"]}


DEFINITION_KEYS = ("title", "description", "values")


def field_definitions(definitions):
    """The catalog's field_definitions, checked: a mapping from a dataset field, such as role, to an optional
    title and description and a mapping from each of the field's values to what it means. A value's meaning is
    text, or a mapping from a heading of your own, such as used_for, to text. Returns them as text throughout."""
    if definitions is None:
        return {}
    if not isinstance(definitions, dict):
        raise ValueError("field_definitions must be a mapping from a dataset field to what its values mean")

    def text(value, where):
        if value is None or isinstance(value, (dict, list, bool)):
            raise ValueError(f"field_definitions.{where} must be text")
        return card_text(value)
    checked = {}
    for field, definition in definitions.items():
        definition = {} if definition is None else definition
        if not isinstance(definition, dict):
            raise ValueError(f"field_definitions.{field} must be a mapping with a title, a description, or values")
        unknown = [str(key) for key in definition if key not in DEFINITION_KEYS]
        if unknown:
            raise ValueError(f"field_definitions.{field} has {', '.join(unknown)}; a definition has only a title, a description, and values")
        found = {key: text(definition[key], f"{field}.{key}") for key in ("title", "description") if definition.get(key) is not None}
        values = {} if definition.get("values") is None else definition["values"]
        if not isinstance(values, dict):
            raise ValueError(f"field_definitions.{field}.values must be a mapping from each value to what it means")
        found["values"] = {}
        for value, meaning in values.items():
            name = card_text(value)
            if isinstance(meaning, dict):
                found["values"][name] = {card_text(key): text(part, f"{field}.values.{name}.{key}")
                                           for key, part in meaning.items()}
            else:
                found["values"][name] = text(meaning, f"{field}.values.{name}")
        checked[card_text(field)] = found
    return checked


def registry_metadata(path):
    """Read label definitions and recorded doubts from a user-selected dataset card."""
    try:
        raw = path.read_bytes()
        card = yaml.safe_load(raw.decode("utf-8"))
    except yaml.YAMLError as exc:
        raise ValueError(f"Invalid registry card {path.name}: {exc}") from None
    if not isinstance(card, dict) or not isinstance(card.get("id"), str):
        raise ValueError("The registry card needs a dataset id")
    # Cards written before label_definitions named the same mapping scheming_definition.
    definition = card.get("label_definitions", card.get("scheming_definition"))
    if not isinstance(definition, dict):
        raise ValueError("The registry card needs a label_definitions mapping")
    about = {"label_field": "Label field", "label_from": "Label origin", "checked_by": "Verification",
             "excluded": "Exclusions", "source": "Definition source", "doubt": "Reliability"}
    # Every other key names a label, shown as written, in the card's order.
    labels = [(str(key), value) for key, value in definition.items() if key not in about and key != "by_split"]
    fields = [("Label field", definition.get("label_field")), *labels,
              *((title, definition.get(key)) for key, title in about.items() if key != "label_field")]
    by_split = definition.get("by_split") or {}
    if not isinstance(by_split, dict):
        raise ValueError("Registry by_split must be a mapping")
    for split, overrides in by_split.items():
        if isinstance(overrides, dict):
            fields.extend((f"{split} · {key}", value) for key, value in overrides.items())
    axes = card.get("coverage_axes") or {}
    if not isinstance(axes, dict):
        raise ValueError("Registry coverage_axes must be a mapping")
    fields.extend((f"{axis} reliability", info.get("doubt")) for axis, info in axes.items() if isinstance(info, dict))
    # Named splits are checked once the records load; named_splits.apply takes them out of the card then.
    splits = named_splits.describe(named_splits.validate(card.get("derived_splits")), path.resolve().parent)
    return {"id": card["id"], "file": path.name, "sha256": hashlib.sha256(raw).hexdigest(),
            "fields": [(label, value) for label, value in fields if isinstance(value, str) and value.strip()],
            "axes": card_axes(axes, path.name),
            **({"derived_splits": splits} if splits else {})}


# Where the values of a field that a card describes came from: read from the data's metadata, computed
# from the data, estimated by a classifier, or set by hand.
AXIS_SOURCES = ("metadata", "computed", "classifier", "manual")
# What a card can say about each field, in the order the pages show it.
AXIS_KEYS = ("source", "field", "how", "map", "classifier", "run", "doubt")


def card_text(value):
    """A card's value as text: text as written, a number or a date as it reads, and anything else as JSON."""
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, datetime.date):
        return value.isoformat()
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return str(value)
    return json.dumps(value, ensure_ascii=False, default=str)


def card_axes(axes, card):
    """The fields that a card's coverage_axes describe, in the card's order. Each has its name, the known keys
    it gives as text, and any other keys as [key, text] pairs. A field may give only a doubt, as cards
    written before sources did, or nothing at all."""
    described = []
    for axis, info in axes.items():
        info = {} if info is None else info
        if not isinstance(info, dict):
            raise ValueError(f"The card {card} must give coverage_axes.{axis} as a mapping, such as {{source: metadata}}")
        found: dict = {"name": str(axis)}
        for key in AXIS_KEYS:
            value = info.get(key)
            if isinstance(value, (dict, list, bool)):
                raise ValueError(f"The card {card} must give coverage_axes.{axis}.{key} as text")
            if value is not None and card_text(value):
                found[key] = card_text(value)
        if "source" in found:
            found["source"] = found["source"].lower()
            if found["source"] not in AXIS_SOURCES:
                raise ValueError(f"The card {card} gives coverage_axes.{axis} the source {info['source']!r}; "
                                 f"a source is one of {', '.join(AXIS_SOURCES[:-1])}, or {AXIS_SOURCES[-1]}")
        other = [[str(key), card_text(value)] for key, value in info.items() if key not in AXIS_KEYS and value is not None]
        if other:
            found["other"] = other
        described.append(found)
    return described
