"""Export GEPA prompt-optimization runs as one standalone HTML page.

Each run file is either the JSON of GEPA's ``GEPAResult.to_dict()`` or a Loupe
GEPA run file (see the README). The page shows each run's candidate lineage,
validation score and prompt length by step, optional theme counts, and a word
diff of every prompt against its parent or any other prompt.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import sys

from loupe_core.paths import WEB
from loupe_core.runs.experiment_folder import EVIDENCE_FILES

TEMPLATE = WEB / 'gepa_viewer.html'
DATA_MARKER = '/*__GEPA_DATA__*/null'

# A heading is a short line that starts with a capital letter, ends without
# sentence punctuation, and is not a list item. Markdown headings also count.
PLAIN_HEADING = re.compile(r'^(?![-*•\d])[A-Z][^\n]{3,90}[^.:;,!?\n]$')
MARKDOWN_HEADING = re.compile(r'^#{1,6}\s+(\S.*)$')


# The fields of a run file that name another file by path.
LINKED_FILES = ('gepa_result', 'gepa_run_log')


class RunError(ValueError):
    """A run file that cannot be read as a GEPA run."""


def headings(text):
    found = []
    for line in text.splitlines():
        line = line.strip()
        markdown = MARKDOWN_HEADING.match(line)
        if markdown:
            found.append(markdown.group(1).strip())
        elif PLAIN_HEADING.match(line) and len(line.split()) <= 14:
            found.append(line)
    return found


def load_themes(path):
    """Read theme patterns as {"name": "regex"} or [{"name": ..., "pattern": ...}]."""
    raw = json.loads(path.read_text(encoding='utf-8-sig'))
    if isinstance(raw, dict) and 'themes' in raw:
        raw = raw['themes']
    if isinstance(raw, dict):
        pairs = list(raw.items())
    elif isinstance(raw, list):
        pairs = [(t.get('name'), t.get('pattern')) for t in raw if isinstance(t, dict)]
        if len(pairs) != len(raw):
            raise ValueError(f'{path}: each theme must be an object with "name" and "pattern"')
    else:
        raise ValueError(f'{path}: themes must be an object or a list')
    themes = []
    for name, pattern in pairs:
        if not isinstance(name, str) or not name or not isinstance(pattern, str) or not pattern:
            raise ValueError(f'{path}: each theme needs a non-empty name and pattern')
        try:
            themes.append((name, re.compile(pattern, re.IGNORECASE)))
        except re.error as exc:
            raise ValueError(f'{path}: theme {name!r} has an invalid pattern: {exc}') from exc
    if not themes:
        raise ValueError(f'{path}: no themes')
    return themes


def _number(value, what):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise RunError(f'{what} must be a number')
    try:
        number = float(value)
    except OverflowError as exc:
        raise RunError(f'{what} must be finite') from exc
    if not math.isfinite(number):
        raise RunError(f'{what} must be finite')
    return number


def _safe_id(value, what):
    """Preserve ID types and reject numbers JavaScript cannot represent exactly."""
    if isinstance(value, bool) or not isinstance(value, (int, str)):
        raise RunError(f'{what} must be an integer or a string, not a boolean')
    if isinstance(value, int) and abs(value) > 2**53 - 1:
        raise RunError(f'{what} must be a JavaScript-safe integer; use a string for larger IDs')
    return value


def _texts(value, what, default_component='prompt'):
    if isinstance(value, str):
        return {default_component: value}
    if isinstance(value, dict) and value and all(isinstance(k, str) and isinstance(v, str) for k, v in value.items()):
        return dict(value)
    raise RunError(f'{what} must be a string or an object of component names to strings')


def _subscores(value, what):
    if value is None:
        return None
    if isinstance(value, list):
        value = {str(i): v for i, v in enumerate(value)}
    if not isinstance(value, dict):
        raise RunError(f'{what} must be an object of example IDs to scores')
    return {str(k): _number(v, f'{what}[{k!r}]') for k, v in value.items()}


def _interval(value, point, what):
    """A metric's [low, high] interval. The candidate must have a value for the metric."""
    if not isinstance(value, list) or len(value) != 2:
        raise RunError(f'{what} must be a list of two numbers, [low, high]')
    low, high = (_number(v, what) for v in value)
    if low > high:
        raise RunError(f'{what} lists its high end before its low end')
    if point is None:
        raise RunError(f'{what} has no value for the interval to surround')
    return [low, high]


