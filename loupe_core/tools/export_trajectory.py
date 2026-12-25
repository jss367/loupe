"""Export one trajectory with Loupe's offline HTML viewer, without starting a server."""
import argparse
import contextlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
from typing import cast

from loupe_core.formats.dataset_loaders import DEFAULT_DATA, load_benchmark, load_conversations, load_hf, load_records
from loupe_core.formats.record_builder import record_payload
from loupe_core.paths import WEB


def select_record(records, ident):
    if ident in records:
        return records[ident]
    matches = [r for r in records.values() if str(r['summary']['source_id']) == ident]
    if len(matches) == 1:
        return matches[0]
    if matches:
        ids = ', '.join(r['summary']['id'] for r in matches)
        raise ValueError(f"Ambiguous source ID {ident!r}; use a full trajectory ID: {ids}")
    raise ValueError(f"Unknown trajectory ID {ident!r}; use --list to see available IDs")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    sources = parser.add_mutually_exclusive_group(required=True)
    sources.add_argument('--conversations', type=Path, nargs='+', metavar='FILE',
                         help='CSV, TSV, JSON, JSONL/NDJSON (also .gz), Parquet, or Inspect .eval datasets')
    sources.add_argument('--hf', metavar='DATASET', help='Hugging Face dataset name or URL')
    sources.add_argument('--benchmark', choices=('all', 'stride', 'gloom', 'control-arena'))
    sources.add_argument('--gloom', action='store_true', help='Local Gloom example release')
    sources.add_argument('--catalog', type=Path, metavar='FILE', help='Read a dataset from a Loupe catalog')
    parser.add_argument('--dataset', help='Dataset entry name (required with --catalog)')
    parser.add_argument('--data-dir', type=Path, help='Data/cache directory (same meaning as server.py)')
    parser.add_argument('--revision', help='Hugging Face revision')
    parser.add_argument('--split', help='Hugging Face split')
    parser.add_argument('--limit', type=int, help='Maximum Hugging Face records to load')
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument('--list', action='store_true', help='Print trajectory summaries as JSON')
    action.add_argument('--id', help='Full trajectory ID or an unambiguous source ID')
    parser.add_argument('-o', '--output', type=Path, help='Destination HTML file (required with --id)')
    parser.add_argument('--title', help='Override the viewer title; original trajectory stays intact')
    notes = parser.add_mutually_exclusive_group()
    notes.add_argument('--notes', help='Optional shared annotation')
    notes.add_argument('--notes-file', type=Path, help='Read a shared annotation from a UTF-8 file')
    parser.add_argument('--verdict', help='Optional shared judgment, separate from the dataset label')
    parser.add_argument('--evidence', type=int, nargs='+', metavar='MESSAGE',
                        help='Mark evidence using 1-based message numbers shown in Loupe')
    parser.add_argument('--force', action='store_true', help='Replace an existing output file')
    from loupe_core.formats.delimited import parse_columns
    parser.add_argument("--columns", type=parse_columns, metavar="JSON", help="CSV/TSV column mapping")
    args = parser.parse_args(argv)
    if args.columns is not None and not (args.conversations or args.hf):
        parser.error("--columns applies to --conversations or --hf")
    columns = {"*": args.columns} if args.columns is not None else None
    if bool(args.catalog) != bool(args.dataset):
        parser.error('--catalog and --dataset must be used together')
    if not args.hf and any(v is not None for v in (args.revision, args.split, args.limit)):
        parser.error('--revision, --split, and --limit apply only to --hf')
    if args.limit is not None and args.limit < 1:
        parser.error('--limit must be at least 1')
    if args.id is not None and args.output is None:
        parser.error('--output is required with --id')
    if args.list and (args.output or args.title is not None or args.notes is not None or
                      args.notes_file or args.verdict is not None or args.evidence or args.force):
        parser.error('Output and annotation options apply only to --id')
    if args.output and args.output.exists() and not args.force:
        parser.error(f'Output already exists: {args.output}; use --force to replace it')
    node = shutil.which('node')
    if not args.list and not node:
        parser.error('HTML export requires Node.js 22 or newer; install Node.js and retry')
    try:
        # Loader diagnostics must not corrupt the machine-readable listing.
        with contextlib.redirect_stdout(sys.stderr):
            if args.conversations:
                records, _ = load_conversations(*args.conversations, columns=columns)
            elif args.hf:
                records, _ = load_hf(args.hf, args.data_dir or DEFAULT_DATA / 'hf',
                                     args.revision, args.split, args.limit, columns=columns)
            elif args.benchmark:
                records, _ = load_benchmark(args.data_dir or DEFAULT_DATA / 'benchmark', args.benchmark)
            elif args.catalog:
                from loupe_core.datasets.catalog import Catalog
                from loupe_core.datasets.opening import open_entry
                catalog = Catalog(args.catalog)
                records, _ = open_entry(catalog.entry(args.dataset), catalog.base, args.data_dir or DEFAULT_DATA)
            else:
                records = load_records(args.data_dir or DEFAULT_DATA)
        if args.list:
            print(json.dumps([r['summary'] for r in records.values()], ensure_ascii=False, indent=2))
            return
        selected = select_record(records, args.id)
        record = record_payload(selected)
        if args.title is not None:
            record['title'] = args.title
        count = len(record['trajectory']['messages'])
        evidence = sorted(set(args.evidence or []))
        if any(n < 1 or n > count for n in evidence):
            raise ValueError(f'Evidence message numbers must be between 1 and {count}')
        notes_text = args.notes_file.read_text(encoding='utf-8') if args.notes_file else args.notes
        reviews = {}
        if notes_text is not None or args.verdict is not None or evidence:
            reviews[record['id']] = {'notes': notes_text or '', 'verdict': args.verdict or '',
                                     'evidence': [n - 1 for n in evidence]}
        result = subprocess.run([cast(str, node), str(WEB / 'render_export.mjs')],  # Checked above: only --list runs without Node.js.
                                input=json.dumps({'records': [record], 'reviews': reviews}),
                                text=True, encoding='utf-8', capture_output=True, check=True)
        with args.output.open('w' if args.force else 'x', encoding='utf-8') as output:
            output.write(result.stdout)
        print(f'Exported {record["id"]} ({count} messages) to {args.output}', file=sys.stderr)
    except subprocess.CalledProcessError as exc:
        parser.error(f'HTML renderer failed: {exc.stderr.strip()}')
    except (OSError, ValueError, KeyError, TypeError, ImportError) as exc:
        parser.error(str(exc))


if __name__ == '__main__':
    main()
