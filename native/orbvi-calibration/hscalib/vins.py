"""VINS job contracts, exposure-midpoint timestamps and result conversion."""
import json
import math
from pathlib import Path
import shutil
import sys
from uuid import uuid4

from .products import connection, product, same_device
from .store import read_json, sha256, write_json

KINDS = ('capture_vins', 'export_vins', 'solve_vins')
ROLES = ('front', 'right', 'rear', 'left')
K = dict(width=320, height=256, fx=158., fy=158., cx=160., cy=128.)
LITE_SOLVE_PROFILE = 'lite_front_right'


def require(condition, message):
    if not condition:
        raise ValueError(message)


def pair_id(value, lite=False):
    require(type(value) is int and 0 <= value < 4, 'VINS 方向必须为 0～3')
    require(not lite or value == 0, '4V Lite VINS 仅支持前—右')
    return value


def timing_policy(data, lite=False):
    """A declaration of measured timestamp semantics, never infer from a field name."""
    require(data.get('timing_confirmed') is True, '请确认 SDK 图像时间语义及图像与 IMU 共用时间域')
    clock = data.get('clock')
    require(clock in ('sensor', 'monotonic', 'realtime'), '请显式选择相机与 IMU 共用的时间域')
    semantics = data.get('camera_timestamp_semantics', 'exposure_midpoint')
    require(semantics in ('exposure_midpoint', 'exposure_start', 'exposure_end'), '不支持的相机曝光时间语义')
    policy = dict(clock=clock, camera_timestamp_semantics=semantics,
                  evidence=data.get('timing_evidence', 'operator_confirmed'), correction='none')
    if semantics != 'exposure_midpoint':
        # Variable exposures require per-frame evidence rather than guessed constants.
        require(data.get('fixed_exposure_confirmed') is True, '开始/结束时间换算需确认所选相机曝光固定；动态曝光请使用逐帧曝光中点')
        exposures = data.get('exposure_ns_by_role', {})
        required = set(ROLES[:2] if lite else ROLES)
        require(isinstance(exposures, dict) and required.issubset(exposures) and set(exposures).issubset(ROLES),
                '请分别填写所选相机曝光时长 ns')
        require(all(type(v) is int and 0 < v <= 1000000000 for v in exposures.values()), '曝光时长须为正整数 ns')
        policy.update(exposure_ns_by_role=exposures.copy(), correction='per_camera_half_exposure')
    return policy


