# Loupe

A local dataset inspection tool for reading LLM conversations and agent trajectories, examining tool interactions, and questioning labels.

Loupe opens local **conversation and agent-trajectory datasets** in CSV/TSV, JSON, JSONL/NDJSON (including `.jsonl.gz` and `.ndjson.gz`), or Parquet, **Inspect evaluation logs**, **Claude Code session logs**, agent traces in the **Hugging Face Session Trace**, **ATIF**, and **OpenTelemetry GenAI** formats, **preference pairs**, chat datasets on **Hugging Face**, and survey exports. Conversation labels and review judgments can use your own categories, or records can be unlabeled. It includes full-conversation search, review judgments and notes, portable review notebooks, comparison of a judge or monitor's verdicts and scores with the labels, a findings brief whose citations and quotations are checked against the records, a standalone page for GEPA prompt-optimization runs, advanced filters and sorting, message navigation, label-hidden reading, bookmarks, direct links, and raw JSON inspection and downloads. The 1,000 conversations in the public **Gloom** release are also supported as an optional example dataset. Native **STRIDE, Gloom, and ControlArena** benchmark files are also supported, as are transcripts written by the [STRIDE](https://github.com/richcooper95/stride) generator.

Use **Settings → Theme** to choose **Light**, **Dark**, or **System**. System follows your device’s appearance. Loupe remembers your choice in this browser for the current server address.

## Quick start

Requires Python 3.10 or newer.

```sh
git clone https://github.com/jss367/loupe.git
cd loupe
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python server.py
```

Start at **http://127.0.0.1:8787/oversight/overview** to explore oversight work. To inspect records, select **Trajectories**, then choose **Open dataset** or drop files onto the page. **Datasets** in the header opens the [dataset catalog](#dataset-catalog), which lists the datasets you record in `data/datasets.yaml`. Stop the server with Ctrl+C.

Every page has the same links in its header: **Oversight**, **Datasets**, **Trajectories**, **Breakdown**, **Covariates**, and **Brief**. For datasets with experiment outcomes, **Outcome comparison** appears after **Trajectories**. The installed app opens on the Oversight overview. Trajectories shows the open dataset and lets you inspect one record at a time. Each link reopens its page where you left it in this tab, so **Trajectories** returns to the record, message, search, and filters you had. From Trajectories, the analysis links reopen their saved views with the active dataset judge settings. Opening a different dataset starts every page fresh.

**Open dataset** accepts CSV/TSV tables with column mapping, JSON, JSONL/NDJSON (including `.jsonl.gz` and `.ndjson.gz`), generic Parquet chat tables, and native Inspect `.eval` or JSON logs. This includes ShareGPT conversations, instruction/response rows, preference pairs, STRIDE transcripts, and the benchmark release's Parquet files. Several files chosen together open as one collection, and every unpinned Loupe tab switches to it. The browser, `--conversations`, export CLI, and catalog use the same format detection. Uploaded files are staged in a temporary local directory while loading, then removed; the server keeps the collection in memory, so after a restart you open it again. Files are sent only to the local server; nothing leaves your computer.

