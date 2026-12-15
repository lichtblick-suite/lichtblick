import hashlib
import json
import math
import shutil
import sys
from pathlib import Path
from uuid import uuid4

from .guidance import DEFAULT_RULES as GUIDANCE_RULES, load as load_guidance
from .samples import select_groups, cached_images
from .products import product, connection, same_device
from .store import read_json, sha256, write_json

KINDS = ("solve_a", "solve_b", "capture_a", "capture_b", "preview_mcap", "replay_a", "extract_b", "export_a", "capture_vins", "export_vins", "solve_vins")
# Decided station A gate (2026-10-20): every camera's mean reprojection error,
# read from tscm_report.json. A zero exit code alone never passes.
DEFAULT_A_RULE = {"id": "A-RPE", "version": "1", "max_camera_error_px": 0.25,
                  "source": "2026-10-20 确认：工位 A 每路平均重投影误差 ≤ 0.25 px，逐路判断"}
# Station A records discrete checkerboard snapshots; 2 Hz with 600 groups / 1 GiB
# covers >=5-9 min of operator capture across both 4V Lite and 4VL while avoiding
# multi-GB recordings that elevate MCAP CRC read-error risk.
CAPTURE_A_MAX_GROUPS = 600
CAPTURE_A_MAX_BYTES = 1024 * 1024 * 1024
CAPTURE_A_SAMPLE_RATE_HZ = 2
MAX_SAMPLE_GROUPS = 2000
MAX_SAMPLE_BYTES = 4 * 1024 * 1024 * 1024
MAX_SAMPLE_RATE_HZ = 30


def source_file(value, base=None):
    if not isinstance(value, str) or not value:
        raise ValueError("必须填写输入文件路径")
    path = Path(value).expanduser()
    if not path.is_absolute():
        if base is None:
            raise ValueError("输入文件请使用绝对路径")
        path = base / path
    path = path.resolve(strict=True)
    if not path.is_file():
        raise ValueError(f"不是普通文件：{path}")
    return path


def positive(value, name, integer=False, allow_zero=False):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or (isinstance(value, float) and not math.isfinite(value)):
        raise ValueError(f"{name} 必须是有限数")
    if value < 0 or (value == 0 and not allow_zero) or (integer and int(value) != value):
        raise ValueError(f"{name} 数值无效")
    return int(value) if integer else value


def tool_snapshot(config, kind):
    if kind in ("capture_vins", "export_vins", "solve_vins"):
        from .vins import tool_snapshot as vins_tool
        return vins_tool(config, kind)
    if kind == "export_a":
        sdk = tool_snapshot(config, "solve_a")
        module = Path(__file__).parent / "camera_export.py"
        sdk["command_file_sha256"][str(module)] = sha256(module)
        if config.get("tools", {}).get("x5_gdc_assets"):
            generator = tool_snapshot(config, "x5_gdc_assets")
            sdk["asset_generator"] = generator
            sdk["command_file_sha256"].update(generator["command_file_sha256"])
            sdk["command_file_sha256"][generator["command"][0]] = generator["executable_sha256"]
        return sdk
    if kind == "extract_b":
        sdk = tool_snapshot(config, "capture_b")
        extractor = tool_snapshot({"tools": {"b_frontend": config.get("tools", {}).get("extract_b")}}, "b_frontend")
        module = Path(__file__).parent / "station_b.py"
        sdk["command"] = [sys.executable, "-m", "hscalib.station_b"]
        sdk["command_file_sha256"].update(extractor["command_file_sha256"])
        sdk["command_file_sha256"][str(module)] = sha256(module)
        position_module = Path(__file__).parent / "b_positions.py"
        sdk["command_file_sha256"][str(position_module)] = sha256(position_module)
        sdk["extractor"] = extractor
        sdk["revision"] += " / FAST " + extractor["revision"]
        return sdk
    if kind in ("solve_a", "capture_a", "capture_b", "preview_mcap", "replay_a"):
        sdk = config.get("sdk", {})
        if not sdk.get("library"):
            raise ValueError("尚未配置 SDK 动态库桥接层 sdk.library")
        library = source_file(sdk["library"])
        files = [library, *[source_file(p) for p in sdk.get("runtime_libraries", [])], Path(__file__).parent / "native_task.py"]
        return {"backend": "sdk_library", "library": str(library), "library_sha256": sha256(library),
                "command": [sys.executable, "-m", "hscalib.native_task"], "executable_sha256": sha256(sys.executable),
                "command_file_sha256": {str(p): sha256(p) for p in files},
                "revision": sdk.get("revision", "未提供 SDK 构建版本")}
    tool = config.get("tools", {}).get(kind)
    if not isinstance(tool, dict) or not tool.get("command"):
        raise ValueError(f"尚未配置 {kind} 求解器；请设置本机配置文件")
    command = tool["command"]
    if not isinstance(command, list) or any(not isinstance(v, str) or not v for v in command):
        raise ValueError("tool.command 必须是非空参数数组")
    executable = shutil.which(command[0])
    if not executable:
        raise ValueError(f"找不到可执行文件：{command[0]}")
    command = [str(Path(executable).resolve()), *command[1:]]
    revision = tool.get("revision", "未提供源码版本")
    files = {v: sha256(v) for v in command if Path(v).is_absolute() and Path(v).is_file()}
    return {"command": command, "executable_sha256": sha256(command[0]), "command_file_sha256": files, "revision": revision}


