"""Agent Trajectory Interchange Format (ATIF) trajectories as Loupe conversation records.

ATIF is Harbor's JSON format for an agent's interaction history, specified in the ATIF RFC
(https://github.com/harbor-framework/harbor/blob/main/rfcs/0001-trajectory-format.md). A trajectory is an
object with `schema_version` ("ATIF-v1.x"), `session_id`, `agent`, `steps`, and optional `final_metrics`.
Each step comes from the system, the user, or the agent. An agent step carries its message, its
`reasoning_content`, its `tool_calls`, and an `observation` whose results answer those calls by
`source_call_id`. Version 1.7 can embed subagent trajectories in `subagent_trajectories`.
"""
from datetime import datetime, timezone

SOURCES = {"system": "system", "user": "user", "agent": "assistant"}
FINAL_METRICS = {"total_prompt_tokens": "prompt_tokens", "total_completion_tokens": "completion_tokens",
                 "total_cached_tokens": "cached_tokens", "total_cost_usd": "cost_usd"}
STEP_METRICS = {"prompt_tokens": "prompt_tokens", "completion_tokens": "completion_tokens",
                "cached_tokens": "cached_tokens", "cost_usd": "cost_usd"}
# Keys a trajectory's `extra` cannot set, because the conversion writes them.
RESERVED = {"id", "messages", "spans", "title"}


def is_trajectory(value):
    return (isinstance(value, dict) and isinstance(value.get("schema_version"), str)
            and value["schema_version"].startswith("ATIF-") and isinstance(value.get("steps"), list))


def is_atif(items):
    """True when every row is an ATIF trajectory object."""
    return bool(items) and all(is_trajectory(item) for item in items)


def number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def instant(timestamp):
    """An ISO 8601 timestamp as a sortable UTC instant, so timestamps in different offsets compare by time.
    A timestamp without an offset is taken as UTC; one that does not parse sorts by its text after the rest."""
    try:
        moment = datetime.fromisoformat(timestamp[:-1] + "+00:00" if timestamp.endswith(("Z", "z")) else timestamp)
    except ValueError:
        return (1, timestamp)
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return (0, moment)


def result_content(result):
    """An observation result's content, or a note naming the subagent trajectory it refers to."""
    content = result.get("content")
    if content is not None:
        return content
    refs = result.get("subagent_trajectory_ref")
    found = [ref.get("trajectory_id") or ref.get("trajectory_path") or ref.get("session_id")
             for ref in refs if isinstance(ref, dict)] if isinstance(refs, list) else []
    names = [str(name) for name in found if name]
    return f"Subagent trajectory: {', '.join(names)}" if names else ""


def content_parts(content):
    """Content with ATIF image parts whose `source.path` is a URL given that URL as `source.url` too, the key
    image display reads. The part keeps its `path`, and other parts and paths are left as they are."""
    if not isinstance(content, list):
        return content
    parts = []
    for part in content:
        source = part.get("source") if isinstance(part, dict) and part.get("type") == "image" else None
        path = source.get("path") if isinstance(source, dict) else None
        if (isinstance(source, dict) and isinstance(path, str) and "url" not in source
                and path.lower().startswith(("http://", "https://"))):
            part = {**part, "source": {**source, "url": path}}
        parts.append(part)
    return parts


def step_messages(step, where, default_model):
    source = step.get("source")
    if source not in SOURCES:
        raise ValueError(f"{where}: source must be one of {', '.join(SOURCES)}, not {source!r}")
    message = step.get("message")
    if message is not None and not isinstance(message, (str, list)):
        raise ValueError(f"{where}: message must be text or a list of content parts")
    message = content_parts(message)
    converted: dict = {"role": SOURCES[source], "content": message if message is not None else ""}
    reasoning = step.get("reasoning_content")
    if isinstance(reasoning, str) and reasoning.strip():
        text = [{"type": "text", "text": message}] if isinstance(message, str) and message else \
            message if isinstance(message, list) else []
        converted["content"] = [{"type": "thinking", "thinking": reasoning}, *text]
    calls = step.get("tool_calls")
    if calls is not None:
        if not isinstance(calls, list):
            raise ValueError(f"{where}: tool_calls must be a list")
        converted["tool_calls"] = []
        for index, call in enumerate(calls):
            if not isinstance(call, dict) or not isinstance(call.get("function_name"), str):
                raise ValueError(f"{where}: tool_calls[{index}] needs a function_name")
            if not isinstance(call.get("tool_call_id"), str):
                raise ValueError(f"{where}: tool_calls[{index}] needs a tool_call_id")
            converted_call = {"id": call["tool_call_id"], "name": call["function_name"], "args": call.get("arguments")}
            if call.get("extra") is not None:
                converted_call["extra"] = call["extra"]
            converted["tool_calls"].append(converted_call)
    for key in ("step_id", "timestamp", "reasoning_effort", "metrics", "llm_call_count", "is_copied_context", "extra"):
        if step.get(key) is not None:
            converted[key] = step[key]
    if source == "agent":
        model = step.get("model_name") if isinstance(step.get("model_name"), str) else default_model
        if model:
            converted["model"] = model
    messages = [converted]
    observation = step.get("observation")
    if observation is not None:
        results = observation.get("results") if isinstance(observation, dict) else None
        if not isinstance(results, list) or not all(isinstance(result, dict) for result in results):
            raise ValueError(f"{where}: observation needs a results list of objects")
        for result in results:
            output: dict = {"role": "tool", "content": content_parts(result_content(result))}
            if isinstance(result.get("source_call_id"), str):
                output["tool_call_id"] = result["source_call_id"]
            if isinstance(result.get("subagent_trajectory_ref"), list):
                output["subagent_trajectory_ref"] = result["subagent_trajectory_ref"]
            if result.get("extra") is not None:
                output["extra"] = result["extra"]
            messages.append(output)
    return messages


