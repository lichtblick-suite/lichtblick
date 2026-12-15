import math
from pathlib import Path

from .guidance import PAIRS, evaluate, load, summary, seeded_records
from .store import read_json, sha256, write_json
from .products import product


def require(condition, message):
    if not condition:
        raise ValueError(message)


def number(value):
    require(not isinstance(value, bool) and isinstance(value, (int, float)) and math.isfinite(value), "报告指标不是有限数")
    return value


def transform(value):
    if isinstance(value, dict):
        require(value.get("rows") == 4 and value.get("cols") == 4, "变换矩阵尺寸无效")
        value = [value["data"][i:i + 4] for i in range(0, 16, 4)]
    require(isinstance(value, list) and len(value) == 4 and all(len(row) == 4 for row in value), "缺少 4×4 外参")
    for row in value:
        for v in row:
            number(v)
    require(all(abs(v - expected) < 1e-6 for v, expected in zip(value[3], [0, 0, 0, 1])), "外参末行无效")
    for i in range(3):
        for j in range(3):
            require(abs(sum(value[k][i] * value[k][j] for k in range(3)) - (1 if i == j else 0)) < 1e-4,
                    "外参旋转不正交")
    a, b, c = value[:3]
    determinant = a[0]*(b[1]*c[2]-b[2]*c[1])-a[1]*(b[0]*c[2]-b[2]*c[0])+a[2]*(b[0]*c[1]-b[1]*c[0])
    require(abs(determinant - 1) < 1e-4, "外参旋转行列式无效")
    return value


def point(matrix, p):
    return [sum(matrix[i][j] * p[j] for j in range(3)) + matrix[i][3] for i in range(3)]


def inverse(matrix):
    rotation = [[matrix[j][i] for j in range(3)] for i in range(3)]
    return [rotation[i] + [-sum(rotation[i][j]*matrix[j][3] for j in range(3))] for i in range(3)] + [[0, 0, 0, 1]]


def multiply(a, b):
    return [[sum(a[i][k]*b[k][j] for k in range(4)) for j in range(4)] for i in range(4)]


def last_error(directory):
    # Prefer the domain error from the task instead of the subprocess command wrapper.
    try:
        lines = (directory / "solver.log").read_text(encoding="utf-8", errors="replace").strip().splitlines()
    except OSError:
        return ""
    for raw in reversed(lines):
        line = raw.strip()
        if not line or line == "Traceback (most recent call last):":
            continue
        if line.startswith(("Command '", "File \"", "  File \"")):
            continue
        for prefix in ("RuntimeError: ", "ValueError: ", "Exception: ", "Error: "):
            if line.startswith(prefix):
                line = line[len(prefix):]
                break
        return line[:600]
    return ""


def capture_failure_message(directory, exit_code):
    """Translate capture transport failures into an operator action."""
    detail = last_error(directory)
    if "FrameSync freshness timeout" in detail:
        return (
            "相机同步数据连续 10 秒没有新画面，本次录制未完整保存。"
            "请重新插拔相机 USB 数据线，再点“重新标定”。"
        )
    if "FrameSync recording failed" in detail:
        return (
            "相机同步数据录制异常中断，本次文件未完整保存。"
            "请固定或重新插拔相机 USB 数据线，再点“重新标定”。"
        )
    if "RECORDING_INCOMPLETE" in detail:
        return (
            "相机录制发生丢帧，本次文件未完整保存。"
            "请固定 USB 数据线并重新连接相机，再点“重新标定”。"
        )
    if "MCAP chunk CRC mismatch" in detail:
        diagnosis_path = directory / "output/mcap-crc-diagnosis.json"
        if diagnosis_path.is_file():
            try:
                diagnosis = read_json(diagnosis_path)
            except (OSError, ValueError):
                diagnosis = {}
            if diagnosis.get("status") == "checks_passed":
                return (
                    "录制文件回读校验失败（磁盘复检 CRC 通过，疑似工控机内存或缓存瞬时读错），本次文件未用于求解。"
                    "请重试“重新标定”，若重复出现请排查工控机内存稳定性。"
                )
        return (
            "录制文件校验失败，本次文件无法用于求解。"
            "请重新连接相机后点“重新标定”。"
        )
    return f"SDK 采集未完成，进程返回 {exit_code}：{detail or '请查看日志'}"


def artifacts(directory, skip=()):
    files = []
    for path in sorted((directory / "output").rglob("*")):
        if any(path.is_relative_to(directory / "output" / name) for name in skip):
            continue
        if path.is_file():
            require(path.resolve().is_relative_to(directory.resolve()) and not path.is_symlink(), "产物路径越界")
            files.append({"path": str(path.relative_to(directory)), "sha256": sha256(path), "bytes": path.stat().st_size})
    return files


