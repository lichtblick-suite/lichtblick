"""Isolated VINS capture/export/solver orchestration."""
import argparse
import json
from pathlib import Path
import signal
import subprocess
import sys
import threading
import time

from .native_task import _diagnose_mcap_crc, _is_mcap_crc_error, _retry_mcap_crc
from .progress import PhaseProgress
from .store import read_json, write_json, sha256
from .vins import midpoint, normalize_dataset
from .vins_native import VinsNative
from .vins_preview import publish_pair


def save_profile(native, request, root):
    native.call('profile', root/'inputs/camera_config.yaml', root/'output/rectification-profile.json')
    path = root/'output/rectification-profile.json'
    profile = read_json(path, opencv=True)
    profile['a_dependency'] = request['a_dependency']
    write_json(path, profile)


def preview_loop(native, root, parameters, ended, lite=False):
    pair = parameters['pair_id']
    handle = native.open(root/'inputs/camera_config.yaml', pair)
    directory = root/'vins-preview'
    directory.mkdir(exist_ok=True)
    seen = None
    retired = []
    try:
        while not ended.wait(.045 if lite else .2):
            try:
                source = read_json(root/'preview/preview.json')
                if (source.get('generation'), source.get('error')) == seen:
                    continue
                generation = source['generation']
                seen = (generation, source.get('error'))
                if source.get('error'):
                    write_json(directory/'preview.json', dict(frames={}, generation=generation, error=source['error'], pair_id=pair))
                    continue
                frames = {}
                for side, role in zip(('left','right'), (('front','right','rear','left')[pair], ('front','right','rear','left')[(pair+1)%4])):
                    item = source.get('frames', {}).get(role)
                    if not item:
                        continue
                    original = root/'preview'/item['file']
                    if not original.resolve().is_relative_to((root/'preview').resolve()):
                        raise ValueError('原图预览路径越界')
                    name = f'{generation}-{side}.jpg'
                    temporary = directory/(name+'.pending.jpg')
                    native.call('rectify', handle, int(side=='right'), original, temporary)
                    temporary.replace(directory/name)
                    frames[side] = dict(item, file=name, role=role,
                        timestamp_ns=str(midpoint(item['timestamp_ns'], role, parameters['timing'])))
                    retired.append(name)
                if lite and pair == 0:
                    publish_pair(directory, generation, frames)
                write_json(directory/'preview.json', dict(frames=frames, generation=generation, error=source.get('error'), pair_id=pair))
                while len(retired)>12:
                    (directory/retired.pop(0)).unlink(missing_ok=True)
            except FileNotFoundError:
                continue
            except (OSError, ValueError) as error:
                write_json(directory/'preview.json', dict(frames={}, generation=seen[0] if seen else None, error=str(error), pair_id=pair))
    finally:
        native.lib.hscalib_vins_close(handle)


def run_container(request, root, progress, mode):
    progress.update(phase='writing_vins_bag' if mode=='export' else 'calibrating_vins')
    runner = request['tool']['runner']
    try:
        subprocess.run(runner['command']+['--job-input', str(root/'job-input.json')], check=True)
    except subprocess.CalledProcessError as error:
        state = read_json(progress.path)
        pair, stage = state.get('vins_pair_id'), state.get('vins_stage')
        if mode != 'solve' or pair not in range(4) or stage not in ('camera', 'imucam'):
            raise
        name = ('前—右', '右—后', '后—左', '左—前')[pair]
        label = '双目标定' if stage == 'camera' else '相机与 IMU 联合优化'
        log = root / 'output' / f'{pair}-{stage}.log'
        reason = f'Kalibr 退出码 {error.returncode}'
        if log.is_file():
            with log.open('rb') as stream:
                stream.seek(max(0, log.stat().st_size - 8192))
                tail = stream.read().decode('utf-8', errors='replace')
            print(tail, file=sys.stderr, flush=True)
            if 'Spline Coefficient Buffer Exceeded' in tail:
                reason = '时间偏移调整超出样条缓冲范围，请检查双目棋盘可见性和 IMU 时间同步'
        raise RuntimeError(f'{name}（{pair}.bag）{label}失败：{reason}，详见 {log.name}') from error


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--job-input', required=True)
    args = parser.parse_args()
    root = Path(args.job_input).resolve().parent
    request = read_json(root/'job-input.json')
    p = request['parameters']
    kind = request['kind']
    out = root/'output'
    out.mkdir()
    progress = PhaseProgress(root/('capture-progress.json' if kind=='capture_vins' else 'solve-progress.json'))
    if kind == 'capture_vins':
        from .native_sdk import SDK
        native = VinsNative(request['tool']['vins_library'], model=request.get('model', '4VL'))
        save_profile(native, request, root)
        stopped = threading.Event()
        ended = threading.Event()
        for sig in (signal.SIGINT, signal.SIGTERM):
            signal.signal(sig, lambda *_: stopped.set())
        thread = threading.Thread(target=preview_loop, args=(native, root, p, ended, request.get('model') == '4V Lite'), daemon=True)
        thread.start()
        try:
            progress.update(phase='connecting')
            options = {}
            if request.get('model') == '4V Lite':
                endpoint = root/'device-connection.json'
                write_json(endpoint, p['connection'])
                options = dict(device_config=endpoint, lite_vins=True)
            try:
                SDK(request['tool']['sdk']['library']).capture(p.get('host', ''), p.get('port', 0), request['sn'],
                    out/'capture.mcap', out/'capture-report.json', p['duration_sec'], False,
                    stopped.is_set, progress.update, root/'preview',
                    lambda: not p['start_in_preview'] or (root/'start-recording').exists(), **options)
            except RuntimeError as error:
                if _is_mcap_crc_error(error) and (out/'capture.mcap').is_file():
                    _diagnose_mcap_crc(out/'capture.mcap', out/'mcap-crc-diagnosis.json')
                raise
        finally:
            ended.set()
            thread.join()
    elif kind == 'export_vins':
        native = VinsNative(request['tool']['vins_library'], model=request.get('model', '4VL'))
        save_profile(native, request, root)
        expected = read_json(root/'inputs/rectification-profile.json')
        if read_json(out/'rectification-profile.json') != expected:
            raise ValueError('采集与导出矫正配置不一致')
        progress.update(phase='rectifying_vins', pair_id=p['pair_id'])
        dataset = out/'dataset'
        def export_once():
            if dataset.exists():
                import shutil
                shutil.rmtree(dataset)
            native.call('export', root/'inputs/capture.mcap', root/'inputs/camera_config.yaml',
                        p['pair_id'], dataset, p['timing']['clock'])
        _retry_mcap_crc(export_once)
        normalize_dataset(dataset, p['timing'])
        run_container(request, root, progress, 'export')
        write_json(out/'export-report.json', dict(schema_version='hscalib-vins-bag-v1', pair_id=p['pair_id'],
            complete=True, a_dependency=request['a_dependency'], capture_dependency=request['capture_dependency'],
            profile_sha256=sha256(out/'rectification-profile.json'), timing=read_json(dataset/'timing-report.json'),
            bag=read_json(out/'bag-report.json')))
    elif kind == 'solve_vins':
        run_container(request, root, progress, 'solve')
        progress.update(phase='converting_vins')
        from .vins_result import convert
        convert(request, root)
    else:
        raise ValueError('不支持的 VINS 任务')


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(str(error), file=sys.stderr, flush=True)
        raise SystemExit(1)
