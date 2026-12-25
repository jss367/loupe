"""Where a catalog's datasets live: what kind of location each is, and what it holds now.

A location is a Hugging Face dataset, a GitHub repository, folder, or file, an S3 object or
prefix, a local file or directory, or any other URL, which Loupe lists but cannot check or
open. This module tells them apart, reads the version each holds now so a pin can be checked
or moved, and copies GitHub and S3 data to disk so it can be opened.
"""
import contextlib
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
from pathlib import Path
from urllib.parse import quote, unquote

from loupe_core.formats import inspect_manifest

from loupe_core.formats.data_formats import DATA_SUFFIXES, data_suffix

HF_LOCATION = re.compile(r"(?:hf://|https?://(?:www\.)?huggingface\.co/)", re.IGNORECASE)
# A repository, or a folder or file in it (/tree/ or /blob/, then a branch, tag, or commit, then the path).
# Other GitHub pages, such as issues and releases, are links.
GITHUB_LOCATION = re.compile(r"https?://(?:www\.)?github\.com/([\w.-]+)/([\w.-]+?)(?:\.git)?"
                             r"(?:/(?:tree|blob)/([^?#]+?))?/?(?:[?#].*)?", re.IGNORECASE)
COMMIT = re.compile(r"[0-9a-f]{40}", re.IGNORECASE)
URL = re.compile(r"[a-z][a-z0-9+.-]*://", re.IGNORECASE)
# Kinds whose pin is a commit, so the pinned version can still be read after the source moves on.
COMMIT_KINDS = ("hf", "github")
# One GitHub request at a time: checks of the same repository share a copy on disk.
GITHUB_LOCK = threading.Lock()


def kind(location):
    if HF_LOCATION.match(location):
        return "hf"
    if location.lower().startswith("s3://"):
        return "s3"
    if GITHUB_LOCATION.fullmatch(location):
        return "github"
    return "link" if URL.match(location) else "local"


def normalize_location(location):
    """(location, revision named in it): Hugging Face datasets become hf://datasets/owner/name."""
    location = location.strip()
    if kind(location) != "hf":
        return location, None
    from loupe_core.formats.hf import parse_dataset
    repo, revision = parse_dataset(location)
    return f"hf://datasets/{repo}", revision


def digest_files(paths, root):
    """One sha256 over each file's path relative to root and its contents."""
    total = hashlib.sha256(b"loupe.catalog.files.v1\0")
    size = 0
    for path in paths:
        total.update(path.relative_to(root).as_posix().encode() + b"\0")
        with path.open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                total.update(chunk)
                size += len(chunk)
        total.update(b"\0")
    return "sha256:" + total.hexdigest(), size


def local_files(path):
    """The files at a local location: the file itself, or every non-hidden file under a directory."""
    if path.is_file():
        return [path]
    if path.is_dir():
        return sorted(p for p in path.rglob("*")
                      if p.is_file() and not any(part.startswith(".") for part in p.relative_to(path).parts))
    raise ValueError(f"No file or directory at {path}")


def aws(*args):
    if shutil.which("aws") is None:
        raise ValueError("S3 locations need the AWS CLI (aws) on PATH with credentials configured")
    try:
        result = subprocess.run(["aws", *args], capture_output=True, text=True, timeout=300)
    except subprocess.TimeoutExpired:
        raise ValueError("The AWS CLI did not answer within 5 minutes") from None
    if result.returncode:
        raise ValueError("AWS CLI failed: " + (result.stderr.strip().splitlines() or ["no output"])[-1])
    return result.stdout


