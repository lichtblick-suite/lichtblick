"""Station A capture guidance: coverage and co-visibility from real board detections.

Input is the detector log written by the native branch (guidance/detections.jsonl).
Every statistic is derived from those records; nothing is estimated in the browser.
"""
import math
import re
from functools import lru_cache
from pathlib import Path

from .store import parse_json

ROLES = ("front", "right", "rear", "left")
NAMES = {"front": "前视", "right": "右视", "rear": "后视", "left": "左视"}
PAIRS = (("front", "right"), ("right", "rear"), ("rear", "left"), ("left", "front"))
ZONES = ("左上", "上", "右上", "左", "中", "右", "左下", "下", "右下")
FILENAME = re.compile(r"[0-9]+-(front|right|rear|left)\.jpg\Z")
REJECT_REASONS = {"no_board": "未发现标定板", "wrong_size": "只检出部分角点或尺寸不符",
                  "multiple_boards": "检出多块板", "decode_failed": "图像解码失败",
                  "duplicate": "与已采样本的位置、尺度和形状重复", "not_recording": "预览中，未录制",
                  "not_archived": "录制文件中找不到该帧", "skew_exceeded": "四路相机时间戳偏差超过容差，未被采样归档"}

# Trial configuration. Bin edges and the pair target are starting points to be
# confirmed on site; no coverage completion rule is defined, so overall
# collection status stays not_evaluated. Final calibration quality is separate.
DEFAULT_RULES = {
    "id": "A-GUIDE", "version": "0.1-trial",
    "detector": "SDK 锁定的 TSCM findCorner(sigma=4)：恰好一块板且内角点等于配置的列×行才算完整检出",
    "grid": [8, 8],
    "zone_min_corners": 8,
    "duplicate": {"center_fraction": 0.04, "scale_ratio": 0.12},
    "scale_bins": {"edges": [0.18, 0.32], "labels": ["远（板小）", "中", "近（板大）"]},
    "tilt_ratio": 0.85,
    "pair_target": 20,
    "pair_target_source": "历史方案建议每个相邻对 ≥20 组共视，作为试跑起点",
    "completion": None,
}


def load(directory, cache={}):
    """Read complete JSONL records; a trailing partial line is still being written."""
    path = Path(directory) / "detections.jsonl"
    if not path.exists():
        return []
    stat = path.stat()
    key = str(path)
    cached = cache.get(key)
    if cached and cached[0] == (stat.st_size, stat.st_mtime_ns):
        return cached[1]
    records = []
    with path.open("rb") as stream:
        data = stream.read()
    for line in data.split(b"\n")[:-1]:
        if line.strip():
            records.append(parse_json(line.decode("utf-8")))
    cache[key] = ((stat.st_size, stat.st_mtime_ns), records)
    return records


def features(view):
    """Image-space proxies of one complete detection; not a 3D pose."""
    corners, width, height = view["corners"], view["width"], view["height"]
    columns, rows = view["columns"], view["rows"]
    diagonal = math.hypot(width, height)
    a, b = corners[0], corners[columns - 1]
    c, d = corners[(rows - 1) * columns], corners[-1]
    length = lambda p, q: math.hypot(p[0] - q[0], p[1] - q[1])
    top, bottom, left, right = length(a, b), length(c, d), length(a, c), length(b, d)
    cx = sum(p[0] for p in corners) / len(corners)
    cy = sum(p[1] for p in corners) / len(corners)
    return {"center": [cx / width, cy / height], "scale": (length(a, d) + length(b, c)) / 2 / diagonal,
            "tilt_vertical": min(top, bottom) / max(top, bottom, 1e-9),
            "tilt_horizontal": min(left, right) / max(left, right, 1e-9),
            "rotation_deg": math.degrees(math.atan2(b[1] - a[1], b[0] - a[0])) % 360}


def tilt_kind(f, rules):
    vertical = f["tilt_vertical"] < rules["tilt_ratio"]
    horizontal = f["tilt_horizontal"] < rules["tilt_ratio"]
    return "both" if vertical and horizontal else "vertical" if vertical else "horizontal" if horizontal else "flat"


