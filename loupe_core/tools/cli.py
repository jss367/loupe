#!/usr/bin/env python3
"""Drive the Loupe server that is already running: add a dataset to its catalog, open one in the
reader, show it in the browser, and check a findings brief against it. `check` and `layers-from-scout` need no server. Needs only the standard library,
so any Python 3.10 or newer runs it."""
import argparse
import base64
import http.client
import json
import os
import re
import sys
import tempfile
import webbrowser
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import quote, urlencode
from urllib.request import ProxyHandler, Request, build_opener
from loupe_core.paths import ROOT, WEB

URL = re.compile(r"[a-z][a-z0-9+.-]*://", re.IGNORECASE)
# A local server is never behind the proxy that the environment names.
OPENER = build_opener(ProxyHandler({}))


class Failure(Exception):
    """What to tell the caller; status is the server's HTTP status, when it answered."""

    def __init__(self, message, status=None):
        super().__init__(message)
        self.status = status


class Server:
    def __init__(self, port):
        self.url = f"http://127.0.0.1:{port}"

    def request(self, path, body=None):
        """The JSON reply to a GET, or to a POST of body. Loading a dataset can take minutes, so nothing times out."""
        # The server accepts a POST only with the headers its own pages send.
        headers = {} if body is None else {"Origin": self.url, "X-Loupe-Open": "1", "Content-Type": "application/json"}
        request = Request(self.url + path, data=None if body is None else json.dumps(body).encode(), headers=headers)
        try:
            with OPENER.open(request) as response:
                return json.load(response)
        except HTTPError as error:
            with error:
                try:
                    message = json.load(error).get("error")
                except (ValueError, AttributeError):
                    message = None
            raise Failure(message or f"The server at {self.url} answered {error.code} for {path}", error.code) from None
        except (ValueError, http.client.HTTPException):
            raise Failure(f"The server at {self.url} is not Loupe") from None
        except OSError:
            raise Failure(f"Loupe is not running at {self.url}. Start it from {ROOT} with `python server.py`, "
                          "or on macOS keep it running with `python service.py install`.") from None

    def meta(self):
        try:
            meta = self.request("/api/meta")
        except Failure as failure:
            if failure.status == 404:
                raise Failure(f"The Loupe server at {self.url} shows a survey or evaluation results, "
                              "which have no datasets to add or open") from None
            raise
        if not isinstance(meta, dict) or "collection_id" not in meta:
            raise Failure(f"The server at {self.url} is not Loupe")
        return meta

    def catalogs(self):
        """Every project's catalog listing."""
        first = self.request("/api/catalog")
        return [first if item["project"] == first["project"] else self.request("/api/catalog?" + urlencode({"project": item["project"]}))
                for item in first["projects"]]


def choose(listings, project):
    """The listing to change: the named project's, or the only one."""
    names = ", ".join(listing["project"] for listing in listings)
    if project is None and len(listings) > 1:
        raise Failure(f"Name the catalog to add to with --project: {names}")
    found = next((listing for listing in listings if project in (None, listing["project"])), None)
    if found is None:
        raise Failure(f"No project named {project!r}; the projects are: {names}")
    if found.get("error"):
        raise Failure(found["error"])
    return found


def last_part(location):
    """The name the catalog page gives a new dataset: the last part of its location."""
    return ([part for part in re.split(r"[/\\]", re.split(r"[?#]", location)[0]) if part] or [location])[-1]


def stated(text, command):
    """The argument without surrounding space. A blank one, as an unset shell variable in quotes gives,
    would otherwise resolve to the current directory and add or open everything under it."""
    if not text.strip():
        raise Failure(f"Give `{command}` a path, a URL, or a name; the one given is blank")
    return text.strip()


def local_path(location):
    """The full path of a location that is a file or directory here, or None for a URL."""
    return None if URL.match(location) else Path(location).expanduser().resolve()


def recorded(path, base):
    """How the catalog records a local path: relative to its directory when inside it, so the catalog file
    can move with the project, and in full otherwise."""
    return path.relative_to(base).as_posix() if path.is_relative_to(base) and path != base else str(path)


