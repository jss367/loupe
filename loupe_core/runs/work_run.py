"""Find and read the run that a work item in the Oversight work index names in its `run` field.

The run is read only from what the user's own work index says, never from a path in a request.
`run` names a location by the rules in work_files.py, as `count_source` does. Its `path` names an
Oversight run file, an experiment folder's run.json, or the experiment folder itself.
"""
import json
import os
import subprocess
from pathlib import Path

from loupe_core.formats.data_formats import parse_json
from loupe_core.paths import ROOT
from loupe_core.runs import work_files

EXAMPLE_INDEX = ROOT / "examples/oversight-work.json"


class RunError(Exception):
    """A message the page can show when a work item's run cannot be found or read."""

    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def work_index_path(environ=os.environ):
    return Path(environ.get("LOUPE_OVERSIGHT_WORK") or Path.home() / ".config/loupe/oversight-work.json").expanduser()


def index_identity(environ=os.environ):
    """The full path of the work index whose IDs this server reads: the configured file, or Loupe's example without one."""
    path = work_index_path(environ)
    return str((path if path.exists() else EXAMPLE_INDEX).resolve())


def read_work_index(environ=os.environ):
    """The work items and the folder their relative paths start from. Without a local index, Loupe's example."""
    path = work_index_path(environ)
    try:
        body = path.read_bytes()
    except FileNotFoundError:
        path = EXAMPLE_INDEX
        body = path.read_bytes()
    except OSError:
        raise RunError("Cannot read the oversight work index", 500) from None
    try:
        items = json.loads(body)
    except ValueError:
        raise RunError("Invalid oversight work index") from None
    if not isinstance(items, list):
        raise RunError("Invalid oversight work index")
    return items, path.parent


class RunFolder:
    """The folder that holds the run file, and the run file's `name` in it."""

    def __init__(self, location):
        if location.is_folder():
            self.folder, self.name = location, "run.json"
        else:
            self.folder, self.name = location.parent(), location.name

    def read(self, name):
        """A file in the run's folder, such as the run file or an experiment folder's resource."""
        try:
            path = self.folder.inside(name)
        except ValueError:
            raise ValueError(f"Missing file inside the run folder: {name}") from None
        return path.read()


def find_item(items, work_id):
    """The work item whose ID is `work_id`, the text from a link. A whole-number ID matches its digits, as the overview
    page reads it."""
    def text(value):
        return str(value) if isinstance(value, int) and not isinstance(value, bool) else value
    return next((i for i in items if isinstance(i, dict) and text(i.get("id")) == work_id), None)


def locate(work_id, environ=os.environ):
    """The work item's run location, with a `read(name)` for files in the run's folder and the run file's `name`."""
    items, base = read_work_index(environ)
    item = find_item(items, work_id)
    if item is None:
        raise RunError("Unknown work item", 404)
    spec = item.get("run")
    if spec is None:
        raise RunError("This work item names no run", 404)
    try:
        return RunFolder(work_files.locate(spec, base, "run"))
    except (OSError, ValueError, TypeError, subprocess.SubprocessError) as error:
        raise RunError(f"Cannot read the run for this work item: {error}") from None


def read_run(work_id, environ=os.environ):
    """The work item's run JSON (an Oversight run, or an experiment folder's run.json) and its location."""
    location = locate(work_id, environ)
    try:
        # A run file that holds NaN or Infinity is refused, as `loupe.py check` and the Oversight page refuse it.
        run = parse_json(location.read(location.name))
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        raise RunError(f"Cannot read the run for this work item: {error}") from None
    from loupe_core.runs.linked_run import FORMAT
    if not isinstance(run, dict) or not (run.get("format") == FORMAT or any(key in run for key in ("batch", "batches", "events"))):
        raise RunError("The run for this work item is not an Oversight run or experiment folder")
    return run, location


def linked_page(work_id, origin, environ=os.environ):
    """The experiment page for a work item whose run is an experiment folder, or None for a plain run file."""
    from loupe_core.runs.linked_run import FORMAT, linked_page as build
    run, location = read_run(work_id, environ)
    if run.get("format") != FORMAT:
        return None
    try:
        return build(run, location.read, origin)
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        raise RunError(f"Cannot read the experiment folder for this work item: {error}") from None
