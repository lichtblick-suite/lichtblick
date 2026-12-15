# SPDX-License-Identifier: MPL-2.0
"""Local loopback HTTP API server for ORBVI Studio 4VL calibration."""

from __future__ import annotations

import json
import logging
import mimetypes
import shutil
import signal
import threading
import time
from functools import partial
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from hscalib.store import parse_json

from .service import StudioCalibrationService


def _allowed_origin(origin: str | None) -> str | None:
    if not origin:
        return None
    if origin in ("null", "file://"):
        return origin
    parsed = urlsplit(origin)
    if parsed.scheme in ("http", "https") and parsed.hostname in ("127.0.0.1", "localhost"):
        return origin
    if parsed.scheme in ("app", "lichtblick", "file"):
        return origin
    return None


class CalibrationHandler(BaseHTTPRequestHandler):
    def __init__(self, *args, service: StudioCalibrationService, **kwargs):
        self.service = service
        super().__init__(*args, **kwargs)

    def log_message(self, format: str, *args) -> None:
        # Suppress noisy polling logs for live/guidance/state/status
        if args and isinstance(args[0], str) and any(
            token in args[0] for token in ("/live", "/guidance", "/preview/", "/state", "/status")
        ):
            return
        super().log_message(format, *args)

    def _check_host(self) -> None:
        host = self.headers.get("Host", "")
        port = self.server.server_port
        bind_host = self.server.server_address[0]
        if host not in (f"127.0.0.1:{port}", f"localhost:{port}", f"{bind_host}:{port}"):
            raise ValueError("拒绝未授权的 Host 访问")

    def _cors_headers(self) -> None:
        allowed = _allowed_origin(self.headers.get("Origin"))
        if allowed:
            self.send_header("Access-Control-Allow-Origin", allowed)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _reply_json(self, status: int, data: object) -> None:
        body = json.dumps(data, ensure_ascii=False, allow_nan=False).encode("utf-8")
        self.send_response(status)
        self._cors_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _reply_bytes(
        self,
        status: int,
        data: bytes,
        content_type: str,
        *,
        download_name: str | None = None,
    ) -> None:
        self.send_response(status)
        self._cors_headers()
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        if download_name:
            self.send_header("Content-Disposition", f'attachment; filename="{download_name}"')
        self.end_headers()
        self.wfile.write(data)

    def _reply_file(self, path: Path, *, download_name: str | None = None) -> None:
        mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        self.send_response(200)
        self._cors_headers()
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(path.stat().st_size))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        if download_name:
            self.send_header("Content-Disposition", f'attachment; filename="{download_name}"')
        self.end_headers()
        with path.open("rb") as stream:
            shutil.copyfileobj(stream, self.wfile, 64 * 1024)

    def _read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        if length == 0:
            return {}
        if not 0 < length <= 1024 * 1024:
            raise ValueError("请求体大小超出限制")
        parsed = parse_json(self.rfile.read(length).decode("utf-8"))
        if not isinstance(parsed, dict):
            raise ValueError("请求体必须为 JSON 对象")
        return parsed

    def do_OPTIONS(self) -> None:
        try:
            self._check_host()
            self.send_response(204)
            self._cors_headers()
            self.send_header("Content-Length", "0")
            self.end_headers()
        except ValueError as error:
            self._reply_json(400, {"error": str(error)})

    def do_GET(self) -> None:
        try:
            self._check_host()
            split = urlsplit(self.path)
            path = unquote(split.path)
            query = parse_qs(split.query)
            parts = [p for p in path.strip("/").split("/") if p]

            if path == "/api/calibration/status":
                return self._reply_json(200, self.service.status())
            if path == "/api/calibration/runtime/check":
                return self._reply_json(200, self.service.runtime_check(force=True))
            if len(parts) == 5 and parts[:4] == ["api", "calibration", "runtime", "import-jobs"]:
                return self._reply_json(200, self.service.get_import_job(parts[4]))
            if path == "/api/calibration/config":
                return self._reply_json(200, self.service.get_config())
            if path == "/api/calibration/state":
                sn = (query.get("sn") or [""])[0]
                return self._reply_json(200, self.service.device_state(sn))

            # /api/calibration/installations/<id>
            if len(parts) == 4 and parts[:3] == ["api", "calibration", "installations"]:
                return self._reply_json(200, self.service.get_installation_status(parts[3]))

            # /api/calibration/installations/<id>/export[/<file...>]
            if len(parts) >= 5 and parts[:3] == ["api", "calibration", "installations"] and parts[4] == "export":
                filename = "/".join(parts[5:]) if len(parts) > 5 else "board-files.zip"
                file_path = self.service.installation_export_path(parts[3], filename)
                return self._reply_file(file_path, download_name=file_path.name)

            # /api/calibration/jobs/<id>/...
            if len(parts) >= 5 and parts[:3] == ["api", "calibration", "jobs"]:
                jid = parts[3]
                action = parts[4]
                if len(parts) == 5 and action == "live":
                    return self._reply_json(200, self.service.job_live(jid))
                if len(parts) == 5 and action == "guidance":
                    return self._reply_json(200, self.service.job_guidance(jid))
                if len(parts) == 5 and action == "log":
                    return self._reply_bytes(200, self.service.job_log(jid), "text/plain; charset=utf-8")
                if len(parts) == 5 and action == "export-a":
                    filename, payload = self.service.export_a_zip_bytes(jid)
                    return self._reply_bytes(200, payload, "application/zip", download_name=filename)
                if action == "export-vins":
                    filename = parts[5] if len(parts) >= 6 else "fisheye_8s-experimental.zip"
                    file_path = self.service.export_vins_path(jid, filename)
                    return self._reply_file(file_path, download_name=file_path.name)
                if len(parts) == 6 and action in ("preview", "guidance", "vins-preview"):
                    img = self.service.job_image_path(jid, action, parts[5])
                    return self._reply_bytes(200, img.read_bytes(), "image/jpeg")

            self._reply_json(404, {"error": "接口路径不存在"})
        except (KeyError, FileNotFoundError) as error:
            self._reply_json(404, {"error": str(error)})
        except (ValueError, OSError, TypeError) as error:
            self._reply_json(400, {"error": str(error)})

    def do_POST(self) -> None:
        try:
            self._check_host()
            split = urlsplit(self.path)
            path = unquote(split.path)
            parts = [p for p in path.strip("/").split("/") if p]
            body = self._read_json_body()

            if path == "/api/calibration/config":
                return self._reply_json(200, self.service.update_config(body))
            if path == "/api/calibration/runtime/start-docker":
                return self._reply_json(200, self.service.start_docker())
            if path == "/api/calibration/runtime/import-image":
                return self._reply_json(202, self.service.import_offline_image(body))
            if path == "/api/calibration/a/capture":
                return self._reply_json(201, self.service.start_capture_a(body))
            if path == "/api/calibration/a/solve":
                return self._reply_json(201, self.service.start_solve_a(body))
            if path == "/api/calibration/a/confirm":
                return self._reply_json(200, self.service.confirm_a(body))
            if path == "/api/calibration/b/capture":
                return self._reply_json(201, self.service.start_capture_b(body))
            if path == "/api/calibration/b/extract":
                return self._reply_json(201, self.service.start_extract_b(body))
            if path == "/api/calibration/b/solve":
                return self._reply_json(201, self.service.start_solve_b(body))
            if path == "/api/calibration/b/prepare-install":
                return self._reply_json(201, self.service.prepare_b_installation(body))
            if path == "/api/calibration/vins/capture":
                return self._reply_json(201, self.service.start_capture_vins(body))
            if path == "/api/calibration/vins/export":
                return self._reply_json(201, self.service.start_export_vins(body))
            if path == "/api/calibration/vins/solve":
                return self._reply_json(201, self.service.start_solve_vins(body))
            if path == "/api/calibration/vins/write-board":
                return self._reply_json(200, self.service.write_vins_board(body))

            # /api/calibration/installations/<id>/install
            if len(parts) == 5 and parts[:3] == ["api", "calibration", "installations"] and parts[4] == "install":
                return self._reply_json(202, self.service.launch_b_installation(parts[3], body))

            # /api/calibration/jobs/<id>/(record|stop|cancel)
            if len(parts) == 5 and parts[:3] == ["api", "calibration", "jobs"]:
                jid, action = parts[3], parts[4]
                if action == "record":
                    return self._reply_json(200, self.service.record_job(jid))
                if action == "stop":
                    return self._reply_json(200, self.service.stop_job(jid))
                if action == "cancel":
                    return self._reply_json(200, self.service.cancel_vins_job(jid))

            self._reply_json(404, {"error": "接口路径不存在"})
        except (KeyError, FileNotFoundError) as error:
            self._reply_json(404, {"error": str(error)})
        except (ValueError, OSError, TypeError) as error:
            self._reply_json(400, {"error": str(error)})


