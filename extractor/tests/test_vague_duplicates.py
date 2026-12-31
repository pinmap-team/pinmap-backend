import io
import json
import sys
import unittest
import urllib.error
import urllib.request
from contextlib import redirect_stderr
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from place_server import drop_vague_duplicates, request_json_with_retry


class VagueDuplicateTests(unittest.TestCase):
    def test_district_only_copy_is_dropped_and_its_pin_is_kept(self):
        point = {'lat': 37.54, 'lng': 127.09}
        places = drop_vague_duplicates([
            {'name': '레몬사우나', 'address': '자양동', 'coordinates': point, 'coordinate_source': 'ai_estimate'},
            {'name': '레몬 사우나', 'address': '서울 광진구 자양동'}])
        self.assertEqual([place['address'] for place in places], ['서울 광진구 자양동'])
        self.assertEqual(places[0]['coordinates'], point)

    def test_branches_with_their_own_addresses_stay_separate(self):
        places = [{'name': '연교', 'address': '서울 마포구 연희로1길 65'},
                  {'name': '연교', 'address': '서울 마포구 연희로1길 65 1층'},
                  {'name': '연교', 'address': '부산'}, {'name': '공백', 'address': None}]
        self.assertEqual(drop_vague_duplicates(places), places)


class ProviderErrorLogTests(unittest.TestCase):
    def test_status_is_logged_without_the_body_or_key(self):
        def refuse(request, timeout):
            raise urllib.error.HTTPError(request.full_url, 402, 'secret-body', {}, io.BytesIO(b'secret-body'))
        output = io.StringIO()
        request = urllib.request.Request('https://generativelanguage.googleapis.com/v1beta/x',
                                         headers={'x-goog-api-key': 'secret-key'})
        with redirect_stderr(output), self.assertRaises(urllib.error.HTTPError):
            request_json_with_retry(request, opener=refuse)
        self.assertEqual(json.loads(output.getvalue()), {'stage': 'ai_http_error', 'status': 402,
                                                         'host': 'generativelanguage.googleapis.com'})


if __name__ == '__main__':
    unittest.main()