def card_path(card):
    """The full path of the dataset card given to `add --card`, which must be a local file."""
    if not card.strip():
        raise Failure("Give --card the path to a dataset card; the one given is blank")
    if URL.match(card.strip()):
        raise Failure(f"--card takes a local file, not {card.strip()}; Loupe does not download cards")
    path = Path(card.strip()).expanduser().resolve()
    if not path.is_file():
        raise Failure(f"No card file is at {path}.")
    return path


def entry_path(entry, listing):
    """Where a catalog entry's local location is on disk; relative locations start at the catalog file."""
    return (Path(listing["path"]).parent / Path(entry["location"]).expanduser()).resolve() if entry["kind"] == "local" else None


def hub_hint(location):
    """A bare owner/name is a path, as in the catalog; say how to name the Hugging Face dataset instead."""
    return f" For a Hugging Face dataset, write hf://datasets/{location}." if re.fullmatch(r"[\w.-]+/[\w.-]+", location) else ""


def counted(number, noun):
    return f"{number:,} {noun}{'' if number == 1 else 's'}"


def describe(meta):
    return "No dataset open" if meta.get("empty") else f"{meta['title']} ({counted(meta['total'], 'record')})"


def status(server, args):
    meta = server.meta()
    print(f"Loupe is running at {server.url}")
    print(f"Open now: {describe(meta)}")


def list_datasets(server, args):
    server.meta()
    listings = server.catalogs()
    for listing in listings:
        if len(listings) > 1:
            print(f"{listing['project']} ({listing['path']})")
        if listing.get("error"):
            print(f"  {listing['error']}")
        for entry in listing["datasets"]:
            examples = (entry.get("stats") or {}).get("examples")
            size = f"\t{counted(examples, 'example')}" if isinstance(examples, int) else ""
            print(f"{'  ' if len(listings) > 1 else ''}{entry['name']}\t{entry['location']}{size}")
    if not any(listing["datasets"] for listing in listings):
        print("The catalog lists no datasets. Add one with: loupe.py add LOCATION")


def catalog_url(server, listing, name, several):
    params = {**({"project": listing["project"]} if several else {}), "dataset": name}
    return f"{server.url}/catalog?{urlencode(params)}"


def add(server, args):
    server.meta()
    listings = server.catalogs()
    several, listing = len(listings) > 1, choose(listings, args.project)
    location = stated(args.location, "add")
    path = local_path(location)
    revision = args.revision
    base = Path(listing["path"]).parent
    card = None if args.card is None else card_path(args.card)
    if path is not None:
        if not path.exists():
            raise Failure(f"No file or directory is at {path}.{hub_hint(location)}")
        location = recorded(path, base)
    elif re.match(r"(?:hf://|https?://(?:www\.)?huggingface\.co/)", location, re.IGNORECASE):
        # Share the catalog's parser without importing its optional YAML dependency.
        from loupe_core.formats.hf import parse_dataset
        try:
            repo, named = parse_dataset(location)
        except ValueError as error:
            raise Failure(str(error)) from error
        location, revision = f"hf://datasets/{repo}", revision or named
    candidates = [entry for entry in listing["datasets"]
                  if (entry["location"] == location or path is not None and entry_path(entry, listing) == path)
                  and (entry.get("split") or None) == args.split]
    same = next((entry for entry in candidates if args.revision is None or revision == entry.get("revision")), None)
    if same is None and candidates and revision and path is None:
        # An explicit Hugging Face or GitHub branch/tag request is stored as a pinned commit.
        # A check that names no dataset reports what the location holds without changing the catalog.
        found = server.request("/api/catalog/check", {"project": listing["project"], "location": location, "revision": revision})
        same = next((entry for entry in candidates if entry.get("revision") == found.get("pinned")), None)
    if same:
        ignored = card is not None and (not same.get("card") or (base / Path(same["card"]).expanduser()).resolve() != card)
        print(f"{args.location} is already in the {listing['project']} catalog as {same['name']}: "
              f"{catalog_url(server, listing, same['name'], several)}"
              + (f"\nIts card was not changed; set card in {listing['path']} to change it." if ignored else ""))
        return
    name = args.name or last_part(location)
    taken = next((entry for entry in listing["datasets"] if entry["name"] == name), None)
    if taken:
        raise Failure(f"The {listing['project']} catalog already names {taken['location']} {name}; choose another name with --name")
    entry = {"name": name, "location": location, "revision": revision, "split": args.split,
             "description": args.description, "parents": args.parent or [],
             **({"card": recorded(card, base)} if card else {})}
    listing = server.request("/api/catalog/save", {"project": listing["project"], "version": listing["version"],
                                                   "original": None, "entry": entry, "pin": True})
    saved = next(item for item in listing["datasets"] if item["name"] == name)
    size = ""
    if not args.no_count and saved["kind"] != "link":
        try:
            listing = server.request("/api/catalog/count", {"project": listing["project"], "name": name})
            stats = next(item for item in listing["datasets"] if item["name"] == name).get("stats") or {}
            size = f" with {counted(stats['examples'], 'example')}" if isinstance(stats.get("examples"), int) else ""
        except Failure as failure:
            size = f", but could not count its examples ({failure})"
    print(f"Added {name} to the {listing['project']} catalog{size}: {catalog_url(server, listing, name, several)}")


