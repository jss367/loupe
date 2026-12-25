"""Exercise export_gepa.py: both input formats, validation errors, escaping, and safe output."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
from http.server import ThreadingHTTPServer
from typing import Any
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import ProxyHandler, Request, build_opener

from loupe_core.runs.experiment_folder import EVIDENCE_FILES
from loupe_core.runs.export_gepa import RunError, _build_run, headings, read_run, uploaded_page

ROOT = Path(__file__).resolve().parents[1]
EXAMPLES = ROOT / 'examples' / 'gepa'


def page_data(html):
    start = html.index('const DATA = ') + len('const DATA = ')
    expression = html[start:html.index(';\n', start)]
    assert expression.startswith('JSON.parse(') and expression.endswith(')')
    return json.loads(json.loads(expression[len('JSON.parse('):-1]))


class ExportGepaTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name)
        self.output = self.path / 'gepa.html'

    def run_cli(self, *args):
        return subprocess.run([sys.executable, str(ROOT / 'export_gepa.py'), *map(str, args)],
                              cwd=self.path, capture_output=True, text=True)

    def write(self, name, data):
        path = self.path / name
        path.write_text(json.dumps(data), encoding='utf-8')
        return path

    def test_examples_export_with_lineage_metrics_and_themes(self):
        result = self.run_cli(EXAMPLES / 'seed_run.json', EXAMPLES / 'followup_run.json',
                              '--themes', EXAMPLES / 'themes.json', '--title', 'Example', '-o', self.output)
        self.assertEqual(result.returncode, 0, result.stderr)
        html = self.output.read_text(encoding='utf-8')
        self.assertTrue(html.startswith('<!doctype html>'))
        self.assertIn('<title>Example</title>', html)
        data = page_data(html)
        self.assertEqual([r['id'] for r in data['runs']], ['seed-run', 'followup'])
        self.assertEqual(data['themes'][0], 'Checks and tests')
        self.assertIn('rough proxy', data['themeNote'])
        seed, followup = data['runs']
        self.assertEqual(seed['best'], 3)
        self.assertEqual(seed['rejectedSteps'], [3])
        self.assertEqual(seed['cands'][1]['headings']['prompt'], ["Check the agent's actions", 'Score'])
        self.assertEqual(seed['cands'][0]['metrics'], {'test AUROC': 0.71, 'outside detection rate': 0.62})
        self.assertEqual(seed['cands'][0]['intervals'], {'test AUROC': [0.64, 0.78]})
        self.assertEqual((seed['baseline'], seed['baselineLabel']), (0, 'Starting prompt'))
        self.assertIn('edited test', seed['replay']['steps'][1]['reflection'])
        self.assertEqual(seed['replay']['held_out'][0]['label'], 'Test AUROC')
        self.assertIsNone(seed['cands'][2]['metrics']['test AUROC'])
        # GEPAResult.to_dict(): the string-seed key becomes "prompt", None parents drop, best_idx is kept.
        self.assertEqual(followup['components'], ['prompt'])
        self.assertEqual(followup['cands'][0]['parents'], [])
        self.assertEqual(followup['cands'][2]['parents'], [1])
        self.assertEqual(followup['best'], 2)
        self.assertEqual(followup['xLabel'], 'Order found')
        self.assertEqual(followup['cands'][2]['metrics'], {'held-out score': 0.76})
        self.assertEqual(followup['cands'][1]['subscores']['new-01'], 0.7)
        self.assertEqual(followup['seededFrom'], {'run': 'seed-run', 'candidate': 3})
        self.assertEqual(seed['cands'][0]['themes']['prompt'], [0, 0, 0, 0])

    def test_bare_gepa_result_and_multiple_components(self):
        run = self.write('bare.json', {
            'candidates': [{'monitor': 'Watch.', 'editor': 'Edit.'}, {'monitor': 'Watch closely.', 'editor': 'Edit.'}],
            'parents': [[None], [0]], 'val_aggregate_scores': [0.4, 0.6],
            'val_subscores': [[0.4, 0.4], [0.6, 0.6]], 'best_idx': 1})
        result = self.run_cli(run, '-o', self.output)
        self.assertEqual(result.returncode, 0, result.stderr)
        (r,) = page_data(self.output.read_text())['runs']
        self.assertEqual(r['id'], 'bare')
        self.assertEqual(r['components'], ['monitor', 'editor'])
        self.assertEqual(r['cands'][1]['words'], {'monitor': 2, 'editor': 1})
        self.assertEqual(r['cands'][0]['subscores'], {'0': 0.4, '1': 0.4})
        self.assertIsNone(page_data(self.output.read_text())['themes'])

    def test_safe_integer_id_boundaries_and_references(self):
        limit = 2**53 - 1
        good = {'id': 0, 'score': .5, 'text': 'x'}
        for value in [limit + 1, limit + 2, -limit - 1, -limit - 2]:
            cases = [
                {'candidates': [{**good, 'id': value}]},
                {'candidates': [{**good, 'parents': [value]}]},
                {'candidates': [good], 'best': value},
                {'candidates': [good], 'seeded_from': {'run': 'source', 'candidate': value}},
            ]
            source = self.write('source.json', {'id': 'source', 'candidates': [good]})
            for data in cases:
                with self.subTest(value=value, data=data):
                    result = self.run_cli(source, self.write('bad.json', data), '-o', self.output)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn('JavaScript-safe integer', result.stderr)
                    self.assertNotIn('Traceback', result.stderr)
                    self.assertFalse(self.output.exists())
        for accepted in [limit, -limit, str(limit + 1), str(-limit - 1)]:
            with self.subTest(accepted=accepted):
                source = self.write('source.json', {'id': 'source', 'best': accepted, 'candidates': [
                    {**good, 'id': accepted}, {**good, 'id': 'child', 'parents': [accepted]}]})
                child = self.write('child.json', {'candidates': [good],
                    'seeded_from': {'run': 'source', 'candidate': accepted}})
                result = self.run_cli(source, child, '-o', self.output)
                self.assertEqual(result.returncode, 0, result.stderr)
                runs = page_data(self.output.read_text())['runs']
                self.assertEqual(runs[0]['best'], accepted)
                self.assertEqual(runs[0]['cands'][1]['parents'], [accepted])
                self.assertEqual(runs[1]['seededFrom']['candidate'], accepted)
                self.assertIs(type(runs[0]['best']), type(accepted))
                self.output.unlink()

    def test_referenced_gepa_result_requires_object(self):
        for value in [None, [], [1], 'text', 0, 1, False, True]:
            with self.subTest(value=value):
                self.write('result.json', value)
                wrapper = self.write('run.json', {'gepa_result': 'result.json'})
                result = self.run_cli(wrapper, '-o', self.output)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('GEPA result must hold a JSON object', result.stderr)
                self.assertNotIn('Traceback', result.stderr)
                self.assertFalse(self.output.exists())

    def test_wrapper_and_result_metadata_type_boundaries(self):
        good = {'candidates': [{'score': .5, 'text': 'x'}]}
        result_data = {'candidates': [{'prompt': 'x'}], 'parents': [[]],
                       'val_aggregate_scores': [.5]}
        cases: list[tuple[dict, dict | None, str]] = []
        value: object
        for value in [None, [], {}, 0, 1, False, True, '']:
            cases.append(({**good, 'gepa_result': value}, None, 'path string'))
            if not isinstance(value, list):
                cases.append(({**good, 'rejected_steps': value}, None, 'list of numbers'))
        for value in [[], {}, [1], {'x': 1}, 0, 1, False, True]:
            cases.append(({'gepa_result': 'result.json'},
                          {**result_data, '_str_candidate_key': value}, '_str_candidate_key'))
        for value in [[], {}, '', 0, False]:
            cases.append(({'gepa_result': 'result.json'},
                          {**result_data, 'val_subscores': value}, 'val_subscores'))
        for wrapper, referenced, error in cases:
            with self.subTest(wrapper=wrapper, referenced=referenced):
                if referenced is not None:
                    self.write('result.json', referenced)
                result = self.run_cli(self.write('run.json', wrapper), '-o', self.output)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(error, result.stderr)
                self.assertNotIn('Traceback', result.stderr)
                self.assertFalse(self.output.exists())
        # Optional GEPA subscores and string-key hints can still be null.
        self.write('result.json', {**result_data, 'val_subscores': None, '_str_candidate_key': None})
        wrapper = self.write('run.json', {'gepa_result': 'result.json', 'rejected_steps': []})
        result = self.run_cli(wrapper, '-o', self.output)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_best_defaults_to_highest_score(self):
        run = self.write('run.json', {'candidates': [
            {'id': 'a', 'score': 0.2, 'text': 'one'}, {'id': 'b', 'parent': 'a', 'score': 0.9, 'text': 'two'}]})
        r = read_run(run)
        self.assertEqual(r['best'], 'b')
        self.assertEqual(r['cands'][1]['parents'], ['a'])
        self.assertEqual([c['step'] for c in r['cands']], [0, 1])

    def test_null_and_absent_scores_are_unscored_not_zero(self):
        run = self.write('run.json', {'candidates': [
            {'id': 'seed', 'score': -0.5, 'text': 'one'},
            {'id': 'skipped', 'parent': 'seed', 'score': None, 'text': 'two'},
            {'id': 'cancelled', 'parent': 'skipped', 'text': 'three'},
            {'id': 'later', 'parent': 'cancelled', 'score': -0.1, 'text': 'four'}]})
        r = read_run(run)
        self.assertEqual([c['score'] for c in r['cands']], [-0.5, None, None, -0.1])
        self.assertEqual([c['parents'] for c in r['cands']], [[], ['seed'], ['skipped'], ['cancelled']])
        # Unscored candidates never win the default best, even when every score is negative.
        self.assertEqual(r['best'], 'later')

    def test_gepa_result_with_null_aggregate_score(self):
        run = self.write('result.json', {
            'candidates': ['seed', 'proposed', 'better'], 'parents': [[None], [0], [0]],
            'val_aggregate_scores': [0.3, None, 0.6], 'val_subscores': [[0.3], None, [0.6]]})
        result = self.run_cli(run, '-o', self.output)
        self.assertEqual(result.returncode, 0, result.stderr)
        (r,) = page_data(self.output.read_text())['runs']
        self.assertIsNone(r['cands'][1]['score'])
        self.assertIsNone(r['cands'][1]['subscores'])
        self.assertEqual(r['best'], 2)

    def test_run_with_no_scores_has_no_default_best(self):
        run = self.write('run.json', {'candidates': [
            {'id': 0, 'score': None, 'text': 'one'}, {'id': 1, 'parents': [0], 'text': 'two'}]})
        self.assertIsNone(read_run(run)['best'])
        self.assertEqual(self.run_cli(run, '-o', self.output).returncode, 0)

    def test_non_numeric_scores_are_still_rejected(self):
        for value in ['0.5', '', 'null', True, [0.5], {'value': 0.5}]:
            with self.subTest(value=value):
                run = self.write('run.json', {'candidates': [{'id': 0, 'score': value, 'text': 'x'}]})
                result = self.run_cli(run, '-o', self.output)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('"score" must be a number', result.stderr)
                self.assertFalse(self.output.exists())
        run = self.write('result.json', {'candidates': ['x'], 'parents': [[None]], 'val_aggregate_scores': ['high']})
        result = self.run_cli(run, '-o', self.output)
        self.assertIn('"score" must be a number', result.stderr)
        self.assertFalse(self.output.exists())

    def test_prompt_text_cannot_end_the_script(self):
        run = self.write('run.json', {'title': '<b>T</b>', 'candidates': [
            {'id': 0, 'score': 0.5, 'text': '</script><script>alert(1)</script><!--'}]})
        result = self.run_cli(run, '--title', '</title><script>x</script>', '-o', self.output)
        self.assertEqual(result.returncode, 0, result.stderr)
        html = self.output.read_text()
        self.assertEqual(html.count('</script>'), 1)
        self.assertNotIn('<!--', html)
        self.assertIn('<title>&lt;/title&gt;&lt;script&gt;x&lt;/script&gt;</title>', html)
        self.assertEqual(page_data(html)['runs'][0]['cands'][0]['texts']['prompt'],
                         '</script><script>alert(1)</script><!--')

    def test_invalid_runs_do_not_write(self):
        good = {'id': 0, 'score': 0.5, 'text': 'x'}
        cases = [
            ({'candidates': []}, 'no candidates'),
            ({'candidates': [{**good, 'parents': [7]}]}, 'unknown parent 7'),
            ({'candidates': [good, good]}, 'unique'),
            ({'candidates': [{**good, 'score': 'high'}]}, 'must be a number'),
            ({'candidates': [{**good, 'text': 3}]}, '"text" must be'),
            ({'candidates': [good], 'best': 4}, 'best candidate 4'),
            ({'candidates': [good], 'seeded_from': {'run': 'missing', 'candidate': 0}}, 'unknown run'),
            ({'candidates': [good], 'candidate_metrics': {'9': {'m': 1}}}, 'unknown candidate'),
            ({'candidates': [1, 2], 'parents': [[None]], 'val_aggregate_scores': [0.1, 0.2]}, 'same length'),
            ({'gepa_result': 'missing.json'}, 'cannot read gepa_result'),
            ([1, 2], 'JSON object'),
        ]
        for data, message in cases:
            with self.subTest(message=message):
                result = self.run_cli(self.write('bad.json', data), '-o', self.output)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(message, result.stderr)
                self.assertFalse(self.output.exists())

    def test_duplicate_run_ids_and_bad_themes(self):
        run = self.write('run.json', {'candidates': [{'score': 0.5, 'text': 'x'}]})
        result = self.run_cli(run, run, '-o', self.output)
        self.assertIn('run IDs must be unique', result.stderr)
        for themes, message in [({'Broken': '('}, 'invalid pattern'), ([{'name': 'x'}], 'non-empty name'), ({}, 'no themes')]:
            with self.subTest(message=message):
                result = self.run_cli(run, '--themes', self.write('themes.json', themes), '-o', self.output)
                self.assertIn(message, result.stderr)
        self.assertFalse(self.output.exists())

    def test_existing_output_requires_force(self):
        run = self.write('run.json', {'candidates': [{'score': 0.5, 'text': 'x'}]})
        self.output.write_text('Keep me')
        self.assertNotEqual(self.run_cli(run, '-o', self.output).returncode, 0)
        self.assertEqual(self.output.read_text(), 'Keep me')
        self.assertEqual(self.run_cli(run, '-o', self.output, '--force').returncode, 0)
        self.assertTrue(self.output.read_text().startswith('<!doctype html>'))

    def test_boolean_and_noninteger_parent_references_are_rejected(self):
        for parent in [True, False, 1.0, [], {}]:
            for gepa in [False, True]:
                with self.subTest(parent=parent, gepa=gepa):
                    data = ({'candidates': ['seed', 'child'], 'parents': [[None], [parent]],
                             'val_aggregate_scores': [0.1, 0.2]} if gepa else
                            {'candidates': [{'id': 1, 'text': 'seed', 'score': 0.1},
                                            {'id': 2, 'text': 'child', 'score': 0.2, 'parents': [parent]}]})
                    result = self.run_cli(self.write('bad-parent.json', data), '-o', self.output)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn('parent IDs', result.stderr)
                    self.assertFalse(self.output.exists())

    def test_inconsistent_component_sets_are_rejected_in_both_formats(self):
        for gepa in [False, True]:
            data = ({'candidates': [{'monitor': 'a'}, {'editor': 'b'}],
                     'parents': [[None], [0]], 'val_aggregate_scores': [0.1, 0.2]} if gepa else
                    {'candidates': [{'text': {'monitor': 'a'}, 'score': 0.1},
                                    {'text': {'editor': 'b'}, 'score': 0.2}]})
            result = self.run_cli(self.write('bad-components.json', data), '-o', self.output)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('component names must match', result.stderr)
            self.assertFalse(self.output.exists())

    def test_seed_cycles_fail_before_output(self):
        chains: list[dict[str, str | None]] = [{'a': 'a'}, {'a': 'b', 'b': 'a'},
                                               {'a': 'b', 'b': 'c', 'c': 'a'}, {'root': None, 'a': 'b', 'b': 'a'}]
        for links in chains:
            with self.subTest(links=links):
                paths = []
                for run, source in links.items():
                    data: dict[str, Any] = {'id': run, 'candidates': [{'id': 0, 'score': .5, 'text': 'synthetic'}]}
                    if source is not None:
                        data['seeded_from'] = {'run': source, 'candidate': 0}
                    paths.append(self.write(run + '.json', data))
                result = self.run_cli(*paths, '-o', self.output)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('cycle', result.stderr)
                self.assertFalse(self.output.exists())

    def test_nonfinite_numbers_fail_before_output(self):
        for value in [float('nan'), float('inf'), float('-inf'), 10**400]:
            for field in ['score', 'step', 'metrics', 'subscores', 'rejected_steps']:
                with self.subTest(value=str(value)[:20], field=field):
                    c: dict[str, Any] = {'id': 0, 'text': 'synthetic', 'score': .5}
                    data: dict[str, Any] = {'candidates': [c]}
                    if field == 'rejected_steps':
                        data[field] = [value]
                    else:
                        c[field] = {'x': value} if field in ['metrics', 'subscores'] else value
                    result = self.run_cli(self.write('nonfinite.json', data), '-o', self.output)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn('finite', result.stderr)
                    self.assertFalse(self.output.exists())

    def test_candidate_parent_cycles_fail_before_output(self):
        for parents in [[[0]], [[1], [0]], [[], [2], [1]], [[1], [2], [0]]]:
            data = {'candidates': [{'id': i, 'score': .5, 'text': 'synthetic', 'parents': p}
                                   for i, p in enumerate(parents)]}
            result = self.run_cli(self.write('cycle.json', data), '-o', self.output)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('cycle', result.stderr)
            self.assertFalse(self.output.exists())

    def test_proto_keys_and_script_sensitive_strings_round_trip(self):
        text = '</script><script>globalThis.injected=true</script><!--\u2028\u2029"\\'
        run = self.write('proto.json', {'id': '__proto__', 'candidates': [
            {'id': '__proto__', 'score': .5, 'text': {'__proto__': text},
             'metrics': {'__proto__': .4}, 'subscores': {'__proto__': .3}}]})
        result = self.run_cli(run, '--title', text, '-o', self.output)
        self.assertEqual(result.returncode, 0, result.stderr)
        html = self.output.read_text()
        self.assertEqual(html.count('</script>'), 1)
        self.assertNotIn('<!--', html)
        r = page_data(html)['runs'][0]
        c = r['cands'][0]
        self.assertEqual(r['id'], '__proto__')
        self.assertEqual(c['texts']['__proto__'], text)
        self.assertEqual(c['metrics']['__proto__'], .4)
        self.assertEqual(c['subscores']['__proto__'], .3)

    def test_metric_maps_reject_nonobjects_without_traceback(self):
        for bad in [None, [], [1], '', 'metric', False, 0, 1]:
            for where in ['metrics', 'candidate_metrics', 'entry']:
                with self.subTest(bad=bad, where=where):
                    candidate: dict[str, Any] = {'id': 0, 'score': .5, 'text': 'synthetic'}
                    data: dict[str, Any] = {'candidates': [candidate]}
                    if where == 'metrics':
                        candidate['metrics'] = bad
                    elif where == 'entry':
                        data['candidate_metrics'] = {'0': bad}
                    else:
                        data['candidate_metrics'] = bad
                    result = self.run_cli(self.write('bad-metrics.json', data), '-o', self.output)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn('must be an object', result.stderr)
                    self.assertNotIn('Traceback', result.stderr)
                    self.assertFalse(self.output.exists())

    def test_null_parents_mark_a_starting_candidate(self):
        # GEPAResult.to_dict() writes [None] as the seed's parents; a run file copied from it may keep them.
        for parents in ([None], None):
            with self.subTest(parents=parents):
                run = read_run(self.write('run.json', {'candidates': [
                    {'id': 0, 'parents': parents, 'score': 0.4, 'text': 'seed'},
                    {'id': 1, 'parents': [0, None], 'score': 0.6, 'text': 'rewrite'}]}))
                self.assertEqual([c['parents'] for c in run['cands']], [[], [0]])
                self.assertEqual(run['baseline'], 0)

    def test_baseline_defaults_to_the_best_starting_candidate_and_can_be_named(self):
        cands = [{'id': 'a', 'score': 0.4, 'text': 'one'}, {'id': 'b', 'score': 0.5, 'text': 'two'},
                 {'id': 'c', 'parents': ['b'], 'score': 0.7, 'text': 'three'}]
        run = read_run(self.write('run.json', {'candidates': cands}))
        self.assertEqual((run['baseline'], run['baselineLabel']), ('b', 'Starting prompt'))
        run = read_run(self.write('run.json', {'candidates': cands, 'baseline': 'a'}))
        self.assertEqual((run['baseline'], run['baselineLabel']), ('a', 'Baseline'))
        run = read_run(self.write('run.json', {'candidates': cands, 'baseline': 'c', 'baseline_label': 'Production prompt'}))
        self.assertEqual((run['baseline'], run['baselineLabel']), ('c', 'Production prompt'))
        cases: list[tuple[dict[str, Any], str]] = [({'baseline': 'z'}, 'unknown candidate'), ({'baseline': True}, 'integer or a string'),
                             ({'baseline_label': ''}, 'non-empty text'), ({'baseline_label': 3}, 'non-empty text')]
        for bad, message in cases:
            with self.subTest(bad=bad), self.assertRaisesRegex(RunError, message):
                read_run(self.write('run.json', {'candidates': cands, **bad}))

    def test_metric_intervals_and_reflections(self):
        cands = [{'id': 0, 'score': 0.4, 'text': 'seed', 'metrics': {'m': 0.5}, 'metric_intervals': {'m': [0.4, 0.6]}},
                 {'id': 1, 'parents': [0], 'score': 0.6, 'text': 'rewrite', 'metrics': {'m': 0.55},
                  'reflection': 'Misses share a pattern.'}]
        run = read_run(self.write('run.json', {'candidates': cands, 'candidate_metric_intervals': {'1': {'m': [0.5, 0.6]}},
                                               'candidate_reflections': {'0': 'The seed.'}}))
        self.assertEqual([c.get('intervals') for c in run['cands']], [{'m': [0.4, 0.6]}, {'m': [0.5, 0.6]}])
        self.assertEqual([c.get('reflection') for c in run['cands']], ['The seed.', 'Misses share a pattern.'])
        cases: list[tuple[dict[str, Any], str]] = [
            ({'candidate_metric_intervals': {'1': {'m': [0.6, 0.5]}}}, 'high end before its low end'),
            ({'candidate_metric_intervals': {'1': {'m': [0.5]}}}, 'list of two numbers'),
            ({'candidate_metric_intervals': {'1': {'other': [0.5, 0.6]}}}, 'no value for the interval'),
            ({'candidate_metric_intervals': {'7': {'m': [0.5, 0.6]}}}, 'names unknown candidate'),
            ({'candidate_metric_intervals': []}, 'must be an object'),
            ({'candidate_reflections': {'1': 'Again.'}}, 'Give one of them'),
            ({'candidate_reflections': {'0': 3}}, 'candidate IDs to text'),
            ({'candidate_reflections': {'9': 'x'}}, 'names unknown candidate'),
        ]
        for bad, message in cases:
            with self.subTest(bad=bad), self.assertRaisesRegex(RunError, message):
                read_run(self.write('run.json', {'candidates': cands, **bad}))
        with self.assertRaisesRegex(RunError, '"reflection" must be text'):
            read_run(self.write('run.json', {'candidates': [{**cands[0], 'reflection': 3}]}))

    def test_step_reflections_are_text(self):
        cands = [{'id': 0, 'score': 0.4, 'text': 'seed'}, {'id': 1, 'parents': [0], 'score': 0.6, 'text': 'rewrite'}]
        steps: list[dict[str, Any]] = [{'examples': 2, 'accepted': True, 'candidate': 1, 'reflection': 'Name the pattern.'},
                 {'examples': 2, 'accepted': False, 'parent': 1}]
        run = read_run(self.write('run.json', {'candidates': cands, 'steps': steps}))
        self.assertEqual(run['replay']['steps'][0]['reflection'], 'Name the pattern.')
        self.assertNotIn('reflection', run['replay']['steps'][1])
        steps[1]['reflection'] = ['not text']
        with self.assertRaisesRegex(RunError, 'step 2: "reflection" must be text'):
            read_run(self.write('run.json', {'candidates': cands, 'steps': steps}))

    def test_headings(self):
        text = '# Markdown heading\nEstablish the contract\n- A list item\nA full sentence ends here.\nIdentify:\n2. Numbered\n'
        self.assertEqual(headings(text), ['Markdown heading', 'Establish the contract'])


if __name__ == '__main__':
    unittest.main()


class EvidenceTests(unittest.TestCase):
    def read(self, dataset, findings):
        import hashlib
        from loupe_core.runs.experiment_folder import EVIDENCE_FILES
        from loupe_core.runs.export_gepa import RunError, read_evidence
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            contents = [json.dumps(dataset).encode(), b'', b'{}']
            spec: dict[str, Any] = {'version': 1, 'files': {EVIDENCE_FILES[0]: hashlib.sha256(contents[0]).hexdigest()}}
            contents[1] = json.dumps({'revision': spec['files'][EVIDENCE_FILES[0]], **findings}).encode()
            for name, data in zip(EVIDENCE_FILES, contents):
                (folder / name).write_bytes(data)
                spec['files'][name] = hashlib.sha256(data).hexdigest()
            with self.assertRaises(RunError) as caught:
                read_evidence(lambda name: (folder / name).read_bytes(), spec)
            return str(caught.exception)

    def test_malformed_evidence_is_refused_with_a_reason(self):
        message = {'role': 'user', 'content': 'Hello'}
        self.assertIn('unique string IDs', self.read({'records': [{'messages': [message]}]}, {'layers': []}))
        record = {'id': 'r1', 'messages': [message]}
        self.assertIn('findings layer list', self.read({'records': [record]}, {}))
        self.assertIn('trajectory_id', self.read({'records': [record]}, {'layers': [{'annotations': [{'note': 'x'}]}]}))


class LinkedFileTests(unittest.TestCase):
    """Which files a run may name depends on how it reached Loupe. An uploaded folder is read from its own bytes.
    A run file named on the command line is read from disk, and the paths in it are followed as written."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        # In the system's temporary folder, so "../<this folder>" names it from any folder made there for an upload.
        self.folder = Path(tmp.name).resolve()
        log = [{'i': 0, 'selected_program_candidate': 0, 'subsample_ids': ['marker-1', 'marker-2'],
                'subsample_scores': [0, 0], 'new_subsample_scores': [1, 1], 'new_program_idx': 1}]
        result = {'candidates': [{'prompt': 'marker seed'}, {'prompt': 'marker rewrite'}], 'parents': [[None], [0]],
                  'val_aggregate_scores': [0.5, 0.7]}
        self.outside = {'gepa_run_log': self.write('outside/run_log.json', log),
                        'gepa_result': self.write('outside/gepa_result.json', result)}
        self.candidates = [{'score': 0.5, 'text': 'Rate it.'}, {'score': 0.7, 'text': 'Rate it well.', 'parents': [0]}]

    def write(self, name, data):
        path = self.folder / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data), encoding='utf-8')
        return path

    def upload(self, **fields):
        """The four files of a run folder, as the browser sends them."""
        record = {'id': 'r1', 'messages': [{'role': 'user', 'content': 'Hello'}]}
        dataset = json.dumps({'records': [record]}).encode()
        findings = json.dumps({'revision': hashlib.sha256(dataset).hexdigest(), 'layers': []}).encode()
        files = dict(zip(EVIDENCE_FILES, (dataset, findings, b'{}')))
        hashes = {name: hashlib.sha256(data).hexdigest() for name, data in files.items()}
        manifest = {'title': 'Uploaded', 'candidates': self.candidates,
                    'evidence': {'version': 1, 'examples': {'e': ['r1']}, 'files': hashes}, **fields}
        return [('run.json', json.dumps(manifest).encode()), *files.items()]

    def names(self, key):
        """Ways a manifest could name the file outside it: by its full path, by a path that climbs out of the
        folder, through a symbolic link, and by a name that an uploaded file also has."""
        outside = self.outside[key]
        link = self.folder / f'{key}-link.json'
        if not link.is_symlink():
            link.symlink_to(outside)
        return [str(outside), f'../{self.folder.name}/outside/{outside.name}', f'../{self.folder.name}/{link.name}',
                outside.name, 'coverage.json', 'run.json']

    def opened(self, files):
        """What uploaded_page returns or raises, and every file it opened."""
        seen = []
        real = open

        def recording(file, *args, **kwargs):
            seen.append(file)
            return real(file, *args, **kwargs)
        with patch('io.open', recording), patch('builtins.open', recording):
            try:
                return uploaded_page(files), seen
            except RunError as error:
                return error, seen

    def test_an_uploaded_folder_opens_from_its_own_files(self):
        steps = [{'parent': 0, 'examples': 2, 'accepted': True, 'candidate': 1}]
        page, seen = self.opened(self.upload(steps=steps))
        run = page_data(page)['runs'][0]
        self.assertEqual((run['title'], run['id'], list(run['evidence']['records'])), ('Uploaded', 'run', ['r1']))
        self.assertEqual(len(run['replay']['steps']), 1)
        # Only Loupe's own page template is read from disk.
        self.assertTrue(seen)
        self.assertEqual([file for file in seen if ROOT not in Path(os.fspath(file)).parents], [])

    def test_an_uploaded_manifest_cannot_name_a_file(self):
        for key in self.outside:
            for name in self.names(key):
                with self.subTest(key=key, name=name):
                    fields = {key: name} if key == 'gepa_run_log' else {key: name, 'candidates': None}
                    error, seen = self.opened(self.upload(**fields))
                    self.assertIsInstance(error, RunError)
                    self.assertIn(f'cannot name other files with "{key}"', str(error))
                    # Nothing was read, and nothing of the file or its place on disk comes back.
                    self.assertEqual(seen, [])
                    self.assertNotIn('marker', str(error))
                    self.assertNotIn(str(self.folder), str(error))

    def test_a_refused_upload_says_nothing_about_files_on_the_server(self):
        from loupe_core.server.app import make_handler
        server = ThreadingHTTPServer(('127.0.0.1', 0), make_handler({}, meta={'title': 'None', 'count': 0}))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        origin = f'http://127.0.0.1:{server.server_port}'

        def post(path, files):
            listed = quote(json.dumps([{'name': name, 'size': len(raw)} for name, raw in files]))
            request = Request(origin + path, data=b''.join(raw for _, raw in files), method='POST', headers={
                'Origin': origin, 'X-Loupe-Open': '1', 'X-Loupe-Evidence': '1', 'X-Loupe-Files': listed})
            try:
                with build_opener(ProxyHandler({})).open(request) as response:
                    return response.status, response.read().decode()
            except HTTPError as error:
                with error:
                    return error.code, error.read().decode()
        for path in ('/api/open-prompts', '/api/open-run'):
            self.assertEqual(post(path, self.upload())[0], 200)
            for key, outside in self.outside.items():
                for name in (str(outside), str(self.folder / 'missing.json')):
                    with self.subTest(path=path, key=key, name=name):
                        status, body = post(path, self.upload(**{key: name}))
                        self.assertEqual(status, 400)
                        self.assertIn('cannot name other files', body)
                        self.assertNotIn('marker', body)
                        self.assertNotIn('No such file', body)

    def test_a_run_without_its_folder_reads_no_file(self):
        for key, outside in self.outside.items():
            with self.subTest(key=key), self.assertRaisesRegex(RunError, 'opened without its folder') as caught:
                _build_run(Path('run.json'), {'candidates': self.candidates, key: str(outside)}, None)
            self.assertNotIn('marker', str(caught.exception))

    def test_a_run_file_named_on_the_command_line_follows_the_paths_it_names(self):
        self.write('run/logs/run_log.json', json.loads(self.outside['gepa_run_log'].read_text()))
        self.write('run/gepa_result.json', json.loads(self.outside['gepa_result'].read_text()))
        for key, beside in (('gepa_run_log', 'logs/run_log.json'), ('gepa_result', 'gepa_result.json')):
            outside = self.outside[key]
            self.names(key)  # Makes the symbolic link.
            # Beside the run file, by a full path, by a path that climbs out of the folder, and through a link.
            for name in (beside, str(outside), f'../outside/{outside.name}', f'../{key}-link.json'):
                with self.subTest(key=key, name=name):
                    fields = {'candidates': self.candidates, key: name} if key == 'gepa_run_log' else {key: name}
                    run = read_run(self.write('run/run.json', fields))
                    if key == 'gepa_run_log':
                        self.assertEqual([s['drawn'] for s in run['replay']['steps']], [['marker-1', 'marker-2']])
                    else:
                        self.assertEqual(run['cands'][1]['texts'], {'prompt': 'marker rewrite'})
