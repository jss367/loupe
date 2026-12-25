"""Recognize image content without fetching URLs or opening dataset-supplied paths."""
import base64
import binascii
import re
from urllib.parse import urlsplit

IMAGE_TYPES = {"image", "image_url", "input_image"}
MIME_TYPES = {"image/png", "image/jpeg", "image/gif", "image/webp"}
MAX_IMAGE_BYTES = 20 * 1024 * 1024


def has_images(content):
    return isinstance(content, list) and any(isinstance(block, dict) and (
        block.get("type") in IMAGE_TYPES or
        block.get("type") == "tool_result" and has_images(block.get("content"))) for block in content)


def image_part(block):
    """OpenAI, Anthropic, Inspect, and MCP image blocks share one display shape."""
    if block.get("type") not in IMAGE_TYPES:
        return None
    part = {"kind": "image", "alt": block.get("alt") if isinstance(block.get("alt"), str) else ""}
    source = block.get("source")
    uri: object
    if isinstance(source, dict):
        if source.get("type") == "base64":
            uri = f"data:{source.get('media_type', '')};base64,{source.get('data', '')}"
        else:
            uri = source.get("url")
    elif isinstance(block.get("data"), str) and isinstance(block.get("mimeType"), str):
        uri = f"data:{block['mimeType']};base64,{block['data']}"
    else:
        uri = block.get("image_url", block.get("image"))
        if isinstance(uri, dict):
            uri = uri.get("url")
    if not isinstance(uri, str) or not uri:
        return {**part, "error": "Image has no supported source. Original data is in Raw JSON."}
    if uri.startswith("data:"):
        header, separator, encoded = uri.partition(",")
        mime = header[5:].removesuffix(";base64")
        if not separator or not header.endswith(";base64") or mime not in MIME_TYPES:
            return {**part, "error": "Embed a base64 PNG, JPEG, GIF, or WebP image to display it."}
        if len(encoded) > (MAX_IMAGE_BYTES + 2) // 3 * 4:
            return {**part, "error": "Image exceeds the 20 MiB display limit."}
        try:
            data = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error):
            return {**part, "error": "Image contains invalid base64 data."}
        if not data or len(data) > MAX_IMAGE_BYTES:
            return {**part, "error": "Image is empty or exceeds the 20 MiB display limit."}
        return {**part, "src": uri}
    try:
        parsed = urlsplit(uri)
        if (parsed.scheme in ("http", "https") and parsed.hostname and not parsed.username
                and not parsed.password and not re.search(r"[\s\\\x00-\x1f\x7f]", uri)):
            return {**part, "src": uri, "external": True}
    except ValueError:
        pass
    return {**part, "error": "Image source is unavailable. Embed image bytes or use an HTTP(S) URL; local paths and file IDs are not loaded."}
