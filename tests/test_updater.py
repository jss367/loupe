"""Exercise the updater against a disposable Git remote and checkout."""
import json
import shutil
import subprocess
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener
from unittest.mock import Mock, patch

from loupe_core.server.app import EMPTY_META, make_handler
from loupe_core.server.updater import UpdateError, Updater


@unittest.skipUnless(shutil.which("git"), "Git is required")
class CheckoutUpdateTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        self.remote = root / "remote"
        self.checkout = root / "checkout"
        self.git(root, "init", "--initial-branch=main", str(self.remote))
        self.commit(self.remote, "Initial version")
        self.git(root, "clone", str(self.remote), str(self.checkout))
        self.updater = Updater(self.checkout)
        patched = patch("loupe_core.server.updater.UPSTREAM_URLS", {str(self.remote)})
        patched.start()
        self.addCleanup(patched.stop)

    def git(self, cwd, *args):
        return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()

    def commit(self, checkout, contents):
        (checkout / "reader.txt").write_text(contents)
        self.git(checkout, "add", ".")
        self.git(checkout, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", contents)
        return self.git(checkout, "rev-parse", "HEAD")

    def test_updates_only_when_the_running_revision_is_old(self):
        self.assertFalse(self.updater.apply())
        head = self.commit(self.remote, "Updated version")
        self.assertTrue(self.updater.apply())
        self.assertEqual(self.git(self.checkout, "rev-parse", "HEAD"), head)
        self.assertEqual((self.checkout / "reader.txt").read_text(), "Updated version")
        self.assertFalse(Updater(self.checkout).apply())

    def test_restarts_even_if_the_new_commit_was_pulled_elsewhere(self):
        self.commit(self.remote, "Already pulled")
        self.git(self.checkout, "pull", "--ff-only")
        self.assertTrue(self.updater.apply())

    def test_refuses_to_overwrite_tracked_edits_or_local_commits(self):
        self.commit(self.remote, "Upstream work")
        (self.checkout / "reader.txt").write_text("Local edit")
        with self.assertRaisesRegex(UpdateError, "local changes"):
            self.updater.apply()
        self.assertEqual((self.checkout / "reader.txt").read_text(), "Local edit")
        head = self.commit(self.checkout, "Local commit")
        with self.assertRaisesRegex(UpdateError, "outside GitHub"):
            self.updater.apply()
        self.assertEqual(self.git(self.checkout, "rev-parse", "HEAD"), head)

    def test_failed_dependency_install_keeps_checkout_at_the_old_commit(self):
        (self.remote / "requirements.txt").write_text("new-dependency==1\n")
        self.commit(self.remote, "New dependencies")
        with patch.object(self.updater, "install_requirements", side_effect=UpdateError("Cannot install")):
            with self.assertRaisesRegex(UpdateError, "Cannot install"):
                self.updater.apply()
        self.assertEqual(self.git(self.checkout, "rev-parse", "HEAD"), self.updater.revision)


class UpdateEndpointTests(unittest.TestCase):
    def setUp(self):
        self.updater = Mock(instance="old", lock=threading.Lock(), restart=None)
        self.updater.apply.return_value = False
        self.source = {"project": "Test project", "name": "Test dataset"}
        handler = make_handler(meta=EMPTY_META, updater=self.updater, dataset_source=self.source)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.url = f"http://127.0.0.1:{self.server.server_port}"

    def request(self, path, method="GET", **headers):
        request = Request(self.url + path, method=method, headers=headers)
        try:
            with build_opener(ProxyHandler({})).open(request, timeout=5) as response:
                return response.status, json.load(response)
        except HTTPError as error:
            with error:
                return error.code, json.load(error)

    def post(self, **headers):
        return self.request("/api/update", "POST", **{"Origin": self.url, "X-Loupe-Open": "1", **headers})

    def test_only_a_same_origin_post_applies_an_update(self):
        self.assertEqual(self.request("/api/update"), (200, {"instance": "old"}))
        self.assertEqual(self.post(Origin="https://example.com")[0], 403)
        self.assertEqual(self.request("/api/update", "POST", Origin=self.url)[0], 403)
        self.updater.apply.assert_not_called()
        self.assertEqual(self.post(), (200, {"updated": False}))
        self.assertIsNone(self.updater.restart)

    def test_restart_carries_the_open_dataset(self):
        self.updater.apply.return_value = True
        self.assertEqual(self.post(), (200, {"updated": True, "instance": "old"}))
        self.assertEqual(self.updater.restart, self.source)

    def test_a_second_update_cannot_apply_at_the_same_time(self):
        with self.updater.lock:
            self.assertEqual(self.post()[0], 409)
        self.updater.apply.assert_not_called()