def board_config(data):
    board = {name: positive(data.get(name), name, integer=integer)
             for name, integer in (("columns", True), ("rows", True), ("square_mm", False))}
    if board["columns"] < 2 or board["rows"] < 2 or board["columns"] > 64 or board["rows"] > 64:
        raise ValueError("棋盘内角点行列数超出范围")
    skew = positive(data.get("max_skew_ns", 0), "max_skew_ns", integer=True, allow_zero=True)
    if skew > 10**9:
        raise ValueError("配对容差超出范围")
    return board, skew


def snapshot(source, destination, expected_sha256=None, progress=None):
    # Copy, don't hardlink: subsequent edits to a source must not change a job.
    digest = hashlib.sha256()
    size = 0
    destination.parent.mkdir(parents=True, exist_ok=True)
    with source.open("rb") as original, destination.open("wb") as frozen:
        for block in iter(lambda: original.read(1024 * 1024), b""):
            frozen.write(block)
            digest.update(block)
            size += len(block)
            if progress:
                progress(size)
    copied_sha256 = digest.hexdigest()
    if expected_sha256 is not None and copied_sha256 != expected_sha256:
        raise ValueError("采集文件 SHA 已改变")
    return {"source_path": str(source), "path": str(destination), "sha256": copied_sha256, "bytes": size}


def input_snapshot(request, source, destination, expected, defer):
    if not defer:
        return snapshot(source, destination, expected)
    item = {'source_path':str(source), 'path':str(destination), 'sha256':expected,
            'bytes':source.stat().st_size}
    request.setdefault('preparation', []).append(item)
    return item


def prepare_inputs(request, progress, stop=lambda: False):
    """Run large copies in the worker; the HTTP request only plans them."""
    import time
    copied = 0
    total = sum(i['bytes'] for i in request.get('preparation', []))
    last = 0
    progress.update(phase='preparing_inputs', prepared_bytes=0, preparation_bytes=total)
    for item in request.get('preparation', []):
        def update(size):
            nonlocal last
            if stop():
                raise InterruptedError('worker 停止')
            if time.monotonic()-last >= .2 or copied+size>=total:
                progress.update(prepared_bytes=copied+size)
                last=time.monotonic()
        snapshot(Path(item['source_path']), Path(item['path']), item['sha256'], update)
        copied += item['bytes']


def fixed_a(store, sn, a_id, model="4VL"):
    a = store.get(a_id)
    if a["kind"] != "solve_a" or a["status"] != "succeeded" or (a["result"] or {}).get("solver_status") != "succeeded":
        raise ValueError("所选 A 尚未成功求解")
    if not same_device(a, sn, model):
        raise ValueError("所选 A 与本次设备型号或 SN 原文不一致")
    frozen = store.frozen_a(sn, model)
    if not frozen or frozen["job_id"] != a_id:
        raise ValueError("只能使用本台设备当前冻结的 A 结果")
    artifact = next(x for x in a["result"]["artifacts"] if x["path"] == "output/camera_config.yaml")
    camera = store.directory(a_id) / artifact["path"]
    if sha256(camera) != artifact["sha256"]:
        raise ValueError("A 产物已改变")
    return camera, {"job_id": a_id, "sha256": artifact["sha256"], "quality_status": a["result"]["quality_status"]}


