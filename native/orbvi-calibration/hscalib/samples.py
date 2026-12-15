"""Select archived, useful camera groups without changing their synchronization."""
import math
from pathlib import Path

from .guidance import DEFAULT_RULES, PAIRS, ROLES, duplicate, features, tilt_kind
from .store import read_json, sha256, write_json
from .products import bindings

IDS = dict(zip(ROLES, ("3", "2", "4", "5")))


def _observations(sources, board, max_skew_ns, clock, rules, model="4VL"):
    ids = bindings(model)
    for si, source in enumerate(sources):
        index = source["index"]
        if index.get("complete") is not True:
            raise ValueError("筛选图集需要完整录包的帧索引")
        archived = {r: {int(t) for t in index["roles"][r]["timestamps_ns"]} for r in ROLES}
        if any(str(index["roles"][r]["camera_id"]) != ids[r] for r in ROLES):
            raise ValueError("录包相机身份与四路绑定不一致")
        for record in source["records"]:
            if not record["recording"]:
                continue
            if record["clock"] != clock:
                raise ValueError("筛选观测的时间域与本次求解不一致")
            views = record["views"]
            if set(views) != set(ROLES):
                continue
            if any(str(views[r]["camera_id"]) != ids[r] for r in ROLES):
                raise ValueError("检测观测相机身份与录包不一致")
            stamps = [int(views[r]["timestamp_ns"]) for r in ROLES]
            if max(stamps) - min(stamps) > max_skew_ns or any(stamps[i] not in archived[r] for i, r in enumerate(ROLES)):
                continue
            good = {}
            for role in ROLES:
                v = views[role]
                if v["status"] == "detected" and len(v.get("corners", [])) == board["columns"] * board["rows"]:
                    f = features({**v, **{k: board[k] for k in ("columns", "rows")}})
                    f["tilt"] = tilt_kind(f, rules)
                    good[role] = f
            if good:
                yield si, record, stamps, good


def _group(key, si, record, stamps, good, new_pairs=()):
    return {"key": str(key), "source_index": si, "sequence": record["seq"],
            "usable_roles": list(good), "new_pairs": list(new_pairs),
            "views": {r: {"camera_id": str(record["views"][r]["camera_id"]), "timestamp_ns": str(stamps[i])}
                      for i, r in enumerate(ROLES)}}


def candidate_groups(sources, board, max_skew_ns, clock, rules=None, model="4VL"):
    """Keep every archived complete-board candidate; do not deduplicate poses."""
    return [_group(i, si, record, stamps, good)
            for i, (si, record, stamps, good) in enumerate(
                _observations(sources, board, max_skew_ns, clock, rules or DEFAULT_RULES, model))]


def select_groups(sources, board, max_skew_ns, clock, rules=None, max_images=2000, model="4VL"):
    rules = rules or DEFAULT_RULES
    previous = {r: [] for r in ROLES}
    pair_previous = {p: [] for p in PAIRS}
    selected = []
    for si, record, stamps, good in _observations(sources, board, max_skew_ns, clock, rules, model):
        novel = [r for r, f in good.items() if not duplicate(f, previous[r], rules)]
        new_pairs = []
        for pair in PAIRS:
            a, b = pair
            if a in good and b in good:
                key = good[a]["center"] + good[b]["center"]
                repeated = any(math.dist(key, previous) < rules["duplicate"]["center_fraction"]
                               for previous in pair_previous[pair])
                if not repeated:
                    pair_previous[pair].append(key)
                    new_pairs.append("-".join(pair))
        if not novel and not new_pairs:
            continue
        for role in novel:
            previous[role].append(good[role])
        selected.append(_group(len(selected), si, record, stamps, good, new_pairs))
    if len(selected) > max_images:
        # Protect rare roles/pairs before filling the remaining budget evenly.
        required = set()
        for role in ROLES:
            match = next((i for i, g in enumerate(selected) if role in g["usable_roles"]), None)
            if match is not None:
                required.add(match)
        for a, b in PAIRS:
            match = next((i for i, g in enumerate(selected) if a in g["usable_roles"] and b in g["usable_roles"]), None)
            if match is not None:
                required.add(match)
        if len(required) > max_images:
            raise ValueError("图像组上限不足以保留各路和相邻共视，请提高图像组上限")
        rest = [i for i in range(len(selected)) if i not in required]
        slots = max_images-len(required)
        required.update(rest[min(len(rest)-1, int((i+.5)*len(rest)/slots))] for i in range(slots))
        selected = [g for i, g in enumerate(selected) if i in required]
    return selected


