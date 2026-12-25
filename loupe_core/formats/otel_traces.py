"""OpenTelemetry traces with GenAI semantic conventions as Loupe conversation records.

The input is an OTLP JSON trace export (https://opentelemetry.io/docs/specs/otlp/#json-protobuf-encoding):
an object with `resourceSpans`, each holding `scopeSpans`, each holding `spans`. The OpenTelemetry file
exporter writes one such object per line. The spans follow the GenAI semantic conventions
(https://github.com/open-telemetry/semantic-conventions-genai): an inference span records the messages it
sent in `gen_ai.input.messages`, the messages it received in `gen_ai.output.messages`, and its system
prompt in `gen_ai.system_instructions`, either as span attributes or as attributes of a
`gen_ai.client.inference.operation.details` event. An `execute_tool` span records one tool call.

Each trace becomes one record. An agent usually resends the whole conversation to each inference call, so
each span's input repeats the messages before it; Loupe keeps one copy, adding each span's new input
messages and then its output in time order.
"""
import json
from datetime import datetime, timezone

INPUT, OUTPUT, SYSTEM = "gen_ai.input.messages", "gen_ai.output.messages", "gen_ai.system_instructions"
MESSAGE_KEYS = (INPUT, OUTPUT, SYSTEM)
# Operations that wrap other GenAI spans; their messages mostly repeat their children's. Besides these, the
# conventions let frameworks name an entrypoint invoke_{framework_entrypoint}, such as invoke_graph.
AGENT_OPERATIONS = {"invoke_agent", "invoke_workflow", "invoke_runner", "create_agent"}
AGENT_OPERATION_PREFIX = "invoke_"
TOOL_OPERATION = "execute_tool"
INFERENCE_OPERATIONS = {"chat", "text_completion", "generate_content", "realtime_inference"}
USAGE = {"gen_ai.usage.input_tokens": "input_tokens", "gen_ai.usage.output_tokens": "output_tokens",
         "gen_ai.usage.cache_read.input_tokens": "cache_read_input_tokens",
         "gen_ai.usage.cache_write.input_tokens": "cache_write_input_tokens",
         "gen_ai.usage.reasoning.output_tokens": "reasoning_output_tokens"}
STATUS_ERROR = (2, "STATUS_CODE_ERROR")


def is_otlp(value):
    return isinstance(value, dict) and isinstance(value.get("resourceSpans"), list)


def is_otlp_export(items):
    """True when every row is an OTLP JSON trace export."""
    return bool(items) and all(is_otlp(item) for item in items)


def any_value(value):
    """An OTLP JSON AnyValue as a plain JSON value. 64-bit integers arrive as text in OTLP JSON."""
    if not isinstance(value, dict):
        return value
    if "stringValue" in value:
        return value["stringValue"]
    if "boolValue" in value:
        return value["boolValue"]
    if "intValue" in value:
        try:
            return int(value["intValue"])
        except (TypeError, ValueError):
            return value["intValue"]
    if "doubleValue" in value:
        return value["doubleValue"]
    if "arrayValue" in value:
        return [any_value(item) for item in (value["arrayValue"] or {}).get("values") or []]
    if "kvlistValue" in value:
        return attributes((value["kvlistValue"] or {}).get("values"))
    if "bytesValue" in value:
        return value["bytesValue"]
    return None


def attributes(values):
    result = {}
    for item in values if isinstance(values, list) else []:
        if isinstance(item, dict) and isinstance(item.get("key"), str):
            result[item["key"]] = any_value(item.get("value"))
    return result