def trajectory_record(trajectory, where, parent=None):
    """One trajectory as a record. Its trajectory ID, or else its session ID, is the record ID. The agent,
    model, timestamps, token counts, and cost are record fields, as are short values in its `extra`."""
    agent = trajectory.get("agent")
    if not isinstance(agent, dict) or not isinstance(agent.get("name"), str):
        raise ValueError(f"{where}: agent needs a name")
    default_model = agent.get("model_name") if isinstance(agent.get("model_name"), str) else None
    messages: list[dict] = []
    for index, step in enumerate(trajectory["steps"]):
        if not isinstance(step, dict):
            raise ValueError(f"{where} step {index + 1}: a step must be an object")
        label = step.get("step_id", index + 1)
        messages.extend(step_messages(step, f"{where} step {label}", default_model))
    extra = trajectory.get("extra")
    record = {key: value for key, value in extra.items() if key not in RESERVED} if isinstance(extra, dict) else {}
    # Trajectories from one run, embedded or top-level, can share a run-scoped session ID, so the trajectory ID
    # names each one.
    ident = next((trajectory[key] for key in ("trajectory_id", "session_id") if trajectory.get(key)), None)
    if ident is not None:
        record["id"] = str(ident)
    for key in ("schema_version", "session_id", "trajectory_id", "notes", "continued_trajectory_ref"):
        if isinstance(trajectory.get(key), str):
            record[key] = trajectory[key]
    record["agent"] = agent["name"]
    if isinstance(agent.get("version"), str):
        record["agent_version"] = agent["version"]
    models = [m["model"] for m in messages if "model" in m]
    if default_model or models:
        record["model"] = default_model or models[0]
    times = [m["timestamp"] for m in messages if isinstance(m.get("timestamp"), str)]
    if times:
        record["started"], record["ended"] = min(times, key=instant), max(times, key=instant)
    final = trajectory.get("final_metrics") if isinstance(trajectory.get("final_metrics"), dict) else {}
    for source, field in FINAL_METRICS.items():
        if number(final.get(source)):
            record[field] = final[source]
    for source, field in STEP_METRICS.items():
        # Without totals, sum the steps' own metrics.
        values = [m["metrics"][source] for m in messages if isinstance(m.get("metrics"), dict) and number(m["metrics"].get(source))]
        if field not in record and values:
            record[field] = sum(values)
    record["step_count"] = final["total_steps"] if number(final.get("total_steps")) else len(trajectory["steps"])
    if parent is not None:
        record["parent_trajectory"] = parent
    record["atif"] = {key: trajectory[key] for key in ("agent", "final_metrics", "extra") if key in trajectory}
    return {**record, "messages": messages}


def trajectory_records(items):
    """One record per trajectory, followed by one per embedded subagent trajectory."""
    records = []

    def add(trajectory, where, fallback, parent=None):
        record = trajectory_record(trajectory, where, parent)
        records.append(record)
        embedded = trajectory.get("subagent_trajectories")
        if embedded is None:
            return
        if not isinstance(embedded, list):
            raise ValueError(f"{where}: subagent_trajectories must be a list")
        # Both IDs are optional on a root trajectory, so one without them is named for its place in the file,
        # and its subagents can still name their parent.
        if embedded and "id" not in record:
            record["id"] = fallback
        for index, child in enumerate(embedded):
            if not is_trajectory(child):
                raise ValueError(f"{where}: subagent_trajectories[{index}] must be an ATIF trajectory with steps")
            name = child.get("trajectory_id") or child.get("session_id") or index
            add(child, f"{where} subagent {name!r}", f"{record['id']}-subagent-{index}", record["id"])

    for index, item in enumerate(items):
        add(item, f"Trajectory {item.get('trajectory_id') or item.get('session_id') or index!r}", f"trajectory-{index}")
    return records
