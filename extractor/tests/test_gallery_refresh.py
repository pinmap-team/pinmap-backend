import sys
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from place_server import extract_gallery

class GalleryRefreshTests(unittest.TestCase):
    def test_original_photos_only_without_any_analysis(self):
        url='https://www.instagram.com/p/Example123/'
        def attach(result,folder,ffmpeg):
            result['gallery_images']=['data:image/jpeg;base64,QUFB']
        with patch('place_server.collect_link',return_value={'status':'collected','post_id':'ig_Example123'}) as collect,patch('place_server.attach_post_gallery',side_effect=attach),patch('place_server.ffmpeg_bin',return_value='ffmpeg'),patch('place_server.extract_one') as analysis:
            result=extract_gallery({'url':url})['results'][0]
        self.assertEqual(collect.call_args.args[1],'gallery')
        analysis.assert_not_called()
        self.assertEqual(result['source_url'],url)
        self.assertEqual(len(result['gallery_images']),1)
    def test_collection_failure_keeps_empty_result_without_claiming_success(self):
        with patch('place_server.collect_link',return_value={'status':'failed'}):
            result=extract_gallery({'url':'https://www.instagram.com/p/Example123/'})['results'][0]
        self.assertEqual(result['status'],'collection_failed')
        self.assertEqual(result['gallery_images'],[])