def _baseline(meta, cands, history):
    """The candidate the page draws a reference line at, and its label. A run file names it with "baseline".
    Otherwise it is the starting candidate with the best score, as the overview's line to beat is."""
    label = meta.get('baseline_label')
    if label is not None and (not isinstance(label, str) or not label.strip()):
        raise RunError('"baseline_label" must be non-empty text')
    if meta.get('baseline') is not None:
        baseline = _safe_id(meta['baseline'], '"baseline"')
        if baseline not in [c['id'] for c in cands]:
            raise RunError(f'"baseline" names unknown candidate {baseline!r}')
        return baseline, label or 'Baseline'
    starts = [c for c in cands if not c['parents']]
    if history or not starts:
        return None, None
    start = max(starts, key=lambda c: (c['score'] is not None, c['score'] or 0))
    return start['id'], label or 'Starting prompt'


def from_gepa_result(raw):
    """Map GEPAResult.to_dict() output to Loupe's candidate list."""
    if not isinstance(raw, dict):
        raise RunError('a GEPA result must hold a JSON object')
    candidates, parents, scores = raw.get('candidates'), raw.get('parents'), raw.get('val_aggregate_scores')
    if not isinstance(candidates, list) or not isinstance(parents, list) or not isinstance(scores, list):
        raise RunError('a GEPA result needs "candidates", "parents", and "val_aggregate_scores" lists')
    if not len(candidates) == len(parents) == len(scores):
        raise RunError('"candidates", "parents", and "val_aggregate_scores" must have the same length')
    subscores = raw.get('val_subscores')
    if subscores is None:
        subscores = [None] * len(candidates)
    if not isinstance(subscores, list) or len(subscores) != len(candidates):
        raise RunError('"val_subscores" must have one entry per candidate')
    # GEPA wraps a plain-string seed as {"current_candidate": text}; show it as "prompt".
    str_key = raw.get('_str_candidate_key')
    if str_key is not None and not isinstance(str_key, str):
        raise RunError('"_str_candidate_key" must be a string or null')
    out = []
    for i, (texts, parent_ids, score, sub) in enumerate(zip(candidates, parents, scores, subscores)):
        if not isinstance(parent_ids, list):
            raise RunError(f'parents[{i}] must be a list')
        if str_key and isinstance(texts, dict) and str_key in texts:
            texts = {('prompt' if k == str_key else k): v for k, v in texts.items()}
        out.append({'id': i, 'parents': [p for p in parent_ids if p is not None], 'step': i,
                    'score': score, 'text': texts, 'subscores': sub})
    return out, raw.get('best_idx')


