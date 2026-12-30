import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from threading import Barrier
from unittest.mock import patch

from frame_reuse import read_media_text
from place_server import extract_link, extract_one, group_screen_text, prepare_images


def row(image, *lines):
    return {'source_file': image['source_file'], 'time_seconds': image['time_seconds'], 'lines': list(lines),
            'detections': [{'text': line, 'confidence': .9} for line in lines]}


def frames(count, step=.5):
    return [{'path': f'/none/reel-frame-{i + 1:03d}.jpg', 'source_file': 'reel.mp4',
             'time_seconds': i * step, 'kind': 'video_frame'} for i in range(count)]


class FrameReuseTests(unittest.TestCase):
    def read(self, images, text, **options):
        seen, counts = [], {}
        def reader(batch, **_options):
            seen.extend(image['time_seconds'] for image in batch)
            return [row(image, text(image)) for image in batch if text(image)], []
        rows, notes = read_media_text(images, reader, counts=counts, **options)
        return rows, notes, seen, counts

    def test_unchanged_text_is_filled_from_neighbours_and_every_change_is_read(self):
        images = frames(24)
        text = lambda image: '%d. 카페 %s' % (image['time_seconds'] // 3 + 1, '가나다라'[int(image['time_seconds'] // 3)] * 4)
        rows, notes, seen, counts = self.read(images, text)
        self.assertEqual([r['time_seconds'] for r in rows], [i['time_seconds'] for i in images])
        self.assertEqual([r['lines'] for r in rows], [[text(i)] for i in images])
        self.assertLess(len(seen), 18)
        self.assertEqual(counts['ocr_images_read'] + counts['ocr_images_reused'], 24)
        self.assertEqual(notes, [])
        self.assertEqual(len(group_screen_text(rows)), 4)

    def test_failed_first_pass_does_not_skip_any_frame(self):
        images, calls = frames(9), []
        def reader(batch, **_options):
            calls.append(len(batch))
            return [], ['이미지 1장의 문자 인식에 실패했습니다.']
        read_media_text(images, reader)
        self.assertEqual(sum(calls), 9)

    def test_photos_are_always_read(self):
        images = [{'path': f'/none/link-slide-{i}.jpg', 'source_file': f'link-slide-{i}.jpg',
                   'time_seconds': None} for i in range(12)]
        self.assertEqual(len(self.read(images, lambda _: '같은 글자')[2]), 12)

    def test_switch_restores_full_reading(self):
        with patch.dict(os.environ, {'PINMAP_OCR_REUSE': '0'}):
            self.assertEqual(len(self.read(frames(9), lambda _: '같은 글자')[2]), 9)

    @unittest.skipUnless(shutil.which('ffmpeg'), 'ffmpeg is required')
    def test_real_frames_reuse_still_screens_but_not_a_small_change(self):
        ffmpeg = shutil.which('ffmpeg')
        with tempfile.TemporaryDirectory() as temp:
            video = Path(temp) / 'reel.mp4'
            # A still screen; a mark about one letter in size appears at 5 seconds.
            subprocess.run([ffmpeg, '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=gray:s=720x1280:d=10:r=30',
                            '-vf', "drawbox=300:900:24:30:white:fill:enable='gte(t,5)'", str(video)], check=True)
            with patch('place_server.ffmpeg_bin', return_value=ffmpeg):
                images, _ = prepare_images([video], Path(temp))
            text = lambda image: '뒤' * 4 if image['time_seconds'] >= 5 else '앞' * 4
            rows, _, seen, _ = self.read(images, text, ffmpeg=ffmpeg)
            self.assertEqual([r['lines'][0] for r in rows], [text(i) for i in images])
            self.assertEqual(len(seen), 2)


class OverlapTests(unittest.TestCase):
    def test_audio_api_runs_while_frames_are_prepared(self):
        for ai_only in ('0', '1'):
            together = Barrier(2)
            def meet(*_args, **_kwargs):
                together.wait(timeout=5)
                return [], []
            with self.subTest(ai_only=ai_only), patch.dict(os.environ, {'PINMAP_AI_ONLY_ANALYSIS': ai_only}), \
                 patch('place_server.ai_settings', return_value={'MULTIUSER_AI_PROVIDER': 'openai'}), \
                 patch('place_server.media_files', return_value=[Path('reel.mp4')]), \
                 patch('place_server.prepare_images', side_effect=meet), \
                 patch('place_server.transcribe_videos', side_effect=meet), \
                 patch('place_server.complete_ai_analysis', return_value=('', '')), \
                 patch('place_server.classify_content', return_value={'source': 'rules'}):
                extract_one({'post_id': 'ig_Test123', 'source_url': 'x', 'caption': ''}, content_types=('place',))

    def test_classification_runs_while_places_are_looked_up(self):
        together = Barrier(2)
        def classify(*_args):
            together.wait(timeout=5)
            return {'source': 'rules'}
        def locate(*_args):
            together.wait(timeout=5)
            return []
        with patch.dict(os.environ, {'PINMAP_AI_ONLY_ANALYSIS': '0'}), \
             patch('place_server.media_files', return_value=[]), \
             patch('place_server.complete_ai_analysis', return_value=('', '')), \
             patch('place_server.resolve_missing_addresses', side_effect=locate), \
             patch('place_server.classify_content', side_effect=classify):
            extract_one({'post_id': 'ig_Test123', 'source_url': 'x', 'caption': ''}, content_types=('place',))

    def test_broken_media_still_saves_a_complete_caption_only(self):
        url = 'https://www.instagram.com/p/Test123/'
        def collect(_url, mode, *_args):
            if mode == 'media':
                raise ValueError('timeout')
            return {'status': 'collected', 'post_id': 'ig_Test123', 'source_url': url, 'caption': '전시', 'notes': []}
        result = {'post_id': 'ig_Test123', 'status': 'extracted', 'places': [], 'map_locations': [], 'notes': []}
        for complete in (True, False):
            with self.subTest(complete=complete), patch('place_server.collect_link', side_effect=collect), \
                 patch('place_server.caption_analysis_policy', return_value=(complete, 'test')), \
                 patch('place_server.extract_one', return_value=dict(result)), \
                 patch('place_server.ffmpeg_bin', return_value=None):
                if complete:
                    self.assertIn('수집하지 못했습니다', extract_link(url, content_types=['event'])['results'][0]['notes'][0])
                else:
                    with self.assertRaises(ValueError):
                        extract_link(url, content_types=['event'])


if __name__ == '__main__':
    unittest.main()
