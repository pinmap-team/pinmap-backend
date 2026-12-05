import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from place_server import recommend_course


class CourseRecommendationTests(unittest.TestCase):
    def setUp(self):
        self.places = [{'id': f'place:{i}', 'name': f'장소 {i}', 'lat': 37.5 + i * .01,
                        'lng': 127.0, 'address': '서울', 'category': '카페'} for i in range(3)]
        self.settings = {'MULTIUSER_AI_PROVIDER': 'openai', 'OPENAI_API_KEY': 'test',
                         'PINMAP_PLACE_AI_MODEL': 'gpt-4.1-mini'}

    def test_accepts_only_requested_places(self):
        result = recommend_course({'places': self.places, 'count': 3, 'theme': '산책'}, self.settings,
            lambda _: {'status': 'completed', 'output': [{'content': [{'type': 'output_text',
                'text': json.dumps({'title': '산책 코스', 'reason': '가까워요',
                                    'place_ids': [p['id'] for p in self.places]})}]}]})
        self.assertEqual(result['place_ids'], [p['id'] for p in self.places])

    def test_preferences_are_in_model_prompt(self):
        captured = []
        def ask(request):
            captured.append(json.loads(request.data))
            return {'status': 'completed', 'output': [{'content': [{'type': 'output_text',
                'text': json.dumps({'title': '오후 코스', 'reason': '카페 방문',
                                    'place_ids': [p['id'] for p in self.places]})}]}]}
        recommend_course({'places': self.places, 'count': 3, 'theme': '',
                          'categories': ['cafe'], 'start_time': '14:30', 'end_time': '18:00'}, self.settings, ask)
        prompt = captured[0]['input'][0]['content'][0]['text']
        self.assertIn('"categories": ["cafe"]', prompt)
        self.assertIn('"start_time": "14:30"', prompt)
        self.assertIn('"end_time": "18:00"', prompt)

    def test_rejects_invented_place(self):
        with self.assertRaises(RuntimeError):
            recommend_course({'places': self.places, 'count': 3, 'theme': ''}, self.settings,
                lambda _: {'status': 'completed', 'output': [{'content': [{'type': 'output_text',
                    'text': json.dumps({'title': '가짜', 'reason': '설명',
                                        'place_ids': ['place:0', 'place:1', 'place:fake']})}]}]})

    def test_gemini_response_uses_same_place_contract(self):
        settings = {'MULTIUSER_AI_PROVIDER': 'gemini', 'GEMINI_API_KEY': 'test',
                    'MULTIUSER_MODEL': 'gemini-2.5-flash'}
        result = recommend_course({'places': self.places, 'count': 3, 'theme': ''}, settings,
            lambda _: {'candidates': [{'finishReason': 'STOP', 'content': {'parts': [{'text': json.dumps({
                'title': '서울 코스', 'reason': '가까운 장소', 'place_ids': [p['id'] for p in self.places]})}]}}]})
        self.assertEqual(len(result['place_ids']), 3)


if __name__ == '__main__':
    unittest.main()
