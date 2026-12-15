import re
import time

from .store import read_json

ROLES = ("front", "right", "rear", "left")
FILENAME = re.compile(r"[0-9]+-(front|right|rear|left)\.jpg\Z")


def image_path(directory, filename):
    if not FILENAME.fullmatch(filename):
        raise KeyError("预览图不存在")
    path = directory / "preview" / filename
    if path.is_symlink() or not path.resolve().is_relative_to(directory.resolve()) or not path.is_file():
        raise KeyError("预览图不存在")
    if path.stat().st_size > 8 * 1024 * 1024:
        raise ValueError("预览图超过预算")
    return path


def snapshot(store, job, timestamp=None):
    directory = store.directory(job["id"])
    path = directory / "preview/preview.json"
    source = "recording" if job["kind"] == "preview_mcap" else "live"
    result = {"job_id": job["id"], "job_status": job["status"], "source": source, "frames": {},
              "phase": "waiting", "error": None}
    progress = directory / "capture-progress.json"
    if progress.exists():
        result["phase"] = read_json(progress).get("phase", "waiting")
    if job["status"] == "running" and result["phase"] in ("waiting", "connecting", "preview", "recording") and (directory / "stop-requested").exists():
        result["phase"] = "draining"
    if job["kind"] == "capture_b":
        lidar_path = directory / "preview/lidar.json"
        lidar = read_json(lidar_path) if lidar_path.is_file() else {"enabled": True, "messages": 0, "points": 0, "received_unix_ms": 0}
        current = time.time() * 1000 if timestamp is None else timestamp
        received = lidar.get("received_unix_ms", 0)
        active = job["status"] == "running" and result["phase"] in ("preview", "recording")
        lidar["state"] = "error" if lidar.get("error") else "waiting" if not received else "last_frame" if not active else "live" if current-received <= 2000 else "stale"
        result["lidar"] = lidar
    if not path.exists():
        return result
    manifest = read_json(path)
    if manifest.get("source") != source:
        raise ValueError("预览来源与作业不一致")
    result.update(generation=manifest.get("generation"), error=manifest.get("error"))
    current = time.time() * 1000 if timestamp is None else timestamp
    active = job["status"] == "running" and result["phase"] in ("preview", "recording")
    for role in ROLES:
        item = manifest.get("frames", {}).get(role)
        if not item:
            continue
        try:
            image_path(directory, item["file"])
        except KeyError:
            continue
        match = FILENAME.fullmatch(item["file"])
        if match[1] != role:
            raise ValueError("预览文件与角色不一致")
        age = max(0, current - item["received_unix_ms"])
        state = "recording_file" if source == "recording" else "last_frame" if not active else "stale" if age > 2000 else "live"
        result["frames"][role] = {**item, "age_ms": round(age), "state": state,
                                  "url": f"/api/jobs/{job['id']}/preview/{item['file']}"}
    return result
