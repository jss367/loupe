"""Hugging Face Session Trace Simple Format (STS-Format) files as Loupe conversation records.

The format is documented at https://huggingface.co/docs/hub/session-traces-format. A file is JSON Lines:
a session header line (`type: "session"`, `harness`, `id`, optional `name`), then one line per message
(`type: "message"` and a `message` object with `role`, `content`, and optionally `reasoningContent`,
`toolCalls`, `toolCallId`, `timestamp` in epoch milliseconds, and `model`). Loupe also reads a file that
holds several sessions, each starting at its own header line.
"""
import json
from datetime import datetime, timezone

ROLES = ("user", "assistant", "system", "tool")
# Header keys that would replace a record's structure rather than describe it.
RESERVED = {"type", "messages", "spans"}


def is_session_trace(items):
    """True when these JSON Lines rows open with a session header that names a harness."""
    if not items:
        return False
    header = items[0]
    return (isinstance(header, dict) and header.get("type") == "session"
            and isinstance(header.get("id"), str) and isinstance(header.get("harness"), str))


def epoch_ms_text(value, where):
    """An epoch-milliseconds timestamp as ISO 8601 text in UTC."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{where}: timestamp must be a number of epoch milliseconds, not {value!r}")
    try:
        moment = datetime.fromtimestamp(value / 1000, timezone.utc)
    except (OverflowError, OSError, ValueError):
        raise ValueError(f"{where}: timestamp {value!r} is out of range") from None
    return moment.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def call_arguments(arguments):
    """Arguments the format stores as a JSON string, parsed so they render as an object. Text that is not
    JSON stays as written."""
    if isinstance(arguments, str):
        try:
            return json.loads(arguments)
        except ValueError:
            return arguments
    return arguments


def chat_message(message, where):
    role = message.get("role")
    if role not in ROLES:
        raise ValueError(f"{where}: role must be one of {', '.join(ROLES)}, not {role!r}")
    content = message.get("content")
    if content is not None and not isinstance(content, (str, list)):
        raise ValueError(f"{where}: content must be text")
    reasoning = message.get("reasoningContent")
    if reasoning is not None and not isinstance(reasoning, str):
        raise ValueError(f"{where}: reasoningContent must be text")
    converted: dict = {"role": role, "content": content if content is not None else ""}
    if reasoning and reasoning.strip():
        # A thinking block reads under the same Reasoning heading as other formats' thinking.
        text = [{"type": "text", "text": content}] if isinstance(content, str) and content else \
            content if isinstance(content, list) else []
        converted["content"] = [{"type": "thinking", "thinking": reasoning}, *text]
    calls = message.get("toolCalls")
    if calls is not None:
        if not isinstance(calls, list):
            raise ValueError(f"{where}: toolCalls must be a list")
        converted["tool_calls"] = []
        for index, call in enumerate(calls):
            function = call.get("function") if isinstance(call, dict) else None
            if not isinstance(function, dict) or not isinstance(function.get("name"), str):
                raise ValueError(f"{where}: toolCalls[{index}] needs a function object with a name")
            converted["tool_calls"].append({"id": call.get("id"), "name": function["name"],
                                            "args": call_arguments(function.get("arguments"))})
    call_id = message.get("toolCallId")
    if call_id is not None:
        if not isinstance(call_id, str):
            raise ValueError(f"{where}: toolCallId must be text")
        converted["tool_call_id"] = call_id
    if message.get("timestamp") is not None:
        converted["timestamp"] = epoch_ms_text(message["timestamp"], where)
    if isinstance(message.get("model"), str) and message["model"]:
        converted["model"] = message["model"]
    return converted


def session_record(header, rows):
    """One session as a record: the header's `name` is the title, its other values stay as record fields, and
    `model`, `started`, and `ended` come from the messages."""
    record = {key: value for key, value in header.items() if key not in RESERVED and key != "name"}
    if isinstance(header.get("name"), str) and header["name"].strip():
        record["title"] = header["name"].strip()
    messages = []
    for number, row in rows:
        where = f"Session {header['id']!r} row {number}"
        if row.get("type") != "message":
            continue  # The format defines only message lines after the header; others are left out.
        if not isinstance(row.get("message"), dict):
            raise ValueError(f"{where}: a message line needs a message object")
        messages.append(chat_message(row["message"], where))
    models = [m["model"] for m in messages if "model" in m]
    if models and "model" not in record:
        record["model"] = models[0]
    times = [m["timestamp"] for m in messages if "timestamp" in m]
    if times:
        record.setdefault("started", min(times))
        record.setdefault("ended", max(times))
    return {**record, "messages": messages}


def session_records(items):
    """One record per session header in the file, in file order. Row numbers count nonblank lines from 1."""
    sessions: list[tuple[dict, list]] = []
    for number, row in enumerate(items, 1):
        if not isinstance(row, dict) or not isinstance(row.get("type"), str):
            raise ValueError(f"Row {number} must be an object with a type")
        if row["type"] == "session":
            if not isinstance(row.get("id"), str) or not row["id"]:
                raise ValueError(f"Row {number}: a session header needs a text id")
            if not isinstance(row.get("harness"), str) or not row["harness"]:
                raise ValueError(f"Row {number}: a session header needs a text harness")
            sessions.append((row, []))
        else:
            sessions[-1][1].append((number, row))
    return [session_record(header, rows) for header, rows in sessions]
