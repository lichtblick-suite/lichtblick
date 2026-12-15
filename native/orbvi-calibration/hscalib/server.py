import fcntl
import mimetypes
import platform
import subprocess
import sys
import shutil
import time
from functools import partial
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

from . import guidance
from .device import control as device_control
from .jobs import create_job, freeze_a, tool_snapshot
from .preview import image_path, snapshot as preview_snapshot
from .store import Store, job_id, now, parse_json, read_json

WEB = Path(__file__).parent / "web"


def worker_locked(store):
    with (store.root / "worker.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return False
        except BlockingIOError:
            return True


def ensure_worker(store):
    if worker_locked(store):
        return
    with (store.root / "worker.log").open("ab") as log:
        subprocess.Popen([sys.executable, "-m", "hscalib", "worker", "--data", str(store.root)],
                         cwd=Path(__file__).resolve().parent.parent, stdout=log, stderr=subprocess.STDOUT,
                         start_new_session=True)


class Handler(BaseHTTPRequestHandler):
    def __init__(self, *args, store, config, **kwargs):
        self.store, self.config = store, config
        super().__init__(*args, **kwargs)

    def nas(self):
        from .nas import NAS
        return getattr(self.server, 'nas', None) or NAS(self.store, self.config.get('installation'))

    def log_request(self, code="-", size="-"):
        if code == 200 and ("/preview" in self.path or "/guidance" in self.path or self.path in ("/api/jobs", "/api/status")):
            return
        super().log_request(code, size)

    def origin_ok(self, write=False):
        host = self.headers.get("Host", "")
        port = self.server.server_port
        bind_host = self.server.server_address[0]
        if host not in (f"127.0.0.1:{port}", f"localhost:{port}", f"{bind_host}:{port}"):
            raise ValueError("拒绝未配置的 Host")
        origin = self.headers.get("Origin")
        if origin and origin != f"http://{host}":
            raise ValueError("拒绝跨站请求")
        if write and self.headers.get("Content-Type", "").split(";")[0] != "application/json":
            raise ValueError("仅接受 application/json")

    def reply(self, status, data, content_type="application/json; charset=utf-8"):
        import json
        body = json.dumps(data, ensure_ascii=False, allow_nan=False).encode() if content_type.startswith("application/json") else data
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(body)

    def job_snapshot(self, job, frozen=None):
        path = self.store.directory(job["id"]) / ("capture-progress.json" if job["kind"].startswith("capture_") else "solve-progress.json")
        if path.exists():
            job["progress"] = read_json(path)
        if (job["result"] or {}).get("capture_complete"):
            report = job["result"]["report"]
            job["progress"] = {**job.get("progress", {}), "phase": "saved", "ready": True, "images": report.get("image_messages", 0),
                               "imu": report.get("imu_messages", 0), "bytes": report.get("bytes_written", 0)}
        if job["status"] == "running" and job.get("progress", {}).get("phase_started_unix_ms"):
            job["progress"]["phase_elapsed_ms"] = max(0, round(time.time()*1000-job["progress"]["phase_started_unix_ms"]))
        if job["status"] == "queued":
            device = job["kind"].startswith("capture_")
            blocker = next((j for j in self.store.list() if j["status"] == "running"
                            and j["kind"].startswith("capture_") == device), None)
            job["queue"] = {"resource": "设备采集" if device else "离线计算",
                            "blocked_by": blocker["id"] if blocker else None}
        if job["kind"] == "solve_a":
            job["frozen"] = job["id"] in (self.store.frozen_jobs() if frozen is None else frozen)
        return job

    def send_file(self, path):
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(path.stat().st_size))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        with path.open("rb") as stream:
            shutil.copyfileobj(stream, self.wfile, 64 * 1024)

    def do_GET(self):
        try:
            self.origin_ok()
            path = unquote(urlsplit(self.path).path)
            if path == "/favicon.ico":
                return self.reply(204, b"", "image/x-icon")
            if path == "/api/status":
                tools = {}
                for kind in ("capture_a", "solve_a", "extract_b", "solve_b"):
                    try:
                        tools[kind] = {"available": True, **tool_snapshot(self.config, kind)}
                    except (ValueError, OSError) as error:
                        tools[kind] = {"available": False, "error": str(error)}
                return self.reply(200, {"target": "Ubuntu 22.04 / Linux x86_64", "host": f"{platform.system()} / {platform.machine()}",
                                        "tools": tools, "worker_locked": worker_locked(self.store), "data": str(self.store.root),
                                        "mode": "sdk_library_workbench", "installation_available": bool(self.config.get("installation"))})
            if path == "/api/jobs":
                frozen = self.store.frozen_jobs()
                return self.reply(200, [self.job_snapshot(job, frozen) for job in self.store.list()])
            parts = path.strip("/").split("/")
            if path == '/api/nas/settings':
                return self.reply(200, self.nas().public_settings())
            if path == '/api/nas/status':
                nas = self.nas()
                return self.reply(200, {'settings': nas.public_settings(),
                    'health': nas.health(),
                    'uploads': [nas.state(p.parent.name) for p in sorted((nas.root/'queue').glob('*/state.json'))]})
            if len(parts) == 4 and parts[:2] == ["api", "jobs"] and parts[3] == "installations":
                from .installation import list_archives
                self.store.get(parts[2])
                settings=self.config.get("installation")
                items = list_archives(settings,parts[2]) if settings else []
                for item in items:
                    item['nas'] = self.nas().state(item['id'])
                return self.reply(200,items)
            if len(parts) >= 3 and parts[:2] == ["api", "installations"]:
                from .installation import archive_directory, archive_status
                settings=self.config.get("installation")
                if not settings:raise ValueError("尚未配置 SDK 标定安装工具")
                if len(parts)==3:return self.reply(200,archive_status(settings,parts[2]))
                directory=archive_directory(settings,parts[2])
                name='/'.join(parts[3:])
                allowed={'package.json','receipt.json','archive-manifest.json','installation-result.json','install.log',
                    'install/progress.jsonl','install/installed-after.json','install/verified.json'}
                allowed.update(x['path'] for x in read_json(directory/'archive-manifest.json')['files'])
                file=directory/name
                if name not in allowed or file.is_symlink() or not file.resolve().is_relative_to(directory):raise KeyError("安装归档文件不存在")
                return self.send_file(file)
            if len(parts) == 4 and parts[:2] == ["api", "baselines"]:
                ident, name = job_id(parts[2]), parts[3]
                if name not in ("calibration.json", "snapshot.json", "manifest.json"):
                    raise KeyError("基线文件不存在")
                file = self.store.root / "baselines" / ident / name
                if file.is_symlink() or not file.is_file():
                    raise KeyError("基线文件不存在")
                return self.send_file(file)
            if len(parts) >= 3 and parts[:2] == ["api", "jobs"]:
                job = self.store.get(parts[2])
                directory = self.store.directory(job["id"])
                if len(parts) == 3:
                    return self.reply(200, self.job_snapshot(job))
                if parts[3:] == ["preview"]:
                    return self.reply(200, preview_snapshot(self.store, job))
                if parts[3:] == ["guidance"]:
                    if not job["request"].get("parameters", {}).get("guidance"):
                        raise KeyError("该作业没有采集引导")
                    return self.reply(200, guidance.snapshot(self.store, job))
                if parts[3:] == ["guidance", "live"]:
                    if not job["request"].get("parameters", {}).get("guidance"):
                        raise KeyError("该作业没有采集引导")
                    return self.reply(200, guidance.live_snapshot(self.store, job))
                if len(parts) == 5 and parts[3] == "guidance":
                    return self.reply(200, guidance.image_path(directory / "guidance", parts[4]).read_bytes(), "image/jpeg")
                if len(parts) == 5 and parts[3] == "preview":
                    return self.reply(200, image_path(directory, parts[4]).read_bytes(), "image/jpeg")
                if parts[3:] == ["log"]:
                    file = directory / "solver.log"
                    if not file.exists():
                        return self.reply(200, b"", "text/plain; charset=utf-8")
                    with file.open("rb") as stream:
                        stream.seek(max(0, file.stat().st_size - 96000))
                        return self.reply(200, stream.read(), "text/plain; charset=utf-8")
                if len(parts) >= 5 and parts[3] == "artifacts":
                    rel = "/".join(parts[4:])
                    allowed = {"job-input.json", "job-result.json", "execution.json"}
                    allowed.update(a["path"] for a in (job["result"] or {}).get("artifacts", []))
                    file = directory / rel
                    if rel not in allowed or not file.resolve().is_relative_to(directory) or file.is_symlink():
                        raise KeyError("产物不存在")
                    if file.suffix.lower() in (".jpg", ".jpeg", ".png"):
                        return self.reply(200, file.read_bytes(), mimetypes.guess_type(file.name)[0])
                    return self.send_file(file)
            static = {"/": "operator.html", "/workbench": "index.html", "/operator.js": "operator.js", "/operator.css": "operator.css", "/device": "device.html", "/device-page.js": "device-page.js", "/device.css": "device.css", "/app.js": "app.js", "/preview.js": "preview.js", "/guidance.js": "guidance.js", "/device.js": "device.js",
                      "/style.css": "style.css", "/preview.css": "preview.css", "/guidance.css": "guidance.css", "/bviews.js": "bviews.js", "/bviews.css": "bviews.css"}.get(path)
            if static:
                return self.reply(200, (WEB / static).read_bytes(), mimetypes.guess_type(static)[0] + "; charset=utf-8")
            self.reply(404, {"error": "路径不存在"})
        except (KeyError, FileNotFoundError) as error:
            self.reply(404, {"error": str(error)})
        except (ValueError, OSError) as error:
            self.reply(400, {"error": str(error)})

    def do_POST(self):
        try:
            self.origin_ok(write=True)
            parts = self.path.strip("/").split("/")
            if self.path in ('/api/nas/settings', '/api/nas/test') or (len(parts)==4 and parts[:2]==['api','installations'] and parts[3]=='nas'):
                length = int(self.headers.get('Content-Length', '0'))
                if not 0 < length <= 8192:
                    raise ValueError('NAS 请求大小无效')
                data = parse_json(self.rfile.read(length).decode())
                if not isinstance(data, dict):
                    raise ValueError('NAS 请求必须为对象')
                nas = self.nas()
                if self.path == '/api/nas/settings':
                    result = nas.save_settings(data)
                    if result['enabled']:
                        for path in (nas.root/'queue').glob('*/state.json'):
                            nas.enqueue(path.parent.name, retry=True)
                    return self.reply(200, result)
                if self.path == '/api/nas/test':
                    return self.reply(200, nas.check())
                return self.reply(202, nas.enqueue(parts[2], retry=True))
            installation_prepare=len(parts)==4 and parts[:2]==["api","jobs"] and parts[3]=="prepare-installation"
            installation_start=len(parts)==4 and parts[:2]==["api","installations"] and parts[3]=="install"
            if installation_prepare or installation_start:
                from .installation import prepare, launch_install
                settings=self.config.get("installation")
                if not settings:raise ValueError("尚未配置 SDK 标定安装工具")
                length=int(self.headers.get("Content-Length","0"))
                if not 0<length<=4096:raise ValueError("安装请求大小无效")
                data=parse_json(self.rfile.read(length).decode())
                if not isinstance(data,dict):raise ValueError("安装请求必须为对象")
                if installation_prepare:
                    host=data.get("host");port=data.get("port",18088)
                    if not isinstance(host,str) or not host or len(host)>253 or any(c.isspace() for c in host):raise ValueError("设备地址无效")
                    if type(port) is not int or not 1<=port<=65535:raise ValueError("设备端口无效")
                    directory,receipt=prepare(self.store,settings,parts[2],host,port)
                    nas = self.nas()
                    try:
                        upload = nas.enqueue(receipt['id']) if nas.settings()['enabled'] else nas.state(receipt['id'])
                    except (ValueError, OSError):
                        upload = {'state': 'failed', 'error': '本地归档已完成；NAS 任务暂未入队，请在 NAS 设置中重试'}
                    return self.reply(201,{**receipt,"archive":str(directory), 'nas': upload})
                return self.reply(202,launch_install(self.store,settings,parts[2]))
            if self.path in ("/api/device/sn/read", "/api/device/sn/write"):
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 4096:
                    raise ValueError("设备请求大小无效")
                data = parse_json(self.rfile.read(length).decode("utf-8"))
                if not isinstance(data, dict):
                    raise ValueError("设备请求必须为 JSON 对象")
                return self.reply(200, device_control(self.store, self.config, data, write=self.path.endswith("/write")))
            if len(parts) == 4 and parts[:2] == ["api", "jobs"] and parts[3] == "record":
                with self.store.connect() as db:
                    db.execute("BEGIN IMMEDIATE")
                    job = self.store.decode(db.execute("SELECT * FROM jobs WHERE id=?", (parts[2],)).fetchone())
                    directory = self.store.directory(job["id"])
                    if not job["kind"].startswith("capture_") or job["status"] != "running" or (directory / "stop-requested").exists():
                        raise ValueError("当前会话不能开始录制")
                    if not (directory / "start-recording").exists():
                        (directory / "start-recording").touch()
                return self.reply(200, {"record_requested": True})
            if len(parts) == 4 and parts[:2] == ["api", "jobs"] and parts[3] == "freeze":
                return self.reply(200, freeze_a(self.store, parts[2]))
            if len(parts) == 4 and parts[:2] == ["api", "jobs"] and parts[3] == "supplement":
                job = self.store.get(parts[2])
                if job["kind"] == "solve_a":
                    job = self.store.get(job["request"].get("capture_dependency", {}).get("job_id", ""))
                if job["kind"] != "capture_a" or job["status"] != "succeeded" or not (job["result"] or {}).get("capture_complete"):
                    raise ValueError("请选择已保存完整的 A 采集或其求解结果补采")
                with self.store.connect() as db:
                    db.execute("BEGIN IMMEDIATE")
                    if db.execute("SELECT 1 FROM jobs WHERE kind IN ('capture_a','capture_b') AND status IN ('queued','running') LIMIT 1").fetchone():
                        raise ValueError("已有预览／采集会话，请先结束后再补采")
                    p = job["request"]["parameters"]
                    data = {"kind": "capture_a", "sn": job["sn"], "host": p["host"], "port": p["port"],
                            "duration_sec": 0, "start_in_preview": True, "supplement_of": job["id"],
                            **p["board"], "max_skew_ns": p["max_skew_ns"]}
                return self.reply(201, create_job(self.store, self.config, data))
            if len(parts) == 4 and parts[:2] == ["api", "jobs"] and parts[3] == "stop":
                with self.store.connect() as db:
                    db.execute("BEGIN IMMEDIATE")
                    job = self.store.decode(db.execute("SELECT * FROM jobs WHERE id=?", (parts[2],)).fetchone())
                    if not job["kind"].startswith("capture_") or job["status"] not in ("queued", "running"):
                        raise ValueError("只有排队中／运行中的采集可以停止")
                    if job["status"] == "queued":
                        db.execute("UPDATE jobs SET status='cancelled', error='采集开始前已取消', updated=? WHERE id=?", (now(), job["id"]))
                    else:
                        stop_path = self.store.directory(job["id"]) / "stop-requested"
                        if not stop_path.exists():
                            stop_path.touch()
                return self.reply(200, {"stop_requested": True})
            if self.path != "/api/jobs":
                return self.reply(404, {"error": "路径不存在"})
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 1024 * 1024:
                raise ValueError("请求大小无效")
            data = parse_json(self.rfile.read(length).decode("utf-8"))
            self.reply(201, create_job(self.store, self.config, data, defer_preparation=True))
        except (ValueError, KeyError, OSError, TypeError) as error:
            self.reply(400, {"error": str(error)})


def serve(root, config_path, port=8850, start_worker=True, host="127.0.0.1"):
    config = read_json(config_path) if config_path else {}
    store = Store(root)
    server = ThreadingHTTPServer((host, port), partial(Handler, store=store, config=config))
    from .nas import NAS
    server.nas = NAS(store, config.get('installation'))
    server.nas.start()
    if start_worker:
        ensure_worker(store)
    print(f"SDK 库接入工作台：http://{host}:{server.server_port}/", flush=True)
    print(f"数据目录：{store.root}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.nas.stop.set()
        server.server_close()
