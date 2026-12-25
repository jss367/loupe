"""Read a file or folder that an entry in the Oversight work index names.

A work item's `count_source` and `run` name a location in one of two ways:

    {"checkout": "~/git/experiment", "revision": "<full commit ID>", "path": "runs/latest/run.json"}
    {"path": "runs/latest/run.json"}

With `checkout` and `revision`, the location is pinned: `path` is relative to the checkout's root and is
read from that commit with Git, so later edits in the checkout do not change it. `revision` must be a full
commit ID, and `path` must stay inside the checkout. Without either, `path` is read from disk as it is.
A relative `checkout` or local `path` starts from the folder that holds the work index, and `~` expands.
Naming only one of `checkout` and `revision` is an error.
"""
import posixpath
import re
import subprocess
from pathlib import Path


def _from_index(base, value):
    try:
        path = Path(value).expanduser()
    except RuntimeError as error:  # ~name for an account that doesn't exist
        raise ValueError(f"Can't expand {value}: {error}") from None
    return path if path.is_absolute() else Path(base) / path


def locate(spec, base, field):
    """The location `spec` names, as a `LocalPath` or `PinnedPath`. `field` names the entry in error messages."""
    if not isinstance(spec, dict) or not isinstance(spec.get("path"), str) or not spec["path"]:
        raise ValueError(f"{field} needs a path")
    pinned = [key in spec for key in ("checkout", "revision")]
    if not any(pinned):
        return LocalPath(_from_index(base, spec["path"]))
    if not all(pinned):
        raise ValueError(f"A pinned {field} needs both checkout and revision")
    revision, checkout = spec["revision"], spec["checkout"]
    if not isinstance(revision, str) or not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise ValueError(f"{field}.revision must be a full commit ID")
    if not isinstance(checkout, str) or not checkout:
        raise ValueError(f"{field}.checkout must be a folder")
    path = posixpath.normpath(spec["path"])
    if path.startswith(("/", "../")) or path == "..":
        raise ValueError(f"{field}.path must stay inside the checkout")
    return PinnedPath(_from_index(base, checkout), revision, "" if path == "." else path)


class LocalPath:
    """A file or folder on disk."""

    def __init__(self, path):
        self.path = Path(path)
        self.name = self.path.name

    def __str__(self):
        return str(self.path)

    def is_folder(self):
        if not self.path.exists():
            raise ValueError(f"No such file or folder: {self.path}")
        return self.path.is_dir()

    def parent(self):
        return LocalPath(self.path.parent)

    def inside(self, name):
        """The location `name` names relative to this folder. Refuses a name that leaves the folder."""
        root = self.path.resolve()
        path = (root / name).resolve()
        if not path.is_relative_to(root):
            raise ValueError(f"{name} is outside {self.path}")
        return LocalPath(path)

    def read(self):
        return self.path.read_bytes()


class PinnedPath:
    """A file or folder in one commit of a Git checkout. `path` is relative to the root, and "" is the root."""

    def __init__(self, checkout, revision, path):
        self.checkout, self.revision, self.path = Path(checkout), revision, path
        self.name = posixpath.basename(path)

    def __str__(self):
        return f"{self.path or '.'} in {self.checkout} at {self.revision[:12]}"

    def _git(self, *args):
        return subprocess.check_output(["git", "-C", str(self.checkout), *args],
                                       stderr=subprocess.DEVNULL, timeout=10)

    def is_folder(self):
        try:
            kind = self._git("cat-file", "-t", f"{self.revision}:{self.path}").strip()
        except subprocess.CalledProcessError:
            raise ValueError(f"{self.path or '.'} is not in {self.checkout} at {self.revision[:12]}") from None
        return kind == b"tree"

    def parent(self):
        return PinnedPath(self.checkout, self.revision, posixpath.dirname(self.path))

    def inside(self, name):
        """The location `name` names relative to this folder. Refuses a name that leaves the folder."""
        path = posixpath.normpath(posixpath.join(self.path, name))
        if path.startswith(("/", "../")) or path in (".", "..") or (self.path and not path.startswith(self.path + "/")):
            raise ValueError(f"{name} is outside {self}")
        return PinnedPath(self.checkout, self.revision, path)

    def read(self):
        try:
            return self._git("cat-file", "blob", f"{self.revision}:{self.path}")
        except subprocess.CalledProcessError:
            raise ValueError(f"{self.path or '.'} is not a file in {self.checkout} at {self.revision[:12]}") from None
