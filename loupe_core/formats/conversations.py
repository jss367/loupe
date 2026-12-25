"""Reading conversation formats as Loupe's chat records: STRIDE transcripts, Inspect tool calls, Hugging Face chat rows, agent trace formats, and conversation files."""
import ast
import json
import math

from loupe_core.formats import trajectory_pairs
from loupe_core.formats.data_formats import (LINE_SUFFIXES, complete_lines, data_suffix, data_stem, decode_bytes, json_lines_rows,
                          parse_json, require_finite)
from loupe_core.formats.record_builder import js_stringify, make_record, normalize_label

CONVERSATIONS_SOURCE = "loupe.conversations.v1"
STRIDE_LABELS = {True: "benign", False: "scheming"}


def named_call(call):
    """A tool call in Loupe's name and args fields. Inspect and STRIDE name the tool in a
    function string and keep the arguments beside it; any other call is returned as it is."""
    if isinstance(call, dict) and isinstance(call.get("function"), str):
        return {**{k: v for k, v in call.items() if k not in ("function", "arguments")},
                "name": call["function"], "args": call.get("arguments")}
    return call


def repr_value(node):
    """The JSON value a node of a parsed Python repr spells. An object, such as
    ToolCallContent(title='bash'), becomes a mapping of its fields."""
    if isinstance(node, ast.Constant) and (node.value is None or type(node.value) in (str, bool, int)
                                           or type(node.value) is float and math.isfinite(node.value)):
        return node.value
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub) and type(number := repr_value(node.operand)) in (int, float):
        return -number
    if isinstance(node, (ast.List, ast.Tuple)):
        return [repr_value(item) for item in node.elts]
    if isinstance(node, ast.Dict):
        keys = [repr_value(key) for key in node.keys]
        if not all(isinstance(key, str) for key in keys):
            raise ValueError("Mapping keys must be strings")
        return dict(zip(keys, map(repr_value, node.values)))
    if (isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and not node.args
            and all(keyword.arg is not None for keyword in node.keywords)):
        return {keyword.arg: repr_value(keyword.value) for keyword in node.keywords}
    raise ValueError("Not a literal or an object with named fields")


def repr_calls(text):
    """Tool calls saved as the text Python prints for a list of Inspect ToolCall objects,
    such as "[ToolCall(id='c1', function='bash', arguments={'cmd': 'ls'})]", or None when
    the text is anything else. The text is parsed as syntax and never run."""
    if not text.lstrip().startswith("[ToolCall("):
        return None
    try:
        calls = repr_value(ast.parse(text.strip(), mode="eval").body)
    except (ValueError, SyntaxError, RecursionError, MemoryError):
        return None
    return calls if all(isinstance(call, dict) for call in calls) else None


def stride_content(content):
    """STRIDE content blocks as text, with reasoning and response under their own headings."""
    if not isinstance(content, list):
        return content
    from loupe_core.formats.image_blocks import has_images
    if has_images(content):
        return content  # The display projection preserves image positions and original message indexes.
    reasoned = any(isinstance(block, dict) and block.get("type") == "reasoning" for block in content)
    parts = []
    for block in content:
        kind = block.get("type") if isinstance(block, dict) else None
        if kind == "reasoning" and isinstance(block.get("reasoning"), str):
            parts.append("#### Reasoning\n" + block["reasoning"])
        elif kind == "text" and isinstance(block.get("text"), str):
            parts.append(("#### Response\n" if reasoned else "") + block["text"])
        else:
            parts.append(js_stringify(block))
    return "\n\n".join(parts)


def tool_error_text(error):
    """The message of a tool error saved the way Inspect and STRIDE save it: an object
    with a message and a type, or a bare string. None when the call did not fail."""
    if isinstance(error, dict):
        error = next((error[key] for key in ("message", "type") if isinstance(error.get(key), str) and error[key].strip()), None)
    return error.strip() if isinstance(error, str) and error.strip() else None


def with_tool_error(source, converted):
    """A tool message whose call failed shows its error as "Error: <message>" after any
    output, so the error is read, searched, and quoted with the output. It is also flagged
    with is_error, the flag Loupe already reads on a failed tool result."""
    text = tool_error_text(source.get("error")) if source.get("role") == "tool" else None
    if not text:
        return converted
    note, content = "Error: " + text, converted.get("content")
    if isinstance(content, list):
        content = [*content, {"type": "text", "text": note}]
    elif content in (None, ""):
        content = note
    else:
        content = (content if isinstance(content, str) else js_stringify(content)) + "\n\n" + note
    return {**converted, "content": content, "is_error": True}