def duplicate(f, previous, rules):
    limit = rules["duplicate"]
    for other in previous:
        if (math.hypot(f["center"][0] - other["center"][0], f["center"][1] - other["center"][1]) < limit["center_fraction"]
                and abs(f["scale"] / other["scale"] - 1) < limit["scale_ratio"]
                and f["tilt"] == other["tilt"]):
            return True
    return False


def scale_bin(scale, rules):
    return sum(scale >= edge for edge in rules["scale_bins"]["edges"])


def evaluate(records, board, max_skew_ns, rules=None, index=None, source="live", model="4VL"):
    """Coverage state of one capture attempt.

    board: {"columns", "rows"}; index: per-role recorded timestamps from the archive,
    or None when the recording has not been checked yet.
    """
    rules = rules or DEFAULT_RULES
    columns, rows = board["columns"], board["rows"]
    gx, gy = rules["grid"]
    archived = {role: {int(t) for t in index["roles"][role]["timestamps_ns"]} for role in ROLES} if index else None
    cameras = {role: {"name": NAMES[role], "adopted": 0, "confirmed": 0, "unconfirmed": 0, "rejected": {},
                      "cells": [[0] * gx for _ in range(gy)], "zones": [0] * 9,
                      "scale": [0] * (len(rules["scale_bins"]["edges"]) + 1),
                      "tilt": {"flat": 0, "vertical": 0, "horizontal": 0, "both": 0},
                      "samples": [], "recent": []} for role in ROLES}
    pairs = {f"{a}-{b}": {"name": NAMES[a][0] + NAMES[b][0], "roles": [a, b], "count": 0, "confirmed": 0,
                          "both_detected": 0, "samples": []} for a, b in PAIRS}
    latest = {}
    for record in records:
        accepted = {}
        live_skew_exceeded = False
        if record.get("recording") and archived is None and "archived_roles" not in record and source != "recording":
            stamps = [
                int(v["timestamp_ns"])
                for r in ROLES
                for v in (record["views"].get(r),)
                if v and v.get("timestamp_ns") is not None
            ]
            if len(stamps) >= 2 and (max(stamps) - min(stamps)) > max_skew_ns:
                live_skew_exceeded = True
        for role in ROLES:
            view = record["views"].get(role)
            if not view:
                continue
            latest[role] = {**view, "seq": record["seq"], "recording": record["recording"], "clock": record["clock"]}
            camera = cameras[role]
            camera["recent"] = (camera["recent"] + [view["status"]])[-6:]
            if view["status"] != "detected":
                if record["recording"]:
                    camera["rejected"][view["status"]] = camera["rejected"].get(view["status"], 0) + 1
                continue
            if len(view.get("corners", [])) != columns * rows:
                raise ValueError("检测记录与板配置不一致")
            f = features({**view, "columns": columns, "rows": rows})
            f["tilt"] = tilt_kind(f, rules)
            latest[role]["features"] = f
            if not record["recording"]:
                continue
            if live_skew_exceeded:
                camera["rejected"]["skew_exceeded"] = camera["rejected"].get("skew_exceeded", 0) + 1
                latest[role]["decision"] = "skew_exceeded"
                continue
            checked = "archived_roles" in record or archived is not None or source == "recording"
            present = role in record["archived_roles"] if "archived_roles" in record else archived is None or int(view["timestamp_ns"]) in archived[role]
            if present:
                accepted[role] = (view, f)
            if duplicate(f, camera["samples"], rules):
                camera["rejected"]["duplicate"] = camera["rejected"].get("duplicate", 0) + 1
                latest[role]["decision"] = "duplicate"
                continue
            if not present:
                # A candidate missing from the saved recording never counts as coverage.
                camera["rejected"]["not_archived"] = camera["rejected"].get("not_archived", 0) + 1
                latest[role]["decision"] = "not_archived"
                continue
            latest[role]["decision"] = "adopted"
            camera["samples"].append(f)
            camera["adopted"] += 1
            camera["confirmed" if checked else "unconfirmed"] += 1
            counted = [0] * 9
            for x, y in view["corners"]:
                i = min(gx - 1, max(0, int(x / view["width"] * gx)))
                j = min(gy - 1, max(0, int(y / view["height"] * gy)))
                camera["cells"][j][i] += 1
                counted[min(2, int(y / view["height"] * 3)) * 3 + min(2, int(x / view["width"] * 3))] += 1
            for zone, n in enumerate(counted):
                if n >= rules["zone_min_corners"]:
                    camera["zones"][zone] += 1
            camera["scale"][scale_bin(f["scale"], rules)] += 1
            camera["tilt"][f["tilt"]] += 1
        for name, pair in pairs.items():
            a, b = pair["roles"]
            if a not in accepted or b not in accepted:
                continue
            (va, fa), (vb, fb) = accepted[a], accepted[b]
            if abs(int(va["timestamp_ns"]) - int(vb["timestamp_ns"])) > max_skew_ns:
                continue
            pair["both_detected"] += 1
            key = {"center": fa["center"] + fb["center"]}
            if any(math.dist(key["center"], other["center"]) < rules["duplicate"]["center_fraction"] for other in pair["samples"]):
                continue
            pair["samples"].append(key)
            pair["count"] += 1
            if "archived_roles" in record or archived is not None or source == "recording":
                pair["confirmed"] += 1
    for camera in cameras.values():
        del camera["samples"]
    for pair in pairs.values():
        del pair["samples"]
        pair["target"] = rules["pair_target"]
    return {"rules": rules, "board": board, "max_skew_ns": max_skew_ns, "source": source,
            "records": len(records), "recording_records": sum(1 for r in records if r["recording"]),
            "archive_checked": archived is not None or source == "recording",
            "collection_status": "not_evaluated" if not rules.get("completion") else "evaluated",
            "cameras": cameras, "pairs": pairs, "latest": latest,
            "hints": hints(cameras, pairs, latest, rules, columns, rows)}