def read_evidence(read, spec):
    """Read the three revision-bound sidecars of a run manifest. `read` returns the bytes of the file with a given
    name beside the manifest."""
    names = EVIDENCE_FILES
    if not isinstance(spec, dict) or spec.get('version') != 1 or not isinstance(spec.get('files'), dict):
        raise RunError('expected an evidence version 1 file manifest')
    documents = []
    for name in names:
        data = read(name)
        if hashlib.sha256(data).hexdigest() != spec['files'].get(name):
            raise RunError(f'{name} differs from the revision recorded in the run')
        documents.append(json.loads(data))
    dataset, findings, coverage = documents
    if not all(isinstance(doc, dict) for doc in documents) or not isinstance(dataset.get('records'), list):
        raise RunError('expected a conversation dataset, findings layer, and coverage object')
    if findings.get('revision') != spec['files'][names[0]]:
        raise RunError('findings belong to another dataset revision')
    records = {}
    annotations = {}
    for index, record in enumerate(dataset['records']):
        if not isinstance(record, dict):
            raise RunError('expected a conversation object')
        rid = record.get('id')
        if not isinstance(rid, str) or not rid or rid in records or not isinstance(record.get('messages'), list):
            raise RunError('evidence records need unique string IDs and a messages array')
        if not all(isinstance(message, dict) for message in record['messages']):
            raise RunError(f'{rid}: invalid transcript message')
        for field in ('monitor_answers', 'saved_scores'):
            entries = record.get(field, [])
            if not isinstance(entries, list) or not all(isinstance(entry, dict) and
                    isinstance(entry.get('source'), dict) and 'prompt' in entry for entry in entries):
                raise RunError(f'{rid}: {field} must contain sourced assessments with a prompt ID')
        for answer in record.get('monitor_answers', []):
            flags = answer.get('flagged', [])
            if not isinstance(flags, list) or not all(isinstance(flag, dict) for flag in flags):
                raise RunError(f'{rid}: invalid monitor quotations')
        records[rid] = record
        record['findings'] = []
        annotations[f"{record.get('split') or 'all'}-{index:04d}-{rid}"] = record['findings']
    if not isinstance(findings.get('layers'), list):
        raise RunError('expected a findings layer list')
    for layer in findings['layers']:
        if not isinstance(layer, dict) or not isinstance(layer.get('annotations'), list):
            raise RunError('expected a layer with annotations')
        for finding in layer['annotations']:
            if not isinstance(finding, dict) or not isinstance(finding.get('trajectory_id'), str):
                raise RunError('expected findings with a trajectory_id')
            target = annotations.get(finding['trajectory_id'])
            if target is None:
                raise RunError('finding names an unknown trajectory')
            target.append(finding)
    examples = spec.get('examples')
    if not isinstance(examples, dict) or any(
        not isinstance(ids, list) or not ids or any(not isinstance(i, str) or i not in records for i in ids)
        for ids in examples.values()
    ):
        raise RunError('each evidence example must name one or more supplied records')
    return {'examples': examples, 'records': records, 'coverage': coverage,
            'revision': findings['revision']}


def read_run(path, themes=None):
    """Read one run file into the page's run shape."""
    try:
        raw = json.loads(path.read_text(encoding='utf-8-sig'))
    except json.JSONDecodeError as exc:
        raise RunError(f'{path}: not valid JSON ({exc})') from exc
    if not isinstance(raw, dict):
        raise RunError(f'{path}: a run file must hold a JSON object')
    def beside(name):
        # The person who names a run file on the command line chose its folder, so a path in it is followed as
        # written: into a subfolder, out of the folder, or through a symbolic link.
        return (path.parent / name).read_bytes()
    try:
        return _build_run(path, raw, themes, read=beside)
    except RunError as exc:
        raise RunError(f'{path}: {exc}') from exc


def read_inline_run(name, raw):
    """Decode a self-contained resource without following paths in an uploaded manifest."""
    if not isinstance(raw, dict) or 'evidence' in raw or any(key in raw for key in LINKED_FILES):
        raise RunError(f'{name} must contain a self-contained GEPA result or candidate list')
    return _build_run(Path(name), raw, None)


def _no_other_files(name):
    raise RunError(f'this run was opened without its folder, so it cannot name the file {name!r}')


