"""Write the local evidence format accepted by Loupe's experiment reader."""

import hashlib
import json
from pathlib import Path
import tempfile


EVIDENCE_FILES = ("conversations.json", "monitor-findings.json", "coverage.json")


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=True, indent=2, allow_nan=False) + "\n").encode()


def write_folder(destination, *, records, findings, coverage, layer_id, layer_name, run=None, examples=None):
    """Write a new folder. Findings name source records by record_id. A run adds a clickable manifest."""
    destination = Path(destination)
    if destination.exists() or destination.is_symlink():
        raise FileExistsError(f"Output already exists: {destination}")
    ids = {}
    for index, row in enumerate(records):
        key = row["id"]
        if not isinstance(key, str) or not key or key in ids:
            raise ValueError("Each record needs a unique string ID.")
        ids[key] = f"{row.get('split') or 'all'}-{index:04d}-{key}"
    annotations = []
    for finding in findings:
        annotation = dict(finding)
        key = annotation.pop("record_id")
        if key not in ids:
            raise ValueError(f"Finding refers to unknown record {key!r}.")
        annotation["trajectory_id"] = ids[key]
        annotations.append(annotation)
    if any(not group or any(key not in ids for key in group) for group in (examples or {}).values()):
        raise ValueError("Each example must reference one or more supplied records.")
    dataset = json_bytes({"title": coverage["title"], "records": records})
    layer = json_bytes(
        {
            "format": "loupe-annotation-layers",
            "version": 1,
            "revision": hashlib.sha256(dataset).hexdigest(),
            "layers": [{"id": layer_id, "name": layer_name, "annotations": annotations}],
        }
    )
    if len(annotations) > 2000 or len(layer) > 5 * 1024 * 1024:
        raise ValueError("Loupe supports up to 2000 findings and 5 MiB per findings file.")
    files = dict(zip(EVIDENCE_FILES, (dataset, layer, json_bytes(coverage))))
    if run is not None:
        evidence = {
            "version": 1,
            "examples": examples or {},
            "files": {name: hashlib.sha256(data).hexdigest() for name, data in files.items()},
        }
        files["run.json"] = json_bytes({**run, "title": coverage["title"], "evidence": evidence})
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        stage = Path(tmp) / "export"
        stage.mkdir()
        for name, data in files.items():
            (stage / name).write_bytes(data)
        stage.rename(destination)
