# SPDX-License-Identifier: MPL-2.0
"""Trial checks for four-pair 4VL solves, separate from production qualification."""

import math
import re
from pathlib import Path


PAIRS = {f'pair{i}': label for i, label in enumerate(('前—右', '右—后', '后—左', '左—前'))}
CAMERAS = {'front': '前', 'right': '右', 'rear': '后', 'left': '左'}
EYES = {f'{pair}/{side}': f'{label} {eye}' for pair, label in PAIRS.items()
        for side, eye in (('left', '左目'), ('right', '右目'))}

# Metric suffix, label, display unit, SI multiplier, excellent and pass limits, sources.
RULES = (
    ('reprojection_mean_px', '平均重投影误差', 'px', 1, 0.2, 0.5, EYES),
    ('baseline_error_m', '双目基线误差', 'mm', 1000, 1, 2, PAIRS),
    ('relative_rotation_error_deg', '双目相对旋转误差', '°', 1, 0.2, 0.5, PAIRS),
    ('relative_translation_error_m', '双目相对平移误差', 'mm', 1000, 3, 5, PAIRS),
    ('imu_rotation_difference_deg', '相机与 IMU 跨组旋转差异', '°', 1, 0.3, 0.5, CAMERAS),
    ('imu_translation_difference_m', '相机与 IMU 跨组平移差异', 'mm', 1000, 5, 10, CAMERAS),
    ('timeshift_spread_s', '时间偏移极差', 'ms', 1000, 0.5, 1, None),
    ('physical_loop_rotation_error_deg', '四方向闭环旋转误差', '°', 1, 0.3, 0.5, None),
    ('physical_loop_translation_error_m', '四方向闭环平移误差', 'mm', 1000, 3, 5, None),
)


def reprojection_metrics(output: Path) -> list[dict]:
    metrics = []
    for pair in range(4):
        try:
            text = (output / f'{pair}-results-imucam.txt').read_text(errors='replace')
        except OSError:
            continue
        for index, side in enumerate(('left', 'right')):
            match = re.search(rf'^Reprojection error \(cam{index}\) \[px\]:\s+mean ([^,\s]+)', text, re.M)
            if match:
                try:
                    value = float(match[1])
                except ValueError:
                    continue
                if math.isfinite(value) and value >= 0:
                    metrics.append(dict(name=f'pair{pair}/{side}/reprojection_mean_px', value=value))
    return metrics


def evaluate(metrics: list[dict], output: Path) -> dict:
    values = {item['name']: item.get('value') for item in metrics}
    # Older solves predate the per-eye means in vins-report.json.
    if not any(key.endswith('/reprojection_mean_px') for key in values):
        values.update((m['name'], m['value']) for m in reprojection_metrics(output))
    items = []
    for key, label, unit, scale, excellent, limit, sources in RULES:
        samples = []
        for prefix, source in (sources or {'': ''}).items():
            raw = values.get(f'{prefix}/{key}' if prefix else key)
            if type(raw) not in (float, int) or not math.isfinite(raw) or raw < 0:
                continue
            value = raw * scale
            grade = 'excellent' if value <= excellent else 'pass' if value <= limit else 'fail'
            samples.append(dict(source=source, value=value, grade=grade))
        samples.sort(key=lambda sample: sample['value'], reverse=True)
        grade = samples[0]['grade'] if samples else 'unknown'
        if sources and len(samples) < len(sources) and grade != 'fail':
            grade = 'unknown'
        items.append(dict(key=key, label=label, unit=unit, excellent=excellent, limit=limit,
                          grade=grade, samples=samples))
    failed = sum(item['grade'] == 'fail' for item in items)
    return dict(items=items, failed_count=failed, blocked=failed > 2)
