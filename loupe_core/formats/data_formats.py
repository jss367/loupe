"""File names and text decoding shared by every dataset entry point."""
import gzip
import json
import math
import re
import zlib
from pathlib import Path

LINE_SUFFIXES = (".jsonl", ".ndjson", ".jsonl.gz", ".ndjson.gz")
JSON_SUFFIXES = (".json", *LINE_SUFFIXES)
DATA_SUFFIXES = (*JSON_SUFFIXES, ".parquet", ".eval", ".csv", ".tsv")


def data_suffix(path):
    name = str(path).lower()
    return next((suffix for suffix in DATA_SUFFIXES if name.endswith(suffix)), "")


def data_stem(path):
    name = Path(path).name
    suffix = data_suffix(name)
    return name[:-len(suffix)] if suffix else Path(name).stem


def decode_bytes(name, raw):
    if data_suffix(name).endswith(".gz"):
        try:
            return gzip.decompress(raw)
        except (OSError, EOFError, zlib.error) as exc:
            raise ValueError(f"Cannot decompress {name}: invalid gzip data ({exc})") from None
    return raw


class NonFiniteJSON(ValueError):
    """JSON text that holds NaN, Infinity, or a number too large for a float. JSON.parse rejects the first two,
    and the server can send none of them to the browser."""


def parse_json(text, non_finite=None):
    """Parse JSON text or bytes, refusing NaN, Infinity, and -Infinity as JSON.parse does, and a number such as
    1e400 that Python reads as infinity. Given a list as non_finite, the values are kept and the list receives how
    each one was written, for a caller that refuses only the ones that would reach the browser."""
    def constant(name):
        if non_finite is None:
            raise NonFiniteJSON(f"JSON.parse rejects {name}.")
        non_finite.append(name)
        return float(name)

    def number(written):
        value = float(written)
        if math.isinf(value):
            if non_finite is None:
                raise NonFiniteJSON(f"The number {written} is too large to send to the browser.")
            non_finite.append(written)
        return value

    return json.loads(text, parse_constant=constant, parse_float=number)


def require_finite(body, name):
    """Refuse a response body that holds NaN or Infinity. `name` says what the body is in the message."""
    try:
        json.dumps(body, allow_nan=False)
    except ValueError:
        raise ValueError(f"{name} holds NaN or Infinity, which JSON.parse rejects.") from None


def json_lines_rows(text):
    """The rows of JSON Lines text, blank lines left out. Only newline delimiters end a row: str.splitlines
    also breaks at characters JSON allows unescaped inside a string, such as U+2028 and U+2029."""
    return [line for line in re.split(r"\r\n|\r|\n", text) if line.strip()]


def complete_lines(raw):
    """JSON Lines bytes without an unfinished last line: one with no line break after it that is not yet valid JSON,
    as when a running job is partway through writing it. A last line that parses is kept, with or without a break."""
    cut = max(raw.rfind(b"\n"), raw.rfind(b"\r")) + 1
    if raw[cut:].strip():
        try:
            json.loads(raw[cut:])
        except ValueError:  # Also a multibyte character cut in half, which fails to decode.
            return raw[:cut]
    return raw
