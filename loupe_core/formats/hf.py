"""Hugging Face Hub access shared by the downloaders and server.py --hf."""
import json
import os
import re
import shutil
import tempfile
from pathlib import Path, PurePosixPath
from urllib.error import HTTPError
from urllib.parse import quote, unquote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from loupe_core.formats.data_formats import LINE_SUFFIXES

HUB = "https://huggingface.co"
# Hub file-name keywords for each canonical split, as in the datasets library.
SPLIT_KEYWORDS = {"train": "train", "training": "train", "test": "test", "testing": "test", "eval": "test",
                  "evaluation": "test", "validation": "validation", "valid": "validation", "val": "validation",
                  "dev": "validation"}
SPLIT_WORD = re.compile(r"(?:^|[-._ /])(" + "|".join(SPLIT_KEYWORDS) + r")(?=[-._ /]|$)", re.IGNORECASE)
SHARD = re.compile(r"[-_]?\d{5}-of-\d{5}$")
METADATA_FILES = {"dataset_info.json", "dataset_infos.json", "dataset_dict.json", "state.json", "config.json",
                  "metadata.json"}

DATA_FAMILIES = ((".parquet",), LINE_SUFFIXES, (".eval",), (".json",), (".csv", ".tsv"))


class AuthRedirectHandler(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        redirected = super().redirect_request(req, fp, code, msg, headers, newurl)
        # Signed CDN URLs authorize the download themselves; do not forward the
        # Hugging Face credential to another origin.
        if redirected is not None and urlsplit(req.full_url)[:2] != urlsplit(newurl)[:2]:
            redirected.remove_header("Authorization")
        return redirected


def hf_token():
    token = os.environ.get("HF_TOKEN", "").strip()
    if token:
        return token
    cache = Path(os.environ.get("XDG_CACHE_HOME", str(Path.home() / ".cache")))
    hf_home = Path(os.environ.get("HF_HOME", str(cache / "huggingface")))
    token_path = Path(os.environ.get("HF_TOKEN_PATH", str(hf_home / "token")))
    try:
        return token_path.read_text(encoding="utf-8").strip()
    except FileNotFoundError:
        return ""


def save(response, target, name):
    """Stream a response to target through a temporary file, so an interrupted
    or truncated download never replaces an existing file."""
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=target.parent, suffix=".part", delete=False) as output:
            temporary = Path(output.name)
            shutil.copyfileobj(response, output)
        expected = response.headers.get("Content-Length")
        if expected is not None and temporary.stat().st_size != int(expected):
            raise ValueError(f"Incomplete download of {name}; run the command again")
        temporary.replace(target)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def parse_dataset(text):
    """(repo, revision or None) from owner/name, hf://datasets/owner/name@revision, or a dataset page URL."""
    text = text.strip()
    path = text
    url = re.match(r"(?:https?://(?:www\.)?huggingface\.co/|hf://)(.*)", text)
    if url:
        if not url.group(1).startswith("datasets/"):
            raise ValueError(f"Expected a Hugging Face dataset URL (huggingface.co/datasets/...), not {text!r}")
        path = url.group(1).removeprefix("datasets/")
    parts = [unquote(part) for part in re.split(r"[?#]", path)[0].split("/") if part]
    revision = None
    if len(parts) >= 2 and "@" in parts[1]:
        parts[1], _, revision = parts[1].partition("@")
    elif len(parts) >= 4 and parts[2] in ("tree", "blob", "resolve"):
        revision = parts[3]
    if len(parts) < 2 or not all(re.fullmatch(r"[\w.-]+", part) for part in parts[:2]):
        raise ValueError(f"Expected a Hugging Face dataset such as owner/name or its URL, not {text!r}")
    return "/".join(parts[:2]), revision or None


def split_name(path):
    """The split a data file belongs to: a Hub split keyword in its path, else
    the file name without shard numbering, so each file stays selectable."""
    if path.lower().endswith(".eval"):
        return "all"
    pure = PurePosixPath(path)
    # Hub exports name shards <split>-00000-of-00003, so custom split names survive.
    shard = re.match(r"(.+?)-\d{5}-of-\d{5}", pure.name)
    if shard:
        # A shard named for no split (part-00000-of-00010) in a folder named for one belongs to the folder's split.
        folder = next((SPLIT_KEYWORDS[part.lower()] for part in pure.parent.parts if part.lower() in SPLIT_KEYWORDS), None)
        return folder if folder and not SPLIT_WORD.search(shard.group(1)) else shard.group(1)
    match = SPLIT_WORD.search(path)
    if match:
        return SPLIT_KEYWORDS[match.group(1).lower()]
    stem = SHARD.sub("", pure.name.split(".")[0])
    if stem and stem != "data" and not stem.isdigit():
        return stem
    return pure.parent.name if pure.parent.name not in ("", "data") else "all"


def data_files(siblings):
    """Prefer Parquet, JSON Lines, Inspect archives, JSON, then delimited tables."""
    files = [s for s in siblings if not any(part.startswith(".") for part in s["rfilename"].split("/"))
             and PurePosixPath(s["rfilename"]).name.lower() not in METADATA_FILES]
    for suffixes in DATA_FAMILIES:
        chosen = [s for s in files if s["rfilename"].lower().endswith(suffixes)]
        if chosen:
            return sorted(chosen, key=lambda s: s["rfilename"])
    return []


class Hub:
    def __init__(self, repo):
        self.repo, self.token = repo, hf_token()
        self.opener = build_opener(AuthRedirectHandler())

    def open(self, url):
        request = Request(url)
        if self.token:
            request.add_header("Authorization", "Bearer " + self.token)
        try:
            return self.opener.open(request, timeout=120)
        except HTTPError as exc:
            exc.close()
            page = f"{HUB}/datasets/{self.repo}"
            if exc.code in (401, 403):
                raise ValueError(
                    f"Hugging Face denied access (HTTP {exc.code}). If {page} is gated or private, request access "
                    "there, then set HF_TOKEN to a read token from that approved account or sign in with `hf auth login`."
                ) from None
            if exc.code == 404:
                raise ValueError(f"Hugging Face has no dataset or revision at {page}") from None
            raise ValueError(f"Hugging Face request failed (HTTP {exc.code}) for {page}") from None

    def revision(self, revision):
        """Resolve a branch, tag, or commit to its commit and file list, with sizes."""
        url = f"{HUB}/api/datasets/{self.repo}/revision/{quote(revision, safe='')}?blobs=true"
        with self.open(url) as response:
            info = json.load(response)
        return info["sha"], info.get("siblings") or []

    def download(self, sha, sibling, directory):
        """Download one file at a pinned commit unless an intact copy exists."""
        name = sibling["rfilename"]
        relative = PurePosixPath(name)
        if relative.is_absolute() or ".." in relative.parts:
            raise ValueError(f"Refusing unsafe file name {name!r}")
        target = directory.joinpath(*relative.parts)
        if target.is_file() and target.stat().st_size == sibling.get("size", -1):
            return target
        target.parent.mkdir(parents=True, exist_ok=True)
        size = sibling.get("size")
        print(f"Downloading {name}" + (f" ({size / 1e6:,.1f} MB)" if size else "") + "...", flush=True)
        with self.open(f"{HUB}/datasets/{self.repo}/resolve/{sha}/{quote(name)}") as response:
            save(response, target, name)
        return target
