"""Adapt the reference VINS outputs without altering A/B quality rules."""
from .adapters import artifacts, last_error, require
from .store import read_json, sha256
from .vins import LITE_SOLVE_PROFILE


def failure_message(exit_code, directory):
    detail = last_error(directory)
    if 'MCAP chunk CRC mismatch' in detail:
        diagnosis_path = directory / 'output/mcap-crc-diagnosis.json'
        if diagnosis_path.is_file():
            try:
                diagnosis = read_json(diagnosis_path)
            except (OSError, ValueError):
                diagnosis = {}
            if diagnosis.get('status') == 'checks_passed':
                return (
                    'VINS 录制文件回读校验失败（磁盘复检 CRC 通过，疑似工控机内存或缓存瞬时读错），本次文件未用于求解。'
                    '请重试本次录制，若重复出现请排查工控机内存稳定性。'
                )
        return 'VINS 录制文件校验失败，本次文件无法用于求解。请重新连接相机后重试。'
    if detail and any('\u3400' <= char <= '\u9fff' for char in detail):
        return detail
    if detail:
        return f'VINS 任务退出 {exit_code}：{detail}'
    return f'VINS 任务退出 {exit_code}，未返回可读原因；请查看本次任务日志后重试。'


def collect(request, directory, exit_code):
    kind = request['kind']
    require(exit_code == 0, failure_message(exit_code, directory))
    out = directory / 'output'
    if kind == 'capture_vins':
        report = read_json(out / 'capture-report.json')
        if report.get('recording_started') is False:
            return dict(solver_status='not_run', quality_status='not_evaluated',
                        preview_complete=True, capture_complete=False, report=report,
                        artifacts=artifacts(directory), installation_status='not_run')
        inspection = read_json(out / 'capture-report.json.inspection.json', opencv=True)
        require(report.get('complete') is True and inspection.get('complete') is True,
                '采集文件未完整保存或回读失败')
        require(report.get('device_sn') == request['sn'], '设备 SN 与任务不一致')
        if request.get('model') == '4V Lite':
            require(report.get('device_model') == 'orbvi-4v-lite', 'VINS 采集设备型号不一致')
        require(report.get('image_messages', 0) > 0, '未采集到图像')
        require(report.get('imu_messages', 0) > 0, 'VINS 未采集到板载 IMU')
        profile = read_json(out / 'rectification-profile.json')
        require(profile.get('a_dependency') == request['a_dependency'], 'VINS 采集矫正来源不一致')
        result = dict(solver_status='not_run', quality_status='not_evaluated', capture_complete=True,
                      report=report, inspection=inspection, capture_integrity='UNKNOWN',
                      quality_scope='连续采集已完整落盘并回读；时间连续性将在导出时检查')
    elif kind == 'export_vins':
        report = read_json(out / 'export-report.json')
        pair = request['parameters']['pair_id']
        bag = out / f'{pair}.bag'
        require(report.get('complete') is True and report.get('pair_id') == pair
                and bag.is_file() and bag.stat().st_size > 0, 'VINS bag 导出不完整')
        require(report.get('a_dependency') == request['a_dependency']
                and report.get('capture_dependency') == request['capture_dependency'], 'VINS 导出来源不一致')
        require(report.get('profile_sha256') == sha256(out / 'rectification-profile.json'), 'VINS profile SHA 不一致')
        require(report.get('bag', {}).get('complete') is True, 'VINS bag 回读未通过')
        result = dict(solver_status='not_run', quality_status='not_evaluated', export_complete=True,
                      report=report, a_dependency=request['a_dependency'],
                      quality_scope='本方向 bag 已导出并回读；尚未进行 Kalibr 求解')
    else:
        report = read_json(out / 'vins-report.json')
        lite = request.get('parameters', {}).get('solve_profile') == LITE_SOLVE_PROFILE
        schema = 'hscalib-vins-front-right-v1' if lite else 'hscalib-vins-result-v1'
        require(report.get('schema_version') == schema
                and report.get('solver_status') == 'succeeded', 'VINS 求解报告无效')
        require(report.get('a_dependency') == request['a_dependency']
                and report.get('export_dependencies') == request['export_dependencies'], 'VINS 求解来源不一致')
        if lite:
            require(read_json(out / 'front-right-imu.json') == report['parameters'], '前—右参数与报告不一致')
        else:
            files = list((out / 'fisheye_8s').glob('*.yaml'))
            require(len(files) == 9 and all(p.stat().st_size > 0 for p in files)
                    and (out / 'fisheye_8s-experimental.zip').is_file(), 'VINS 配置输出不完整')
        result = dict(solver_status='succeeded', quality_status='not_evaluated', report=report,
                      a_dependency=request['a_dependency'], metrics=report['metrics'],
                      quality_scope=report['quality_scope'])
    result.update(exit_code=exit_code,
                  artifacts=artifacts(directory, skip=('dataset/left', 'dataset/right') if kind == 'export_vins' else ()),
                  installation_status='not_run', production_release='not_evaluated')
    return result