def find_record(server, wanted):
    """The Loupe ID of the record named by its Loupe ID or by the ID in its source file."""
    try:
        return server.request("/api/records/" + quote(wanted, safe=""))["id"]
    except Failure as failure:
        if failure.status != 404:
            raise
    matches = [record["id"] for record in server.request("/api/records")["records"] if str(record.get("source_id")) == wanted]
    if len(matches) == 1:
        return matches[0]
    if matches:
        raise Failure(f"{len(matches)} records have the ID {wanted}; name one of: {', '.join(matches[:10])}")
    raise Failure(f"No record has the ID {wanted} in {describe(server.meta())}")


def named_split(meta, wanted):
    """The reader's Named split filter value for HANDLE or HANDLE:PART, checked against the open dataset's card.
    A handle alone keeps every part, and names the part itself when its split has only one."""
    splits = {split["handle"]: split for split in meta.get("named_splits") or []}
    if not splits:
        raise Failure(f"{describe(meta)} has no named splits; its dataset card lists them under derived_splits")
    # Handles have no colon, so the first colon ends the handle and the part may contain colons.
    handle, part = (wanted, None) if ":" not in wanted else wanted.partition(":")[::2]
    if handle not in splits:
        raise Failure(f"{describe(meta)} has no named split {handle}; it has {', '.join(splits)}")
    split = splits[handle]
    if "map" not in split:
        raise Failure(f"The named split {handle} cannot be shown: {split.get('error') or 'its map file was not read'}")
    parts = list(split["map"]["parts"])
    if part is None:
        return f"{handle}:{parts[0]}" if len(parts) == 1 else handle
    if part not in parts:
        raise Failure(f"The named split {handle} has no part {part}; it has {', '.join(parts)}")
    return f"{handle}:{part}"


def open_dataset(server, args):
    meta = server.meta()
    if args.target is None and (args.split or args.revision or args.project):
        raise Failure("--split, --revision, and --project need a dataset to open")
    if args.target is not None:
        target = stated(args.target, "open")
        path = local_path(target)
        if path is None or path.exists():
            # A path or URL opens as it is; a catalog lists only the datasets worth keeping.
            body = {"location": target if path is None else str(path), "revision": args.revision, "split": args.split}
        else:
            holders = [listing for listing in server.catalogs() if args.project in (None, listing["project"])
                       and any(entry["name"] == target for entry in listing["datasets"])]
            if not holders:
                raise Failure(f"No catalog dataset is named {target}, and no file or directory is at {path}."
                              f"{hub_hint(target)} List the catalog with `loupe.py list`.")
            if len(holders) > 1:
                raise Failure(f"Several catalogs list {target}; choose one with --project: "
                              + ", ".join(listing["project"] for listing in holders))
            if args.split or args.revision:
                raise Failure(f"{target} is a catalog dataset, which opens at its own revision and split")
            body = {"project": holders[0]["project"], "name": target}
        server.request("/api/catalog/open", body)
        meta = server.meta()
    url = server.url + "/"
    params = {"q": args.query} if args.query else {}
    if args.named_split:
        params["named"] = named_split(meta, args.named_split)
    if params:
        url += "?" + urlencode(params)
    if args.record:
        url += "#" + quote(find_record(server, args.record), safe="")
    print(f"{'Opened' if args.target is not None else 'Open now'}: {describe(meta)}")
    print(url)
    if not args.no_browser:
        webbrowser.open(url)