def validate_b_config(config):
    if not isinstance(config, dict) or not isinstance(config.get("board"), dict) or not isinstance(config.get("lidar"), dict):
        raise ValueError("B 提取配置必须包含 board 和 lidar")
    board = config["board"]
    for name in ("marker_size", "marker_half_width", "marker_half_height", "center_width", "center_height"):
        positive(board.get(name), "board." + name)
    ids = board.get("marker_ids")
    if not isinstance(ids, list) or len(ids) != 4 or any(type(v) is not int or not 0 <= v < 250 for v in ids) or len(set(ids)) != 4:
        raise ValueError("B marker_ids 必须是四个唯一的 DICT_6X6_250 ID")
    for name in ("circle_radius", "annulus_half_width", "board_width", "board_height", "board_roi_margin", "board_roi_depth",
                 "auto_roi_voxel_leaf", "annulus_voxel_leaf", "auto_roi_geometry_max_error"):
        positive(config["lidar"].get(name), "lidar." + name)
    if type(config["lidar"].get("use_auto_lidar_roi")) is not bool:
        raise ValueError("use_auto_lidar_roi 必须是布尔值")
    for axis in "xyz":
        lo, hi = (config["lidar"].get(axis + suffix) for suffix in ("_min", "_max"))
        if any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) for v in (lo, hi)) or lo >= hi:
            raise ValueError("B 手动 ROI 范围无效")
    return config


def selected_b_scenes(store, data, inputs):
    ids = data["scene_job_ids"]
    if not isinstance(ids, list) or not 3 <= len(ids) <= 200 or len(set(ids)) != len(ids):
        raise ValueError("B 联合求解请选择 3–200 个不同停位")
    combined, recordings, dependencies = None, set(), []
    for ident in ids:
        job = store.get(ident)
        result = job["result"] or {}
        if job["kind"] != "extract_b" or job["status"] != "succeeded" or not result.get("extraction_complete") or job["sn"] != data["sn"]:
            raise ValueError("B 只能合并同一 SN 的成功停位提取")
        source_sha = job["request"]["inputs"][0]["sha256"]
        if source_sha in recordings:
            raise ValueError("同一录包不能重复作为多个独立停位")
        recordings.add(source_sha)
        artifact = next(a for a in result["artifacts"] if a["path"] == "output/scene.json")
        path = store.directory(ident) / artifact["path"]
        if sha256(path) != artifact["sha256"]:
            raise ValueError("B 停位产物已改变")
        manifest = read_json(path, opencv=True)
        for scene in manifest["scenes"]:
            image_entries = [(o, "source_image") for o in scene["observations"]] + [(o, "image") for o in scene.get("camera_images", [])]
            for observation, image_key in image_entries:
                if image_key not in observation:
                    continue
                image = source_file(observation[image_key], path.parent)
                try:
                    relative = str(image.relative_to(store.directory(ident)))
                except ValueError:
                    raise ValueError("B 停位原图不在本次提取归档内")
                image_artifact = next((a for a in result["artifacts"] if a["path"] == relative), None)
                if not image_artifact or sha256(image) != image_artifact["sha256"]:
                    raise ValueError("B 停位原图产物已改变")
                observation[image_key + "_sha256"] = image_artifact["sha256"]
        if job["request"]["a_dependency"]["job_id"] != data.get("a_job_id"):
            raise ValueError("B 停位必须使用本次选定的同一冻结 A")
        if combined is None:
            combined = {**manifest, "scenes": []}
        for key in ("board", "solver", "thresholds", "max_incidence_deg"):
            if manifest.get(key) != combined.get(key):
                raise ValueError("B 停位的板尺寸、求解配置或门限不一致")
        combined["scenes"].extend(manifest["scenes"])
        dependencies.append({"job_id": ident, "sha256": artifact["sha256"], "recording_sha256": source_sha})
    if data.get("b_camera_workflow"):
        from .b_positions import coverage
        coverage([{"b_target": store.get(ident)["request"].get("b_target", {}),
                   "camera_indices": (store.get(ident)["result"] or {}).get("camera_indices")}
                  for ident in ids])
    path = inputs / "selected-scenes.json"
    write_json(path, combined)
    return path, dependencies