def _build_run(path, raw, themes, *, history=False, read=_no_other_files):
    """The page's run shape. `path` gives the run its default ID and title, and is never opened. `read` returns the
    bytes of a file that the run names, which is the only way a file the run names is reached. The default reads
    nothing, so a caller that hands over a run without its folder cannot be made to read from disk."""
    meta = raw
    best = raw.get('best')
    x_label = raw.get('x_label')
    if 'gepa_result' in raw:
        if not isinstance(raw['gepa_result'], str) or not raw['gepa_result']:
            raise RunError('"gepa_result" must be a non-empty path string')
        try:
            result = json.loads(read(raw['gepa_result']))
        except RunError:
            raise
        except (OSError, ValueError) as exc:
            raise RunError(f'cannot read gepa_result {raw["gepa_result"]}: {exc}') from exc
        candidates, result_best = from_gepa_result(result)
        x_label = x_label or 'Order found'
    elif 'val_aggregate_scores' in raw:
        candidates, result_best = from_gepa_result(raw)
        meta = {}
        x_label = 'Order found'
    elif isinstance(raw.get('candidates'), list):
        candidates, result_best = raw['candidates'], None
    else:
        raise RunError('expected a GEPA result or a Loupe GEPA run with a "candidates" list')
    if not candidates:
        raise RunError('the run has no candidates')

    extra_metrics = meta.get('candidate_metrics', {})
    if not isinstance(extra_metrics, dict):
        raise RunError('"candidate_metrics" must be an object of candidate IDs to metrics')
    extra_intervals = meta.get('candidate_metric_intervals', {})
    if not isinstance(extra_intervals, dict):
        raise RunError('"candidate_metric_intervals" must be an object of candidate IDs to metric intervals')
    extra_reflections = meta.get('candidate_reflections', {})
    if not isinstance(extra_reflections, dict) or not all(isinstance(v, str) for v in extra_reflections.values()):
        raise RunError('"candidate_reflections" must be an object of candidate IDs to text')

    cands: list[dict] = []
    components: list[str] = []
    declared = set()  # The IDs of candidates that give their own "step".
    for n, c in enumerate(candidates):
        what = f'candidate {n}'
        if not isinstance(c, dict):
            raise RunError(f'{what} must be an object')
        cid = _safe_id(c.get('id', n), f'{what}: "id"')
        what = f'candidate {cid!r}'
        parents = c.get('parents', [] if c.get('parent') is None else [c['parent']])
        # GEPAResult.to_dict() gives a starting candidate the parents [None]. null means no parent.
        if parents is None:
            parents = []
        if not isinstance(parents, list):
            raise RunError(f'{what}: "parents" must be a list')
        parents = [p for p in parents if p is not None]
        for parent in parents:
            _safe_id(parent, f'{what}: parent IDs')
        texts = _texts(c.get('text'), f'{what}: "text"')
        if cands and set(texts) != set(components):
            raise RunError(f'{what}: component names must match every candidate in the run')
        for name in texts:
            if name not in components:
                components.append(name)
        own_metrics = c.get('metrics', {})
        added_metrics = extra_metrics.get(str(cid), {})
        if not isinstance(own_metrics, dict):
            raise RunError(f'{what}: "metrics" must be an object')
        if not isinstance(added_metrics, dict):
            raise RunError(f'"candidate_metrics" entry {str(cid)!r} must be an object')
        metrics = {**own_metrics, **added_metrics}
        metrics = {str(k): None if v is None else _number(v, f'{what}: metric {k!r}') for k, v in metrics.items()}
        own_intervals = c.get('metric_intervals', {})
        added_intervals = extra_intervals.get(str(cid), {})
        if not isinstance(own_intervals, dict):
            raise RunError(f'{what}: "metric_intervals" must be an object of metric names to [low, high]')
        if not isinstance(added_intervals, dict):
            raise RunError(f'"candidate_metric_intervals" entry {str(cid)!r} must be an object')
        intervals = {str(k): _interval(v, metrics.get(str(k)), f'{what}: interval of metric {k!r}')
                     for k, v in {**own_intervals, **added_intervals}.items()}
        reflection = c.get('reflection')
        if reflection is not None and not isinstance(reflection, str):
            raise RunError(f'{what}: "reflection" must be text')
        if str(cid) in extra_reflections:
            if reflection is not None:
                raise RunError(f'{what} has a "reflection" and a "candidate_reflections" entry. Give one of them')
            reflection = extra_reflections[str(cid)]
        if 'step' in c:
            declared.add(cid)
        raw_step = c.get('step', n)
        step = _number(raw_step, f'{what}: "step"')
        # A float can't hold every large integer, so two different steps could share one place on the chart.
        if isinstance(raw_step, int) and int(step) != raw_step:
            raise RunError(f'{what}: "step" {raw_step} is too large to place exactly. Number the steps from 0.')
        cand = {
            'id': cid,
            'parents': parents,
            'step': step,
            # A null or absent score marks a candidate that was proposed but never evaluated.
            'score': None if c.get('score') is None else _number(c['score'], f'{what}: "score"'),
            'metrics': metrics,
            'subscores': _subscores(c.get('subscores'), f'{what}: "subscores"'),
            'texts': texts,
            'words': {k: len(v.split()) for k, v in texts.items()},
            'headings': {k: headings(v) for k, v in texts.items()},
        }
        if intervals:
            cand['intervals'] = intervals
        if reflection:
            cand['reflection'] = reflection
        if history:
            cand['label'] = str(c.get('label') or cid)
        if themes:
            cand['themes'] = {k: [len(rx.findall(v)) for _, rx in themes] for k, v in texts.items()}
        cands.append(cand)

    ids = [c['id'] for c in cands]
    if len(set(map(str, ids))) != len(ids):
        raise RunError('candidate IDs must be unique')
    for c in cands:
        for p in c['parents']:
            if p not in ids:
                raise RunError(f'candidate {c["id"]!r} names unknown parent {p!r}')
    # Kahn's algorithm handles multiple parents without recursive depth limits.
    children: dict[str, list[str]] = {cid: [] for cid in ids}
    remaining = {c['id']: len(set(c['parents'])) for c in cands}
    for c in cands:
        for parent in set(c['parents']):
            children[parent].append(c['id'])
    ready = [cid for cid in ids if remaining[cid] == 0]
    visited = 0
    while ready:
        parent = ready.pop()
        visited += 1
        for child in children[parent]:
            remaining[child] -= 1
            if remaining[child] == 0:
                ready.append(child)
    if visited != len(ids):
        raise RunError('candidate parent references contain a cycle')
    for field in ('candidate_metrics', 'candidate_metric_intervals', 'candidate_reflections'):
        for key in meta.get(field, {}):
            if key not in map(str, ids):
                raise RunError(f'"{field}" names unknown candidate {key!r}')

    if best is None:
        best = result_best
    scored = [c for c in cands if c['score'] is not None]
    if best is None and not history and scored:
        best = max(scored, key=lambda c: c['score'])['id']
    if best is not None:
        _safe_id(best, 'best candidate')
    if best is not None and best not in ids:
        raise RunError(f'best candidate {best!r} is not in the run')

    baseline, baseline_label = _baseline(meta, cands, history)

    rejected = meta.get('rejected_steps', [])
    if not isinstance(rejected, list):
        raise RunError('"rejected_steps" must be a list of numbers')
    seeded = meta.get('seeded_from')
    if seeded is not None and not (isinstance(seeded, dict) and 'run' in seeded and 'candidate' in seeded):
        raise RunError('"seeded_from" must be an object with "run" and "candidate"')
    from loupe_core.runs.gepa_facts import ReplayError, read_facts, with_run_log
    try:
        # GEPA's own run_log.json, when the run file names it, says what each step did.
        replay = read_facts(with_run_log(meta, lambda name: json.loads(read(name)), ids), cands)
    except ReplayError as exc:
        raise RunError(str(exc)) from exc
    # A run with its own "x_label" places its candidates and rejected steps on that axis, which the steps' numbers
    # don't share. Otherwise the chart's axis is the step number.
    # An empty "x_label" is no label, and the chart then shows its default axis.
    if replay['steps'] is not None and not raw.get('x_label'):
        # The steps say which rewrites were discarded, so the run file need not list them twice.
        discarded = [s['number'] for s in replay['steps'] if s['proposed'] and not s['accepted']]
        if 'rejected_steps' in meta and {_number(s, '"rejected_steps" entry') for s in rejected} != set(discarded):
            raise RunError(f'"rejected_steps" lists {rejected!r}, but the run\'s steps reject {discarded!r}. '
                           'Leave "rejected_steps" out.')
        rejected = discarded
        # The chart places each candidate at the step that kept it, on the same axis as the rejected steps.
        # A GEPA result orders its candidates but does not say when each was found, so the steps place all of
        # them. A candidate listed in the run file may give its own "step", which must agree with the steps.
        found = {s['candidate']: s['number'] for s in replay['steps'] if s['accepted']}
        # The starting candidates come before every step, which a run may number from 0 or lower.
        first = min(s['number'] for s in replay['steps'])
        start = min(0, first - 1)
        for cand in cands:
            place = float(found.get(cand['id'], start))
            if 'gepa_result' not in raw and cand['id'] in declared:
                if cand['id'] in found and cand['step'] != place:
                    raise RunError(f'candidate {cand["id"]!r} is at "step" {cand["step"]:g}, but step '
                                   f'{found[cand["id"]]} kept it. Leave out the candidate\'s "step".')
                if cand['id'] not in found and cand['step'] >= first:
                    raise RunError(f'starting candidate {cand["id"]!r} is at "step" {cand["step"]:g}, but the '
                                   f'run\'s first step is {first}. Leave out the candidate\'s "step".')
                continue
            cand['step'] = place
        x_label = 'GEPA step'

    return {
        'id': str(meta.get('id') or path.stem),
        'group': str(meta.get('group') or ''),
        'title': str(meta.get('title') or path.stem),
        'description': str(meta.get('description') or ''),
        'metric': str(meta.get('metric') or 'Validation score'),
        'metricNote': str(meta.get('metric_note') or ''),
        'xLabel': str(x_label or 'GEPA step'),
        'outcome': str(meta.get('outcome') or ''),
        'best': best,
        'baseline': baseline,
        'baselineLabel': baseline_label,
        'rejectedSteps': [_number(s, '"rejected_steps" entry') for s in rejected],
        'seededFrom': seeded,
        'components': components,
        'cands': cands,
        'evidence': read_evidence(read, raw['evidence']) if 'evidence' in raw else None,
        'replay': replay,
    }