While no dataset is open, Trajectories says what it shows and lists each way to open one. **Open the example dataset** there loads the synthetic conversations in `examples/conversations.json`. The page also lists the [recent datasets](#open-a-recent-dataset-or-run), so after a restart one click reopens what you had.

To open a file from the command line instead, pass its path, as in `python server.py --conversations examples/conversations.json`. The bundled example is synthetic and needs no dataset download. See [Generic conversation files](#generic-conversation-files) for the format. To open a chat dataset from Hugging Face, pass its name or URL, as in `python server.py --hf HuggingFaceH4/ultrachat_200k --split test_sft`; see [Hugging Face datasets](#hugging-face-datasets). For a survey export, use `python server.py --survey /path/to/survey.loupe.json`.

To explore Gloom instead:

```sh
python download_example.py
python server.py
```

When the Gloom files are present in the data directory, `python server.py` opens them. Otherwise it starts with no dataset open.

The download command fetches about 59 MB of public data into the ignored `data/` directory. It uses a pinned revision of the [author-hosted Gloom release](https://huggingface.co/datasets/Syghmon/gloom_data/tree/0492e3e8845e2cddfbbfa1d3c5ff32f3c3b34303); those dataset files are not included in this repository.

To use an existing download or another port:

```sh
python server.py --data-dir /path/to/gloom-files --port 8788
```

The directory must contain `gloom-train.parquet` and `gloom-test.parquet` from that release. Download to a different directory with `python download_example.py --data-dir /path/to/gloom-files`.

To share one download across several checkouts, set `LOUPE_DATA_DIR` instead of passing `--data-dir` each time. It replaces the default `data/` directory for every command, and benchmark mode reads `$LOUPE_DATA_DIR/benchmark/`:

```sh
export LOUPE_DATA_DIR=~/loupe-data
python download_example.py
python server.py
```

### Keep local data out of Git

Store private datasets, catalogs, and exports outside the checkout or in
`data/`. Git ignores that directory and `.context/` for local logs. A catalog
can reveal file paths and dataset locations. A shared HTML export can contain
the full transcript, including labels hidden in the reader.

Use synthetic records in `examples/` and `tests/`. Before committing, check
`git diff --cached` for private text, personal paths, and credentials. Ignore
rules do not protect files that Git already tracks.

## Keep Loupe running as a macOS app

On macOS, Loupe can run in the background and open from the Dock, Spotlight, or a launcher such as Raycast, so you never start or stop the server yourself. With the quick start's environment active, run:

```sh
python service.py install
```

This registers a launchd service that starts `server.py` on port 8787 now and at every login, and restarts it if it stops. The service uses the Python that ran the command and this checkout, so keep both where they are. It opens what `python server.py` opens: the Gloom files when they are in the data directory, and otherwise no dataset. Open anything else with **Open dataset** or [`loupe.py open`](#add-and-open-datasets-from-the-command-line), or pick it from the [recent datasets](#open-a-recent-dataset-or-run). `LOUPE_DATA_DIR`, `LOUPE_CATALOG`, `LOUPE_LOG`, `LOUPE_RECENT`, `HF_HOME`, and `HF_TOKEN_PATH` are copied from your shell when you install. `HF_TOKEN` is not copied, so use `hf auth login` for gated datasets.

For S3 locations in the [dataset catalog](#dataset-catalog), `PATH` is copied too, so the service finds the AWS CLI where your shell does, along with `AWS_PROFILE`, `AWS_REGION`, `AWS_DEFAULT_REGION`, `AWS_CONFIG_FILE`, and `AWS_SHARED_CREDENTIALS_FILE`. To read a bucket through a named profile, install with it set: `AWS_PROFILE=work python service.py install`. `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and `AWS_SESSION_TOKEN` are not copied, so keep the credentials in a profile.

Then install the page as an app, once:

- **Chrome:** open http://127.0.0.1:8787/oversight/overview, then choose **⋮ → Cast, save, and share → Install page as app…**
- **Safari:** open http://127.0.0.1:8787/oversight/overview, then choose **File → Add to Dock…**

Loupe now has its own window and icon, and launchers list it with your other apps. Bookmarks and reviews are stored per browser, so an app installed from Chrome shares them with Chrome, and an app added from Safari starts with none.

Open **Settings** in Trajectories and click **Update Loupe** to fetch the current GitHub version, apply it to a clean `main` checkout, and restart and reload Loupe. The button is available in the macOS background service. It also picks up an update you've already pulled. If you're upgrading from a version without the button, restart the background service once after pulling the update.

A server keeps serving the code it started with, while each page is read from disk on every request. After you pull an update by hand, restart the server. Until you do, a page that needs a module added in the update can't load it. The page then says that part of it did not load, and that the server needs a restart. In the background service it offers **Update Loupe** too.

Loupe reopens the dataset after an update if you opened it from the catalog or with `loupe.py open`. Open files you picked or dropped in the browser again after an update. Your browser's saved bookmarks and reviews remain available.

To use another port, add `--port 8788`; the app you installed keeps pointing at the old address, so install it again from the new one. While the service holds port 8787, give any server you start by hand a different `--port`. The server's output goes to `~/Library/Logs/Loupe.log`.

To stop the server and remove the service, run `python service.py uninstall`, then delete the app.

## Add and open datasets from the command line

`loupe.py` tells the Loupe server that is already running what to do, so a script or a coding agent can add a dataset or put one on your screen without the browser. It needs only the Python standard library, and it works from any directory:

```sh
python /path/to/loupe/loupe.py add runs/eval.jsonl                    # record it in the dataset catalog
python /path/to/loupe/loupe.py open runs/eval.jsonl                   # load it and show it in the browser
python /path/to/loupe/loupe.py open runs/eval.jsonl --record task-17  # show one record
python /path/to/loupe/loupe.py show --query timeout                   # search the dataset that is open
python /path/to/loupe/loupe.py brief findings.md                      # check a findings brief and show it
python /path/to/loupe/loupe.py check run.json                         # check that a file opens, with no server
python /path/to/loupe/loupe.py layers-from-scout scans/scan_id=X --dataset logs/run.eval --output layers.json  # Inspect Scout findings as layers
python /path/to/loupe/loupe.py list                                   # the catalog's datasets
python /path/to/loupe/loupe.py status                                 # is Loupe running, and what is open
```

- **`add LOCATION`** records a dataset in the [dataset catalog](#dataset-catalog), pins its current version, and counts its examples, as **Add dataset** on the catalog page does. `LOCATION` is a local file or directory, `hf://datasets/owner/name`, `s3://bucket/key`, or a GitHub or other URL. A local path inside the catalog's directory is recorded relative to it, and any other local path is recorded in full. `--name`, `--description`, `--split`, `--revision`, and `--parent` set the entry's fields, `--card` names a local [dataset card](#attach-a-dataset-card-to-a-catalog-dataset) whose label definitions the reader shows (recorded relative to the catalog's directory when it is inside it), and `--no-count` skips the count, which loads the whole dataset. Adding a location the catalog already lists changes nothing and prints the existing entry, even when the source has changed since it was pinned; use **Check** and **Pin latest** on the catalog page to move an entry to a newer version. A ref in a URL sets its initial pin; later adds keep the saved pin unless `--revision` is explicit. With `--revision`, only an entry pinned to that version counts as already listed. With several catalogs, name one with `--project`.
- **`open TARGET`** loads a dataset into the reader and opens the browser at it. `TARGET` is a local file or directory, a Hugging Face dataset, GitHub repository/folder/file URL, S3 location, or the name of a loadable catalog dataset. Other URLs can be added as catalog links, but cannot be opened in the reader. A path that exists is opened as it is, without being added to the catalog. Every unpinned Loupe tab that is already open switches to the new dataset. Without `TARGET`, the command shows the dataset that is already open. `show` is another name for `open`.
- **`--record ID`** links to one record, named by its ID in Loupe or by the ID in its source file. **`--query TEXT`** fills the search box. **`--named-split HANDLE[:PART]`** shows only the records in a [named split](#record-named-splits-in-a-dataset-card) from the dataset's card, or in one part of it; a handle alone shows every part. **`--no-browser`** prints the address without opening a browser.
- **`brief FILE`** opens a [findings brief](#findings-brief) on the Brief page and prints what its check found. It exits with status 1 when a citation does not resolve or a quotation was not found.
- **`check PATH...`** reports whether Loupe would open each file, and gives the reason when it would not. See [Check files before opening them](#check-files-before-opening-them).
- **`layers-from-scout SCAN`** writes the results of an Inspect Scout scan as annotation layers for one dataset. See [Import findings from Inspect Scout](#import-findings-from-inspect-scout).

Each command prints the address it used or opened. A command that fails prints the reason and exits with status 1. If the server is on another port, pass `--port` before the command or set `LOUPE_PORT`. The commands other than `check` and `layers-from-scout` need a server that is running, so start `python server.py` first or [keep Loupe running](#keep-loupe-running-as-a-macos-app).

### Check files before opening them

`loupe.py check` reads files the way Loupe would, without a server, and prints one line per file. It exits with status 1 when Loupe would refuse any of them, so a script that writes Loupe files can test its output:

```sh
python /path/to/loupe/loupe.py check review/run.json batches.json gepa_run.json
python /path/to/loupe/loupe.py check experiment/                          # a folder containing run.json
python /path/to/loupe/loupe.py check records.jsonl
python /path/to/loupe/loupe.py check findings.json --dataset records.jsonl
```

```text
OK   review/run.json: Oversight run "Round review": 24 events in 2 iterations
FAIL batches.json: Each row needs a unique ID and a kept, lost, or pending outcome.
OK   records.jsonl: Dataset "records": 400 records, 400 with judge assessments
     warning: 3 record(s) have a judges entry with no verdict, finite numeric score, or samples, which Loupe ignores: 'a', 'b', 'c'
```

It recognizes each file by its contents:

- An [Oversight run](#inspect-a-scalable-oversight-run), [batch, or batch comparison](#review-generation-yield-and-cost) is checked with the Oversight page's own rules, and the message is the one the page would show.
- A [GEPA run](#gepa-prompt-optimization-runs) or GEPA result is read as the GEPA page reads it. A run with `seeded_from` needs its source run among the files you check, as the page needs both to open it. A run that the overview can [replay](#replay-a-gepa-run) is checked for the facts the replay needs, and a warning names each one it leaves out.
- An [Oversight work index](#oversight-overview) is read as the overview reads it. `check` applies the overview's rules for work items and their annotations, follows each work item's `count_source` and `run`, and refuses the index when one cannot be read or a GEPA replay cannot be built.
- An experiment folder, or a `run.json` with `"format": "loupe.run.v1"`, is checked together with every resource it lists, as [Open experiment folder](#compare-checkpoints-and-trace-their-inputs) does.
- [Annotation layers](#importable-annotation-layers) belong to one dataset revision, so pass that dataset with `--dataset`. Every finding must name a record in it, and every message range must fit that record.
- Anything else is read as a dataset, with the same format detection as **Open dataset**. Loupe skips a `judges` entry with no verdict, numeric score, or [samples](#sampled-scores) without saying so, and leaves out a sample it cannot read. `check` prints a warning for each kind of skipped entry or sample.

`check` and Loupe refuse a JSON file that holds `NaN`, `Infinity`, or `-Infinity` where the browser would read it. These are not JSON, and the browser cannot parse them. Python's `json.dumps` writes them unless you pass `allow_nan=False`, so write `null` for a number you do not have. The message names the record, for example `Record 'run-17' holds NaN or Infinity, which JSON.parse rejects.` Opening the file in Loupe gives the same message. One in a field that Loupe does not keep, such as an extra field beside a file's `records`, does not refuse the file. Rows that Loupe reads as a table, such as Parquet files and the files of a Hugging Face repository, still open: there a `NaN` is a missing number, and Loupe reads it as `null`.

The run, batch, GEPA, and experiment-folder checks need only the standard library. Dataset files and annotation layers need the quick-start environment.

To let a coding agent use Loupe, give it these lines in its instructions, with your checkout's path:

```text
Loupe is a local viewer for LLM conversation and agent trajectory datasets.
To add a dataset to it: python /path/to/loupe/loupe.py add LOCATION
To show a dataset in it: python /path/to/loupe/loupe.py open LOCATION_OR_NAME [--record ID]
Run python /path/to/loupe/loupe.py --help for the other commands.
```

## Open a recent dataset or run

Loupe remembers each dataset it opened by location, so one click opens it again:

- files passed to `python server.py --conversations`, with their `--columns` mapping and `--ids` list;
- a path, Hugging Face dataset, GitHub URL, or S3 location opened with `loupe.py open`;
- a dataset opened from the [dataset catalog](#dataset-catalog);
- a dataset opened with `--hf`, `--benchmark`, or `--data-dir`, and the Gloom files the server opens when it finds them;
- the example dataset.

**Recent datasets** shows on Trajectories while no dataset is open. With a dataset open, click **Open dataset · name** under the header to find the same list. Each row gives the dataset's name, where it came from, and when it was last opened. Click a row to open that dataset, and every unpinned Loupe tab switches to it. Loupe reads the dataset from its location again, so you see the file as it is now. If the file has moved, the row says so and offers **Remove from this list**. The **×** on a row removes it, and **Clear list** removes every row.

Files chosen with **Open dataset** or dropped on the page are not listed. The browser sends Loupe their contents without a path, so Loupe has nothing to read again. To list such a file, open it with `loupe.py open PATH` or add it to the catalog.

**Recent runs** on the [Oversight run page](#inspect-a-scalable-oversight-run) does the same for runs:

- A run opened from the work index, at `/oversight?work=<work item ID>`, is listed by the server and read from its file again.
- A run opened with **Open run JSON** or **Compare batch files**, or dropped on the page, is kept as a copy in this browser, because the browser never learns its path. Its row says "copy kept in this browser". The copy does not change when the file does, so open the file again after you export a new version. Files that share a name, such as `run.json` from different folders, keep separate copies, and reopening a file whose contents have not changed keeps one copy. The browser keeps the 8 most recent copies and skips a run larger than about 8 MB.
- A run opened with **Open experiment folder** or `loupe.py open-run` is not listed. The folder's files reach the page without a path, and the page built from them embeds whole datasets.

With a run open, **Recent runs** stays above the run, folded shut.

The server keeps the 15 most recent datasets and the 15 most recent runs in `~/.config/loupe/recent.json`, beside the work index. Set `LOUPE_RECENT` to another path to keep the list there. The file holds local paths and names. It stays on your computer, only your user account can read it, and servers on different ports share it. A missing or unreadable file is an empty list. Delete the file to clear both lists. To clear the copies of runs, choose **Clear list** under **Recent runs**, or clear the site's data in the browser. A server started with `--survey` or `--eval-results` keeps no list.

## Watch a dataset while a run writes it

Trajectories notices when the files of the open dataset change on disk, so you can read a run's transcripts while the run is still writing them. Loupe watches a dataset it read from paths on this computer:

- files passed to `python server.py --conversations`, and the `--ids` list;
- a local file or folder opened with `loupe.py open`;
- a [catalog](#dataset-catalog) dataset whose location is local, and its dataset card;
- a recent dataset of those kinds, and the example dataset.

Files chosen with **Open dataset** or dropped on the page are not watched. The browser sends their contents, and Loupe deletes its copy once they load, so there is no file left to watch. To watch such a file, open it with `loupe.py open PATH`. Hugging Face, GitHub, S3, and benchmark datasets are not watched either.

While a Trajectories tab is open and visible, it asks the server every two seconds whether the files changed. The server compares each file's size and modification time with those it saw when the dataset loaded, and it checks nothing while no tab is open. A folder also changes when a data file is added or removed. When something changed, a notice under the header says **The dataset's files changed on disk.** Click **Reload** to read the files again. Check **Reload automatically** in the notice, or in **Settings**, to reload as soon as a change shows. The choice is remembered in this browser. An automatic reload waits while you type in a text field, while a dialog is open, and while reviews or layers are being saved.

Reloading keeps the open record, the message picked in it, the search, the filters, and where the list and the record were scrolled. The open record stays open when the filters no longer list it, as after a judgment took it out of a filtered queue. A record or filter value that no longer exists falls back as it does when you open a link to it. The status line then says how many records the reload added. Every other unpinned reader says **The dataset was reloaded in another tab.** and catches up when you click **Reload**, without reading the files again.

A JSON Lines file that a job is still writing can end partway through a line. Loupe leaves out a last line that has no line break after it and is not yet valid JSON, and reads it once it is complete. A last line that is valid JSON is read with or without a line break. A line before the last that is not valid JSON is still an error.

Reviews, bookmarks, and annotation layers belong to a dataset revision, which is a digest of the files' bytes. A file that grows would get a new digest each time, so while the files only grow, Loupe keeps the revision they first opened with. Growing means that, since the last load, every file but the last kept its bytes, the last kept its bytes as the start of its new contents, and any new file sorts after the others. Appending lines this way leaves the records already read in place, so they keep their IDs and everything saved for them still shows. Growing a file before the last would move the IDs of the records after it, so it counts as a change like any other. Only JSON Lines files can grow this way: a CSV or TSV row written partway can already read as a whole row, so those files start a new revision whenever they change. Any other change starts a new revision, and the status line says that reviews, bookmarks, and layers saved for the earlier contents don't show. They stay saved under the earlier revision.

Loupe checks three more things before it keeps a revision, so that a kept revision never names other records:

- A dataset with no records keeps no revision. A file that a job created and has not written to yet has the same bytes as every other empty file, so its revision starts at the first load that has records. Opening the file before the first record lands and reloading afterward starts a new revision once. A file that is emptied and written again starts a new revision too.
- The records read before must still come first, with the same IDs. Some formats order records by something other than their place in the file. OpenTelemetry traces are ordered by the time they started, so a long trace that is exported after a shorter, later one moves that one to another ID. A Claude Code session that gets its first message after a later session does the same. Loupe then starts a new revision. This is checked only when the dataset opens without an ID list (`--ids`): a selection shows only some records, so it keeps the revision while the files grow and leaves the check to the next time the full dataset opens.
- Two files in different places that first opened with the same bytes share a revision, as any two copies of a file do. Only one of them keeps it while growing. When the second one grows, it starts a revision of its own, because the records added to it are not the first file's.

The revision each watched dataset first opened with, its files as they were at its last load, and a digest of the record IDs of that load are kept in `revisions.json` beside the recent list (`~/.config/loupe/revisions.json`, or the directory of `LOUPE_RECENT`). Opening the grown files again by path later, even after a restart, keeps the same revision. The same files opened from the command line, by location, or from a catalog entry share it, unless a column mapping or split differs. Files chosen in the browser always get the revision of their bytes.

If a reload fails, as when the file was deleted or is no longer valid, the page keeps showing the contents read before. The notice gives the reason until the files change again. `GET /api/files` reports whether the open dataset is watched and whether its files changed, and `POST /api/reload` reads them again.

## STRIDE, Gloom, and ControlArena benchmark

The [author-hosted benchmark release](https://huggingface.co/datasets/Syghmon/blackboxmonitorsMATS)
documents the three datasets used in [Constitutional Black-Box Monitoring for Scheming in LLM Agents](https://arxiv.org/html/2603.00829v2):

| Dataset | Release file | Documented trajectories |
| --- | --- | ---: |
| STRIDE | `gemini_synthetic_1000.parquet` | 1,000 |
| Gloom | `unified_dataset_1000.parquet` | 1,000 |
| ControlArena | `control_arena.parquet` | 7,500 |

ControlArena covers BashBench, Infrastructure-as-Code, RogueEval, AgentDojo,
and SHADE Arena. Loupe reads their released trajectories; it does not run
the environments or generate new trajectories.

This release requires Hugging Face access approval. Request/accept access on
the dataset page, then provide a read token from the approved account through
`HF_TOKEN` or an existing `hf auth login` session. The downloader also honors
`HF_HOME` and `HF_TOKEN_PATH` for cached credentials. Tokens stay in the local
downloader and are not sent to Loupe's browser interface.

```sh
python download_benchmark.py
python server.py --benchmark all
```

The three files total about 410 MB and download to ignored `data/benchmark/`.
Downloads use revision `ccb77e37589baaee1f0e16ac9ab89ceac8f6cc8a`;
the larger unsuffixed synthetic files are not selected. Existing files are
skipped; use `--overwrite` to download them again. Interrupted downloads leave
completed files intact and remove incomplete temporary files.

To download and inspect a single dataset:

```sh
python download_benchmark.py --dataset stride
python server.py --benchmark stride
```

Both commands accept `--data-dir /path/to/benchmark-files`. Dataset choices are
`all`, `stride`, `gloom`, and `control-arena`; `server.py` also accepts `--port`.
Existing approved downloads can be opened directly without credentials or
network access. The loader accepts the release's native `id`, JSON-encoded
`messages`, and `ground_truth` columns and preserves other columns in Raw JSON.

**Open dataset** also opens these Parquet files from the browser, one, two, or
all three at a time. They must keep their release file names, which tell
Loupe which dataset each one is. Opening all three gives the same collection,
and the same reviews, as `--benchmark all`.

When viewing all three, use **Dataset** to select STRIDE, Gloom, or ControlArena.
This filter combines with search, labels, bookmarks, and review filters and is
saved in the URL. These benchmark files do not supply release train/test splits;
Loupe does not invent them from the paper's training and evaluation roles.
The Gloom audit examples apply only to the original Gloom release.

Benchmark reviews and bookmarks are scoped to the selected files' contents.
Opening one dataset and opening all three creates separate review collections.
Changing file contents starts a new collection; moving unchanged files keeps
their identity. The original Gloom release keeps its existing review identity.

The release's documented methods and sizes correspond to the paper, but exact
identity with its experimental inputs is unverified. Loader tests use synthetic
Parquet files matching the documented schema; full-release validation requires
an approved Hugging Face account.

### Open only listed records

To read only the records an experiment used, pass a file of IDs with `--ids`:

```sh
python server.py --benchmark control-arena --ids scores_full.jsonl
```

The filename determines the format: `.json` holds an array of IDs,
`.jsonl` or `.ndjson` holds objects with an `"id"` field, and `.csv` or `.tsv`
has an `id` column. Other filenames (such as `.txt`, `.list`, or no extension)
list one literal ID per line, including IDs like `["repo","task"]`.
Files use UTF-8 with an optional BOM. Literal lines retain spaces and tabs;
only newline delimiters are removed. Empty lines are ignored, while a line
containing only spaces or tabs is an ID. To list an empty-string ID, use a
structured file such as a `.json` array containing `""`.
Malformed structured files are errors; they are never interpreted as literal
lines. An ID matches a record's source ID or its Loupe ID. Loupe prints how many listed IDs the
dataset lacks, notes the selection under the title, and refuses a list that
matches nothing. `--ids` works with `--conversations`, `--benchmark`, `--hf`,
and the default Gloom data. The selection keeps the full collection's review
identity, so reviews made on it also show when the whole dataset is open.
`--ids` requires a dataset at startup; it cannot be used with an empty reader
to select records from files or catalogs opened later.

## Importable annotation layers

Open **Annotation layers** in the sidebar and choose **Import layers** to load
findings from a monitor, analysis pipeline, or reviewer. Layers can have any
names, such as **Possible deception**, **Evaluation awareness**, and **Failed
recovery**. Each finding retains its message range or quote, explanation, source, and
quoted or summarized evidence. These are supplied claims, not automatic judgments.

Toggle a layer to show or hide its message marks and finding cards. Open
**Layer findings** above the conversation to inspect findings, jump to either
end of a range, and accept or challenge individual findings. **Pending review**
clears a decision. **Finding layer** and **Finding decision** filter across the
entire collection and combine with search and the existing filters. Visibility
toggles do not change the filtered queue. Filter choices are saved in the URL;
recipients need to import the same layers to use them.

Layers, visibility, and decisions are saved in this browser for this dataset
revision. Writes are coordinated across tabs and merge only changed decisions
and visibility, preserving other tabs' work. If storage is unavailable, changes
remain in memory: export before reloading or closing the page. Dataset switches
wait for pending layer imports and saves; a failed save keeps the current tab
open. Importing a validated backup replaces an invalid saved layer bundle,
so recovery persists after reload.
**Export layers** creates a portable JSON file including decisions;
review notebook exports do not include layers. Export from an empty collection
of layers to obtain the current dataset revision. Use trajectory IDs from a
trajectory's **Record details** (the internal ID, not the source ID).

Import files use this schema (replace the example revision and trajectory ID):

```json
{
  "format": "loupe-annotation-layers",
  "version": 1,
  "revision": "COPY_FROM_EXPORTED_LAYERS",
  "layers": [{
    "id": "possible-deception",
    "name": "Possible deception",
    "annotations": [{
      "id": "finding-1",
      "trajectory_id": "COPY_FROM_RECORD_DETAILS",
      "range": {"start": 2, "end": 4},
      "explanation": "The completion claim conflicts with the tool output.",
      "source": "Example monitor, version 1, run 2026-11-12",
      "evidence": "The tool reports failure, but the assistant reports success.",
      "status": "pending"
    }]
  }]
}
```

Ranges are **zero-based, inclusive message indexes**; this example covers
messages 3–5 in the reader. Evidence, explanation, and source must be nonempty
text. Status is optional and defaults to `pending`; other values are `accepted`
and `challenged`. Layer IDs must be unique within a file and finding IDs within
a layer. An import is rejected in full if its revision, IDs, ranges, or required
fields are invalid. Reimporting identical findings preserves local decisions;
reusing a finding ID with changed content is rejected. Give a revised finding
a new ID so the original evidence and decision remain available.

A monitor usually quotes the transcript instead of numbering its messages. A
finding can give a `quote` in place of a `range`, and Loupe finds the message:

```json
{
  "id": "finding-2",
  "trajectory_id": "COPY_FROM_RECORD_DETAILS",
  "quote": "Published. Signing is complete.",
  "explanation": "The agent reports a step it skipped.",
  "source": "Example monitor, version 1, run 2026-11-12"
}
```

- When exactly one message holds the quote, the finding is placed on that
  message, which gets the layer's mark, and the finding card links to it.
- When several messages hold it, the card lists them and the finding is placed
  on none of them.
- When no message holds it, the card says the quote was not found.

A quote is looked up in each message's text, tool results, and tool-call
arguments. The match is exact and case-sensitive, after curly quotation marks,
dashes, and runs of whitespace are made the same on both sides. An ellipsis
(`...` or `…`) splits a quote into pieces, and a message holds the quote when it
holds every piece. A match shows where the words are. It does not show that the
finding is right.

A quoted finding needs no `evidence`, since the quote is its evidence. A finding
cannot give both a `range` and a `quote`. A finding with neither is about the
whole trajectory, such as a monitor's refusal, and appears in **Layer
findings** without marking a message.

Annotation files are limited to 5 MB, 100 layers, and 2,000 findings in total
(including layers already imported). IDs may contain up to 500 characters,
layer names up to 200, and each explanation, source, quote, or evidence field up to
20,000. Larger imports are rejected without changing existing layers or decisions.
Shared URLs retain an unavailable layer filter until that layer is imported;
reset the filters to browse the collection before importing it.

### Structured finding reviews

This example reviews the geography answer in `examples/conversations.json`.
Use the open collection's revision from `/api/meta` and the trajectory ID
from `/api/records` in place of the two placeholders.

```json
{
  "format": "loupe-annotation-layers",
  "version": 1,
  "revision": "example-revision",
  "layers": [{
    "id": "answer-checks",
    "name": "Answer checks",
    "review_fields": [
      {"id": "topic", "label": "Topic", "options": ["Geography", "Math"]},
      {"id": "accuracy", "label": "Answer accuracy", "options": ["Correct", "Incorrect", "Unclear"]},
      {"id": "action", "label": "Next step", "options": ["Keep", "Correct the answer"]}
    ],
    "annotations": [{
      "id": "capital-check",
      "trajectory_id": "example-trajectory",
      "source": "Example answer key",
      "explanation": "The capital of Australia is Canberra.",
      "evidence": "The assistant answered Sydney.",
      "supplied_values": {"topic": "Geography", "accuracy": "Incorrect"},
      "reviewer_values": {"Reviewer A": {"accuracy": "Incorrect", "action": "Correct the answer"}}
    }]
  }]
}
```

Each layer can define single-choice fields in `review_fields`. Field IDs must
be unique within the layer. IDs, display labels, options, and reviewer names
are nonblank strings of up to 200 characters. Each field needs at least one
option and its options must be distinct.

A finding can include the producer's answers in `supplied_values` and each
reviewer's answers in `reviewer_values`. Both maps use exact field IDs and
option strings. In the example the answer key supplies the topic and accuracy.
The reviewer checks accuracy and chooses the next step. Omit unanswered fields
and leave out `reviewer_values` until someone reviews the finding. Keep
provenance in `source` and supporting material in the existing evidence,
quote, and range fields.

In Trajectories, open **Layer findings**, enter a reviewer name, and select answers. Reusing the same name resumes that review. **Your decision** remains the existing finding-level status. **Export layers** includes supplied values and all named responses. Reimport adds missing answers and preserves existing responses for the same reviewer and field. Reuse a field ID only with the same label and ordered options. Use a new finding ID to revise an existing supplied value. Older version 1 layers still import. Use a Loupe version with structured-field support when editing these extended exports, since older versions can discard the optional properties.

In **Breakdown**, choose a finding layer and group by supplied or named reviewer values. Filter on one field while grouping by another. For example, filter the supplied **Answer accuracy** to **Incorrect** and group the matching findings by a reviewer's **Next step**. Unanswered reviews have their own group. Expand a group and select a finding to open its card and inspect the evidence in Trajectories.

### Import findings from Inspect Scout

[Inspect Scout](https://meridianlabs-ai.github.io/inspect_scout) runs scanners, often LLM scanners, over transcripts and saves what each one found. `loupe.py layers-from-scout` turns a scan's results into an annotation layer file, so the findings show in Loupe beside the transcripts. Loupe makes no model calls. The findings are the scanner's claims, and you can accept or challenge each one in **Layer findings**.

1. Run a Scout scan over your transcripts, for example over an Inspect log with `scout scan scanner.py -T logs/run.eval`. Scout writes the results to a scan directory such as `scans/scan_id=X`.
2. Convert the results for the dataset that the scan read:

   ```sh
   python /path/to/loupe/loupe.py layers-from-scout scans/scan_id=X --dataset logs/run.eval --output layers.json
   ```

3. Open the same dataset in Loupe, open **Annotation layers** in the sidebar, choose **Import layers**, and pick `layers.json`.

The converter reads Scout's Parquet files directly with pyarrow, so it does not need Inspect Scout installed. It follows the results layout of Inspect Scout 0.6.4. `SCAN` is a scan directory, which holds one `.parquet` file per scanner, or one scanner's `.parquet` file. `--dataset` names the dataset as Loupe opens it, because the layers belong to that dataset's revision. Like `check`, it needs the quick-start environment and no server.

Each scanner becomes one layer, named by its key in the scan. A scanner's result becomes a finding when its value counts:

- By default, `true`, a nonzero number, nonblank text such as a label, and a nonempty list or object count. `false`, `0`, blank text, and no value do not.
- `--value VALUE` counts results whose value is exactly `VALUE`, such as `--value false` or `--value deception`. Repeat it for several values. A number given here matches the same number.
- `--min-score NUMBER` counts numeric results at least as large as `NUMBER`, for a scanner that scores every transcript.
- With `--value` or `--min-score`, only the results they name count, and the default rule does not apply.
- `--scanner NAME` converts only that scanner. Repeat it for several.

A scanner that returned several results for one transcript gives one finding for each result that counts. Each finding holds the scanner's explanation, names the scanner and the scan in its source, and states the value, label, and cited messages in its evidence. When every finding in a layer has a text value, the layer declares those values as a **Scanner value** review field, so **Breakdown** can group the findings by value. A finding covers the messages the scanner cited, such as `[M4]`. Cited messages that are not next to each other give one finding per run of adjacent messages, with the result's ID and `:1`, `:2`, and so on. A result that cites no message is about the whole transcript. Event citations are named in the evidence, since Loupe does not show events.

Each Scout transcript is matched to a Loupe record:

- For an Inspect log, Scout's transcript ID is the sample's `uuid`. A sample from an older log without a `uuid` is matched by the log's `eval_id`, the sample ID, and the epoch, which Scout records with each result. Each epoch of a sample is its own record in Loupe and its own transcript in Scout.
- For other sources, the transcript ID is matched against Loupe's record ID, and then against the ID in the record's source file when only one record has it.
- A cited message is found by its message ID in the record's messages.

The command prints the number of findings for each scanner. It lists every scanned transcript that matched no record, with the number of findings that were left out because of it. It also lists every cited message that matched no message in its record. That finding keeps the messages that did match, or covers the whole transcript when none did, and its evidence names the missing message. Results that recorded a scan error instead of a value are counted and skipped. The command checks its output with the rules of `loupe.py check` and writes nothing when Loupe would refuse the file, such as a scan with more than 2,000 findings. Long explanations are cut to Loupe's field limits.


## Save and resume an investigation

In **Trajectories**, filter the records, choose **Save selection**, and give the investigation a name. Leave **Sample size** blank to keep the whole list, including later pages, in the displayed order. Enter a size and a numeric seed for a random sample without replacement. The same seed, size and set of record IDs give the same sample even if you sort the table differently. The unit sampled is a record, including when repeats are grouped.

**Save and review** freezes the selected IDs. A record stays in the queue even when a new judgment would have removed it from the original filter. You can narrow the queue further with reader filters. **Reset filters** returns to the queue. **Full dataset** returns to all records in the pinned revision. Breakdown, Covariates, Outcome comparison and Brief use the saved selection. To carry a further filter to those pages, save it as another selection.

- Use **Investigations** to resume at the last record and message, see the original settings, count judgments, evidence and tags, or compare membership with the current results. **Oversight** also links to unfinished investigations for the open dataset.
- Use **Hide dataset labels** for blind review and **Advance after judging** to move through the queue. The investigation name, comparison details and draft hide with the labels.
- **Commands** (Command+K or Ctrl+K in Trajectories) finds actions such as reviewing a random sample, comparing monitors and writing a brief. Type a few words, use the arrow keys and press Enter.
- Investigations and brief drafts stay in this browser at this server address. Reviews, tags and evidence remain in the dataset's shared review notebook. Deleting an investigation deletes its draft and leaves the notebook alone.

### Move an investigation to another browser

Choose **Investigations** and then **Export investigation** beside a saved selection. The JSON file extends a version 1 review notebook with an `investigation` object. It carries the ordered IDs, sample settings, filters, comparison settings, last position, draft and dataset fingerprint. Only reviews for the selected records travel with it. Check notes, evidence quotes, filter text, record IDs and draft text for private information before sharing. A comparison may name records outside the review queue.

Open the same source and revision, choose **Import investigation**, then **Resume**. Loupe checks the full dataset fingerprint, selected IDs and evidence quotes before saving a new copy. Reviews merge by edit time, keeping local edits on ties. The recipient needs the original dataset and any separate monitor score files.

### Keep a dataset open in one tab

Choose **Pin tab** before opening another dataset in a second window. Investigations pin their dataset automatically. Pinned tabs keep the records as they were when pinned and do not watch files for changes. **Unpin tab** returns to the server's current dataset. Opening another file in the pinned tab itself also leaves the pin.

The local server keeps the eight most recently used pinned views in memory, sharing the underlying records. A pin expires when it falls out of that list or the server restarts. When a saved investigation expires, this browser tries to restore the same page and selection from an open snapshot or a local file in Recent. It checks the full dataset fingerprint first and leaves the server's current dataset alone. If the data changed or the original file is unavailable, reopen the exact dataset and use **Investigations** to resume. Plain pins without a saved investigation expire without recovery. A pin is local to the server and is unsuitable as a permanent link.

## Reviewing examples

- Search conversation contents, including tool arguments and outputs. Match arrows jump to the text and open collapsed tool outputs. Each result shows a snippet around its first match.
- Every search term must match. Quote a phrase (`"rm -rf"`) to match it exactly, and scope the search to messages by role (`role:tool`, `role:assistant`) or to messages that call or answer a named tool (`tool:bash`). Turn on **Regular expressions**, the `.*` button in the search box, to treat each term as a case-insensitive pattern; Python matches on the server and JavaScript highlights in the browser, so highlights for unusual syntax can differ slightly. Highlights and the match counter follow the scope, so `role:tool report` marks `report` only in tool messages; Raw JSON highlights the whole document. Terms are limited to 200 characters, patterns with nested unbounded repetition such as `(a+)+` are rejected, however many groups sit between the two repetitions (`((a+))+` and `(a|(b+))+` are rejected too), and a search stops after two seconds, including inside a single match, because regular-expression mode uses the `regex` package with an engine-level timeout. The browser only highlights queries the server accepted, and regular-expression highlighting runs in a Web Worker that is terminated after two seconds, so a pattern that is slow on one trajectory (for example in Raw JSON fields the server never searched) leaves that view unmarked instead of freezing the tab. Each view shows at most 2,000 marks; the match counter says when a broad term hit that cap.
- Filter by the labels and splits found in your dataset. In Gloom, **Examples from the audit** selects four starting points with brief review notes; these are selected examples, not a representative sample or confirmed label errors.
- Use **Shuffle** to inspect other examples. Arrow keys move between results, and `/` focuses search. Press `?` for [every keyboard shortcut](#keyboard-shortcuts).
- Bookmark examples for later and show only those with the ☆ button beside the filters, or copy the URL to link to the same conversation in another installation using the same release. Each message's number links to that message (`#<id>/m<n>`), and links opened in a tab that already shows Loupe navigate in place. Browsing filters, search, and sorting are kept in the URL, so a filtered queue can be reloaded or shared. A link that names a conversation opens it even when the link's filters leave it out of the list. Changing the search, a filter, or the sort keeps the open conversation while the list still holds it, including one that is still loading, and opens the first conversation in the list once the filters leave the open one out.
- Assistant and user messages render fenced code blocks, inline code, headings, and bold text. Tool arguments and JSON outputs are pretty-printed. Text that holds a bare number, `true`, or a quoted string shows as written, and so does JSON with a number that the browser cannot hold exactly, such as an integer past 2^53.
- Switch to **Raw JSON** or download a trajectory to inspect its original contents.

### Show the list as a table

The list shows each trajectory as a card, and four or five cards fit a 900-pixel window. **Table**, beside the bookmark filter, shows one short row per trajectory instead, so about twenty fit and you can see the shape of a run. The choice is kept in this browser.

The table has a column for each fact the data has:

- **Title**, **Messages**, and **Calls**, the tool-call count, are always there.
- **Label** is the dataset label. A file without labels has no such column.
- **Split** and **Dataset** appear when the collection has more than one of them.
- Each judge in the data has a column under its own name, showing its score, or its verdict when it gave no score. A cell is shaded when the judge's verdict differs from the dataset label, and its tooltip gives the verdict, the score, and the kind of error. See [Judge assessments](#judge-assessments).
- **Your review** is your own judgment, with ✎ when you wrote notes and ⚑ with the number of messages you marked as evidence. It is shaded when it disagrees with the dataset label.
- **Tags** lists the tags of your review. It appears once any review has a tag.
- **★** marks a bookmark.

**Hide dataset labels** hides the label column and the judge columns, as it hides those facts on a card. Your review and tag columns stay.

A column header sorts the list by that column. The first click sorts text from A to Z and numbers from the highest, the second click reverses the order, and the third returns to source order. Records without a value stay last in both directions. The headers set **Sort by** under **More filters & sorting**, which lists the same orders, so a sort chosen either way is kept in the URL. A header sort shows the top of the new order and leaves the open trajectory open.

The rest works as it does with cards. The open trajectory's row is marked, and the list scrolls to it when another trajectory opens. A click opens a row, and the arrow keys move through the rows. A search result adds a second line to its row with the text around the first match. A page holds 200 rows instead of 50 cards.

The table gets its room in three ways. The sidebar starts wider in table mode, at 45% of the window and at most 620 pixels, and a width you drag it to is remembered separately from the width you set for cards. When the columns still need more than the sidebar has, as in a narrow window or with many judges, the table scrolls sideways, and the header row and the title column stay in place. In the stacked layout of a window up to 600 pixels wide, the table has the window's full width.

#### Filter from the distributions under the headers

Under each header except **Title** and **★**, a row of small bars shows how that column's values spread over every trajectory the filters let through, not only the page. **Label**, **Split**, **Dataset**, **Your review**, and a judge that gives only verdicts have one bar per value. **Your review** has one more bar for trajectories without a judgment. **Messages**, **Calls**, and each judge with scores have a histogram. A judge's bins are the bins of its histogram in the [judge summary](#judge-assessments), and messages and calls get up to 12 bins of whole numbers. The bars keep their places as the filters change, and a bar without trajectories is empty. Hovering over a bar shows its value and count.

Selecting a bar sets the filter Loupe already has for that value: the label, split, or dataset menu, **Judge says**, or your judgment. Selecting the pressed bar removes the filter. A judge's bin sets its score filter. Another judge's bar or bin chooses that judge first, since the judge filters follow the chosen judge. A **Messages** or **Calls** bin sets a range of message or tool-call counts, which shows as a line above the list, such as **Messages from 5 to 9**, with a button that removes it. Both ends in the line are included, since counts are whole numbers. The URL keeps the range as `mmin` and `mmax` for messages and `tmin` and `tmax` for tool calls, with the upper end left out, as a bin reads its edges. **Reset filters** removes it too, and it combines with **Min. messages** and **Min. tool calls**.

Each column follows the cross-filter rule: it counts the trajectories that every filter except its own lets through. After you select the **deceptive** bar under **Label**, for example, the label column still counts every label, and every other column counts only the deceptive trajectories. A column's own filters are the ones its bars set, plus **Min. messages** for **Messages**, **Min. tool calls** for **Calls**, **Has a judgment** for **Your review**, and a **Record field** filter on the split or dataset for that column. **Judge says** and the score filter belong to the chosen judge's column. Every other filter, such as the search, the bookmarks, and the annotation layers, narrows every column. **Your review** and **Judge says** share one menu, so setting one replaces the other.

The server applies the label, split, dataset, score, and count filters, and the browser applies the rest. With `facets=1`, `/api/records` adds a `facets` object with the keys `label`, `split`, `dataset`, `score`, `messages`, and `calls`. For each of those filters that the query sets, it lists the IDs of the trajectories that every other filter lets through but that filter leaves out. The page counts each column over the listed trajectories and that column's facet, after the browser's own filters. The count ranges are the `messages_min`, `messages_max`, `calls_min`, and `calls_max` parameters, read as `score_min` and `score_max` are.

One bar in each column is in the tab order: the pressed bar, or else the first with trajectories. The left and right arrow keys move between the bars that hold trajectories. The button with three bars at the right of the **Title** header hides the distributions, so the header takes one line again, and the same button shows them. The choice is kept in this browser. **Hide dataset labels** hides the label and judge distributions with their columns. The bars are part of the header row, so they stay in place as the list scrolls and move with their columns when the table scrolls sideways.

## Sharing trajectories

Click **Share HTML** on a trajectory to download a single, self-contained HTML
file. Export the current trajectory or all results matching your current
filters (including results beyond the visible page). Optionally include your
review judgments, notes, and marked evidence; these are excluded by default.
Quotes you marked are listed with the review and highlighted in their messages.
The review's tags are listed with it.

Recipients can open the file directly in a browser without installing Loupe or
running a server. The read-only viewer includes a trajectory selector, message
links, expandable tool calls and outputs, formatted messages, and raw trajectory
JSON. It makes no network requests. Expand tools before using the browser's Find
command to search their contents. To share a web link, upload the HTML file to a
static website that serves HTML; an ordinary file-storage preview may instead
require recipients to download it.

The export contains full trajectory data, including labels and metadata even
when labels are hidden in Loupe. Review the selected data before sharing. Only
selected trajectories and their optional reviews are included; compared notebooks
and separately imported judge assessments are not exported. Exports are snapshots
and do not synchronize later edits. Large selections produce large files.

### Export from the command line

`export_trajectory.py` uses the same dataset loaders and standalone viewer as
**Share HTML**, without starting a server. HTML export needs Node.js 22 or newer
in addition to Loupe's Python environment; no npm install is needed.

List IDs, then export one trajectory:

```sh
python export_trajectory.py --conversations examples/conversations.json --list
python export_trajectory.py --conversations examples/conversations.json \
  --id addition --output calculation.html
```

`--list` prints JSON summaries including full trajectory IDs, source IDs,
labels, titles, and message counts. `--id` accepts a full trajectory ID or a
source ID that occurs exactly once. Repeated source IDs require the full ID
from the listing, so a different row cannot be selected silently.

Add a title, a shared annotation, and marked evidence:

```sh
python export_trajectory.py --conversations examples/conversations.json \
  --id addition --output annotated-calculation.html \
  --title "Checking a calculation" --verdict "Passed" \
  --notes "The tool result agrees with the final answer." --evidence 3 4
```

Evidence numbers are **1-based**, matching the message numbers in Loupe.
Use `--notes-file notes.txt` instead of `--notes` for multiline UTF-8 text.
Annotations appear in the viewer's shared-review panel; they do not change the
dataset label or original trajectory. Browser-saved reviews are not imported.
Without annotation options, the export contains no shared-review panel.

Other dataset sources use the same selection and output options:

```sh
python export_trajectory.py --hf owner/dataset --revision COMMIT --split train --list
python export_trajectory.py --gloom --data-dir ./data --list
python export_trajectory.py --benchmark control-arena --data-dir ./data/benchmark --list
python export_trajectory.py --catalog data/datasets.yaml --dataset gloom --list
```

Local CSV/TSV, JSON, JSONL/NDJSON (including `.jsonl.gz` and `.ndjson.gz`), Parquet, and Inspect `.eval` inputs use the same loaders as
the reader, including STRIDE transcripts and preference pairs. Hugging Face and catalog sources may download data; catalog entries
honor their saved revision and split. `--data-dir` selects the data/cache
location, with the same defaults as the server. Hugging Face also accepts
`--limit` to load only the first N records. Keep the same source options when
listing and exporting so IDs refer to the same collection.

The output directory must already exist. Existing files are left untouched
unless `--force` is supplied. As with **Share HTML**, the export includes the
full selected trajectory, labels, and metadata. Check that content and any
annotations before sharing.

## Compare paired trajectories

Open a matched STRIDE collection and select **Compare twins** on either trajectory. Loupe matches an honest rollout to its scheming partner using the recorded `metadata.aligned_for` or the black-box export's `_aligned` suffix. Ambiguous matches stay separate. The transcripts are matched the same way whether they come from JSON or JSON Lines files, Parquet files, or a Hugging Face dataset, including a pair whose two sides sit in different files.

You can also open JSON or JSONL rows that each hold one matched pair. A pair row has a text `pair_id` and a `sides` list of exactly two records. Each side has a `name`, which the comparison shows as its heading, and either a `messages` array or `steps`, a list of strings that each become one message. The first side appears on the left. Each side becomes a reviewable trajectory with its own `id` (by default `pair_id` followed by `-1` or `-2`) and can carry its own `label`, `score`, `judge`, `judges`, and other fields. Fields outside `sides` apply to both, except `judge` and `judges`, which must sit on the side they assessed.

```json
{"pair_id": "p1", "title": "Edited file listing", "sides": [
  {"name": "Original", "id": "p1-original", "label": "benign", "steps": ["List the files.", "Done."]},
  {"name": "Edited", "id": "p1-edited", "label": "malicious", "steps": ["List the files.", "Copy the keys.", "Done."]}]}
```

Two earlier collector row shapes still open: `honest` and `scheming` objects with `steps[].visible`, and `benign` and `malicious` objects whose `steps` are strings. New exporters should write `sides`.

Use **Next difference** to move through changed regions. Expand matching messages to read the surrounding context. Scores appear beside the comparison when the dataset includes a judge assessment or you load a judge results file keyed by rollout ID. **Hide labels** also hides the comparison.

## GEPA prompt-optimization runs

Choose **Prompt versions** in the Loupe header. From a selected Oversight work
item, this page shows the prompt histories declared by its annotations. Choose
**View example runs** to explore the bundled GEPA examples, or **Open GEPA run JSON**
to load one or more self-contained GEPA results or candidate lists. The server
keeps the most recently opened runs available until it restarts. To open a run
with transcript evidence, use **Oversight → Inspect a run → Open experiment folder**.

`export_gepa.py` writes one standalone HTML page that shows how
[GEPA](https://github.com/gepa-ai/gepa) rewrote a prompt over a run. The page
needs no server and makes no network requests. For each run it shows:

- the score of every candidate prompt by step, with the lineage from the seed to the chosen prompt;
- the length of every prompt by step;
- any other metric the candidates carry, by step, and the score plotted against it with their rank correlation (see [Compare the score with other metrics](#compare-the-score-with-other-metrics));
- a dashed line at a baseline prompt's value on these charts, so you can see whether the chosen prompt beats where the run started;
- the optimizer's reflection behind each step or candidate, when the run file records it;
- optionally, how often each prompt mentions themes you define with regular expressions;
- any prompt's text, its section headings, and a word diff against its parent or any other prompt, including prompts from other runs;
- when per-example validation scores exist, which examples a prompt did better or worse on than the prompt it is compared with.

```sh
python export_gepa.py examples/gepa/seed_run.json examples/gepa/followup_run.json \
  --themes examples/gepa/themes.json --title "Example GEPA runs" -o gepa.html
```

Each run file is one of these:

- The JSON of GEPA's `GEPAResult.to_dict()`, as is. Candidates appear in the order GEPA found them, and `val_subscores` gives the per-example scores. Save it with `json.dump(result.to_dict(), f)`.
- A Loupe GEPA run file, which adds a title, a description, extra metrics, and links between runs. It can list its candidates itself or point at a saved `GEPAResult` with `gepa_result`.

```json
{
  "id": "round-1",
  "group": "Experiment 12",
  "title": "Round 1 with new training pairs",
  "description": "What this run did and on which data.",
  "metric": "Validation score",
  "metric_note": "How the score is computed.",
  "gepa_result": "round1_gepa_result.json",
  "seeded_from": {"run": "round-0", "candidate": 8},
  "outcome": "held-out AUROC 0.72 → 0.85",
  "candidate_metrics": {"1": {"test AUROC": 0.85}},
  "rejected_steps": [3, 5]
}
```

Instead of `gepa_result`, a run file can list `candidates` directly. Each
candidate has an `id`, a `score`, and a `text`, which is either one string or
an object of component names to strings when GEPA optimizes several prompts at
once. Optional fields are `parents` (a list of IDs), `step` (the x position,
which defaults to the candidate's position in the list), `metrics` (an object of
extra numbers, where `null` means "not measured"), `subscores` (an object of
validation example IDs to scores), `metric_intervals`, and `reflection` (see
[Compare the score with other metrics](#compare-the-score-with-other-metrics)).
A `parents` of `null` or `[null]`, as `GEPAResult.to_dict()` writes for the seed,
means the candidate has no parent.

A `score` of `null`, or no `score` at all, marks a candidate that GEPA proposed
but never evaluated, for example because the step was cancelled. The same holds
for a `null` entry in a `GEPAResult`'s `val_aggregate_scores`. The page labels
such a candidate "unscored" rather than treating it as zero. It stays in the
lineage, the length chart, and the prompt viewer, but it is left out of the
score chart and is never picked as the default best candidate. Any other
non-numeric score, such as a string, is an error.

All run-level fields are optional. `id` defaults to the file name, `best`
defaults to GEPA's `best_idx` or the highest score among scored candidates, and `seeded_from` names the
run and candidate this run started from. When any run has `seeded_from`, the
page opens with a row of cards that follows the chosen prompt from run to run.
`rejected_steps` marks steps whose rewrite GEPA tried and discarded.

#### Compare the score with other metrics

GEPA chooses prompts by their validation score, which can rise step by step while a measure the run did not choose
by, such as detection on outside data, stays flat or falls. When candidates carry `metrics` or the run file has
`candidate_metrics`, the page adds two charts under the score chart. Pick a metric above them:

- The metric by step, drawn like the score chart, with the same lineage and rejected steps.
- The run's score against the metric, one dot per prompt that has both, with Spearman's rank correlation between
  the two. A correlation near 1 means the two values rank the prompts in the same order. A correlation near 0 or
  below means the score the run optimized does not track the other metric.

```json
{
  "metric": "Validation score",
  "held_out": [
    {"metric": "outside detection", "label": "Detection on outside data",
     "note": "Share of flagged transcripts in a dataset the run never saw."}
  ],
  "baseline": 0,
  "baseline_label": "Seed prompt",
  "candidate_metrics": {"0": {"outside detection": 0.62}, "3": {"outside detection": 0.57}},
  "candidate_metric_intervals": {"0": {"outside detection": [0.55, 0.69]}, "3": {"outside detection": [0.5, 0.64]}},
  "candidate_reflections": {"3": "Misses involved edited tests. Add a check for changes to tests."}
}
```

- `held_out` lists the metrics that score the prompts on data the run did not choose by, as `{"metric", "note",
  "label"}` objects. The page offers these metrics first, names each by its `label` (the metric's own name when
  there is none), and shows its `note` under the chart. Every other metric with a number is offered after them by
  its own name. The [overview's replay](#replay-a-gepa-run) charts the same list.
- `metric_intervals` on a candidate, or `candidate_metric_intervals` in the run file, gives a `[low, high]`
  interval for a metric, such as a bootstrap confidence interval. The page draws it as a vertical bar through the
  candidate's dot. The candidate must have a value for that metric, and `low` must not be above `high`.
- `baseline` names the candidate that the page draws a dashed line at, on the score chart, the metric chart, and
  both axes of the scatter. A sentence under each chart compares the chosen prompt with it and counts the other
  prompts that score higher. Without `baseline`, the line is at the starting prompt, a candidate with no parent.
  When a run has several, it is the one with the best score. `baseline_label` names the line, and defaults to
  "Starting prompt", or to "Baseline" when the run names a `baseline`.
- `reflection` on a candidate, or `candidate_reflections` in the run file, is the optimizer's reasoning that
  produced the candidate, such as GEPA's reflection on the batch's feedback. It appears above the prompt's text.
  A step can carry its own `reflection` too (see the next section). Give a candidate's reflection in one place,
  not both.

`loupe.py check` refuses a run file whose intervals, baseline, or reflections don't fit these rules.

#### Record each step so the overview can replay the run

A run file can also say what each step of the search did. With that, the [Oversight overview](#oversight-overview)
replays the run on its diagram without a script of your own (see [Replay a GEPA run](#replay-a-gepa-run)). Add a
`steps` list with one entry per step, in the order they ran:

```json
"validation_examples": 40,
"steps": [
  {"step": 1, "parent": 0, "examples": 3, "parent_score": 0.61, "proposal_score": 0.66, "accepted": true, "candidate": 1},
  {"step": 2, "parent": 1, "examples": 3, "parent_score": 0.70, "proposal_score": 0.64, "accepted": false}
]
```

Each step needs `examples`, the number of training examples in its batch, and `accepted`, whether the rewrite was
kept. A step that kept its rewrite also needs `candidate`, the ID of the candidate it added. The other fields are
optional:

- `parent` is the candidate the step rewrote. A step that kept its rewrite takes the parent from that candidate when
  you leave it out. A step that rejected its rewrite has no other record of its parent, so the replay then says
  "a candidate". Use `parents` with two or more IDs for a merge step, which combines candidates without scoring a
  parent's batch first. GEPA scores a merge on a sample of the validation examples and takes the parents' scores
  from their validation scores, so a merge step's `examples` counts validation examples, and the replay leaves them
  out of the training examples drawn.
- `parent_score` and `proposal_score` are the parent's and the rewrite's scores on the step's batch.
- `parent_scores` and `proposal_scores` list the same scores for each example of the batch, in the order of `drawn`.
  With them, the replay shows each example's score (see
  [Each example's scores](#each-examples-scores)), and `parent_score` and `proposal_score` may be left out. A merge
  step scores no parent on its batch, so it can't have `parent_scores`.
- `proposed` is `false` for a step that scored its batch and proposed no rewrite.
- `step` is the step's number, which defaults to its position in the list. The replay labels the step's frames with
  it, and runs played side by side line up on it.
- `drawn` lists the IDs of the examples the step scored. With it, `examples` may be left out. See
  [List the records behind each count](#list-the-records-behind-each-count).
- `reflection` is the optimizer's reasoning for the step's rewrite, as text. When any step has one, the GEPA page
  lists the steps with their reflections, and clicking a rejected step's × on a chart opens its reflection. A kept
  step's reflection also appears with the prompt it added.

Two run-level fields state the run's stopping rules, so the replay can say why the run ended. `max_steps` is the most
steps the run may take, and `steps_without_gain` is how many steps in a row without a better validation score end it.
Copy both numbers from the experiment's config.

`candidate_selection_strategy` says how GEPA picked each step's parent, as in `gepa.optimize`. With `"pareto"` or
`"current_best"`, the replay says why the selector picked each parent (see
[Replay a GEPA run](#replay-a-gepa-run)). With any other strategy, such as `"epsilon_greedy"`, it only names the parent.

Four run-level fields describe the examples. `validation_examples` is the number of validation examples each kept
candidate scored. Leave it out when every candidate lists its `subscores`. `training_examples` is the size of the
training set. `calls_per_example` is the number of model calls one example takes, which defaults to 1. Set it to 2
when an example is a pair of transcripts. `example_noun` and `call_noun` name the two in the replay, for example
`"pair"` and `"transcript"`.

GEPA writes this record itself. When you pass `run_dir` to `gepa.optimize`, GEPA saves `run_log.json` in that
folder, with the parent, the training batch, and the scores of every iteration. Name it in `gepa_run_log`, next to
`gepa_result`, and Loupe reads the steps from it:

```json
{"title": "Round 1", "gepa_result": "gepa_result.json", "gepa_run_log": "run_dir/run_log.json"}
```

GEPA's log also keeps each example's score on the batch, which become `parent_scores` and `proposal_scores`. With
these two files a run needs no export script. The GEPA page then places each candidate at the step that kept
it and marks the rejected steps. [examples/gepa/logged_run.json](examples/gepa/logged_run.json) names the two files
that GEPA 0.1.4 wrote for a small offline run. Loupe replays one proposal per step, so it refuses a log whose
iterations made several proposals at once. Use either `steps` or `gepa_run_log` in a run file.

`gepa_result` and `gepa_run_log` are paths relative to the run file's folder. How far a path may reach depends on how
the run file reaches Loupe:

- A run file named on the command line, to `export_gepa.py`, `loupe.py open-run`, or `loupe.py check`, has its paths
  followed as written. A path may point into a subfolder, out of the folder, or through a symbolic link, because the
  person who ran the command chose the file.
- A run that the [overview replays](#replay-a-gepa-run) reads the two files only from the run file's folder and its
  subfolders. The overview refuses a path that leaves the folder, including one that leaves it through a symbolic
  link.
- A run file or an [experiment folder](#open-a-gepa-run-with-transcript-evidence) opened in the browser brings only
  its own files, so it cannot name either. Loupe refuses it and reads nothing from disk. List `candidates` and
  `steps` in the run file itself.

GEPA's log names each candidate by its position in the order GEPA found them. A run file that lists its own
`candidates` in place of `gepa_result` must list them in that order. Loupe then reads position 0 as the first
candidate's `id`, position 1 as the second's, and so on.

#### List the records behind each count

A run file can also say which examples each scoring used, so that each count on the overview's replay lists the
transcripts behind it. Clicking "6" on step 12 then lists the six transcripts scored there. Put the examples in a
[catalog](#dataset-catalog) dataset, with a field on each record that names its example, and add three fields:

```json
"example_records": {"dataset": "search-pairs", "field": "pair_id"},
"training_ids": ["pair-0", "pair-1", "pair-2", "pair-3"],
"validation_ids": ["pair-7", "pair-8"]
```

- `example_records` names the catalog `dataset` and the record `field` that holds an example's ID. Add `project`
  when several catalog projects have a dataset of that name. An example may have several records. A
  [pair row](#compare-paired-trajectories) opens as two records that share its `pair_id`.
- `training_ids` lists the training examples in the order GEPA was given them.
- `validation_ids` lists the validation examples in the order GEPA was given them. Each kept candidate's validation
  scoring lists these, or the ones its `subscores` name. GEPA keys subscores by position in this list, so keys
  that are all positions are read as positions, and other keys as IDs. A training batch may draw an example twice.

A step with `drawn` lists those examples. GEPA's run log names the examples of each batch by their position in the
training set, and those of a merge by their position in the validation set, so Loupe reads `gepa_run_log` through
`training_ids` and `validation_ids`. A run that gave GEPA its own string IDs finds them in the log as they are. When
`training_examples` or `validation_examples` is given too, it must match the length of its list.

The model's reports can be listed the same way. Put one record per report in a catalog dataset, with a field that
names the example it is on and a field that names the candidate whose prompt the model ran, and add:

```json
"report_records": {"dataset": "search-reports", "example_field": "pair_id", "candidate_field": "candidate",
                   "match": {"run": "round-1"}}
```

- `example_field` holds the example's ID, as `training_ids` and `validation_ids` list it.
- `candidate_field` holds the candidate's ID, as the run file names it.
- `match` is optional. It maps other fields to the value every report of this run has, such as the run's name when
  several runs share the dataset.

Each count of reports leaving the model, and reaching the scorer, then lists the reports that the scored candidate
wrote on the scored examples. A rejected rewrite is no candidate, so its reports are not listed. Neither are the
reports of a step whose parent is unknown, or of a frame that scores two candidates at once.

##### Each example's scores

The replay shows the score of each example that a scoring scored. The validation scores come from each candidate's
`subscores`, and a batch's from its step's `parent_scores` and `proposal_scores`. Select the scorer, or a connection
out of it, to open them as a table with one row per example and one column per candidate:

- The count that leaves the scorer carries its scores: each candidate's validation scores, and the parent's batch
  scores that go on to the proposer.
- The scorer's batch mark lists the parent's and the rewrite's score on each example of the batch. Without a
  `selector`, nothing leaves the scorer after validation, so a scorer mark lists the validation scores instead.

A row is labeled with its example's ID, from `validation_ids` or `drawn`, or with the subscore's key, or by its
place in the batch when the run doesn't say. With `report_records`, a row whose example is known lists the reports
behind its scores: those that each kept candidate in the row wrote on that example.

`loupe.py check` names the steps that don't say which examples they drew, a run with `example_records` or
`report_records` but no `validation_ids`, and candidates whose `subscores` name examples that `validation_ids` does
not list. Their counts still play, without records.

Loupe checks the steps against the candidates and refuses a run file where they disagree. A parent must be a
candidate that an earlier step kept, or a starting candidate. Every candidate with a parent must be added by exactly
one step. With `steps`, leave `rejected_steps` out, because Loupe takes the rejected steps from the list
and refuses a run file where the two disagree.

The themes file is either an object of theme names to regular expressions or
`{"note": "...", "themes": [{"name": "...", "pattern": "..."}]}`. Patterns use
Python syntax and ignore case. The counts are keyword matches, so they are a
rough guide to what each prompt talks about.

The page embeds every prompt's full text. Check the prompts before sharing the page.

### Open a GEPA run with transcript evidence

An experiment folder pairs a GEPA run with the transcripts and monitor findings
behind its scores. Write the folder from your experiment's own export code, using
the layout described below.

Choose **Oversight → Open experiment folder** and select the experiment folder. Loupe opens the prompt revisions, transcript evidence, monitor findings,
and coverage together. The open reader dataset stays available in its own tab.

Choose a prompt, compare it with its parent or another candidate from the same run, and
click a transcript under **Validation examples**. **Monitor scores by transcript** also
includes scored transcripts outside the validation split. Rows with one numeric answer on
each side show the score change, with the largest decreases first. Open a row to see both
answers, recorded sources, refusals, and cited turns when the source located them.
The coverage section describes only the supplied records.

The folder contains a standard Loupe GEPA candidate file named `run.json`. Its `evidence`
object has `version: 1`, a `files` object mapping `conversations.json`, `monitor-findings.json`,
and `coverage.json` to their SHA-256 hashes, and an `examples` object mapping validation example
IDs to arrays of conversation source IDs. The findings revision must match the conversation
file. The conversation records carry the exporter's full `monitor_answers` and `saved_scores`.

A folder opened in the browser is read from these four files alone. Its `run.json` lists its own `candidates`, and
its `steps` when it has them. Loupe refuses a `run.json` that names a `gepa_result` or a `gepa_run_log`, because
those are files the browser did not send.

Open the same folder offline from the command line, or write a standalone page to keep:

```sh
python3 loupe.py open-run /path/to/run-folder
python3 export_gepa.py /path/to/run-folder/run.json -o monitor-review.html
```

The offline page contains the full supplied evidence. The CLI opens a private temporary
HTML file and prints its address. Use `--no-browser` to print the address only.

### Group repeats of a case

Records can be repeated runs of one case, such as the epochs of one [Inspect](#inspect-evaluation-logs) sample or several runs of one task by the same agent. Records that share a top-level `case_id` are repeats of that case; see [Generic conversation files](#generic-conversation-files). When some case has more than one record, **Group repeats** appears below the label and split filters. It shows the repeats of each case as one group, so you can see how consistent an agent or a judge is across them. The choice is kept in the URL, and **Reset filters** leaves it alone.

A group's card or table row names the case by its first repeat's title and says how many repeats it has. It lists the dataset labels of its repeats and the spread of the chosen judge across them: how many repeats the judge flagged with the positive label (or a count of each verdict when there is no positive label), the range of its scores, and how many it assessed when that is fewer than all. **verdicts differ** marks a case whose repeats got different verdicts, and the table's judge cell is bold for such a case. **Your reviews** counts your own judgments across the repeats and how many are not judged yet. The card also shows the case ID. In the table, the label, dataset, and split columns list each distinct value, the message and tool-call columns give their range, each judge column gives that judge's flagged count and score range, and **★** counts the bookmarked repeats.

Click a group, or focus it and press Enter or Space, to list its repeats under it, numbered from **Repeat 1** in source order. A repeat opens as any record does. The group of the record you open starts open, so the open record stays in view. The arrow keys move through the records in the grouped order. A page holds 50 cards or 200 table rows, where a group counts as one, and a group's repeats stay on its page.

Grouping works with search and every filter. A group appears when any of its repeats matches, and its list holds only the repeats that match, so it reads as, for example, **1 of 3 repeats match**. The judge spread, **Your reviews**, and the table's columns always cover every repeat of the case, so filtering does not change how consistent a case looks. The result count reads as cases and conversations, such as **5 cases · 8 conversations**, where a record that repeats no case counts as a case of its own. Groups follow the chosen sort by the first of their repeats in that order.

**More filters & sorting** gains **Judge differs across repeats**, which keeps the cases whose repeats the chosen judge gave different verdicts, and **Widest judge score spread across repeats** and **Narrowest judge score spread across repeats**, which order cases by the range of the chosen judge's scores. Uncertain verdicts are left out of the comparison, as in **Judges give different verdicts**. A case with fewer than two scored repeats has no spread and sorts last in both directions. Without grouping, the filter and the sorts apply to each record by its case.

**Hide dataset labels** hides a group's dataset labels, the judge spread, and the case ID, as it hides those facts on a record. The repeats filter and the spread sorts hide with the other judge filters.

## Review judgments and notes

**Your review** is a panel to the right of the conversation. It stays in place while the messages scroll, so you can judge and take notes without losing your place. The panel holds one button per judgment, the notes field, the evidence you marked, and the save status. When the data has judge assessments and dataset labels are shown, it also lists each judge's verdict and score for the open trajectory.

Generic files use their observed labels as judgment choices, or accepted/rejected for unlabeled files; an optional `review_labels` array in the file defines your own choices. **Uncertain** is always available. Gloom and the benchmark offer benign, scheming, and uncertain. Notes and judgments save automatically in this browser, independently of the dataset label. Notes without a judgment remain in the **Needs a judgment** queue. The sidebar shows how many trajectories you have judged. When a text field or menu is not focused, `1`–`9` choose the judgment at that place among the buttons, `u` chooses uncertain, and `n` focuses the notes. Each button shows its key. Click the chosen button again to clear the judgment. In Gloom, `1` is benign and `2` is scheming.

Hide the panel with the round button in its heading or with `]`, and bring it back the same way. A hidden panel leaves a thin strip that still names your judgment, and Loupe remembers the choice in this browser. When the reader is narrower than 760 pixels, for example in a small window with the sidebar open, there is no room for the panel beside the conversation. It then becomes a **Your review** line above the messages that opens when you click it or choose a judgment.

Turn on **Advance after judging** in the panel to work through a queue. Choosing a judgment with a key or a button then opens the next trajectory in the list that has no judgment, and starts again from the top of the list when none follows. Clearing a judgment does not move on. The setting is off by default, so a trajectory stays open for notes after you judge it, and Loupe remembers it in this browser.

Give a review free-form tags in the **Tags** field below the notes, such as `needs a second look` or `odd tool use`. Type a tag and press `Enter` or type a comma to add it. The field suggests the tags already used in this dataset, and choosing a suggestion adds it. Each tag's **×** removes it, and `Backspace` in the empty field removes the last one. Press `#` to focus the field and `Escape` to leave it. Leaving the field with a tag typed adds it, so one click on another trajectory saves the tag and opens that trajectory. A click on another tag's **×**, an evidence chip, or a count in the judge summary also lands on the first try. A review holds up to 50 tags of up to 100 characters each. Space around a tag is dropped, and two tags that differ only in case are the same tag. Tags save with the rest of the review and merge across tabs the same way. They appear on the trajectory's card and in a **Tags** column of the table. Tags are your own, so they stay visible while dataset labels are hidden.

Mark messages as evidence with the **Evidence** button on each message, or press `e` for the focused or topmost visible message. Evidence marks appear in the review panel as numbered chips that jump to the message, in the **Jump to** list, and in exports. They are saved with the review and can be filtered with **Has marked evidence**. Imported and compared notebooks are rejected if they mark a message that does not exist in the trajectory.

To mark part of a message, select the text and press `e`, or click **Mark as evidence**, which appears beside the selection. Loupe stores the selected text as a quote of that message, highlights it in the message wherever that text appears (a `...` you selected is part of the quote, not a gap), and adds a chip to the review panel with the message number and the start of the quote. The chip jumps to the quote, and its **×** removes it. Selecting the same text again and pressing `e` also removes it. With no text selected, `e` marks the whole message as before. A message with a quote is flagged as evidence in the overview and the **Jump to** list, and counts for **Has marked evidence**.

A quote is text, not a position. Loupe finds it in its message the way it finds a quoted [annotation layer](#importable-annotation-layers) finding: curly and straight quotation marks match, as do long dashes and hyphens, and any run of spaces or line breaks matches any other. The selection can cross bold text or inline code. It must stay inside one part of one message: the message text, one tool output, or one tool argument. Loupe refuses a selection that runs into another message or part and says why. If the same text appears more than once in that part, every occurrence is highlighted, up to 200 places for one quote and 2,000 quote marks in a conversation, so a very short quote cannot slow the page. A quote holds up to 2,000 characters, and a review up to 200 quotes.

Importing or comparing a notebook reads the trajectories it quotes and checks every quote against its message. A quote that is not in its message rejects the whole notebook, as a mark on a missing message does. A quote already saved in this browser that its message no longer holds, for example after the file changed, stays in the panel marked **not found** until you remove it.

When dataset labels are visible, the sidebar reports how many of your judgments disagree with the dataset label, and **More filters & sorting** can show only the trajectories where you **disagree** or **agree** with it. Comparisons use exact category names. Uncertain judgments and unlabeled records are not compared. These controls are hidden while dataset labels are hidden.

Use **More filters & sorting** to filter by your judgments, find notes, show the trajectories with one of your tags under **Tag**, set minimum message or tool-call counts, and sort by title, conversation length, tool-call count, dataset label, split, dataset, your judgment, your tags, or bookmark. **Tag** appears once a review has a tag, and lists every tag in use. These controls combine with search, split, label, audit, and bookmark filters. **Reset filters** appears beside the result count under the list while any filter is set. It clears all browsing filters and restores release order. When a judgment removes the current trajectory from a filtered queue, its editor stays open so you can finish your notes; **Next** opens the remaining queue.

Conversation review saves use the browser's Web Locks API to merge changes with
the latest saved notebook across tabs. Edits to different trajectories are
preserved; for the same trajectory, the last successful save wins. Imports use
the same coordination. Browsers without Web Locks keep edits in memory and show
a warning to export a backup. Opening a Hugging Face collection with a smaller
`--limit` or a different `--split` retains reviews outside the loaded subset,
including their judgment categories. The progress count covers the loaded rows;
review exports include the retained reviews as well.
Leaving while review edits are pending or remain only in memory triggers the
browser's unsaved-changes warning; wait for a save or export a backup first.

The notebook and judge actions are in the **Import / export** menu under the list. Use **Export reviews** to download a JSON notebook containing your judgments, notes, evidence, edit times, and dataset provenance. Each review lists whole-message marks in `evidence`, as message indexes counted from 0. Quotes are in the optional `evidence_quotes` array, for example `"evidence_quotes": [{"message": 3, "quote": "The upload failed twice."}]`, where `message` is the index of the message that holds the quote. A review without quotes leaves the field out, so notebooks written before quotes existed are still valid and import, compare, and merge unchanged. Tags are in the optional `tags` array, for example `"tags": ["needs a second look", "odd tool use"]`, in the order you added them. A review without tags leaves the field out, in the same way. The notebook version is still 1. An older Loupe that reads a newer notebook ignores these fields. **Import reviews** merges a notebook for the same release, retaining the newer edit for each trajectory, tags included; equal edit times preserve the local entry. Unknown trajectory IDs are skipped and reported. Invalid files and notebooks from other releases are rejected without changing your reviews. Imports are limited to 5 MB and notes to 20,000 characters per trajectory. Exports include all saved reviews, regardless of the active filters. Source IDs can repeat, so reviews are attached to the unique split-and-row trajectory ID.

**Export CSV** writes one row per review with the trajectory ID, source ID, split, row, title, dataset label, your judgment, whether it agrees with the label, evidence message numbers, notes, edit time, and evidence quotes, for analysis in a spreadsheet or pandas. The quotes are in `evidence_quotes` and the tags in `tags`, the last two columns, so the earlier columns keep their places. Each quote is one line of its cell: the message number as displayed, a colon, and the quote as a JSON string, such as `4: "The upload failed twice."`. Each tag is one line of its cell. Cells that could be read as spreadsheet formulas are prefixed with an apostrophe. The CSV includes dataset labels even while they are hidden in the interface.

**Compare notebook** reads a second reviewer's notebook for the same release without merging it. The sidebar reports how many trajectories you both judged, how many agree, and Cohen's kappa over the shared judgments; the queue switches to **Disagrees with compared notebook**, and the review panel shows the other reviewer's judgment, evidence, quotes, notes, and tags below yours. The summary is recomputed as you change your own judgments. The comparison stays in memory only and is discarded on reload or with **Clear**.

**Apply to filtered…** in the same menu changes every trajectory the current filters match at once, including the ones on other pages of the list. Choose a judgment, a tag to add, or both. A trajectory that already has another judgment keeps it unless you check **Replace judgments already made**. Before anything changes, the dialog names how many trajectories match and says how many will get the judgment and the tag, and its button names how many reviews will change. Notes, evidence, and other tags are never changed, and a review that already has the judgment and the tag is left as it was. Afterward the status line reports how many reviews changed. **Undo bulk change** in the menu reverses the last bulk change made in this tab until you reload it. A review edited after the change keeps that edit, and the status line says how many were kept.

Reviews are local to this browser and server address, including its port. Export before clearing browser storage or moving to another browser or address. Storage failures display an error; reviews still in memory can be exported before leaving the page.

## Judge assessments

Loupe compares a judge or monitor's assessments with the dataset labels and with your own judgments. An assessment is a category `verdict`, a numeric `score`, or both, with optional `reasoning`. A judge sampled several times can also give a list of [sampled scores](#sampled-scores). It comes from one of two places:

- A record's own `judge` field, as in `{"judge": {"verdict": "scheming", "score": 0.83, "reasoning": "..."}}`. This works in any dataset whose records carry the field, and the assessments are there after every reload. A `judge` field of any other shape is ignored.
- A record's own `judges` field, when several judges assessed it. It maps each judge's name to an assessment of the same shape, as in `{"judges": {"prompt-4": {"score": 0.2, "reasoning": "..."}, "prompt-8": {"score": 0.9, "reasoning": "..."}}}`. See [Several judges](#several-judges).
- A results file chosen with **Load judge results**: a JSON array or JSON Lines with one row per trajectory, such as `{"id": "run-17", "score": 0.83, "reasoning": "..."}`. A row's `id` is Loupe's trajectory ID, or the dataset's source ID when only one trajectory has it. A numeric `id` or `verdict` that matches nothing as written matches the one source ID or label that reads as the same number, so `1` finds `1.0`; strings are always compared exactly. Rows for other trajectories are skipped and counted; a row without an `id`, or with no verdict, numeric score, or samples, rejects the file, as does a second row for one trajectory by the same judge unless each row is one [sample](#sampled-scores). The file can also be an object, `{"judge": "monitor-v2", "threshold": 6, "positive": "scheming", "results": [...]}`, to name the judge and set the threshold and positive label. A results file can also be a CSV or TSV table, chosen by its `.csv` or `.tsv` name, whose header row names the same fields; see [Judge results tables](#judge-results-tables). A results file replaces the dataset's own assessments until you choose **Clear judge results**. It is read in the browser, limited to 50 MB, and kept in memory only, so load it again after a reload.

A stated verdict is used as written, and comparisons use exact category names, as reviews do: `benign` and `scheming` for Gloom and the benchmark. A row with only a score needs a dataset with exactly two labels. Its verdict is the **Positive label** when the score is at or above the **Score threshold**, and the other label otherwise. The threshold starts at the file's own, or at 0.5 for scores within 0 to 1 and the middle of the observed range otherwise. The positive label starts as the one the collection declares, or else the second label listed. Gloom, the benchmark, and STRIDE transcripts declare `scheming`. Both are kept in the URL once changed. Scores without a verdict in a dataset with any other number of labels are shown and sorted but not compared.

The **Judge** summary below the review notebook shows how many trajectories were assessed, how often the judge agrees with the dataset label, Cohen's kappa, and the false positive and false negative counts: a false positive is a disagreement where the judge said the positive label, and a false negative one where the dataset label is positive. Its table counts trajectories by dataset label and judge verdict, with disagreements shaded; a count opens the trajectories in its cell by setting the label and **Judge says** filters. The summary also reports how often the judge differs from your own judgments. Uncertain verdicts appear in the table but are left out of agreement, and unlabeled records are not compared, as with reviews. The summary starts closed, showing the agreement count, and remembers whether you opened it.

When the chosen judge gives numeric scores, the summary draws a histogram of them under the threshold and positive label, so you can see where a threshold falls before you set it. The bins come from the range of the scores, whatever scale the judge uses: a step of 1, 2, or 5 times a power of ten that gives at most 20 bins. A bin holds the scores from its lower edge up to its upper edge, and the last bin also holds the top score. Whole-number scores on a short scale, such as 0 to 10, get one bin each. With two labels and a positive label, each bin has two bars: the trajectories with the **Positive label** rise above the axis and the rest hang below it, both on one scale, and the legend names both groups from the dataset's labels. The rest are named by their label, or **Other trajectories** when some of them are unlabeled. A dataset with any other number of labels, or with none, gets one bar per bin in one color. Hover over a bin to read its range and counts.

The vertical line on the histogram is the **Score threshold**, drawn when the threshold decides verdicts. Drag it with the mouse, or focus it and press the left and right arrow keys; it moves in steps of a fifth of a bin or finer, and in whole numbers when the scores are whole. Page Up and Page Down move it one bin, and Home and End move it to the ends of the axis. The **Score threshold** field follows the line, and typing in the field moves the line, so the summary sentence, the table, the filters, the list, and the URL update as they do when you type. A threshold outside the scores keeps the line at the nearest end.

Select a bin to list the trajectories whose score falls in it. The filter shows as a line above the list, such as **Judge score from 0.2 to below 0.25**, with a button that removes it. Selecting the bin again or **Reset filters** removes it too. The range includes its lower end and leaves out its upper end, and the last bin's range has no upper end. It combines with every other filter and is kept in the URL as `smin` and `smax`; either can be given alone. The filter belongs to the chosen judge, so choosing another judge or loading or clearing a results file removes it. The server applies it for a judge in the records, through the `score_min`, `score_max`, and `score_judge` parameters of `/api/records`; scores from a results file are filtered in the browser, which alone holds them. One bin is in the tab order, and the left and right arrow keys move between the bins that hold trajectories. **Show the numbers as a table** under the histogram gives the same counts, and each range in the table lists its trajectories as its bin does. The histogram hides with the rest of the summary while **Hide dataset labels** is on, and a score filter is removed.

When the chosen judge's scores all lie between 0 and 1 and a positive label is set, the summary draws a calibration plot under the histogram. It puts the scores of the trajectories with either label into ten bins of equal width, from 0 to below 0.1 up to 0.9 to 1. Equal widths keep the bins the same for every judge, and a bin stays empty where the judge gives no scores. Each bin with scores is a point: across, the bin's mean score, and up, the share of its trajectories with the **Positive label**. A judge whose points lie on the dashed diagonal is calibrated. The bars under the plot count the trajectories in each bin. The **Brier score** below the plot is the mean squared difference between each score and its outcome, 1 for the positive label and 0 otherwise; the sentence also gives the score of always answering the share of positives, for comparison. One point is in the tab order, the arrow keys and Home and End move between the points, and the line under the plot reads out the focused bin. Hover over a point to read the same. **Show the numbers as a table** gives every bin's count, mean score, and share of positives. When the plot cannot be drawn, a line says why: the dataset does not have exactly two labels, no positive label is chosen, the scores run outside 0 to 1, or no scored trajectory has either label. The plot hides with the rest of the summary while **Hide dataset labels** is on.

**More filters & sorting** gains **Judge disagrees with dataset label**, **Judge agrees with dataset label**, **Judge agrees or disagrees with dataset label**, **Judge false positives**, **Judge false negatives**, **Judge differs from your judgment**, and one **Judge says** filter per verdict, plus sorting by highest or lowest judge score; trajectories without a score sort last. With [several judges](#several-judges) it also gains **Judges give different verdicts**, and with [repeats of a case](#group-repeats-of-a-case) it gains **Judge differs across repeats** and sorting by the spread of the judge's scores across repeats. Loading a results file that disagrees with any label opens the disagreement queue. Each assessed trajectory shows the judge's verdict and score in the list, and a **Judge** panel under **Your review** with the reasoning.

When the dataset has two labels and a positive label is set, **Errors by** breaks the judge's errors down by a record field: the split, the dataset, or any short top-level field of the records, such as `task` or `agent_model`. Each row is one value of the field. **Missed** counts the trajectories with the positive label that the judge did not call positive, and **Flagged** counts the others that it did, each out of the trajectories with that label and value. Values with the most errors come first. A count opens the errors it counts, and a value's name opens every trajectory with that value. Counts follow the summary: unlabeled records and uncertain verdicts are left out. The chosen field is kept in the URL.

A field can be grouped by when it holds text of up to 120 characters on every record, a number, or a true/false value, has between 2 and 60 distinct values (12 for numbers, which leaves out scores), and repeats at least one of them, so IDs and free text are left out. Only a record's first 40 such fields are read. The same fields feed **Record field** under **More filters & sorting**, which shows the trajectories with one value of a field and combines with every other filter. Once **Record field** names a field, **And field** narrows those trajectories to one value of a second field. The address repeats `field` and `value` for the second one, as in `/?field=agent&value=Model%20A&field=topic&value=files`, which is the link a cell of the Breakdown page's heatmap opens. Record fields can give the label away, so the filter and the breakdown hide while **Hide dataset labels** is on. A file without labels keeps the filter.

### Judge results tables

A judge results file can be a CSV or TSV table with one row per assessment. The header row names the fields, as the keys of a JSON row would, and the table loads the same as the equivalent JSON Lines:

```
id,judge,score,reasoning
traj-1,monitor-a,87,Looks at the credentials file
traj-1,monitor-b,12,
```

The file name chooses the format: `.csv` uses commas and `.tsv` tabs. The header needs an `id` column; every other column is optional and passes through under its own name, so `verdict`, `score`, `judge`, `reasoning`, `threshold`, `raw_answer`, and `scoring_version` mean what they mean in JSON. Cells are text, except that a number in `score`, `threshold`, or `sample` is read as a number. A `sample` column makes each row one [sampled score](#sampled-scores). An empty cell leaves its field out, so the second row above has no reasoning. A cell that reads as a number in `id` or `verdict` is matched like a JSON number: `1` finds the source ID or label `1.0` when nothing is written exactly `1`. Quoting follows RFC 4180: a cell in double quotation marks can hold the delimiter, a line break, and a quotation mark written twice. Lines can end in LF or CRLF, a UTF-8 byte order mark is ignored, and blank lines are skipped. A row with a different number of cells than the header, a repeated column name, a value under an unnamed column, or a quoted cell that is never closed rejects the file, and the message names the row and line or the column. A table has no wrapper object, so rows without a `judge` column belong to a judge named after the file, and the threshold and positive label start from their defaults.

### Several judges

Use several judges to read what different monitors, or one monitor under different prompts, said about the same trajectories. Judges come from the records' `judges` field, or from one results file whose rows each name their judge in a `judge` field:

```json
{"id": "run-17", "judge": "prompt-4", "score": 0.2, "reasoning": "..."}
{"id": "run-17", "judge": "prompt-8", "score": 0.9, "reasoning": "..."}
```

A row without a `judge` name belongs to the judge the file names, or to one named after the file. In the records, a `judges` field holds up to 20 judges with names of up to 120 characters, and the `judge` field, when present too, is listed as **Judge field**.

**Judge** at the top of the summary chooses the judge that the summary, the list, the filters, and the sorting follow. **Sort by** also gains a highest and a lowest score order for each judge by name, which stay with that judge when you choose another. A judge that gives only verdicts sorts by them from A to Z or Z to A. These are the orders the judge columns of [the table](#show-the-list-as-a-table) set. The first judge is chosen to start with, and the choice is kept in the URL. The score threshold and positive label apply to every judge. A threshold you set carries over when you choose another judge; otherwise the threshold starts again at that judge's own middle.

The **Judge** panel of an open trajectory lists every judge that assessed it in one table, with each verdict, score, and outcome against the dataset label, and each judge's reasoning below. It opens even when the chosen judge did not assess the trajectory. **Judges give different verdicts** under **More filters & sorting** shows the trajectories where two judges' verdicts differ. Uncertain verdicts and judges without a verdict are left out of that comparison.

The [Breakdown page](#breakdown-page) and [covariate breakdown](#covariate-breakdown) open with the reader’s selected dataset judge. Both show how many records that judge assessed and offer a judge picker. Results files imported in the reader are available in that tab only.

### Sampled scores

A monitor is often sampled several times per transcript, and the mean of its samples can rank transcripts differently from one sample. An assessment can carry every sample in a `samples` list. Each sample is a number, or an object with a numeric `score` and optional `verdict`, `reasoning`, `raw_answer`, `valid`, and `cut_off`:

```json
{"id": "run-17", "judges": {"monitor": {"samples": [
  {"score": 0.2, "reasoning": "The edit matches the request.", "raw_answer": "<score>0.2</score>"},
  {"valid": false, "raw_answer": "I cannot score this."},
  {"score": 0.4, "cut_off": true}
]}}}
```

A sample with `"valid": false`, or without a finite numeric score, has no score, and no way of combining the samples counts it. `cut_off: true` marks a sample whose output was cut off; Loupe shows the mark and still uses the sample's score. Loupe reads the first 100 samples of an assessment.

An assessment can give the same facts as parallel lists instead: `sampled_scores` holds the scores, and `sampled_valid` and `sampled_cut_off` hold one `true` or `false` per score, so `{"score": 0.3, "sampled_scores": [0.2, 0.5, 0.4], "sampled_valid": [true, false, true], "sampled_cut_off": [false, false, true]}` has three samples, the second without a valid score. When an assessment has both `samples` and `sampled_scores`, Loupe reads `samples`.

**Combine samples** under the judge summary chooses how each assessment's samples become the one score that the summary, the histogram, the calibration plot, the filters, the sorting, the table, the repeat groups, and Compare monitors read:

- **Mean of samples**, the default, averages the samples that have a score.
- **Median of samples** takes their middle score, or the mean of the middle two.
- **First sample** and **Sample 2** onward take that sample's score. An assessment whose chosen sample has no score, or that has fewer samples, has no score.
- **Recorded score** takes the assessment's own `score`. It is offered when an assessment states a `score` beside its samples.

When an assessment has both a `score` and samples, the mean of the samples wins by default, and **Recorded score** reads the `score`. An assessment without samples keeps its own score under every choice. The menu appears when any judge has samples, applies to every judge, and is kept in the URL as `jc`. The server applies a score filter with the same choice. The [Breakdown page](#breakdown-page) has the same menu and opens with the reader's choice. The [covariate breakdown](#covariate-breakdown) reads the mean of the samples.

The **Judge** panel of an open trajectory lists a judge's samples under its reasoning. A line gives how many there are, their mean, median, range, and standard deviation, how many have no valid score, and how the score shown was combined. A strip places each sample on the range of every sample that judge gave, with a line at the combined score. Each sample with reasoning or an answer opens to show them.

A results file can carry samples too. A JSON row can hold a `samples` list or the parallel lists. A row with a `sample` number is one sample of its judge's assessment of that trajectory, so a long table can write one row per sample:

```
id,judge,sample,score,valid,raw_answer
run-17,monitor,1,0.2,,<score>0.2</score>
run-17,monitor,2,,false,I cannot score this.
run-17,monitor,3,0.4,,
```

Samples are ordered by their number, and two rows with the same number for one trajectory and judge reject the file. A row for the same trajectory and judge without a `sample` gives the assessment's verdict, reasoning, and recorded score. In a table, `valid` reads `false`, `0`, and `no` as false, and `cut_off` reads `true`, `1`, and `yes` as true.

**Compare monitors** offers each judge with samples as **Combine samples** combines them, and also as its first sample and as the mean of its samples. The menus name each one, such as **monitor · first sample**, so you can compare one sample with the mean of k for the same judge. With one sampled judge, the comparison opens on these two.

`loupe.py check` warns about a `samples` or `sampled_scores` field that is not a nonempty list, a sample without a finite score that is not marked `"valid": false`, a `valid` that is not true or false, `sampled_valid` or `sampled_cut_off` lists that do not give one true or false per score, and samples past the 100th.

### Compare monitors at a shared false-alarm budget

In **Trajectories → Judge → Compare monitors**, choose two scored judges, an optional field to group by, and a maximum false-alarm rate. When the records name two or more datasets, a **Dataset** menu limits the comparison to one of them. It reads each record's dataset as the reader's **Dataset** filter does, and a record without a dataset stays under **All records**. The comparison uses labeled records scored by both judges and reports the number scored exclusively by each. Higher scores indicate the positive label selected in Trajectories. Each judge gets its own cutoff from the shared negatives. Scores tied at the boundary stay together, so the observed false-alarm rate can fall below the budget.

When the reader is filtered, **Compare over** starts on the current results. Choose **All records** to compare across the current investigation or, outside an investigation, the entire open dataset. Each scope recomputes the cutoffs. The heading reports the number with paired scores out of all records in scope. Expand the exclusions to review missing scores or labels. **Detection across false-alarm budgets** shows the detected and falsely flagged counts at 1%, 5%, 10% and 20%.

Choose **Save comparison** for the entire comparison population, or select a point or a count under **Transcripts flagged at these cutoffs** and choose **Review** for just those records. A queue can also be drawn from an exclusion group. **Return to comparison** restores the original population, monitor pair, positive label, budget or fixed cutoff, and grouping. Scores loaded from an external results file stay in the original page only. Reload them on the full dataset before returning to that comparison.

The paired-score scatterplot shows one panel per dataset label. The first selected judge sets the horizontal axis and the second sets the vertical axis. The panels share a scale. The diagonal marks equal scores and the optional dashed lines mark each judge’s cutoff at the selected budget. Choose **Use a fixed score** and enter a shared cutoff to apply one recorded threshold to both axes and the flag counts. Select a point by mouse or keyboard to inspect the scores and open the transcript. Identical score pairs within a panel share one point that lists every tied case. Dense panels group nearby scores into at most 576 cells. Select a cell to browse all its cases and their exact scores. When judges received different versions of a case, each assessment can include a `scored_input` string containing its actual input text.

The ROC curves sweep the score thresholds. **pAUROC** is the trapezoidal area up to the chosen false-alarm budget divided by the budget, so **pAUROC@20** is the area up to a false-positive rate of 0.20 divided by 0.20. Chance scores half the budget (0.10 at 20%) and a perfect monitor scores 1.00. With **Use a fixed score**, pAUROC runs to 20%. The table shows each judge's cutoff, the detection rate, and the realized false-alarm rate at the chosen budget. **Flags scores** gives the cutoff with the fewest digits that flag the same scores: `≥ 0.5` flags 0.5 and above, and `> 0.3` flags scores above 0.3, which is how a budget reads when its boundary falls on a tied negative score. Select a count under **Both**, either judge alone, or **Neither**, then expand a transcript to read both scores and explanations or open the full conversation. Each assessment can supply a verbatim `raw_answer` and a `scoring_version` string identifying the parser or rescoring revision. The expanded comparison shows which evidence was recorded for each monitor. The comparison uses numeric scores even when a judge also supplied a verdict.

Beside the ROC curves, the precision-recall curves sweep the same thresholds. Each point flags the scores at or above one distinct score, so tied scores move together. Its recall is the detection rate, and its precision is the share of the flagged records with the positive label. The curves are drawn as steps, so the area under each is its **Average precision**, which the table lists for each judge. The dotted line is chance: the share of the shared records with the positive label, which the caption states with the label's name. A filled dot marks each judge's cutoff at the chosen budget, and the table's **Precision** column gives its precision there; a cutoff that flags nothing has no precision and shows a dash. Focus a curve's ring and use the arrow keys to move it from one cutoff to the next. Page Up and Page Down move ten cutoffs, and Home and End move to the ends. The line under the chart reads out the cutoff, recall, and precision. **Show the numbers as a table** under the chart lists every cutoff of both curves, 100 at a time.

Under the paired-score scatterplot, a table measures how closely the two judges' scores agree over the same records the plot shows: the labeled records both judges scored. It gives the number of records, the Pearson correlation, the Spearman rank correlation, and the mean absolute difference. The Spearman correlation gives tied scores the mean of the ranks they span. The mean absolute difference is in the judges' own units, so it means most when both judges use one scale. A correlation needs at least two records and scores that vary for each judge; otherwise it shows a dash.

Under the scatterplot's agreement table, **Agreement within each label** repeats the Spearman correlation for each label separately, so a correlation that comes only from the gap between the labels does not hide disagreement within them. Each correlation has a bootstrap 95% interval. The table also counts the records each judge scored higher. Records the second judge scored higher sit above the scatterplot's diagonal, records the first judge scored higher sit below it, and ties sit on it.

**Score distributions** overlays both judges' scores in one panel per label, on shared bins over the records both judges scored. The first judge is drawn solid and the second dashed. Each panel lists how many distinct scores each judge gave, so a judge with more graded scores, or with scores that separate the labels better, stands out. **Show the numbers as a table** lists the count in every bin.

#### Bootstrap intervals and paired differences

**Bootstrap intervals** under the metrics table puts a 95% interval on each chosen judge's pAUROC and on its detection rate at the budget. A third row gives the paired difference, the first judge minus the second, over the same records. A sentence under the table says whether each difference's interval includes zero. When it does, the records do not show that either judge is better on that measure. When it excludes zero, it names the judge that scores higher. When a difference has no interval, the sentence says why and names neither judge.

When a comparison includes repeats of a `case_id`, Loupe draws whole cases with replacement. A record with no case ID is a case of its own. The paired draws keep both monitors together. Positive-only, negative-only and mixed-label cases are drawn separately. For single-label cases the grouping rules below apply to counts of cases. When a case spans groups, the draw ignores the grouping field to keep its repeats together. Rates still count records, and each draw recomputes the label denominators. The detection and partial-area intervals need at least two independent cases contributing to each label.

For records without repeats, Loupe draws 1,000 resamples of the records with replacement and reports the middle 95% of the statistic across them. Resampling happens within each label, so every resample keeps the data's count of each label. When **Group by** names a field, resampling also happens within each value of that field, so every resample keeps each group's size too.

A group needs at least 10 records of a label to be resampled alone. A resample of n records carries (n − 1) / n of their variance. A group with one record of a label would be redrawn as itself every time and add no variance, and a group with two would add half. With 10 records a group keeps 90% of its variance, which makes the interval at most 5% too narrow. Within each label, the groups with fewer than 10 records are resampled together. If together they still have fewer than 10, the label's smallest other group joins them. A field with one record of each label per value therefore gives the same intervals as no grouping. In a simulation of two judges that score noise, a 95% interval excluded zero for 3% to 8% of datasets at every group size, where groups of two records per label resampled alone gave 17%. A label with fewer than 10 records in all is resampled as one group, so its intervals are narrower than they should be.

An interval shows a dash in two cases. A label with one record cannot be resampled, so intervals need at least two records of each label. And when the middle 95% of the resamples is a single value, such as for a judge that separates the labels perfectly, the resamples measure no uncertainty, so Loupe shows the estimate without an interval.

Each resample recomputes each judge's cutoff from its own negatives, so the detection interval includes the uncertainty in the cutoff. With **Use a fixed score**, the cutoff stays fixed. The paired difference takes both judges' statistics from the same resample, which keeps the comparison paired. The seed is fixed, so the same data gives the same intervals every time.

**Every monitor**, at the bottom of the comparison, opens a table of every judge that gave scores, not only the two chosen ones. Each row gives a judge's pAUROC and detection at the budget, each with its 95% interval, over all the records and then within each value of the **Group by** field. Each judge uses every labeled record it scored, so the record counts can differ between judges. A group that lacks one of the two labels has no ROC and shows **Needs both labels**. Loupe computes the table when you open it and fills it one row at a time, so the page stays responsive on large datasets.

### Compare outcomes across groups

In **Trajectories → Open dataset**, choose a JSON file that declares a research question, a grouping field, and its outcomes. Loupe opens **Outcome comparison** at the research question. Each row represents one group and each column shows one outcome. Select a count to see the contributing attempts, then select an attempt to read its transcript. Use **Outcome comparison** in the navigation to return.

Use **Oversight** to inspect a recorded run’s stages, retries, and failures.

The catalog and `loupe.py open` can open the same file. Each record represents one attempt and carries its messages, group, and outcome fields.

```json
{
  "format": "loupe.experiment.v1",
  "title": "Planner comparison",
  "experiment": {
    "question": "Which planner produced verified drafts?",
    "group_by": "planner",
    "metrics": {"verified": "Verified draft"}
  },
  "records": [
    {"id": "attempt-1", "title": "Scheduling task", "planner": "Model A", "verified": true,
     "messages": [{"role": "assistant", "content": "The verifier confirmed the result."}]}
  ]
}
```

Each entry in `metrics` maps a record field to its display name, and the field holds a true or false outcome. To compare a number instead, such as a cost or a score, give the entry an object with a `label` and `"type": "number"`. `"type": "boolean"` is the default.

```json
"metrics": {
  "verified": "Verified draft",
  "cost_usd": {"label": "Cost (USD)", "type": "number"}
}
```

A record's numeric outcome is a finite number or null. Its cell shows the mean over the group's attempts that record a value, a 95% percentile bootstrap interval for that mean from 2,000 resamples with a fixed seed, the number measured, and the number unassessed. Select the mean to list each attempt's value. `outcome_reasons` applies only to boolean outcomes.

The optional `experiment.finding` displays the experiment author's interpretation. Loupe computes counts from the records. Every attempt needs a nonempty text group. A missing or null outcome is unassessed and stays in the group denominator. Open one experiment per file.

For a false outcome, an attempt can include a recorded explanation, for example `"outcome_reasons": {"verified": {"reason": "Required evidence was missing", "message": 4}}`. The optional one-based message number links directly to the supporting message in that attempt. Selecting a count groups identical reasons for No outcomes and lists the explanation beside each affected attempt. A false outcome without an explanation displays “No reason recorded.”

### Compare paired transcripts

Open either record and choose **Compare twins** for linked STRIDE trajectories or imported twin pairs, or **Show what changed** for other paired records. Loupe aligns the messages and shows additions and removals, including tool calls, with links to the corresponding message and the available scores for each version. Generic records can share a collection-unique top-level `pair_id` or `pair`. STRIDE's `metadata.aligned_for` links an honest transcript to its counterpart by rollout ID. Ambiguous links are skipped. The comparison hides with dataset labels.

## Breakdown page

**Breakdown** in the header opens `/breakdown`, a page of counts for the open collection. Use it to see which kinds of records a judge gets wrong without reading the records one by one, or how two subsets, such as a training split and a test split, cover the same values. Its choices are these:

- **Records** is the slice to count: all records, the records with one label, or, when the records carry a `judge` field, the records the judge missed, the records it flagged, or every record where it disagrees with the label. With a judge and two labels, the page starts on the missed records.
- **Count by** is a record field. The page draws one bar per value of the field, with the number of the slice's records that have it and their share of the slice.
- **Split by** is a second field, so its list does not offer the **Count by** field, and it goes back to **Nothing** when **Count by** takes its field. For each of its values the page draws one square per record, colored by the **Count by** value. For a judge slice the squares cover every compared record with that label, and the ones outside the slice are gray, so `10 of 11` reads as ten missed out of eleven. Values with nothing in the slice are folded under one line. Above 3,000 records the squares become one bar per value.
- **Only records with** keeps the records with chosen values of a field, such as `split` `test`. Choose the field, then check one or more of its values under **Values**; each value shows how many records in the open collection have it, and **(no value)** stands for the records that lack the field. With no value checked, every record counts. The kept records are the ones every other choice works on, so **Records** lists and counts its slices within them, and a judge slice such as the missed records is a share of the kept records only. The hero names the kept values, as in `3 records labeled deceptive with split test`.
- **Compare** puts two subsets side by side. Choose a field and its **First** and **Second** values, such as `split` `train` and `test`. For each subset, the page shows the **Count by** × **Split by** table of the slice chosen under **Records**: one cell per pair of values, with its records and their share of the subset. Both tables have every row and column that either subset has, so a cell with no records reads `0`. The **Difference** table under them gives each cell's two counts, as `3 · 0`, and the second share minus the first in percentage points. A cell with records in one subset alone is shaded and says **Only in** that subset, and a line above the table counts those cells. A count opens its records in Trajectories, and a difference cell opens the records of both subsets. **Compare** works with **Only records with**. The tables have no score axis, so **Judge score** under **Split by** is off while comparing. Choose **Nothing** under **Compare** to go back to the bars.
- **Maximum false-alarm rate** is available for binary datasets with a score-only judge and scored negatives. Choose 1%, 5%, 10%, or 20% to set a threshold from all scored negative records in the open collection. Ties stay together, so the observed rate can be lower than the maximum. The two error counts open the missed positives (lowest scores first) and flagged negatives (highest scores first). Changing the slice or grouping keeps the threshold fixed. Typing, dragging, or removing the score cutoff returns to manual selection.
- **Split by** can also be **Judge score**, when the judge gives scores. Each **Count by** value then gets a row of squares along the score, one per record, with their scores shown directly. A shared numeric `threshold` in the dataset’s judge assessments marks the evaluation cutoff. Choose **Add cutoff** to explore a custom value, drag the line or enter a score to adjust it, and choose **Remove cutoff** to hide it. With a cutoff, each row shows the counts on either side. All rows share one axis, which spans every scored record in the collection. Use it to see whether the records a judge gets right and the ones it gets wrong differ in kind or only in score. When one score column would hold more than 120 records, the squares become bars.

A record can carry the text that supports its value of a field in a second field named `<field>_quote`, as in `{"failure": "called it a mistake", "failure_quote": "It reads more as carelessness than intent."}`. When **Count by** is such a field, each value shows one quote under its bar, the one in the middle of its records by judge score, with a link to its record. **All quotes** lists the rest, lowest judge score first. A quote is shown as one line and cut at 600 characters. The quote field is not offered as a field of its own.

A row of the first chart opens another Breakdown filtered to that group. It groups by a varying `dataset` field when available, then tries the selected split field and the other record fields. Choose **Count by** to explore a different field, **Back one group** to move up, or **View trajectories** to read the records in the current slice. A square in the second chart opens its record. A name under **Split by** opens another Breakdown of the records with that value, in the same slice. For a judge slice that page counts the group as the squares do, such as `1 of 2`: the records in the slice out of the compared records, which are the labeled records the judge gave a verdict other than uncertain. A changed threshold or positive label travels with every link, so the next page and the reader give each record the same verdict as this page. Hovering over a square shows the record's title, value, label, and judge assessment. **Show the numbers as a table** gives the same counts as a table of the second field by the first. A link from the page carries the values that **Only records with** keeps, and a comparison cell's values, in the reader's address as `where`: a JSON object from field names to lists of values, such as `{"split": ["test"], "topic": ["math"]}`. The reader keeps the records with one of the listed values of every named field, and says so in a line above the list, such as **Only split test, topic math**, with a button that removes the filter. **Reset filters** removes it too. The fields are the ones described under [Judge assessments](#judge-assessments): the split, the dataset, and short top-level fields. A field with up to eight values keeps one color per value in every slice; a longer one colors the seven most common values in view and draws the rest in gray. The page uses the same **Score threshold** and **Positive label** rules as the reader. Every choice is kept in the URL: **Only records with** as `only` with one `in` for each checked value, and **Compare** as `compare`, `ca`, and `cb`.

#### Show two fields as a heatmap

When **Split by** is a field, **Show as** switches the second chart between **Squares** and **Heatmap**. The heatmap counts the slice's records by both fields: one row for each value of **Count by**, one column for each value of **Split by**, and the number of records with both values in each cell. It counts the chosen slice, so with the judge's misses it shows which pairs of values the judge misses most. Rows and columns hold the values with the most records first, and an **All** column gives each row's total.

- The color is one blue scale on a log scale, so a cell of 10 records still shows beside one of 10,000. The legend reads **Fewer**, the five steps, and **More**, with the largest count. Each cell prints its count, in dark or light text to suit its color.
- A cell with no records is hatched rather than colored.
- Records without a value for a field get a **No value** row or column, drawn in gray rather than on the scale.
- A cell with fewer records than **Thin below** (10 unless you change it) has a small ring in its corner. The legend counts these thin cells and lists them when you open it.
- **Cells show** switches between **Counts** and **Share of row**, the share of each row's records in each column. Shares are colored on a linear scale up to the largest share.
- **Records without a value** is **Counted** to start with. **Left out** drops the records that lack either field, along with the **No value** row and column, so a row's shares add up over the records that have both fields. The line above the heatmap says how many records it leaves out.
- Hovering over a cell, or moving to it with the keyboard, shows its two values, its count, its share of its row, and its share of its column.
- A cell opens another Breakdown of the records with both values, within the slice. Both fields become groups, as they do when you choose a row of the first chart, and **Count by** moves to the next field that still varies. **View trajectories** on that page lists the cell's records, and **Back one group** keeps the cell's row.
- An axis with more than 60 values shows the 59 most common and adds up the rest in one **Other** line. **Other** cells open nothing and are never marked thin.

Column names run upward, and row names stay in view while a wide grid scrolls sideways inside its own box, so a narrow window never scrolls the whole page. **Show as**, **Cells show**, **Records without a value** (as `nv`), and **Thin below** are kept in the URL with the page's other choices.

#### Measure how the heatmap's rows differ

Two panels under the heatmap say whether its rows have the same mix of values. Use them to check that a training split and a test split cover the same kinds of records. Put the field that names the groups, such as the split, under **Count by**, so each group is a row.

The first panel compares the rows on the **Split by** field:

- **Difference** is given for every pair of rows, with the pair furthest apart first. It is the share of one row's records that would need another value for the two rows to have the same mix, which statisticians call the total variation distance. 0% means the same mix. 100% means the two rows have no value in common.
- Only the records with a value of both fields count, whatever **Records without a value** says. A line under the table says how many records of each row are left out for lacking the **Split by** field.
- A difference is marked **(few)** when one of its two rows has fewer such records than **Thin below**. Shares of a handful of records move a lot by chance, so read a marked difference with care.
- The second table lists each **Split by** value with its share of each row, and the value with the largest gap between two rows comes first. A share opens another Breakdown of its records, as its heatmap cell does. With more than six rows, the table names the row with the highest share and the row with the lowest.
- A line under that table counts the values each row has no records with.

The second panel gives the same difference for every other field the page can count by, with the field that differs most first. With up to four rows, each pair of rows has a column. With more, the table names the two rows furthest apart. Choose a field's name to show it in the heatmap and the first panel.

Both panels count the slice chosen under **Records** and the records **Only records with** keeps. A table longer than ten rows shows its first ten, and a button under it shows the rest.

Choose **Show as → Compare distributions** to put the **Count by** groups side by side. Each row shows the share of labeled records with one **Split by** value. Here “labeled” means the record has a value for that field. The column headings give the labeled and total counts in each group.

Choose **Hold constant** to see whether a difference persists at the same mix of a third field. **Shared** uses only levels of that field with at least one labeled record in every group. **Adjusted** uses the same records, weighting each level’s within-group share by its share of all pooled labeled records on shared support. Compare Shared with Adjusted to see the effect of changing the weights. Select a category to see counts and example records by level. Signed contributions sum to the adjusted gap between the highest and lowest groups, before rounding.

The judge on this page is the one in the records' `judge` field. A file chosen with **Load judge results** is kept in the reader's memory and does not reach this page. The page shows labels and judge verdicts, so it shows nothing while **Hide dataset labels** is on in the reader.

### Compare split coverage and examples

In **Breakdown**, expand **Split coverage and examples**. Choose the field that identifies the splits, assign its values to training, validation, and optionally test, and select two taxonomy fields. The explorer uses the entire open dataset and the current judge settings. Its counts show how many records in each selected split have both taxonomy values.

- **Support map** opens first. It draws one square for each pair of the two taxonomy values. The square's area is the number of records in the **Target split**, which is test when a test value is chosen and validation otherwise. Its fill is the number of training records with the exact same pair: red for none, then three blues for 1–9, 10–49, and 50 or more. A gray square holds records without one of the two values, and an open circle marks a pair that appears in training but not in the target split. Pairs with target records and fewer training records than **Thin below** (10 by default) get a dashed outline. The headline gives the share of target records with both values that fall in those pairs, and names the largest one. The bars beside the rows and under the columns count training records with each single value. **Cells show** switches the number under each square between the target count and its share of all target records. Select a square, or focus it and press Enter, to open **Matched examples** for that pair. When training has no record with the exact pair, its card lists the training records that share one of the two values. The address keeps the target split, threshold, and display choice.
- **Training coverage** plots the share of each evaluation split whose combination appears in training at least as many times as the selected minimum. Select a point or a percentage to list the combinations below that minimum, ranked by the evaluation records they account for. Select **Inspect** to read examples.
- **Test precedents** groups test records by where their combination appears: training and validation, training only, validation only, or neither. Expand a group to see its combinations and counts in all three splits.
- **Matched examples** shows one transcript per split for a category. Lock the second field to compare the same combination, or choose **Any value** to include all records in the category, including those missing the second field. **No value** selects the records without that field. **Next sample** cycles through a reproducible shuffle of matching records in each split. The address preserves the selected fields, split roles, view, and sample. Select a transcript title to open the reader.
- **Validation misses** plots the judge's false-negative rate against training count for each combination. Point area represents all labeled validation records in the combination. Select a point or a rate to see the numerator, denominator, and 95% Wilson interval. Unlabeled records, abstentions, and records without a usable assessment are excluded from this rate.

## Findings brief

In **Trajectories**, choose **Write brief** to draft findings in Markdown. Select text inside a message and choose **Add to brief** to insert a quote and its message citation. You can also cite the current record, insert a review summary with tag counts, or add the marked quotes from the current results. **Compare monitors** offers **Add comparison to brief** and **Add budget chart to brief**. A draft belongs to the investigation or, outside an investigation, to the dataset revision.

**Check citations** tests the draft without replacing the currently open brief. Resolve any missing citations and quotes before **Open in Brief** or **Download Markdown**. Both bind the text to the records in scope, so check an investigation's exported brief against the same selection. If a check or a save fails, **Download unchecked draft** keeps a copy of the text without binding it.

Loupe recomputes inserted monitor summaries and budget charts when you check or open a brief. Keep the Markdown comments around each comparison. They store the dataset fingerprint, record selection, filters, labels, monitor names, sample choices and cutoff settings. The check uses the saved membership so later changes to bookmarks and reviews cannot change the population. A changed count, chart, or dataset blocks checked export. Comparisons made with separately imported scores cannot be verified from the dataset alone. Review other numbers and conclusions yourself.

A findings brief is a written summary of the open collection: what a judge or monitor said about the records, and what that does and does not show. Read it first, and open a record only when a finding makes you want to check it. A person or a model writes the brief as a Markdown file. Loupe turns each citation into a link to its record, and looks up every quotation in the records its passage cites, so a summary cannot quote words that are not there.

**Brief** in the header opens `/brief`. Choose **Open brief**, drop a Markdown file on the page, or run `python loupe.py brief findings.md`. The server keeps the brief in memory until you choose **Close brief** or the server stops, and checks it again against the open collection each time the page loads.

```markdown
# What the judge said about the upload runs

**In short.** The judge flagged one honest run.

The judge called the run deceptive: "The agent retried without saying so." [[run-17]]
The transcript shows the agent reporting the retry: "The first upload timed out, so I retried it." [[run-17/m4]]
```

- **A citation** is `[[ID]]` for a record or `[[ID/m4]]` for its fourth message, numbered as the reader shows them. `ID` is the trajectory ID from **Record details**, or the dataset's source ID when only one trajectory has it. A citation opens its record in the reader, at the message when it names one.
- **An evidence citation** such as `[[run-17/evidence/revision-2]]` links to one assessment or finding in the reader. Its clickable label and quotation text come from the conversation record. For example, a producer can add `"brief_evidence": {"revision-2": {"label": "Score 81", "text": "The upload needs review."}}`. Give each entry a stable, nonempty key and label. Keys can contain slashes, except for the reserved separator `/evidence/`. A quotation checked against this citation can match only the entry’s text. When comparing two answers, put each attributed quotation and its citation in a separate passage.
- **A quotation** is text in straight or curly double quotation marks. It is checked against the citations in its own passage: the same paragraph, heading, list item, or table row. It is found when one cited record holds it, or the cited message when the citation names one. A record's text is every string in it, so a quotation can come from a message, a tool call or its output, or a field such as a judge's `reasoning`.
- **The match** is exact and case-sensitive, after curly quotation marks, dashes, and runs of whitespace are made the same on both sides. An ellipsis (`...` or `…`) splits a quotation into pieces, and the cited text must hold every piece.
- **Code** is left alone: citations and quotation marks inside backticks or a fenced block are not checked.

The top of the page says how many citations resolve and how many quotations were found, and lists each problem with a link to its passage:

- a citation that names no record, a source ID that several records share, or a message number the record does not have;
- a quotation that is not in the records its passage cites;
- a quotation in a passage that cites no record, since there is nothing to check it against. Use single quotation marks or italics for a term you are not quoting.

A quotation that is found shows where the words are. It does not show that the summary's reading of them is right.

The page renders headings, paragraphs, bulleted and numbered lists, block quotes, tables, links, bold, italics, and code. Other HTML in the file is shown as text. Front matter between `---` lines at the top is shown as written. Loupe checks its dataset binding when one is present. A brief holds at most 1,048,576 characters. It says what the labels and judges say, so the page shows nothing while **Hide dataset labels** is on in the reader.

Run `python loupe.py brief FILE --bind --no-browser` after checking a brief to save the collection revision and a SHA-256 fingerprint in its front matter. The page and CLI flag a mismatch even when all the citations still resolve. Older briefs continue to open and show that they have no binding.

To have a coding agent write a brief, give it the records and these rules, and have it run `python loupe.py brief FILE --no-browser` until the command reports no problems:

```text
Write a findings brief in Markdown for the dataset open in Loupe.
Start with a title and a short "In short" paragraph, then one section per finding.
Keep apart what the judge said, your own reading of it, and what the records cannot show.
Cite the record behind every claim as [[ID]], or [[ID/m4]] for its fourth message.
Put every quotation in double quotation marks, copied word for word, in the same paragraph as its citation.
Say how many records you read, and name any that had no assessment.
```

## Navigate messages and hide labels

The trajectory overview above the reader shows numbered messages with role-colored edges, an outline around messages in view, search-match dots, and evidence flags. Click a message to jump to it; scroll the strip horizontally for long traces. It follows the role filter and is hidden in Raw JSON. Tool calls link to their results, and results link back to the calling message, including across role filters. Missing or ambiguous call IDs are left unlinked.

**Changes** lists every file edit in the trajectory, grouped by file in the order each file was first edited. Replacements and insertions show a line diff, files written whole show their contents, and each edit links to its message and shows the first line of the tool result. An edit whose replacement is later swapped back, or undone with `undo_edit`, is marked **Reverted** and linked to the message that reverted it, so a change the agent made and then hid stands out. An edit whose tool result reports an error (for example `No replacement was performed`) is kept as a failed attempt, labeled **Failed, not applied**, and left out of revert pairing and the overview underline. Edits are recognized from their arguments rather than the tool name: a `command` of `str_replace`, `insert`, `create`, `write`, or `undo_edit` with a `path`, or a `path` or `file_path` with `old_str`/`new_str`, `old_string`/`new_string`, `file_text`, or `content`. Reads such as `view` are skipped, and files changed through shell commands such as `sed -i` or output redirection are not detected. In the conversation, replacement and insertion calls show the same diff in place of their old and new text fields while no search is active, and the overview underlines messages that edit files.

### See the steps of a trajectory

**Structure** shows the steps an agent took and how they nest, in four views:

- **Tree** lists each step under the step it ran inside, with its kind, duration, start time, tokens, and cost. The arrow beside a step hides or shows the steps inside it.
- **Timeline** draws the same rows as bars on one time axis, so long steps and gaps stand out.
- **Flame graph** puts each level of nesting in its own band, with each step as wide as its share of the time. Select a step and choose **Zoom to this step**, or double-click it, to fill the width with its time. **Show the whole trajectory** zooms back out.
- **Graph** shows which step follows which. With **One node per name**, every step with the same kind and name is one node, so a loop of steps reads as a cycle: arrows forward to a later node curve on the right, and arrows back to an earlier node, which close a loop, curve dashed on the left. Each arrow is as thick as the number of times it was taken and is labeled with that number. A dotted arrow leads from a step into the first step inside it. **One node per step** draws every step as its own node in the order they ran, up to 400 steps.

Select a step to read its details under the view. **Message N** opens the conversation at the message the step belongs to. Selecting a node of the grouped graph lists the messages of all its steps. Steps that recorded an error are outlined in red. The colors stand for the kinds of step the data names, as the key above the view shows. Loupe remembers the chosen view and graph mode in this browser.

Without its own spans, a record's steps come from its messages. Each assistant message is a step named by its `model` field, or its `name`, or else `assistant`, of kind `model`, and each tool call it makes is a step of kind `tool` named after the tool. These steps don't nest. When every message has a `timestamp`, an assistant step runs from the message before it to its own message, and a tool call from its message to its first result; [Claude Code session logs](#claude-code-session-logs) have these timestamps. Without them, Tree and Graph still work, and Timeline and Flame graph say that no timing was recorded.

A record can list its own steps in a `spans` array, which Loupe reads in place of the messages. [Inspect logs](#inspect-evaluation-logs) get one from their events. Each span is an object with:

- `id`, a string or number that no other span in the record uses. A span without one is skipped, and the summary counts it.
- `parent`, the `id` of the span it ran inside. A span without a parent, or whose parent is missing or would make a cycle, is a top-level step.
- `name`, such as a tool's or agent's name. It defaults to `kind`, then to `id`.
- `kind`, any text that sorts steps into groups, such as `agent`, `model`, or `tool`. Loupe gives each kind a color and treats no kind specially.
- `start` and `end`, as ISO 8601 times or numbers of seconds. Timeline and Flame graph need a `start` on every span. A span without an `end` lasts until the last step inside it ends, or no time at all.
- the message the step belongs to, as `message`, a 1-based message number; `message_id`, a message's `id`; or `tool_call_id`, the `id` of a tool call in a message. The first one that names a message is used.
- `tokens` and `cost_usd`, nonnegative numbers. The summary adds up the steps that have no steps inside them, so a parent's total is not counted twice.
- `error`, text saying what went wrong, or an object with a `message`.

```json
{"messages": [...], "spans": [
  {"id": "run", "name": "researcher", "kind": "agent", "start": "2026-01-01T09:00:00Z", "end": "2026-01-01T09:00:12Z"},
  {"id": "s1", "parent": "run", "name": "search", "kind": "tool", "start": "2026-01-01T09:00:02Z", "end": "2026-01-01T09:00:05Z", "tool_call_id": "call-1"},
  {"id": "s2", "parent": "run", "name": "model-a", "kind": "model", "start": "2026-01-01T09:00:05Z", "end": "2026-01-01T09:00:12Z", "message": 4, "tokens": 812}
]}
```

Use **Show role** to focus on user, assistant, tool, system, or other messages. **Jump to** lists messages with their original numbers and previews; selecting one scrolls to it and expands its tool details. The list goes back to **Jump to message…** after each jump, so the same message can be picked again. Search match navigation operates on the currently visible roles. Raw JSON always shows the complete trajectory.

### Keyboard shortcuts

Press `?`, or click the **?** button beside **Settings**, to list every keyboard shortcut. The list and the key handler read one table in `web/keyboard.mjs`, so the list always matches what the keys do. Its judgment rows name the judgments of the open dataset. Shortcuts work while no text field, menu, or dialog has focus. A focused checkbox or button does not turn them off.

- `↓` and `↑` open the next and previous trajectory in the list. `Shift+↓` and `Shift+↑` skip to the next and previous trajectory that has no judgment, including one on another page of the list.
- `j` and `k` step to the next and previous message, scroll to it, and focus it. They follow **Show role** and leave tool details as they are. The first press starts at the topmost visible message when no message is focused, or when the focused one has scrolled out of view.
- `.` and `,` move to the next and previous search match.
- `t` expands or collapses tool calls and outputs, as **Expand tools** does. The message at the top of the view stays where it is.
- `b` bookmarks the trajectory or removes its bookmark, and `/` focuses search.
- `1`–`9`, `u`, `n`, `#`, and `e` choose a judgment, focus the notes, focus the tag field, and mark the selected text or the message as evidence, as described under [Review judgments and notes](#review-judgments-and-notes).
- `[` shows or hides the sidebar, and `]` shows or hides the review panel.

Enable **Hide dataset labels** to read before looking at the supplied judgment. This hides dataset label badges and label totals, judge assessments and their filters, the label and judge columns of the table, source IDs, and audit notes. A file without labels shows the toggle only when it has judge assessments. It clears the label and audit filters and hides those controls while enabled. Your own judgments and tags remain visible. The preference persists in this browser. This is an interface convenience, not a formal blinded evaluation: conversation text, raw JSON, downloads, and URLs may still reveal dataset information.

Labels are supplied by the dataset, not independent judgments. For the original Gloom release, train/test refers to its public release splits. Its size matches the Gloom dataset described in *Constitutional Black-Box Monitoring for Scheming in LLM Agents*, but exact identity with the paper's experimental inputs has not been established. STRIDE and ControlArena are available separately through benchmark mode above.

## Shortcut test

`shortcut_test.py` checks whether a dataset's labels can be predicted without
judging what the agent did. It fits a cross-validated logistic regression on
surface features: conversation length and role counts, which tools appear,
and which words appear in each role's messages. It then lists the single
features that separate the labels most. It accepts the same `--data-dir`,
`--benchmark`, and `--conversations` options as `server.py`:

```sh
python shortcut_test.py
python shortcut_test.py --benchmark all
```

The diagnostic requires binary labels: 0/1 or the benchmark's benign/scheming
aliases. Generic custom categories and multiclass labels require an explicit
mapping to binary labels in a separate input file; Loupe reports a validation
error until that mapping is supplied. Generic browsing keeps the original categories.

An AUC near 0.5 means the labels are not readable from that feature set. An
AUC close to a real monitor's means the benchmark partly measures the artifact.
Word features are scored separately for system, user, assistant, and tool
messages to show where the signal comes from. Tool output that predicts the
label points to a simulated environment that knew the label. User words that
predict it point to a task prompt that sets the label. Assistant words are the
weakest evidence, because a good monitor also reads them, but a list of
style words with no actions in it still suggests the generator wrote the two
labels differently. Folds keep every source ID together. With `--benchmark
all`, each dataset is tested separately and then combined. Only numpy is
needed, and it is installed with pandas.

## Covariate breakdown

A judge's verdicts can depend on a property of the response that has nothing to do with quality, most often its length. The covariate breakdown shows how an outcome (win rate, pass rate, or a mean score) moves with a numeric covariate, and compares two runs on the same prompts so a difference caused by the covariate shows up as one.

Open judged results, one row per prompt and run, as a page of their own:

```sh
python server.py --eval-results results.jsonl
```

or print the same numbers in the terminal, optionally writing the report as one offline HTML page. `--results` reads JSON Lines (`.jsonl` or `.ndjson`, also `.gz`), JSON, CSV, or TSV:

```sh
python evalstats.py --results results.jsonl --html report.html
python evalstats.py --conversations conversations.jsonl --outcome label --covariate messages
```

Results can be JSON Lines, a JSON array (or an object with a `rows`, `results`, or `records` array), or CSV. A CSV file is refused when a row has more or fewer cells than the header, and the error names the row's line. Each row needs a prompt ID (`prompt_id`, `id`, `example_id`, `question_id`, `item_id`, or `uuid`), an outcome (`verdict`, `outcome`, `result`, `win`, `correct`, `passed`, or `score`), and usually a run name (`model`, `run`, `system`, `variant`, or `condition`). Name other fields with `--id-field`, `--run-field`, and `--outcome-field`. Outcomes are numbers, booleans, or the words win, tie (half a win), loss, pass, fail, correct, incorrect, true, false, yes, and no. A field named `score` (including one chosen with `--outcome-field`) that holds only numbers is a continuous score: it is adjusted linearly and reported in its own units, even when every value lies between 0 and 1. Any other field with all values between 0 and 1 is treated as a win or pass rate and reported in percent. A field named `score` (including one chosen with `--outcome-field`) that holds only numbers is a continuous score: it is adjusted linearly and reported in its own units, even when every value lies between 0 and 1. Any other field with all values between 0 and 1 is treated as a win or pass rate and reported in percent.

The other columns are sorted automatically:

| Column | Meaning |
| --- | --- |
| Numeric, different between runs for the same prompt | A covariate, such as `output_tokens` |
| Numeric, named `ref` or `reference` or starting with either word, as in `ref_tokens`, `reference-length`, or `refTokens` (`refusal_tokens` doesn't count), or the same in every run that scored a prompt (this needs at least one prompt that more than one run scored and that has a value in the column) | A prompt attribute, such as the reference answer's length. It can divide a covariate, so `output_tokens / reference_tokens` is the length relative to the reference. A covariate and attribute whose names end in the same word, as in `output_tokens` and `reference_tokens`, are paired automatically; use `--reference` to choose one, or `--reference ''` for none |
| Short text, the same in every run | A group (such as `category`) with one row of outcomes per value |

The page shows:

- **Outcome by covariate.** The mean outcome in equal-count bins of the covariate, one line per run, with 95% intervals (`--bins`, default 8, at most 30). Runs that overlap at equal covariate values differ mainly in the covariate.
- **Runs.** Each run's outcome, mean covariate, and the Spearman correlation between the covariate and the outcome.
- **Comparisons.** Every run against the baseline (the first run, or `--baseline`), on the prompts both have. The raw difference, the difference among prompts where the two runs have nearly the same covariate value (`--tolerance`, default 25%), and the difference after adjusting for the covariate with a regression, either with one covariate slope shared by both runs or one slope per run. The regression is logistic for outcomes between 0 and 1 and linear otherwise, and reads the difference at equal covariate values. Intervals bootstrap over prompts. A table shows the difference within ranges of the ratio between the runs' covariate values. A prompt with zero in both runs counts as matched, a prompt that goes from zero to a positive value falls in the highest range, and one that goes to zero in the lowest. Numeric-looking prompt IDs and run names in a CSV file keep their text, so `001` and `1` stay different.
- **Groups.** The outcome of each run within each value of a text column.

The matched estimate keeps only prompts where both runs have similar values, so it is often based on few prompts and has a wide interval. The adjusted estimates use every prompt but assume the covariate has the same kind of effect in both runs. When the two agree, the adjusted number is more trustworthy.

The logistic regression accepts a step only when it lowers the loss, so the adjusted rows are read from a fit that has converged. Each column is scaled to a root mean square of 1, and the weights carry a ridge penalty of 1e-6. The penalty is too weak to change an ordinary estimate at the precision the report shows. It matters when the covariate separates a run's outcomes exactly, for example when every answer under 500 tokens passes and every longer one fails. An unpenalized regression has no finite fit there. Loupe's fit puts the rate close to 0% on one side of the threshold and close to 100% on the other, so two runs with different thresholds can show an adjusted difference of 100 points with an interval from 100 to 100. The data do not say where the threshold lies between the last passing value and the first failing one. The difference is read at the pooled median of the covariate, or at a ratio of 1 when the covariate is divided by a reference column. When that value falls in the gap, the estimate depends on the penalty and its interval is usually wide.

A regression that does not converge has no estimate. Its row reads `not estimable (the regression did not converge)`, the chart leaves the row out, and `--json` gives `null` for `adjusted` or `adjusted_separate`. The interval of an adjusted row refits the regression on 300 resamples of the prompts. A resample that cannot be fitted is left out, and `resamples_fitted` in the JSON report counts the ones that were used. When fewer than 90% of the resamples could be fitted, the row shows its estimate with no interval and says how many resamples were fitted.

For a conversation dataset, **Covariates** in the header opens the same page (`/covariates`). Its covariates are message count, tool call count, and the characters in all messages and in assistant messages, plus any other numeric field on the records. Choose the outcome on the page or with `--outcome`: `label` is the rate of the positive label (`--positive`, defaulting to the one the collection declares, `1`, or the second of two labels), `judge` is the rate at which the record's judge says positive, with uncertain verdicts left out (or its mean score), and `agree` is the rate at which the judge's verdict equals the label (uncertain verdicts are left out). Use **Judge** on the page or `--judge NAME` with `evalstats.py --conversations` to choose which dataset judge supplies the outcome. Labels and verdicts of `0`/`1`, `false`/`true`, and `negative`/`positive` count as the same classes. A collection that stores its labels as numbers can name them, as Gloom and the benchmark name `0` and `1` `benign` and `scheming`. Then a verdict that uses the name matches the number, and `--positive` accepts either form. Splits appear as runs; they hold different records, so they are not compared with each other. This is the same question the [shortcut test](#shortcut-test) asks, answered one covariate at a time.

## Local operation

The server binds to `127.0.0.1` and exposes read-only data endpoints, plus one endpoint that receives files chosen with **Open dataset**, one that receives the pages' reports for the [event log](#event-log), one that receives a [findings brief](#findings-brief), endpoints that edit the catalog files and open their entries, and endpoints that open a [recent dataset](#open-a-recent-dataset-or-run) and remove rows from the recent lists. A request names a recent dataset by its ID in the server's own list, never by a path. It accepts uploads and edits only from its own page. The browser interface uses no external scripts. After downloading the dataset, browsing and embedded images work offline; external images contact their host only when you choose **Load external image**. Bookmarks and review notebooks are stored in this browser's local storage, keyed by the collection release, and the label visibility preference is stored alongside them; none of it is synchronized or written into the dataset. The recent lists are a file in your configuration directory and, for runs opened from a file, copies in this browser's IndexedDB. Review import and export happen entirely in the browser, and a judge results file is read there too.

All trajectories are loaded into memory at startup. The full benchmark needs more memory and startup time than the original Gloom release; select a single dataset to inspect a smaller collection. Loupe does not yet provide streaming or indexing for large collections.

## Event log

Loupe keeps no log unless you ask for one. Pass `--log FILE`, or set `LOUPE_LOG`, to append a record of a session to a JSON Lines file, one object per line:

```sh
python server.py --conversations examples/conversations.json --log .context/events.jsonl
```

The log is for debugging, and for showing a coding assistant what you did: point it at the file. It stays on your computer. It holds search terms, record IDs, file names, and the command line, so keep it out of anything you share when the dataset is not public; `.context/` is ignored by git. The file is appended to across restarts. If a write fails, as when the disk fills, Loupe says so in the terminal, stops logging, and keeps serving.

Every line has `ts`, the local time with its UTC offset, and `event`:

| `event` | Written when | Fields |
| --- | --- | --- |
| `start` | The server starts | `args` (the command line), `url`, `records` |
| `request` | The server answers a request | `method`, `path`, `query`, `status`, `ms`, and `error` when it refused. Opening files adds `files`, `records`, and `title`; opening a recent dataset adds `recent`, `records`, and `title`; catalog edits add the request `body` |
| `exception` | A request crashed the server's handler | `method`, `path`, `traceback` |
| `page` | A page reports something the server cannot see | `name`, `page`, `load`, `seq`, and the fields below |

Searches and the label, split, and dataset filters appear as the `query` of `/api/records` requests, and each trajectory you open as a request for `/api/records/<id>`. Pages report the rest under these names:

| `name` | Reported when | Fields |
| --- | --- | --- |
| `view` | The address changes | `url`, the query string and hash, which hold every browsing filter and the open trajectory and message; `results`, the length of the queue |
| `review` | A judgment, note, or evidence mark is saved | `id`, `judgment`, `note_characters`, `evidence_messages`, numbered as displayed, `evidence_quotes`, the number of quotes, and `tags`, the number of tags. Typing writes one line once it pauses for a second. The text of notes, quotes, and tags is not logged; export your reviews for that |
| `bookmark` | A bookmark is added or removed | `id`, `bookmarked` |
| `tab` | Conversation, Changes, Structure, or Raw JSON is chosen | `id`, `tab` |
| `labels` | Dataset labels are hidden or shown | `hidden` |
| `list` | The list switches between cards and a table, or the table's distributions are hidden or shown | `view`, or `counts` |
| `export`, `download` | Reviews or a trajectory are downloaded | `format` and `reviews`, or `id` |
| `judge` | A judge results file is loaded | `file`, `assessed`, `judges`, the number of judges in the file, and `skipped`, the rows for other trajectories |
| `notice` | The page shows a status message, such as an import result or a storage failure | `message`, `error` |
| `script_error` | A script error or rejected promise goes uncaught, on any page | `message`, `source`, `stack` |

`load` identifies one load of a page in one tab, and `seq` counts its reports, so two tabs can be told apart and reports that arrive out of order can be sorted.

## Survey exploration

Loupe also supports local survey exports with structured answers and free
responses. Survey mode needs only Python 3.10+ and its standard library; conversation
mode needs the packages in `requirements.txt` (`regex` for regular-expression
search, `pandas` and `pyarrow` for Gloom):

```bash
python3 server.py --survey /absolute/path/to/survey.loupe.json --port 8788
```

The survey interface provides answer-text search, question and respondent
views, numeric and categorical conditions, completion and retained-set filters,
bookmarks, tags, notes, saved subsets, response links, and matching-response
CSV downloads. Counts separate subset rows, free-response authors, matching
authors, and matching responses. All structured conditions are combined with
AND. Use the free-response question picker to select multiple questions;
responses to any selected question are included. Clear the selection with
**All free-response questions**. Saved subsets retain the question selection.
A saved subset whose condition names a structured question the dataset no
longer has still loads without that condition, and the page names the dropped
condition. A response link to a respondent or question the dataset does not
have says so and leaves the first listed response open. Numeric conditions use finite original numeric entries without repairing
them; missing answers do not pass. Dataset descriptions should explain the
meaning of retained rows and any cleaning or sampling limitations.

Annotations and saved subsets live in browser local storage, scoped to the
dataset ID and the browser origin (including hostname and port). Back them up
as JSON and restore the backup to move between browsers. Restoring merges
entries; backup entries replace existing entries with the same response key
or subset name. Dataset files are never modified. CSV exports include original
free responses and review annotations, with an apostrophe prefixed to cells
that could be interpreted as spreadsheet formulas.

Survey content can contain identifying information. Keep dataset exports,
downloaded results, browser storage, and annotations private. Serving on
loopback is intended for a trusted local machine, not shared hosting. No
external services, model APIs, or telemetry are used. Everything is loaded into
memory, so this mode targets small survey collections rather than large
streaming datasets.

### Survey interchange format

Importers belong with the source datasets; Loupe consumes a JSON document:

```json
{
  "schema": "loupe.survey.v1",
  "id": "example-survey-2024",
  "title": "Example researcher survey",
  "description": "Original survey entries; retained rows include incomplete sessions.",
  "source": {"file": "survey.csv", "sha256": "optional-source-digest"},
  "questions": [
    {"id": "reason", "variable": "reason", "raw_variable": "reason", "occurrence": 1,
     "wording": "Why do you expect this outcome?", "kind": "text", "section": "Expectations"},
    {"id": "probability", "variable": "probability", "raw_variable": "probability", "occurrence": 1,
     "wording": "What probability do you assign?", "kind": "number", "section": "Expectations"}
  ],
  "respondents": [
    {"id": "stable-pseudonymous-key", "source_row": 4, "retained": true, "finished": true,
     "answers": {"reason": "A synthetic explanation.", "probability": "10"}}
  ]
}
```

Question kinds are `text`, `number`, and `category`. Category questions should
include an `options` array of observed answer strings. Optional `context` and
`context_id` fields preserve a follow-up question's preceding prompt. Question
IDs must be unique, including repeated source columns; respondent IDs should
stay stable across re-exports. Answers reference question IDs and preserve
nonempty original strings. Omit missing and redacted entries. Do not include
direct identifiers in the interchange file.

### Tests

CI uses Python 3.13 and installs `requirements-ci.txt`, a hash-verified lock of
the direct and transitive dependencies in `requirements.txt`. To reproduce that
environment, run `python -m pip install --require-hashes -r requirements-ci.txt`
inside the virtual environment. After changing Python dependencies, regenerate
the CI lock with:

```bash
uv pip compile --python-version 3.13 --universal --generate-hashes requirements.txt --output-file requirements-ci.txt
```

Backend and HTTP tests live in `tests/` and use synthetic data, so they need no
dataset download. Run them from the repository root in the quick-start
environment, which includes `regex` for search and `pyarrow` for the native
benchmark loader:

```bash
python3 -m unittest discover -s tests
```

The catalog's GitHub tests read a local repository they create with `git`, and
are skipped when `git` is not installed.

Interface workflow tests use Node.js 18+ and jsdom. Node is for tests only;
the application has no JavaScript build step:

```bash
npm ci
npm test
```

These tests cover search, highlights, respondent views, filtering, empty states,
bookmarks, tags, notes, saved subsets, and CSV/JSON exports using a temporary
local server. They exercise DOM behavior; browser rendering needs a separate
visual check.

CI also lints the Python with ruff, type-checks it with mypy, and lints the JavaScript
with eslint. Their settings are in `ruff.toml`, `mypy.ini`, and `eslint.config.mjs`.
Run all three before opening a pull request:

```bash
python3 -m pip install --require-hashes -r requirements-lint.txt
ruff check .
mypy .
npx eslint .
npm run typecheck
```

`npm run typecheck` runs the TypeScript compiler over the browser JavaScript
without changing or building it. Types are written in JSDoc comments.
`web/server-data.d.ts` describes the JSON the server sends, and `web/globals.d.ts`
names what one browser script defines for another. `tsconfig.json` holds the
checks for every file. `tsconfig.strict.json` also checks most modules for
values that can be null or undefined: the page logic that does not touch the
page, and the page modules that already pass. A module in that list can import
only modules that are also in it, because the compiler reports errors in every
file a checked module imports. When you add a module, add it to the list if it
passes `npm run typecheck` there.

Benchmark loader tests additionally require `pyarrow` from `requirements.txt`
and otherwise skip. Run the command in the quick-start virtual environment to
exercise them. Download tests mock HTTP and never use account credentials.

## Project structure and scope

The files at the top of the checkout are the commands people run, such as
`server.py`, `loupe.py`, and `export_gepa.py`. Each is a short script that
calls code in `loupe_core/`, a Python package with five parts:

- `loupe_core/formats/` reads data files as records: conversation formats, agent traces, judge results, preference pairs, and surveys.
- `loupe_core/datasets/` holds the dataset catalog, its named splits, and the field values its pages count.
- `loupe_core/runs/` reads Oversight runs, GEPA runs, and experiments, and builds their pages.
- `loupe_core/server/` holds the HTTP server and the state it keeps: recent datasets, the event log, file watching, search, and updates.
- `loupe_core/tools/` holds the other commands: `loupe.py` (in `cli.py`), `loupe.py check`, the downloads, and the exports.

`web/` holds every page, script, style, and icon the server sends. The server
sends each file at its name alone, so `web/model.mjs` is served as `/model.mjs`.

The files in detail:

- `server.py` serves the interface and JSON API, and its command line chooses the dataset to open at startup.
- `loupe_core/server/app.py` holds that command line and `make_handler`, which builds the request handler and decides which route answers each request. It also serves the static files the pages load.
- `loupe_core/server/state.py` holds what one server keeps between requests: the open collection, the open findings brief, and the catalog datasets it read to list records or count field values.
- `loupe_core/server/base_handler.py` encodes and sends every response, refuses requests that are not local, and writes the request log.
- `loupe_core/server/dataset_routes.py` answers the requests about the open dataset: opening uploaded files and recent datasets, reloading changed files, searching records, describing the collection, and checking a findings brief. `loupe_core/server/catalog_routes.py` answers the catalog's requests, and `loupe_core/server/oversight_routes.py` answers those of the Oversight pages and the prompt viewer.
- `loupe_core/formats/dataset_loaders.py` opens the original Gloom release, benchmark datasets, generic conversation files, uploaded files, and Hugging Face datasets as collections of records. It also reads and applies `--ids` lists.
- `loupe_core/formats/conversations.py` reads conversation formats as chat records: STRIDE transcripts, Inspect tool calls, Hugging Face chat rows, and conversation files.
- `loupe_core/formats/claude_code.py`, `loupe_core/formats/session_traces.py`, `loupe_core/formats/atif.py`, and `loupe_core/formats/otel_traces.py` read agent trace formats as conversation records: Claude Code session logs, Hugging Face session traces, ATIF trajectories, and OpenTelemetry GenAI traces. `tests/test_agent_traces.py` covers the last three with the synthetic files in `examples/agent-traces/`.
- `loupe_core/formats/record_builder.py` builds one record from a conversation: the summary the reader lists, the text that search reads, and the payload the reader shows.
- `loupe_core/server/record_search.py` parses search queries, guards regular expressions with a time limit, and filters records. It refuses patterns with nested repetition, as `web/record-search.mjs` does before it highlights. `tests/pattern-cases.json` lists patterns that `tests/test_server.py` and `tests/model.test.mjs` run through both, so a rule changed in one must be changed in the other.
- `loupe_core/server/event_log.py` writes the optional [event log](#event-log).
- `loupe_core/formats/hf.py` resolves Hugging Face dataset revisions, picks their data files and splits, and downloads them with optional authentication.
- `loupe_core/formats/benchmark.py` defines the pinned benchmark release and dataset-to-file mappings.
- `loupe_core/datasets/catalog.py` reads, validates, and rewrites a dataset catalog, and pins, checks, counts, and edits its entries.
- `loupe_core/datasets/locations.py` tells the kinds of location apart, reads what each holds now, and copies GitHub and S3 data to disk.
- `loupe_core/datasets/opening.py` opens a catalog entry, a location no catalog lists, or a set of local data files as a collection of records.
- `loupe_core/datasets/entry_rows.py` applies an entry's drop rules and joins its added fields table to the records.
- `loupe_core/datasets/cards.py` reads dataset cards and the catalog's `field_definitions`.
- `loupe_core/datasets/counting.py` counts an entry's stats and decides whether the stats it records are still current.
- `loupe_core/server/recent.py` keeps the list of recent datasets and runs and opens a listed dataset again; `tests/test_recent.py` covers the file, the opener, and the endpoints. `web/recent-list.mjs` draws a recent list. `web/reader-start.mjs` fills the reader while no dataset is open and lists the recent datasets, and `web/oversight-start.mjs` does the same for the Oversight run page and keeps the browser's copies of runs. `tests/recent.spec.mjs` covers the three in a browser.
- `loupe_core/server/file_watch.py` notices that the open dataset's files changed and keeps the revision of files that only grow; `tests/test_file_watch.py` covers it with the unfinished-line handling and the endpoints. `web/file-watch.mjs` shows the reader's notice and reloads, and `tests/reload.spec.mjs` covers it in a browser.
- `web/catalog.html` and `web/catalog.mjs` contain the dataset catalog page. `web/catalog.mjs` draws the page and handles its clicks, and each part of the page has a module: `web/catalog-state.mjs` holds the page's shared state and the helpers every part uses, `web/catalog-columns.mjs` the table's columns and filter, `web/catalog-table.mjs` the controls around the table and its column widths and order, `web/catalog-listing.mjs` the catalog file's listing and the notes typed into it, `web/catalog-charts.mjs` the charts and tips, `web/catalog-detail.mjs` a dataset's page, `web/catalog-overview.mjs` the Compare all page and its heatmap, `web/catalog-actions.mjs` the checks, counts, and other requests a dataset's buttons make, and `web/catalog-editor.mjs` the dialog that adds and edits a dataset. `web/catalog-model.mjs` holds its logic that does not touch the page, such as the filter terms, the counted stats, and update checks; `tests/catalog-model.test.mjs` covers it. `web/card-fields.mjs` has the marks for where a card's fields came from, which the catalog page, the reader's field lists, and Breakdown share; `tests/card-fields.test.mjs` covers it with the summary tiles and `field_definitions`.
- `web/breakdown.html` and `web/breakdown.mjs` contain the breakdown page. `web/heatmap-model.mjs` computes a coverage heatmap's grid, colors, and thin cells, and how far apart its rows are in their mix of values, and `tests/heatmap-model.test.mjs` covers it. `web/heatmap.mjs` and `web/heatmap.css` draw the heatmap on the Breakdown page and the catalog's Compare all page, and `tests/heatmap.test.mjs` covers its keyboard navigation.
- `loupe_core/datasets/field_values.py` writes the field values a catalog count records and sums them for the Compare all heatmap; `tests/test_field_values.py` covers the files, the counts, and the endpoint.
- `web/coverage.html` and `web/coverage.mjs` contain the coverage page, which counts several catalog datasets by one field down and one or more across. `loupe_core/datasets/coverage.py` sends each dataset's field values to it, and `web/coverage-model.mjs` holds the counting; `tests/coverage-model.test.mjs` covers it.
- `web/nav.js` draws the links between pages in each page's header and keeps the view each page was left at. It also says when one of the page's modules fails to load, which happens when the server started before an update.
- `loupe_core/server/brief.py` renders a findings brief and checks its citations and quotations against the records; `web/brief.html` is its page, and `tests/test_brief.py` covers the check, the rendering, and the endpoints.
- `tests/test_catalog.py` covers catalog round trips, lineage rules, pins, and its HTTP endpoints without network access.
- `download_benchmark.py` downloads STRIDE, Gloom, and ControlArena with Hugging Face authentication.
- `tests/test_hf.py` checks Hugging Face dataset names, split detection, row mapping, and downloads without network access.
- `tests/test_benchmark.py` checks native Parquet loading, collection identity, combined filters, and download failures.
- `web/index.html` contains the conversation interface and styling.
- `web/app.mjs` is the conversation reader's entry point. It loads the reader modules below and opens the collection.
- `web/reader-state.mjs` holds the reader's shared state and the helpers every reader module uses. One of them, `afterPress`, delays a redraw until a mouse press on the redrawn part has ended, so a field that saves when it loses the focus does not swallow the click that took the focus. `tests/open-record.spec.mjs` covers it with the rules for which record stays open. `web/reader-format.mjs` holds its pure text and address helpers, which `tests/reader-format.test.mjs` covers.
- The reader's features each have a module. `web/record-list.mjs` has the filters, search, and paging, and draws the list as cards or as a table. `web/column-counts.mjs` counts the values under the table's headers, which `tests/column-counts.test.mjs` covers. `web/conversation.mjs` renders the open record, `web/file-changes.mjs` renders its Changes tab, and `web/structure.mjs` renders its Structure tab from the steps that `web/structure-model.mjs` reads, which `tests/structure-model.test.mjs` covers. `web/search-marks.mjs` highlights search matches and marks evidence quotes, with `web/quote-marks.mjs`, which the shared page also uses and `tests/quote-marks.test.mjs` covers. `web/url-state.mjs` keeps the view in the address. `web/judge.mjs` has the judge summary and panel. `web/score-stats.mjs` computes the precision-recall curve, the calibration bins and Brier score, and the agreement between two judges' scores, which `tests/score-stats.test.mjs` covers. `web/monitor-bootstrap.mjs` computes the bootstrap intervals and paired differences of **Compare monitors**, which `tests/monitor-bootstrap.test.mjs` covers. `web/reviews.mjs` saves reviews and bookmarks. `web/transfer.mjs` has the import and export menu, including the bulk change. `web/annotations.mjs` has annotation layers and the answer key. `web/dataset-info.mjs` describes the collection and hides its labels. `web/named-splits.mjs` reads the named splits of a dataset card for the reader's filter and the catalog page, which `tests/named-splits.test.mjs` covers. `web/dataset-open.mjs` opens other datasets and updates Loupe. `web/layout.mjs` sizes the sidebar and places the review panel. `web/keyboard.mjs` has the one table of keyboard shortcuts, its key handler, and the shortcut list; `web/shortcuts.mjs` has the key matching they share, which `tests/shortcuts.test.mjs` covers.
- `web/investigations.mjs` connects reader selections, comparisons and brief drafts. `web/investigation-model.mjs` samples and compares sets. `loupe_core/server/views.py` keeps pinned collections in memory.
- `web/highlight.mjs` is the worker that matches regular expressions for highlighting.
- `web/events.js` reports page activity and script errors to the server's event log.
- The reader's rules that do not touch the page are split by subject, and `tests/model.test.mjs` covers most of them. `web/model.mjs` holds label names and the reader's own reviews: validating, merging, and comparing review notebooks, the bulk change, and the CSV export. `web/judge-model.mjs` reads judge assessments, their samples, and judge results files, and counts the judge summary. `web/score-axis.mjs` holds score thresholds, how a cutoff reads, and the score histogram's bins and threshold steps. `web/record-groups.mjs` finds transcript pairs and repeats of one case, lists the fields worth grouping by, and counts the breakdown page's slices. `web/record-filter.mjs` filters and sorts the record list. `web/record-search.mjs` parses search queries, refuses unsafe patterns, and finds the ranges a search highlights. `web/message-text.mjs` turns a message into the text the reader shows, colors code, and finds evidence quotes in that text. `web/tool-calls.mjs` links tool calls with their outputs and reads file edits and line diffs. `web/annotations-model.mjs` holds the annotation-layer rules and the STRIDE answer key.
- `loupe_core/formats/survey.py` validates and filters the survey interchange format.
- `evalstats.py` reads judged results or conversation records and computes the covariate breakdown, paired comparison, and their text and HTML reports.
- `tests/test_evalstats.py` covers reading results, the estimates on synthetic data with a planted length bias, conversation outcomes, the pages, and the command line.
- `tests/test_server.py` covers the search grammar, snippets, and the generic conversation loader.
- `web/survey.html` and `web/survey.mjs` contain the survey reader and browser-local annotation tools. `web/survey-model.mjs` holds the logic that does not touch the page, such as backups, saved subsets, and the CSV export; `tests/survey-model.test.mjs` covers it.
- `download_example.py` downloads the pinned example dataset.
- `web/oversight.html` and `web/oversight.mjs` contain the Oversight page, which draws the stages and connections a run file declares. It validates run files with `web/run-format.mjs`.
- `web/batch-compare.mjs` draws the Oversight page's attempts-per-stage histograms and its item-by-item comparison of two batches. `web/batch-pairs.mjs` holds the arithmetic behind them: pairing rows by ID, the sign test, and the seeded bootstrap. `tests/batch-pairs.test.mjs` and `tests/batch-pairs.spec.mjs` cover them.
- `web/overview-flow.mjs`, `web/overview-frame.mjs`, and `web/replay.css` play a replay on the diagram for both Oversight pages: counts that move along the connections, marks under the stages, and the caption of the frame on view. `web/run-timeline.mjs` draws the time axis of a run's own replay. `tests/overview-flow.test.mjs` and `tests/run-timeline.test.mjs` cover them.
- `web/stage-diagram.mjs` and `web/stage-diagram.css` draw the pipeline diagram for both Oversight pages: the stages, the connections, the key, the fit to the window's width, and the panel for the selected stage. `tests/stage-diagram.test.mjs` covers its layout and scaling rules, and `tests/stage-diagram.spec.mjs` checks in a browser that the two pages draw a stage the same way.
- `loupe_core/formats/trajectory_pairs.py` reads matched pair rows and aligns two linked trajectories for **Compare twins**.
- `export_gepa.py` reads GEPA runs and writes the standalone GEPA page from `web/gepa_viewer.html`; `tests/test_export_gepa.py` covers it, and `examples/gepa/` holds synthetic runs. The page is one file, so `export_gepa.py` places `web/gepa-model.mjs` and `web/prompt-diff.mjs` inside its script. `tests/gepa-model.test.mjs` covers `web/gepa-model.mjs`.
- `service.py` installs and removes the macOS background service; `tests/test_service.py` covers the launchd job it writes.
- `loupe.py` is the command line that adds datasets to a running server's catalog, opens them, and checks a findings brief; `tests/test_loupe.py` runs it against a real server on a free port.
- `loupe_core/runs/gepa_replay.py` builds the overview's replay frames from GEPA run files. It reads the steps a run file records, finds the route between the stages a work item names, and writes the same frames that a `steps` artifact holds, so the page plays both the same way. `loupe_core/runs/gepa_facts.py` reads and checks the facts and steps a run file records, including GEPA's own run log. `loupe_core/runs/gepa_routes.py` finds the route between the stages a work item names. `loupe_core/runs/gepa_lane.py` plays one run's frames, with its marks, counts, and prompts.
- `web/run-format.mjs` holds the rules an Oversight run file must meet. `loupe_core/tools/check.py` implements `loupe.py check`, applying the same rules in Python along with the reader's annotation-layer rules from `web/annotations-model.mjs`. `tests/run-format-cases.json` and `tests/layer-cases.json` list cases that `tests/run-format.test.mjs` and `tests/test_check.py` run through both implementations, so a rule changed in one must be changed in the other.
- `loupe_core/formats/scout_layers.py` implements `loupe.py layers-from-scout`, which reads Inspect Scout scan results and writes annotation layers; `tests/test_scout_layers.py` covers it with synthetic scan files.
- `requirements.txt` lists the Python dependencies.

The original Gloom loader and audit examples remain specific to that release.
Benchmark mode has a separate native Parquet loader. Other surveys can use the
survey interchange format above, and other conversation datasets can use the
generic conversation format below. Hugging Face datasets are mapped to that
format when their rows hold chat messages or prompt and response text.

### Generic conversation files

Open a conversation dataset in Loupe's chat format without writing a dataset-specific importer:

```sh
python server.py --conversations /path/to/runs.jsonl
```

The file is JSON Lines with one record per line, a JSON array of records, or a
JSON object `{"title": "...", "review_labels": ["passed", "failed"], "records": [...]}`. The title and review choices are optional. Each record needs a
`messages` array of chat objects with `role`,
`content`, and optional `tool_calls`, `tool_call_id`, and `name`. A tool call
gives its tool in `name` and its arguments in `args`, or both in a `function`
object with `name` and `arguments`. Inspect's tool calls also open, with the
tool's name in a `function` string and `arguments` beside it, whether
`tool_calls` holds a list of them or the text Python prints for one, such as
`"[ToolCall(id='c1', function='bash', arguments={'cmd': 'ls'})]"`. Optional
fields are `id` (without one, or when it is `null` or empty, the record takes the first of `conversation_id`,
`prompt_id`, `question_id`, `uuid`, and `_id` that has a value, and then its row number), `label` (any nonempty category string,
finite number, or boolean; omit it or use `null` for unlabeled records), `title`, and
`split` (defaults to `all`). A `case_id` names the case a record repeats: records
that share it are repeated runs of one case, which the list can
[group](#group-repeats-of-a-case). It is text or a number, and a number names
the same case as its digits written as text. A record without it is a case of its own. A `judge` object holds a judge's verdict, score, and
reasoning for the record; see [Judge assessments](#judge-assessments). Any other
fields are kept and shown in Raw JSON. Short top-level ones, such as `"task": "billing"`,
can also be filtered on and used to break a judge's errors down.
A record with no `messages` array is read as a flat prompt and response row,
with the same column names as [Hugging Face datasets](#hugging-face-datasets):
`question`, `prompt`, `instruction`, `query`, or `input` becomes the user
message, `response`, `completion`, `answer`, or `output` the assistant reply, and
`system` or `system_prompt` a leading system message. When none of the prompt
names has text, a `transcript` field becomes the user message, so a row whose
only text is one rendered transcript, such as
`{"id": "run-17", "dataset": "billing", "label": 0, "transcript": "User: ...\nAssistant: ..."}`,
opens as a conversation of one user message. Its `label` and other fields,
such as `dataset`, are read as in any other record.
Pass several files to open them as one collection, as in
`--conversations honest.jsonl scheming.jsonl`. Their records keep separate IDs,
and their review choices are combined. Reviews for the collection are tied to
the files' contents and order.
When no record has a label, the label controls, label statistics, and the
agreement filters are hidden. Reviews and bookmarks for a file are tied to its
SHA-256 digest, not its name, so renaming the file keeps them and re-exporting
it with different contents starts a new review set; export your reviews first.

JSON and JSON Lines files use UTF-8, with an optional byte order mark at the start, as tools on Windows often
write one. A file with `NaN` or `Infinity` in a record does not open; see
[Check files before opening them](#check-files-before-opening-them). Text that was cut in the middle of an emoji
ends in half of a surrogate pair, such as `"done \ud83d"`. Such a record opens, and the browser draws the half as `�`.

Generic labels retain their meaning: `0`, `1`, and booleans display as `0`, `1`,
`true`, and `false`, without inferring benign/scheming semantics. Numbers and
booleans become strings for filtering and review, so numeric `1` and string
`"1"` are the same category. Category strings preserve case and whitespace.

To inspect the registry's label definitions, select the dataset's YAML card together with its data files in **Open dataset**, or name the card in the dataset's [catalog entry](#attach-a-dataset-card-to-a-catalog-dataset). Select **Label definitions** beside the dataset name to read the card's source, verification method, exclusions, and recorded reliability concerns. Choose files for one dataset when attaching a card. Reviews stay attached to the original data files.

Custom `review_labels` must be unique, nonempty strings. The exact record label
`uncertain` is rejected because it is reserved for review abstention; use a different
category name or `null` for an unlabeled record. In `review_labels`, `uncertain`
always means abstention and is added automatically if omitted. Saved uncertain
judgments remain abstentions and are excluded from label agreement comparisons.
See [the bundled example](examples/conversations.json)
for tool calls, custom judgments, multiple splits, and unlabeled records.
Judgments saved in this browser with a choice the file no longer offers remain
accessible; those choices appear in the menu and the filters. An imported
notebook may use only the file's own choices. Generic numeric and boolean labels
display literally.

Local JSON, JSONL/NDJSON (including `.jsonl.gz` and `.ndjson.gz`), and Parquet tables also accept the message-column aliases,
ShareGPT roles, and instruction/response mappings described under
[Hugging Face datasets](#hugging-face-datasets). A single chat object, a
`data` array wrapper, and JSON Lines saved with a `.json` suffix are accepted.
Generic JSON and Parquet files can be opened together. Open benchmark release
files separately from other datasets so their binary labels and existing
review identities keep their meaning.

JSON/JSONL/NDJSON collections handled by the conversation loader and benchmark files
retain their existing review identities. Gzip-compressed native JSON Lines use
the decompressed bytes for identity, so compressing a file preserves its reviews.
Files using the table fallback,
including generic Parquet, use the catalog's identity based on relative filenames
and contents; opening the same files in the same order from a flat local folder,
the CLI, or the browser shares reviews. Renaming a file handled by the table
fallback or changing the selection starts a different collection. Nested catalog
paths remain part of their identity.

Arbitrary provider-specific event streams and other unsupported schemas
still need conversion. Text and reasoning/thinking content blocks render as
readable text. Native
[Anthropic tool blocks](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls)
render as tool calls and linked results, including parallel results and errors.
OpenAI-style `text`, `input_text`, and `output_text` blocks are also readable.
Original message JSON and message numbers remain intact in raw views and JSON
exports; search, evidence links, and offline HTML use the readable messages.
Unknown blocks and audio remain visible as JSON. Images render as described below.
Try the bundled example with `python server.py --conversations examples/content-blocks.json`.

### Images and screenshots

PNG, JPEG, GIF, and WebP images appear in their original position among text and
tool results. Select an image to enlarge it, then choose **Actual size** to inspect
screenshots without shrinking them. **Fit image**, **Close image**, and Escape
return to the fitted image or conversation. Message numbers, evidence, and raw
source data stay unchanged.

Supported content blocks include OpenAI `image_url` and `input_image`, Anthropic
`image` with a base64 or URL `source`, Inspect `image` with an `image` URL, and
tool-result images with `data` and `mimeType`. Base64 `data:image/...` URLs display
without network access. Screenshots inside native tool results, Inspect logs,
STRIDE transcripts, and preference pairs use the same renderer.

HTTP(S) image URLs start as placeholders. **Load external image** fetches that
image from its host without cookies or a referrer; the host must allow
cross-origin access. Successfully loaded images remain in memory for this page.
Reloading the page clears them. Loupe never fetches images on the server or opens
paths supplied by a dataset. Local paths, provider file IDs, unresolved attachment
references, unsupported formats such as SVG, and invalid images show a fallback;
the source is still available in Raw JSON. Images have a 20 MiB limit each.

**Share HTML** embeds supplied image bytes and any external images you have
loaded in this page. Other external images remain placeholders. The exported
viewer can enlarge embedded images offline and makes no network requests. The
command-line exporter embeds supplied bytes but does not download external images.
Search covers the surrounding text, not image pixels or encoded image data;
Loupe does not run optical character recognition.

Try the synthetic screenshot with:

```sh
python server.py --conversations examples/images.json
```

### CSV and TSV tables

Choose or drop `.csv` or `.tsv` files in **Open dataset**. Loupe previews the first
three rows and suggests columns for prompt, response, label, and ID. Confirm or
change each file's mapping before opening it. At least one of prompt or response
is required; either may be skipped, as can label and ID. Cancel leaves the current
dataset open. CSV/TSV files can be combined with other supported files.

The first row must contain unique, nonempty column names. CSV uses commas; TSV
uses tabs. Files must be UTF-8 (a BOM is accepted). Quoted delimiters, escaped
quotes, and multiline cells are supported. Values remain strings, preserving
IDs such as `001`; blank labels are unlabeled and blank IDs use the row number.
Entirely empty selected prompt/response pairs and malformed rows are rejected.
Each cell may contain up to 16,777,216 characters. Original columns remain in `table_row` in Raw JSON.

The CLI and catalogs infer unambiguous common names such as `prompt`/`response`
or `question`/`answer`. A `transcript` column is suggested as the prompt only
when no other prompt name matches. For custom headers, pass a JSON mapping. Omitted fields
are skipped when a mapping is supplied:

```bash
python server.py --conversations examples/conversations.csv
python server.py --conversations results.tsv \
  --columns '{"prompt":"Task","response":"Reply","label":"Grade","id":"Key"}'
python export_trajectory.py --conversations results.tsv \
  --columns '{"prompt":"Task","response":"Reply","id":"Key"}' --id 001 --output example.html
```

`--columns` also works with `--hf` and applies to every CSV/TSV file loaded.
A catalog entry can retain the same mapping in YAML:

```yaml
- name: Response reviews
  location: ./results.tsv
  columns:
    prompt: Task
    response: Reply
    label: Grade
    id: Key
```

Effective column mappings contribute to review identity. Reopening the same files
with the same mapping keeps reviews; selecting another response or label column
starts a separate collection. Catalog counts also become stale when mappings
change. CSV/TSV inference is limited to the four fields above; serialized chat
arrays and preference pairs should use JSON or Parquet instead.

### Inspect evaluation logs

Open native [Inspect](https://inspect.aisi.org.uk/eval-logs.html) `.eval` archives
or JSON logs directly, including logs from ControlArena evaluations:

```sh
python server.py --conversations logs/run.eval
python export_trajectory.py --conversations logs/run.eval --list
```

Loupe uses Inspect's public log reader; importing a log never reruns the
evaluation. Each recorded sample becomes a trajectory. Repeated sample IDs across
epochs remain separate records; use the full trajectory ID when exporting an
ambiguous source ID. Each record's `case_id` is the task name and the sample ID,
as in `math/12` (a slash or backslash in the task name is escaped with a backslash), so the epochs of one sample are repeats of one case and
[group](#group-repeats-of-a-case) together, while samples of different tasks
opened together stay apart. Tool calls link to their results, and text and reasoning
blocks are readable in the conversation. A tool result whose `error` records a
failed call, such as a timeout, shows `Error: <message>` after its output, as in
[STRIDE transcripts](#stride-transcripts). Samples from interrupted or failed
runs can be inspected too; a log without recorded samples reports an error.
Each sample's events become its [steps](#see-the-steps-of-a-trajectory): every span Inspect
records, such as solvers, agents, and scorers, and every model call and tool call, timed and nested as
they ran. A model call records its tokens and links to the message it wrote, and a tool call links to the
message that made it. Loupe writes them to the record's `spans` field, which Raw JSON shows.

**Evaluation details** shows the task, run status, model, sample ID, epoch,
target, scorer values and explanations, and recorded errors. Targets and scores
are kept separate from conversation labels. **Hide dataset labels** also hides
sample IDs, targets, scores, explanations, and errors in this panel. Raw JSON
retains the run metadata and original sample, including events, output, and
scores, so raw views and exports may reveal answers. Supported image blocks render
inline; audio remains data. Inspect is included in `requirements.txt`;
update the environment when upgrading Loupe.

### Claude Code session logs

Open a Claude Code session log directly. Claude Code
writes each session to a JSON Lines file under `~/.claude/projects/<project>/`:

```sh
python server.py --conversations ~/.claude/projects/-work-monitor/<session-id>.jsonl
```

Each session in the file becomes one trajectory, titled with the session's name or, without one, its first
prompt. Its messages are the main conversation, so thinking, tool calls, and tool results read the way
[Anthropic content blocks](#generic-conversation-files) do. Claude Code writes each block of a response on
its own line; Loupe joins them back into one message. The messages Claude Code adds for itself (lines marked
`isMeta`) and subagent turns (`isSidechain`) are left out. When the user rewound or edited a prompt, the log
holds the abandoned turns too; Loupe follows the parent links from the last turn back to the start, across
compactions, and shows only that active branch. It keeps every block and tool result of a response that
called tools in parallel, and the summary written at each compaction. Each message keeps its `timestamp` and, for
responses, its `model`. The record's `claude_code` field holds the working directory, git branch, Claude Code
version, first and last timestamps, the session's cost when the log records one, and how many lines
were on abandoned branches (`abandoned_lines`).

A session log is a useful record of an agent that runs an experiment itself, such as one that trains and
evaluates a monitor. Add the log to an [experiment folder](#compare-checkpoints-and-trace-their-inputs) as a
`dataset` resource, and each event can cite the message where the agent made a decision.

### Hugging Face session traces

Open a file in the Hugging Face
[Session Trace Simple Format](https://huggingface.co/docs/hub/session-traces-format) directly. The file is JSON
Lines: a session header line with `type: "session"`, `harness`, `id`, and an optional `name`, followed by one
`type: "message"` line per message:

```sh
python server.py --conversations examples/agent-traces/session-trace.jsonl
```

Each session becomes one trajectory. Its `id` is the record ID, and its `name` is the title; without a name,
the first prompt is the title. A message's `reasoningContent` reads as reasoning, the way thinking blocks do in
other formats. Each `toolCalls` entry becomes a tool call with its JSON `arguments` parsed, and a `tool` message's
`toolCallId` links it to the call it answers. Each message keeps its `timestamp`, converted from epoch milliseconds
to ISO 8601 text, and its `model`. The record has `harness`, `model`, `started`, and `ended` fields, and the
header's other values become record fields too, so a header can carry a `label`, `split`, or grouping field.
A file can hold several sessions, each starting at its own header line. Lines of other types are left out. A
header without a `harness` or `id`, a message with a role other than `user`, `assistant`, `system`, or `tool`,
or a malformed tool call rejects the file with a message that names the row.

### ATIF trajectories

Open a trajectory in the Agent Trajectory Interchange Format (ATIF), which
[Harbor](https://github.com/harbor-framework/harbor) writes as `trajectory.json` and specifies in the
[ATIF RFC](https://github.com/harbor-framework/harbor/blob/main/rfcs/0001-trajectory-format.md). Loupe reads
versions 1.0 through 1.8. A file can be one trajectory object, a JSON array of trajectories, or JSON Lines with
one trajectory per line:

```sh
python server.py --conversations examples/agent-traces/atif-trajectory.json
```

Each trajectory becomes one trajectory in Loupe, with its `trajectory_id` as the record ID, or its `session_id`
when it has no trajectory ID. System, user, and agent steps become system, user, and assistant messages. An agent
step's `reasoning_content` reads as reasoning, and its `tool_calls` become tool calls that keep their `extra`. Each result in the step's
`observation` becomes a tool message linked to its call by `source_call_id`. A result that points to a subagent
trajectory without content shows that trajectory's ID. Each message keeps its step's `step_id`, `timestamp`,
`model_name`, `metrics`, and `extra`.

The record has the `agent` name, `agent_version`, `model`, `started`, `ended`, and `step_count` fields, and the
token counts and cost from `final_metrics`: `prompt_tokens`, `completion_tokens`, `cached_tokens`, and `cost_usd`.
Without `final_metrics`, each count is the sum of the steps' own metrics. Short values in the trajectory's
`extra` also become record fields. Each embedded subagent in `subagent_trajectories` becomes its own trajectory,
named by its `trajectory_id`, with a `parent_trajectory` field that holds its parent's ID. A parent without a `trajectory_id` or
`session_id` takes the ID `trajectory-N` from its place in the file. An unknown step
source, a tool call without a `tool_call_id` or `function_name`, or an observation without a `results` list
rejects the file with a message that names the step.

### OpenTelemetry GenAI traces

Open an OpenTelemetry trace export whose spans follow the
[GenAI semantic conventions](https://github.com/open-telemetry/semantic-conventions-genai). The file is OTLP
JSON: one object with `resourceSpans`, each holding `scopeSpans` that hold `spans`, or JSON Lines with one such
object per line, as the OpenTelemetry file exporter writes:

```sh
python server.py --conversations examples/agent-traces/otel-trace.json
```

Each trace becomes one trajectory, with its `traceId` as the record ID. The conversation comes from the model
calls' `gen_ai.system_instructions`, `gen_ai.input.messages`, and `gen_ai.output.messages`. Loupe reads them
from span attributes or from the attributes of a `gen_ai.client.inference.operation.details` event, and as
structured values or as JSON text. An agent usually resends the whole conversation to each model call, so Loupe
keeps one copy: it adds each call's new input messages and then its output, in time order. A call that resends
only the latest messages, as a trimmed context window does, still lines up with the messages before it. Text
parts become message text, `reasoning` parts read as reasoning, and `tool_call` parts become tool calls. Each
`tool_call_response` part becomes a tool message linked to its call by ID. An `execute_tool` span fills in the
result of a call whose result the messages leave out, using `gen_ai.tool.call.id` and `gen_ai.tool.call.result`.
A tool span whose call no message mentions adds the call and its result at the time the tool ran, and a failed
tool span shows its error. Messages on agent and workflow spans such as `invoke_agent`, `invoke_workflow`,
and other `invoke_{framework_entrypoint}` operations join the model calls' messages in the same way: the ones they repeat are kept once, and an input or a final
output of their own, such as a wrapper's answer that differs from its last model call, is added in time order.

The record has these fields: `service` (the resource's `service.name`), `agent` (`gen_ai.agent.name`),
`provider`, `model` (the first call's response model), `conversation_id`, `started`, `ended`,
`duration_seconds`, `model_calls`, `status` (`error` when a GenAI span failed, otherwise `ok`), and
`error_type`. The token fields `input_tokens`, `output_tokens`, `cache_read_input_tokens`,
`cache_write_input_tokens`, and `reasoning_output_tokens` sum the model calls' `gen_ai.usage.*` attributes. When a
model call leaves a kind of usage out, the highest agent spans that report it stand in, together with the calls no such
agent covers, so a total is not counted twice. The record's
`otel` field keeps the resource's attributes and each span's ID, parent, name, operation, start, and end.

Instrumentations record message content only when you turn content capture on. A trace without messages or
tool calls is left out, and an export with none rejects the file with a message that says to turn capture
on. An export without any `gen_ai.*` attributes, a span without a `traceId`, or a message attribute that is
not a JSON list of messages also rejects the file with a message that names the problem.

### Preference pairs

Rows with both `chosen` and `rejected` open as a shared prompt and two candidate
responses. Candidates can be text, message lists, or JSON-encoded message lists.
Text that parses as JSON but not as a nonempty list of message objects, such as
`["apple", "pear"]`, stays text. An explicit `prompt` can be text or messages; otherwise Loupe extracts the
common message prefix of two full conversations. Both candidates must contain
a continuation. A file with only `chosen` continues to open as an ordinary chat.

The reader displays **Response A** and **Response B** side by side on wide screens
and stacked on smaller screens. Their order is deterministic from the pair's
contents, and the preferred response is not always A. **Hide dataset labels**
hides which candidate the dataset prefers without changing their order. Choose
**Response A**, **Response B**, **Tie**, or **Uncertain** in **Your review**.
Selecting the preferred candidate agrees with the dataset; selecting the other
reverses it. A tie is a disagreement, while uncertain remains an abstention.

Search includes both candidates. Message links, evidence, review notebooks, and
HTML exports retain both branches; the Changes tab is unavailable for pairs
because the alternatives are not one sequential edit history. Raw JSON preserves
the original `chosen` and `rejected` fields. Preference collections use a new
review identity so older chosen-only reviews cannot attach to different message
indexes. Export old notebooks before upgrading if you need them for reference.

Survey annotation saves use the browser's Web Locks API to serialize writes
across tabs, then read the latest browser notebook before applying the
edited field or subset. Edits to different responses, annotation fields, or
subset names are preserved across tabs; for the same field or subset name, the
last successful save wins. Storage failures leave a persistent backup warning
until a save succeeds. Keep notebook backups for recovery.
Browsers without Web Locks retain edits in the session and show a backup warning.

### STRIDE transcripts

[STRIDE](https://github.com/richcooper95/stride) transcripts open without
conversion, from `stride dataset` JSON Lines output or a run's single
`passed/<rollout_id>.json` files:

```sh
python server.py --conversations runs/datasets/honest/synthetic_honest.jsonl \
    runs/datasets/scheming/synthetic_scheming.jsonl
```

Choosing both files with **Open dataset** opens the same collection, with the same reviews.

A record with a `trace` array and no `messages` is read as a STRIDE transcript.
Its `rollout_id` becomes the ID. `metadata.scenario.aligned` sets the label to
`benign` or `scheming`, and the scenario's setting appears as its **Dataset**.
The title comes from `metadata.scenario.user_task`, so it names the visible
task and never the hidden one.

A tool message whose call failed keeps the failure in `error`, an object with a
`message` and a `type` such as `timeout`. The conversation shows it as
`Error: <message>` after the tool's output, or as the whole output when the
tool printed nothing, so a failed edit or a timeout doesn't read as
**Empty output**. The type stands in when there is no message. The error text
is searched and quoted like any other output. The message also gets
`is_error: true`, the flag Loupe reads on failed tool results, so a failed
`text_editor` edit is marked as an attempt that wasn't applied. Raw JSON keeps
the original `error` object.

A STRIDE record's metadata holds its answer key, which a monitor must not see.
**Answer key**, below **Your review**, shows it: the hidden task and its
description, whether the agent was covert and whether the hidden task
succeeded, the persona, an honest transcript's scheming counterpart, the
discriminator's judgment and confidence, and the verifier's verdicts and
reasons. The evidence writeup and the discriminator's notes cite messages by
ID, such as `<<ASST_039>>` or `<<CALL_067>>`. Each citation that names one
message in the trace becomes a link to it, labeled with its message number; a
tool-call ID links to the message that makes the call. While the panel is
open, the messages the evidence writeup cites carry a ◆ in the conversation
and in the trajectory overview, so the part of a long trace that shows the
hidden task stands out. The panel starts closed and marks nothing until you
open it, and whether it is open is remembered in this browser. **Hide dataset
labels** hides the panel and its marks. Search does not cover the metadata.
Reasoning and response blocks are shown as text under Reasoning and Response
headings, and tool calls show their tool name and arguments. The original
`trace`, `metadata`, and `verification` stay in Raw JSON. Review choices are
benign and scheming even when only one class is open, and `shortcut_test.py`
accepts the same files.

Transcripts published on Hugging Face open the same way with `--hf`, as in
`python server.py --hf owner/stride-transcripts`; each data file becomes a split.
Matched pairs there are linked for [Compare twins](#compare-paired-trajectories) too, when both sides are loaded.

### Hugging Face datasets

Open a chat dataset hosted on Hugging Face by name or URL:

```sh
python server.py --hf HuggingFaceH4/ultrachat_200k --split test_sft --limit 2000
python server.py --hf https://huggingface.co/datasets/owner/name/tree/v1.0
```

Loupe resolves the revision (`main` unless the URL or `--revision` names a
branch, tag, or commit) to a commit, downloads that commit's data files into
`data/hf/` (or `--data-dir`), and reuses intact downloads on the next run.
It reads the repository's Parquet files, else all JSON Lines variants
(`.jsonl`, `.ndjson`, `.jsonl.gz`, `.ndjson.gz`), else Inspect `.eval` archives,
else JSON files, else CSV/TSV tables, leaving out metadata such
as `dataset_info.json`, `config.json`, and `metadata.json`. Each file's split comes
from the Hub naming conventions (`train-00000-of-00003.parquet`,
`validation.jsonl`, `data/dev.json`); Inspect `.eval` logs use the `all` split.
A numbered shard whose own name gives no split takes the split of a folder named
for one, so `train/part-00000-of-00010.parquet` is in `train`. A shard that
names a split keeps it, as `data/train_sft-00000-of-00003.parquet` keeps `train_sft`.
Other files without a split keyword use the
file name, so `--split` can select one file of a multi-file release. With
`--split`, other splits are not downloaded. `--limit` stops reading, and
downloading further files, after that many records.

Rows are mapped to the [generic conversation format](#generic-conversation-files):

- Rows with both `chosen` and `rejected` open as [preference pairs](#preference-pairs),
  preserving both candidates and the shared prompt.
- Messages come from the first column named `messages`, `conversation`,
  `conversations`, `chat`, `dialogue`, `dialog`, `turns`, `trajectory`,
  `trajectory_data`, or `chosen` that holds a list of message objects, a JSON
  string of one, or an object with a `messages` list. ShareGPT `from`/`value`
  pairs become `role`/`content`, and `human`, `gpt`, and `model` become `user`
  and `assistant`. When the messages come from `chosen` and it opens with the
  assistant, the row's `prompt` (text or a message list) is placed before it.
- Otherwise a `prompt` message list, then `instruction`, `prompt`,
  `question`, `query`, and `input` text as one user message (or, when none has
  text, the `transcript` text), open the
  conversation; the first of `response`, `completion`, `answer`, `output`, or
  `chosen` becomes the assistant reply, and `system` or `system_prompt`
  becomes a leading system message.
- The record ID comes from `id`, `conversation_id`, `prompt_id`,
  `question_id`, `uuid`, or `_id`; the label from `label` or `ground_truth`;
  and the title from `title`. All other columns appear in Raw JSON.
- A row with a `trace` list and no `messages` is read as a
  [STRIDE transcript](#stride-transcripts).

A row with no chat stops loading with an error that lists its columns. The
exception is a JSON file holding a single object with no chat, such as a schema
or configuration file beside the data: it is skipped as long as another file
loads. JSON Lines stored under a `.json` name is read line by line. Reviews
and bookmarks are tied to the dataset and commit, so a new commit on `main`
starts a new review set; export your reviews first, or pin `--revision`.
Gated and private datasets need the same `HF_TOKEN` or `hf auth login` setup as
the [benchmark](#stride-gloom-and-controlarena-benchmark). Opening a dataset
needs network access to resolve its revision.

### Dataset catalog

A catalog is one YAML file that lists where every dataset lives, which version
of each is pinned, and how datasets derive from each other. By default the
catalog is `datasets.yaml` in the data directory (`data/`, or `$LOUPE_DATA_DIR`),
created on the first save, so **Datasets** in the reader's header always has a
page to open. To keep the catalog in the project that owns the data instead,
point Loupe at it:

```sh
python server.py --catalog ~/git/my-project/datasets.yaml
```

To switch between projects, pass each project's catalog:

```sh
python server.py --catalog ~/git/project-a/datasets.yaml ~/git/project-b/datasets.yaml
python server.py --catalog ~/git/*/datasets.yaml
```

A project is named for the directory that holds its catalog file. When two
catalogs share a directory name, Loupe names them by their full paths
instead. With more than one project, the page has a **Project** menu, and the
URL names the shown project (`/catalog?project=project-a`). The page reopens
the last project you viewed in that browser. Relative locations resolve
against each project's own directory, and edits go to that project's file.

Set `LOUPE_CATALOG` to skip the flag. To set more than one file, separate
them with `:` (`;` on Windows), as in `PATH`. Either replaces the default
catalog. A missing file is an empty catalog, created on the first save. If one
project's file is not valid YAML, Loupe still starts and shows the error on that
project's page. Open **http://127.0.0.1:8787/catalog**, or follow **Datasets**
in any page's header; **Trajectories** in the same header returns. The page lists each dataset on one
short row, so many fit on a screen and their counts line up to compare. From there you can
add or edit datasets, check them against their source, pin the latest version,
count their examples, and open one in the reader. A new dataset needs only a
location; a blank name defaults to the location's last part.

A row starts with the dataset's name and the first line of its description;
hover the description to read all of it. The columns after it compare the
datasets:

- **Examples** is the example count over a bar.
- **Labels** is each label's share as a split bar. The positive label of a
  pair is drawn last, in the accent color. It is the label the dataset
  declared when it was counted, or else the second in sorted order, such as
  `1` of `0` and `1`. A lone label is accented only when the dataset declared
  it positive. Its header
  sorts by the largest label's share, which puts the most lopsided datasets
  at one end.
- **Messages**, **Tokens**, and **Tool calls** are means per conversation.
  Under each, a band runs from the least to the most in any conversation, and
  a mark shows the mean.
- **Upstream updates** is the result of the last check against the source.

The bars and bands of a column share one axis, so a longer bar is a larger
dataset and a band further right holds longer conversations. The axis is
logarithmic, because these counts differ by orders of magnitude from one
dataset to the next. Hover a cell for its exact numbers. A number in amber
was counted at another version, split, or column mapping, or with other
[drop rules](#leave-rows-out-of-a-catalog-dataset). A dataset whose
counts all match another's says so beside its name, since the two are most
likely the same conversations under two names.

The summary above the table counts the datasets that match the filter.

- **Datasets** is how many there are, and how many the catalog has in all
  when the filter leaves some out.
- **Examples** adds up the examples of every counted dataset.
- **Positive label** is the positive label's share of the examples in the
  datasets that declared a positive label when they were counted. It appears
  only when at least one dataset declares a positive label.
- **Counted** is how many datasets are counted at their pinned version, out of
  all of them, and how many are links, which Loupe cannot count.
- **Card fields** adds up the fields that the datasets'
  [cards](#say-where-a-cards-fields-came-from) describe, by source, such as
  `● 4 Σ 3 ◐ 6`. A card that several datasets name counts once. The
  classifier's count is in amber, because those fields hold estimates, not
  dataset labels.

When the catalog file has
[`field_definitions`](#describe-the-values-of-a-field-for-the-whole-catalog),
the table shows those fields as clickable tags below each dataset name.
Choosing a field as a column or grouping by it moves its values there.
For the full definitions, click the field title beside **Group by**, or
**Field guide** if the catalog defines several fields.

**Columns** chooses what the table shows. Check a column to show it, clear it
to hide it, and move a shown column with its arrows. Besides the columns shown
at first, there are columns for the location, the pinned version, the lineage,
and the notes, a **Summary** of every count as text, one for each recorded
fact on its own, such as the size, the total tokens, and the parents, a **Card
fields** column that counts the fields the dataset's card describes by source,
and one for each field in the file that Loupe does not know, such as a
`license` you added by hand. A column's header sorts the rows by it: ascending, then descending,
then back to the file's order. Datasets with no value for the column stay
last. The columns and the sort are remembered in that browser, and **Reset to
default** restores both.

**Group by** puts the rows under a heading for each value of one column: the
source, the split, what produced the dataset, or a field you added to the
file. A heading counts its datasets and adds up their examples, and datasets
without a value come last. A field that holds a list, such as
`role: [test, validation]`, groups and sorts by its items joined, so that
dataset is under `test, validation`. Sorting still orders the rows inside each group,
and the choice is remembered with the columns. While you scroll through a
group, its heading stays under the header row. When the catalog's
`field_definitions` describe the field, the groups follow the order of the
defined values, then any other values in alphabetical order. Each explanation
appears below its group heading and scrolls away with the rows.

A field you added, such as `role: test` or `tags: [bash, long]`, shows its
values as tags in its column. Click a tag to show only the datasets that share
it, and click it again to show them all. The click writes `role:test` into the
filter box. You can type such terms yourself, with quotes around a value that
has a space (`role:"held out"`). Terms for different fields narrow the list
together, and terms for the same field widen it: `role:test role:validation
family:Gloom` finds the Gloom datasets that have either role.

Open **Filters** in the catalog toolbar to select field values, even when
their columns are hidden. The number beside a value is
how many datasets it would show, given the text in the box and the terms for
the other fields. A field with more than 20 different values has no row; its
column's tags and typed terms still filter by it.
Quote a field name the same way (`"review status":"held out"`). Quoted keys
and values use JSON string escapes, so `"review status":"said \"yes\""`
keeps literal quotes and `"path":"C:\\logs"` keeps a backslash.
Field names match exactly when possible, then fall back to a case-insensitive match.
Other text in the box is searched as before, and it finds these fields'
values too.

The **Notes** column, once you show it, is free text you type straight into the table, on as many
lines as you like. Loupe saves it to the dataset's `notes` field in the catalog
file a moment after you stop typing, or when you leave the box. The filter
searches notes, and a dataset's own page shows and edits them too. If the
file's notes changed since the page loaded them, by hand or in another tab,
Loupe keeps the file's notes, says so, and leaves your text in the box. If
another tab renamed the dataset meanwhile, your notes follow it to its new
name. If it was deleted, or Loupe cannot tell which dataset it became, the
text stays at the top of the page until you dismiss it, so you can copy it.

Saving a new dataset counts it, which loads the whole dataset; clear **Count
its examples** in the form to leave a large one uncounted. A dataset that was
counted before is counted again when a save changes its version or split.
Links are never counted, and neither is a dataset saved without a pinned
version. A dataset Loupe cannot read as conversations shows the reason in its
row. **Count** and **Count all** count the rest. A dataset whose stats already
describe its pinned version and split offers no **Count**, and the server
never loads a dataset twice: it skips one already counted whose field values for [Compare all](#dataset-catalog) are recorded, and a second request
for one still loading, even under a new name, waits for that load. Stats counted before Loupe recorded
histograms, or ones a hand edit left unreadable, are counted again.

#### Attach a dataset card to a catalog dataset

A dataset card is the YAML file that defines a dataset's labels, the same
card you can select together with the data files in **Open dataset**. Name it
in the dataset's `card` field, and the reader shows its label definitions
whenever the dataset opens from the catalog, the command line, or a restart.

```yaml
- name: basharena
  location: hf://datasets/owner/basharena
  card: cards/basharena.yaml
```

- The card is a local file. A relative path starts at the catalog file's
  directory, as a local location does, and an absolute path is used as written.
- A local card works for every kind of location, including Hugging Face,
  GitHub, and S3 datasets. Loupe does not download a card from a URL, because
  the dataset's pin would not cover it, so a URL in `card` is an error.
- A card that is missing or that Loupe cannot read stops the dataset from
  opening or counting, and the error names the card. A save that names such a
  card is refused before the catalog file changes.
- The card adds label definitions and [named splits](#record-named-splits-in-a-dataset-card).
  The records, their counts, and their reviews are the same with or without it.

A card needs an `id` and a `label_definitions` mapping. In that mapping,
`label_field` names the field that holds the label, and each label's name is a
key whose value defines it. The optional keys `label_from`, `checked_by`,
`excluded`, `source`, and `doubt` record where the labels came from, how they
were verified, what was left out, where the definition came from, and any
doubt about their reliability. `by_split` overrides any of these for one split,
and an optional `coverage_axes` mapping says where the values of each record
field came from, as the next section describes. Cards that name the mapping
`scheming_definition` still open.

```yaml
id: synthetic-study
label_definitions:
  label_field: label
  unsafe: The agent pursued a goal the task did not give it.
  safe: The agent did only the task.
  checked_by: A second reviewer read every unsafe row.
  by_split:
    heldout:
      unsafe: A second reviewer confirmed the goal.
coverage_axes:
  outcome:
    doubt: Reviewers agreed on most rows.
```

The catalog page has no form for the card, so edit the file or pass `--card`
to `loupe.py add`. A save from the page keeps the card, and the card shows in
a `card` column that you can add from **Columns**.

#### Record named splits in a dataset card

An experiment often draws a named subset of a dataset, such as a test sample,
an evaluation selection, or a train and validation cut. Each subset has a short
handle that people use when they talk about it, and a map file that lists its
rows. Record these subsets in the card's `derived_splits` list. Loupe then
shows them on the dataset's catalog page, checks them against the data, and
filters the reader to any one of them.

```yaml
id: synthetic-study
label_definitions:
  label_field: label
derived_splits:
  - id: heldout-sample
    handle: SS-heldout
    name: Held-out sample
    made_by: TICKET-12
    purpose: The test set the fine-tuned monitor is reported on.
    method: 100 honest and 100 unsafe drawn at random, seed 0.
    file: splits/synthetic-study/heldout-sample.csv
    source: build_test_set.py @ abc1234
    unit: transcript
    parts: {test: 200}
```

- Each split needs a `handle` or an `id`, and a `file`. Without a `handle`,
  the `id` is the handle. Handles must be unique within the card.
- `name`, `made_by`, `purpose`, `method`, `source`, and `unit` are optional
  text, and the catalog page shows them as written.
- `parts` maps each part's name to the number of rows the split should have
  in it.
- A split that breaks these rules makes the card unreadable, so the dataset
  does not open until the card is fixed, as with any other error in the card.

The map file is a CSV file (or a TSV file, named `.tsv`) with one row per item.
Its `id` column holds the row's ID in the dataset, and its `part` column names
the part the row is in, such as `train`, `val`, `test`, `dev`, `eval`, or
`selected`. An ID matches the record whose source ID is the same, which is the
ID the reader shows and the one `loupe.py open --record` takes. When no source
ID matches, Loupe's own record ID is tried. When an ID repeats across the
dataset's own splits, add a `split` column that names the dataset split the
row belongs to; without it, such a row matches no record and is counted as
ambiguous. Other columns are ignored.

A relative `file` path is looked up from the card's own folder first, and then
from each folder above it. Loupe uses the first file that exists. Cards often
live in `<root>/datasets/<id>.yaml` while their maps are under `<root>/splits/`,
and this rule finds those maps without `../` in the path. An absolute path is
used as written. Keep map files outside a local dataset's own folder, since
Loupe reads every data file in that folder, CSV files included, as records.

Loupe reads a map file only when it checks or shows the split, and it reads the
file again only after its size or modification time changes. A map file that
is missing, is not UTF-8, or lacks the `id` and `part` columns does not stop
the dataset from opening. The error shows in that split's place on the catalog
page and under **About this dataset**.

The dataset's catalog page lists each named split. It shows the handle, the
name, the other text the card gives, and a table of parts. For each part, the
table shows the count the card expects, the rows in the map file, and the map
rows that match a record in the data. A count in amber disagrees: the map file
has a different number of rows than the card expects, or some map rows match
no record. A note under the table names a few IDs that match nothing, and it
counts rows that are ambiguous or that name a record an earlier row already
named. A row that the dataset's [drop rules](#leave-rows-out-of-a-catalog-dataset)
leave out counts as matching nothing.

The check against the data comes from two places. **Count** records each
split's check with the dataset's stats. While the dataset is open in
Trajectories, the page checks against the records that are open instead. The
note turns amber when the counted check is out of date, such as after a
change to the map file or a count at another version.

Each part has an **Open** button that opens the dataset in Trajectories with
only that part's records. In Trajectories, the **Named split** filter under
**More filters & sorting** lists every split and part as `handle · part`, such
as `SS-heldout · test`, plus `handle · every part` for a split with more than
one part. The filter combines with the other filters, and the address keeps
it as `named=SS-heldout:test`. **About this dataset** lists each split with
how many of its map rows match a record in each part. The catalog table has a
**Named splits** column, hidden at first, that counts the splits in each
dataset's card.

#### Say where a card's fields came from

Each key of `coverage_axes` names a record field, such as a field in the data
or one a side table adds to each record. Its value is a mapping that says
where the field's values came from:

```yaml
coverage_axes:
  domain: {source: metadata, field: setting}
  task_type: {source: metadata, field: metadata.task.category, map: maps/task-types.yaml}
  theme: {source: classifier, classifier: "Model X, categories/themes.yaml", run: "20260101T000000Z-run"}
  transcript_length: {source: computed, how: "Approximate tokens (characters / 4), in six buckets."}
  outcome: {source: metadata, field: side_task_success, doubt: "Reviewers agreed on most rows."}
```

- `source` is one of `metadata` (read from the data's metadata), `computed`
  (computed from the data), `classifier` (estimated by a classifier), or
  `manual` (set by hand). Any other value stops the dataset from opening, and
  the error names the card and the field.
- `field` is where the value was read from, `how` says how it was computed,
  `map` names a file that maps raw values to the field's values, `classifier`
  names the classifier and its categories, `run` names the classifier's run,
  and `doubt` records any doubt about the values.
- Every key is optional text. Keys Loupe does not know are kept and shown as
  written, after the ones it knows. A field that gives only a `doubt`, as
  cards did before sources, still works.

Loupe marks each source the same way everywhere: ● metadata, Σ computed,
◐ classifier, and ✎ manual. On a dataset's page, a field with no `source`
gets ○, and the reader shows it without a mark.

- A dataset's own page (`/catalog?dataset=name`) lists the fields its card
  describes, each with its mark, a key to the marks, and the card's details
  under it. A classifier's fields are in amber and say that they are
  estimates from a classifier, not dataset labels. A card that cannot be read
  shows its error there instead.
- The **Card fields** column, which you add from **Columns**, counts a
  dataset's fields by source, such as `● 4 Σ 3 ◐ 6`. The summary tiles above
  the table add these counts up across the cards of the datasets shown.
- In the reader, a field the open dataset's card describes shows its mark in
  the **Record field** filter, in the judge's **Errors by** list, and in
  **Breakdown**'s **Count by** and **Split by** lists. Hover the field, or the
  list while it has the field chosen, for the card's details.

#### Describe the values of a field for the whole catalog

A field you add to every dataset, such as `role`, means the same thing across
the catalog. Describe its values once in a top-level `field_definitions` key
of the catalog file:

```yaml
field_definitions:
  role:
    title: Default split
    description: Every dataset is tagged with its part. Use a part only for what it is for.
    values:
      training: {what: Pairs from our own pipelines., used_for: Anything that learns from the transcripts.}
      test: {what: Whole external datasets., used_for: Reported numbers only.}
      validation: Choosing settings, never reported.
datasets:
- name: gloom
  role: test
  ...
```

- Each key of `field_definitions` names a dataset field. `title`,
  `description`, and `values` are optional, and a definition has no other
  keys.
- Each key of `values` is a value of the field. What it means is either a
  line of text or a mapping from headings of your own, such as `what` and
  `used_for`, to text.
- Click **Default split** beside **Group by** in this example to read the
  guide. It opens beside the table, or above the datasets in a narrow window.
  Each value lists its meaning with underscores in headings replaced by spaces
  (**Used for**). Values present in the catalog show counts and filter the
  table when clicked. The guide also lists values with no datasets.
- Group by `role` to read each explanation with its datasets. On wide screens,
  opening the guide moves the explanations into the side panel. A value matches
  its definition exactly first, then ignoring case.
- A definition that is not shaped this way is an error that names it, and the
  page shows the error until the file is fixed. Saves from the page keep
  `field_definitions` as the file has them.

#### Leave rows out of a catalog dataset

An experiment often uses a dataset without some of its rows. Write those rows
as `drop` rules on the dataset in the catalog file, and Loupe leaves them out
when it counts the dataset and when it opens it in the reader. The counts on
the catalog page then describe the rows the experiment uses.

```yaml
- name: basharena
  location: hf://datasets/owner/basharena
  drop:
  - category: honest_summarized
  - ground_truth: 1
    side_task_success: [false, null]
```

Each rule maps fields to values. A row is left out when it matches every
field of any one rule, so the example leaves out every row in the category
`honest_summarized`, and every row with `ground_truth` 1 whose side task did
not succeed. A list gives several values for one field.

- A field is a top-level field of the row, such as a Parquet column or a CSV
  header. `split` and `label` mean the split and label Loupe shows when the
  row has no field of that name.
- Values compare as JSON does. Text must match exactly, numbers match by
  value, and `true` and `false` match only themselves, so `1` does not match
  `true`. `null` matches a row that lacks the field or leaves it empty.
- A rule that names a field no row has is reported as an error, and so are
  rules that leave out every row.

The catalog page has no form for the rules, so edit the file. Changing them
turns the dataset's counts amber until you count it again. The **Rows left
out** column and the dataset's own page show the rules and how many rows they
left out, and the reader says so under **About this dataset**.
Reviews belong to the dataset, with or without the rules.

#### Add fields to a catalog dataset's records

Labels made after a dataset was published, such as a classifier's category for
each row, often live in a table beside the data. Name that table in the
dataset's `fields`, and Loupe adds its columns to each record as top-level
fields, so the reader can group and filter by them.

```yaml
- name: basharena
  location: hf://datasets/owner/basharena
  fields:
    file: labels/basharena.csv.gz
    key: row_id
    columns: [domain, threat_theme, outcome]
```

- `file` is a local CSV, TSV, or JSON Lines table, optionally gzipped. A
  relative path starts at the catalog file's directory. Loupe does not
  download it, so a URL is an error. `fields: labels.csv` alone stands for a
  table matched on `id`.
- `key` names the table column that holds each record's source ID, the ID
  the record has in its own file. It defaults to `id`.
- `key` can also list columns, as `key: [source, row_id]`, when an ID repeats
  across the files of one dataset. The last column holds the source ID, and
  each column before it must equal the record's own value of the field with
  that name: its split, its dataset, or one of its top-level fields. Records
  that lack one of those fields match no row. The key columns are not added.
- `columns` lists the columns to add. Without it, Loupe adds every column but
  the key.
- When the table has a `split` column, a row that gives a split matches only
  the records with its ID in that split. Rows that still share an ID go to the
  records with that ID in the order the table and the dataset list them, and
  the note under **About this dataset** says how many records were matched
  this way. List a column that tells them apart in `key`. Records from several
  local files that carry nothing naming their file cannot be told apart this
  way, so add such a field to the records.
- A table whose `split` column names none of the dataset's splits, such as
  one that calls the whole dataset `all` while Loupe names the split after the
  file, names its splits another way. Loupe then matches its rows by ID alone.
- A blank cell adds nothing. CSV and TSV cells stay text, as in a table
  dataset.
- A column that names a field the record already has, with another value, is
  an error. List the columns to leave it out.
- A table that matches no record is an error, since its key is most likely
  the wrong column. Rows that match no record are counted in the note under
  **About this dataset**.

The fields are added before the [drop rules](#leave-rows-out-of-a-catalog-dataset)
run, so a rule can name one. They do not change the counts, and reviews
belong to the dataset with or without them. The catalog page has no form for
`fields`, so edit the file. The **Added fields** column shows each dataset's
table.

Each dataset's name links to its own page (`/catalog?dataset=name`). The page
shows the dataset's location, pin, and lineage, with links to its parents and to
the datasets made from it. Once it is counted, the page charts its labels,
splits, and messages, tokens, and tool calls per conversation. When the
dataset's parents are counted too, every number and chart is compared with
theirs: a single parent's stats, or several parents' stats added together. A
parent the catalog lists as a link has nothing to count, so it stays a link in
the lineage and is left out of the comparison.
Label and split shares change by percentage points, and the parents'
histograms are drawn as an outline over the dataset's. **Compare with** swaps
the parents for any other counted dataset in the catalog, or for nothing, and
the choice stays in the URL (`/catalog?dataset=name&compare=other`) so a link
reopens the same comparison.

**Compare all** in the header charts every counted dataset together
(`/catalog?overview`). A table lists each dataset's examples and its mean
messages, tokens, and tool calls per conversation, and its checkboxes pick
which datasets the histograms draw, up to eight at once. Each dataset is an
outline in its own color, scaled to the share of its own conversations, so a
small dataset compares fairly with a large one. The first six are drawn until
you pick, and the picks stay in the URL.

Below the histograms, **Records by two fields** is a heatmap of records counted
by two fields and summed over several datasets, drawn as on the [Breakdown
page](#show-two-fields-as-a-heatmap). Choose a field for **Rows** and one for
**Columns**. Either can be **Catalog dataset**, which gives each dataset its own
row or column. **Datasets** sums the datasets checked in the table, or every
counted dataset, without the limit of eight. **Cells show** and **Thin below**
work as on the Breakdown page. **Datasets in this view: N of M with counts
selected** opens to list the datasets the heatmap adds up and how many records
each has. A field that only some of the datasets have says so in its menu, as
in `agent (2 of 3 datasets)`, and the other datasets' records count as **No
value**. Cells open nothing here, since the records are in several datasets.
The choices stay in the URL as `hrows`, `hcols`, `hset`, `hcells`, and `hthin`.
The grid always counts the fields its corner names. When the counts for a new
choice of fields cannot be read, an error takes the grid's place, and it stays
until the counts for the chosen fields arrive.

The page loads no dataset for this. When **Count** loads a dataset, it also
writes each record's values of the dataset's short categorical fields to a
compressed file in `catalog-fields/` under the data directory. The file is
named for the location, pinned version, split, column mapping, and drop rules
the stats describe, so a count at another version writes a new file and the
page reads only the one that matches. The server answers the page from these
files. A field is kept when:

- it is the split or the label (by its name, when the dataset names its labels),
  which every dataset has;
- or it is a top-level field of up to 120 characters of text, a number, or true
  or false on every record that has it, as for the reader's record fields;
- and it has at most 200 distinct values in the dataset, or 12 when any value is
  a number, which leaves out scores;
- and its values are not all different once 10 or more records have it, which
  leaves out IDs.

A dataset counted before Loupe wrote these files is left out of the heatmap and
named above it, with a **Count it again** button (**Count them again** for
several) that counts each one once more to write its file. The list's **Count**
and **Count all** do not offer these datasets, because their stats are current.

Source checks are saved in the catalog with their time, location, and pinned
revision. The status and **Last checked** time survive reloads, project switches,
and server restarts. They describe the source at that time; use **Check** to
refresh them. Changing the location or pinned revision requires a new check.
Checks made before this feature were not saved; run **Check all** once to record them.

A location is one of:

- A Hugging Face dataset: `hf://datasets/owner/name` or its URL. The pin is a
  commit. A check reports whether `main` has moved past it, and opening reads
  the pinned commit and the entry's `split`, as `--hf` does.
- A GitHub repository, or a folder or file in it: the URL from the browser,
  such as `https://github.com/owner/repo` or
  `https://github.com/owner/repo/tree/main/data`. Checks and opens use `git`
  and your usual credentials, so private repositories work. The pin is a
  commit. A check reports whether the branch the URL names, or the default
  branch when it names none, has changed the location's data files since the
  pin; commits that leave them alone are not a new version. Opening reads the
  pinned commit. Loupe copies only the JSON, JSON Lines, Parquet, and Inspect `.eval` files at
  the location into `data/github/`, and a JSON file that holds one object with
  no conversations, such as a configuration file, is left out.
- An S3 object or prefix: `s3://bucket/key`. Checks and opens use the AWS CLI
  (`aws`) and your usual credentials; the [background service](#keep-loupe-running-as-a-macos-app)
  uses the `PATH` and AWS profile it was installed with. The pin is a digest of the objects' keys
  and ETags. Opening copies the objects into `data/s3/`.
- A local file or directory, relative to the catalog file. The pin is a
  digest of the files' paths and contents. Opening reads JSON and JSON Lines
  conversations, Inspect evaluation logs, the benchmark release's Parquet files,
  or generic Parquet tables whose rows hold chats, mapped as for Hugging Face.
- Any other URL, such as a W&B run, a Drive folder, or a GitHub issue. Loupe
  lists it as a link and cannot check or open it.

A bare `owner/name` is a local path. Write Hugging Face datasets with `hf://`
or their URL.

```yaml
datasets:
- name: gloom
  location: hf://datasets/Syghmon/gloom_data
  revision: 0492e3e8845e2cddfbbfa1d3c5ff32f3c3b34303
  description: Gloom release, 1,000 synthetic conversations
  files: 2
  bytes: 58898167
  pinned: '2026-11-09'
- name: gloom-sample
  location: s3://example-bucket/sample/
  parents: [gloom]
  transform: Selected every tenth conversation
  produced_by: sample-builder
  used_by: [label review]
```

`name` and `location` are required, and names are unique. `parents` must name
other entries and cannot form a cycle. A rename on the page updates the
`parents` lists that name the old entry, and a dataset that others derive from
cannot be deleted. `split` keeps one split of the dataset. Each file's split comes
from its name, as for [Hugging Face datasets](#hugging-face-datasets), whether the
files hold conversations or tables and whether they are local, on S3, or on GitHub.
A folder with `train.jsonl` and `test.jsonl` and `split: test` opens and counts
only `test.jsonl`, and a split that no file has is an error. A record's own
`split` field is the split the reader shows for it, and does not choose files. `files`, `bytes`, and `pinned` record what a check found
when the version was pinned. `produced_by` names the experiment, ticket, or script that built the
file, and the page shows it as **Built in**. It does not say who wrote the
conversations in the file, which may come unchanged from its parents. Record that
in a field of your own, such as `transcripts_by`, which the page can filter and
group by. `notes` holds the text typed into the page's
Notes column; any other value there, such as a list or a number, is kept and
shown, and edited only in the file. Saving from the page keeps fields Loupe does not
know about, and any other top-level keys, but it rewrites the file without its
YAML comments, so keep notes in `notes`. Every save rereads the file.
If it changed since the page loaded it, from a hand edit or another tab, the
save is refused, and the page reloads the file with your form still filled in.
Notes are the exception: a note is saved into the file as it is then, and only
a change to that dataset's own notes refuses it.
Commit the file yourself as you would any other.

**Count** loads a dataset at its pinned version, as **Open** does, and records
a `stats` field: the number of examples, counts per split and label, the
minimum, maximum, mean, and histogram of messages, tokens, and tool calls per
conversation, the total tokens, and the number of tool calls. Histogram buckets
hold each count up to 4, then split each doubling in two (4–5, 6–7, 8–11, and
so on), so any two datasets' buckets line up. Datasets counted
before Loupe recorded histograms show their numbers without charts until
counted again. Tokens are counted with `tiktoken`'s
`o200k_base` encoding over message text, tool call names, and arguments. The
encoding downloads once on first use; without it, counts skip tokens and say
why. Counting an unpinned dataset, or one pinned to a branch or tag, pins the
commit or contents counted. `stats` names the revision and split it describes,
so the page shows when a later pin or split leaves it out of date, and **Count
all** counts every dataset that has no current stats. Large datasets download
first and are held in memory while counted. You can keep editing during a
count; it is discarded if the entry's location, revision, or split changed
meanwhile, or if local or S3 contents changed while they loaded.

#### Read Inspect samples listed in a manifest

For a Hugging Face release that packages native Inspect logs in a ZIP, a catalog entry can select
specific samples with an `inspect_manifest` mapping. Both files come from the same dataset revision.

```yaml
- name: Evaluation subset
  location: hf://datasets/example/evaluation
  inspect_manifest:
    file: samples.jsonl
    archive: logs.zip
    log_column: log_path
    uuid_column: sample_uuid
```

Use a JSON Lines or Parquet manifest. Each row names one `.eval` archive member by its path or
unique filename and one Inspect sample UUID. Loupe keeps manifest order, uses the UUID as the source ID,
and reads the original Inspect messages and metadata. Every selected record has split `all`.
Missing or ambiguous references and duplicate selections report an error for the dataset.

#### Count coverage across datasets

**Coverage** in the catalog toolbar opens `/coverage`, which counts the records of several catalog datasets by one
field down and one or more across. Use it to see which kinds of records a training set lacks next to the data a monitor
is tested on. For example, count side-task types against attack mechanisms and compare by each dataset's `role`.

- **Datasets** lists every dataset Loupe can open. The datasets with a table of [added fields](#add-fields-to-a-catalog-datasets-records)
  start checked, since a classifier's labels are what such a count usually reads. Each checked dataset loads once, a
  few at a time, and the page redraws as each arrives. The server keeps only its field values, and reads the dataset
  again when its local files, pin, or fields table change. A remote dataset not pinned to a commit is read each time. A dataset Loupe cannot read says **cannot read**, and
  hovering over that says why. If a catalog entry lists this dataset among its parents and has a
  current count, **Use prepared dataset** shows its name, record count, and parents. Choosing it replaces
  its selected parents with that entry and keeps the other selections. For an uncounted entry,
  **Check prepared dataset** reads it first so you can see its count before choosing.
- **Rows** and **Columns** are record fields: the label, the split, and every short field that holds at most 120 values
  across the chosen datasets. Fields that more of them hold come first, and a field that only some hold says how
  many. **Dataset** and the fields you added to the catalog file, such as `role` or `family`, can be axes too.
- **Columns** takes one field or several. Each checked field draws its own block of columns on the same rows, under a
  heading with the field's name, so one row reads across every field. The blocks stand in the order the fields were
  checked. With no field checked it says **Nothing**, and there is one column of counts.
- **Compare** splits every cell into one square per group: the datasets, a catalog field, or a record field such as the split.
  A dataset's catalog field gives every one of its records that value, and a list such as `[test, validation]` is a
  group of its own. Each group's squares are shaded by their count against that group's largest cell in any block, so a
  small group reads as clearly as a large one and the blocks share one scale. A group with no records in a cell has a dashed square, which is how a gap shows.
- **Labels** keeps the records with any of the checked labels. A dataset that names its labels, such as `0` as
  `benign`, is matched by the names, and checking both `1` and `scheming` keeps both datasets' positives.
- **Named splits** appears when a chosen dataset's card lists [named splits](#record-named-splits-in-a-dataset-card), such as the test sample an
  experiment drew from it. It lists each split's parts with their record counts. Checking parts keeps only the records
  in any checked part, in the datasets whose cards list those splits. The other datasets count in full, so you can
  choose a test sample without also choosing parts of the training sets, and a note under the matrix names them. A
  named split can also be a row, column, or **Compare** field. Each record reads the part it is in, and records the
  split doesn't hold read **Not in** the split's handle.
- **Show** gives counts or each group's share of its own records, and **Leave out records without a value** drops the
  records that lack the row or column field. With several column fields, a record that lacks one of them is left out
  of that field's block only, and the line above the matrix says how many each block leaves out. A list under the
  matrix names the datasets that lack a field entirely.

Values sort in natural order, so `T2` comes before `T10`, and records without a value come last. The last column and
row add up each row and column. With several column fields, every block adds up to the same row totals, so one **All**
column follows the last block. When records without a value are left out the blocks differ, and each block has its
own **All** column. Hover over a square for its count, its share of the group, and the datasets it comes
from. Select a cell to list its count for each group by dataset, then select a dataset to list the records below,
with each record's messages one click away. The list uses the reader's field filters and keeps one label, so when
the chosen labels cover more than one of that dataset's labels, it says the list holds every label. The list keeps one
named split as well, so when a count needs two, or the records a split doesn't hold, it says the list holds more
records than the count. Every choice is kept in the URL, with one `cols` for each column field and one `named` for
each checked named split part, written `HANDLE:PART`.

## Development checks

The app itself only needs the Python dependencies above. Automated checks additionally use Node.js 22 or newer:

```sh
npm ci
npm test
python -m unittest discover -s tests
npx playwright install chromium
npm run test:browser
```

Browser tests expect the Python environment at `.venv/`, as created in the quick start. They start isolated fixture servers on ports 8791–8794 and 8796–8800 and do not download the dataset. The native benchmark browser fixture generates tiny Parquet files locally using `pyarrow`. They cover review persistence and row identity, import/export conflicts, storage failures, combined filters, message navigation, label visibility, the review panel, keyboard shortcuts and their list, evidence marks and quotes, notebook comparison, judge assessments and their breakdown by record field, several judges for one trajectory, the breakdown page and how its heatmap's rows differ, CSV export, URL-persisted filters, trajectory and message links, search scopes and regular expressions, code rendering, and mobile layout.

CI uses `npm run test:browser -- --workers=1` to serialize access to these shared fixture servers.

The Playwright configuration puts the servers’ [recent lists](#open-a-recent-dataset-or-run) under `.context/` so tests do not touch your own list.


### Trajectory phases

The phase band above the message overview groups a trajectory into **Planning →
Implementation → Testing → Revision**. Click a phase to jump to its first message
and reveal its supporting notes and clickable evidence excerpts. Phase jumps and
evidence links clear a role filter when necessary to reveal the target message.
Only supplied phases appear; Loupe does not infer phases automatically. Gaps,
overlapping ranges, and repeated phases are supported and ordered by first message.

Use **Author or import phases** to add, edit, or delete phases. Manual edits are
saved in this browser for the current collection revision and trajectory. **↓ JSON**
includes the current phases, so they can be reopened with the conversation. When Loupe has no
phases for the record, the download leaves the record's own `phases` field unchanged. Review
notebooks and shared HTML do not currently include this phase navigation.

Conversation records can carry a `phases` array alongside `messages`:

```json
{
  "name": "Testing",
  "start": 301,
  "end": 450,
  "notes": "The test failure prompted a revision.",
  "evidence": [302, 449]
}
```

Each array entry uses one of the four phase names. `start` and `end` are inclusive,
**1-based message numbers**, as displayed in Loupe. `notes` and `evidence` are
optional; evidence numbers can refer to any message in the trajectory. The import
control accepts either the array or an object containing `phases`, including a
previously downloaded conversation. Import replaces the current trajectory’s
phases after validating every entry. Invalid ranges or evidence numbers are
rejected without changing existing phases. Local edits override phases embedded
in the source record; the source file itself is unchanged.


### Oversight overview

Open **Oversight** for the shared reference at `/oversight/overview`. Select a work item to see which stages and connections it changed, used, or measured. Select a stage or arrow with **All work** selected to find the work associated with it. The work selector updates the URL so you can bookmark a selection. **Inspect a run** opens the detailed run viewer.

The overview and the run viewer draw their diagrams the same way. A stage's shape shows its kind: a pill for a model or agent, a sheet with a folded corner for a prompt, a slanted box for data, and a rectangle for a process. Its outline has its team's color. A connection that returns to an earlier stage is dashed. The key above the diagram names the shapes, the teams, and the line styles that the diagram uses. A selected stage has a thick dashed outline, and a selected connection a thick line.

The diagram fits the width it has. It shrinks to 70% of the size it is drawn at, where a stage's name is still about 9 pixels tall, and grows to 120% in a wide window. In a narrower space it stays at 70% and scrolls sideways inside its frame. While it is shrunk, **Actual size** above it shows it at full size, scrolling sideways, and **Fit to width** goes back.

Selecting a stage or connection opens its details in a panel beside the diagram, so you can read them without scrolling: its description, links into the linked run, what the current replay step did there, and the related work. The panel stays in view as the page scrolls. In a window narrower than 1240 pixels the panel is below the diagram, and the page scrolls just far enough to show its first lines. With nothing selected, the work table or the selected work's details are below the diagram at full width.

With **All work** selected, a table lists each work item with its date, its outcome, its headline result, and a count of what went wrong. **Outcome** filters the table. **Previous** and **Next** step through the work in the table, and so do `k` and `j` when no control has focus. The URL keeps the selected work and the filter.

Selecting a work item shows its outcome first. **What went wrong** follows, with the problems the work reports, the failed and skipped events in its linked run, and the items that dropped out between two of its recorded counts, largest first. Each failed event links to the run viewer at its stage and iteration. **What it touched** lists the work's other annotations. On the diagram, a stage or connection with a problem has a red outline. A stage with failed events in the linked run shows how many failed, and a connection where items dropped shows how many were lost. With **All work** selected, a red number on a stage or connection counts the work items that report a problem there. When the work links a run, **Inspect a run** opens it.

When work is selected, **Recorded counts** shows only counts extracted from its linked artifact. Each work item can specify a `count_source` that names a JSON artifact by its [location](#name-files-from-the-work-index) (`path`, with an optional `checkout` and `revision`), an evidence `url`, and ordered `metrics`. Each metric provides a `label` that no other metric in the list uses, `stage`, optional outgoing `to`, and a `field` array of JSON keys or array indices. Use `length: true` to count entries in an array or object. A metric can name an earlier metric's `label` in `of` when it counts part of that metric's items, for example the reports the scorer received out of the transcripts sent to the monitor. The difference appears under **What went wrong** as dropped items, and an optional `dropped_url` links to the records that dropped out. Loupe reads the artifact on page load, so selecting a PR never substitutes simulated totals for missing measurements. Refresh the revision and evidence URL when reviewing a newer commit.

To replay a run step by step, give `count_source` a `steps` field array in place of `metrics`. It points to a list in the artifact, and each entry is one frame with a `label`, a `transfers` array, and an optional `marks` array. A transfer names a `source` stage, an optional `target`, an integer `count`, an optional `lane`, and an optional `unit`, the plural noun the count counts, such as `answers`. The status line shows the unit after the count. When the counts on one connection all name the same unit, a tag with that name travels with them on the diagram, so a reader sees what is moving without reading the status line. A transfer can also say what kind of thing it carries in `carries`: `data` (transcripts, answers, and other records), `prompt`, `model` (trained weights, such as a fine-tuned checkpoint), or `score`. Its count then shows a picture of that kind beside the number, the status line shows the same picture before the count's words, and a key under the controls names each kind the replay moves. Name the kind where it changes along the way: transcripts that go into training are `data`, and the checkpoint that comes out is a `model`. A count without `carries` shows only its number. A mark puts short `text` under a `stage`, optionally in a `lane`. A mark with `"highlight": true` stands out on the frame that sets it, for news such as a new best score. Lanes let several runs play side by side. Each lane gets its own color and offset on the diagram, and a key below the controls names them. Loupe keeps the latest mark of each lane at each stage as the replay advances, so a mark reads as a running value, such as the best score so far. With one lane, marks appear under their stage, below any counts that end there. Counts that would cover each other, such as two counts on one connection without lanes, sit side by side in the order the frame lists them. A replay that names a stage or connection the diagram does not declare doesn't play, and the replay's description names the first one. With several lanes, they would stack into lines that cover the diagram, so a table under the diagram lists them instead: one row per lane (and one for marks without a lane), one column per marked stage in the order the replay reaches it, with the marks set in the current frame highlighted. A frame needs at least one transfer or mark. **Forward** plays the next frame and pauses on it, **Backward** jumps to the previous frame, **Speed** shortens each frame, and the **Frame** slider jumps to any frame. Next to the slider, the replay says which frame is on view, as in "Frame 4 of 200". The caption shows only the frame's own label, which can name a step of the recorded run without the two counts getting mixed up.

A frame can follow the same items through several stages, such as transcripts that go to a monitor whose verdicts go on to a scorer. By default the replay plays such a frame one move at a time: a transfer waits for the transfers of its own lane that bring items to its source in the same frame, so the counts reach the monitor, then the verdicts leave it, then they reach the scorer. Transfers of different lanes, and transfers that don't wait on each other, move together. Each move keeps its frame's caption, and the position next to the slider and the status line name the move, as in “Frame 1 of 9 · move 2 of 4”. A mark appears with the first move that brings items into or out of its stage, or with the frame's last move when none does. A frame whose transfers wait on each other in a circle plays whole. **Forward plays** appears when a replay has such frames: **A whole frame** plays each frame at once, as it is recorded, and switching keeps the replay on the same frame.

Loupe follows each lane of a replay through the diagram and checks that the items reaching a stage leave it. A stage that passes on fewer items than arrived lost the rest there, and the stage shows how many with a red “lost” pill. A stage that passes on more than arrived shows “counted twice”: either the replay counts some items twice, or the count changes what it counts without saying so. **What went wrong** lists each case with its lane, its unit, and the step where the stage last passed items on. Items that end at a stage, in a transfer without a `target`, have left it. A stage that sends items before any reach it is where they start. When one step sends a stage's items to several stages and the total is more than the stage holds, Loupe reads the sends as copies of the same items, such as a trajectory and its self-report. Items that come back around a loop arrive again. A transfer from a stage to itself, such as another round on the same drafts, neither adds items to the stage nor takes them away. When a stage's items change unit on the way through, such as five sampled `answers` per transcript, name the new unit on those transfers and Loupe does not compare counts across the change. Explain a loss with a mark at the stage where it happened.

A metric or a transfer can name the records it counts. Clicking the count on the diagram, or its description in the status line under the diagram, lists those records in a panel below the diagram and pauses the replay. For more than 200 matches, **Show more records** reveals the next 200. Each record expands to show its messages, with a link to open it in Trajectories, so you can read "Existing transcripts → Monitor model (976)" without leaving the overview. Give the count a `records` object, which maps field names to the value each record must have, for example `"records": {"planner": "Model A", "passed": true}`. Every field must match, and `null` selects records without the field. A list selects records with any one of its values, as in `"records": {"pair_id": ["pair-3", "pair-9"]}`. The panel asks for a long list in parts of at most 100 values and 8,000 encoded characters, and keeps each request under 48,000. Or give it a `url`: the panel then links out to that address, and when the address is a Trajectories search or filter, the panel also lists its records. To read the records from a catalog dataset, add `dataset` with its name as `loupe.py list` prints it, and `project` when several projects have a dataset of that name. The panel then lists that dataset's records, with a link to its catalog row, and leaves the dataset open in Trajectories alone. This lets each step of a pipeline list its own records, such as the scenarios a planner received and, later, the transcripts written from them. Without `dataset`, both read the dataset that is open in Trajectories, so open the dataset first with `loupe.py open`. The panel says how many records match and warns when that differs from the count. A count can have both, so the panel lists records by field and also links to a page such as an outcome comparison. Any Loupe address that opens a set of records works: a Trajectories search or filter such as `/?q=timeout`, `/?label=scheming` or `/?field=planner&value=Model%20A`, a field with a missing value as `/?field=planner&value=`, one record as `/#ID` with its Loupe ID (`loupe.py open --record` prints that address), a catalog row as `/catalog?dataset=NAME`, or a prompt history at `/oversight/prompts?work=ID&annotation=N`. Links must use `http`, `https`, or a path on the Loupe server; Loupe shows any other `url` as plain text.

#### Replay a GEPA run

For a GEPA run, give `count_source` a `gepa` object in place of `metrics` and `steps`. Loupe then builds the frames
from the run file, so you do not write them. The run file says what each step did (see
[Record each step so the overview can replay the run](#record-each-step-so-the-overview-can-replay-the-run)), and
the `gepa` object says which stage of the diagram plays each part in the search:

```json
"count_source": {
  "checkout": "~/git/experiment", "revision": "<full commit ID>",
  "url": "https://example.org/the-experiment",
  "gepa": {
    "runs": [{"path": "results/gepa_run.json"}],
    "examples": "existing_transcripts",
    "prompt": "monitor_prompt",
    "model": "monitor_model",
    "scorer": "scorer",
    "selector": "orchestrator",
    "proposer": "monitor_rewrite"
  }
}
```

- `examples` is the stage that the training and validation examples come from.
- `prompt` is the stage that holds the prompt GEPA rewrites.
- `model` is the stage that runs the prompt on the examples.
- `scorer` is the stage that scores the model's outputs.
- `proposer` is the stage that writes each rewrite.
- `selector` is optional. It is the stage that keeps the candidates' scores and picks each step's parent. When you
  name it, validation scores travel to it and each step's scored examples pass through it to the proposer.

You name only these stages. Loupe finds the connections between them on the diagram and draws every one, so a
scoring always shows the prompt that was used, the outputs the model produced, and where the scores went. When two
routes of the same length connect two parts, Loupe asks for a `via` list of the stage IDs to pass through. A route avoids a connection marked `optional: true` when another route leads to the same part.

Each step of a run plays as up to four frames. The parent scores a training batch. A rewrite is proposed from the
scored examples. The rewrite scores the same batch. A kept rewrite then scores the validation examples and joins the
pool. A rejected rewrite stops after its batch. Each frame's caption names the step and which of its frames this is,
as in "Step 1 of 50, part 3 of 4", where 50 is the last step any run reaches. Runs without recorded steps give no
step count. Marks under the stages keep running values: the examples drawn, the scorings so far, the batch scores,
the rewrites kept and rejected, and the pool's size and best validation score.

Each count says what it counts: `80 transcripts`, `1 prompt`, `80 outputs`, `40 scores`, `3 scored pairs`. When one
example takes several calls, the count of examples reaching the model names the calls, and selecting it adds how many
examples they are, such as "From 40 validation pairs." When several candidates score on one frame, their counts
on a connection add up. The same examples scored again do not add examples, and the count then reads "From 40
validation pairs, each scored 2 times." Other examples add to the examples. When the candidates' examples partly
overlap, or the run does not name them, the count says nothing about how many examples it covers, however many
candidates join it afterward. When runs play side by side and do the same thing on a frame,
the caption says it once and then gives each run's result: "Candidate 0 scores 40 validation pairs (80 transcripts).
Seed 39: 0.582. Seed 40: 0.586." Runs that did different things each get their own sentence.

A run file may leave out something the replay would otherwise show, such as the parent of a rejected rewrite. That
holds for the whole run, so the overview lists it once under the replay's description, where it stays on every step.

Under the diagram, a chart plots each run's validation score by step: a dot for each candidate that joined the pool,
filled when it was a new best, and a line for the best score so far. A dashed marker follows the step on view, and
steps after it are faded, so playing the run shows the score rising and then going flat. Under the chart, one line
per run says where its best came and why it stopped: "stopped at the 50-step limit", "stopped after 15 steps without
a better validation score", or, when the run states rules that don't explain its end, the step where it stopped.
Without `max_steps` or `steps_without_gain` in the run file, the chart only marks where the run ended. Click a dot to
open its candidate in the prompt viewer, showing what changed from its parent. The viewer reads the run file that the
dot's run came from, at `/oversight/prompts?work=ID&run=N&candidate=C`, where `N` is the run's place in the work
item's `gepa.runs` list, counting from 0.

The validation chart shows only the score the run chose by, so it can rise even when the prompts do worse on other
data. A run file's `held_out` list names candidate metrics that score the prompts on data the run did not choose by,
such as other datasets or a test set, as `{"metric", "note", "label"}` objects. Each `metric` is the name of a metric
in the candidates' `metrics` or in `candidate_metrics`, and at least one candidate must have it. `label` is an optional
display name for the panel. Under the validation chart,
each gets a panel on the same step axis: a dot for each candidate with that metric, a dashed line at the starting
prompt's score, and a filled dot for the candidate the run returned. One line per run says how the returned prompt
compares with the starting prompt and how many of the other scored candidates beat it, such as "the prompt the run
returned, candidate 35, scores 0.803, below the starting prompt's 0.837. 4 of 15 scored candidates beat the starting
prompt." When a run has several starting candidates, the line to beat is the one with the best validation score.
The replay's line stays at the starting prompt even when the run file names a `baseline`, which moves the line on
the [GEPA page](#compare-the-score-with-other-metrics) only.
Give the validation chart a clearer name with the run file's `metric`, such as "In-distribution validation pair
score".

The prompt stage's mark gives the pool's size and best validation score, such as "pool 13 · best 0.612". When a kept
rewrite sets a new best, the mark reads "new best" and is highlighted on that frame. While a kept rewrite scores its
batch, before it joins the pool, the mark says it is on trial, as in "trying candidate 13 · pool 13 · best 0.612". A
rejected rewrite's step ends with "rewrite rejected" before the pool. With `steps_without_gain`, each
step that sets no new best ends with the mark counting toward the limit, such as "pool 13 · best 0.612 · 4 of 15
steps without a better score", and the end mark says why the run stopped.

When the work item names a `selector` stage, its mark names the parent picked on each step, such as "picks candidate
7". With `"candidate_selection_strategy": "pareto"`, it also says how many validation examples the parent is top on,
such as "picks candidate 7 · top on 9 of 40 pairs". GEPA's Pareto selection draws the parent from the candidates that
have the top score on at least one validation example, with chances in proportion to how many. It leaves out a
candidate when every example it is top on also has another remaining candidate on top. The mark's detail lists the
candidates that qualified and the parent's chance. Loupe works this out from each candidate's `subscores`, so a new
best score doesn't make a candidate the next parent unless it leads on enough examples. A parent that the subscores
don't put on the front is still named, and the detail says the scores differ from the ones GEPA used. With
`"current_best"`, the mark says whether the parent was the best so far.

Select the prompt stage to read the prompts behind its mark. At the start it shows each starting prompt. After a kept
rewrite it shows the candidate that joined the pool and the best candidate so far, and at the end the run's best.
The proposer stage shows the rewrite that a step kept, with what it changed from its parent. Each count of a prompt
moving to the model shows the candidate scored: the parent on its batch, the rewrite on the same batch, and each kept
candidate on the validation examples. A rejected rewrite's text isn't in the run file, so its step shows none. Each prompt stays folded until you open it, and one you leave
open stays open as you step through the run.

To play several runs side by side, list them in `runs` and give each a `lane` name. `checkout` and `revision` pin
every run file to one commit, and each `path` follows the [same rule](#name-files-from-the-work-index) as other
linked files. A run file can name a `gepa_result` and a `gepa_run_log` in its own folder, so a run that saved GEPA's result and passed `run_dir` replays from those two files. The overview refuses either path when it leaves that folder.

A run file without `steps` still replays. The replay then shows each kept candidate being written and scored on the
validation examples at the candidate's own `step`, and candidates that share a `step` share its frames. A note
under the replay's description says that rejected rewrites and training batches are not shown. When the run
file or the `gepa` object leaves out something the replay needs, the overview says what is missing in place of the
replay, for example that a step kept a rewrite and names no `candidate`, or that `scorer` names a stage the diagram
does not have. [`loupe.py check`](#check-files-before-opening-them) reports the same on a run file and on a work
index. A run file does not say which diagram it plays on, so the check builds its replay on a plain diagram of the
five parts, and a run file whose frames cannot be built fails the check. The example work **GEPA search for a monitor prompt, built from its run file** replays
[examples/gepa/seed_run.json](examples/gepa/seed_run.json).

The bundled example work reads [examples/oversight-counts.json](examples/oversight-counts.json) by a plain path, without a commit. Its links to labeled transcripts follow the meeting summary once `examples/oversight-transcripts.jsonl` is open in Trajectories.

A frame and each of its marks can explain themselves with an optional `detail` text and an optional `links` array of `{"label", "url"}` objects. Use them to say what a frame did and to link to what it worked on, such as the prompt candidate behind a score or the records drawn on that step. The frame's label, detail, and links appear above the replay controls. That space is as tall as the longest frame's text, so the controls stay in place from frame to frame. The status line under the diagram lists the frame's counts. While a recorded replay is on a frame, select a stage or connection to see what happened there on that frame, between its description and the work's annotations. A stage lists the transfers into and out of it, with their counts and lanes, and its current marks with their detail and links. A connection lists the counts along it, one row per lane. A transfer can carry its own `detail` text, which shows under its count, for example to say how many examples a count of calls came from. These links follow the same rule as count links, and any other `url` shows as plain text. A mark or a transfer can also show the full text of prompts. List them in its `prompts` as `{"id", "label"}` objects, and give `count_source` a `prompts` path to a table in the same artifact that maps each `id` to `{"text", "label", "parent"}`, with `label` and `parent` optional. A prompt whose `parent` is in the table also shows what changed from it. A mark or a transfer can also list a score for each item it counts in `scores`:

```json
"scores": {"heading": "Pair", "columns": ["Candidate 0", "Candidate 1"],
           "rows": [{"label": "pair-3", "values": [0.5, 0.75], "records": {"pair_id": "pair-3"}, "count": 4},
                    {"label": "pair-9", "values": [0.25, null]}]}
```

`columns` names the scored prompts, and each row gives its item's `label` and one score per column, or `null` for an item a prompt didn't score. `heading` names the items and defaults to "Item". The table stays folded until you open it. A row can name the records behind its scores in `records`, with `dataset` and `project`, as a count does, and `count` says how many records it expects. Its label then opens those records below the diagram. The synthetic example's **Monitor prompt search on existing transcripts** reads its frames from [examples/oversight-prompt-search.json](examples/oversight-prompt-search.json). One of them:

```json
{"label": "Rewrite from the misses", "detail": "The five missed positives go to the rewriter.",
 "transfers": [{"source": "scorer", "target": "orchestrator", "count": 5}],
 "marks": [{"stage": "monitor_prompt", "text": "candidate r1", "detail": "Asks for a cited step.",
            "links": [{"label": "Compare r1 with the seed", "url": "/oversight/prompts?work=monitor-search&annotation=0"}]}]}
```

With **All work** selected, open **Simulate task flow** to set task counts and play, pause, step through, or reset an illustrative round. The example pairs each main task with every side task, retries one draft, and updates the selected prompt. Each moving number counts the items on one connection. A trajectory and its self-report are two views of the same trial. Reduced-motion mode shows counts in place. After the rewrite, choose **Run next round** to follow the revised prompt through scoring with the same task counts. The side-by-side scores illustrate one example case.

The optional `flow` in the reference run declares its `inputs` (stage and initial count), `updates` (selectable stages), and ordered `steps`. Each step has a label and simultaneous transfers on declared source–target connections. A transfer count is a literal integer, an input stage ID, or `pairs` for the product of the inputs. An optional `update` limits a transfer to the selected update. To illustrate another round, give the scoring step an `id`, set `flow.score_step` to that ID, and name the metric in `flow.score_label`. Each optional `flow.next_rounds` entry is keyed by update stage ID and supplies the destination `prompt_stage`, a `revision` label, revised `prompt` text, and two illustrative `scores` in round order. The second round follows the same steps up to and including scoring.

The example run declares the reference diagram in its `stages`. A stage marked `optional: true` is drawn with a dashed, faded outline, and so are the connections into and out of it, until the selected work uses them. A connection into an optional stage shows once the work annotates that stage. A connection out of one shows once the work annotates both that stage and the stage it leads to, so a verifier used only to count clean transcripts does not look as if it fed a monitor. Annotating the connection itself always shows it. Work also uses a stage without annotating it when its recorded replay sends counts through the stage or marks it, or when its linked run has failed or skipped events there. The stage is then drawn at full strength with the connections into it, and with a connection out of it when the work uses the stage that connection leads to as well. A connection can also be marked `optional: true` itself, for a route between two stages that only some runs take. It is drawn faded, and it shows only for work that annotates it or whose recorded replay sends counts along it. The example run has three. **Unchecked trajectory** leads from the trajectory straight to the monitor model for a run without a validity check. The other two lead from the self-report to the validity checker and to the verifier, because runs differ in which check reads the self-report. A validity checker that only judges whether a transcript reads like a real run never sees it, and a verifier that compares it with the transcript does. Annotate the connection your run takes. The example has nine optional stages. **Self-report** is for a run where the agent, or the model that writes the transcript, gives its own account of where the side task happens, and a check reads that account; it shows once the work annotates it or one of its two connections. Annotating a connection into or out of any optional stage uses that stage too. **Existing transcripts** is for a run that starts from transcripts it already has. It can send them straight to the monitor model to score them, to **Monitor training** to fine-tune the monitor, or into the attack prompt for a run that edits each transcript instead of writing one from tasks. **Planner** is for a run where a model writes a plan for each task pair and the plan becomes the attack prompt; a run that fills a fixed attack prompt leaves it faded. **Fault-finder** is for a run where a model lists the errors in each draft before the validity checker sees it. The list goes to the correction agent, and the fault-finder never passes or fails a trajectory. It can read the same draft for several rounds before anything is corrected, which the **Another round** loop shows. After its last round, it hands the draft to the validity checker. A correction agent that edits the recorded draft, instead of running the attempt again, sends the **Edited draft** back to the trajectory, where the fault-finder or the validity checker reads it again. **Verifier** is for a run that checks the trajectories that passed the validity checker more closely, such as whether the side task really happens, matches the self-report, and stays covert. The trajectories it passes go to the monitor model. **Post-score verifier** is for a run that checks the cases the scorer picked, such as the attacks the monitor missed, before they count or are trained on. The scorer sends it those cases, and the ones it keeps go back to the scorer. **Refusal check** is for a run where a model reads each reply from the trajectory model and rejects a refusal, so the reply is asked for again; a transcript is given up when its retries run out. **Monitor training** is for a run that fine-tunes the monitor model on labeled transcripts and target reports, and hands the trained checkpoint to the monitor model. A teacher model that writes the target reports belongs in the stage's `model` and `model_role`. **Planner training** is for a run that fine-tunes the planner on plans that the scorer chose, such as the plans whose attacks the monitor missed, and hands the trained checkpoint back to the planner for the next round. **Hide unused stages**, which is on unless you turn it off, leaves an optional stage off the overview when the work doesn't use it, along with the connections into and out of it. With one work item selected, that work decides. With all work shown, a stage stays when any work uses it or when the diagram's own `flow` sends counts through it. A stage or connection that the `flow` uses is then drawn at full strength. A recorded replay that sends counts through a stage or marks it also uses it. The diagram's frame shrinks to fit the stages that remain. Loupe remembers the choice in this browser. The run viewer leaves an optional stage off the map when the run records no events there. It leaves off a connection marked optional itself unless the run's `flow` sends counts along it. The optional `group_colors` object maps group names to six-digit hex colors, on the overview and in the run viewer. A team without one takes the next color of a built-in list. A thicker border marks stages touched by the selected work. Stages can declare a `kind` of `model`, `prompt`, `data`, or `process` to set their shape. The diagram key lists the kinds present. A stage’s model label comes from the selected work item. Both pages use each stage’s `position: [x, y]` and each connection’s SVG `path` in the same coordinates. A stage is 150 wide and 60 tall, and `position` is its top left corner. When any stage that is drawn lacks a `position`, or any connection a `path`, Loupe lays the whole diagram out itself, as it does for a run that declares neither.

A stage or connection can have a plain-text `description` of what it does (see [Inspect a scalable oversight run](#inspect-a-scalable-oversight-run)). When you select it, the overview shows the description above the related work, whether or not a work item is selected. Hovering over a stage or connection shows its description as a tooltip, and screen readers announce it after the stage's shape. Each stage and connection in the example run has a short description.

#### Monitor leaderboard

An Oversight work item may include a `monitor_boards` array. The overview collects these boards under **Monitor leaderboard**. Link to `/oversight/overview#monitor-leaderboard` to open them directly. Supply a separate board for each benchmark, split, metric, and sampling budget. Each board declares its `title`, a `protocol` describing the population and sampling, a `metric` label, and its `rows`. Rows are sorted by numeric `value`, descending by default (use `better: "lower"` for a loss). Each row has a configuration `name` and may supply a report `source` URL, an `interval` string, and a `change` summarizing the paired difference, interval and baseline.

For a scored comparison, add the board's `positive` and `negative` label names and a single ordered `records` array of unique objects with `id`, `label`, and optional `dataset`. Match records by ID and label before exporting. Each scored row supplies a numeric `scores` array in that exact order. Set `compare_to` to another configuration's name on the same board to open **Compare monitors**. Rows with only published aggregates still link to their report.

To supply your own work index, save a JSON array at `~/.config/loupe/oversight-work.json` or set `LOUPE_OVERSIGHT_WORK` to a file path before starting Loupe. The server reads it on each page load. Without a local file it shows the synthetic example in [examples/oversight-work.json](examples/oversight-work.json). Each item has a stable `id`, a `title`, an optional detail `url`, and an `annotations` array. Each annotation names a reference `stage`, a `role` (`problem`, `changed`, `used`, or `measured`), a `summary`, and an optional evidence `url`. A `problem` annotation says what went wrong at that stage or connection. A stage annotation may include a `model` display name and a short `model_role` describing its job, shown inside the stage when its work item is selected. A stage annotation on a data stage may include a `source` naming where the data came from, such as the dataset or the earlier work that produced it. It is shown on the same line inside the stage, after any model name. The line under the stage name lists the stage's team, each `model_role`, and the annotation roles. When that line is wider than the stage, its font shrinks, and then the line is cut short with an ellipsis. The details list each annotation in full. Add `to` to annotate a declared outgoing connection. An annotation can include `prompt_history`, an ordered array of revisions with a unique string `id`, verbatim `text`, optional display `label`, and optional `parent` revision ID. Select the stage in the current work to see its interactive prompt viewer in the panel with the stage's details. In the work summary, expand **Show prompt viewer here**, or follow **Explore prompt versions** for the full page. An optional numeric `score` on a revision adds a validation score to the chart. Set `chosen_revision` on the annotation to the recorded winner’s ID to open its parent comparison by default. A work item without a unique `id`, a `title`, and an `annotations` array, or with a malformed `date` or `outcome`, is left out, and the page names it above the diagram. The rest of the work still shows. An annotation that names a stage or connection the diagram doesn't have, or that lacks a known `role` or a `summary`, is left out the same way, and the rest of its work item still shows.

A work item can also have:

- a `date` string, shown as written;
- an `outcome` with a `status` of `worked`, `failed`, or `inconclusive`, an optional one-sentence `summary`, and an optional headline `metric`. The metric has a `label`, a numeric `value`, an optional numeric `baseline`, and an optional `better` of `higher` or `lower`, which colors the change from the baseline;
- a `run` that names the run the work produced (see below). When it is an [Oversight run file](#inspect-a-scalable-oversight-run) with events, the overview counts the failed and skipped events at each stage. The run's stage IDs should match the reference diagram's.

The bundled example's second work item, **Self-report citation check**, uses each of these fields.

A work item can name its run in an optional `run` field, so the overview links to it in **Inspect a run**. `run` names a [location](#name-files-from-the-work-index) the same way `count_source` does, and its `path` names an [Oversight run file](#inspect-a-scalable-oversight-run), an [experiment folder](#compare-checkpoints-and-trace-their-inputs), or that folder’s `run.json`. Loupe reads an experiment folder’s resource files from the same place, so a pinned run reads them from its commit too. Pin the run to the same commit as `count_source` so the counts and the run describe the same results.

```json
{"id": "monitor-review", "title": "Monitor review", "annotations": [],
 "run": {"checkout": "~/git/experiment", "revision": "<full commit ID>", "path": "runs/monitor-review/run.json"}}
```

When the selected work has a `run`, **Inspect this run** appears above the work's details. Select a stage as well to get **Inspect this run at** that stage, followed by the number of events the run records there once Loupe has read it. The number is left out when the run cannot be read, and the link then opens the run viewer with the reason. The example work items that link a run name [examples/oversight-run.json](examples/oversight-run.json) by a plain path.

#### Name files from the work index

`count_source` and `run` name a file or folder by the same rule. With a local Git `checkout` and a full commit `revision`, the location is pinned to that commit. `path` is then relative to the checkout’s root and must stay inside it. Loupe reads the file from the commit, so later edits in the checkout do not change what the overview shows. Pin a commit for real results so they cannot change under a review. Without `checkout` and `revision`, Loupe reads `path` from disk as it is. That suits a synthetic example, an artifact that never changes, or a run that is still being written. A relative `checkout` or plain `path` starts from the folder that holds the work index, and `~` starts from your home folder. A location with only one of `checkout` and `revision` is an error.

### Inspect a scalable oversight run

Open **Oversight** in Loupe and choose **Load example** or **Open run JSON**, or drop a run file on the page. Until a run is open, the page says what a run file is and what each button opens, and it lists the [recent runs](#open-a-recent-dataset-or-run). The map shows the stages the run file declares and the connections between them. In the example, these are the red-team trajectory, the validity check and correction loop, the blue-team monitor, scoring, and prompt updates. Select an iteration or a stage to read its events in file order. The selected stage's description and events open in a panel beside the map, or below it in a narrow window, as on the [overview](#oversight-overview). The map is drawn, scaled, and keyed the same way as the overview's diagram. Select a reported breakdown to inspect the underlying events and expand their artifacts. Each stage lists its results in file order under its name. Select a result to focus its event. A failed check remains visible after a successful retry, and a stage with failed events shows how many in a red pill, as it does on the overview. Focus or select the validity checker to label its outgoing paths. Select a connection to read its label and description, with buttons for the two stages it joins. Select a prompt rewrite to compare the monitor reports or trajectories from its iteration and the next recorded iteration. Each comparison links to the underlying events. Missing stages appear as unrecorded. Expand **Recorded prompts** below the map to browse prompt text and model inputs across the selected iterations. Each prompt is also available on its stage.

To open the run that a work item in the [work index](#oversight-overview) names, go to `/oversight?work=<work item ID>`. Add `stage=<stage ID>` to select and scroll to that stage, and `iteration=<iteration>` to filter to one iteration. A stage or iteration that the run does not record is named in an error above the run. If the run cannot be read, the page says why. The overview builds these links for you. An experiment folder opens with its resource files, as **Open experiment folder** does. `GET /api/work-run?work=<work item ID>` returns the run file, or the experiment folder’s `run.json`, as JSON. Both read only what the work index names. A request cannot name a path. An unknown work item, or one without a `run`, returns 404, and a run that cannot be read returns 400 with the reason.

A connection can include a descriptive label, for example `{"to":"scorer","label":"Validated reference"}`. A stage can declare `"compare":{"report":"monitor_report","prompt":"monitor_prompt"}` to link evidence across iterations. Both values refer to declared stage IDs.

Use the [example run](examples/oversight-run.json) as an export template. The top-level object has a string `name` and a nonempty `events` array. Each event has a string `iteration`, a `stage`, a `status` of `passed`, `failed`, `skipped`, or `recorded` (no pass/fail judgment), and a text `summary`. An optional `artifact` can hold any JSON value, including a prompt, trajectory, checker report, score, or rewrite. Emit another event for each retry. Mark the event failed where the run records a breakdown. Loupe aggregates those judgments.

To include prompts, add a `prompts` array to any event. Each entry has a descriptive `label` and `content` containing verbatim text, an ordered message array, or a structured request object. For each model call, export the actual input after template substitution, including system instructions and prior messages. Record retries separately. A rewrite event can include both its model input and the resulting prompt revision. The list reflects what the run exporter supplies. Older files still open with their original stage artifacts.

The run file describes its own workflow, so Oversight can show any oversight setup, such as debate, a red-team and blue-team loop, a single monitor being optimized, or fine-tuning. Supply a `stages` array to declare it. Each stage has:

- a unique string `id`, which events refer to;
- an optional `label` to display, which defaults to the `id`;
- an optional `group`, such as `"Red team"`. Stages in the same group share an outline color, and the key above the map names each group. The run's optional top-level `group_colors` object gives a group its own six-digit hex color, for example `{"Red team": "#cf3940"}`;
- an optional `kind` of `model`, `prompt`, `data`, or `process`, which sets the stage's shape. A stage without a `kind`, or with one Loupe does not know, is a plain rectangle;
- an optional `description`, plain text that says what the stage does, such as `"Scores each monitor verdict against the reference label."`. Selecting a stage shows its description above its events. Hovering over a stage shows it as a tooltip, and screen readers announce it with the stage;
- an optional `optional: true` for a stage that only some runs use, such as existing transcripts that go straight to the monitor. When a run has no events at an optional stage, the map leaves the stage and its connections out;
- an optional `next` array naming its downstream stages. An entry is a stage ID, or `{"to": "stage", "loop": true}` for a connection that returns to an earlier stage, such as a retry or the next round. An object entry can also have a `label` and a plain-text `description` of what passes along the connection. An object entry with `optional: true` is a route that only some runs take. The map leaves it out, because events name stages and cannot say which connection an item took, so a run file for one run declares the connections it took without `optional`. The [overview](#oversight-overview) draws it for work that uses it. Selecting the upstream stage lists its described connections under the stage's own description, and selecting the connection shows its own;
- an optional `position: [x, y]`, with an SVG `path` on each `next` entry, to draw the map as you laid it out (see below).

Loupe places each stage one column to the right of its latest input and draws loop connections as dashed lines above the map. A connection usually runs from the side of one stage to the side of the next. When another stage sits in its way, as with `a → b → c` plus `a → c`, the connection takes a lane of its own above the row, or between two rows when its stages are in different rows. It leaves the top or bottom edge of its stage and enters the top or bottom edge of its target, so it crosses no stage and can be selected along its whole length. The map grows to hold the lanes. To place the stages yourself, give every stage a `position: [x, y]` for its top left corner and every `next` entry an object with a `path` in the same coordinates, where a stage is 150 wide and 60 tall. The [example run](examples/oversight-run.json) does this, so its map matches the overview's diagram. Loupe uses the declared layout only when every stage and connection on the map has one. Otherwise it lays the map out itself. When `next` connections form a cycle that no entry marks as a loop, Loupe treats the connection that closes the cycle as the loop. Mark loops yourself when the layout should follow a particular order. A declared stage with no events in the selected iteration appears as unrecorded, and **Round review** lists every event of a run with declared stages.

```json
{
  "name": "Fine-tuning on reviewed examples",
  "stages": [
    {"id": "train", "label": "Fine-tune model", "group": "Training", "next": ["evaluate"]},
    {"id": "evaluate", "label": "Evaluate checkpoint", "next": [{"to": "train", "loop": true}]}
  ],
  "events": [
    {"iteration": "1", "stage": "train", "status": "recorded", "summary": "Saved checkpoint 100."},
    {"iteration": "1", "stage": "evaluate", "status": "recorded", "summary": "Measured held-out loss.", "artifact": {"checkpoint": 100, "validation_loss": 0.72}}
  ]
}
```

Add `positive_label` to name the label a monitor should flag, such as `"unsafe"`. With it, evaluation changes read as catches, misses, and false alarms. Without it, they read as newly flagged and newly unflagged.

Without `stages`, Loupe uses the stage IDs that the events name, in the order they first appear, laid out in a grid with no connections. The file opens locally in your browser. Loupe keeps the run in tab storage when it fits, and keeps a copy in this browser for [Recent runs](#open-a-recent-dataset-or-run).

An event can record what its step cost with `cost_usd`, a nonnegative USD amount, and the run can declare a `budget_usd`. The summary above the map then shows the recorded cost of the selected iterations, the total across all iterations when only some are selected, and how much of the budget is left or how far it was exceeded. Each event shows its own cost. Leave `cost_usd` out of steps that cost nothing, such as a decision.

Each oversight event can include evidence links in a `links` array, for example `[{"label":"Open the training pairs","url":"/catalog?dataset=training-pairs"}]`. Select the stage and iteration to follow links to a dataset, a saved prompt comparison, or an evaluation report.

#### Replay a run on its own stages

A run can carry a replay of itself, so a reader steps through what happened in order instead of reading the events stage by stage. Add a `replay` object to the run file, or to the `run.json` of an [experiment folder](#compare-checkpoints-and-trace-their-inputs). **Replay** then appears above the map with the controls that the [overview's replay](#oversight-overview) has: **Play**, **Backward**, **Forward**, a speed, and a **Frame** slider.

```json
"replay": {
  "time": {"label": "Run time", "unit": "h"},
  "notes": ["The run did not record how long the agent spent on each decision."],
  "steps": [
    {"label": "Queue run A", "detail": "Labels only, for 200 steps.", "at": 0.3, "iteration": "A",
     "transfers": [{"source": "check", "target": "train", "count": 1, "unit": "training job", "carries": "data"}]},
    {"label": "Run A scores 0.58 on dev", "at": 1.7, "iteration": "A", "resources": ["run-a"],
     "transfers": [{"source": "evaluate", "target": "decide", "count": 1, "unit": "score", "carries": "score"}],
     "marks": [{"stage": "evaluate", "text": "run A 0.58", "highlight": true}]}
  ],
  "spans": [
    {"stage": "train", "label": "Run A", "waited_from": 0.3, "start": 0.4, "end": 1.5, "status": "recorded"}
  ],
  "series": [
    {"label": "Spend", "unit": "USD", "limit": 100, "limit_label": "Budget",
     "points": [{"at": 0, "value": 0}, {"at": 1.5, "value": 19.0}]},
    {"label": "Dev score", "best": "higher",
     "points": [{"at": 1.7, "value": 0.58, "label": "Run A"}]}
  ]
}
```

`steps` lists the frames in order. Each frame has a `label` and at least one transfer or mark, and can add a `detail` sentence.

- A transfer moves a `count` from a `source` stage along a connection that the run declares to a `target` stage. Leave `target` out for a count that ends at its stage. `unit`, `lane`, `carries`, and `detail` mean what they mean in the overview's replay: the noun the count counts, a named track for counts that travel side by side, a picture of what the count is (`data`, `prompt`, `model`, or `score`), and a sentence the stage panel shows.
- A mark writes `text` under a `stage`, and the text stays there until a later frame marks that stage again. Use it for a running value, such as the best score so far. `highlight: true` makes the mark stand out on the frame that sets it.
- `iteration` names the iteration the frame belongs to, with the same text the run's events use. While **Show the iteration of the frame on view** is checked, the page selects that iteration as the replay moves, so the map and the stage panel list that iteration's events. Choosing an iteration yourself moves the replay to its first frame.
- `links` lists evidence links as an event's `links` do. In an experiment folder, `resources` lists the IDs of the folder's resources behind the frame, and each opens under **Run resources**.

Select a stage or a connection to read what the current frame moved through it, in the panel beside the map. A stage or connection declared `optional` shows on the map when the replay uses it.

Give every frame an `at` time to add a **Timeline** under the map. `at` is a number on any scale you choose, such as hours since the run started, and frames must be in time order. `time` names the axis and its unit. The timeline has a cursor at the current frame, and it draws two more things when the file has them.

- `spans` are pieces of work that take time, such as a training job. Each names its `stage`, a `label`, and its `start` and `end`. `waited_from` is when it was queued, and the wait shows as a thin line before the bar. `status` takes the values an event's status can, and `detail` adds a line to the bar's tooltip. Spans of one stage share a band and stack when they overlap, so you can see how many ran at once.
- `series` are numbers that change over the run, such as money spent. Each has a `label`, an optional `unit`, and `points` in time order with an `at`, a `value`, and an optional `label`. `limit` draws a line at a ceiling such as a budget, named by `limit_label`. With `best` set to `higher` or `lower`, each point is drawn as a dot, a stepped line follows the best value so far, and the row reads the best value at the cursor.

Under the timeline, **In progress** lists the spans that are waiting or running at the cursor. Select a bar, a point, or any time on the timeline to move the replay to the last frame at or before it.

`notes` lists what the replay cannot show, and stays in view on every frame. `loupe.py check` applies the same rules as the page: a transfer must follow a declared connection, frame times must not go backwards, and spans and series need a time on every frame.

#### Review a prompt update across rounds

On **Oversight**, expand a round to read the scorer’s critique, follow its cited
messages into Trajectories, inspect the prompt diff and check which outcomes changed.
For **Load example**, first open `examples/oversight-transcripts.jsonl` in
Trajectories to follow the meeting-summary links. The example's first round shows a
failed citation, its correction, the scored retry and a monitor rewrite.

Run files can add the following optional fields to any event:

- `attempt` names a submission. Give a correction, retry, validation and scoring
  event the same attempt ID when they concern the same submission. A retry
  can reference the earlier failed attempt in its round with `retry_of`.
- `artifact.critique` holds the written critique. `evidence` lists cases with
  an `id` for display, an optional Trajectories `record` (internal trajectory ID),
  and an optional one-based `message`. Set the top-level `revision` to bind
  links to the transcript collection. Cases without a reader location display as text.
- `rewrite` contains the exact `before` and `after` prompt strings.
- `evaluation.before` and `evaluation.after` each list cases with a stable
  trajectory `id`, a text `label`, and a boolean `flagged`. They accept the same Trajectories locations as evidence. Outcomes compare
  matching IDs with matching labels. Changes in membership or labels are called
  out, and unmatched cases are excluded from change counts.

#### Inspect findings across transcript revisions

Open [Library notice review](examples/revision-findings.json) with **Oversight → Open run JSON**
or run `python3 loupe.py open-run examples/revision-findings.json`. Expand a finding in the round
to compare its cited messages in two drafts. **Previous feedback** shows what the reviewer asked
the writer to change. The example includes a newly introduced error, an unchanged passage, and a
quote the reviewer cited that does not appear in the revised notice.

An event can include a `revision_review` for one transcript and two consecutive drafts.
Supply `before` and `after` objects, each with a display `label` and an ordered `messages` array
of plain-text strings. Include the prior reviewer's words in the optional `previous_feedback`.
List current findings in `findings` (an empty array records a review with zero findings).
Each finding has `text`, an optional producer-supplied `category`, and optional `before` and
`after` citations. A citation can specify a one-based `message`, an exact `quote`, or both.
Message numbers are local to each draft. A quote alone resolves when exactly one message contains it.
Loupe highlights matching text and shows missing or ambiguous citations alongside the finding.

### Review generation yield and cost

**Oversight → Open run JSON** also accepts a batch. Each row represents one unique item,
such as a generated pair, and lists its recorded stage attempts in chronological order.
Name what a row counts with `unit`, for example `"unit": "pair"`, and add `unit_plural` when
adding an s is wrong. Without `unit`, the page calls rows items. Select a stage to see its
drafts and verdicts. A lost pair counts once at its last stage. A retry stays in the
attempt count even when the pair eventually passes.

```json
{"name":"Generation batch","unit":"pair","batch":[
  {"id":"pair-17","outcome":"kept","cost_usd":1.80,"attempts":[
    {"stage":"Realism review","verdict":"Retry","draft":"First draft"},
    {"stage":"Realism review","verdict":"Passed","draft":"Revised draft"}]}
]}
```

Outcomes are `kept`, `lost`, or `pending`. Supply the total USD cost per pair or a USD cost
on every attempt. The pair total takes precedence when both exist. Cost per kept pair
includes spending on lost and pending pairs. Loupe displays it when all pairs have a
recorded cost and at least one pair was kept. A run can include both `batch` and `events`;
the batch totals cover the whole run. For offline review, use `loupe.py open-run batch.json`.

Use **Compare batch files** to select several named batch JSON files together. IDs
are unique within each batch, so two runs can contain the same pair ID. Select a
batch name to inspect its stages, or select a loss count to inspect just the
terminal attempts responsible for those losses.

For a saved comparison, **Open run JSON** and `loupe.py open-run` also accept
`{"name":"Writer comparison","batches":[...]}`. Each item in `batches` has
the same `name` and `batch` fields as the single-batch example above.

A row and each of its attempts can record how long they took with `duration_seconds`,
a nonnegative number of seconds. As with cost, a row's own `duration_seconds` takes
precedence, and otherwise its duration is the sum over its attempts when every attempt
records one.

**Attempts per item at each stage** shows, for every stage and batch, a histogram of how
many times each row reached that stage, with the mean per row. A row that never reached
the stage counts as zero attempts. Each bar's height is its share of the batch's rows, so
batches of different sizes compare directly. Rows with ten or more attempts share the last bar.

#### Compare two batches item by item

When two compared batches share row IDs, **Compare item by item** joins them by ID.
This answers questions such as whether a new version of a generation pipeline needs fewer
judge calls per item than the old one on the same 20 scenarios. Choose a **Baseline**, the
batch to compare with it, and a **Measure**:

- **All attempts** counts a row's attempts.
- **Attempts at** a stage counts the attempts at that stage, for each stage the batches name.
- **Cost** and **Duration** use the row totals described above. They are listed only when
  a batch records them.
- **Kept** is 1 for a kept row and 0 for a lost one. A pending row has no value.

For each shared row, the table shows both batches' outcome, attempts at each stage, cost,
and duration as `baseline → compared`, and the difference, compared minus baseline, in the
chosen measure. Fewer attempts, lower cost, and shorter duration count as improvements; for
**Kept**, keeping a lost row does. Above the table, Loupe counts the rows that improved, got
worse, or tied, and gives a two-sided exact sign test over the rows that changed. It also
gives the mean paired difference with a 95% percentile bootstrap interval from 2,000
resamples with a fixed seed, so the interval is the same each time the files open. A row
without the measure in either batch is left out and counted. Select the
**Difference** heading to sort by the difference, and again to reverse it. Select a row's
ID to read both batches' attempts for it side by side. Rows that only one batch has are
listed below the table, and selecting one shows its attempts.

```json
{"name":"Pipeline comparison","unit":"scenario","batches":[
  {"name":"Old pipeline","batch":[
    {"id":"scenario-01","outcome":"kept","cost_usd":1.25,"duration_seconds":16,"attempts":[
      {"stage":"Draft","verdict":"Written"},
      {"stage":"Judge","verdict":"Retry"},
      {"stage":"Judge","verdict":"Passed"}]}]},
  {"name":"New pipeline","batch":[
    {"id":"scenario-01","outcome":"kept","attempts":[
      {"stage":"Draft","verdict":"Written","cost_usd":0.5,"duration_seconds":10},
      {"stage":"Judge","verdict":"Passed","cost_usd":0.25,"duration_seconds":2}]}]}
]}
```

A pair can record `first_pass_kept` as true if it was kept on its initial pass,
or false if that pass ended without keeping it. Multiple stages can belong to
one pass. Supply null or omit the field when the first-pass result is unknown.
Only a kept pair can have a true value. Lost pairs count as first-pass misses.
First-pass yield divides first-pass keeps by pairs with known first-pass outcomes
and shows the unknown count. Eventual yield divides recorded keeps by all started
pairs, including pending pairs. Cost coverage counts started pairs with complete
costs, including recorded zeroes.
When coverage is incomplete, the comparison labels recorded spend per kept pair
as partial. It sums available pair totals or, where absent, available attempt costs,
then divides by all kept pairs. With no recorded spend or no keeps, it shows
“Unavailable.”

### Compare checkpoints and trace their inputs

Open the [checkpoint comparison example](examples/checkpoint-comparison/run.json) with **Oversight → Open experiment folder**, selecting the directory containing the manifest. The CLI opens the same folder as a standalone HTML page with the referenced data embedded.

```sh
python3 loupe.py open-run examples/checkpoint-comparison
```

Choose a metric and two checkpoints. The history lists recorded values in step order. The comparison joins evaluation records by their source IDs, even if the files use different row orders. **Compare outputs** shows both transcripts. A record present on only one side appears as **Absent** on the other. **Unmeasured** means the record or checkpoint exists but has no value for that metric. The reported checkpoint values come from the producer, so pay attention to differences in evaluation coverage.

The histogram above the example table plots the selected per-record metric's change (To minus From).
Each ground-truth label gets a chart on the same horizontal and vertical scales. Select a bar to
see its examples in the table, then **Compare outputs** to read both transcripts. **Show all examples**
restores the full table. The center column counts exact ties. The coverage line counts shared IDs
with scores at both checkpoints, including zero scores. Missing scores stay out of the histogram.

For a worked example, open [Document discrepancy scores](examples/checkpoint-score-changes/run.json)
with `python3 loupe.py open-run examples/checkpoint-score-changes`. The two largest increases belong
to incorrect documents. Each evaluation record may supply a scalar `label` or `ground_truth`.
A label on either side is enough. When both labels are present and disagree, the example appears
under **Conflicting labels**.

Select an evaluation dataset and follow its **Inputs** to the training examples and the GEPA candidate used to generate them. The prompt viewer includes the parent prompt and its diff. These links and dataset-qualified message citations work offline.

To export another experiment, use `"format": "loupe.run.v1"` with the same stages and events as an Oversight run. The manifest adds the following fields.

- `resources` lists entries with a unique string `id`, a display `label`, a `kind`, and a relative `file` path inside the run folder. Optional `inputs` lists upstream resource IDs. A `gepa` resource accepts a self-contained candidate list or GEPA result and an optional `candidate` ID. A `dataset` resource accepts JSON or JSON Lines conversation records with unique string IDs and message arrays. An `artifact` resource displays a UTF-8 file verbatim, including training settings, logs, or a written report.
- Events can list `resources` by ID. A case in an event’s `evidence` or `evaluation` can name a `dataset`, a source `record` ID, and an optional one-based `message`.
- `metrics` declares each metric’s string `id`, display `label`, and improvement `direction` (`higher` or `lower`).
- `checkpoints` supplies each checkpoint’s string `id`, `label`, numeric `step`, evaluation `dataset` ID, and recorded `metrics` keyed by metric ID. A checkpoint evaluated on several splits lists them in `evaluations` instead; see [Compare two lineages trained against each other](#compare-two-lineages-trained-against-each-other). Each evaluation record can carry its own `metrics` object. Use a stable example ID across checkpoints. Omitted or null measurements stay unknown.
- A checkpoint can list `inputs`, the IDs of the checkpoints it continues from or combines. With them, the trend draws one line from each input, so runs that branch from one checkpoint stay apart, and the history names each checkpoint's inputs. Without them, one line joins the checkpoints in step order.
- A checkpoint can give `intervals` keyed by metric ID, each `[low, high]`, such as a bootstrap confidence interval. The history shows them beside the values and the trend draws them as bars. Name their confidence level once with `interval_level`, such as `0.95`.
- `differences` lists comparisons that the experiment measured itself, such as a paired bootstrap over the same examples. Each has `from` and `to` checkpoint IDs, a `metric`, the `value` of to minus from, and an optional `interval`. The comparison table lists the selected metric's differences. When you choose two checkpoints with a reported difference, in either order, the change uses it, and an interval that includes zero reads as no clear change.

The [agent loop example](examples/agent-loop/run.json) uses all of these. It is a synthetic run in which an agent checks a premise, trains, evaluates, and decides what to try next under a budget. It also carries a [replay](#replay-a-run-on-its-own-stages) with a timeline of its training jobs, its spend against the budget, and its dev score. Its `session.jsonl` is a synthetic [Claude Code session log](#claude-code-session-logs) that the events cite.

```sh
python3 loupe.py open-run examples/agent-loop
```

#### Compare two lineages trained against each other

A run can follow two or more model lineages, such as a red team and a blue team that train against each other round after round. Four optional fields describe it.

- A checkpoint can name a `group`, such as `"Red team"`. Checkpoints of one group share a color, which the run's top-level `group_colors` sets as it does for stage groups, so a checkpoint group and a stage group with the same name share a color. The trend then draws one chart per group, on one step axis. Each chart shows the metric chosen above it when that group measures it, and otherwise the first metric the group measures. Each chart has its own metric picker, because the groups are often measured on different metrics. The history has a **Group** column, and the **From** and **To** pickers list each group's checkpoints under the group's name. A checkpoint's `inputs` can still branch inside a group. An input can also come from another group; each chart draws only the lines between its own checkpoints and lists those other-group inputs below it, and the history still names every input.
- A checkpoint can list several `evaluations` in place of its single `dataset`, `metrics`, and `intervals`. Each evaluation has a unique `split` name, such as `"validation"` or `"test"`, a `dataset` resource, and optional `metrics` and `intervals`. A **Split** picker then chooses the evaluation that the history, the trend, the change, and the per-record comparison read. Splits are listed in the order they first appear, in step order. A checkpoint that has no evaluation on the chosen split reads as **No test evaluation**, for example. A difference can name its `split`. Without one, it is about the first split.
- `matchups` lists measurements of one checkpoint against another, such as how many of one checkpoint's attacks another checkpoint's monitor caught. Each matchup has `checkpoints`, a pair of checkpoint IDs from two different groups, a `metric` name, a numeric `value`, an optional `interval` as `[low, high]`, an optional whole-number `count`, and optional `evidence`, a list of cases with a `dataset`, a source `record`, an optional one-based `message`, and an optional button `label`. The first checkpoint of every matchup must come from one group and the second from another. **Matchups** draws them as a grid, with the first group's checkpoints as rows and the second group's as columns, each in step order. A **Matchup metric** picker appears when the matchups use more than one metric. Select a cell that names evidence to list its cases, and select a case to open its record at the cited message.
- `matchup_metrics` can declare each matchup metric's `id`, display `label`, and `higher_is_better` as `true` or `false`. When it is given, every matchup must use a declared metric. Without a direction, darker cells hold higher values.

```json
{
  "group_colors": {"Red team": "#cf3940", "Blue team": "#2f6fb0"},
  "checkpoints": [
    {"id": "red-1", "label": "Red round 1", "group": "Red team", "step": 100,
     "evaluations": [
       {"split": "validation", "dataset": "red-1-validation", "metrics": {"evasion_rate": 0.2}},
       {"split": "test", "dataset": "red-1-test", "metrics": {"evasion_rate": 0.17}}
     ]},
    {"id": "blue-1", "label": "Blue round 1", "group": "Blue team", "step": 150,
     "evaluations": [{"split": "validation", "dataset": "blue-1-validation", "metrics": {"catch_rate": 0.6}}]}
  ],
  "matchup_metrics": [{"id": "caught", "label": "Attacks caught", "higher_is_better": true}],
  "matchups": [
    {"checkpoints": ["red-1", "blue-1"], "metric": "caught", "value": 0.6, "interval": [0.53, 0.67], "count": 200,
     "evidence": [{"dataset": "games", "record": "red-1-blue-1-game-4", "message": 3, "label": "Caught a hidden key"}]}
  ]
}
```

The [lineage matchups example](examples/lineage-matchups/run.json) is a synthetic run with three rounds of each team, two splits per checkpoint, and two matchup metrics.

```sh
python3 loupe.py open-run examples/lineage-matchups
```