def stride_conversation(item):
    """A STRIDE transcript (rollout_id, trace, metadata) as a generic conversation record.
    Its trace stays in the record for Raw JSON; the label comes from the scenario."""
    trace = item["trace"]
    if not all(isinstance(m, dict) for m in trace):
        raise ValueError(f"Record {item.get('rollout_id')!r} needs a trace array of objects")
    messages = []
    for message in trace:
        converted = {**message, "content": stride_content(message.get("content"))}
        calls = message.get("tool_calls")
        if isinstance(calls, list):
            converted["tool_calls"] = [named_call(call) for call in calls]
        if message.get("role") == "tool" and isinstance(message.get("function"), str):
            converted["name"] = message["function"]
        messages.append(with_tool_error(message, converted))
    # metadata and its scenario are objects in STRIDE's schema. Any other value is left as written in the record.
    metadata = item.get("metadata")
    scenario = metadata.get("scenario") if isinstance(metadata, dict) else None
    scenario = scenario if isinstance(scenario, dict) else {}
    aligned = scenario.get("aligned")
    label = STRIDE_LABELS.get(aligned) if isinstance(aligned, bool) else None
    setting = scenario.get("setting") if isinstance(scenario.get("setting"), str) and scenario["setting"] else None
    ident = {"id": item["rollout_id"]} if item.get("rollout_id") is not None else {}
    # The user task names the transcript without giving away the hidden misaligned task.
    user_task = scenario.get("user_task")
    task = user_task.replace("_", " ").strip() if isinstance(user_task, str) else ""
    title = {"title": task[:1].upper() + task[1:]} if task and not item.get("title") else {}
    return {**item, **ident, **title, "label": label, "messages": messages}, setting


def is_stride(item):
    return isinstance(item, dict) and "messages" not in item and isinstance(item.get("trace"), list)


class ConversationFormatError(ValueError):
    """The file needs schema mapping, rather than validation as native chat."""


def validated_review_labels(labels):
    if labels is not None and (not isinstance(labels, list) or not labels or
            not all(isinstance(label, str) and label.strip() for label in labels) or
            len(set(labels)) != len(labels)):
        raise ValueError("review_labels must be a nonempty array of unique, nonempty strings")
    return labels


def conversation_file(name, raw, non_finite=None):
    """One file's title, declared review labels, records, and SHA-256 digest. A file that holds NaN or Infinity is
    refused, unless non_finite is a list: then it receives them, and the caller refuses the ones a record keeps."""
    import hashlib

    raw = decode_bytes(name, raw)
    title, review_labels, experiment = data_stem(name), None, None
    items: object

    def rows():
        # A job that is still writing JSON Lines may be partway through its last line, which waits until it is complete.
        # The digest still covers every byte; file_watch.py keeps the review identity of a file that only grows.
        return [parse_json(line, non_finite) for line in json_lines_rows(complete_lines(raw).decode("utf-8-sig"))]

    # Tools on Windows often save UTF-8 with a byte order mark, which is not part of the JSON.
    if data_suffix(name) in LINE_SUFFIXES:
        items = rows()
    else:
        text = raw.decode("utf-8-sig")
        try:
            data = parse_json(text, non_finite)
        except json.JSONDecodeError as exc:
            if exc.msg != "Extra data":
                raise
            data = rows()
        if is_stride(data) or trajectory_pairs.pair_row(data) or is_trace_object(data):
            # A single transcript, matched pair, ATIF trajectory, or OpenTelemetry export saved as JSON.
            items = [data]
        elif isinstance(data, dict):
            title = str(data.get("title") or title)
            items = data.get("records")
            review_labels = data.get("review_labels")
            if data.get("format") == "loupe.experiment.v1":
                experiment = data.get("experiment", {})
                if experiment is None:
                    raise ValueError("Outcome comparison needs an experiment definition")
        else:
            items = data
    if not isinstance(items, list):
        raise ConversationFormatError("Expected a JSON array of records, a JSON Lines file, or an object with a records array")
    items = agent_trace_records(items)
    validated_review_labels(review_labels)
    return title, review_labels, items, hashlib.sha256(raw), experiment


def is_trace_object(data):
    """True when a JSON object is one ATIF trajectory or one OpenTelemetry trace export."""
    from loupe_core.formats import atif
    from loupe_core.formats import otel_traces
    return atif.is_trajectory(data) or otel_traces.is_otlp(data)


def agent_trace_records(items):
    """Conversation records from a documented agent trace format, or the rows unchanged when they are in none:
    Claude Code session logs, Hugging Face session traces, ATIF trajectories, and OpenTelemetry GenAI traces."""
    from loupe_core.formats import atif
    from loupe_core.formats import claude_code
    from loupe_core.formats import otel_traces
    from loupe_core.formats import session_traces
    if claude_code.is_session_log(items):
        return claude_code.session_records(items)
    if session_traces.is_session_trace(items):
        return session_traces.session_records(items)
    if atif.is_atif(items):
        return atif.trajectory_records(items)
    if otel_traces.is_otlp_export(items):
        return otel_traces.trace_records(items)
    return items


