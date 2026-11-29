import http.client
import json
import threading
import unittest
from http.server import ThreadingHTTPServer
from unittest.mock import patch

from place_server import Handler


class ProgressStreamTests(unittest.TestCase):
    def test_first_stage_reaches_client_before_analysis_finishes(self):
        released = threading.Event()
        entered = threading.Event()
        url = 'https://www.instagram.com/p/Test123/'

        def analyze(_url, _ignore, _types, progress):
            progress(1, '게시물 정보 수집 완료')
            entered.set()
            if not released.wait(3):
                raise RuntimeError('test release timed out')
            progress(8, '게시물 분석 결과 정리 완료')
            return {'results': [{'source_url': url, 'status': 'extracted'}]}

        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with patch('place_server.get_key', return_value='test-token'), \
                 patch('place_server.extract_link', side_effect=analyze):
                connection = http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=3)
                connection.request('POST', '/extract-link-stream',
                                   body=json.dumps({'url': url, 'content_types': ['place']}),
                                   headers={'Authorization': 'Bearer test-token',
                                            'Content-Type': 'application/json'})
                response = connection.getresponse()
                self.assertEqual(response.status, 200)
                self.assertIn('application/x-ndjson', response.getheader('Content-Type'))
                self.assertTrue(entered.wait(2))
                first = json.loads(response.fp.readline())
                self.assertEqual((first['type'], first['completed'], first['total']),
                                 ('progress', 1, 8))
                released.set()
                later = [json.loads(line) for line in response]
                self.assertEqual(later[-1]['type'], 'result')
                self.assertEqual(later[-1]['data']['results'][0]['status'], 'extracted')
                connection.close()
        finally:
            released.set()
            server.shutdown()
            server.server_close()
            thread.join(timeout=3)


if __name__ == '__main__':
    unittest.main()