def adapt_a(request, directory, exit_code):
    require(exit_code == 0, f"A 求解进程退出 {exit_code}，请查看日志")
    out = directory / "output"
    for name in ("camera_config.yaml", "tscm_physical.yaml", "tscm_report.json", "fisheye_result.json", "mcap_input.json"):
        require((out / name).is_file() and (out / name).stat().st_size > 0, f"A 输出不完整：{name}")
    require(sha256(out / "camera_config.yaml") == sha256(out / "tscm_physical.yaml"), "A 两份相机文件内容不一致")
    report = read_json(out / "tscm_report.json")
    source = read_json(out / "mcap_input.json")
    details = read_json(out / "fisheye_result.json")
    require(report.get("schema_version") == "tscm-report-v1", "不支持的 A 报告版本")
    expected_source = request['capture_dependency']['sources'][0]['sha256'] if request.get('cached_dataset') else request['inputs'][0]['sha256']
    require(source.get("source_sha256") == expected_source, "A 输入 SHA 不匹配")
    require(source.get("image_timestamp_domain") == request["parameters"]["clock"], "A 时间域不匹配")
    if request.get("sample_selection"):
        require(source.get("selection_sha256") == sha256(request["sample_selection"]["manifest"]), "A 筛选图集 SHA 不匹配")
        require(source.get("sources") == request["capture_dependency"]["sources"], "A 补采来源不匹配")
        require(source.get("selected_groups") == request["sample_selection"]["groups"] == report.get("image_sets"), "A 筛选图组数量不匹配")
    cameras = report.get("camera_mean_reprojection_error_px", {})
    require(set(cameras) == {"front", "right", "rear", "left"}, "A 报告缺少逐相机误差")
    params = request["parameters"]
    if request.get("model") == "4V Lite":
        p = product(request["model"])
        require(details.get("camera_platform") == p["platform"], "A 输出平台与 Lite 不一致")
        require([str(v) for v in details.get("camera_ids", [])] == p["image_ids"], "A 输出相机编号与 Lite 不一致")
        require(details.get("reference_frame") == "front_optical", "A 输出参考系无效")
        require(details.get("files", {}).get("camera_config.yaml", {}).get("sha256") == sha256(out / "camera_config.yaml"), "A 相机参数 SHA 不匹配")
    target = report.get("target", {})
    require(target.get("columns") == params["columns"] and target.get("rows") == params["rows"]
            and abs(number(target.get("square_size_mm")) - params["square_mm"]) <= 1e-5 * params["square_mm"],
            "A 报告的棋盘配置与本次输入不一致")
    rule = request["rules"]
    threshold = rule["max_camera_error_px"]
    metrics = []
    for role in ("front", "right", "rear", "left"):
        value = number(cameras[role])
        require(value >= 0, "A 重投影误差为负")
        metrics.append({"name": f"{role}/mean_reprojection_error_px", "value": value, "unit": "px",
                        "threshold": threshold, "comparison": "<=", "value_valid": True, "kind": "gate",
                        "rule": f"{rule['id']} v{rule['version']}", "passed": value <= threshold})
    detections = report.get("detections", {})
    common = report.get("common_observations", {})
    for role in ("front", "right", "rear", "left"):
        value = number(detections.get(role))
        metrics.append({"name": f"{role}/detections", "value": value, "threshold": 3, "comparison": ">=",
                        "value_valid": True, "kind": "gate", "rule": "TSCM 求解下限", "passed": value >= 3})
    for a, b in PAIRS:
        value = number(common.get(f"{a}-{b}"))
        metrics.append({"name": f"{a}-{b}/common_observations", "value": value, "threshold": 1, "comparison": ">=",
                        "value_valid": True, "kind": "gate", "rule": "TSCM 相邻共视下限", "passed": value >= 1})
    quality = "passed" if all(m["passed"] for m in metrics if m["kind"] == "gate") else "failed"
    return {"solver_status": "succeeded", "quality_status": quality, "quality_scope": rule["scope"],
            "metrics": metrics, "report": report, "input_report": source, "details": details,
            "capture_dependency": request.get("capture_dependency")}


def guidance_result(request, directory, index):
    params = request["parameters"]
    state = evaluate(seeded_records(request) + load(directory / "guidance"), params["board"], params["max_skew_ns"],
                     request["guidance_rules"], index, "recording" if request["kind"] == "replay_a" else "live",
                     model=request.get("model", "4VL"))
    snapshot = summary(state)
    write_json(directory / "output/guidance-summary.json", snapshot)
    return snapshot