def hints(cameras, pairs, latest, rules, columns, rows):
    items = []
    for name, pair in pairs.items():
        if pair["count"] < rules["pair_target"]:
            a, b = (NAMES[r] for r in pair["roles"])
            items.append({"kind": "pair", "target": name, "priority": 0 if pair["count"] == 0 else 1,
                          "text": f"{pair['name']}共视 {pair['count']}/{rules['pair_target']}：把板放进{a}和{b}的重叠区，两路同时完整检出才计数"})
    labels = rules["scale_bins"]["labels"]
    for role, camera in cameras.items():
        name = camera["name"]
        current = latest.get(role)
        if current and current["status"] == "wrong_size" and camera["recent"][-3:] == ["wrong_size"] * 3:
            found = current.get("found") or [0, 0]
            items.append({"kind": "detection", "target": role, "priority": 1,
                          "text": f"{name}：最近只检出 {found[0]}×{found[1]} 角点（需要 {columns}×{rows}），板可能被画面边缘裁切或遮挡"})
        if camera["adopted"] == 0:
            items.append({"kind": "camera", "target": role, "priority": 0,
                          "text": f"{name}：还没有有效样本，请把整块板放进{name}画面"})
            continue
        missing = [ZONES[i] for i, n in enumerate(camera["zones"]) if n == 0]
        if missing:
            items.append({"kind": "zone", "target": role, "priority": 2, "zones": missing,
                          "text": f"{name}：{'、'.join(missing)} 区域还没有样本"})
        for i, n in enumerate(camera["scale"]):
            if n == 0:
                items.append({"kind": "scale", "target": role, "priority": 3,
                              "text": f"{name}：缺少「{labels[i]}」样本"})
        if camera["tilt"]["vertical"] + camera["tilt"]["both"] == 0:
            items.append({"kind": "tilt", "target": role, "priority": 3,
                          "text": f"{name}：缺少上下倾斜的板（绕水平轴转动板）"})
        if camera["tilt"]["horizontal"] + camera["tilt"]["both"] == 0:
            items.append({"kind": "tilt", "target": role, "priority": 3,
                          "text": f"{name}：缺少左右倾斜的板（绕竖直轴转动板）"})
        if camera["recent"][-3:] == ["detected"] * 3 and latest.get(role, {}).get("decision") == "duplicate":
            items.append({"kind": "duplicate", "target": role, "priority": 2,
                          "text": f"{name}：最近样本与已采位置重复，请换到未覆盖区域或改变距离／角度"})
    return sorted(items, key=lambda item: item["priority"])


