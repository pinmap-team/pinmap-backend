"""Read each distinct video screen once instead of OCRing near-identical frames.

Every returned row keeps the shape and timestamps of a full read. A frame is only
filled in from a neighbour when its pixels match that neighbour, or when the frames
read directly before and after it show the same text.
"""

import difflib
import os
import re
import subprocess
import time
from pathlib import Path

from ocr_tesseract import _sample

WIDTH, HEIGHT = 96, 160
PIXEL_TOLERANCE = 12
MAX_READS = 60
TOTAL_SECONDS = 90
FRAME = re.compile(r'(.+-frame-)(\d{3})\.jpg')


def _thumbnails(images, ffmpeg):
    """Map image index to a small grayscale picture, one ffmpeg process per video."""
    series = {}
    for index, image in enumerate(images):
        path = Path(image['path'])
        match = FRAME.fullmatch(path.name)
        if image.get('time_seconds') is not None and match and '%' not in str(path):
            series.setdefault(str(path.parent / match.group(1)), []).append((int(match.group(2)), index))
    result, size = {}, WIDTH * HEIGHT
    for prefix, members in series.items():
        members.sort()
        numbers = [number for number, _ in members]
        if len(members) < 2 or numbers != list(range(numbers[0], numbers[0] + len(numbers))):
            continue
        try:
            completed = subprocess.run(
                [ffmpeg, '-hide_banner', '-loglevel', 'error', '-start_number', str(numbers[0]),
                 '-i', prefix + '%03d.jpg', '-frames:v', str(len(members)),
                 '-vf', 'scale=%d:%d:flags=area,format=gray' % (WIDTH, HEIGHT),
                 '-f', 'rawvideo', 'pipe:1'], capture_output=True, timeout=20)
        except (OSError, subprocess.TimeoutExpired):
            continue
        raw = completed.stdout
        if completed.returncode or not isinstance(raw, bytes) or len(raw) != size * len(members):
            continue
        for position, (_, index) in enumerate(members):
            result[index] = raw[position * size:(position + 1) * size]
    return result


def _same_picture(first, second):
    return first == second or all(abs(a - b) <= PIXEL_TOLERANCE for a, b in zip(first, second))


def _series(image):
    """Frames captured in the browser are separate files of one video."""
    name = image['source_file']
    return 'browser-video' if name.startswith('video-frame-') else name


def _text(row):
    if not row:
        return ''
    lines = [item['text'] for item in row.get('detections', [])
             if float(item.get('confidence', 1)) >= 0.6 and len(item['text'].strip()) >= 2]
    return '\n'.join(' '.join(line.split()) for line in lines)


def _bridges(before, after, gap):
    """True when text around a skipped frame shows that nothing changed."""
    first, second = _text(before), _text(after)
    if not first and not second:
        # Unreadable detections are not evidence of an empty screen.
        return gap <= 1.2 and not before and not after
    return bool(first and second) and gap <= 2.1 and \
        difflib.SequenceMatcher(None, first, second, autojunk=False).ratio() >= 0.9


def _copy(row, image):
    return {**row, 'source_file': image['source_file'], 'time_seconds': image['time_seconds']}


def read_media_text(images, reader, ffmpeg=None, counts=None, clock=time.monotonic):
    """Return (rows, notes) for all images while OCRing only the distinct ones."""
    counts = counts if counts is not None else {}
    if os.getenv('PINMAP_OCR_REUSE', '1') == '0' or sum(
            image.get('time_seconds') is not None for image in images) < 3:
        rows, notes = reader(images)
        counts['ocr_images_read'] = min(len(images), MAX_READS)
        return rows, notes
    deadline = clock() + TOTAL_SECONDS
    thumbnails = _thumbnails(images, ffmpeg) if ffmpeg else {}
    source, latest = {}, {}
    for index, image in enumerate(images):
        source[index] = index
        previous = latest.get(image['source_file'])
        if index in thumbnails and previous is not None and _same_picture(thumbnails[previous], thumbnails[index]):
            source[index] = previous
        elif index in thumbnails:
            latest[image['source_file']] = index
    distinct = [index for index in range(len(images)) if source[index] == index]
    selected = _sample(distinct, MAX_READS)
    notes = []
    if len(selected) < len(distinct):
        notes.append(f'문자 인식은 {len(images)}장 중 {len(selected)}장을 균등하게 확인했습니다.')

    # Read every other video frame first. The skipped ones remember their neighbours.
    videos = {}
    for index in selected:
        if images[index].get('time_seconds') is not None:
            videos.setdefault(_series(images[index]), []).append(index)
    between = {}
    for members in videos.values():
        members.sort(key=lambda index: images[index]['time_seconds'])
        for position in range(1, len(members) - 1, 2):
            between[members[position]] = (members[position - 1], members[position + 1])

    def key(value):
        return value['source_file'], value.get('time_seconds')

    found, read = {}, 0

    def scan(indices, **options):
        nonlocal read
        rows, messages = reader([images[index] for index in indices], **options)
        read += len(indices)
        by_key = {key(row): row for row in rows}
        found.update({index: by_key.get(key(images[index])) for index in indices})
        notes.extend(message for message in messages if message not in notes)
        return not messages

    clean = scan([index for index in selected if index not in between])
    changed = []
    for index, (before, after) in between.items():
        gap = images[after]['time_seconds'] - images[before]['time_seconds']
        if clean and _bridges(found[before], found[after], gap):
            found[index] = _copy(found[before], images[index]) if found[before] else None
        else:
            changed.append(index)
    remaining = deadline - clock()
    if changed and remaining > 1:
        scan(sorted(changed), total_seconds=remaining)
    elif changed:
        notes.append('문자 인식 시간 제한으로 일부 이미지를 건너뛰었습니다.')
    rows = []
    for index, image in enumerate(images):
        row = found.get(source[index])
        if row:
            rows.append(row if source[index] == index else _copy(row, image))
    counts['ocr_images_read'] = read
    counts['ocr_images_reused'] = len(images) - len(distinct) + len(between) - len(changed)
    return rows, notes
