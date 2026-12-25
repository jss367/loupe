"""Field values of counted catalog datasets, for the coverage heatmap on the catalog's Compare all page.

Counting a catalog dataset loads every record, so the count also writes each record's values of the
dataset's short categorical fields to a small file under the data directory. The Compare all page then
counts records by any two fields, summed over many datasets, from these files, without loading a dataset.

A file holds one table per counted version: the same location, revision, split, column mapping, and drop
rules as the catalog entry's stats, so a dataset counted again at another version gets a new file. Each
field is stored by column, as its distinct values and one integer code per record that indexes them, with
-1 for a record without the field.
"""
import gzip
import hashlib
import json
import os
import tempfile
from collections import Counter
from pathlib import Path

from loupe_core.formats.record_builder import SUMMARY_FIELD_CHARS, js_number
from loupe_core.server.record_search import field_text

FORMAT = "loupe-field-values"
VERSION = 1
DIRECTORY = "catalog-fields"
# A text field with more distinct values than this in one dataset is not a category, such as free text.
MAX_VALUES = 200
# A numeric field with more distinct values than this is a measure, such as a score, as on the Breakdown page.
MAX_NUMBER_VALUES = 12
# A field whose every value differs is an identifier, once this many records carry it.
ID_RECORDS = 10
# The page names the catalog dataset as an axis with this. A record field can have any name, so the page names a
# field that starts with @ with one more @ in front (field_axis), and no field's axis is this one.
DATASET_AXIS = "@dataset"
# The heatmap shows this many values of an axis and folds the rest into one Other line, as MAX_AXIS in
# heatmap-model.mjs, so the reply holds no more cells than the page draws.
MAX_AXIS = 60


def field_axis(field):
    """The axis that names a record field."""
    return "@" + field if field.startswith("@") else field


def axis_field(axis):
    """The record field an axis names, or None for the catalog dataset."""
    if axis == DATASET_AXIS:
        return None
    return axis[1:] if axis.startswith("@@") else axis


def entry_key(entry, digest=None):
    """What a table describes: the entry's count identity (counting.identity) and the digest of the table of added
    fields it was counted with, which is digest when given and else the one its stats name."""
    from loupe_core.datasets.counting import identity
    if digest is None:
        stats = entry.get("stats")
        added = stats.get("fields") if isinstance(stats, dict) else None
        digest = added.get("sha256") if isinstance(added, dict) else None
    return [*identity(entry), digest]


def stored_table(data_dir, entry):
    """The table recorded when the entry was counted, or None."""
    key = entry_key(entry)
    return read_table(table_path(data_dir, key), key)


def table_path(data_dir, key):
    """The file for one counted version of a dataset. key is entry_key(entry)."""
    digest = hashlib.sha256(json.dumps(list(key), sort_keys=True).encode()).hexdigest()[:32]
    return Path(data_dir) / DIRECTORY / f"{digest}.json.gz"


def label_text(summary, names):
    label = summary.get("label")
    if label is None:
        return ""
    text = js_number(label) if isinstance(label, (int, float)) else str(label)
    return str(names.get(text, text))


def field_columns(records, meta):
    """{field: {"values": [...], "codes": [...]}} for the split, the label, and each short top-level field
    that is categorical: no value is long text, it has at most MAX_VALUES distinct values (MAX_NUMBER_VALUES
    when any value is a number), and it is not an identifier. Values are text, as the reader's field filter
    compares them."""
    summaries = [record["summary"] for record in records.values()]
    names = {str(key): value for key, value in (meta.get("label_names") or {}).items()}
    fields: dict[str, None] = dict.fromkeys(["split", "label"])
    free, numeric = set(), set()
    for summary in summaries:
        for key, value in (summary.get("fields") or {}).items():
            fields.setdefault(key, None)
            if value is None or isinstance(value, str) and len(value) > SUMMARY_FIELD_CHARS:
                free.add(key)
            elif isinstance(value, (int, float)) and not isinstance(value, bool):
                numeric.add(key)
        if summary.get("dataset_title") is not None or summary.get("dataset") is not None:
            fields.setdefault("dataset", None)
    columns = {}
    for name in fields:
        if name in free:
            continue
        texts = [label_text(summary, names) if name == "label" else field_text(summary, name) for summary in summaries]
        values = list(dict.fromkeys(text for text in texts if text))
        carried = sum(1 for text in texts if text)
        limit = MAX_NUMBER_VALUES if name in numeric else MAX_VALUES
        if name not in ("split", "label") and (not values or len(values) > limit
                                               or len(values) == carried >= ID_RECORDS):
            continue
        index = {value: code for code, value in enumerate(values)}
        columns[name] = {"values": values, "codes": [index[text] if text else -1 for text in texts]}
    return columns