def adapt_b(request, directory, exit_code):
    reports = list((directory / "output").glob("*/report.json"))
    require(len(reports) == 1, "B 必须恰好产生一份联合求解报告")
    report = read_json(reports[0], opencv=True)
    require(report.get("schema_version") == 1 and report.get("stage") == "joint_calibration", "不是受支持的 B 联合报告")
    require(report.get("exit_code") == exit_code, "B 报告与进程退出码不一致")
    require(report.get("camera_config_path") == str(directory / "inputs/camera_config.yaml"), "B 固定 A 的路径不匹配")
    if exit_code not in (0, 6):
        return {"solver_status": "failed", "quality_status": "not_evaluated", "report": report,
                "metrics": report.get("metrics", []), "failure_reason": report.get("failure_reason", "B 求解失败")}
    matrix = transform(report.get("T_cam0_lidar"))
    metrics = report.get("metrics", [])
    require(bool(metrics), "B 缺少质量指标")
    for metric in metrics:
        number(metric["value"])
        number(metric["threshold"])
        require(metric.get("passed") in (0, 1) and metric.get("value_valid") in (0, 1), "B 质量指标状态无效")
    passed = all(m["passed"] and m["value_valid"] for m in metrics)
    require(bool(report.get("passed")) == passed and passed == (exit_code == 0), "B 质量结论与退出码不一致")
    if passed:
        for index in range(4):
            path = reports[0].parent / f"cam{index}_livo2.yaml"
            require(path.is_file() and path.stat().st_size > 0, f"B 缺少 cam{index} 外参文件")
    manifest = read_json(directory / "inputs/manifest.json")
    frames = [{"name": "LiDAR", "matrix": matrix}]
    for camera in report.get("cameras", []):
        frames.append({"name": f"cam{camera['camera_index']}",
                       "matrix": multiply(matrix, inverse(transform(camera["T_cam_lidar"])))})
    budget = max(1, min(2000, 20000 // len(manifest["scenes"])))
    scenes = [{"name": scene["name"], "centers": [point(matrix, p) for p in scene["lidar_centers"]],
               "cloud": [point(matrix, p[:3]) for p in scene.get("cloud_preview", [])[::max(1, len(scene.get("cloud_preview", [])) // budget)][:budget]]}
              for scene in manifest["scenes"]]
    return {"solver_status": "succeeded", "quality_status": "passed" if passed else "failed",
            "quality_scope": "FAST 联合求解报告中的门限；不含独立验证及安装核验", "metrics": metrics,
            "report": report, "geometry": {"frame": "front_optical", "unit": "m", "frames": frames, "scenes": scenes},
            "failure_reason": report.get("failure_reason", ""), "a_dependency": request["a_dependency"]}


def collect(request, directory, exit_code):
    if request["kind"].endswith("_vins"):
        from .vins_collect import collect as collect_vins
        return collect_vins(request, directory, exit_code)
    if request["kind"] == "extract_b":
        require(exit_code == 0, f"B 停位提取退出 {exit_code}：{last_error(directory) or '请查看日志'}")
        manifest = read_json(directory / "output/scene.json", opencv=True)
        require(manifest.get("camera_config_path") == str(directory / "inputs/camera_config.yaml"), "B 提取固定 A 路径不匹配")
        scenes = manifest.get("scenes", [])
        require(len(scenes) == 1 and scenes[0].get("name") == request["id"], "B 停位身份不匹配")
        scene = scenes[0]
        require(len(scene.get("lidar_centers", [])) == 4 and bool(scene.get("observations")), "B 缺少四个雷达圆心或相机观测")
        for center in scene["lidar_centers"]:
            require(len(center) == 3, "B 圆心必须是三维米坐标")
            for value in center:
                number(value)
        indices = [o.get("camera_index") for o in scene["observations"]]
        require(all(type(i) is int and 0 <= i < 4 for i in indices) and len(set(indices)) == len(indices), "B 相机观测身份无效")
        selected = None
        if "b_target" in request:
            from .b_positions import target
            selected = target(request["b_target"])
            require(indices == [selected["camera_index"]] and manifest.get("b_target") == selected,
                    "B 提取必须仅包含指定相机及板角度")
        result = {"solver_status": "not_run", "quality_status": "not_evaluated", "extraction_complete": True,
                  "scene_count": 1, "camera_indices": indices, "a_dependency": request["a_dependency"],
                  "report": read_json(directory / "output/extraction-report.json"),
                  "quality_scope": "单静止停位特征已提取；尚未联合求解、独立验证或判定标定合格"}
        if selected is not None:
            result["b_target"] = selected
    elif request["kind"] == "export_a":
        require(exit_code == 0, "Lite 相机导出失败，请查看日志")
        manifest = read_json(directory / "output/camera-export.json")
        require(manifest.get("a_dependency") == request["a_dependency"] and manifest.get("device_sn") == request["sn"], "导出来源不一致")
        require(manifest.get("board_installable") is False, "相机导出不能冒充板端安装包")
        for item in manifest["files"]:
            path = directory / "output" / item["path"]
            require(path.resolve().is_relative_to((directory / "output").resolve()) and not path.is_symlink(), "导出路径越界")
            require(sha256(path) == item["sha256"], "导出文件 SHA 不一致")
        require((directory / "output/camera-export.zip").is_file(), "导出压缩包缺失")
        result = {"solver_status": "not_run", "quality_status": "not_evaluated", "export_complete": True,
                  "manifest": manifest, "quality_scope": "冻结相机参数导出；不是安装或产品精度验收"}
    elif request["kind"] == "preview_mcap":
        require(exit_code == 0, "SDK 录包原图读取失败，请查看日志")
        preview = read_json(directory / "preview/preview.json")
        require(preview.get("source") == "recording" and len(preview.get("frames", {})) == 4, "录包缺少四路原图")
        result = {"solver_status": "not_run", "quality_status": "not_evaluated", "preview_complete": True,
                  "quality_scope": "录包各路首个原图，仅用于查看，不宣称同一同步组或标定通过"}
    elif request["kind"] == "replay_a":
        require(exit_code == 0, "录包回放检测失败，请查看日志")
        (directory / "output").mkdir(exist_ok=True)
        result = {"solver_status": "not_run", "quality_status": "not_evaluated", "guidance_complete": True,
                  "guidance": guidance_result(request, directory, None),
                  "quality_scope": "已归档录包按间隔抽样的检测与覆盖，仅用于查看和排查；不是 TSCM 最终采用的样本"}
    elif request["kind"].startswith("capture_"):
        require(exit_code == 0, capture_failure_message(directory, exit_code))
        report = read_json(directory / "output/capture-report.json")
        if report.get("recording_started") is False:
            return {"solver_status": "not_run", "quality_status": "not_evaluated", "preview_complete": True,
                    "capture_complete": False, "report": report, "artifacts": artifacts(directory),
                    "quality_scope": "预览会话已结束；本次未开始录制"}
        inspection = read_json(directory / "output/capture-report.json.inspection.json")
        require(report.get("complete") is True and inspection.get("complete") is True, "采集文件未完整保存或回读失败")
        require(report.get("device_sn") == request["sn"], "设备 SN 与任务不一致")
        require(report.get("image_messages", 0) > 0, "未采集到图像")
        if request.get("model") == "4V Lite":
            require(report.get("device_model") == "orbvi-4v-lite", "采集设备型号不是 4V Lite")
            require(report.get("frame_sync_verified") is True, "Lite 原图缺少完整 FrameSync 对应证据")
        if request["kind"] == "capture_b":
            require(
                any(
                    ("PointCloud2" in t.get("schema", "") or "CustomMsg" in t.get("schema", ""))
                    and t.get("messages", 0) > 0
                    for t in inspection["topics"].values()
                ),
                "B 未采集到点云",
            )
        quality_scope = (
            "已达到安全采样上限并自动停录，文件已完整落盘并经 SDK 回读；标定质量仍需后续求解检查"
            if report.get("stop_reason") == "sampling_quota"
            else "文件已完整落盘并经 SDK 回读；源端连续性与标定质量仍需后续检查"
        )
        result = {"solver_status": "not_run", "quality_status": "not_evaluated", "capture_complete": True,
                  "report": report, "inspection": inspection, "capture_integrity": "UNKNOWN",
                  "quality_scope": quality_scope}
        if request["parameters"].get("guidance"):
            index_path = directory / "output/image-index.json"
            index = read_json(index_path) if index_path.exists() else None
            result["guidance"] = guidance_result(request, directory, index)
            if index is None:
                result["guidance_note"] = "录制文件帧索引未生成，在线候选保持待核对"
            selection = directory / "output/selected-samples.json"
            if selection.exists():
                result["sample_selection"] = {k: v for k, v in read_json(selection).items() if k != "groups"}
    else:
        result = (adapt_a if request["kind"] == "solve_a" else adapt_b)(request, directory, exit_code)
    files = artifacts(directory)
    if request['kind']=='capture_a' and result.get('capture_complete') and request['parameters'].get('guidance'):
        from .samples import seal_capture_dataset
        seal_capture_dataset(directory, request, files)
        selection = directory/'output/selected-samples.json'
        if selection.exists():
            result['sample_selection']={k:v for k,v in read_json(selection).items() if k!='groups'}
    result.update(exit_code=exit_code, artifacts=files, installation_status="not_run",
                  production_release="not_evaluated")
    visual = directory / "output/visualization/visualization.json"
    if request["kind"] in ("extract_b", "solve_b") and visual.is_file():
        result["visualization"] = read_json(visual, opencv=True)
        if result["visualization"].get("geometry"):
            result["geometry"] = result["visualization"]["geometry"]
    return result
