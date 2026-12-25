"""What a catalog entry does to the rows it opens: its drop rules leave rows out, and its
added fields table gives the records more top-level fields, matched by source ID.
"""
import hashlib
import json
import re
import zlib
from collections import Counter, deque
from pathlib import Path

from loupe_core.datasets.locations import kind
from loupe_core.formats import trajectory_pairs


def scalar(value):
    return value is None or isinstance(value, (str, int, bool)) or isinstance(value, float) and value == value \
        and abs(value) != float("inf")


def validate_drop(rules):
    """An entry's drop rules as a list of mappings from a field to the value, or the list of values, to leave out.
    One mapping stands for a list of one."""
    rules = [rules] if isinstance(rules, dict) else rules
    if not isinstance(rules, list) or not all(isinstance(rule, dict) and rule for rule in rules):
        raise ValueError("drop must be a list of rules, each a mapping from a field to the values to leave out")
    cleaned = []
    for rule in rules:
        for field, values in rule.items():
            if not isinstance(field, str) or not field.strip():
                raise ValueError("A drop rule's fields must be named")
            listed = values if isinstance(values, list) else [values]
            if not listed or not all(map(scalar, listed)):
                raise ValueError(f"The drop rule for {field} must give text, a number, true, false, or null, or a list of them")
        cleaned.append(dict(rule))
    return cleaned


def same_value(wanted, found):
    """Whether a rule's value is a row's value, as JSON compares them: true and false are only
    themselves, numbers are equal by value, and null is a field the row lacks or leaves empty,
    as a blank CSV or TSV cell does."""
    if wanted is None:
        return found is None or found == ""
    if isinstance(wanted, bool) or isinstance(found, bool):
        return wanted is found
    if isinstance(wanted, (int, float)) and isinstance(found, (int, float)):
        return wanted == found
    return type(wanted) is type(found) and wanted == found


# A rule's field is one of the row's own top-level fields. These two also name what Loupe
# shows for a row that has no such field of its own.
DROP_SUMMARY_FIELDS = ("split", "label")


def row_fields(record):
    """A record's top-level fields for the drop rules. A CSV or TSV row keeps its cells under table_row,
    and a header's own cell wins over a field such as label or id that Loupe synthesized beside it."""
    row = record["trajectory"]
    cells = row.get("table_row")
    return {**row, **(cells if isinstance(cells, dict) else {})}


def drop_rows(records, rules):
    """(records the rules keep, how many they leave out). A row is left out when it matches every
    field of any one rule. A field that no row has is a mistake in the rule, so it is reported."""
    rows = {ident: row_fields(record) for ident, record in records.items()}
    known = set().union(*rows.values()) if rows else set()
    unknown = sorted({field for rule in rules for field in rule} - known - set(DROP_SUMMARY_FIELDS))
    if unknown:
        raise ValueError(f"The drop rules name {', '.join(unknown)}, which no row has")

    def value(ident, field):
        if field in rows[ident] or field not in DROP_SUMMARY_FIELDS:
            return rows[ident].get(field)
        return records[ident]["summary"][field]

    def matches(ident, rule):
        return all(any(same_value(wanted, value(ident, field)) for wanted in (values if isinstance(values, list) else [values]))
                   for field, values in rule.items())
    kept = {ident: record for ident, record in records.items() if not any(matches(ident, rule) for rule in rules)}
    if not kept:
        raise ValueError("The drop rules leave out every row")
    trajectory_pairs.clear_missing_twins(kept)
    return kept, len(records) - len(kept)


def validate_fields(spec):
    """An entry's added fields: a local table (`file`), the table column that holds each record's
    source ID (`key`, `id` by default), and optionally the `columns` to add (every other column
    by default). A list of key columns ends with the ID column; the columns before it match the
    records' own fields of the same names."""
    if isinstance(spec, str):
        spec = {"file": spec}
    if not isinstance(spec, dict) or not isinstance(spec.get("file"), str) or not spec["file"].strip():
        raise ValueError("fields must name a local table file, as fields: {file: labels.csv, key: id}")
    unknown = sorted(map(str, set(spec) - {"file", "key", "columns"}))
    if unknown:
        raise ValueError(f"fields takes file, key, and columns, not {', '.join(unknown)}")
    if kind(spec["file"].strip()) != "local":
        raise ValueError(f"The fields table must be a local file, not {spec['file']}; Loupe does not download it")
    cleaned = {"file": spec["file"].strip()}
    if spec.get("key") is not None:
        key = spec["key"]
        names = [key] if isinstance(key, str) else key if isinstance(key, list) and key else None
        if names is None or not all(isinstance(name, str) and name.strip() for name in names):
            raise ValueError("The fields key must name a column of the table, or list columns, as key: [dataset, id]")
        names = [name.strip() for name in names]
        if len(set(names)) != len(names):
            raise ValueError("The fields key lists a column more than once")
        cleaned["key"] = names[0] if isinstance(key, str) else names
    if spec.get("columns") is not None:
        columns = spec["columns"]
        if not isinstance(columns, list) or not columns or not all(isinstance(c, str) and c.strip() for c in columns):
            raise ValueError("The fields columns must be a list of the table's column names")
        cleaned["columns"] = list(dict.fromkeys(c.strip() for c in columns))
    return cleaned