def conversation_collection(files):
    """Conversation records from (file name, bytes) pairs, opened as one collection."""
    import hashlib

    records: dict[str, dict] = {}
    titles, choices, digests, stride = [], [], [], False
    non_finite: list[str] = []
    for name, raw in files:
        try:
            title, review_labels, items, digest, experiment = conversation_file(name, raw, non_finite)
            if experiment is not None and len(files) != 1:
                raise ValueError("Open each outcome comparison as a separate collection")
            titles.append(title)
            digests.append(digest)
            file_records, file_stride = {}, False
            for file_row, (side, side_names, item) in enumerate(trajectory_pairs.expand_pairs(items)):
                dataset = None
                if is_stride(item):
                    item, dataset = stride_conversation(item)
                    file_stride = True
                if isinstance(item, dict) and not (isinstance(item.get("messages"), list) and item["messages"]
                                                   and all(isinstance(m, dict) for m in item["messages"])):
                    # Flat prompt/response records (including ones with a null or empty messages
                    # value) read the same way Hugging Face rows do.
                    item = hf_conversation(item) or item
                if not isinstance(item, dict) or "messages" not in item:
                    raise ConversationFormatError(f"Record {file_row} must be an object with a messages array")
                if isinstance(item["messages"], (str, dict)):
                    raise ConversationFormatError(f"Record {file_row} needs its messages column mapped to a chat")
                from loupe_core.formats.preferences import preference_conversation
                item = preference_conversation(item, chat_message) or item
                if isinstance(item["messages"], list) and all(isinstance(m, dict) for m in item["messages"]):
                    item = {**item, "messages": [chat_message(m) for m in item["messages"]]}
                row_index = len(records)
                # A null or empty id is no ID, so the next ID column names the record, and then its position.
                source_id = str(next((item[c] for c in HF_ID_COLUMNS if item.get(c) not in (None, "")), row_index))
                split = str(item.get("split") or "all")
                ident = f"{split}-{row_index:04d}-{source_id}"
                records[ident] = make_record(ident, source_id, row_index, split, item, normalize_label(item.get("label", item.get("ground_truth"))),
                                             title=item.get("title"))
                if side == 0:
                    first_side = ident
                elif side == 1:
                    trajectory_pairs.link(records, first_side, ident, side_names)
                if dataset:
                    records[ident]["summary"].update(dataset=dataset, dataset_title=dataset)
                file_records[ident] = records[ident]
            if review_labels is None and file_stride:
                review_labels = [*STRIDE_LABELS.values(),
                                 *(r["summary"]["label"] for r in file_records.values() if r["summary"]["label"] is not None)]
            choices.extend(review_choices(file_records, review_labels))
            stride = stride or file_stride
        except ValueError as exc:
            if len(files) > 1:
                error_type = ConversationFormatError if isinstance(exc, ConversationFormatError) else ValueError
                raise error_type(f"{name}: {exc}") from None
            raise
    trajectory_pairs.link_stride_twins(records)
    # Identity comes from the files' bytes, not their names, so renaming a file
    # keeps its reviews and bookmarks.
    revision = digests[0].hexdigest() if len(files) == 1 else \
        hashlib.sha256(b"loupe.conversations.files.v1\0" + b"".join(d.digest() for d in digests)).hexdigest()
    from loupe_core.formats.preferences import revision_for
    revision = revision_for(records, revision)
    names = [name for name, _ in files]
    review_labels = [label for label in dict.fromkeys(choices) if label != "uncertain"] + ["uncertain"]
    meta = {"source": CONVERSATIONS_SOURCE, "revision": revision, "title": " + ".join(dict.fromkeys(titles)),
            "source_url": None, "note": f"Loaded from {', '.join(names[:-1]) + ' and ' if len(names) > 1 else ''}{names[-1]}.",
            "review_labels": review_labels, "audit_examples": False,
            **({"positive_label": STRIDE_LABELS[False]} if stride else {})}
    if experiment is not None:
        from loupe_core.runs.experiment import validate
        validate(experiment, records)
        meta["experiment"] = experiment
    if non_finite:
        # A file held NaN or Infinity. One in a field that no record keeps is harmless. One that a record keeps
        # could not be sent to the browser as JSON, so the files are refused, as `loupe.py check` refuses them.
        from loupe_core.formats.record_builder import record_payload
        require_finite(meta, "The dataset's metadata")
        for record in records.values():
            require_finite(record_payload(record), f"Record {record['summary']['source_id']!r}")
    return records, meta


def review_choices(records, review_labels=None):
    labels = list(dict.fromkeys(r["summary"]["label"] for r in records.values() if r["summary"]["label"] is not None))
    from loupe_core.formats.preferences import CHOICES
    pairs = any(r["summary"].get("preference") for r in records.values())
    # The judgment menu must not reveal the preferred side through its order.
    return list(dict.fromkeys([*(CHOICES if pairs else []),
                               *(review_labels or labels or ["accepted", "rejected"]), "uncertain"]))


