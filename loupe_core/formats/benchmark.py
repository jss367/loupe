"""Pinned author release for Constitutional Black-Box Monitoring for Scheming."""
import os
from pathlib import Path
from loupe_core.paths import ROOT

SOURCE = "https://huggingface.co/datasets/Syghmon/blackboxmonitorsMATS"
REVISION = "ccb77e37589baaee1f0e16ac9ab89ceac8f6cc8a"
DEFAULT_DATA = Path(os.environ.get("LOUPE_DATA_DIR") or ROOT / "data").expanduser() / "benchmark"
# Select the 1,000-record synthetic subsets rather than the larger unsuffixed files.
DATASETS = {
    "stride": {"title": "STRIDE", "file": "gemini_synthetic_1000.parquet", "source_dataset": "gemini_synthetic"},
    "gloom": {"title": "Gloom", "file": "unified_dataset_1000.parquet", "source_dataset": "unified_dataset"},
    "control-arena": {"title": "ControlArena", "file": "control_arena.parquet", "source_dataset": "control_arena"},
}
CHOICES = ("all", *DATASETS)


def selected_datasets(selection):
    if selection not in CHOICES:
        raise ValueError(f"Unknown benchmark dataset: {selection}")
    return DATASETS.items() if selection == "all" else [(selection, DATASETS[selection])]