def fields_path(spec, base):
    """Where an entry's added fields table is: relative to the catalog file, or absolute."""
    return (base / Path(spec["file"]).expanduser()).resolve()


def entry_table(entry, base):
    """Where an entry's added fields table is, or None when it adds none."""
    return fields_path(entry["fields"], base) if entry.get("fields") else None


def fields_digest(spec, base):
    """The sha256 of an entry's added fields table, or None when it cannot be read."""
    total = hashlib.sha256()
    try:
        with fields_path(spec, base).open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                total.update(chunk)
        return "sha256:" + total.hexdigest()
    except OSError:
        return None


def table_rows(path):
    """(column names, rows as mappings) of a CSV, TSV, or JSON Lines table, optionally gzipped.
    Blank cells are left out of the rows. CSV and TSV cells stay text, as Loupe reads a table dataset's cells."""
    import gzip
    suffixes = [s.lower() for s in path.suffixes]
    compressed = suffixes[-1:] == [".gz"]
    suffix = suffixes[-2] if compressed and len(suffixes) > 1 else suffixes[-1] if suffixes else ""
    opener = (lambda: gzip.open(path, "rt", encoding="utf-8-sig", newline="")) if compressed \
        else (lambda: path.open(encoding="utf-8-sig", newline=""))
    if suffix in (".csv", ".tsv"):
        import csv
        with opener() as stream:
            reader = csv.DictReader(stream, delimiter="\t" if suffix == ".tsv" else ",", strict=True)
            try:
                if not reader.fieldnames or any(not name.strip() for name in reader.fieldnames) \
                        or len(set(reader.fieldnames)) != len(reader.fieldnames):
                    raise ValueError(f"{path.name} needs a first row of nonempty, unique column names")
                rows = []
                for row in reader:
                    # DictReader keeps extra cells under None and pads short rows with None.
                    if None in row or None in row.values():
                        count = len(reader.fieldnames) + len(row[None]) if None in row \
                            else sum(value is not None for value in row.values())
                        raise ValueError(f"{path.name}, line {reader.line_num}: "
                                         f"expected {len(reader.fieldnames)} cells, found {count}")
                    rows.append({key: value for key, value in row.items() if value != ""})
                return list(reader.fieldnames), rows
            except csv.Error as exc:
                raise ValueError(f"{path.name} is not a readable {suffix[1:].upper()} table: {exc}") from None
    if suffix in (".jsonl", ".ndjson"):
        with opener() as stream:
            rows = [json.loads(line) for line in stream if line.strip()]
        if not all(isinstance(row, dict) for row in rows):
            raise ValueError(f"Each line of {path.name} must be a JSON object")
        return list(dict.fromkeys(key for row in rows for key in row)), \
            [{key: value for key, value in row.items() if value is not None and value != ""} for row in rows]
    raise ValueError(f"{path.name} is not a CSV, TSV, or JSON Lines table (optionally .gz)")


