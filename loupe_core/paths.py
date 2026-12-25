"""Where Loupe's files are: the checkout, and the pages, scripts, and styles the server sends."""
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
