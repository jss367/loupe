"""Claude Code session logs as Loupe conversation records.

Claude Code writes each session to a JSON Lines file under ~/.claude/projects/. Every line is
one event with a `type` and a `sessionId`. The `user` and `assistant` lines carry an Anthropic
Messages API `message`, so their content blocks (text, thinking, tool_use, tool_result, image)
are the ones Loupe already reads. The other lines are bookkeeping, such as titles, hook output,
and the session's cost.
"""

CHAT_TYPES = ("user", "assistant")
TITLE_LENGTH = 80


def is_session_log(items):
    """True when these JSON Lines rows are a Claude Code session log."""
    if not items or not all(isinstance(row, dict) and isinstance(row.get("type"), str) for row in items):
        return False
    if any("messages" in row for row in items):
        return False
    chat = [row for row in items if row["type"] in CHAT_TYPES]
    return bool(chat) and all(isinstance(row.get("message"), dict) and isinstance(row.get("sessionId"), str)
                              and isinstance(row.get("uuid"), str) for row in chat)


def prompt_text(content):
    """The text a user typed, or None for a message that only carries tool results."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        texts = [block.get("text") for block in content if isinstance(block, dict) and block.get("type") == "text"]
        return "\n".join(t for t in texts if isinstance(t, str)) or None
    return None


def short_title(text):
    line = next((line.strip() for line in text.splitlines() if line.strip()), "")
    return line if len(line) <= TITLE_LENGTH else line[:TITLE_LENGTH - 1].rstrip() + "…"


def main_chat(row):
    return row["type"] in CHAT_TYPES and not row.get("isSidechain")


def active_branch(rows):
    """The UUIDs on the session's active branch, or None when the log records no parent links.

    Each line names its parent with parentUuid, so a session whose user rewound or edited a prompt holds a
    tree, and the abandoned turns stay in the file. The active branch runs from the last main-conversation
    line back to the root. A compaction starts a new root that names the line before it in
    logicalParentUuid; the walk follows that link too, so the turns before a compaction stay in."""
    if not any(isinstance(row.get("parentUuid"), str) for row in rows if main_chat(row)):
        return None
    by_uuid = {row["uuid"]: row for row in rows if isinstance(row.get("uuid"), str)}
    leaf = next((row for row in reversed(rows) if main_chat(row) and isinstance(row.get("uuid"), str)), None)
    branch: set[str] = set()
    while leaf is not None and leaf["uuid"] not in branch:
        branch.add(leaf["uuid"])
        parent = leaf.get("parentUuid") or leaf.get("logicalParentUuid")
        leaf = by_uuid.get(parent) if isinstance(parent, str) else None
    # Some versions continue a compacted conversation from the line before the compaction, which leaves the
    # compaction and its summary on a side branch. The summary is what the model read next, so keep it.
    boundaries = {row["uuid"] for row in rows if row.get("subtype") == "compact_boundary"
                  and isinstance(row.get("uuid"), str) and row.get("logicalParentUuid") in branch}
    branch |= boundaries
    branch.update(row["uuid"] for row in rows
                  if main_chat(row) and row.get("isCompactSummary") and row.get("parentUuid") in boundaries)
    # A response that calls tools in parallel is written as sibling lines, one per block, and each tool
    # result hangs off its own call, so only one of them lies on the walk above. Add back every line of a
    # response on the branch, and every result of a call that one of those lines made.
    responses = {row["message"].get("id") for row in rows if row["type"] == "assistant" and row.get("uuid") in branch}
    responses.discard(None)
    calls: set[str] = set()
    for row in rows:
        if row["type"] == "assistant" and main_chat(row) and row["message"].get("id") in responses:
            branch.add(row["uuid"])
            calls.update(block.get("id") for block in blocks(row) if block.get("type") == "tool_use")
    for row in rows:
        if row["type"] == "user" and main_chat(row) and any(
                block.get("type") == "tool_result" and block.get("tool_use_id") in calls for block in blocks(row)):
            branch.add(row["uuid"])
    return branch


def blocks(row):
    content = row["message"].get("content")
    return [block for block in content if isinstance(block, dict)] if isinstance(content, list) else []


def session_record(session_id, rows):
    """One session's main conversation, along its active branch. Subagent turns (isSidechain), the messages
    Claude Code adds for itself (isMeta), and turns on abandoned branches are left out; `claude_code` counts
    the abandoned lines. Claude Code writes each content block of a response as its own line with the same
    message ID; those lines become one assistant message again."""
    messages: list[dict] = []
    titles: list[str] = []
    details: dict = {}
    first_prompt = None
    branch = active_branch(rows)
    if branch is not None:
        abandoned = sum(1 for row in rows if main_chat(row) and row.get("uuid") not in branch)
        if abandoned:
            details["abandoned_lines"] = abandoned
    for row in rows:
        kind = row["type"]
        if kind == "custom-title" and isinstance(row.get("customTitle"), str) and row["customTitle"].strip():
            titles.append(row["customTitle"].strip())
        elif kind == "summary" and isinstance(row.get("summary"), str) and row["summary"].strip():
            titles.append(row["summary"].strip())
        elif kind == "cost-state" and isinstance(row.get("totalCostUSD"), (int, float)):
            details["cost_usd"] = row["totalCostUSD"]
        if not main_chat(row) or row.get("isMeta") or (branch is not None and row.get("uuid") not in branch):
            continue
        for key in ("cwd", "gitBranch", "version"):
            if isinstance(row.get(key), str) and key not in details:
                details[key] = row[key]
        if isinstance(row.get("timestamp"), str):
            details.setdefault("started", row["timestamp"])
            details["ended"] = row["timestamp"]
        message = row["message"]
        content = message.get("content")
        previous = messages[-1] if messages else None
        if (kind == "assistant" and previous is not None and previous["role"] == "assistant"
                and message.get("id") is not None and previous.get("message_id") == message.get("id")):
            previous["content"] = list(previous["content"]) + (content if isinstance(content, list) else [content])
            continue
        converted = {"role": message.get("role") or kind, "content": content}
        if isinstance(row.get("timestamp"), str):
            converted["timestamp"] = row["timestamp"]
        if kind == "assistant":
            if isinstance(message.get("model"), str):
                converted["model"] = message["model"]
            if message.get("id") is not None:
                converted["message_id"] = message["id"]
            if not isinstance(content, list):
                converted["content"] = [{"type": "text", "text": content}] if isinstance(content, str) else []
        elif first_prompt is None and not row.get("isCompactSummary"):
            first_prompt = prompt_text(content)
        messages.append(converted)
    title = titles[-1] if titles else short_title(first_prompt) if first_prompt else session_id
    return {"id": session_id, "title": title, "messages": messages, "claude_code": details}


def session_records(items):
    """One record per session in the file, in the order the sessions first appear."""
    sessions: dict[str, list] = {}
    for row in items:
        if isinstance(row.get("sessionId"), str):
            sessions.setdefault(row["sessionId"], []).append(row)
    records = [session_record(key, rows) for key, rows in sessions.items()]
    return [record for record in records if record["messages"]]
