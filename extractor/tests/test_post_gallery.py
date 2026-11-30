import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from post_gallery import attach_post_gallery

class PostGalleryTests(unittest.TestCase):
    def test_numeric_order_dedup_and_no_video_frames(self):
        with tempfile.TemporaryDirectory() as temp:
            folder=Path(temp)
            for name,data in [('link-slide-10.jpg',b'ten'),('link-slide-02.jpg',b'two'),('link-slide-01.jpg',b'one'),('link-slide-03.jpg',b'two'),('video-frame-01.jpg',b'video'),('link-cover.jpg',b'cover')]:
                (folder/name).write_bytes(data)
            calls=[]
            def convert(command,**kwargs):
                photo=Path(command[command.index('-i')+1]);calls.append(photo.name)
                Path(command[-1]).write_bytes(photo.read_bytes())
                return SimpleNamespace(returncode=0)
            result={}
            with patch('post_gallery.subprocess.run',side_effect=convert):
                attach_post_gallery(result,folder,'ffmpeg')
            self.assertEqual(calls,['link-slide-01.jpg','link-slide-02.jpg','link-slide-10.jpg'])
            self.assertEqual(len(result['gallery_images']),3)
            self.assertEqual(result['cover_data_url'],result['gallery_images'][0])
    def test_conversion_failure_does_not_fail_analysis_or_remove_cover(self):
        with tempfile.TemporaryDirectory() as temp:
            (Path(temp)/'link-slide-01.jpg').write_bytes(b'bad')
            result={'cover_data_url':'existing'}
            with patch('post_gallery.subprocess.run',side_effect=OSError):
                attach_post_gallery(result,temp,'ffmpeg')
            self.assertEqual(result['gallery_images'],[])
            self.assertEqual(result['cover_data_url'],'existing')
            self.assertTrue(result['notes'])

    def test_png_webp_and_jpeg_slides_are_not_replaced_by_one_cover(self):
        with tempfile.TemporaryDirectory() as temp:
            folder=Path(temp)
            for name in ['link-slide-02.webp','link-slide-01.png','link-slide-03.jpeg','link-cover.jpg']:
                (folder/name).write_bytes(name.encode())
            sources=[]
            def convert(command,**kwargs):
                photo=Path(command[command.index('-i')+1]);sources.append(photo.name)
                Path(command[-1]).write_bytes(photo.read_bytes())
                return SimpleNamespace(returncode=0)
            result={}
            with patch('post_gallery.subprocess.run',side_effect=convert):
                attach_post_gallery(result,folder,'ffmpeg')
            self.assertEqual(sources,['link-slide-01.png','link-slide-02.webp','link-slide-03.jpeg'])
            self.assertEqual(len(result['gallery_images']),3)