def add_fields(records, spec, base):
    """Add the table's columns to the records as top-level fields, matched by the record's source ID
    in the key column. A row with a split matches only records in that split,
    and rows that still share an ID match the records with it in file order. Returns how many records gained fields and the note that says so."""
    from loupe_core.formats.record_builder import QUOTE_SUFFIX, SUMMARY_FIELD_LIMIT, SUMMARY_FIELD_SKIP, record_fields, record_quotes
    path = fields_path(spec, base)
    if not path.is_file():
        raise ValueError(f"The fields table is missing: no file at {path}")
    try:
        header, rows = table_rows(path)
    except (OSError, UnicodeError, ValueError, EOFError, zlib.error) as exc:
        # A truncated or damaged .gz table raises EOFError or zlib.error.
        raise ValueError(f"The fields table at {path} cannot be read: {exc or type(exc).__name__}") from None
    key = spec.get("key", "id")
    # A list of key columns ends with the ID column. Each column before it holds a value of the record field
    # with the same name, such as the dataset a record came from, so an ID repeated across them is told apart.
    keys = [key] if isinstance(key, str) else list(key)
    key, matched_on = keys[-1], keys[:-1]
    for column in keys:
        if column not in header:
            raise ValueError(f"The fields table {path.name} has no {column} column; "
                             + ("name the ID column with key" if column == key else "list only the table's columns in key"))
    # A row with no ID cannot match any record, so it counts among the rows that matched none.
    keyless = sum(any(column not in row for column in keys) for row in rows)
    rows = [row for row in rows if all(column in row for column in keys)]
    ids = [(*(key_text(row[column]) for column in matched_on), str(row[key])) for row in rows]
    # A row that names its split matches only the records with its ID in that split, and rows that
    # share a split and ID go to the records with them in the order both files list them. A repeated ID's
    # row with no split then cannot be told from the others with its ID, so it matches no record;
    # a row with no split whose ID the table lists once matches the records with that ID in any split.
    # A table that names none of the records' splits, such as one that calls the whole dataset "all"
    # where Loupe names its split after the file, names its splits differently, so it matches by ID alone.
    # A split listed in key is already matched as a key column.
    splits = {str(record["summary"].get("split")) for record in records.values()}
    by_split = "split" not in keys and any(str(row["split"]) in splits for row in rows if "split" in row)
    repeated = {ident for ident, count in Counter(ids).items() if count > 1}
    by_key: dict = {}
    unsplit = 0
    for row, ident in zip(rows, ids):
        if by_split and "split" not in row and ident in repeated:
            unsplit += 1
            continue
        by_key.setdefault((str(row["split"]), ident) if by_split and "split" in row else ident, deque()).append(row)
    # The table's own split column only matches rows to records; Loupe shows each record's split itself.
    # The key columns only match rows to records too, so they are not added even when columns lists them.
    columns = [c for c in spec["columns"] if c not in keys] if spec.get("columns") \
        else [c for c in header if c not in (*keys, "split")]
    missing = [c for c in columns if c not in header]
    if missing:
        raise ValueError(f"The fields table {path.name} has no column {', '.join(missing)}")
    # Loupe fills these in each record's summary itself, so an added one would be hidden from the reader.
    reserved = sorted(set(columns) & SUMMARY_FIELD_SKIP)
    if reserved:
        raise ValueError(f"The fields table {path.name} cannot add {', '.join(reserved)}, which Loupe keeps for each "
                         f"record's own summary; rename the column or list the columns to add")
    # Each added column takes one of the summary's fields, except a quote beside its own field,
    # so more than the summary holds would leave some out of grouping and filtering.
    shown = [c for c in columns if not (c.endswith(QUOTE_SUFFIX) and c.removesuffix(QUOTE_SUFFIX) in columns)]
    if len(shown) > SUMMARY_FIELD_LIMIT:
        raise ValueError(f"The fields table {path.name} adds {len(shown):,} fields, but a record's summary holds "
                         f"{SUMMARY_FIELD_LIMIT}; list at most {SUMMARY_FIELD_LIMIT} columns to add")
    # Rows that share every key column go to their records in file order, which the note reports.
    groups = {id(waiting): tuple(waiting) for waiting in by_key.values()}
    matched, clashes, in_order = 0, set(), 0
    keyed = []
    for record in records.values():
        summary = record["summary"]
        own = row_fields(record)
        # A record's dataset is the one Loupe shows and filters on (field_text in record_search.py): its title first.
        # Its split is likewise the one Loupe shows, which the matching by split above also uses.
        found = [next((v for v in (summary.get("dataset_title"), summary.get("dataset"), own.get("dataset")) if v is not None), None)
                 if column == "dataset" else summary.get("split") if column == "split" and summary.get("split") is not None
                 else own[column] if column in own else summary.get(column) for column in matched_on]
        if any(value is None for value in found):
            continue
        ident = (*map(key_text, found), str(summary["source_id"]))
        # Only a numeric record value matches a cell by its decimal value; a textual one, such as "1.0",
        # matches only a cell with the same text, so "1.00" goes to another record, and so does a JSON number 1.0.
        exact = [(column, value) for column, value in zip(matched_on, found) if isinstance(value, str)]
        keyed.append((record, summary, own, ident, exact))
    def fits(row, exact):
        return all(isinstance(row[column], str) and row[column] == value for column, value in exact)

    def fitting(entry):
        """The rows a record fits, those of its split first, each with the group that holds it."""
        _, summary, _, ident, exact = entry
        for group in (by_split and by_key.get((str(summary.get("split")), ident)), by_key.get(ident)):
            for row in group or ():
                if fits(row, exact):
                    yield row, group

    # A numeric record value also takes a row a textual one needs, so the records with more textual values
    # choose their rows first; records with as many keep their order, so shared rows still go in file order.
    order = sorted(keyed, key=lambda entry: -len(entry[4]))
    taken: dict[int, int] = {}  # A row's id to the index of the record holding it.
    held: dict[int, tuple] = {}  # A record's index to its row and group.

    def hand_on(start):
        """Give order[start] a row by moving the records that hold the rows it fits to other rows they fit.
        With two or more textual values, records with as many can each need a row the other could take first."""
        reached, queue = {}, deque([start])
        while queue:
            current = queue.popleft()
            for row, group in fitting(order[current]):
                if id(row) in reached:
                    continue
                reached[id(row)] = (current, row, group)
                if id(row) in taken:
                    queue.append(taken[id(row)])
                    continue
                # Each record on the path takes the row that reached the next, down to the free row.
                while True:
                    holder, row, group = reached[id(row)]
                    previous = held.get(holder)
                    held[holder], taken[id(row)] = (row, group), holder
                    if holder == start:
                        return
                    # Every record on the path but start was reached through the row it held.
                    assert previous is not None
                    row = previous[0]

    for index, entry in enumerate(order):
        free = next(((row, group) for row, group in fitting(entry) if id(row) not in taken), None)
        if free:
            held[index], taken[id(free[0])] = free, index
        elif len(matched_on) > 1:
            # With one value, every record that fits only some of another's rows chose first, and a record took
            # the row without a split only when none of its split's was free, so no row could be handed on.
            hand_on(index)
    for index, (record, summary, own, _ident, exact) in enumerate(order):
        if index not in held:
            continue
        row, waiting = held[index]
        in_order += sum(fits(other, exact) for other in groups[id(waiting)]) > 1
        waiting.remove(row)
        added = {c: row[c] for c in columns if c in row}
        clashes |= {c for c in added if c in own and not same_value(added[c], own[c])}
        if clashes:
            continue
        record["trajectory"] = {**record["trajectory"], **added}
        # The added columns come first, so the summary's field limit cannot leave them out.
        fields = record_fields({**added, **record["trajectory"]})
        if fields:
            summary["fields"] = fields
        record["quotes"] = record_quotes({**added, **record["trajectory"]})
        matched += 1
    if clashes:
        raise ValueError(f"The records already have {', '.join(sorted(clashes))} with other values; "
                         f"list the columns to add from {path.name}")
    if not matched:
        raise ValueError(f"No record's source ID is in the {key} column of {path.name}" if not matched_on else
                         f"No record's {', '.join(matched_on)} and source ID match a row's {', '.join(keys)} in {path.name}")
    unused = keyless + unsplit + sum(map(len, by_key.values()))
    note = f"Added {len(columns):,} field{'s' if len(columns) != 1 else ''} from {path.name} to {matched:,} of {len(records):,} records" \
        + (f"; {unused:,} of its rows matched no record." if unused else ".")
    if in_order:
        names = ", ".join(keys)
        note += f" {in_order:,} of those records share their {names} with another row and were matched in file order;" \
            " add a column to key that tells them apart."
    return matched, note


def key_text(value):
    """A key cell or record field as text, so a CSV cell matches the JSON value it was written from."""
    if isinstance(value, bool):
        return "true" if value else "false"
    # A float goes by its decimal spelling, as a writer would put it in a CSV cell, not its binary value:
    # 1e23 is 99999999999999991611392 in binary but 1e+23 in text.
    if isinstance(value, float):
        value = repr(value)
    # A CSV cell stays text, so a number written as 1.0, 1e+20, 1.50 or 15e-1 reads like the record's float above,
    # in plain decimal with no trailing fractional zeros. The digits move as text, since a float would round them.
    number = isinstance(value, str) and re.fullmatch(r"([+-]?)(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d{1,4}))?", value)
    if number and (number[3] or number[4]):
        sign, whole, fraction, exponent = number[1], number[2], number[3] or "", int(number[4] or 0)
        digits, point = whole + fraction, len(whole) + exponent
        digits = "0" * max(-point, 0) + digits + "0" * max(point - len(digits), 0)
        point = max(point, 0)
        whole, fraction = digits[:point].lstrip("0") or "0", digits[point:].rstrip("0")
        text = whole + ("." + fraction if fraction else "")
        return ("-" if sign == "-" and text != "0" else "") + text
    return str(value)
