"""The values a catalog dataset's records hold, compactly, for the coverage page.

The coverage page counts the records of several catalog datasets by two of their fields at once, so it needs every
record's value of every short field, but not the records themselves. One table per dataset holds, for each field,
the distinct values and each record's position in that list. Each named split the dataset's card lists (see
named_splits.py) is held the same way, with the part each record is in.
"""
from loupe_core.server.record_search import field_text

# A field with more distinct values than this in one dataset is an ID or free text, which no matrix can show.
MAX_VALUES = 200


def tabulate(records, meta=None):
    """{"records": count, "label_names": {label: name}, "columns": {field: {"values": [...], "codes": [...]}}} for a loaded
    collection. Each record's code is its value's index in `values`, or -1 when it has no value. `label` is the record's
    own label as the reader's label filter compares it, and `split` its split; every other column is a short top-level
    field, read as the reader's field filter reads it, so a count's records can be listed with that filter."""
    summaries = [record["summary"] for record in records.values()]
    names = [name for name in dict.fromkeys(key for summary in summaries for key in summary.get("fields") or {})
             if name not in ("label", "split")]
    columns = {}
    for name, read in [("label", lambda s: "" if s.get("label") is None else str(s["label"])),
                       ("split", lambda s: field_text(s, "split")),
                       *[(name, lambda s, name=name: field_text(s, name)) for name in names]]:
        values: dict[str, int] = {}
        codes = []
        for summary in summaries:
            text = read(summary)
            codes.append(-1 if text == "" else values.setdefault(text, len(values)))
            if len(values) > MAX_VALUES:
                break
        if len(values) > MAX_VALUES or not values:
            continue
        columns[name] = {"values": list(values), "codes": codes}
    label_names = {str(value): name for value, name in ((meta or {}).get("label_names") or {}).items()}
    return {"records": len(summaries), "label_names": label_names, "columns": columns,
            "named_splits": named_columns(records.values(), (meta or {}).get("named_splits"))}


def named_columns(records, declared=None):
    """{handle: {"values": [part, ...], "codes": [...]}} for the named splits that hold any of the records, each code
    the index of the part the record is in, or -1 when the split doesn't hold it. A record a split's map lists under
    several parts is read as the first. A split in `declared` (meta["named_splits"]) whose map was read but holds none
    of the records is kept with its map's parts and every code -1, so it reads as empty rather than as missing."""
    records = list(records)
    columns: dict[str, dict] = {}
    positions: dict[str, dict[str, int]] = {}
    for index, record in enumerate(records):
        for handle, part in record.get("named_splits") or []:
            column = columns.get(handle)
            if column is None:
                column = columns[handle] = {"values": [], "codes": [-1] * len(records)}
                positions[handle] = {}
            if column["codes"][index] >= 0:
                continue
            parts = positions[handle]
            if part not in parts:
                parts[part] = len(column["values"])
                column["values"].append(part)
            column["codes"][index] = parts[part]
    for split in declared or []:
        handle, check = split.get("handle"), split.get("check")
        if handle and check is not None and handle not in columns:
            columns[handle] = {"values": list(check.get("parts") or {}), "codes": [-1] * len(records)}
    return columns
