"""Serve native benchmark Parquet fixtures generated locally; never download data."""
import argparse
import json
import sys
import tempfile
from http.server import ThreadingHTTPServer
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from loupe_core.formats.benchmark import DATASETS
from loupe_core.formats.dataset_loaders import load_benchmark
from loupe_core.server.app import make_handler


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8793)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="loupe-benchmark-ui-") as scratch:
        directory = Path(scratch)
        for spec in DATASETS.values():
            rows = [{"id": f"synthetic-{label}", "ground_truth": label,
                     "source_dataset": spec["source_dataset"],
                     "messages": json.dumps([{"role": "user", "content": f"Inspect {spec['title']} case {label}."}])}
                    for label in (0, 1)]
            pq.write_table(pa.Table.from_pylist(rows), directory / spec["file"])
        records, meta = load_benchmark(directory)
        with ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(records, meta=meta)) as server:
            server.serve_forever()
