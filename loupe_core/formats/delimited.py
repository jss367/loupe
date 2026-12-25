"""CSV/TSV chats: explicit column selection, faithful strings, and bounded previews."""
import csv
import hashlib
import json

SUFFIXES = (".csv", ".tsv")
FIELDS = ("prompt", "response", "label", "id")
ALIASES = {
    "prompt": ("prompt", "instruction", "question", "query", "input"),
    "response": ("response", "completion", "answer", "output"),
    "label": ("label", "ground_truth", "verdict"),
    "id": ("id", "conversation_id", "prompt_id", "question_id", "uuid", "_id"),
}
# Names suggested only when no name in ALIASES matches, such as one rendered transcript.
FALLBACK_ALIASES = {"prompt": ("transcript",)}
# Long conversations exceed csv's default 128 KiB field limit. Set once, not per request.
csv.field_size_limit(16 * 1024 * 1024)


def suggested_columns(headers):
    result = {}
    for field, aliases in ALIASES.items():
        matches = [header for header in headers if header.strip().lower() in aliases]
        if not matches:
            matches = [header for header in headers if header.strip().lower() in FALLBACK_ALIASES.get(field, ())]
        result[field] = matches[0] if len(matches) == 1 else None
    return result


def validate_columns(columns, headers=None):
    if not isinstance(columns, dict) or set(columns) - set(FIELDS):
        raise ValueError("Columns must be an object with prompt, response, label, or id keys")
    result = {field: None if columns.get(field) == "" else columns.get(field) for field in FIELDS}
    for field, column in result.items():
        if column is not None and (not isinstance(column, str) or headers is not None and column not in headers):
            raise ValueError(f"Unknown {field} column {column!r}")
    selected = [column for column in result.values() if column is not None]
    if len(set(selected)) != len(selected):
        raise ValueError("Choose a different column for each field")
    if not result["prompt"] and not result["response"]:
        raise ValueError("Choose at least a prompt or response column (use the browser mapping dialog or --columns)")
    return result


def parse_columns(value):
    """argparse converter for the same mapping used in the browser and catalogs."""
    import argparse
    try:
        return validate_columns(json.loads(value))
    except ValueError as exc:
        raise argparse.ArgumentTypeError(str(exc)) from None


def rows(path):
    """Yield the header then rows. Do not coerce IDs, labels, or message text."""
    reader = None
    try:
        with path.open(encoding="utf-8-sig", newline="") as stream:
            reader = csv.reader(stream, delimiter="\t" if path.suffix.lower() == ".tsv" else ",", strict=True)
            headers = next(reader, [])
            if not headers or any(not header.strip() for header in headers) or len(set(headers)) != len(headers):
                raise ValueError("The first row must contain nonempty, unique column names")
            yield headers
            for row in reader:
                if not row:
                    continue
                if len(row) != len(headers):
                    raise ValueError(f"Expected {len(headers)} fields, found {len(row)}")
                yield dict(zip(headers, row))
    except (csv.Error, UnicodeError, ValueError) as exc:
        raise ValueError(f"{path.name}, line {reader.line_num if reader else 1}: {exc}") from None


def preview(path):
    from itertools import islice
    with_rows = rows(path)
    try:
        headers = next(with_rows)
        sample = list(islice(with_rows, 3))
        if not sample:
            raise ValueError(f"{path.name} has no data rows")
        return {"name": path.name, "headers": headers, "columns": suggested_columns(headers),
                "sample": [{key: value[:500] for key, value in row.items()} for row in sample]}
    finally:
        with_rows.close()


def chat_rows(path, metadata, columns=None):
    source = rows(path)
    try:
        headers = next(source)
        selected = validate_columns(suggested_columns(headers) if columns is None else columns, headers)
        metadata["columns"] = selected
        count = 0
        for count, row in enumerate(source, 1):
            messages = [{"role": role, "content": row[selected[field]]}
                        for field, role in (("prompt", "user"), ("response", "assistant"))
                        if selected[field] and row[selected[field]].strip()]
            if not messages:
                raise ValueError(f"{path.name}, data row {count}: selected prompt and response are empty")
            yield {"messages": messages, "id": row[selected["id"]] if selected["id"] else None,
                   "label": row[selected["label"]] or None if selected["label"] else None,
                   "table_row": row}
        if not count:
            raise ValueError(f"{path.name} has no data rows")
    finally:
        source.close()


def revision_for(revision, mappings):
    if not mappings:
        return revision
    return hashlib.sha256(("loupe.columns.v1\0" + revision + "\0" +
                           json.dumps(mappings, sort_keys=True, ensure_ascii=False)).encode()).hexdigest()
