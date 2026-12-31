import sys
import unittest
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from event_extraction import dates_near_post, dedupe_events, normalize_ai_events, post_date, supported_event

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

    def test_quote_copied_without_line_breaks_or_emoji_is_still_grounded(self):
        from event_extraction import normalize_ai_events, supported_event
        caption = ('Glampalm POP-UP STORE\nBackstage In Seongsu\n\n📆12.05(SAT) ~ 12.13(SUN)\n'
                   '📍서울 성동구 성수이로72 [글램팜 팝업]')
        event = {'title': 'Glampalm POP-UP STORE Backstage In Seongsu', 'source': 'caption', 'evidence_file': '',
                 'evidence': 'Glampalm POP-UP STORE Backstage In Seongsu 12.05(SAT) ~ 12.13(SUN)',
                 'date_text': '12.05(SAT) ~ 12.13(SUN)', 'event_type': 'pop_up'}
        found, _ = normalize_ai_events({'events': [event]}, caption, [], [], [], ai_only=True,
                                       posted=date(2026, 11, 30))
        self.assertEqual([(e['title'], e['start_date'], e['end_date'], supported_event(e)) for e in found],
                         [(event['title'], '2026-12-05', '2026-12-13', True)])
        invented = {**event, 'evidence': '다른 전시 12.05(SAT)'}
        self.assertEqual(normalize_ai_events({'events': [invented]}, caption, [], [], [], ai_only=True)[0], [])

    def test_caption_confirms_what_an_image_quote_left_out(self):
        caption = 'Glampalm POP-UP STORE\nBackstage In Seongsu\n\n12.05(SAT) ~ 12.13(SUN)\n서울 성동구 성수이로72'
        base = {'title': 'Backstage In Seongsu', 'source': 'image', 'evidence_file': 'a.jpg', 'evidence': 'POP-UP STORE'}
        image = [{'source_file': 'a.jpg'}]
        def read(events, text=caption):
            found, _ = normalize_ai_events({'events': events}, text, [], [], image, ai_only=True, posted=date(2026, 11, 30))
            return [(e['title'], e['start_date'], e['end_date']) for e in found if supported_event(e)]
        expected = [('Backstage In Seongsu', '2026-12-05', '2026-12-13')]
        for date_text in ('12.05(SAT) ~ 12.13(SUN)', 'DEC 5-13', None):
            self.assertEqual(read([{**base, 'date_text': date_text}]), expected)
        self.assertEqual(read([{**base, 'title': '없는 전시', 'date_text': None}]), [])
        # Two date lines or two events leave the date undecided.
        self.assertEqual(read([{**base, 'date_text': None}], caption + '\n12.20 휴무'), [])
        self.assertEqual(read([{**base, 'date_text': None}, {**base, 'title': 'Glampalm', 'date_text': None}]), [])

    def test_openai_style_answers_for_one_caption_event_are_kept(self):
        caption = ('Glampalm POP-UP STORE\nBackstage In Seongsu\n\n📆12.05(SAT) ~ 12.13(SUN)\n'
                   '📍서울 성동구 성수이로72 [글램팜 팝업]')
        base = {'title': 'Glampalm POP-UP STORE', 'source': 'caption', 'evidence_file': '', 'event_type': 'pop_up',
                'evidence': 'Glampalm POP-UP STORE', 'date_text': '12.05(SAT) ~ 12.13(SUN)'}
        def read(**changes):
            found, _ = normalize_ai_events({'events': [{**base, **changes}]}, caption, [], [], [{'source_file': 'a.jpg'}],
                                           ai_only=True, posted=date(2026, 11, 30))
            return [(e['title'], e['start_date'], e['end_date']) for e in found if supported_event(e)]
        expected = [('Glampalm POP-UP STORE', '2026-12-05', '2026-12-13')]
        for changes in ({'evidence_file': 'a.jpg'}, {'evidence_file': 'caption'}, {'source': 'image'},
                        {'evidence': '글램팜 팝업 12.05(SAT) ~ 12.13(SUN) 성수이로72'},
                        {'title': '글램팜 성수 팝업스토어', 'evidence': '12.05(SAT) ~ 12.13(SUN)'}):
            with self.subTest(changes):
                self.assertEqual(read(**changes), expected)
        self.assertEqual(read(evidence='없는 문구 12.05(SAT)'), [])
        self.assertEqual(read(evidence='없는 문구', source='image'), [])

    def test_a_sentence_title_becomes_the_quoted_name(self):
        for left, right in ('‘’', "''"):
            caption = '무인양품이 오늘 12월 4일(금)부터 13일(일)까지 연희정음에서 향 팝업스토어 %sMUJI Logue 3 「향이 쌓이는 자리」%s를 연다.' % (left, right)
            for title in (caption, '무지 향 팝업'):
                found, _ = normalize_ai_events({'events': [self.event(title=title, evidence=caption, date_text=None)]},
                                               caption, [], [], [], ai_only=True, posted=POSTED)
                self.assertEqual([(e['title'], e['end_date']) for e in found], [('MUJI Logue 3 「향이 쌓이는 자리」', '2026-12-13')])

    def test_one_event_named_twice_is_merged_but_different_events_stay(self):
        def event(title, venue='연희정음', end='2026-12-13', **more):
            return {'title': title, 'venue_name': venue, 'start_date': '2026-12-04', 'end_date': end, **more}
        sentence = event('무인양품이 연희정음에서 MUJI Logue 3 「향이 쌓이는 자리」를 연다.', '연희정음 1~3층', address='연희맛로 17-3')
        name = event('MUJI Logue 3 「향이 쌓이는 자리」')
        for pair in ([sentence, name], [name, sentence]):
            merged = dedupe_events(pair)
            self.assertEqual([(e['title'], e['address']) for e in merged], [(name['title'], '연희맛로 17-3')])
        self.assertEqual(len(dedupe_events([name, event(sentence['title'], '다른 전시장')])), 2)
        self.assertEqual(len(dedupe_events([name, event(sentence['title'], end='2026-12-20')])), 2)


if __name__ == '__main__':
    unittest.main()