def check_brief(server, args):
    """Open a findings brief on the Brief page and report what its check found. Returns 1 when it found a problem."""
    meta = server.meta()
    if meta.get("empty"):
        raise Failure("No dataset is open to check the brief against. Open one with `loupe.py open TARGET`.")
    path = Path(stated(args.file, "brief")).expanduser()
    try:
        text = path.read_bytes().decode("utf-8")
    except (OSError, UnicodeDecodeError) as error:
        raise Failure(f"Cannot read {path}: {error}") from None
    payload: dict[str, object] = {"name": path.name, "text": text}
    if args.bind:
        payload["bind"] = True
    result = server.request("/api/brief", payload)
    if args.bind and not result["problems"] and text != result["bound_text"]:
        destination = path.resolve()
        temporary = None
        try:
            with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", newline="", dir=destination.parent,
                                             prefix=".loupe-brief-", delete=False) as output:
                temporary = Path(output.name)
                output.write(result["bound_text"])
            if destination.read_bytes() != text.encode("utf-8"):
                raise Failure(f"{path} changed during the check. Run the binding command again.")
            temporary.chmod(destination.stat().st_mode & 0o777)
            temporary.replace(destination)
        except OSError as error:
            raise Failure(f"Cannot save the binding in {path}: {error}") from None
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)
    print(f"Checked {path.name} against {describe(meta)}")
    if result.get("provenance") == "verified":
        print("Dataset binding verified.")
    print(f"Citations that resolve: {result['resolved']} of {result['citations']}")
    print(f"Quotations found in the records they cite: {result['found']} of {result['quotations']}")
    for problem in result["problems"]:
        print(f"  line {problem['line']}: {problem['text']}: {problem['message']}")
    url = server.url + "/brief"
    print(url)
    if not args.no_browser:
        webbrowser.open(url)
    return 1 if result["problems"] else 0


