"""Readable messages without changing source JSON or evidence message indexes."""
from typing import TypeGuard

from loupe_core.formats.image_blocks import image_part


def blocks(value) -> TypeGuard[list[dict]]:
    """Whether a value is a nonempty list of typed content blocks."""
    return isinstance(value, list) and bool(value) and all(
        isinstance(block, dict) and isinstance(block.get("type"), str) for block in value)


def block_text(value, reasoning=None):
    from loupe_core.formats.record_builder import render_text
    if not blocks(value):
        return render_text(value)
    pieces = []
    if reasoning is None:
        reasoning = any(block["type"] in ("reasoning", "thinking") for block in value)
    for block in value:
        kind = block["type"]
        if kind in ("text", "input_text", "output_text") and isinstance(block.get("text"), str):
            pieces.append(("#### Response\n" if reasoning else "") + block["text"])
        elif kind in ("reasoning", "thinking") and isinstance(
                text := block.get(kind, block.get("text")), str):
            pieces.append("#### Reasoning\n" + text)
        else:
            # Unknown and media blocks remain inspectable, with no external fetches.
            pieces.append(render_text(block))
    return "\n\n".join(pieces)


def native_call(block):
    return (isinstance(block, dict) and block.get("type") == "tool_use"
            and isinstance(block.get("id"), str) and isinstance(block.get("name"), str)
            and isinstance(block.get("input"), dict))


def visual_parts(value, reasoning=None):
    """Keep text and images in order, including inside a tool result."""
    if not blocks(value):
        return [{"kind": "text", "content": block_text(value)}]
    parts: list[dict] = []
    text: list[dict] = []
    if reasoning is None:
        reasoning = any(block["type"] in ("reasoning", "thinking") for block in value)
    for block in value:
        image = image_part(block)
        if image is not None:
            if text:
                parts.append({"kind": "text", "content": block_text(text, reasoning)})
                text = []
            parts.append(image)
        else:
            text.append(block)
    if text:
        parts.append({"kind": "text", "content": block_text(text, reasoning)})
    return parts


def display_messages(trajectory):
    from loupe_core.formats.preferences import pair_info
    source = trajectory["messages"]
    pair = pair_info(trajectory)
    groups = [(source, "")]
    if pair:
        start, middle = pair["prompt_count"], pair["prompt_count"] + pair["a_count"]
        groups = [(source[:start], ""), (source[start:middle], "A:"), (source[middle:], "B:")]
    result = []
    for messages, prefix in groups:
        # Only IDs emitted inside an alternative are scoped to that alternative.
        ids = {block["id"] for message in messages if blocks(message.get("content"))
               for block in message["content"] if native_call(block)}
        ids.update(call["id"][len(prefix):] for message in messages
                   for call in message.get("tool_calls") or []
                   if prefix and isinstance(call.get("id"), str) and call["id"].startswith(prefix))
        # Each closure below runs only within the iteration that defines it, so the loop variables are current.
        scoped = lambda ident: prefix + ident if ident in ids else ident  # noqa: B023
        for message in messages:
            # Display-only fields cannot be supplied by arbitrary dataset metadata.
            message = {key: value for key, value in message.items() if key not in ("content_parts", "tool_results")}
            if prefix and message.get("tool_call_id") in ids:
                message = {**message, "tool_call_id": scoped(message["tool_call_id"])}
            content = message.get("content")
            if not blocks(content):
                result.append(message)
                continue
            calls = list(message.get("tool_calls") or [])
            outputs: list[dict] = []
            remaining: list[dict] = []
            parts = []
            reasoning = any(block["type"] in ("reasoning", "thinking") for block in content)

            def flush_text():
                if remaining:  # noqa: B023
                    parts.extend(visual_parts(remaining, reasoning))  # noqa: B023
                    remaining.clear()  # noqa: B023

            for block in content:
                if native_call(block):
                    call = {"id": scoped(block["id"]), "name": block["name"], "args": block["input"]}
                    flush_text()
                    parts.append({"kind": "call", "index": len(calls)})
                    calls.append(call)
                elif block["type"] == "tool_result" and isinstance(block.get("tool_use_id"), str):
                    flush_text()
                    parts.append({"kind": "result", "index": len(outputs)})
                    output_parts = visual_parts(block.get("content", ""))
                    outputs.append({"role": "tool", "tool_call_id": scoped(block["tool_use_id"]),
                                    "content": "\n\n".join(part["content"] for part in output_parts if part["kind"] == "text"),
                                    "content_parts": output_parts,
                                    "is_error": block.get("is_error") is True})
                else:
                    remaining.append(block)
            flush_text()
            referenced = {part["index"] for part in parts if part["kind"] == "call"}
            parts.extend({"kind": "call", "index": i} for i in range(len(calls)) if i not in referenced)
            converted = {**message, "content": "\n\n".join(part["content"] for part in parts if part["kind"] == "text"),
                         "content_parts": parts}
            if calls:
                converted["tool_calls"] = calls
            if outputs:
                converted["tool_results"] = outputs
                if not converted["content"] and not calls and not any(part["kind"] == "image" for part in parts):
                    converted["role"] = "tool"
            result.append(converted)
    return result


def tool_results(message):
    return ([message] if message.get("role") == "tool" and message.get("tool_call_id") is not None else []) + message.get("tool_results", [])
