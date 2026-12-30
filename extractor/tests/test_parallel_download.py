import json
import os
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

EXTRACTOR = Path(__file__).resolve().parent.parent
BROWSER = '''export class BrowserCollector{
  constructor(){this.context={pages:()=>[{evaluate:async()=>({meta:{'og:description':'a - b: "캡션"'},video:true,images:[]}),
    locator:()=>({first:()=>({innerText:async()=>'',count:async()=>0})}),getByRole:()=>({count:async()=>0})}],request:{}};}
  async collect(){await new Promise(r=>setTimeout(r,1000));return {status:process.env.TEST_STATUS,fields:{}};}
  async close(){}
}'''
DOWNLOADER = '''#!/usr/bin/env python3
import sys,time,pathlib,json,os
time.sleep(float(os.environ['TEST_DOWNLOAD']))
if os.environ.get('TEST_FAIL'): sys.exit(1)
out=pathlib.Path(sys.argv[sys.argv.index('-o')+1]).parent
(out/'link-x.mp4').write_bytes(b'video');(out/'link-x.info.json').write_text(json.dumps({'description':'본문'}))
'''


class ParallelDownloadTest(unittest.TestCase):
    def collect(self, status='collected', download='1', fail=''):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / 'collector').mkdir()
            (root / 'collect_link.mjs').write_text((EXTRACTOR / 'collect_link.mjs').read_text())
            (root / 'collector/extract.mjs').write_text((EXTRACTOR / 'collector/extract.mjs').read_text())
            (root / 'collector/browser.mjs').write_text(BROWSER)
            tool = root / 'yt-dlp'
            tool.write_text(DOWNLOADER)
            tool.chmod(0o755)
            started = time.monotonic()
            done = subprocess.run(['node', str(root / 'collect_link.mjs'), 'https://www.instagram.com/reel/Test/', 'media'],
                capture_output=True, text=True, timeout=30, env={**os.environ, 'PINMAP_MEDIA_ROOT': str(root / 'media'),
                    'PINMAP_YT_DLP_BIN': str(tool), 'TEST_STATUS': status, 'TEST_DOWNLOAD': download, 'TEST_FAIL': fail})
            files = sorted(p.name for p in (root / 'media').rglob('*') if p.is_file())
            return json.loads(done.stdout), files, time.monotonic() - started, (root / 'media/download-Test').exists()

    def test_reel_video_downloads_while_the_page_opens(self):
        report, files, seconds, staging = self.collect()
        self.assertEqual((report['caption'], report['media_files']), ('본문', ['link-x.mp4']))
        self.assertEqual(files, ['link-x.info.json', 'link-x.mp4'])
        self.assertLess(seconds, 1.9)
        self.assertFalse(staging)

    def test_blocked_post_stops_the_download_and_keeps_no_video(self):
        report, files, seconds, staging = self.collect(status='age_restricted', download='20')
        self.assertEqual((report['status'], report['media_files'], files, staging), ('age_restricted', [], [], False))
        self.assertLess(seconds, 5)

    def test_failed_download_falls_back_without_breaking_the_caption(self):
        report, _, _, staging = self.collect(fail='1')
        self.assertEqual(report['caption'], '캡션')
        self.assertTrue(any('다운로드를 제한' in note for note in report['notes']))
        self.assertFalse(staging)


if __name__ == '__main__':
    unittest.main()