def prompt_history_page(title, note):
    """Open an oversight annotation with the same viewer used by standalone GEPA reports."""
    revisions = note.get('prompt_history')
    if not isinstance(revisions, list) or not all(isinstance(r, dict) and isinstance(r.get('id'), str)
                                                  and isinstance(r.get('text'), str) for r in revisions):
        raise RunError('invalid prompt history')
    raw = {'title': title, 'description': str(note.get('summary') or ''), 'x_label': 'Revision order',
           'candidates': revisions, 'best': note.get('chosen_revision')}
    run = _build_run(Path('history'), raw, None, history=True)
    run['history'] = True
    return build_page([run], f'{title} · Prompt versions')


def build_page(runs, title, themes=None, theme_note=None, *, initial_candidate=None):
    ids = [r['id'] for r in runs]
    if len(set(ids)) != len(ids):
        raise RunError('run IDs must be unique; set "id" in the run files')
    by_id = {r['id']: r for r in runs}
    for r in runs:
        seeded = r['seededFrom']
        if seeded is None:
            continue
        source = by_id.get(str(seeded['run']))
        if source is None:
            raise RunError(f'run {r["id"]!r} is seeded from unknown run {seeded["run"]!r}')
        _safe_id(seeded['candidate'], f'run {r["id"]!r}: seeded candidate')
        if seeded['candidate'] not in [c['id'] for c in source['cands']]:
            raise RunError(f'run {r["id"]!r} is seeded from unknown candidate {seeded["candidate"]!r}')
        seeded['run'] = str(seeded['run'])
    # Every run has at most one seed source; walk parent links iteratively.
    checked = set()
    for run_id in ids:
        path = set()
        current = run_id
        while current not in checked:
            if current in path:
                raise RunError(f'seeded_from references contain a cycle at run {current!r}')
            path.add(current)
            seeded = by_id[current]['seededFrom']
            if seeded is None:
                break
            current = seeded['run']
        checked.update(path)
    data = {
        'title': title,
        'themes': [name for name, _ in themes] if themes else None,
        'themeNote': theme_note,
        'runs': runs,
        'initialCandidate': initial_candidate,
    }
    # Keep "</script>" and "<!--" in prompt text from ending the script element.
    # Parse JSON rather than evaluate an object literal: "__proto__" must remain
    # an ordinary own key. Escape the outer JS string for the HTML script context.
    try:
        text = json.dumps(data, ensure_ascii=False, allow_nan=False)
    except ValueError as exc:
        raise RunError('the page data holds NaN or Infinity, which JSON.parse rejects') from exc
    encoded = json.dumps(text, ensure_ascii=True).replace('<', '\\u003c')
    payload = f'JSON.parse({encoded})'
    template = TEMPLATE.read_text(encoding='utf-8')
    if DATA_MARKER not in template:
        raise RuntimeError(f'{TEMPLATE} is missing its data marker')
    escaped_title = title.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')
    diff = TEMPLATE.with_name('prompt-diff.mjs').read_text().split('export {')[0]
    model = TEMPLATE.with_name('gepa-model.mjs').read_text().split('export {')[0]
    template = template.replace('/*__GEPA_MODEL__*/', model).replace('/*__PROMPT_DIFF__*/', diff)
    return template.replace('<title>GEPA runs</title>', f'<title>{escaped_title}</title>', 1).replace(DATA_MARKER, payload, 1)


