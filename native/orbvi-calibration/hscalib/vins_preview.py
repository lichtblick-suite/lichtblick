"""Bounded access to the selected stereo pair's rectified preview."""
import re
import struct
import time
from .store import read_json

FILENAME = re.compile(r'[0-9]+-(left|right)\.jpg\Z')
LIVE_PAIR_NAME = 'vins-stereo.bin'
MAX_JPEG_BYTES = 1024 * 1024


def publish_pair(directory, generation, frames):
    if set(frames) != {'left', 'right'} or frames['left']['ordinal'] != frames['right']['ordinal']:
        return
    left, right = ((directory/frames[side]['file']).read_bytes() for side in ('left', 'right'))
    if any(not jpeg.startswith(b'\xff\xd8') or len(jpeg) > MAX_JPEG_BYTES for jpeg in (left, right)):
        raise ValueError('前—右预览 JPEG 无效')
    temporary = directory/(LIVE_PAIR_NAME + '.tmp')
    temporary.write_bytes(struct.pack('>QII', generation, len(left), len(right)) + left + right)
    temporary.replace(directory/LIVE_PAIR_NAME)


def live_pair_path(root):
    path = root/'vins-preview'/LIVE_PAIR_NAME
    if (path.is_symlink() or not path.is_file() or not path.resolve().is_relative_to(root.resolve())
            or not 16 < path.stat().st_size <= 16 + 2*MAX_JPEG_BYTES):
        raise KeyError('前—右预览尚未生成')
    return path


def image_path(root, name):
    if not FILENAME.fullmatch(name):
        raise KeyError('VINS 预览图不存在')
    path = root/'vins-preview'/name
    if path.is_symlink() or not path.is_file() or not path.resolve().is_relative_to(root.resolve()):
        raise KeyError('VINS 预览图不存在')
    if path.stat().st_size > MAX_JPEG_BYTES:
        raise ValueError('VINS 预览图超过预算')
    return path


def snapshot(store, job):
    if job['kind'] != 'capture_vins':
        raise KeyError('该作业没有 VINS 预览')
    root = store.directory(job['id'])
    path = root/'vins-preview/preview.json'
    manifest = read_json(path) if path.is_file() else dict(frames={}, error=None)
    result = dict(job_id=job['id'], pair_id=job['request']['parameters']['pair_id'], frames={}, error=manifest.get('error'))
    for side,item in manifest.get('frames', {}).items():
        match=FILENAME.fullmatch(item['file'])
        if side not in ('left','right') or not match or match[1]!=side:
            raise ValueError('VINS 预览身份不一致')
        try:
            image_path(root,item['file'])
        except KeyError:
            continue
        age = max(0,round(time.time()*1000)-item['received_unix_ms'])
        live = job['status']=='running' and not (root/'stop-requested').exists()
        result['frames'][side] = dict(item, age_ms=age,
            state='last_frame' if not live else 'live' if age<=2000 else 'stale',
            url=f"/api/jobs/{job['id']}/vins-preview/{item['file']}")
    return result
