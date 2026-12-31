import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import place_server

SETTINGS = {'MULTIUSER_AI_PROVIDER': 'gemini', 'GEMINI_API_KEY': 'test'}


class GeminiAudioTests(unittest.TestCase):
    def transcribe(self, flag, answer):
        calls = []

        def run(command, **_kwargs):
            calls.append(command[0])
            if command[0] == 'ffmpeg':
                Path(command[-1]).write_bytes(b'audio')
            return subprocess.CompletedProcess(command, 0, '', '')

        def request(request):
            calls.append(request.host)
            return {'candidates': [{'finishReason': 'STOP', 'content': {'parts': [{'text': json.dumps({'text': answer})}]}}]}
        with tempfile.TemporaryDirectory() as temp:
            model = Path(temp) / 'model.bin'
            model.write_bytes(b'model')
            with patch.dict(os.environ, {'PINMAP_GEMINI_AUDIO': flag, 'PINMAP_WHISPER_MODEL': str(model)}), \
                    patch('place_server.ai_settings', return_value=SETTINGS), \
                    patch('place_server.ffmpeg_bin', return_value='ffmpeg'), \
                    patch('place_server.shutil.which', return_value='whisper'), \
                    patch('place_server.subprocess.run', side_effect=run), \
                    patch('place_server.request_json_with_retry', side_effect=request):
                return place_server.transcribe_videos([Path('clip.mp4')], Path(temp))[0], calls

    def test_audio_stays_on_the_server_unless_enabled(self):
        self.assertEqual(self.transcribe('', '말')[1], ['ffmpeg', 'whisper'])

    def test_enabled_audio_uses_gemini_and_music_gives_no_transcript(self):
        rows, calls = self.transcribe('1', ' 지이소 안국입니다 ')
        self.assertEqual([row['text'] for row in rows], ['지이소 안국입니다'])
        self.assertEqual(calls, ['ffmpeg', 'generativelanguage.googleapis.com'])
        self.assertEqual(self.transcribe('1', '')[0], [])


if __name__ == '__main__':
    unittest.main()