def summary(state):
    """Compact persisted snapshot (A-12); latest frames and corners are omitted."""
    return {key: value for key, value in state.items() if key != "latest"}


def image_path(directory, filename):
    if not FILENAME.fullmatch(filename):
        raise KeyError("检测画面不存在")
    path = Path(directory) / filename
    if path.is_symlink() or not path.resolve().is_relative_to(Path(directory).resolve()) or not path.is_file():
        raise KeyError("检测画面不存在")
    if path.stat().st_size > 8 * 1024 * 1024:
        raise ValueError("检测画面超过预算")
    return path


def snapshot(store, job):
    """Live guidance view for the browser: the evaluated state plus latest analyzed frames."""
    directory = store.directory(job["id"]) / "guidance"
    params = job["request"]["parameters"]
    status_path = directory / "status.json"
    status = parse_json(status_path.read_text(encoding="utf-8")) if status_path.exists() else None
    index_path = store.directory(job["id"]) / "output/image-index.json"
    index = parse_json(index_path.read_text(encoding="utf-8")) if index_path.exists() else None
    source = "recording" if job["kind"] == "replay_a" else "live"
    state = evaluate(seeded_records(job["request"]) + load(directory), params["board"], params["max_skew_ns"], job["request"]["guidance_rules"],
                     index, source)
    for role, view in state["latest"].items():
        try:
            image_path(directory, view["file"])
            view["url"] = f"/api/jobs/{job['id']}/guidance/{view['file']}"
        except KeyError:
            view["url"] = None
    state.update(job_id=job["id"], job_status=job["status"], detector=status)
    return state


def seeded_records(request):
    records = []
    for seed in request.get("guidance_seeds", []):
        records.extend(_seed_records(seed["records"], seed["index"],
            Path(seed["records"]).stat().st_mtime_ns, Path(seed["index"]).stat().st_mtime_ns))
    return records


@lru_cache(maxsize=32)
def _seed_records(records_path, index_path, records_mtime, index_mtime):
    index = parse_json(Path(index_path).read_text())
    archived = {r: set(index["roles"][r]["timestamps_ns"]) for r in ROLES}
    result = []
    for line in Path(records_path).read_text().splitlines():
        if line.strip():
            row = parse_json(line)
            row["archived_roles"] = [r for r, v in row["views"].items() if str(v["timestamp_ns"]) in archived[r]]
            result.append(row)
    return result


def tail_records(path):
    if not path.exists():
        return []
    with path.open("rb") as stream:
        size = path.stat().st_size
        start = max(0, size-512*1024)
        stream.seek(start)
        lines = stream.read().split(b"\n")
    if start:
        lines = lines[1:]
    # The writer may still be appending its final line.
    return [parse_json(s.decode()) for s in lines[:-1][-32:] if s.strip()]


def live_snapshot(store, job):
    """Small frame/overlay response; coverage evaluation runs on its own cadence."""
    directory = store.directory(job["id"]) / "guidance"
    latest = directory / "latest.json"
    if latest.exists():
        record = parse_json(latest.read_text())
    else:
        records = tail_records(directory / "detections.jsonl")
        record = records[-1] if records else None
    views = {}
    if record:
        for role, view in record["views"].items():
            try:
                image_path(directory, view["file"])
                views[role] = {**view, "seq": record["seq"], "recording": record["recording"], "clock": record["clock"],
                    "url": f"/api/jobs/{job['id']}/guidance/{view['file']}"}
            except KeyError:
                pass
    status = directory / "status.json"
    detector = parse_json(status.read_text()) if status.exists() else None
    if detector and "recent_rate_hz" not in detector:
        rows = tail_records(directory / "detections.jsonl")
        if len(rows)>1:
            elapsed = rows[-1]["analyzed_unix_ms"]-rows[0]["analyzed_unix_ms"]
            detector["recent_rate_hz"] = (len(rows)-1)*1000/elapsed if elapsed>0 else 0
    return {"job_id": job["id"], "latest": views, "detector": detector}