def oversight_page(run, server_url, *, linked=None):
    """Embed the Oversight viewer and a single run for offline review."""
    html = (WEB / "oversight.html").read_text().replace(
        '<html lang="en">', f'<html lang="en" data-reader-origin="{server_url}">')
    html = html.replace('href="/oversight/overview"', f'href="{server_url}/oversight/overview"')
    icon = base64.b64encode((WEB / "icons/loupe-192.png").read_bytes()).decode("ascii")
    css = (WEB / "workspace.css").read_text().replace("/icons/loupe-192.png", "data:image/png;base64," + icon)
    html = html.replace('<script src="/theme.js"></script>', '')
    html = html.replace('<link rel="stylesheet" href="/workspace.css">',
                        '<style>' + css + '</style>')
    html = html.replace('<link rel="stylesheet" href="/stage-diagram.css">',
                        '<style>' + (WEB / "stage-diagram.css").read_text() + '</style>')
    html = html.replace('<link rel="stylesheet" href="/replay.css">',
                        '<style>' + (WEB / "replay.css").read_text() + '</style>')
    html = html.replace('<script src="/nav.js"></script>', '')
    # The page's modules are inlined in place of their imports, without their export keywords. A module goes where
    # the script first imports it, and the other imports of it are removed. A module that imports another is inlined
    # before it, so the imports it brings are found.
    script = (WEB / "oversight.mjs").read_text()
    bodies = {module: re.sub(r"^export ", "", (WEB / module).read_text(), flags=re.MULTILINE)
              for module in ("overview-frame.mjs", "overview-flow.mjs", "run-timeline.mjs", "batch-compare.mjs",
                             "batch-pairs.mjs", "run-format.mjs", "stage-diagram.mjs")}
    bodies["prompt-diff.mjs"] = (WEB / "prompt-diff.mjs").read_text().split("export {")[0]
    for module, body in bodies.items():
        imports = re.compile(r"^import \{[^}]*\} from './" + re.escape(module) + r"';$", flags=re.MULTILINE)
        found = imports.search(script)
        if found:
            script = script[:found.start()] + body + imports.sub("", script[found.end():])
    payload = json.dumps(run, ensure_ascii=True, allow_nan=False).replace("<", r"\u003c")
    start = "try { show(JSON.parse($('embedded-run').textContent)); } catch (error) { $('error').textContent = error.message; }"
    embedded = '<script type="application/json" id="embedded-run">' + payload + '</script>'
    html = html.replace('id="open-folder"', 'id="open-folder" hidden').replace('id="example"', 'id="example" hidden')
    if linked is not None:
        linked_data = json.dumps(linked, ensure_ascii=True, allow_nan=False).replace("<", r"\u003c")
        script += "\n" + (WEB / "linked-run.mjs").read_text()
        embedded += '<script type="application/json" id="linked-data">' + linked_data + '</script>'
        start = "resourceLink = createLinkedViewer(JSON.parse($('linked-data').textContent));\n" + start
        html = html.replace("</main>", (WEB / "linked-run.html").read_text() + "</main>")
    return html.replace('<script type="module" src="/oversight.mjs"></script>',
                        embedded + '<script type="module">' + script + "\n" + start + '</script>')


