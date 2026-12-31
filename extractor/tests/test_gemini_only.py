"""Every AI step must work with GEMINI_API_KEY alone and never contact OpenAI."""
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import place_server as server
from ai_geocode import estimate_locations
from content_ai import analyze_content
from decisions import classify, verify_maps
from event_extraction import ai_extract_events
from runtime_keys import select_ai_provider

CLEARED = ('OPENAI_API_KEY', 'MULTIUSER_AI_PROVIDER', 'MULTIUSER_MODEL', 'PINMAP_AI_ENV_FILE',
           'PINMAP_KEYS_FILE', 'PINMAP_KEYS_MASTER_KEY', 'PINMAP_PLACE_AI_MODEL')


def environment(**values):
    kept = {name: value for name, value in os.environ.items() if name not in CLEARED}
    return patch.dict(os.environ, {**kept, 'GEMINI_API_KEY': 'test-key',
                                   'PINMAP_DECISIONS_ENABLED': '1', 'PINMAP_AI_CACHE_ENABLED': '0', **values}, clear=True)


class GeminiOnlyTests(unittest.TestCase):
    def test_provider_defaults_to_gemini_and_needs_an_openai_key_for_openai(self):
        for given, expected in (
            ({}, 'gemini'), ({'MULTIUSER_AI_PROVIDER': ''}, 'gemini'),
            ({'MULTIUSER_AI_PROVIDER': 'openai', 'GEMINI_API_KEY': 'g'}, 'gemini'),
            ({'MULTIUSER_AI_PROVIDER': 'openai', 'GEMINI_API_KEY': 'g', 'OPENAI_API_KEY': ' '}, 'gemini'),
            ({'MULTIUSER_AI_PROVIDER': 'openai', 'GEMINI_API_KEY': 'g', 'OPENAI_API_KEY': 'o'}, 'openai'),
            ({'MULTIUSER_AI_PROVIDER': 'gemini', 'GEMINI_API_KEY': 'g', 'OPENAI_API_KEY': 'o'}, 'gemini')):
            self.assertEqual(select_ai_provider(dict(given))['MULTIUSER_AI_PROVIDER'], expected, given)
        self.assertEqual(select_ai_provider({'MULTIUSER_MODEL': ' '})['MULTIUSER_MODEL'], 'gemini-3.5-flash-lite')

    def run_every_step(self):
        sent = []
        course = [{'id': str(i), 'name': '장소%d' % i, 'lat': 37.5 + i / 100, 'lng': 127.0} for i in range(3)]

        def respond(request, timeout=None):
            sent.append(request)
            body = json.loads(request.data)
            if request.full_url.endswith('/v1beta/decisions'):
                answers = {key: {'type': 'choice', 'choice': list(question['criteria'])[-1], 'confidence': .95}
                           for key, question in body['questions'].items()}
                return io.BytesIO(json.dumps({'answers': answers}).encode())
            wanted = body['generationConfig']['responseJsonSchema']['required']
            value = {'places': [], 'events': [], 'title': '성수동 산책', 'summary': '성수동을 걷는 게시물입니다.',
                     'reason': '가까운 순서입니다.', 'place_ids': ['0', '1', '2'], 'matches': [],
                     'locations': [{'index': 0, 'address': '서울특별시 성동구 뚝섬로 273',
                                    'latitude': 37.5446, 'longitude': 127.0374}]}
            text = json.dumps({key: value[key] for key in wanted})
            return io.BytesIO(json.dumps({'candidates': [{'finishReason': 'STOP',
                'content': {'parts': [{'text': text}]}}]}).encode())

        with patch('urllib.request.urlopen', side_effect=respond), patch('builtins.print'):
            settings = server.ai_settings()
            ask = server.request_json_with_retry
            places, error = server.ai_extract('성수동 카페', [], [], [])
            self.assertFalse(error and '실패' in error, error)
            self.assertEqual(server.ai_post_summary('성수동 카페', [], [])[0], '성수동 산책')
            self.assertIsNotNone(analyze_content('성수동 카페', [], [], [], [], [], True, True, settings, ask)[0])
            ai_extract_events('전시 안내', [], [], [], settings, ask)
            located, error = estimate_locations([{'name': '서울숲', 'evidence': {'quote': '서울숲'}}], settings, ask)
            self.assertIsNone(error)
            self.assertIn(0, located)
            self.assertEqual(classify('성수동 카페', settings)['source'], 'gemini_decisions')
            self.assertEqual(verify_maps([{'id': 'venue_0', 'name': '서울숲', 'candidates': [
                {'name': '서울숲', 'address': '서울 성동구'}]}], settings)['venue_0']['status'], 'selected')
            result = server.recommend_course({'places': course, 'count': 3, 'theme': '산책'})
            self.assertEqual(result['place_ids'], ['0', '1', '2'])
        return sent

    def test_every_step_uses_gemini_without_an_openai_key(self):
        # The second case is the deployed setting with its OpenAI key removed.
        for values in ({}, {'MULTIUSER_AI_PROVIDER': 'openai', 'MULTIUSER_MODEL': 'gemini-3.5-flash-lite',
                            'PINMAP_PLACE_AI_MODEL': 'gpt-4.1-mini'}):
            with self.subTest(values), environment(**values):
                sent = self.run_every_step()
                self.assertEqual(len(sent), 8)
                for request in sent:
                    self.assertTrue(request.full_url.startswith('https://generativelanguage.googleapis.com/v1beta/'))
                    self.assertEqual(request.get_header('X-goog-api-key'), 'test-key')
                    if ':generateContent' in request.full_url:
                        self.assertIn('/models/gemini-3.5-flash-lite:', request.full_url)

    def test_manual_place_search_never_contacts_ai(self):
        candidates = [{'name': '서울숲', 'address': '서울 성동구 뚝섬로 273', 'coordinates': {'lat': 37.54, 'lng': 127.03}},
                      {'name': '서울숲', 'address': '서울 성동구 왕십리로 1', 'coordinates': {'lat': 37.55, 'lng': 127.04}}]
        found = {'status': 'ambiguous', 'provider': 'naver_local_search', 'candidates': candidates}
        with environment(), patch.object(server, 'lookup_place_address', return_value=found), \
             patch('urllib.request.urlopen', side_effect=AssertionError('no network')), \
             patch.object(server, 'verify_maps', side_effect=AssertionError('no AI')):
            result = server.resolve_places_request({'places': [{'name': '서울숲', 'area_hint': '성동구'}]})
        self.assertEqual(len(result['places'][0]['map_lookup']['candidates']), 2)

    def test_video_speech_stays_on_the_bundled_whisper(self):
        with tempfile.TemporaryDirectory() as temp, environment(MULTIUSER_AI_PROVIDER='openai'):
            work, model = Path(temp), Path(temp) / 'model.bin'
            model.write_bytes(b'x')
            video = work / 'clip.mp4'
            video.write_bytes(b'x')
            commands = []

            def run(command, **_options):
                commands.append(command[0])
                if command[0] == 'whisper-cli':
                    Path(command[command.index('-of') + 1] + '.json').write_text(json.dumps({'transcription': [
                        {'offsets': {'from': 1000, 'to': 2000}, 'text': ' 서울숲 '}]}))
                else:
                    Path(command[-1]).write_bytes(b'x')
                return type('Result', (), {'returncode': 0})()

            os.environ['PINMAP_WHISPER_MODEL'] = str(model)
            with patch.object(server, 'ffmpeg_bin', return_value='ffmpeg'), \
                 patch.object(server.shutil, 'which', return_value='whisper-cli'), \
                 patch.object(server.subprocess, 'run', side_effect=run), \
                 patch('urllib.request.urlopen', side_effect=AssertionError('no network')):
                transcripts, notes = server.transcribe_videos([video], work)
        self.assertEqual(commands, ['ffmpeg', 'whisper-cli'])
        self.assertEqual(notes, [])
        self.assertEqual(transcripts, [{'source_file': 'clip.mp4', 'time_seconds': 1.0,
                                        'end_seconds': 2.0, 'text': '서울숲'}])


if __name__ == '__main__':
    unittest.main()