def s3_objects(location):
    """(bucket, [(key, etag, size)]) for an object or every object under a prefix."""
    bucket, _, key = location[len("s3://"):].partition("/")
    if not bucket:
        raise ValueError(f"Expected s3://bucket/key, not {location!r}")
    listing = json.loads(aws("s3api", "list-objects-v2", "--bucket", bucket, "--prefix", key, "--output", "json") or "{}")
    objects = [(item["Key"], item.get("ETag", ""), int(item.get("Size", 0))) for item in listing.get("Contents") or []
               # A key prefix also matches longer names; keep the object itself or what is under the folder.
               if not key or key.endswith("/") or item["Key"] == key or item["Key"].startswith(key + "/")]
    if not objects:
        raise ValueError(f"Nothing in S3 at {location}")
    return bucket, sorted(objects)


def git(*args, cwd=None):
    if shutil.which("git") is None:
        raise ValueError("GitHub locations need git on PATH")
    # A private repository without stored credentials fails rather than waiting at a prompt,
    # and a path is read as written, never as a pattern.
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "never", "GIT_LITERAL_PATHSPECS": "1"}
    try:
        result = subprocess.run(["git", *args], cwd=cwd, env=env, capture_output=True, text=True, timeout=300)
    except subprocess.TimeoutExpired:
        raise ValueError("git did not answer within 5 minutes") from None
    if result.returncode:
        raise ValueError("git failed: " + (result.stderr.strip().splitlines() or ["no output"])[-1])
    return result.stdout


def github_url(repo):
    return f"https://github.com/{repo}.git"


def github_refs(repo, names):
    """{ref: commit} for the named refs the repository has; a tag gives the commit it points at."""
    try:
        listed = git("ls-remote", "--", github_url(repo), *names)
    except ValueError as exc:
        raise ValueError(f"Cannot read {repo} on GitHub; a private repository needs git credentials "
                         f"for github.com ({exc})") from None
    refs = {}
    for line in listed.splitlines():
        commit, _, name = line.partition("\t")
        # An annotated tag lists its own object, then the commit as name^{}.
        refs[name.removesuffix("^{}")] = commit
    return refs


def github_target(location, revision=None):
    """(owner/repo, path in the repository, pinned commit, latest commit). Latest is the head of
    the branch or tag the URL names, or of the default branch when it names none."""
    match = GITHUB_LOCATION.fullmatch(location)
    if match is None:
        raise ValueError(f"{location} does not name a GitHub repository")
    owner, name, rest = match.groups()
    if {owner, name} & {".", ".."}:
        raise ValueError(f"{location} does not name a GitHub repository")
    repo = f"{owner}/{name}"
    parts = [part for part in unquote(rest or "").split("/") if part]
    # A branch name can hold slashes, so every leading run of the path may be the branch.
    starts = ["/".join(parts[:n]) for n in range(len(parts), 0, -1)]
    named = [revision] if revision and not COMMIT.fullmatch(revision) else []
    refs = github_refs(repo, ["HEAD", *(f"refs/{space}/{ref}{peeled}" for ref in [*starts, *named]
                                        for space, peeled in (("heads", ""), ("tags", ""), ("tags", "^{}")))])

    def head(ref):
        return refs.get(f"refs/heads/{ref}") or refs.get(f"refs/tags/{ref}")
    if not parts:
        latest, path = refs.get("HEAD"), []
        if not latest:
            raise ValueError(f"{repo} has no commits")
    elif COMMIT.fullmatch(parts[0]):
        latest, path = parts[0].lower(), parts[1:]
    else:
        start = next((start for start in starts if head(start)), None)
        if start is None:
            raise ValueError(f"{repo} has no branch or tag at {'/'.join(parts)}")
        latest, path = head(start), parts[start.count("/") + 1:]
    if any(part in (".", "..", ".git") or re.search(r"[\x00-\x1f]", part) for part in path):
        raise ValueError(f"{location} does not name a path in {repo}")
    pinned = latest if not revision else revision.lower() if not named else head(revision)
    if not pinned:
        raise ValueError(f"{repo} has no branch, tag, or commit {revision!r}")
    return repo, "/".join(path), pinned, latest


