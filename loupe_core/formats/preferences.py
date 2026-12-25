"""Normalize preference pairs without exposing the preferred side through ordering."""
import hashlib
import json


CHOICES = ["Response A", "Response B", "Tie"]


class PreferenceFormatError(ValueError):
    """A recognized preference pair cannot be safely normalized."""


def revision_for(records, revision):
    """Old chosen-only reviews must not attach to the new A/B message indexes."""
    if any(record["summary"].get("preference") for record in records.values()):
        return hashlib.sha256(("loupe.preference.v1\0" + revision).encode()).hexdigest()
    return revision


def pair_info(trajectory):
    """Only our versioned layout is a preference view; other metadata is opaque."""
    pair = trajectory.get("preference")
    if not isinstance(pair, dict) or pair.get("version") != 1 or not isinstance(trajectory.get("messages"), list):
        return None
    prompt, count = pair.get("prompt_count"), pair.get("a_count")
    if (type(prompt) is int and type(count) is int and prompt >= 0 and count > 0
            and prompt + count < len(trajectory.get("messages", []))
            and pair.get("preferred") in CHOICES[:2]):
        return pair
    return None


def preference_conversation(row, chat_message):
    """Keep the source pair and put prompt/A/B in one stable message index space."""
    if "chosen" not in row or "rejected" not in row:
        return None

    def messages(value, role, field):
        if isinstance(value, str):
            try:
                decoded = json.loads(value)
            except ValueError:
                decoded = None
            # Text that only happens to parse as a JSON list, such as an answer that is a list of words, stays text.
            if isinstance(decoded, list) and decoded and all(isinstance(m, dict) for m in decoded):
                value = decoded
            else:
                return [{"role": role, "content": value}] if value else []
        if not isinstance(value, list) or not all(isinstance(m, dict) for m in value):
            raise PreferenceFormatError(f"Preference {field} must be text or a list of messages")
        return [chat_message(m) for m in value]

    chosen = messages(row["chosen"], "assistant", "chosen")
    rejected = messages(row["rejected"], "assistant", "rejected")
    if not chosen or not rejected:
        raise PreferenceFormatError("Preference pairs need nonempty chosen and rejected responses")
    prompt = messages(row.get("prompt") if row.get("prompt") is not None else [], "user", "prompt")
    # Full conversations may repeat an explicit prompt. Otherwise extract the
    # shared prefix, but keep at least one message in each candidate.
    if prompt and chosen[:len(prompt)] == prompt and rejected[:len(prompt)] == prompt:
        chosen, rejected = chosen[len(prompt):], rejected[len(prompt):]
    elif not prompt:
        shared = 0
        while shared < min(len(chosen), len(rejected)) - 1 and chosen[shared] == rejected[shared]:
            shared += 1
        prompt, chosen, rejected = chosen[:shared], chosen[shared:], rejected[shared:]
    if not chosen or not rejected:
        raise PreferenceFormatError("Preference pairs need a continuation after the shared prompt")
    # Stable across filenames, imports, and reloads; A is not always chosen.
    # Text cut in the middle of an emoji ends in half of a surrogate pair, which plain UTF-8 cannot encode.
    # surrogatepass encodes it, and gives the same bytes as before for all other text.
    digest = hashlib.sha256(json.dumps([prompt, chosen, rejected], sort_keys=True,
                                       ensure_ascii=False).encode("utf-8", "surrogatepass")).digest()
    first, second = (chosen, rejected) if digest[0] % 2 == 0 else (rejected, chosen)
    preferred = "Response A" if first is chosen else "Response B"

    def branch(items, prefix):
        # Two candidates can reuse call IDs. Keep their links inside the branch.
        for message in items:
            calls = message.get("tool_calls")
            if calls is not None and (not isinstance(calls, list) or not all(isinstance(call, dict) for call in calls)):
                raise PreferenceFormatError("Preference messages have malformed tool_calls")
        call_ids = {str(call["id"]) for message in items
                    for call in (message.get("tool_calls") or []) if isinstance(call, dict) and call.get("id") is not None}
        result = []
        for message in items:
            message = dict(message)
            if message.get("tool_calls") is not None:
                calls = message["tool_calls"]
                message["tool_calls"] = [{**call, **({"id": prefix + str(call["id"])}
                    if call.get("id") is not None else {})} for call in calls]
            if message.get("tool_call_id") is not None and str(message["tool_call_id"]) in call_ids:
                message["tool_call_id"] = prefix + str(message["tool_call_id"])
            result.append(message)
        return result

    return {**row, "messages": prompt + branch(first, "A:") + branch(second, "B:"),
            "preference": {"version": 1, "prompt_count": len(prompt), "a_count": len(first),
                           "preferred": preferred}}
