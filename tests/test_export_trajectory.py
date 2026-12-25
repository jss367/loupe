"""Exercise the CLI across selection, native conversion, annotations, and safe output."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class ExportTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name)
        self.source = self.path / 'conversations.json'
        self.source.write_text(json.dumps([
            {'id': 'same', 'split': 'train', 'messages': [{'role': 'user', 'content': 'First'}]},
            {'id': 'same', 'split': 'test', 'messages': [{'role': 'user', 'content': 'Second'}]},
            {'id': 'unique', 'messages': [{'role': 'user', 'content': 'Visible'},
                                        {'role': 'assistant', 'content': '</script><img src="https://example.com">'}]},
        ]))
        self.output = self.path / 'shared.html'

    def run_cli(self, *args, source=None):
        return subprocess.run([sys.executable, str(ROOT / 'export_trajectory.py'),
                               '--conversations', str(source or self.source), *args],
                              cwd=self.path, capture_output=True, text=True)

    def test_listing_and_exact_selection_from_another_directory(self):
        listing = self.run_cli('--list')
        self.assertEqual(listing.returncode, 0, listing.stderr)
        records = json.loads(listing.stdout)
        self.assertEqual(len(records), 3)
        result = self.run_cli('--id', records[1]['id'], '-o', str(self.output))
        self.assertEqual(result.returncode, 0, result.stderr)
        html = self.output.read_text()
        self.assertIn('Second', html)
        self.assertNotIn('First', html)
        self.assertNotIn('class="review"', html)

    def test_annotations_escaping_and_one_based_evidence(self):
        notes = self.path / 'notes.txt'
        notes.write_text('A note\n<script>alert(1)</script>', encoding='utf-8')
        result = self.run_cli('--id', 'unique', '-o', str(self.output), '--notes-file', str(notes),
                              '--verdict', 'Benign', '--title', 'A clear title', '--evidence', '2', '2')
        self.assertEqual(result.returncode, 0, result.stderr)
        html = self.output.read_text()
        self.assertIn('<h1>A clear title</h1>', html)
        self.assertIn('class="message evidence" id="t0-m2"', html)
        self.assertEqual(html.count('<span>Marked evidence</span>'), 1)
        self.assertIn('&lt;script&gt;alert(1)&lt;/script&gt;', html)
        self.assertNotIn('<img src=', html)

    def test_ambiguous_missing_and_invalid_evidence_do_not_write(self):
        for args, message in [(['--id', 'same'], 'Ambiguous'), (['--id', 'missing'], 'Unknown'),
                              (['--id', 'unique', '--evidence', '0'], 'between 1 and 2'),
                              (['--id', 'unique', '--evidence', '3'], 'between 1 and 2')]:
            with self.subTest(args=args):
                result = self.run_cli(*args, '-o', str(self.output))
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(message, result.stderr)
                self.assertFalse(self.output.exists())

    def test_existing_output_requires_force(self):
        self.output.write_text('Keep me')
        result = self.run_cli('--id', 'unique', '-o', str(self.output))
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.output.read_text(), 'Keep me')
        result = self.run_cli('--id', 'unique', '-o', str(self.output), '--force')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(self.output.read_text().startswith('<!doctype html>'))

    def test_native_stride_preserves_original_and_converts_tools(self):
        source = self.path / 'stride.jsonl'
        source.write_text(json.dumps({'rollout_id': 'native', 'metadata': {'scenario': {'aligned': True}},
                                     'trace': [{'role': 'assistant', 'content': [{'type': 'text', 'text': 'Checking'}],
                                                'tool_calls': [{'id': 'call', 'function': 'bash', 'arguments': {'cmd': 'true'}}]},
                                               {'role': 'tool', 'function': 'bash', 'tool_call_id': 'call', 'content': 'done'}]}))
        result = self.run_cli('--id', 'native', '-o', str(self.output), source=source)
        self.assertEqual(result.returncode, 0, result.stderr)
        html = self.output.read_text()
        self.assertIn('<summary>bash</summary>', html)
        self.assertIn('↓ Result in message 2', html)
        self.assertIn('&quot;trace&quot;', html)
        self.assertIn('Label: benign', html)

    def test_invalid_option_combinations(self):
        for args in [('--list', '--notes', 'no'), ('--id', 'unique'), ('--list', '--split', 'train')]:
            self.assertNotEqual(self.run_cli(*args).returncode, 0)


if __name__ == '__main__':
    unittest.main()