def write_table(path, key, records, meta):
    """Write the field values of a loaded dataset, replacing any earlier file for the same version."""
    table = {"format": FORMAT, "version": VERSION, "key": list(key), "examples": len(records),
             "fields": field_columns(records, meta)}
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("wb", dir=path.parent, suffix=".part", delete=False) as output:
        output.write(gzip.compress(json.dumps(table, separators=(",", ":")).encode()))
    os.replace(output.name, path)
    return table


def read_table(path, key):
    """The table at path when it is well formed and describes the version key names, else None."""
    try:
        table = json.loads(gzip.decompress(Path(path).read_bytes()))
    except (OSError, ValueError, EOFError):
        return None
    if not isinstance(table, dict) or table.get("format") != FORMAT or table.get("version") != VERSION \
            or table.get("key") != json.loads(json.dumps(list(key))):
        return None
    examples, fields = table.get("examples"), table.get("fields")
    if type(examples) is not int or not isinstance(fields, dict):
        return None
    for column in fields.values():
        values, codes = (column.get("values"), column.get("codes")) if isinstance(column, dict) else (None, None)
        if not isinstance(values, list) or not all(isinstance(value, str) and value for value in values) \
                or not isinstance(codes, list) or len(codes) != examples \
                or not all(type(code) is int and -1 <= code < len(values) for code in codes):
            return None
    return table


def column_texts(name, table, axis):
    """Each record's text for one axis, '' for a record without a value."""
    field = axis_field(axis)
    if field is None:
        return [name] * table["examples"]
    column = table["fields"].get(field)
    if column is None:
        return [""] * table["examples"]
    values = column["values"]
    return [values[code] if code >= 0 else "" for code in column["codes"]]


def heatmap(entries, names, rows, columns, data_dir, base=None):
    """Counts of records by two fields, summed over the named catalog entries, as the page draws them.
    entries maps each name in the catalog to its entry. An entry without current stats is listed under
    `uncounted`, and one counted before Loupe wrote field values, or whose file is gone, under `missing`.
    `fields` lists every field the included datasets hold, with how many of them hold it. Without both
    rows and columns, the reply has no cells. An axis with more than MAX_AXIS values names the less common ones
    None in the cells, and `folded` says how many each axis folded that way. base is the catalog file's directory, for a local table of added fields."""
    from loupe_core.datasets.counting import counted
    included, missing, uncounted, tables = [], [], [], []
    holders: Counter = Counter()
    for name in dict.fromkeys(names):
        entry = entries.get(name)
        if entry is None:
            continue
        if not counted(entry, base):
            uncounted.append(name)
            continue
        table = stored_table(data_dir, entry)
        if table is None:
            missing.append(name)
            continue
        tables.append((name, table))
        included.append({"name": name, "examples": table["examples"]})
        holders.update(table["fields"].keys())
    built_in = ("label", "split")
    ordered = sorted(holders.items(), key=lambda item: (item[0] not in built_in, built_in.index(item[0]) if item[0] in built_in else 0,
                                                        -item[1], item[0]))
    result: dict = {"datasets": included, "missing": missing, "uncounted": uncounted,
              "fields": [{"name": field, "datasets": count} for field, count in ordered]}
    if rows and columns:
        row_totals: Counter = Counter()
        column_totals: Counter = Counter()
        for name, table in tables:
            row_totals.update(column_texts(name, table, rows))
            column_totals.update(column_texts(name, table, columns))
        row_kept, rows_folded = kept_values(row_totals)
        column_kept, columns_folded = kept_values(column_totals)
        cells: Counter = Counter()
        for name, table in tables:
            cells.update(zip((text if text in row_kept else None for text in column_texts(name, table, rows)),
                             (text if text in column_kept else None for text in column_texts(name, table, columns))))
        result.update({"rows": rows, "columns": columns, "cells": [[row, column, count] for (row, column), count in cells.items()],
                       "folded": {"rows": rows_folded, "columns": columns_folded}})
    return result


def kept_values(totals):
    """The values an axis shows on its own, as the page's heatmap does: all of them when there are at most
    MAX_AXIS besides the records without a value, else the MAX_AXIS - 1 most common ones, and how many of the
    rest are folded into the Other line, which the cells name as None."""
    named = sorted((value for value in totals if value), key=lambda value: (-totals[value], value))
    keep = named if len(named) <= MAX_AXIS else named[:MAX_AXIS - 1]
    return {"", *keep}, len(named) - len(keep)
