"""Bounded, ordered image gallery from collected post photos (not video frames)."""
import base64
import hashlib
import re
import subprocess
import tempfile
from pathlib import Path


def attach_post_gallery(result, folder, ffmpeg):
    folder = Path(folder)
    slides = sorted((p for p in folder.glob('link-slide-*') if re.fullmatch(r'link-slide-\d+\.(?:jpe?g|png|webp)', p.name, re.I)), key=lambda p: int(re.search(r'link-slide-(\d+)', p.name).group(1)))
    if not slides:
        slides = sorted(p for p in folder.glob('link-cover.*') if p.suffix.lower() in ('.jpg', '.jpeg', '.png', '.webp'))[:1]
    result.setdefault('gallery_audit', {})['source_photo_files'] = len(slides)
    gallery, seen = [], set()
    if not slides or not ffmpeg:
        return
    budget = min(125000, 600000 // min(20, len(slides)))
    with tempfile.TemporaryDirectory(prefix='pinmap-gallery-') as temp:
        for index, photo in enumerate(slides[:20]):
            fingerprint = hashlib.sha256(photo.read_bytes()).digest()
            if fingerprint in seen:
                continue
            seen.add(fingerprint)
            for width, quality in ((720, 7), (640, 10), (480, 14), (320, 18)):
                output = Path(temp) / f'{index}.jpg'
                try:
                    converted = subprocess.run([ffmpeg, '-hide_banner', '-loglevel', 'error', '-y', '-i', str(photo),
                        '-frames:v', '1', '-vf', f'scale={width}:-2', '-q:v', str(quality), str(output)], capture_output=True, timeout=20)
                    if converted.returncode or not output.is_file():
                        continue
                    image = 'data:image/jpeg;base64,' + base64.b64encode(output.read_bytes()).decode('ascii')
                    if len(image) <= budget:
                        gallery.append(image)
                        break
                except (OSError, subprocess.TimeoutExpired):
                    continue
    result['gallery_images'] = gallery
    if gallery and not result.get('cover_data_url'):
        result['cover_data_url'] = gallery[0]
    if len(slides) > 20 or len(gallery) < len(seen):
        result.setdefault('notes', []).append('일부 사진은 이미지 개수 또는 용량 제한으로 저장하지 못했습니다.')