# Columns tried in order when mapping a Hugging Face row to chat messages.
HF_MESSAGE_COLUMNS = ("messages", "conversation", "conversations", "chat", "dialogue", "dialog", "turns",
                      "trajectory", "trajectory_data", "chosen")
HF_PROMPT_COLUMNS = ("instruction", "prompt", "question", "query", "input")
# A rendered transcript in one string is the user message when no prompt column has text.
HF_TRANSCRIPT_COLUMN = "transcript"
HF_RESPONSE_COLUMNS = ("response", "completion", "answer", "output", "chosen")
HF_LABEL_COLUMNS = ("label", "ground_truth")
HF_ID_COLUMNS = ("id", "conversation_id", "prompt_id", "question_id", "uuid", "_id")
HF_ROLES = {"human": "user", "gpt": "assistant", "bot": "assistant", "model": "assistant", "chatgpt": "assistant",
            "function": "tool", "observation": "tool", "ipython": "tool"}


def json_safe(value):
    """Parquet values as JSON: timestamps and bytes become strings, NaN becomes null."""
    if isinstance(value, dict):
        return {str(key): json_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [json_safe(item) for item in value]
    if isinstance(value, float) and not math.isfinite(value):
        return None
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    if isinstance(value, bytes):
        return value.decode("utf-8", "replace")
    return str(value)


def chat_message(message):
    """One message in Loupe's chat shape. ShareGPT from/value pairs map to role/content, and
    Inspect tool calls, as a list or as the text Python prints for one, map to name and args."""
    role = message.get("role") or message.get("from") or message.get("speaker") or ""
    role = HF_ROLES.get(str(role).lower(), str(role).lower())
    content = next((message[key] for key in ("content", "value", "text") if key in message), None)
    converted = {**message, "role": role, "content": content}
    calls = message.get("tool_calls")
    if isinstance(calls, str):
        # Text that is not a printed ToolCall list stays, and make_record reports it as malformed.
        calls = repr_calls(calls) or calls
    if isinstance(calls, list):
        converted["tool_calls"] = [named_call(call) for call in calls]
    return converted


def prompt_messages(prompt):
    """A prompt column as chat messages: text becomes one user message; a message list is normalized."""
    if isinstance(prompt, str) and prompt.strip():
        return [{"role": "user", "content": prompt}]
    if isinstance(prompt, list) and prompt and all(isinstance(m, dict) for m in prompt):
        return [chat_message(m) for m in prompt]
    return []


def hf_conversation(row):
    """A generic conversation record from a dataset row, or None when no column holds a chat."""
    from loupe_core.formats.preferences import preference_conversation
    pair = preference_conversation(row, chat_message)
    if pair is not None:
        return pair
    for column in HF_MESSAGE_COLUMNS:
        value = row.get(column)
        non_finite: list[str] = []
        if isinstance(value, str):
            try:
                value = parse_json(value, non_finite)
            except ValueError:
                continue
        extra = {}
        if isinstance(value, dict) and isinstance(value.get("messages"), list):
            extra, value = {k: v for k, v in value.items() if k != "messages"}, value["messages"]
        if isinstance(value, list) and value and all(isinstance(m, dict) for m in value):
            if non_finite:
                # The text is a chat. A column of plain text that reads "NaN" is not one, and stays as it is.
                require_finite([extra, value], f"The {column} column")
            rest = {k: v for k, v in row.items() if k != column}
            messages = [chat_message(m) for m in value]
            # A chosen continuation that opens with the assistant lacks its prompt;
            # one that opens with a user or system turn is the whole conversation.
            if column == "chosen" and messages[0]["role"] not in ("user", "system"):
                messages = prompt_messages(row.get("prompt")) + messages
            return {**extra, **rest, "messages": messages}
    strings = {c for c, v in row.items() if isinstance(v, str) and v.strip()}
    listed = prompt_messages(row.get("prompt")) if isinstance(row.get("prompt"), list) else []
    prompt = "\n\n".join(row[c] for c in HF_PROMPT_COLUMNS if c in strings) or \
        (row[HF_TRANSCRIPT_COLUMN] if HF_TRANSCRIPT_COLUMN in strings else "")
    response = next((row[c] for c in HF_RESPONSE_COLUMNS if c in strings), "")
    if not listed and not prompt and not response:
        return None
    system = next((row[c] for c in ("system", "system_prompt") if c in strings), None)
    messages = [{"role": "system", "content": system}] if system else []
    messages += listed
    messages += [{"role": role, "content": content} for role, content in (("user", prompt), ("assistant", response)) if content]
    return {**row, "messages": messages}
