"""Image projections preserve raw bytes, block order, and evidence indexes."""
import copy
import json
import tempfile
import unittest
from pathlib import Path
from typing import Any
from unittest.mock import patch

from loupe_core.formats.conversations import conversation_collection
from loupe_core.formats.dataset_loaders import load_conversations
from loupe_core.formats.image_blocks import image_part
from loupe_core.server.record_search import filter_records

PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
DATA = 'data:image/png;base64,' + PNG


class ImageTests(unittest.TestCase):
    def test_provider_shapes_share_a_display_source(self):
        variants: list[dict[str, Any]] = [
            {'type': 'image_url', 'image_url': {'url': DATA, 'detail': 'high'}},
            {'type': 'input_image', 'image_url': DATA},
            {'type': 'image', 'source': {'type': 'base64', 'media_type': 'image/png', 'data': PNG}},
            {'type': 'image', 'image': DATA},
            {'type': 'image', 'data': PNG, 'mimeType': 'image/png'},
        ]
        for value in variants:
            with self.subTest(value=value['type']):
                self.assertEqual(image_part(value), {'kind': 'image', 'alt': '', 'src': DATA})

    def test_raster_formats_invalid_sources_and_size_limit(self):
        for kind in ['png', 'jpeg', 'gif', 'webp']:
            source = f'data:image/{kind};base64,{PNG}'
            self.assertEqual(image_part({'type': 'image', 'image': source})['src'], source)
        for source in ['javascript:alert(1)', 'file:///etc/passwd', '../image.png', 'attachment://missing',
                       'data:image/svg+xml;base64,' + PNG, 'data:image/png;base64,!!!',
                       'https://user:password@example.com/image', 'https://example.com\\@localhost/image',
                       'https://example.com/image\n', 'data:image/png;base64,']:
            with self.subTest(source=source):
                result = image_part({'type': 'image', 'image': source})
                self.assertIn('error', result)
                self.assertNotIn('src', result)
        with patch('loupe_core.formats.image_blocks.MAX_IMAGE_BYTES', 8):
            self.assertIn('display limit', image_part({'type': 'image', 'image': DATA})['error'])
        self.assertEqual(image_part({'type': 'image_url', 'image_url': 'https://example.com/screenshot.png'})['external'], True)

    def test_images_in_tool_results_keep_order_search_and_raw_data(self):
        messages = [
            {'role': 'user', 'content': [{'type': 'text', 'text': 'Check this screenshot'}, {'type': 'image', 'image': DATA}]},
            {'role': 'assistant', 'content': [{'type': 'tool_use', 'id': 's', 'name': 'screenshot', 'input': {}}]},
            {'role': 'user', 'content': [{'type': 'tool_result', 'tool_use_id': 's', 'content': [
                {'type': 'text', 'text': 'Before screenshot'}, {'type': 'image', 'data': PNG, 'mimeType': 'image/png'},
                {'type': 'text', 'text': 'After screenshot'}]}]},
        ]
        original = copy.deepcopy(messages)
        records, _ = conversation_collection([('images.json', json.dumps([{'messages': messages}]).encode())])
        record = next(iter(records.values()))
        self.assertEqual(record['trajectory']['messages'], original)
        self.assertEqual(record['summary']['message_count'], 3)
        shown = record['display_messages']
        self.assertEqual([p['kind'] for p in shown[0]['content_parts']], ['text', 'image'])
        result = shown[2]['tool_results'][0]
        self.assertEqual([p['kind'] for p in result['content_parts']], ['text', 'image', 'text'])
        self.assertEqual(result['tool_call_id'], 's')
        self.assertEqual(len(filter_records(records, {'q': ['tool:screenshot After']})), 1)
        self.assertFalse(filter_records(records, {'q': [PNG[:20]]}))
        self.assertNotIn(PNG, '\n'.join(record['segments']))
        self.assertFalse(filter_records(records, {'q': ['"Before screenshot After screenshot"']}))

    def test_inspect_archive_and_stride_keep_image_blocks(self):
        from inspect_ai.log import write_eval_log
        from inspect_ai.model import ChatMessageUser, ContentImage, ContentText
        from test_imports import evaluation_fixture
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'images.eval'
            log = evaluation_fixture(path)
            log.samples[0].messages[0] = ChatMessageUser(content=[ContentText(text='Inspect screenshot'), ContentImage(image=DATA)])
            write_eval_log(log, path)
            records, _ = load_conversations(path)
            first = next(iter(records.values()))
            self.assertEqual(first['display_messages'][0]['content_parts'][1]['src'], DATA)
        raw = {'rollout_id': 'screenshot', 'trace': [{'role': 'user', 'content': [{'type': 'image', 'image': DATA}]}]}
        records, _ = conversation_collection([('stride.json', json.dumps(raw).encode())])
        record = next(iter(records.values()))
        self.assertEqual(record['display_messages'][0]['content_parts'][0]['src'], DATA)
        self.assertEqual(record['summary']['title'], 'Image')

    def test_display_fields_cannot_be_injected_by_source_metadata(self):
        row = {'messages': [{'role': 'user', 'content': 'Plain text', 'content_parts': [
            {'kind': 'image', 'src': 'https://example.com/should-not-load'}]}]}
        records, _ = conversation_collection([('plain.json', json.dumps([row]).encode())])
        self.assertNotIn('content_parts', next(iter(records.values()))['display_messages'][0])


if __name__ == '__main__':
    unittest.main()
