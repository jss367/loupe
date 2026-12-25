"""Drive the Loupe server that is already running. `loupe.py --help` lists the commands. Its code is in loupe_core/tools/cli.py."""
import sys

from loupe_core.tools.cli import main

if __name__ == "__main__":
    sys.exit(main())
