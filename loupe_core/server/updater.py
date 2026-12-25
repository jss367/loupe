"""Update the Git checkout behind Loupe's macOS background service."""
import json
import os
import secrets
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

from loupe_core.server.service import LABEL

UPSTREAM_URLS = {
    f"{prefix}jss367/loupe{suffix}"
    for prefix in ("https://github.com/", "git@github.com:", "ssh://git@github.com/")
    for suffix in ("", ".git")
}
RESUME_ENV = "LOUPE_UPDATE_RESUME"


class UpdateError(Exception):
    """An update could not be applied. The reader can keep using the current server."""


class Updater:
    def __init__(self, root):
        self.root = root
        self.revision = self.git("rev-parse", "HEAD").stdout.strip()
        self.instance = secrets.token_hex(16)
        self.lock = threading.Lock()
        self.restart = None

    @classmethod
    def for_service(cls, root):
        if sys.platform != "darwin":
            return None
        try:
            jobs = subprocess.run(["/bin/launchctl", "list"], capture_output=True, text=True, timeout=5, check=True)
            for line in jobs.stdout.splitlines():
                columns = line.split()
                if len(columns) == 3 and columns[0] == str(os.getpid()) and columns[2] == LABEL:
                    updater = cls(root)
                    if Path(updater.git("rev-parse", "--show-toplevel").stdout.strip()).resolve() == root:
                        return updater
        except (OSError, subprocess.SubprocessError):
            pass
        return None

    def git(self, *args, check=True, timeout=15):
        return subprocess.run(
            ["git", "-c", "core.hooksPath=/dev/null", *args], cwd=self.root,
            env={**os.environ, "GIT_TERMINAL_PROMPT": "0", "GIT_SSH_COMMAND": "ssh -o BatchMode=yes"},
            stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=timeout, check=check,
        )

    def clean_head(self):
        if self.git("branch", "--show-current").stdout.strip() != "main":
            raise UpdateError("Switch the Loupe checkout to main before updating.")
        if self.git("status", "--porcelain", "--untracked-files=no").stdout:
            raise UpdateError("Move the local changes in the Loupe checkout to a separate branch before updating.")
        return self.git("rev-parse", "HEAD").stdout.strip()

    def apply(self):
        """Fast-forward to the official main and report whether the running code needs a restart."""
        head = self.clean_head()
        urls = self.git("remote", "get-url", "--all", "origin", check=False).stdout.splitlines()
        if len(urls) != 1 or urls[0] not in UPSTREAM_URLS:
            raise UpdateError("Update Loupe requires origin to point to the official Loupe repository.")
        try:
            self.git("fetch", "--no-tags", "--no-recurse-submodules", "origin",
                     "+refs/heads/main:refs/remotes/origin/main", timeout=60)
        except (OSError, subprocess.SubprocessError) as exc:
            raise UpdateError("Could not fetch the latest Loupe from GitHub. Try again.") from exc
        target = self.git("rev-parse", "refs/remotes/origin/main").stdout.strip()
        if self.git("merge-base", "--is-ancestor", head, target, check=False).returncode:
            raise UpdateError("The local Loupe branch has commits outside GitHub’s main branch.")
        if target == self.revision and head == target:
            return False

        if self.git("diff", "--name-only", self.revision, target, "--", "requirements.txt").stdout:
            self.install_requirements(target)
        if self.clean_head() != head:
            raise UpdateError("The Loupe checkout changed during the update. Try again.")
        try:
            if head != target:
                self.git("merge", "--ff-only", "--no-autostash", "--no-overwrite-ignore", target)
        except (OSError, subprocess.SubprocessError) as exc:
            raise UpdateError("Could not update the checkout. Check for conflicting local files and try again.") from exc
        return True

    def install_requirements(self, target):
        # Resolve dependencies before changing the source checkout so a failed
        # download leaves the current code available and the update retryable.
        contents = self.git("show", f"{target}:requirements.txt").stdout
        with tempfile.TemporaryDirectory(prefix="loupe-update-") as directory:
            requirements = Path(directory) / "requirements.txt"
            requirements.write_text(contents, encoding="utf-8")
            try:
                subprocess.run(
                    [sys.executable, "-m", "pip", "--disable-pip-version-check", "--no-input",
                     "install", "-r", str(requirements)],
                    cwd=self.root, stdin=subprocess.DEVNULL, capture_output=True, timeout=240, check=True,
                )
            except (OSError, subprocess.SubprocessError) as exc:
                raise UpdateError("Could not install the new Loupe dependencies. Try again.") from exc

    def restart_process(self):
        # exec preserves launchd's service and its existing environment. The
        # new process consumes the dataset reference once, without saving it to disk.
        os.execve(sys.executable, [sys.executable, *sys.orig_argv[1:]],
                  {**os.environ, RESUME_ENV: json.dumps(self.restart)})