def create_job(store, config, data, defer_preparation=False, *, ident=None):
    if not isinstance(data, dict) or data.get("kind") not in KINDS:
        raise ValueError("不支持的采集／求解作业")
    if not isinstance(data.get("sn"), str):
        raise ValueError("sn 必须是字符串；不做命名格式检查")
    kind = data["kind"]
    profile = product(data.get("model", "4VL"))
    model = profile["model"]
    if model != "4VL" and kind in ("capture_b", "extract_b", "solve_b"):
        raise ValueError("4V Lite 不支持工位 B 雷达标定")
    if kind in ("capture_vins", "export_vins", "solve_vins"):
        from .vins import create_job as create_vins
        return create_vins(store, config, data, defer_preparation, ident=ident)
    tool = tool_snapshot(config, kind)
    ident = ident or str(uuid4())
    directory = store.directory(ident)
    directory.mkdir()
    inputs = directory / "inputs"
    inputs.mkdir()
    request = {"schema_version": 1, "id": ident, "kind": kind, "sn": data["sn"], "model": model,
               "tool": tool, "inputs": [], "timeout_seconds": config.get("timeout_seconds", 7200)}
    try:
        positive(request["timeout_seconds"], "timeout_seconds")
        if kind == "preview_mcap":
            request["inputs"].append(snapshot(source_file(data.get("input_path")), inputs / "capture.mcap"))
            request["parameters"] = {"source": "recording", "views": "first_raw_image_per_role"}
        elif kind in ("capture_a", "capture_b"):
            if model == "4V Lite":
                endpoint = connection(data)
                host, port = endpoint.get("host", ""), endpoint.get("port", 18088)
            else:
                host = data.get("host")
                if not isinstance(host, str) or not host or len(host) > 253:
                    raise ValueError("请填写设备地址")
                port = positive(data.get("port", 18088), "port", integer=True)
            duration = positive(data.get("duration_sec", 0), "duration_sec", integer=True, allow_zero=True)
            if port > 65535 or duration > 3600:
                raise ValueError("设备端口或采集时长超出范围")
            if not isinstance(data.get("start_in_preview", False), bool):
                raise ValueError("start_in_preview 必须是布尔值")
            allow_gaps = data.get("allow_stream_gaps", True)
            if not isinstance(allow_gaps, bool):
                raise ValueError("allow_stream_gaps 必须是布尔值")
            request["parameters"] = {"host": host, "port": port, "duration_sec": duration, "start_in_preview": data.get("start_in_preview", False),
                                     "stream": "raw", "policy": "BestEffort" if allow_gaps else "FailOnLoss",
                                     "allow_stream_gaps": allow_gaps, "with_lidar": kind == "capture_b"}
            if kind == "capture_b" and ("camera_index" in data or "angle_index" in data):
                from .b_positions import target
                request["b_target"] = target(data)
            if model != "4VL":
                request["parameters"]["connection"] = endpoint
            if kind == "capture_a":
                # Board and pairing rule are fixed per attempt; changing them needs a new attempt (A-12).
                board, skew = board_config(data)
                request["parameters"].update(board=board, max_skew_ns=skew, guidance=True)
                request["guidance_rules"] = config.get("guidance_rules", GUIDANCE_RULES)
                mode=data.get('storage_mode','calibration_samples')
                if mode not in ('calibration_samples','full_recording'):
                    raise ValueError('不支持的相机采集保存模式')
                request['parameters']['storage_mode']=mode
                if mode=='calibration_samples':
                    max_groups = positive(data.get("sample_max_groups", CAPTURE_A_MAX_GROUPS),
                                          "sample_max_groups", integer=True, allow_zero=True)
                    max_bytes = positive(data.get("sample_max_bytes", CAPTURE_A_MAX_BYTES),
                                         "sample_max_bytes", integer=True, allow_zero=True)
                    rate_hz = positive(data.get("sample_rate_hz", CAPTURE_A_SAMPLE_RATE_HZ),
                                       "sample_rate_hz", integer=True)
                    if max_groups > MAX_SAMPLE_GROUPS or max_bytes > MAX_SAMPLE_BYTES or rate_hz > MAX_SAMPLE_RATE_HZ:
                        raise ValueError("采样上限或采样频率超出范围")
                    request['parameters'].update(
                        sample_max_groups=max_groups,
                        sample_max_bytes=max_bytes,
                        sample_rate_hz=rate_hz,
                        sample_min_free_bytes=1024*1024*1024,
                        duration_sec=duration or 600,
                    )
                if data.get("supplement_of"):
                    parent = store.get(data["supplement_of"])
                    if parent["kind"] != "capture_a" or parent["status"] != "succeeded" or not (parent["result"] or {}).get("capture_complete") or not same_device(parent, data["sn"], model):
                        raise ValueError("补采必须关联同一 SN、已完整保存的 A 采集")
                    previous = parent["request"]["parameters"]
                    if previous.get("board") != board or previous.get("max_skew_ns") != skew:
                        raise ValueError("补采棋盘配置必须与原采集一致")
                    parents = parent["request"].get("supplement_dependency", {}).get("parents", []) + [parent["id"]]
                    if len(parents) > 20:
                        raise ValueError("单次标定最多关联 20 次补采")
                    request["supplement_dependency"] = {"parents": parents}
                    request["guidance_rules"] = parent["request"]["guidance_rules"]
                    request["guidance_seeds"] = []
                    for i, pid in enumerate(parents):
                        seed = store.directory(pid)
                        records = seed / "guidance/detections.jsonl"
                        index = seed / "output/image-index.json"
                        if records.is_file() and index.is_file():
                            items = [snapshot(records, inputs / f"seed-{i}-detections.jsonl"),
                                     snapshot(index, inputs / f"seed-{i}-index.json")]
                            request["inputs"].extend(items)
                            request["guidance_seeds"].append({"job_id": pid, "records": items[0]["path"], "index": items[1]["path"]})
        elif kind == "replay_a":
            board, skew = board_config(data)
            interval = positive(data.get("interval_ms", 500), "interval_ms", integer=True)
            if interval > 60000:
                raise ValueError("回放间隔超出范围")
            request["inputs"].append(snapshot(source_file(data.get("input_path")), inputs / "capture.mcap"))
            request["parameters"] = {"board": board, "max_skew_ns": skew, "interval_ms": interval,
                                     "source": "recording", "guidance": True}
            request["guidance_rules"] = config.get("guidance_rules", GUIDANCE_RULES)
        elif kind == "solve_a":
            if data.get("clock") not in ("sensor", "monotonic", "realtime"):
                raise ValueError("必须显式确认四路图像共用的 clock，不自动推断")
            board, skew = board_config(data)
            params = {**board, "max_skew_ns": skew,
                      "max_images": positive(data.get("max_images"), "max_images", integer=True)}
            if params["max_images"] > 2000:
                raise ValueError("A 最多图像组超出 SDK 范围（≤2000）")
            params.update(clock=data["clock"], image_ids=profile["image_ids"], platform=profile["platform"])
            request["parameters"] = params
            rule = config.get("rules", {}).get("station_a", DEFAULT_A_RULE)
            positive(rule.get("max_camera_error_px"), "rules.station_a.max_camera_error_px")
            if model == "4V Lite":
                rule = {**rule, "id": "A-LITE-RPE", "version": "1", "source": "沿用现有 A 门限；Lite 试跑规则，量产精度待实测确认"}
            request["rules"] = {**rule, "scope": "工位 A 相机质量：逐路平均重投影误差及 TSCM 共视下限；不含 B、导出及安装核验"}
            capture_id = data.get("capture_job_id")
            if capture_id:
                capture = store.get(capture_id)
                if capture["kind"] != "capture_a" or capture["status"] != "succeeded" or not (capture["result"] or {}).get("capture_complete") or not same_device(capture, data["sn"], model):
                    raise ValueError("请选择同一 SN 且保存完整的 A 采集")
                used = capture["request"]["parameters"]
                if used.get("board") != board or used.get("max_skew_ns") != skew:
                    raise ValueError("求解的棋盘配置或配对容差与本次采集时不一致；请按采集配置求解，或新建采集")
                capture_ids = capture["request"].get("supplement_dependency", {}).get("parents", []) + [capture_id]
                sources, dependencies, recordings, caches = [], [], [], []
                for i, cid in enumerate(capture_ids):
                    item = store.get(cid)
                    if item["kind"] != "capture_a" or item["status"] != "succeeded" or not (item["result"] or {}).get("capture_complete") or not same_device(item, data["sn"], model):
                        raise ValueError("补采链中存在未完整保存或不同 SN 的采集")
                    cp = item["request"]["parameters"]
                    if cp.get("board") != board or cp.get("max_skew_ns") != skew:
                        raise ValueError("补采链中的棋盘配置不一致")
                    root = store.directory(cid)
                    path = root / "output/capture.mcap"
                    expected = next(a["sha256"] for a in item["result"]["artifacts"] if a["path"] == "output/capture.mcap")
                    recordings.append((path, inputs / ("capture.mcap" if i == 0 else f"capture-{i}.mcap"), expected))
                    caches.append(cached_images(store, item, expected))
                    dependencies.append({"job_id": cid, "sha256": expected})
                    index = root / "output/image-index.json"
                    if index.is_file() and (root / "guidance/detections.jsonl").is_file():
                        sources.append({"records": load_guidance(root / "guidance"), "index": read_json(index)})
                request["capture_dependency"] = {"job_id": capture_id, "sha256": dependencies[-1]["sha256"], "sources": dependencies}
                if len(sources) == len(capture_ids) and data.get("select_samples", True):
                    groups = select_groups(sources, board, skew, data["clock"], capture["request"]["guidance_rules"], params["max_images"], model=model)
                    if not groups:
                        raise ValueError("没有完整检出且已归档的有效图组，请按引导补采")
                    selected = inputs / "selected-groups.json"
                    write_json(selected, {"schema_version": "hscalib-selected-groups-v1", "groups": groups, "sources": dependencies})
                    request["inputs"].append({"path": str(selected), "sha256": sha256(selected), "bytes": selected.stat().st_size})
                    request["sample_selection"] = {"policy": "detected_unique_v1", "groups": len(groups), "manifest": str(selected)}
                    # All four views are required even where only one detects the board.
                    use_cache = all(cache is not None for cache in caches) and all(
                        (role,g['views'][role]['timestamp_ns']) in caches[g['source_index']]
                        for g in groups for role in ('front','right','rear','left'))
                    if use_cache:
                        request['cached_dataset'] = True
                        for group in groups:
                            for role in ('front','right','rear','left'):
                                image=caches[group['source_index']][(role,group['views'][role]['timestamp_ns'])]
                                target=directory/'dataset/frames'/role/(group['key']+'.jpg')
                                request['inputs'].append(input_snapshot(request,Path(image['source_path']),target,image['sha256'],defer_preparation))
                elif len(capture_ids) > 1:
                    raise ValueError("补采联合求解需要每个录包的检测记录和完整帧索引")
                if not request.get('cached_dataset'):
                    raw_inputs=[input_snapshot(request,*recording,defer_preparation) for recording in recordings]
                    request['inputs']=raw_inputs+request['inputs']
                if defer_preparation:
                    key={'capture_ids':capture_ids,'sn':data['sn'],'parameters':params,'rules':rule,
                         'tool':tool,'selection':request.get('sample_selection',{}).get('groups'),
                         'select_samples':data.get('select_samples',True)}
                    request['submission_key']=hashlib.sha256(json.dumps(key,sort_keys=True).encode()).hexdigest()
            else:
                request['inputs'].append(snapshot(source_file(data.get('input_path')), inputs/'capture.mcap'))
        elif kind == "export_a":
            if model != "4V Lite":
                raise ValueError("此导出入口仅用于 4V Lite 相机标定")
            camera, dependency = fixed_a(store, data["sn"], data.get("a_job_id", ""), model)
            parent = store.get(dependency["job_id"])
            if parent["result"].get("quality_status") != "passed":
                raise ValueError("A 质量未通过，不能导出")
            request["a_dependency"] = dependency
            request["parameters"] = {"platform": profile["platform"], "image_ids": profile["image_ids"]}
            for name in ("camera_config.yaml", "tscm_report.json", "fisheye_result.json", "mcap_input.json"):
                item = next(a for a in parent["result"]["artifacts"] if a["path"] == "output/" + name)
                request["inputs"].append(snapshot(camera.parent / name, inputs / name, item["sha256"]))
            provenance = inputs / "calibration-source.json"
            write_json(provenance, {"request": parent["request"], "metrics": parent["result"]["metrics"]})
            request["inputs"].append({"path": str(provenance), "sha256": sha256(provenance), "bytes": provenance.stat().st_size})
        elif kind == "extract_b":
            if "camera_index" in data or "angle_index" in data:
                from .b_positions import target
                request["b_target"] = target(data)
            if data.get("static_position_confirmed") is not True:
                raise ValueError("请确认整段 B 录包内设备和标定板均保持静止；每段仅一个物理停位")
            if data.get("board_dimensions_confirmed") is not True:
                raise ValueError("请核对 B 配置中的实测板尺寸后确认")
            expected = None
            if data.get("capture_job_id"):
                capture = store.get(data["capture_job_id"])
                if capture["kind"] != "capture_b" or capture["status"] != "succeeded" or not (capture["result"] or {}).get("capture_complete") or not same_device(capture, data["sn"], model):
                    raise ValueError("请选择同一 SN 且完整保存的 B 采集")
                recording = store.directory(capture["id"]) / "output/capture.mcap"
                expected = next(a["sha256"] for a in capture["result"]["artifacts"] if a["path"] == "output/capture.mcap")
                request["capture_dependency"] = {"job_id": capture["id"], "sha256": expected}
            else:
                recording = source_file(data.get("input_path"))
            if data.get("capture_job_id") and capture["request"].get("b_target"):
                if capture["request"]["b_target"] != request.get("b_target"):
                    raise ValueError("提取相机和角度编号必须与本轮录制一致")
            request["inputs"].append(snapshot(recording, inputs / "capture.mcap", expected))
            if not data.get("a_job_id"):
                raise ValueError("B 停位提取需要本台设备已冻结的 A")
            camera, request["a_dependency"] = fixed_a(store, data["sn"], data["a_job_id"])
            request["inputs"].append(snapshot(camera, inputs / "camera_config.yaml", request["a_dependency"]["sha256"]))
            config_path = source_file(data.get("extraction_config_path"))
            request["inputs"].append(snapshot(config_path, inputs / "extraction.json"))
            validate_b_config(read_json(inputs / "extraction.json"))
            skew = positive(data.get("max_skew_ns", 0), "max_skew_ns", integer=True, allow_zero=True)
            points = positive(data.get("max_points", 10000000), "max_points", integer=True)
            if skew > 10**9 or points > 50000000:
                raise ValueError("B 配对容差或点数预算超出范围")
            request["parameters"] = {"max_skew_ns": skew, "max_points": points,
                "static_position_confirmed": True, "board_dimensions_confirmed": True}
        else:
            if data.get("scene_job_ids") is not None:
                manifest_path, request["scene_dependencies"] = selected_b_scenes(store, data, inputs)
            else:
                manifest_path = source_file(data.get("input_path"))
            request["inputs"].append(snapshot(manifest_path, inputs / "source-manifest.json"))
            manifest = read_json(inputs / "source-manifest.json", opencv=True)
            if not isinstance(manifest, dict) or not isinstance(manifest.get("scenes"), list) or not manifest["scenes"]:
                raise ValueError("B 需要包含 scenes 的已提取场景 JSON")
            a_id = data.get("a_job_id")
            if a_id:
                a = store.get(a_id)
                if a["kind"] != "solve_a" or a["status"] != "succeeded" or not a["result"] or a["result"]["solver_status"] != "succeeded":
                    raise ValueError("所选 A 尚未成功求解")
                if a["sn"] != data["sn"]:
                    raise ValueError("所选 A 与本次设备型号或 SN 原文不一致")
                frozen = store.frozen_a(data["sn"])
                if not frozen or frozen["job_id"] != a_id:
                    raise ValueError("只能使用本台设备当前冻结的 A 结果")
                camera = store.directory(a_id) / "output" / "camera_config.yaml"
                artifact = next(x for x in a["result"]["artifacts"] if x["path"] == "output/camera_config.yaml")
                if sha256(camera) != artifact["sha256"]:
                    raise ValueError("A 产物已改变")
                request["a_dependency"] = {"job_id": a_id, "sha256": artifact["sha256"],
                                           "quality_status": a["result"]["quality_status"]}
            else:
                camera = source_file(manifest.get("camera_config_path"), manifest_path.parent)
                request["a_dependency"] = {"job_id": None, "source": "external_camera_config",
                                           "quality_status": "not_evaluated"}
            request["inputs"].append(snapshot(camera, inputs / "camera_config.yaml"))
            manifest["camera_config_path"] = str(inputs / "camera_config.yaml")
            request["a_dependency"]["sha256"] = request["inputs"][-1]["sha256"]
            for si, scene in enumerate(manifest["scenes"]):
                if not isinstance(scene, dict) or not isinstance(scene.get("observations"), list):
                    raise ValueError("scene 必须包含 observations 数组")
                for ci, image_info in enumerate(scene.get("camera_images", [])):
                    image = source_file(image_info.get("image"), manifest_path.parent)
                    target = inputs / f"scene-{si}-camera-{ci}{image.suffix}"
                    request["inputs"].append(snapshot(image, target, image_info.get("image_sha256")))
                    image_info["image"] = str(target)
                for oi, observation in enumerate(scene.get("observations", [])):
                    if not isinstance(observation, dict):
                        raise ValueError("observation 必须是对象")
                    for image_key in ("image", "source_image"):
                        if image_key not in observation:
                            continue
                        image = source_file(observation[image_key], manifest_path.parent)
                        target = inputs / f"scene-{si}-obs-{oi}-{image_key}{image.suffix}"
                        request["inputs"].append(snapshot(image, target, observation.get("source_image_sha256") if image_key == "source_image" else None))
                        observation[image_key] = str(target)
            write_json(inputs / "manifest.json", manifest)
            request["inputs"].append({"path": str(inputs / "manifest.json"), "sha256": sha256(inputs / "manifest.json")})
            request["parameters"] = {"scene_count": len(manifest["scenes"]), "frontend": "pre_extracted_scene_json"}
        write_json(directory / "job-input.json", request)
        submitted = store.enqueue(ident, request)
        if submitted and submitted != ident:
            shutil.rmtree(directory)
        return store.get(submitted or ident)
    except Exception:
        shutil.rmtree(directory)
        raise


def freeze_a(store, ident):
    """A-06: only a passed A whose camera file still matches its recorded SHA becomes B's input."""
    job = store.get(ident)
    result = job["result"] or {}
    if job["kind"] != "solve_a" or job["status"] != "succeeded" or result.get("solver_status") != "succeeded":
        raise ValueError("只能冻结成功求解的 A 结果")
    if result.get("quality_status") != "passed":
        raise ValueError("A 质量未通过，不能作为 B 的输入")
    artifact = next((a for a in result.get("artifacts", []) if a["path"] == "output/camera_config.yaml"), None)
    if artifact is None:
        raise ValueError("A 结果缺少 camera_config.yaml")
    if sha256(store.directory(ident) / artifact["path"]) != artifact["sha256"]:
        raise ValueError("A 相机文件已改变，拒绝冻结")
    return store.freeze_a(ident, artifact["sha256"])


def command_for(request, directory):
    command = request["tool"]["command"].copy()
    if request["tool"].get("backend") in ("sdk_library", "vins"):
        command += ["--job-input", str(directory / "job-input.json")]
    else:
        command += ["--input", str(directory / "inputs/manifest.json"), "--output", str(directory / "output"),
                    "--serial", request["id"]]
    return command