def export_groups(sdk, recordings, groups, dataset, directory, companions=True):
    """Export original JPEG bytes, with a shared key only within each real group."""
    dataset = Path(dataset)
    for si, recording in enumerate(recordings):
        rows = [f"{g['key']}\t{r}\t{g['views'][r]['camera_id']}\t{g['views'][r]['timestamp_ns']}\n"
                for g in groups if g["source_index"] == si for r in (ROLES if companions else g["usable_roles"])]
        if not rows:
            continue
        selection = Path(directory) / f"selected-source-{si}.tsv"
        selection.write_text("".join(rows))
        sdk.export_selected(recording, selection, dataset)
    for role in ROLES:
        (dataset / "frames" / role).mkdir(parents=True, exist_ok=True)
    write_json(dataset / "selection.json", {"schema_version": "hscalib-selected-groups-v1", "groups": groups,
               "scope": "Each group has a complete board observation; synchronized companion views retain original bytes."})


def seal_capture_dataset(directory, request, artifacts):
    """Seal the full four-view dataset using hashes already collected at EOF."""
    directory = Path(directory)
    selected_path = directory / 'output/selected-samples.json'
    if not selected_path.is_file():
        return
    by_path = {a['path']: a for a in artifacts}
    selected = read_json(selected_path)
    selected['source_sha256'] = by_path['output/capture.mcap']['sha256']
    write_json(selected_path, selected)
    by_path['output/selected-samples.json'].update(sha256=sha256(selected_path), bytes=selected_path.stat().st_size)
    dataset = directory / 'output/calibration-dataset'
    if not dataset.is_dir():
        return
    images = []
    for group in selected['groups']:
        for role in ROLES:
            relative = f"output/calibration-dataset/frames/{role}/{group['key']}.jpg"
            if relative not in by_path:
                raise ValueError('完整图集缺少同步伴随图片：'+relative)
            images.append({**by_path[relative], 'role': role, **group['views'][role]})
    manifest = directory / 'output/calibration-dataset.json'
    write_json(manifest, {'schema_version': 'hscalib-calibration-dataset-v1', 'source_job_id': request['id'],
        'source_sha256': selected['source_sha256'], 'board': request['parameters']['board'],
        'max_skew_ns': request['parameters']['max_skew_ns'], 'images': images})
    # Keep per-image hashes in the sealed manifest, not thousands of API artifacts.
    artifacts[:] = [a for a in artifacts if not a['path'].startswith('output/calibration-dataset/')
                   and a['path']!='output/calibration-dataset.json']
    artifacts.append({'path': 'output/calibration-dataset.json', 'sha256': sha256(manifest), 'bytes': manifest.stat().st_size})


def cached_images(store, capture, expected_sha256):
    """A registered manifest binds image bytes to their original recording."""
    entry = next((a for a in capture['result']['artifacts'] if a['path']=='output/calibration-dataset.json'), None)
    if entry is None:
        return None
    root = store.directory(capture['id'])
    path = root / entry['path']
    if path.is_symlink() or sha256(path) != entry['sha256']:
        raise ValueError('完整图集清单 SHA 改变')
    manifest = read_json(path)
    p = capture['request']['parameters']
    if (manifest.get('schema_version') != 'hscalib-calibration-dataset-v1' or
        manifest.get('source_job_id') != capture['id'] or manifest.get('source_sha256') != expected_sha256 or
        manifest.get('board') != p['board'] or manifest.get('max_skew_ns') != p['max_skew_ns']):
        raise ValueError('完整图集与原录包或采集配置不一致')
    result = {}
    ids = bindings(capture['request'].get('model', '4VL'))
    for image in manifest['images']:
        relative = Path(image['path'])
        source = root / relative
        if relative.is_absolute() or '..' in relative.parts or source.is_symlink() or not source.resolve().is_relative_to(root):
            raise ValueError('完整图集图片路径越界')
        role = image['role']
        if role not in ids or str(image['camera_id']) != ids[role]:
            raise ValueError('完整图集相机绑定不一致')
        key = (role, image['timestamp_ns'])
        if key in result:
            raise ValueError('完整图集时间戳重复')
        result[key] = {**image, 'source_path': str(source)}
    return result
