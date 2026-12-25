"""Read Inspect's native logs through its public API, without running evaluations."""


class InspectLogError(ValueError):
    """An Inspect log is unreadable or has no recorded samples."""


def is_inspect_log(value):
    return (isinstance(value, dict) and isinstance(value.get("eval"), dict)
            and "task" in value["eval"] and "samples" in value)


def inspect_rows(path):
    from inspect_ai.log import read_eval_log
    from loupe_core.formats.conversations import stride_content, with_tool_error

    try:
        log = read_eval_log(path, resolve_attachments=True)
        data = log.model_dump(mode="json", exclude_none=True)
    except Exception as exc:
        raise InspectLogError(f"Cannot read Inspect log {path.name}: {exc}") from exc
    run = {key: value for key, value in data.items() if key != "samples"}
    samples = data.get("samples", [])
    if not samples:
        raise InspectLogError(f"Inspect log {path.name} has no recorded samples (status: {log.status})")
    for sample in samples:
        source = sample.get("messages") or []
        if not source:
            # Failed samples can have an input but no message history.
            value = sample.get("input", "")
            source = value if isinstance(value, list) else [{"role": "user", "content": value}]
        messages = []
        for message in source:
            converted = {**message, "content": stride_content(message.get("content"))}
            calls = message.get("tool_calls")
            if calls is not None:
                converted["tool_calls"] = [
                    {**call, "function": {"name": call["function"], "arguments": call.get("arguments", {})}}
                    if isinstance(call.get("function"), str) else call for call in calls]
            if message.get("role") == "tool" and message.get("function"):
                converted["name"] = message["function"]
            messages.append(with_tool_error(message, converted))
        # Targets and scorer values are not conversation labels. All original
        # fields stay available, including events, output, errors, and scores.
        # The epochs of one sample are repeats of one case. The task keeps samples
        # of different tasks apart when several logs open together. A slash or
        # backslash in the task is escaped, so the first bare slash ends the task
        # and ("a/b", "c") and ("a", "b/c") name different cases.
        task = run.get("eval", {}).get("task")
        if isinstance(task, str) and task:
            case = task.replace("\\", "\\\\").replace("/", "\\/") + f"/{sample['id']}"
        else:
            case = sample["id"]
        row = {"id": sample["id"], "case_id": case, "messages": messages,
               "inspect": {"run": run, "sample": sample}}
        spans = inspect_spans(sample.get("events") or [])
        if spans:
            row["spans"] = spans
        yield row


def inspect_spans(events):
    """The steps of a sample, in Loupe's `spans` format, from its events.

    Each span Inspect records (solvers, agents, tools, scorers, and any other
    type) becomes a span of that kind, and each model call and tool call a step
    inside the span it ran in. Inspect opens a span of type `tool` for each
    tool call, so a tool call and the tool span with its name under the same
    parent are paired in order and become one step, with the work the tool did
    inside it.
    """
    spans: list[dict] = []
    by_id: dict[str, dict] = {}
    tool_spans: dict[tuple, list[dict]] = {}
    tool_calls: list[tuple[int, dict]] = []
    for number, event in enumerate(events):
        if not isinstance(event, dict):
            continue
        kind = event.get("event")
        if kind == "span_begin" and isinstance(event.get("id"), str):
            span = {"id": event["id"], "parent": event.get("parent_id"),
                    "name": event.get("name") or event.get("type") or "span",
                    "kind": event.get("type") or "span", "start": event.get("timestamp")}
            spans.append(span)
            by_id[span["id"]] = span
            if event.get("type") == "tool":
                tool_spans.setdefault((span["parent"], span["name"]), []).append(span)
        elif kind == "span_end" and event.get("id") in by_id:
            by_id[event["id"]]["end"] = event.get("timestamp")
        elif kind == "model":
            span = {"id": event.get("uuid") or f"model-{number}", "parent": event.get("span_id"),
                    "name": event.get("model") or "model", "kind": "model",
                    "start": event.get("timestamp"), "end": event.get("completed")}
            output = event.get("output") or {}
            tokens = (output.get("usage") or {}).get("total_tokens")
            if isinstance(tokens, int):
                span["tokens"] = tokens
            choices = output.get("choices") or []
            if choices and isinstance((choices[0].get("message") or {}).get("id"), str):
                span["message_id"] = choices[0]["message"]["id"]
            if event.get("error"):
                span["error"] = str(event["error"])
            spans.append(span)
        elif kind == "tool":
            tool_calls.append((number, event))
    for number, event in tool_calls:
        name = event.get("function") or "tool"
        waiting = tool_spans.get((event.get("span_id"), name))
        if waiting:
            span = waiting.pop(0)
        else:
            span = {"id": event.get("uuid") or f"tool-{number}", "parent": event.get("span_id"), "name": name}
            spans.append(span)
        # The call can start before its span opens, as when it waits for approval.
        start, end = event.get("timestamp"), event.get("completed")
        if start and (not span.get("start") or start < span["start"]):
            span["start"] = start
        if end and (not span.get("end") or end > span["end"]):
            span["end"] = end
        span["kind"] = "tool"
        if isinstance(event.get("call_message_id"), str):
            span["message_id"] = event["call_message_id"]
        if isinstance(event.get("id"), str):
            span["tool_call_id"] = event["id"]
        error = event.get("error")
        if isinstance(error, dict) and error.get("message"):
            span["error"] = str(error["message"])
    return spans