def github_checkout(repo, commit, path, directory):
    """A copy of the data files at or under path in one commit, made once since a commit never
    changes. Only those files are downloaded, whatever else the repository holds."""
    target = (directory / repo / commit / (hashlib.sha256(path.encode()).hexdigest()[:12] if path else "all")).resolve()
    if not target.is_relative_to(directory.resolve()):
        raise ValueError(f"Refusing unsafe repository name {repo!r}")
    if target.is_dir():
        return target
    target.parent.mkdir(parents=True, exist_ok=True)
    scratch = Path(tempfile.mkdtemp(dir=target.parent, prefix=".part-"))
    try:
        git("init", "-q", cwd=scratch)
        git("remote", "add", "origin", github_url(repo), cwd=scratch)
        # A symbolic link in the repository must not read a file outside the copy.
        for setting in ("core.symlinks=false", "core.sparseCheckout=true", "core.sparseCheckoutCone=false"):
            git("config", *setting.split("="), cwd=scratch)
        # Patterns follow .gitignore rules; a backslash keeps a character in the path literal.
        literal = re.sub(r"([\\*?\[ ])", r"\\\1", path)
        # Suffixes match in any case, as they do when the copied files are read.
        suffixes = ["".join(f"[{c}{c.upper()}]" if c.isalpha() else c for c in suffix) for suffix in DATA_SUFFIXES]
        patterns = [f"/{literal}/**/*{suffix}" if path else f"*{suffix}" for suffix in suffixes]
        if data_suffix(path):
            patterns.append("/" + literal)
        (scratch / ".git" / "info").mkdir(exist_ok=True)
        (scratch / ".git" / "info" / "sparse-checkout").write_text("\n".join(patterns) + "\n")
        try:
            github_fetch(scratch, commit)
        except ValueError as exc:
            raise ValueError(f"Cannot read {repo} at commit {commit[:12]} ({exc})") from None
        git("-c", "advice.detachedHead=false", "checkout", "-q", "--detach", "FETCH_HEAD", cwd=scratch)
        scratch.replace(target)
    finally:
        shutil.rmtree(scratch, ignore_errors=True)
    return target


def github_fetch(checkout, commit):
    """Fetch one commit without file contents; a checkout then downloads the files it needs."""
    git("fetch", "-q", "--depth", "1", "--filter=blob:none", "--no-tags", "origin", commit, cwd=checkout)


def github_listing(checkout, commit, path):
    """The data files at or under path in a fetched commit, each with its content hash.
    As in a local directory, files in hidden directories below path are left out."""
    listed = git("ls-tree", "-r", "-z", commit, "--", *([path] if path else []), cwd=checkout)
    names = ((line, line.partition("\t")[2]) for line in listed.split("\0") if line)
    return sorted(line for line, name in names if data_suffix(name)
                  and not any(part.startswith(".") for part in Path(name[len(path):].lstrip("/")).parts))


def github_data(location, revision, directory):
    """What a GitHub location holds at its pinned commit, with a local copy of its data files.
    `latest` stays at the pinned commit while later commits leave those files alone."""
    with GITHUB_LOCK:
        repo, path, pinned, latest = github_target(location, revision)
        checkout = github_checkout(repo, pinned, path, directory)
        root = checkout / path
        paths = [p for p in local_files(root) if data_suffix(p)] if root.exists() else []
        if not paths:
            raise ValueError(f"No CSV, TSV, JSON, JSON Lines, Parquet, or Inspect .eval files at {path or 'any path'} in {repo} "
                             f"at commit {pinned[:12]}")
        if latest != pinned:
            github_fetch(checkout, latest)
            if github_listing(checkout, latest, path) == github_listing(checkout, pinned, path):
                latest = pinned
    return {"kind": "github", "location": location, "pinned": pinned, "latest": latest, "files": len(paths),
            "bytes": sum(p.stat().st_size for p in paths), "paths": paths,
            "url": f"https://github.com/{repo}/{'blob' if root.is_file() else 'tree'}/{pinned}"
                   + (f"/{quote(path)}" if path else "")}


