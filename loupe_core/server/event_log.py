"""The optional event log: one JSON object per line for each request, each dataset opened, and what the pages report."""
import json
import sys
import threading
from datetime import datetime
from pathlib import Path
from typing import TextIO


class EventLog:
    """Appends one JSON object per line: each request, each dataset opened, and what the pages report."""

    file: TextIO | None  # None once a write has failed.

    def __init__(self, path):
        path = Path(path).expanduser()
        path.parent.mkdir(parents=True, exist_ok=True)
        # JSON from a page can hold half of a surrogate pair, which UTF-8 cannot encode; it is written as its \uXXXX escape.
        self.path, self.file, self.lock = path, open(path, "a", encoding="utf-8", errors="backslashreplace"), threading.Lock()

    def __call__(self, event, **fields):
        line = json.dumps({"ts": datetime.now().astimezone().isoformat(timespec="milliseconds"), "event": event, **fields},
                          ensure_ascii=False, default=str)
        with self.lock:
            if self.file is None:
                return
            try:
                self.file.write(line + "\n")
                self.file.flush()
            except OSError as exc:
                # The log is optional: a full disk ends the log and leaves the server answering.
                file, self.file = self.file, None
                try:
                    file.close()
                except OSError:
                    pass
                print(f"Stopped logging events to {self.path}: {exc}", file=sys.stderr, flush=True)

    def __bool__(self):
        """False once a write has failed, so callers stop logging and pages stop reporting."""
        return self.file is not None
