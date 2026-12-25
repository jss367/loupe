"""Select Inspect samples by a release's manifest and ZIP of native logs."""
import shutil
import tempfile
import zipfile
from collections import defaultdict
from pathlib import Path, PurePosixPath

from loupe_core.formats.data_formats import LINE_SUFFIXES, data_suffix
from loupe_core.formats.inspect_logs import inspect_rows


def validate(spec):
    keys = ("file", "archive", "log_column", "uuid_column")
    if not isinstance(spec, dict) or set(spec) != set(keys) or not all(
        isinstance(spec[k], str) and spec[k].strip() for k in keys
    ):
        raise ValueError(f"inspect_manifest needs exactly these text fields: {', '.join(keys)}")
    for key in ("file", "archive"):
        path = PurePosixPath(spec[key])
        if path.is_absolute() or ".." in path.parts:
            raise ValueError(f"inspect_manifest.{key} must be a relative repository path")
    if data_suffix(spec["file"]) not in (*LINE_SUFFIXES, ".parquet") or not spec["archive"].lower().endswith(".zip"):
        raise ValueError("inspect_manifest needs a JSON Lines or Parquet file and a ZIP archive")
    return {k: spec[k] for k in keys}


def source_files(siblings, spec):
    by_name = {s["rfilename"]: s for s in siblings}
    try:
        return [by_name[spec[key]] for key in ("file", "archive")]
    except KeyError as exc:
        raise ValueError(f"Inspect manifest source missing from this revision: {exc.args[0]}") from None


def selected_rows(manifest, archive, spec):
    from loupe_core.formats.dataset_loaders import hf_rows, json_lines

    # Read each requested log once, while keeping the manifest's record order.
    groups: dict[str, dict[str, int]] = defaultdict(dict)
    selected: dict[int, dict] = {}
    with tempfile.TemporaryDirectory() as directory, zipfile.ZipFile(archive) as bundle:
        members: dict[str, list] = defaultdict(list)
        for info in bundle.infolist():
            if info.filename.endswith(".eval"):
                members[info.filename].append(info)
                basename = PurePosixPath(info.filename).name
                if basename != info.filename:
                    members[basename].append(info)
        rows = json_lines(manifest, allow_unfinished=False) if data_suffix(manifest) in LINE_SUFFIXES else hf_rows(manifest)
        for index, row in enumerate(rows):
            where = f"{manifest.name} row {index}"
            if not isinstance(row, dict):
                raise ValueError(f"{where} must be an object")
            name, uuid = (row.get(spec[key]) for key in ("log_column", "uuid_column"))
            if not isinstance(name, str) or not name.strip() or not isinstance(uuid, str) or not uuid.strip():
                raise ValueError(f"{where} needs a log path and sample UUID")
            matches = members.get(name, [])
            if len(matches) != 1:
                raise ValueError(f"{where}: expected one archive member for {name!r}, found {len(matches)}")
            wanted = groups[matches[0].filename]
            if uuid in wanted:
                raise ValueError(f"{where} repeats sample {uuid!r} from {name!r}")
            wanted[uuid] = index

        if not groups:
            raise ValueError(f"{manifest.name} contains no sample references")
        local = Path(directory) / "log.eval"
        for name, wanted in groups.items():
            with bundle.open(name) as source, local.open("wb") as target:
                shutil.copyfileobj(source, target)
            for item in inspect_rows(local):
                uuid = item["inspect"]["sample"].get("uuid")
                if uuid in wanted:
                    index = wanted[uuid]
                    if index in selected:
                        raise ValueError(f"{name} contains more than one sample with UUID {uuid!r}")
                    selected[index] = {**item, "id": uuid}
            for uuid, index in wanted.items():
                if index not in selected:
                    raise ValueError(f"{manifest.name} row {index}: {name} has no sample with UUID {uuid!r}")
    for index in range(len(selected)):
        yield selected.pop(index)
