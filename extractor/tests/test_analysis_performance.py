import json
import os
from pathlib import Path
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from content_ai import analyze_content
from place_server import (prepare_images, attach_location_images, complete_ai_analysis,
                          resolve_missing_addresses)

SETTINGS = {'MULTIUSER_AI_PROVIDER': 'gemini', 'MULTIUSER_MODEL': 'gemini-2.5-flash', 'GEMINI_API_KEY': 'test-key'}


class AnalysisPerformanceTests(unittest.TestCase):
    def test_long_video_ai_sampling_covers_the_duration_with_fewer_frames(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            video = root / 'reel.mp4'
            video.write_bytes(b'video')
            commands = []
            def run(command, **_kwargs):
                commands.append(command)
                return SimpleNamespace(returncode=0)
            with patch('place_server.ffmpeg_bin', return_value='ffmpeg'), \
                 patch('place_server.video_duration', return_value=180), \
                 patch('place_server.subprocess.run', side_effect=run):
                prepare_images([video], root, max_video_frames=36, frame_interval_seconds=2)
            self.assertIn('36', commands[0])
            self.assertIn('fps=0.20000,scale=960:-2', commands[0])

    def test_video_frame_limit_does_not_discard_carousel_slides(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            slides = []
            for index in range(40):
                slide = root / ('link-slide-%02d.jpg' % index)
                slide.write_bytes(('slide-%d' % index).encode())
                slides.append(slide)
            images, _ = prepare_images(slides, root, max_video_frames=36)
            self.assertEqual(len(images), 40)

    def test_duplicate_cover_is_removed_but_video_timestamps_are_retained(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for name in ['link-cover.jpg', 'link-slide-01.jpg', 'video-frame-000100ms.jpg', 'video-frame-000200ms.jpg']:
                (root / name).write_bytes(b'same picture')
            images, _ = prepare_images(sorted(root.iterdir()), root)
            self.assertEqual([i['source_file'] for i in images], ['link-slide-01.jpg', 'video-frame-000100ms.jpg', 'video-frame-000200ms.jpg'])
            self.assertEqual([i['time_seconds'] for i in images[1:]], [0.1, 0.2])

    def test_location_photo_reuses_ocr_without_another_tesseract_call(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp);(root / 'link-slide-01.jpg').write_bytes(b'jpeg')
            result = {'map_locations': [{'name': '테스트카페'}]}
            def runner(command, **kwargs):
                self.assertNotEqual(command[0], 'tesseract')
                Path(command[-1]).write_bytes(b'thumbnail')
                return SimpleNamespace(returncode=0)
            with patch('place_server.ffmpeg_bin', return_value='ffmpeg'), \
                 patch('place_server.shutil.which', return_value='tesseract'), \
                 patch('place_server.subprocess.run', side_effect=runner), \
                 patch('place_server.ai_match_location_images') as ai:
                attach_location_images(result, root, ocr_rows=[{'source_file': 'link-slide-01.jpg', 'lines': ['테스트카페'], 'time_seconds': None}])
            ai.assert_not_called()
            self.assertTrue(result['map_locations'][0]['image_data_url'].startswith('data:image/jpeg;'))

    def test_empty_completed_ocr_is_not_repeated(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);(root/'link-slide-01.jpg').write_bytes(b'image')
            with patch('place_server.ffmpeg_bin', return_value='ffmpeg'), \
                 patch('place_server.shutil.which', return_value='tesseract'), \
                 patch('place_server.subprocess.run') as runner, \
                 patch('place_server.ai_match_location_images', return_value={}):
                attach_location_images({'map_locations':[{'name':'카페'}]},root,ocr_rows=[])
            runner.assert_not_called()

    def test_carousel_slide_with_visible_name_becomes_cover_even_if_name_repeats(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp)
            for name in ('link-slide-01.jpg','link-slide-02.jpg'):
                (root/name).write_bytes(b'carousel')
            result={'map_locations':[{'name':'리니어 카페','evidence':{'kind':'caption','file':None}}]}
            def convert(command,**kwargs):
                Path(command[-1]).write_bytes(b'photo')
                return SimpleNamespace(returncode=0)
            rows=[{'source_file':name,'time_seconds':None,'lines':['리니어 카페']} for name in ('link-slide-01.jpg','link-slide-02.jpg')]
            with patch('place_server.ffmpeg_bin',return_value='ffmpeg'), \
                 patch('place_server.subprocess.run',side_effect=convert), \
                 patch('place_server.ai_match_location_images') as ai:
                attach_location_images(result,root,ocr_rows=rows)
            self.assertEqual(result['map_locations'][0]['image_source_file'],'link-slide-01.jpg')
            ai.assert_not_called()

    def test_carousel_slide_takes_priority_over_audio_evidence(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp)
            (root/'link-slide-03.jpg').write_bytes(b'carousel')
            (root/'video.mp4').write_bytes(b'video')
            result={'map_locations':[{'name':'노즈커피','evidence':{'kind':'audio','file':'video.mp4','time_seconds':2}}]}
            def convert(command,**kwargs):
                Path(command[-1]).write_bytes(b'photo')
                return SimpleNamespace(returncode=0)
            rows=[{'source_file':'link-slide-03.jpg','time_seconds':None,'lines':['노즈커피']}]
            with patch('place_server.ffmpeg_bin',return_value='ffmpeg'), \
                 patch('place_server.subprocess.run',side_effect=convert), \
                 patch('place_server.ai_match_location_images') as ai:
                attach_location_images(result,root,ocr_rows=rows)
            self.assertEqual(result['map_locations'][0]['image_source_file'],'link-slide-03.jpg')
            ai.assert_not_called()

    def test_caption_place_uses_identified_video_scene(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / 'link-video.mp4').write_bytes(b'video')
            result = {'map_locations': [{'name': '노즈커피', 'evidence': {'kind': 'caption'}}]}
            frame = root / 'link-video-frame-001.jpg'
            def sample(_videos, _work, **_kwargs):
                frame.write_bytes(b'frame')
                return ([{'path': str(frame), 'kind': 'video_frame'}], [])
            def convert(command, **_kwargs):
                Path(command[-1]).write_bytes(b'photo')
                return SimpleNamespace(returncode=0)
            with patch('place_server.ffmpeg_bin', return_value='ffmpeg'), \
                 patch('place_server.prepare_images', side_effect=sample), \
                 patch('place_server.ai_match_location_images', return_value={'노즈커피': frame.name}) as match, \
                 patch('place_server.subprocess.run', side_effect=convert):
                attach_location_images(result, root, ocr_rows=[])
            self.assertIn(frame, match.call_args.args[1])
            self.assertEqual(result['map_locations'][0]['image_source_file'], frame.name)
            self.assertTrue(result['map_locations'][0]['image_data_url'].startswith('data:image/jpeg;base64,'))

    def test_unlocated_place_uses_its_own_carousel_scene(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / 'link-slide-01.jpg').write_bytes(b'first')
            (root / 'link-slide-02.jpg').write_bytes(b'second')
            result = {'places': [{'name': '첫 카페', 'coordinates': None},
                                 {'name': '둘째 카페', 'coordinates': None}], 'map_locations': []}
            rows = [{'source_file': 'link-slide-01.jpg', 'time_seconds': None, 'lines': ['첫 카페']},
                    {'source_file': 'link-slide-02.jpg', 'time_seconds': None, 'lines': ['둘째 카페']}]
            def convert(command, **_kwargs):
                Path(command[-1]).write_bytes(command[command.index('-i') + 1].encode())
                return SimpleNamespace(returncode=0)
            with patch('place_server.ffmpeg_bin', return_value='ffmpeg'), \
                 patch('place_server.subprocess.run', side_effect=convert), \
                 patch('place_server.ai_match_location_images') as ai:
                attach_location_images(result, root, ocr_rows=rows)
            ai.assert_not_called()
            self.assertEqual([place['image_source_file'] for place in result['places']],
                             ['link-slide-01.jpg', 'link-slide-02.jpg'])
            self.assertNotEqual(result['places'][0]['image_data_url'], result['places'][1]['image_data_url'])

    def test_unidentified_video_scene_keeps_post_cover_fallback_available(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / 'video-frame-001000ms.jpg').write_bytes(b'frame')
            result = {'map_locations': [{'name': '노즈커피', 'evidence': {'kind': 'caption'}}],
                      'cover_data_url': 'data:image/jpeg;base64,YQ=='}
            with patch('place_server.ffmpeg_bin', return_value='ffmpeg'), \
                 patch('place_server.ai_match_location_images', return_value={}):
                attach_location_images(result, root, ocr_rows=[])
            self.assertNotIn('image_data_url', result['map_locations'][0])
            self.assertEqual(result['cover_data_url'], 'data:image/jpeg;base64,YQ==')

    def test_audio_timestamp_does_not_choose_an_unverified_scene(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / 'video.mp4').write_bytes(b'video')
            result = {'map_locations': [{'name': '노즈커피',
                       'evidence': {'kind': 'audio', 'file': 'video.mp4', 'time_seconds': 2}}]}
            with patch('place_server.ffmpeg_bin', return_value='ffmpeg'), \
                 patch('place_server.prepare_images', return_value=([], [])), \
                 patch('place_server.ai_match_location_images', return_value={}):
                attach_location_images(result, root, ocr_rows=[])
            self.assertNotIn('image_data_url', result['map_locations'][0])

    def test_carousel_name_match_tolerates_one_ocr_character_error(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp)
            (root/'link-slide-11.jpg').write_bytes(b'carousel')
            result={'map_locations':[{'name':'탕 컨템포러리 아트 서울','evidence':{}}]}
            rows=[{'source_file':'link-slide-11.jpg','time_seconds':None,
                   'lines':['10.17 ~ 11.21 / 강남탕 컨템포러리 아틀 서울']}]
            def convert(command,**kwargs):
                Path(command[-1]).write_bytes(b'photo')
                return SimpleNamespace(returncode=0)
            with patch('place_server.ffmpeg_bin',return_value='ffmpeg'), \
                 patch('place_server.subprocess.run',side_effect=convert), \
                 patch('place_server.ai_match_location_images') as ai:
                attach_location_images(result,root,ocr_rows=rows)
            self.assertEqual(result['map_locations'][0]['image_source_file'],'link-slide-11.jpg')
            ai.assert_not_called()

    def test_nine_carousel_covers_fit_the_database_image_budget(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp)
            locations=[]
            for number in range(1,10):
                name='link-slide-%02d.jpg'%number
                (root/name).write_bytes(b'carousel')
                locations.append({'name':'카페 %d'%number,'evidence':{'kind':'image','file':name}})
            def convert(command,**kwargs):
                width=int(command[command.index('-vf')+1].split('=')[1].split(':')[0])
                Path(command[-1]).write_bytes(b'A'*(60000 if width==320 else 40000 if width==240 else 25000))
                return SimpleNamespace(returncode=0)
            result={'map_locations':locations}
            with patch('place_server.ffmpeg_bin',return_value='ffmpeg'), \
                 patch('place_server.subprocess.run',side_effect=convert):
                attach_location_images(result,root,ocr_rows=[])
            images=[loc.get('image_data_url') for loc in locations]
            self.assertTrue(all(images))
            self.assertLessEqual(sum(map(len,images)),480000)

    def test_one_model_request_returns_places_events_and_summary(self):
        caption='겨울 전시\n2026.11.15 ~ 2026.12.20\n장소: 문화관'
        bundle={'title':'겨울 전시 2곳','summary':'문화관의 겨울 전시를 소개해요. 작품을 감상할 수 있어요.',
                'places':[{'name':'문화관','address':'','source':'caption','evidence':'문화관','evidence_file':'','time_seconds':None,'uncertain':True}],
                'events':[{'title':'겨울 전시','event_type':'exhibition','date_text':'2026.11.15 ~ 2026.12.20','time_text':None,'venue_name':'문화관','address':None,'source':'caption','evidence':'겨울 전시','evidence_file':'','start_date':'2026-11-15','end_date':'2026-12-20'}]}
        output={'candidates':[{'finishReason':'STOP','content':{'parts':[{'text':json.dumps(bundle)}]}}]}
        places,events,notes,context=[],[],[],{}
        with patch('place_server.ai_settings',return_value=SETTINGS), \
             patch('place_server.request_json_with_retry',return_value=output) as request, \
             patch('place_server.ai_extract') as legacy, patch('place_server.ai_post_summary') as summary:
            title,text=complete_ai_analysis(caption,[],[],[],[],places,events,True,True,notes,context)
        self.assertEqual(request.call_count,1);legacy.assert_not_called();summary.assert_not_called()
        self.assertEqual(places[0]['name'],'문화관');self.assertEqual(events[0]['start_date'],'2026-11-15')
        self.assertEqual(title,'겨울 전시');self.assertTrue(text);self.assertEqual(context['ai_strategy'],'unified')
        config=json.loads(request.call_args.args[0].data)['generationConfig']
        self.assertEqual(config['thinkingConfig']['thinkingBudget'],0)

    def test_failed_unified_response_preserves_legacy_analysis(self):
        places,events,notes=[],[],[]
        with patch('place_server.analyze_content',return_value=(None,'fallback')), \
             patch('place_server.ai_extract',return_value=([{'name':'카페','address':None}],None)) as legacy, \
             patch('place_server.ai_post_summary',return_value=('카페','설명',None)):
            title,_=complete_ai_analysis('카페',[],[],[],[],places,events,True,False,notes,{})
        self.assertEqual(title,'카페');self.assertEqual(places[0]['name'],'카페');legacy.assert_called_once()

    def test_description_only_request_includes_available_image(self):
        seen=[]
        def requester(request):
            seen.append(json.loads(request.data))
            return {'candidates':[{'finishReason':'STOP','content':{'parts':[{'text':json.dumps({'places':[],'events':[],'title':'전시','summary':'설명'})}]}}]}
        with tempfile.TemporaryDirectory()as temp:
            p=Path(temp)/'image.jpg';p.write_bytes(b'image')
            parsed,error=analyze_content('전시',[],[{'path':p,'source_file':p.name}],[],[],[],False,False,SETTINGS,requester)
        self.assertIsNone(error);self.assertTrue(parsed)
        self.assertEqual(len(seen[0]['contents'][0]['parts']),3)
        self.assertIn('inline_data', seen[0]['contents'][0]['parts'][2])

    def test_complete_event_roundup_does_not_create_a_redundant_venue_pipeline(self):
        events=[{'title':'행사'+str(i),'start_date':'2026-11-19','venue_name':'미술관'}for i in range(2)]
        places,notes,context=[],[],{}
        with patch('place_server.ai_settings',return_value=SETTINGS), \
             patch('place_server.ai_post_summary',return_value=('전시','소개',None))as summary, \
             patch('place_server.analyze_content')as unified:
            complete_ai_analysis('전시',[],[],[],[],places,events,True,True,notes,context)
        unified.assert_not_called();summary.assert_called_once()
        self.assertEqual(len(events),2);self.assertEqual(places,[])
        self.assertEqual(context['counts']['complete_event_roundup'],1)
        self.assertEqual(context['ai_strategy'],'summary_only')
        self.assertEqual(context['counts']['ai_pipeline_calls'],1)

    def test_photo_carousel_does_not_skip_the_thirteenth_slide(self):
        calls=[]
        with tempfile.TemporaryDirectory() as temp:
            images=[]
            for i in range(13):
                p=Path(temp)/('slide-%02d.jpg'%i);p.write_bytes(b'image')
                images.append({'path':p,'source_file':p.name,'time_seconds':None})
            def request(req):
                calls.append(json.loads(req.data))
                return {'candidates':[{'finishReason':'STOP','content':{'parts':[{'text':json.dumps({'places':[],'events':[],'title':'카페','summary':'소개'})}]}}]}
            analyze_content('카페',[],images,[],[],[],True,False,SETTINGS,request)
        parts=calls[0]['contents'][0]['parts']
        self.assertEqual(sum('inline_data' in p for p in parts),13)
        self.assertIn('파일: slide-06.jpg',[p.get('text')for p in parts])

    def test_truncated_model_response_falls_back_instead_of_returning_partial_data(self):
        parsed,error=analyze_content('전시',[],[],[],[],[],True,True,SETTINGS,lambda _: {'candidates':[{'finishReason':'MAX_TOKENS'}]})
        self.assertIsNone(parsed);self.assertTrue(error)

    def test_parallel_search_is_bounded_deduplicated_and_keeps_input_order(self):
        lock=threading.Lock();active=0;peak=0;calls=[]
        def lookup(name, **kwargs):
            nonlocal active,peak
            with lock:active+=1;peak=max(peak,active);calls.append(name)
            time.sleep(.03)
            with lock:active-=1
            if name=='failure':raise OSError('provider error')
            return {'status':'not_found','provider':'google_places','candidates':[]}
        places=[{'name':name,'address':None}for name in ['one','two','three','one','failure','four']]
        with patch('place_server.lookup_place_address',side_effect=lookup):
            notes=resolve_missing_addresses(places,max_workers=3)
        self.assertGreater(peak,1);self.assertLessEqual(peak,3);self.assertEqual(calls.count('one'),1)
        self.assertEqual([p['name']for p in places],['one','two','three','one','failure','four'])
        self.assertEqual(places[4]['map_lookup']['status'],'lookup_failed');self.assertTrue(notes)


if __name__=='__main__':unittest.main()
