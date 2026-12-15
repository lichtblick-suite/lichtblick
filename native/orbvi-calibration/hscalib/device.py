"""Device identity controls and immutable calibration snapshots through the SDK."""
import json
import subprocess
import sys
from contextlib import nullcontext
from pathlib import Path
from uuid import uuid4

from .jobs import positive, tool_snapshot
from .products import connection
from .store import now, read_json, sha256, write_json


def run_sdk(request, directory):
    with (directory / "sdk.log").open("wb") as log:
        try:
            result = subprocess.run([sys.executable, "-m", "hscalib.native_task", "--device-control"],
                input=json.dumps(request, ensure_ascii=False).encode(), stdout=log, stderr=subprocess.STDOUT,
                cwd=Path(__file__).resolve().parent.parent, timeout=20)
        except subprocess.TimeoutExpired as error:
            raise ValueError("设备请求超时；若执行过写入，请先重新读取 SN 确认结果") from error
    if result.returncode:
        lines = (directory / "sdk.log").read_text(errors="replace").strip().splitlines()
        detail = lines[-1] if lines else "SDK 请求失败"
        context = "写入失败后请重新读取确认" if "target_sn" in request else "读取失败，未执行 SN 写入"
        endpoint = request.get("endpoint") or f"{request['host']}:{request['port']}"
        raise ValueError(f"{detail}（设备 {endpoint}；基线记录 {directory.name}；{context}）")


def control(store, config, data, write=False):
    if data.get("model") == "4V Lite":
        if write:
            raise ValueError("USB 标定入口仅核对现有 SN；修改 SN 后请重新枚举连接")
        return usb_control(store, config, data)
    host = data.get("host")
    if not isinstance(host, str) or not host or len(host) > 255 or any(c.isspace() or c == '\0' for c in host):
        raise ValueError("请填写有效设备地址")
    port = positive(data.get("port", 18088), "port", integer=True)
    if port > 65535:
        raise ValueError("设备端口超出范围")
    if write:
        target = data.get("target_sn")
        if not isinstance(target, str) or len(target) != 14:
            raise ValueError("写入设备的新 SN 必须恰好为 14 个 UTF-8 字符，不自动去空格或转换大小写")
        target.encode("utf-8")
        if not all(isinstance(data.get(k), str) for k in ("expected_active_sn", "expected_saved_sn")):
            raise ValueError("请先读取设备 SN，再确认写入目标")
    with store.device_control() if write else nullcontext():
        return _control(store, config, data, write, host, port)


def _control(store, config, data, write, host, port):
    with store.connect() if write else nullcontext() as db:
        if write:
            db.execute("BEGIN IMMEDIATE")
            if db.execute("SELECT 1 FROM jobs WHERE substr(kind,1,8)='capture_' AND status IN ('queued','running') LIMIT 1").fetchone():
                raise ValueError("请先结束当前预览／采集会话，再写入设备 SN")
        tool = tool_snapshot(config, "capture_a")
        ident = str(uuid4())
        directory = store.root / "baselines" / ident
        directory.mkdir(parents=True)
        request = {"host": host, "port": port, "library": tool["library"],
                   "report": str(directory / "snapshot.json")}
        if write:
            request.update({k: data[k] for k in ("target_sn", "expected_active_sn", "expected_saved_sn")})
        write_json(directory / "request.json", request)
        run_sdk(request, directory)
        state = read_json(directory / "snapshot.json")
        raw = state.get("calibration_json")
        if raw:
            (directory / "calibration.json").write_text(raw, encoding="utf-8")
        calibration = json.loads(raw) if raw else {}
        manifest = {"created": now(), "host": host, "port": port, "sdk": tool,
                    "before": state.get("before"), "device_sn": state["device_sn"],
                    "active_device_sn": state["active_device_sn"],
                    "calibration_hash": calibration.get("calibration_hash"),
                    "scope": "SDK calibration parameter snapshot; original YAML bytes are not included",
                    "files": {p.name: {"sha256": sha256(p), "bytes": p.stat().st_size}
                              for p in directory.iterdir() if p.is_file()}}
        write_json(directory / "manifest.json", manifest)
    return {k: state[k] for k in ("device_sn", "active_device_sn", "reboot_required", "write_performed")} | {
        "baseline_id": ident, "calibration_hash": manifest["calibration_hash"],
        "calibration_available": bool(raw), "capture_identity": "saved_device_sn",
        "baseline_url": f"/api/baselines/{ident}/calibration.json" if raw else None}


def usb_devices(root=Path("/sys/bus/usb/devices")):
    """Read composite descriptors only; the SDK verifies the selected product on connect."""
    found = []
    if not Path(root).is_dir():
        return found
    for path in sorted(Path(root).iterdir()):
        try:
            label = (path / "product").read_text().strip()
            if "ORBVI" not in label.upper():
                continue
            serial = (path / "serial").read_text().rstrip("\n")
            if not serial:
                continue
            found.append({"label": label, "usb": {"vendor_id": int((path / "idVendor").read_text(), 16),
                "product_id": int((path / "idProduct").read_text(), 16), "serial_number": serial,
                "sysfs_device_path": str(path.resolve())}})
        except (OSError, ValueError):
            continue
    return found


def usb_control(store, config, data):
    endpoint = connection(data)
    # USB reads also own a device handle and must not race capture/installation.
    with store.device_control(), store.connect() as db:
        db.execute("BEGIN IMMEDIATE")
        if db.execute("SELECT 1 FROM jobs WHERE substr(kind,1,8)='capture_' AND status IN ('queued','running') LIMIT 1").fetchone():
            raise ValueError("请先结束当前预览／采集，再读取 USB 设备")
        tool = tool_snapshot(config, "capture_a")
        ident = str(uuid4())
        directory = store.root / "baselines" / ident
        directory.mkdir(parents=True)
        write_json(directory / "connection.json", endpoint)
        request = {"connection": str(directory / "connection.json"), "endpoint": endpoint["usb"]["serial_number"],
                   "library": tool["library"], "report": str(directory / "snapshot.json")}
        write_json(directory / "request.json", request)
        run_sdk(request, directory)
        state = read_json(directory / "snapshot.json")
        if state.get("device_model") != "orbvi-4v-lite" or state["device_sn"] != endpoint["usb"]["serial_number"] or state["active_device_sn"] != state["device_sn"]:
            raise ValueError("USB 设备型号或序列号不一致")
        raw = state.get("calibration_json", "")
        calibration = json.loads(raw) if raw else {}
        if raw:
            (directory / "calibration.json").write_text(raw, encoding="utf-8")
        write_json(directory / "manifest.json", {"created": now(), "model": "4V Lite", "connection": endpoint,
            "sdk": tool, "device_sn": state["device_sn"], "active_device_sn": state["active_device_sn"],
            "scope": "SDK calibration parameter snapshot; original YAML bytes are not included",
            "files": {p.name: {"sha256": sha256(p), "bytes": p.stat().st_size} for p in directory.iterdir() if p.is_file()}})
    return {k: state[k] for k in ("device_sn", "active_device_sn", "reboot_required", "write_performed")} | {
        "device_model": state["device_model"], "baseline_id": ident, "calibration_hash": calibration.get("calibration_hash"),
        "calibration_available": bool(raw), "capture_identity": "usb_serial_and_saved_device_sn",
        "baseline_url": f"/api/baselines/{ident}/calibration.json" if raw else None}
