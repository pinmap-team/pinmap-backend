import sys
import unittest
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from event_extraction import dates_near_post, normalize_ai_events, post_date, supported_event

POSTED = date(2026, 12, 4)


class EventYearTests(unittest.TestCase):
    def test_post_code_gives_the_publish_date(self):
        self.assertEqual(post_date('https://www.instagram.com/p/Dggd_vIGJC3/'), POSTED)
        self.assertEqual(post_date('https://www.instagram.com/p/DIWMJBvSD6_/'), date(2025, 4, 12))
        for url in ('pinmap://capture/test', 'https://www.instagram.com/p/abc/', None):
            self.assertIsNone(post_date(url))

    def test_missing_years_follow_the_post_date(self):
        for text, expected in {
                '12/4(금)~13(일) 11:00-20:00': ['2026-12-04', '2026-12-13'],
                '12월 4일(금)부터 13일(일)까지': ['2026-12-04', '2026-12-13'],
                '12.05(SAT) ~ 12.13(SUN)': ['2026-12-05', '2026-12-13'],
                '12.18~2027.1.10': ['2026-12-18', '2027-01-10'],
                '12.17~27.6.20': ['2026-12-17', '2027-06-20'],
                '12.21~1.4': ['2026-12-21', '2027-01-04'],
                '1.3~1.5': ['2027-01-03', '2027-01-05'],
                '12.31': ['2026-12-31'],
                '12.12 11:00~20:00': ['2026-12-12'],
                '~12.14': [], '12월 14일까지': [], '매일 11:30~21:00': [], '상시 운영': []}.items():
            with self.subTest(text):
                self.assertEqual(dates_near_post(text, POSTED), expected)
        self.assertEqual(dates_near_post('12/4~13', None), [])

    def event(self, **changes):
        return {'title': 'MUJI Logue 3', 'event_type': 'pop_up', 'start_date': None, 'end_date': None,
                'date_text': '12/4(금)~13(일)', 'time_text': None, 'venue_name': '연희정음',
                'address': None, 'evidence': 'MUJI Logue 3', 'evidence_file': '', 'source': 'caption', **changes}

    def test_popup_without_a_year_is_kept(self):
        caption = '팝업 전시 팝업 MUJI Logue 3\nㅣ12/4(금)~13(일) 11:00-20:00\nㅣ연희정음'
        event = normalize_ai_events({'events': [self.event(address='서울 서대문구 연희맛로')]}, caption, [], [], [],
                                    ai_only=True, posted=POSTED)[0][0]
        self.assertEqual((event['start_date'], event['end_date']), ('2026-12-04', '2026-12-13'))
        self.assertIsNone(event['address'])
        self.assertTrue(supported_event(event))

    def test_unsupported_date_is_still_rejected(self):
        event = normalize_ai_events({'events': [self.event(date_text='12/20~25')]}, '팝업 MUJI Logue 3', [], [], [],
                                    ai_only=True, posted=POSTED)[0][0]
        self.assertFalse(supported_event(event))


if __name__ == '__main__':
    unittest.main()