def prompt_workspace(shell, page):
    """Place the standalone viewer's styles and contents inside Loupe's shared page."""
    styles = page.split('<style>', 1)[1].split('</style>', 1)[0]
    viewer = page.split('<main>', 1)[1].rsplit('</body>', 1)[0]
    shell = shell.replace('<style>', '<style>' + styles + '\n', 1)
    return shell.replace('<!-- GEPA viewer --></main>', viewer, 1)


def uploaded_page(files):
    """The page of an uploaded run folder: its manifest and three evidence files, as (name, bytes) pairs. The
    upload is read from memory and nothing is read from disk, so a manifest cannot reach a file outside it."""
    names = {'run.json', *EVIDENCE_FILES}
    if len(files) != len(names) or {name for name, _ in files} != names:
        raise RunError('Select a run folder containing the manifest and its three evidence files')
    uploaded = dict(files)
    manifest = json.loads(uploaded['run.json'])
    if not isinstance(manifest, dict) or 'evidence' not in manifest:
        raise RunError('Uploaded run manifests must include their candidates and evidence file hashes')
    linked = [key for key in LINKED_FILES if key in manifest]
    if linked:
        # An uploaded folder brings only the four files above, so a path in its manifest has nothing to name.
        raise RunError(f'An uploaded run manifest cannot name other files with "{linked[0]}". Put the '
                       + ('candidates' if linked[0] == 'gepa_result' else 'steps') + ' in run.json')

    def among_uploaded(name):
        if name not in names or name == 'run.json':
            raise RunError(f'{name!r} is not one of the uploaded evidence files')
        return uploaded[name]
    try:
        run = _build_run(Path('run.json'), manifest, None, read=among_uploaded)
    except RunError as exc:
        raise RunError(f'run.json: {exc}') from exc
    return build_page([run], run['title'])


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('runs', type=Path, nargs='+', metavar='RUN',
                        help='GEPAResult.to_dict() JSON or a Loupe GEPA run file; order sets the tab order')
    parser.add_argument('-o', '--output', type=Path, required=True, help='Destination HTML file')
    parser.add_argument('--title', default='GEPA runs', help='Page title')
    parser.add_argument('--themes', type=Path, metavar='FILE',
                        help='JSON of theme names to regular expressions, counted in every prompt')
    parser.add_argument('--force', action='store_true', help='Replace an existing output file')
    args = parser.parse_args(argv)
    if args.output.exists() and not args.force:
        parser.error(f'Output already exists: {args.output}; use --force to replace it')
    try:
        themes, note = None, None
        if args.themes:
            themes = load_themes(args.themes)
            raw = json.loads(args.themes.read_text(encoding='utf-8-sig'))
            note = raw.get('note') if isinstance(raw, dict) and isinstance(raw.get('note'), str) else None
        runs = [read_run(path, themes) for path in args.runs]
        html = build_page(runs, args.title, themes, note)
        with args.output.open('w' if args.force else 'x', encoding='utf-8') as output:
            output.write(html)
    except (OSError, ValueError) as exc:
        parser.error(str(exc))
    total = sum(len(r['cands']) for r in runs)
    print(f'Exported {len(runs)} run(s) with {total} prompts to {args.output}', file=sys.stderr)


if __name__ == '__main__':
    main()
