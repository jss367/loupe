import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from loupe_core.runs.overview_counts import resolve_counts
from loupe_core.runs.work_files import LocalPath, PinnedPath, locate


class LocateTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def git(self, *args):
        env = {**os.environ, "GIT_AUTHOR_NAME": "Test", "GIT_AUTHOR_EMAIL": "test@example.org",
               "GIT_COMMITTER_NAME": "Test", "GIT_COMMITTER_EMAIL": "test@example.org"}
        return subprocess.check_output(["git", "-C", str(self.root / "repo"), *args], text=True, env=env).strip()

    def commit(self, files):
        repo = self.root / "repo"
        for name, text in files.items():
            (repo / name).parent.mkdir(parents=True, exist_ok=True)
            (repo / name).write_text(text)
        self.git("init", "-q")
        self.git("add", ".")
        self.git("commit", "-q", "-m", "Files")
        return self.git("rev-parse", "HEAD")

    def test_a_local_path_starts_from_the_work_index_folder(self):
        (self.root / "counts.json").write_text("{}")
        location = locate({"path": "counts.json"}, self.root, "count_source")
        self.assertIsInstance(location, LocalPath)
        self.assertEqual(location.read(), b"{}")
        self.assertEqual(locate({"path": str(self.root / "counts.json")}, "/elsewhere", "run").read(), b"{}")

    def test_a_pinned_path_reads_its_commit_from_a_checkout_beside_the_work_index(self):
        revision = self.commit({"out/counts.json": '{"n": 1}'})
        (self.root / "repo/out/counts.json").write_text('{"n": 2}')
        location = locate({"checkout": "repo", "revision": revision, "path": "out/counts.json"}, self.root, "count_source")
        self.assertIsInstance(location, PinnedPath)
        self.assertEqual(json.loads(location.read()), {"n": 1})
        self.assertFalse(location.is_folder())
        self.assertTrue(location.parent().is_folder())
        self.assertEqual(location.parent().inside("counts.json").read(), location.read())

    def test_both_readers_refuse_the_same_bad_locations(self):
        revision = self.commit({"counts.json": '{"n": 1}'})
        cases = {
            "only a revision": ({"revision": revision, "path": "counts.json"}, "needs both checkout and revision"),
            "only a checkout": ({"checkout": "repo", "path": "counts.json"}, "needs both checkout and revision"),
            "a short revision": ({"checkout": "repo", "revision": revision[:12], "path": "counts.json"}, "full commit ID"),
            "a path outside the checkout": ({"checkout": "repo", "revision": revision, "path": "../counts.json"}, "inside the checkout"),
            "no path": ({"checkout": "repo", "revision": revision}, "needs a path"),
            "an unknown user's home": ({"path": "~no-such-loupe-user/counts.json"}, "Can't expand"),
            "a checkout in an unknown user's home": (
                {"checkout": "~no-such-loupe-user/repo", "revision": revision, "path": "counts.json"}, "Can't expand"),
        }
        for case, (spec, reason) in cases.items():
            with self.subTest(case=case):
                with self.assertRaisesRegex(ValueError, reason):
                    locate(spec, self.root, "run")
                item = {"id": "x", "count_source": {**spec, "url": "https://example.org",
                                                    "metrics": [{"stage": "data", "label": "Rows", "field": ["n"]}]}}
                self.assertIn("count_error", resolve_counts([item], self.root)[0])

    def test_a_name_inside_a_folder_cannot_leave_it(self):
        revision = self.commit({"run/run.json": "{}", "secret.json": "{}"})
        pinned = locate({"checkout": "repo", "revision": revision, "path": "run"}, self.root, "run")
        local = locate({"path": "repo/run"}, self.root, "run")
        for folder in (pinned, local):
            with self.subTest(folder=type(folder).__name__):
                self.assertEqual(folder.inside("run.json").read(), b"{}")
                with self.assertRaisesRegex(ValueError, "outside"):
                    folder.inside("../secret.json")


if __name__ == "__main__":
    unittest.main()