def open_run(server, args):
    """Open a local experiment without replacing the dataset in other reader tabs."""
    from loupe_core.runs.export_gepa import read_run, build_page

    path = Path(args.manifest).expanduser()
    if path.is_dir():
        path = path / "run.json"
    try:
        manifest = json.loads(path.read_bytes())
        from loupe_core.runs.linked_run import FORMAT, local_linked_page
        if isinstance(manifest, dict) and manifest.get("format") == FORMAT:
            title = manifest["name"]
            html = local_linked_page(manifest, path.parent, server.url)
        elif isinstance(manifest, dict) and any(key in manifest for key in ("batch", "batches", "events")):
            title = manifest["name"]
            html = oversight_page(manifest, server.url)
        else:
            run = read_run(path)
            title = run["title"]
            html = build_page([run], title)
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", prefix="loupe-run-",
                                         suffix=".html", delete=False) as output:
            output.write(html)
    except (OSError, KeyError, TypeError, ValueError) as error:
        raise Failure(f"Cannot open run {path}: {error}") from None
    url = Path(output.name).as_uri()
    print(f"Opened {title}\n{url}")
    if not args.no_browser:
        webbrowser.open(url)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int,
                        help="The running server's port (defaults to $LOUPE_PORT, or else 8787)")
    commands = parser.add_subparsers(dest="command", required=True, metavar="COMMAND")

    commands.add_parser("status", help="Say whether Loupe is running and which dataset is open").set_defaults(run=status)
    commands.add_parser("list", help="List the catalog's datasets by name").set_defaults(run=list_datasets)

    adder = commands.add_parser("add", help="Add a dataset to the catalog, pinned to its current version and counted",
                                description="Add a dataset to the catalog, pinned to its current version and counted.")
    adder.add_argument("location", metavar="LOCATION",
                       help="A local file or directory, hf://datasets/owner/name, s3://bucket/key, or a GitHub or other URL")
    adder.add_argument("--name", help="The dataset's name in the catalog (defaults to the location's last part)")
    adder.add_argument("--description")
    adder.add_argument("--split", help="Load only this split")
    adder.add_argument("--revision", help="Pin this branch, tag, or commit instead of the latest version")
    adder.add_argument("--parent", action="append", metavar="NAME", help="A catalog dataset this one derives from; repeat for several")
    adder.add_argument("--card", metavar="PATH", help="A local YAML dataset card whose label definitions the reader shows with the dataset")
    adder.add_argument("--project", help="The catalog to add to, when the server has several")
    adder.add_argument("--no-count", action="store_true", help="Skip counting examples, which loads the whole dataset")
    adder.set_defaults(run=add)

    opener = commands.add_parser("open", aliases=["show"], help="Open a dataset in Trajectories and show it in the browser",
                                 description="Open a dataset in Trajectories and show it in the browser. "
                                             "Without TARGET, show the dataset that is already open.")
    opener.add_argument("target", metavar="TARGET", nargs="?",
                        help="A local file or directory, Hugging Face, GitHub, or S3 location, or a loadable catalog dataset's name; other URLs are link-only")
    opener.add_argument("--record", metavar="ID", help="Show this record, named by its ID in Loupe or in its source file")
    opener.add_argument("--query", metavar="TEXT", help="Search the conversations for this text")
    opener.add_argument("--named-split", metavar="HANDLE[:PART]",
                        help="Show only the records in this named split from the dataset's card, or in one of its parts")
    opener.add_argument("--split", help="Load only this split of a location")
    opener.add_argument("--revision", help="Load this branch, tag, or commit of a location")
    opener.add_argument("--project", help="The catalog that lists TARGET, when several do")
    opener.add_argument("--no-browser", action="store_true", help="Print the address without opening a browser")
    opener.set_defaults(run=open_dataset)

    run = commands.add_parser("open-run", help="Open a linked experiment folder, GEPA run, or Oversight run offline")
    run.add_argument("manifest", help="Run manifest JSON or folder containing run.json")
    run.add_argument("--no-browser", action="store_true", help="Print the offline page address")
    run.set_defaults(run=open_run)

    from loupe_core.tools import check
    checker = commands.add_parser("check", help="Check that files open in Loupe, without a running server",
                                  description="Check that files open in Loupe, without a running server. Recognizes "
                                              "Oversight runs and batches, GEPA runs, experiment folders, annotation "
                                              "layers, and dataset files. Prints one line per file and exits with "
                                              "status 1 when Loupe would refuse one.")
    check.configure(checker)

    from loupe_core.formats import scout_layers
    scout = commands.add_parser("layers-from-scout", help="Convert Inspect Scout scan results into annotation layers, without a running server",
                                description="Convert Inspect Scout scan results into annotation layers for one dataset, without a "
                                            "running server. Each scanner becomes a layer, and each result whose value counts "
                                            "becomes a finding. Prints the transcripts and cited messages that match nothing in the "
                                            "dataset, and exits with status 1 when the scan cannot be converted.")
    scout_layers.configure(scout)

    briefer = commands.add_parser("brief", help="Check a findings brief against the open dataset and show it on the Brief page",
                                  description="Check a findings brief against the open dataset and show it on the Brief page. "
                                              "Prints each citation that does not resolve and each quotation that is not in the "
                                              "records its passage cites, and exits with status 1 when there is one.")
    briefer.add_argument("file", metavar="FILE", help="The brief, a Markdown file")
    briefer.add_argument("--bind", action="store_true", help="Save the dataset revision and fingerprint in the file after a clean check")
    briefer.add_argument("--no-browser", action="store_true", help="Print the address without opening a browser")
    briefer.set_defaults(run=check_brief)

    args = parser.parse_args(argv)
    if args.command == "check":
        return check.run(args)
    if args.command == "layers-from-scout":
        return scout_layers.run(args)
    port = args.port
    if port is None:
        # Read only when --port is absent, so a bad value in the environment never blocks --port or --help.
        try:
            port = int(os.environ.get("LOUPE_PORT") or 8787)
        except ValueError:
            parser.error(f"LOUPE_PORT must be a port number, not {os.environ['LOUPE_PORT']!r}; fix it or pass --port")
    try:
        return args.run(Server(port), args) or 0
    except Failure as failure:
        print(failure, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