def midpoint(stamp, role, policy):
    stamp = int(stamp)
    require(stamp > 0, '相机时间戳无效')
    semantics = policy['camera_timestamp_semantics']
    if semantics == 'exposure_midpoint':
        return stamp
    exposure = policy['exposure_ns_by_role'][role]
    corrected = stamp + (exposure // 2 if semantics == 'exposure_start' else -(exposure // 2))
    require(corrected > 0, '曝光中点时间戳无效')
    return corrected


def tool_snapshot(config, kind):
    from .jobs import source_file, tool_snapshot as snapshot_tool
    settings = config.get('vins', {})
    sdk = snapshot_tool(config, 'capture_a') if kind == 'capture_vins' else None
    runner = snapshot_tool({'tools': {'vins_runner': config.get('tools', {}).get(kind)}}, 'vins_runner') if kind != 'capture_vins' else None
    files = {str(p): sha256(p) for p in Path(__file__).parent.glob('vins*.py')}
    tool = dict(backend='vins', command=[sys.executable, '-m', 'hscalib.vins_task'],
                executable_sha256=sha256(sys.executable), command_file_sha256=files,
                revision=settings.get('revision', 'hscalib VINS v1'))
    if kind != 'solve_vins':
        library = source_file(settings.get('library'))
        tool['vins_library'] = str(library)
        files[str(library)] = sha256(library)
        for path in settings.get('runtime_libraries', config.get('sdk', {}).get('runtime_libraries', [])):
            runtime = source_file(path)
            files[str(runtime)] = sha256(runtime)
    if sdk:
        tool['sdk'] = sdk
        files.update(sdk['command_file_sha256'])
    if runner:
        tool['runner'] = runner
        files.update(runner['command_file_sha256'])
    return tool


def checked_artifact(store, job, name, verify=True):
    matches = [a for a in (job.get('result') or {}).get('artifacts', []) if a['path'] == name]
    require(len(matches) == 1, 'VINS 来源产物缺失：' + name)
    path = store.directory(job['id']) / name
    require(path.is_file() and not path.is_symlink(), 'VINS 来源产物缺失或无效')
    if verify:
        require(sha256(path) == matches[0]['sha256'], 'VINS 来源产物 SHA 已改变')
    # Large files are hashed while copying in the worker, avoiding a full MCAP
    # or bag read in an HTTP submission. The frozen expected SHA is unchanged.
    return path, matches[0]['sha256']


def create_job(store, config, data, defer=False, *, ident=None):
    from .jobs import board_config, fixed_a, input_snapshot, positive, snapshot
    kind = data['kind']
    model = product(data.get('model', '4VL'))['model']
    lite = model == '4V Lite'
    tool = tool_snapshot(config, kind)
    ident = ident or str(uuid4())
    root = store.directory(ident)
    inputs = root / 'inputs'
    inputs.mkdir(parents=True)
    request = dict(schema_version=1, id=ident, kind=kind, sn=data['sn'], model=model,
                   tool=tool, inputs=[], parameters={})
    if data.get("mes_vins"):
        request["mes_vins"] = data["mes_vins"].copy()
    def add(path, name, expected=None, large=False):
        item = (input_snapshot(request, path, inputs/name, expected, defer) if large
                else snapshot(path, inputs/name, expected))
        request['inputs'].append(item)
        return item['path']
    try:
        timeout = config.get('vins', {}).get('timeout_seconds', 0 if kind == 'solve_vins' else 7200)
        request['timeout_seconds'] = positive(timeout, 'vins.timeout_seconds', allow_zero=True)
        if kind == 'capture_vins':
            camera, dependency = fixed_a(store, data['sn'], data.get('a_job_id'), model)
            request['a_dependency'] = dependency
            add(camera, 'camera_config.yaml', dependency['sha256'])
            board, _ = board_config(data)
            endpoint = connection(data)
            duration = positive(data.get('duration_sec', 600), 'duration_sec', integer=True, allow_zero=True)
            require(duration <= 3600, '录制时长超出范围')
            require(type(data.get('start_in_preview', True)) is bool, 'start_in_preview 必须是布尔值')
            allow_gaps = data.get('allow_stream_gaps', True)
            require(isinstance(allow_gaps, bool), 'allow_stream_gaps 必须是布尔值')
            request['parameters'] = dict(pair_id=pair_id(data.get('pair_id'), lite), board=board,
                duration_sec=duration, start_in_preview=data.get('start_in_preview', True),
                storage_mode='full_recording', with_lidar=False, stream='raw',
                policy='BestEffort' if allow_gaps else 'FailOnLoss',
                allow_stream_gaps=allow_gaps,
                timing=timing_policy(data, lite=lite), virtual_camera=K.copy())
            if model == '4V Lite':
                require(endpoint['usb']['serial_number'] == data['sn'], '4V Lite USB 序列号与任务不一致')
                request['parameters']['connection'] = endpoint
            else:
                request['parameters'].update(host=endpoint['host'], port=endpoint['port'])
        elif kind == 'export_vins':
            capture = store.get(data.get('capture_job_id'))
            require(capture['kind'] == 'capture_vins' and same_device(capture, data['sn'], model) and
                    capture['status'] == 'succeeded' and (capture['result'] or {}).get('capture_complete'), '请选择同一 SN、完整保存的 VINS 方向采集')
            request['parameters'] = capture['request']['parameters'].copy()
            # Older Studio captures always requested 'sensor'. Use the recorded
            # 4VL domain as the expectation; the native exporter still verifies
            # every camera and IMU frame against it before writing a bag.
            clock = (capture['result'].get('report') or {}).get('image_timestamp_domain')
            if model == '4VL' and clock in ('sensor', 'monotonic', 'realtime'):
                request['parameters']['timing'] = dict(request['parameters']['timing'], clock=clock)
            pair_id(request['parameters']['pair_id'], lite)
            request['a_dependency'] = capture['request']['a_dependency'].copy()
            request['capture_dependency'] = {'job_id': capture['id']}
            for src, dst, large in (('output/capture.mcap', 'capture.mcap', True),
                                     ('output/rectification-profile.json', 'rectification-profile.json', False)):
                path, digest = checked_artifact(store, capture, src, verify=not large)
                add(path, dst, digest, large)
                if large:
                    request['capture_dependency']['sha256'] = digest
            camera = store.directory(capture['id'])/'inputs/camera_config.yaml'
            add(camera, 'camera_config.yaml', request['a_dependency']['sha256'])
        else:
            ids = data.get('export_job_ids')
            expected_pairs = {0} if lite else {0, 1, 2, 3}
            require(isinstance(ids, list) and len(ids) == len(expected_pairs) and len(set(ids)) == len(ids),
                    '请选择一份前—右 VINS bag 导出' if lite else '请选择四个方向各一份 VINS bag 导出')
            sources, seen, reference = [], set(), None
            for jid in ids:
                job = store.get(jid)
                require(job['kind'] == 'export_vins' and same_device(job, data['sn'], model) and job['status'] == 'succeeded' and
                        (job['result'] or {}).get('export_complete'), 'VINS 求解只能使用同一 SN 的完整方向导出')
                r = job['request']; p = r['parameters']; pair = pair_id(p['pair_id'], lite)
                require(pair not in seen, 'VINS 方向重复')
                seen.add(pair)
                identity = (r['a_dependency'], p['board'], p['timing'], p['virtual_camera'])
                require(reference is None or identity == reference, '四方向 A、棋盘、时间语义或矫正参数不一致')
                reference = identity
                path, digest = checked_artifact(store, job, f'output/{pair}.bag', verify=False)
                add(path, f'{pair}.bag', digest, True)
                sources.append(dict(job_id=jid, pair_id=pair, sha256=digest, capture_dependency=r['capture_dependency']))
                if pair == 0:
                    profile, digest = checked_artifact(store, job, 'output/rectification-profile.json')
                    add(profile, 'rectification-profile.json', digest)
            require(seen == expected_pairs, 'VINS 缺少所需方向')
            request['a_dependency'], board, timing, camera = reference
            request['export_dependencies'] = sorted(sources, key=lambda x: x['pair_id'])
            request['parameters'] = dict(board=board, timing=timing, virtual_camera=camera,
                max_iterations=30, threads_per_job=1, bag_frequency=0)
            if lite:
                runner_path = Path(__file__).resolve().parent.parent/'containers/kalibr/runner.py'
                files = tool['command_file_sha256']
                files[str(runner_path)] = sha256(runner_path)
                request['parameters']['solve_profile'] = LITE_SOLVE_PROFILE
            from .jobs import source_file
            default_imu = str(Path(__file__).parent.parent/'config/vins/icm42688.yaml')
            imu = source_file(config.get('vins', {}).get('imu_yaml') or default_imu)
            add(imu, 'imu.yaml')
        write_json(root/'job-input.json', request)
        store.enqueue(ident, request)
        return store.get(ident)
    except Exception:
        shutil.rmtree(root)
        raise


def normalize_dataset(root, policy):
    """Keep each camera's time; never collapse a pair to one timestamp."""
    root = Path(root)
    output = root/'timed-images.jsonl'
    states = {s: [] for s in ('left', 'right', 'imu')}
    with output.open('w') as stream, (root/'images.jsonl').open() as original:
        for line in original:
            item = json.loads(line)
            item['timestamp_ns'] = str(midpoint(item['source_timestamp_ns'], item['role'], policy))
            values = states[item['side']]
            stamp = int(item['timestamp_ns'])
            require(not values or stamp > values[-1], '曝光换算后图像时间不单调')
            values.append(stamp)
            stream.write(json.dumps(item)+'\n')
    with (root/'imu.jsonl').open() as stream:
        for line in stream:
            item = json.loads(line); stamp = int(item['timestamp_ns'])
            require(stamp > 0 and (not states['imu'] or stamp > states['imu'][-1]), 'IMU 时间不单调')
            require(all(math.isfinite(x) for k in ('angular_velocity', 'linear_acceleration') for x in item[k]), 'IMU 含无效值')
            states['imu'].append(stamp)
    require(all(len(x) >= 2 for x in states.values()), '双目和 IMU 至少各需两个样本')
    require(states['imu'][0] <= min(states['left'][0], states['right'][0]) and
            states['imu'][-1] >= max(states['left'][-1], states['right'][-1]), 'IMU 未覆盖完整双目时间区间')
    def describe(values):
        gaps = [b-a for a,b in zip(values, values[1:])]
        return dict(count=len(values), first_ns=str(values[0]), last_ns=str(values[-1]),
                    mean_rate_hz=(len(values)-1)*1e9/(values[-1]-values[0]), max_gap_ns=max(gaps))
    report = dict(schema_version='hscalib-vins-timing-v1', policy=policy,
                  camera_time='exposure_midpoint', streams={k: describe(v) for k,v in states.items()})
    write_json(root/'timing-report.json', report)
    return report