class CalibrationServer(ThreadingHTTPServer):
    def __init__(self, address, service: StudioCalibrationService, *, auto_worker: bool):
        super().__init__(address, partial(CalibrationHandler, service=service))
        self.service = service
        self.auto_worker = auto_worker
        self.next_worker_check = time.monotonic() + 5

    def service_actions(self) -> None:
        # Keep supervising after startup, even if no UI is polling the queue.
        if not self.auto_worker or time.monotonic() < self.next_worker_check:
            return
        self.next_worker_check = time.monotonic() + 5
        try:
            self.service.ensure_worker()
        except OSError:
            logging.exception("无法启动标定任务执行进程")


def serve(
    data_root: str | Path,
    config_path: str | Path | None = None,
    *,
    host: str = "127.0.0.1",
    port: int = 8858,
    auto_worker: bool = True,
) -> None:
    service = StudioCalibrationService(data_root, config_path, auto_worker=auto_worker)
    server = CalibrationServer((host, port), service, auto_worker=auto_worker)

    def _request_shutdown(_signum: int, _frame: object) -> None:
        threading.Thread(target=server.shutdown, daemon=True).start()

    try:
        signal.signal(signal.SIGTERM, _request_shutdown)
    except (ValueError, OSError):
        pass

    print(f"ORBVI Studio 4VL calibration service listening on http://{host}:{server.server_port}", flush=True)
    print(f"Data root: {service.data_root}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        service.shutdown()
