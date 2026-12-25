"""Download the author-hosted STRIDE, Gloom, and ControlArena benchmark files."""
import argparse
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, build_opener

from loupe_core.formats.benchmark import CHOICES, DEFAULT_DATA, REVISION, SOURCE, selected_datasets
from loupe_core.formats.hf import AuthRedirectHandler, hf_token, save


def download(selection, directory, overwrite=False):
    token = hf_token()
    opener = build_opener(AuthRedirectHandler())
    directory.mkdir(parents=True, exist_ok=True)
    for _, spec in selected_datasets(selection):
        target = directory / spec["file"]
        if target.exists() and not overwrite:
            print(f"Already downloaded: {target}", flush=True)
            continue
        request = Request(f"{SOURCE}/resolve/{REVISION}/{spec['file']}")
        if token:
            request.add_header("Authorization", "Bearer " + token)
        print(f"Downloading {spec['title']} to {target}...", flush=True)
        try:
            with opener.open(request, timeout=120) as response:
                save(response, target, spec["file"])
        except HTTPError as exc:
            exc.close()
            if exc.code in (401, 403):
                raise ValueError(
                    f"Hugging Face denied access (HTTP {exc.code}). Request/accept access at {SOURCE}, "
                    "then set HF_TOKEN to a read token from that approved account or sign in with `hf auth login`."
                ) from None
            raise ValueError(f"Download failed for {spec['file']} (HTTP {exc.code})") from None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", choices=CHOICES, default="all")
    parser.add_argument("--data-dir", type=Path, default=DEFAULT_DATA)
    parser.add_argument("--overwrite", action="store_true", help="Download files again even if they exist")
    args = parser.parse_args()
    try:
        download(args.dataset, args.data_dir, args.overwrite)
    except (OSError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")
    print(f"Ready. Run python server.py --benchmark {args.dataset} --data-dir {str(args.data_dir)!r}.")


if __name__ == "__main__":
    main()
