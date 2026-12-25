"""Lets `python -m unittest` at the repository root find these tests, which import fixtures from one another by plain name."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