def nanos(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def iso(ns):
    moment = datetime.fromtimestamp(ns // 1000 / 1_000_000, timezone.utc)
    return moment.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def structured(value, key, where):
    """A message attribute's value. Many SDKs can only record text, so they store the JSON as a string."""
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            raise ValueError(f"{where}: {key} is not valid JSON") from None
    if not isinstance(value, list) or not all(isinstance(item, dict) for item in value):
        raise ValueError(f"{where}: {key} must be a list of objects")
    return value


def parsed(value):
    if isinstance(value, str):
        try:
            return json.loads(value)
        except ValueError:
            return value
    return value


def as_text(value):
    return value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)


def read_spans(items):
    """Every span in the export with its resource's attributes, its own attributes merged with any message
    attributes its events carry, and its start and end in nanoseconds."""
    spans = []
    for row, item in enumerate(items, 1):
        for resource_spans in item["resourceSpans"]:
            if not isinstance(resource_spans, dict):
                raise ValueError(f"Export {row}: each resourceSpans entry must be an object")
            resource = attributes((resource_spans.get("resource") or {}).get("attributes"))
            for scope_spans in resource_spans.get("scopeSpans") or []:
                if not isinstance(scope_spans, dict) or not isinstance(scope_spans.get("spans") or [], list):
                    raise ValueError(f"Export {row}: each scopeSpans entry needs a spans list")
                for span in scope_spans.get("spans") or []:
                    if not isinstance(span, dict) or not isinstance(span.get("traceId"), str) or not span["traceId"]:
                        raise ValueError(f"Export {row}: each span needs a traceId")
                    attrs = attributes(span.get("attributes"))
                    for event in span.get("events") or []:
                        event_attrs = attributes(event.get("attributes")) if isinstance(event, dict) else {}
                        for key in MESSAGE_KEYS:
                            if key in event_attrs and key not in attrs:
                                attrs[key] = event_attrs[key]
                    start = nanos(span.get("startTimeUnixNano"))
                    end = nanos(span.get("endTimeUnixNano"))
                    spans.append({"span": span, "resource": resource, "attrs": attrs, "start": start or end or 0,
                                  "end": end or start or 0, "where": f"Span {span.get('name') or span.get('spanId')!r}"})
    return spans


def is_genai(span):
    return any(key.startswith("gen_ai.") for key in span["attrs"])


def operation(span):
    attrs = span["attrs"]
    name = attrs.get("gen_ai.operation.name")
    if name == TOOL_OPERATION or (name is None and "gen_ai.tool.call.id" in attrs and not any(k in attrs for k in MESSAGE_KEYS)):
        return "tool"
    if name in AGENT_OPERATIONS or (isinstance(name, str) and name.startswith(AGENT_OPERATION_PREFIX)):
        return "agent"
    if name in INFERENCE_OPERATIONS or any(key in attrs for key in MESSAGE_KEYS):
        return "inference"
    return "other"  # Embeddings, retrieval, and memory operations are not turns of the conversation.


def failed_span(span):
    """Whether the span's status is an error, written as a number or as the enum's name."""
    status = span["span"].get("status")
    return isinstance(status, dict) and status.get("code") in STATUS_ERROR


def message_key(message):
    """What makes two recorded messages the same message, so a resent message matches its first copy.
    The deprecated finish_reason appears only on output messages, so it is left out."""
    return json.dumps({k: v for k, v in message.items() if k != "finish_reason"}, sort_keys=True, ensure_ascii=False)


def converted_messages(message, default_role, model=None):
    """One GenAI message as Loupe chat messages: text and reasoning parts become content, tool_call parts become
    tool calls, and each tool_call_response part becomes a tool message linked to its call by ID."""
    role = message.get("role") if isinstance(message.get("role"), str) and message["role"] else default_role
    blocks: list[dict] = []
    calls: list[dict] = []
    results: list[dict] = []
    for part in message.get("parts") or []:
        if not isinstance(part, dict):
            continue
        kind = part.get("type")
        if kind in ("text", "transcription", "compaction"):
            blocks.append({"type": "text", "text": as_text(part.get("content") or "")})
        elif kind == "reasoning":
            blocks.append({"type": "thinking", "thinking": as_text(part.get("content") or "")})
        elif kind == "tool_call":
            calls.append({"id": part.get("id"), "name": part.get("name") or "Tool call", "args": parsed(part.get("arguments"))})
        elif kind == "tool_call_response":
            # The semantic conventions store the output under "result"; some emitters still write "response".
            output = part["result"] if "result" in part else part.get("response")
            results.append({"role": "tool", "tool_call_id": part.get("id"), "content": as_text(output)})
        else:
            blocks.append(part)  # Media and provider parts stay inspectable as JSON.
    converted = []
    if blocks or calls or not results:
        content: object = blocks
        if all(block.get("type") == "text" for block in blocks):
            content = "\n\n".join(block["text"] for block in blocks)
        item: dict = {"role": role, "content": content}
        if calls:
            item["tool_calls"] = calls
        if isinstance(message.get("name"), str):
            item["name"] = message["name"]
        if role == "assistant" and model:
            item["model"] = model
        if isinstance(message.get("finish_reason"), str):
            item["finish_reason"] = message["finish_reason"]
        converted.append(item)
    return converted + results


class Conversation:
    """The trace's messages in order, each with the time it was recorded, and the key of each recorded
    source message. One source message can become several chat messages, such as a tool message that
    answers two calls."""

    def __init__(self):
        self.sources: list[str] = []
        self.leading_system = 0
        # Where in the sources later, changed system instructions stand; inputs never resend them.
        self.instructions: set[int] = set()
        self.messages: list[dict] = []
        self.times: list[int] = []
        # The other candidates of the last output, with what is needed to swap one in for the first.
        self.choice: tuple | None = None

    def add(self, raw, default_role, time, model=None):
        self.sources.append(message_key(raw))
        for message in converted_messages(raw, default_role, model):
            self.messages.append({**message, "timestamp": iso(time)})
            self.times.append(time)

    def add_system(self, raw, time):
        """The first system instructions open the conversation."""
        self.sources.insert(0, message_key(raw))
        self.leading_system = 1
        self.insert(0, converted_messages(raw, "system")[0], time)

    def add_instructions(self, raw, time):
        """Changed system instructions, recorded where they change but left out of history matching."""
        self.instructions.add(len(self.sources))
        self.add(raw, "system", time)

    def add_inputs(self, inputs, time):
        """Add the input messages this conversation does not already end with. Inputs that resend the whole
        conversation add only what follows it; inputs that resend only its last part, as a trimmed context
        window does, add what follows that part."""
        keys = [message_key(message) for message in inputs]
        self.select_choice(keys)
        known = [key for index, key in enumerate(self.sources) if index not in self.instructions]
        # Most inputs resend everything, apart from system instructions recorded in their own attribute.
        overlap = next((len(known) - skip for skip in dict.fromkeys((0, self.leading_system))
                        if keys[:len(known) - skip] == known[skip:]), 0)
        if not overlap:
            overlap = next((size for size in range(min(len(known), len(keys)), 0, -1)
                            if known[-size] == keys[0] and known[-size:] == keys[:size]), 0)
        for message in inputs[overlap:]:
            self.add(message, "user", time)

    def add_output(self, raw, time, model):
        """An output message, unless it is the last message already, as when an agent span repeats its last
        model call's answer."""
        if not self.sources or self.sources[-1] != message_key(raw):
            self.add(raw, "assistant", time, model)

    def add_choices(self, candidates, time, model):
        """An output's messages are alternative candidates, not consecutive turns. The first stands for the
        response unless a later input continues from another one. An output that only repeats the last message,
        as an agent span repeating its model call's answer does, keeps that call's alternatives."""
        if not candidates:
            return
        sources, messages = len(self.sources), len(self.messages)
        self.add_output(candidates[0], time, model)
        if len(self.sources) > sources:
            self.choice = (self.sources[-1], len(self.messages) - messages, candidates[1:], time, model) if len(candidates) > 1 else None

    def select_choice(self, keys):
        """Replace the first candidate of the last output with the one these inputs continue from, if any. The
        inputs continue from the message they place where that output stands, after the history before it."""
        if self.choice is None:
            return
        first, count, others, time, model = self.choice
        self.choice = None
        if not self.sources or self.sources[-1] != first:
            return
        history = [key for index, key in enumerate(self.sources[:-1]) if index not in self.instructions]
        position = next((len(history) - skip for skip in dict.fromkeys((0, self.leading_system))
                         if len(keys) > len(history) - skip and keys[:len(history) - skip] == history[skip:]), None)
        if position is None:
            # A trimmed context window resends only the last part of the history.
            position = next((size for size in range(min(len(history), len(keys) - 1), 0, -1)
                             if history[-size:] == keys[:size]), None)
        if position is None or keys[position] == first:
            return
        chosen = next((raw for raw in others if message_key(raw) == keys[position]), None)
        if chosen is None:
            return
        self.sources.pop()
        del self.messages[-count:]
        del self.times[-count:]
        self.add(chosen, "assistant", time, model)

    def has_result(self, call_id):
        return any(m.get("role") == "tool" and m.get("tool_call_id") == call_id for m in self.messages)

    def call_index(self, call_id) -> int | None:
        return next((i for i, m in enumerate(self.messages)
                     if any(c.get("id") == call_id for c in m.get("tool_calls") or [])), None)

    def insert(self, index, message, time):
        self.messages.insert(index, {**message, "timestamp": iso(time)})
        self.times.insert(index, time)

    def add_tool_span(self, span):
        """A tool span supplies the result of a call whose result the messages leave out. A call the messages
        never mention is placed with its result at the time the tool ran."""
        attrs = span["attrs"]
        call_id = attrs.get("gen_ai.tool.call.id")
        call_id = str(call_id) if call_id is not None else None
        if call_id is not None and self.has_result(call_id):
            return
        result = attrs.get("gen_ai.tool.call.result")
        status = span["span"].get("status") if isinstance(span["span"].get("status"), dict) else {}
        failed = failed_span(span)
        if result is None and failed:
            result = "Error: " + str(status.get("message") or attrs.get("error.type") or "the tool call failed")
        output = {"role": "tool", "tool_call_id": call_id, "content": as_text(result if result is not None else "")}
        if failed:
            output["is_error"] = True
        found: int | None = self.call_index(call_id) if call_id is not None else None
        if found is None:
            name = attrs.get("gen_ai.tool.name") or span["span"].get("name") or "Tool call"
            call = {"role": "assistant", "content": "",
                    "tool_calls": [{"id": call_id, "name": str(name), "args": parsed(attrs.get("gen_ai.tool.call.arguments"))}]}
            found = next((i for i, time in enumerate(self.times) if time > span["start"]), len(self.times))
            self.insert(found, call, span["start"])
        index = found + 1
        while index < len(self.messages) and self.messages[index].get("role") == "tool":
            index += 1
        self.insert(index, output, span["end"])


def trace_record(trace_id, spans):
    """One trace as a record, or None when its spans hold no messages or tool calls."""
    spans.sort(key=lambda span: (span["start"], span["end"]))
    genai = [span for span in spans if is_genai(span)]
    inference = [span for span in genai if operation(span) == "inference"]
    agents = [span for span in genai if operation(span) == "agent"]
    tools = [span for span in genai if operation(span) == "tool"]
    by_id = {span["span"].get("spanId"): span for span in spans}

    # An inference span nested in another, found through any spans in between such as the HTTP or gRPC span a
    # provider call is made over, is part of the same model call.
    def ancestor(span, ids):
        """The id of the nearest ancestor of span whose id is in ids, or None."""
        seen = {span["span"].get("spanId")}
        parent = span["span"].get("parentSpanId")
        while parent in by_id and parent not in seen:
            if parent in ids:
                return parent
            seen.add(parent)
            parent = by_id[parent]["span"].get("parentSpanId")
        return None

    inference_ids = {span["span"].get("spanId") for span in inference}
    calls: list = []
    nested: dict = {}
    for span in inference:
        outer = ancestor(span, inference_ids)
        if outer is None:
            calls.append(span)
        else:
            nested.setdefault(outer, []).append(span)

    def enclosing_keys(span):
        """The message attributes the inference spans enclosing span record. An empty capture, as when an
        instrumentation filters out what it would record, leaves those messages to the nested span."""
        keys: set = set()
        seen: set = set()
        outer = ancestor(span, inference_ids)
        while outer is not None and outer not in seen:
            seen.add(outer)
            keys.update(key for key in MESSAGE_KEYS
                        if key in by_id[outer]["attrs"] and parsed(by_id[outer]["attrs"][key]) != [])
            outer = ancestor(by_id[outer], inference_ids)
        return keys

    # Agent and workflow spans' messages mostly repeat their children's, which the conversation keeps once, but
    # they can also hold an input or a final output of their own. A nested inference span is the same model call
    # as the span around it, so it supplies only the kinds of messages that span leaves out.
    captures = {id(span): {key for key in MESSAGE_KEYS if key in span["attrs"]}
                - (enclosing_keys(span) if operation(span) == "inference" else set()) for span in inference + agents}

    def outermost(span):
        """The outermost inference span of the model call span is part of."""
        top, seen = span, {span["span"].get("spanId")}
        while (outer := ancestor(top, inference_ids)) is not None and outer not in seen:
            seen.add(outer)
            top = by_id[outer]
        return top

    def call_spans(span):
        """The span, then every inference span of the same model call: its outermost call and the spans nested in it."""
        group, pending, visited = [span], [outermost(span)], set()
        while pending:
            current = pending.pop(0)
            if current["span"].get("spanId") in visited:
                continue
            visited.add(current["span"].get("spanId"))
            if current is not span:
                group.append(current)
            pending.extend(nested.get(current["span"].get("spanId"), []))
        return group

    # System instructions govern the whole model call, so those a nested span supplies open the call, before
    # the input its outer span records.
    instructions_from = {}
    for span in inference:
        if SYSTEM in captures[id(span)]:
            top = outermost(span)
            if top is not span:
                captures[id(span)].discard(SYSTEM)
                captures[id(top)].add(SYSTEM)
                instructions_from[id(top)] = span
    sources = [span for span in inference + agents if captures[id(span)]]

    def response_model(span, seen=frozenset()):
        """The model that generated a call's response, which an outer client span may leave to a nested provider span."""
        value = span["attrs"].get("gen_ai.response.model")
        if isinstance(value, str) and value:
            return value
        span_id = span["span"].get("spanId")
        if span_id in seen:
            return None
        return next((found for child in nested.get(span_id, []) if (found := response_model(child, seen | {span_id}))), None)

    conversation = Conversation()
    # At the same instant, a call that ends gives its output before a call that starts reads it; a call that
    # starts and ends at that instant reads its input after those starts and gives its output last. A span such
    # as an agent span reads its input before, and gives its output after, the spans in it that start or end with it.
    def depth(span):
        seen, parent = {span["span"].get("spanId")}, span["span"].get("parentSpanId")
        while parent in by_id and parent not in seen:
            seen.add(parent)
            parent = by_id[parent]["span"].get("parentSpanId")
        return len(seen)
    events = sorted([(span["start"], 1, depth(span), True, span) for span in sources]
                    + [(span["end"], 0 if span["end"] > span["start"] else 2, -depth(span), False, span)
                       for span in sources],
                    key=lambda event: event[:3])
    system = None
    for time, _, _, starting, span in events:
        attrs, where, captured = span["attrs"], span["where"], captures[id(span)]
        # Any inference span of the same call, outer or nested, can be the one that reports the response model.
        group = call_spans(span) if operation(span) == "inference" else [span]
        model = next((found for other in group if isinstance(found := other["attrs"].get("gen_ai.response.model"), str)
                      and found), None) or attrs.get("gen_ai.request.model")
        if starting:
            if SYSTEM in captured:
                origin = instructions_from.get(id(span), span)
                parts = structured(origin["attrs"][SYSTEM], SYSTEM, origin["where"])
                instructions = {"role": "system", "parts": parts}
                if system is None and not conversation.sources:
                    conversation.add_system(instructions, time)
                elif message_key(instructions) != system:
                    conversation.add_instructions(instructions, time)
                system = message_key(instructions)
            if INPUT in captured:
                conversation.add_inputs(structured(attrs[INPUT], INPUT, where), time)
        elif OUTPUT in captured:
            candidates = structured(attrs[OUTPUT], OUTPUT, where)
            # The call's finish reasons line up with its candidates; a reason on the message itself stands. Another
            # inference span of the same call, such as a nested provider span, can be the one that reports them.
            reasons = next((found for other in group if isinstance(found := other["attrs"].get("gen_ai.response.finish_reasons"), list)
                            and len(found) == len(candidates)), None)
            if reasons is not None:
                candidates = [{**raw, "finish_reason": reason} if "finish_reason" not in raw and isinstance(reason, str) else raw
                              for raw, reason in zip(candidates, reasons)]
            conversation.add_choices(candidates, time, model if isinstance(model, str) else None)
    for span in tools:
        conversation.add_tool_span(span)
    if not conversation.messages:
        return None
    record: dict = {"id": trace_id}
    root = next((span for span in spans if span["span"].get("parentSpanId") not in by_id), spans[0])
    if not any(m["role"] == "user" for m in conversation.messages) and root["span"].get("name"):
        record["title"] = str(root["span"]["name"])
    service = root["resource"].get("service.name")
    if isinstance(service, str):
        record["service"] = service
    for key, field in (("gen_ai.agent.name", "agent"), ("gen_ai.provider.name", "provider"), ("gen_ai.system", "provider"),
                       ("gen_ai.conversation.id", "conversation_id")):
        value = next((span["attrs"][key] for span in agents + inference + tools if isinstance(span["attrs"].get(key), str)), None)
        if value and field not in record:
            record[field] = value
    models = [span["attrs"].get("gen_ai.response.model") or span["attrs"].get("gen_ai.request.model") for span in inference + agents]
    models = [model for model in models if isinstance(model, str) and model]
    model = response_model(calls[0]) if calls else None
    if model or models:
        record["model"] = model or models[0]
    start, end = min(span["start"] for span in spans), max(span["end"] for span in spans)
    if start:
        record["started"], record["ended"] = iso(start), iso(end)
        record["duration_seconds"] = round((end - start) / 1e9, 3)
    # Count each model call once: a nested inference span repeats its outer call's usage, and an agent span's usage
    # totals its children's, so it counts for a kind of usage only when some model call does not report that kind.
    # An inference span that leaves a kind out takes it from the inference spans nested in it.

    def usage(span, key, seen=frozenset()):
        value = span["attrs"].get(key)
        if isinstance(value, int) and not isinstance(value, bool):
            return [value]
        span_id = span["span"].get("spanId")
        if span_id in seen:
            return []
        return [v for child in nested.get(span_id, []) for v in usage(child, key, seen | {span_id})]

    for key, field in USAGE.items():
        # The calls' sum is the total only when every call reports the kind; otherwise the agent totals stand in,
        # together with the calls no such agent covers, and with neither the total is left out rather than undercounted.
        per_call = [usage(span, key) for span in calls]
        values = [value for found in per_call for value in found] if per_call and all(per_call) else []
        if not values:
            # The highest agent spans that report the kind: an agent's total already holds those of agents in it.
            reporting = [span for span in agents if isinstance(span["attrs"].get(key), int)
                         and not isinstance(span["attrs"][key], bool)]
            reporting_ids = {span["span"].get("spanId") for span in reporting}
            values = [span["attrs"][key] for span in reporting if ancestor(span, reporting_ids) is None]
            uncovered = [found for span, found in zip(calls, per_call) if ancestor(span, reporting_ids) is None]
            values = values + [value for found in uncovered for value in found] if values and all(uncovered) else []
        if values:
            record[field] = sum(values)
    record["model_calls"] = len(calls)
    failed = [span for span in genai if failed_span(span)]
    record["status"] = "error" if failed else "ok"
    error_type = next((span["attrs"]["error.type"] for span in failed if isinstance(span["attrs"].get("error.type"), str)), None)
    if error_type:
        record["error_type"] = error_type
    record["otel"] = {"trace_id": trace_id, "resource": root["resource"],
                      "span_tree": [{"span_id": span["span"].get("spanId"), "parent_span_id": span["span"].get("parentSpanId") or None,
                                     "name": span["span"].get("name"), "operation": span["attrs"].get("gen_ai.operation.name"),
                                     "start": iso(span["start"]) if span["start"] else None,
                                     "end": iso(span["end"]) if span["end"] else None,
                                     **({"finish_reasons": span["attrs"]["gen_ai.response.finish_reasons"]}
                                        if "gen_ai.response.finish_reasons" in span["attrs"] else {})} for span in spans]}
    return {**record, "messages": conversation.messages}


def trace_records(items):
    """One record per trace that holds GenAI messages or tool calls, in the order the traces start."""
    spans = read_spans(items)
    if not any(is_genai(span) for span in spans):
        raise ValueError("This OpenTelemetry export has no spans with gen_ai.* attributes")
    traces: dict[str, list] = {}
    for span in spans:
        traces.setdefault(span["span"]["traceId"], []).append(span)
    records = [record for trace_id, trace in traces.items() if (record := trace_record(trace_id, trace))]
    if not records:
        raise ValueError("No span in this OpenTelemetry export records gen_ai.input.messages, gen_ai.output.messages, "
                         "or a tool call. Turn on message content capture in the instrumentation and export again.")
    records.sort(key=lambda record: record.get("started") or "")
    return records
