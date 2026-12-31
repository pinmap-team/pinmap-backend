import io
import json
import sys
import unittest
from pathlib import Path
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from place_server import merge_same_building, same_building, verify_korean_pins

KEYS = {'NAVER_CLIENT_ID': 'id', 'NAVER_CLIENT_SECRET': 'secret'}


def item(name, address, lat, lng):
    return {'title': name, 'roadAddress': address, 'mapy': str(int(lat * 1e7)), 'mapx': str(int(lng * 1e7))}


class NaverPinTests(unittest.TestCase):
    def search(self, answers):
        self.queries = []

        def opener(request, timeout):
            query = parse_qs(urlparse(request.full_url).query)['query'][0]
            self.queries.append(query)
            return io.BytesIO(json.dumps({'items': answers.get(query, [])}).encode())
        return opener

    def test_estimate_is_replaced_only_for_the_same_building(self):
        places = [{'name': '연교', 'address': '서울 마포구 연희로1길 65 1층',
                   'coordinates': {'lat': 37.5566, 'lng': 126.9174}, 'coordinate_source': 'ai_estimate'},
                  {'name': '공백', 'address': '서울특별시 성동구 성덕정15길 6-15 1층',
                   'coordinates': {'lat': 37.555, 'lng': 127.036}, 'coordinate_source': 'ai_estimate'}]
        count = verify_korean_pins(places, KEYS, self.search({
            '마포구 연교': [item('연교', '서울특별시 마포구 연희로1길 65', 37.5638, 126.9239)],
            '성동구 공백': [item('공백', '서울특별시 성동구 성덕정15길 6-1', 37.1, 127.1)]}))
        self.assertEqual(count, 1)
        self.assertEqual(places[0]['coordinates'], {'lat': 37.5638, 'lng': 126.9239})
        self.assertEqual(places[0]['coordinate_source'], 'naver_local_search')
        self.assertEqual(places[1]['coordinate_source'], 'ai_estimate')

    def test_name_alone_needs_one_exact_result_near_the_estimate(self):
        near = {'lat': 37.51, 'lng': 127.10}
        answers = {'석촌호수': [item('석촌호수', '서울 송파구 잠실동 47', 37.509, 127.098)],
                   '공백': [item('공백', '부산 해운대구 우동 1', 35.16, 129.16)],
                   '오름공원': [item('오름공원', '서울 송파구 잠실동 1', 37.51, 127.1)]}
        places = [{'name': '석촌호수', 'coordinates': near}, {'name': '공백', 'coordinates': near}, {'name': '오름공원'}]
        self.assertEqual(verify_korean_pins(places, KEYS, self.search(answers)), 1)
        self.assertEqual(places[0]['coordinates'], {'lat': 37.509, 'lng': 127.098})
        self.assertEqual(places[1]['coordinates'], near)
        self.assertNotIn('coordinates', places[2])

    def test_missing_estimate_needs_the_district_in_the_post(self):
        answers = {'석촌호수': [item('석촌호수', '서울 송파구 잠실동 47', 37.509, 127.098)]}
        for context, count in (('잠실 불꽃놀이 명당', 1), ('부산 여행', 0), ('석촌호수', 0)):
            place = {'name': '석촌호수'}
            self.assertEqual(verify_korean_pins([place], KEYS, self.search(answers), context), count)

    def test_street_without_a_city_needs_the_same_name_and_number(self):
        for name, address, count in (('연희정음', '서울특별시 서대문구 연희맛로 17-3', 1),
                                     ('연희정음', '서울특별시 서대문구 연희맛로 17', 0), ('다른집', '서울특별시 서대문구 연희맛로 17-3', 0)):
            place = {'name': '연희정음', 'address': '연희맛로 17-3'}
            answers = {'연희정음': [item(name, address, 37.57, 126.93)]}
            self.assertEqual(verify_korean_pins([place], KEYS, self.search(answers)), count)

    def test_district_added_by_the_model_is_corrected_by_the_exact_venue(self):
        real = '서울특별시 서대문구 연희맛로 17-3'
        for name, address, caption, count in (
                ('연희정음', real, '연희정음 (연희맛로 17-3)', 1),
                ('연희정음', real, '연희정음 (연희맛로 17-3) 마포구에서 나고 자란 매거진', 1), ('다른집', real, '연희정음 (연희맛로 17-3)', 0),
                ('연희정음', '서울특별시 서대문구 연희맛로 17', '연희정음 (연희맛로 17-3)', 0),
                ('연희정음', real, '서울 마포구 연희맛로 17-3', 0)):  # The post itself says 마포구.
            place = {'name': '연희정음', 'address': '서울 마포구 연희맛로 17-3', 'coordinates': {'lat': 37.5621, 'lng': 126.9265}}
            answers = {'연희정음': [item(name, address, 37.5667, 126.9293)]}
            self.assertEqual(verify_korean_pins([place], KEYS, self.search(answers), caption=caption), count)
            self.assertEqual(place['address'], real if count else '서울 마포구 연희맛로 17-3')
        found = item('연희정음', real, 37.5667, 126.9293)
        for answers, count in (({'연희맛로 17-3 연희정음': [found]}, 1), ({'연희정음': [found, found]}, 1),
                               ({'연희정음': [found, item('연희정음', '부산광역시 수영구 연희맛로 17-3', 35.1, 129.1)]}, 0)):
            place = {'name': '연희정음', 'address': '서울 마포구 연희맛로 17-3'}
            self.assertEqual(verify_korean_pins([place], KEYS, self.search(answers)), count)

    def test_no_keys_or_foreign_places_make_no_request(self):
        opener = self.search({})
        place = {'name': 'Times Square', 'address': 'New York', 'coordinates': {'lat': 40.758, 'lng': -73.985}}
        self.assertEqual(verify_korean_pins([place], KEYS, opener) + verify_korean_pins([place], {}, opener), 0)
        self.assertEqual(self.queries, [])

    def test_building_numbers_must_match_exactly(self):
        self.assertTrue(same_building('서울 마포구 연희로1길 65 1층', '서울특별시 마포구 연희로1길 65'))
        self.assertFalse(same_building('서울 마포구 연희로1길 65', '서울 마포구 연희로1길 6'))
        self.assertFalse(same_building('서울 마포구 1층', '서울 마포구 1층'))

    def test_two_spellings_in_one_building_become_the_caption_name(self):
        address = '서울 종로구 북촌로 10 1층'
        places = merge_same_building([{'name': '자이소 안국', 'address': address}, {'name': '지이소 안국', 'address': address},
                                      {'name': '다른가게', 'address': address}], '📍 지이소 안국')
        self.assertEqual([place['name'] for place in places], ['지이소 안국', '다른가게'])

    def test_foreign_sign_at_the_caption_address_is_the_same_place(self):
        address = '서울 종로구 북촌로2길 2-3'
        def place(name, kind, address=address):
            return {'name': name, 'address': address, 'evidence': {'kind': kind}}
        caption = '카페 레이어드 ' + address
        for pair in ([place('카페 레이어드', 'caption'), place('CAFE LAYERED', 'video_frame')],
                     [place('CAFE LAYERED', 'video_frame'), place('카페 레이어드', 'caption')]):
            self.assertEqual([p['name'] for p in merge_same_building(pair, caption)], ['카페 레이어드'])
        both = [place('카페 레이어드', 'caption'), place('OTHER SHOP', 'caption')]
        self.assertEqual(len(merge_same_building(both, caption)), 2)


if __name__ == '__main__':
    unittest.main()