@contextlib.contextmanager
def github_cache(data_dir):
    """Where copies of GitHub files are kept: under the data directory, or a directory dropped after use."""
    if data_dir is not None:
        yield data_dir / "github"
    else:
        with tempfile.TemporaryDirectory() as scratch:
            yield Path(scratch)


def inspect(location, revision=None, base=Path("."), data_dir=None, exclude=None, manifest=None):
    """What a location holds now. `pinned` is the given revision resolved (a commit
    for Hugging Face and GitHub) and `latest` the version a new pin would take; they
    differ when the dataset changed since it was pinned. Sizes describe `latest`,
    except on Hugging Face and GitHub, where they describe the pinned commit.
    GitHub files are copied under data_dir, or into a directory dropped afterwards.
    A local file at `exclude`, an entry's fields table kept beside its data, is left out."""
    location, named = normalize_location(location)
    revision = revision or named
    found = kind(location)
    if found == "hf":
        from loupe_core.formats.hf import HUB, Hub, data_files, parse_dataset, split_name
        repo, _ = parse_dataset(location)
        hub = Hub(repo)
        latest, latest_files = hub.revision("main")
        pinned, files = hub.revision(revision) if revision and revision not in ("main", latest) else (latest, latest_files)
        data = inspect_manifest.source_files(files, manifest) if manifest else data_files(files)
        return {"kind": found, "location": location, "pinned": pinned, "latest": latest, "files": len(data),
                "bytes": sum(s.get("size") or 0 for s in data),
                "splits": ["all"] if manifest else list(dict.fromkeys(split_name(s["rfilename"]) for s in data)),
                "url": f"{HUB}/datasets/{repo}/tree/{pinned}"}
    if found == "github":
        with github_cache(data_dir) as cache:
            data = github_data(location, revision, cache)
        return {key: value for key, value in data.items() if key != "paths"}
    if found == "s3":
        bucket, objects = s3_objects(location)
        latest = "sha256:" + hashlib.sha256(json.dumps(objects).encode()).hexdigest()
        return {"kind": found, "location": location, "pinned": revision or latest, "latest": latest,
                "files": len(objects), "bytes": sum(size for _, _, size in objects), "url": None}
    if found == "local":
        path = (base / Path(location).expanduser()).resolve()
        if not path.exists() and re.fullmatch(r"[\w.-]+/[\w.-]+", location):
            raise ValueError(f"No file or directory at {path}; for a Hugging Face dataset, write hf://datasets/{location}")
        files = [p for p in local_files(path) if exclude is None or p.resolve() != exclude]
        latest, size = digest_files(files, path if path.is_dir() else path.parent)
        return {"kind": found, "location": location, "pinned": revision or latest, "latest": latest,
                "files": len(files), "bytes": size, "url": None}
    return {"kind": found, "location": location, "pinned": revision, "latest": None, "url": location}


def s3_download(location, directory):
    """Copy an S3 object or prefix under directory/bucket/key, skipping files already copied."""
    bucket, objects = s3_objects(location)
    key = location[len("s3://"):].partition("/")[2]
    target = (directory / bucket / key).resolve()
    if not target.is_relative_to(directory.resolve()):
        raise ValueError(f"Refusing unsafe S3 key {key!r}")
    if len(objects) == 1 and objects[0][0] == key:
        # The ETag beside the copy says which version it holds; a same-size replacement still gets fetched.
        etag = target.with_name(target.name + ".etag")
        if not target.is_file() or not etag.is_file() or etag.read_text() != objects[0][1]:
            target.parent.mkdir(parents=True, exist_ok=True)
            etag.unlink(missing_ok=True)
            aws("s3", "cp", location, str(target), "--only-show-errors")
            etag.write_text(objects[0][1])
    else:
        # --delete drops copies of objects since removed from S3; the target is Loupe's own cache.
        aws("s3", "sync", location, str(target), "--delete", "--only-show-errors")
    return target
