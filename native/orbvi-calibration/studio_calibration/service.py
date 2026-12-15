# SPDX-License-Identifier: MPL-2.0
"""Standalone 4VL calibration service orchestrating hscalib without MES DB/NAS."""

from __future__ import annotations

import copy
import io
import os
import platform
import subprocess
import sys
import threading
import time
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

from hscalib import guidance
from hscalib.b_positions import target as b_target
from hscalib.installation import archive_directory, archive_status, launch_install, list_archives, prepare as prepare_install
from hscalib.jobs import create_job, freeze_a, tool_snapshot
from hscalib.preview import ROLES, image_path as preview_image_path, snapshot as preview_snapshot
from hscalib.server import worker_locked
from hscalib.store import Store, job_id, now, read_json, sha256, write_json
from hscalib.vins_preview import image_path as vins_preview_image_path, snapshot as vins_preview_snapshot
from hscalib.vins_quality import evaluate as evaluate_vins

from .docker_runtime import SOLVER_GROUPS, SolverRuntimeManager, _is_native_command_ready
from .vins_board_install import DEFAULT_BOARD_VINS_DIR, load_vins_board_receipt, write_vins_to_board

BUNDLE_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_PROFILE_PATH = BUNDLE_ROOT / "config" / "4vl-calibration-profile.json"
DEFAULT_B_CONFIG_PATH = BUNDLE_ROOT / "config" / "4vl-b-extraction.json"
DEFAULT_IMU_YAML_PATH = BUNDLE_ROOT / "config" / "vins" / "icm42688.yaml"

ALL_TOOL_KINDS = (
    "capture_a",
    "solve_a",
    "capture_b",
    "extract_b",
    "solve_b",
    "capture_vins",
    "export_vins",
    "solve_vins",
)

CAMERA_ROLES = ("front", "right", "rear", "left")
VINS_PAIRS = (
    {"pair_id": 0, "label": "前—右", "roles": ["front", "right"]},
    {"pair_id": 1, "label": "右—后", "roles": ["right", "rear"]},
    {"pair_id": 2, "label": "后—左", "roles": ["rear", "left"]},
    {"pair_id": 3, "label": "左—前", "roles": ["left", "front"]},
)


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def _resolve_relative_path(raw: str, base: Path) -> str:
    if not isinstance(raw, str) or not raw:
        return raw
    candidate = Path(raw).expanduser()
    if candidate.is_absolute():
        return str(candidate)
    resolved = (base / candidate).resolve()
    if resolved.exists():
        return str(resolved)
    bundle_resolved = (BUNDLE_ROOT / candidate).resolve()
    if bundle_resolved.exists():
        return str(bundle_resolved)
    return str(resolved)


def _normalize_tools_config(raw_tools: dict, base: Path, data_root: Path) -> dict:
    """Resolve relative script/config paths in tools.json and fill safe defaults."""
    tools = copy.deepcopy(raw_tools or {})
    sdk = tools.get("sdk")
    if isinstance(sdk, dict):
        if sdk.get("library"):
            sdk["library"] = _resolve_relative_path(sdk["library"], base)
        if isinstance(sdk.get("runtime_libraries"), list):
            sdk["runtime_libraries"] = [
                _resolve_relative_path(item, base) for item in sdk["runtime_libraries"]
            ]

    tool_entries = tools.get("tools")
    if isinstance(tool_entries, dict):
        for entry in tool_entries.values():
            if isinstance(entry, dict) and isinstance(entry.get("command"), list):
                resolved_cmd = []
                for index, token in enumerate(entry["command"]):
                    if index > 0 and isinstance(token, str) and (token.endswith(".py") or "/" in token) and not token.startswith("-"):
                        candidate = Path(token)
                        if not candidate.is_absolute() and (BUNDLE_ROOT / candidate).is_file():
                            resolved_cmd.append(str((BUNDLE_ROOT / candidate).resolve()))
                            continue
                        if not candidate.is_absolute() and (base / candidate).is_file():
                            resolved_cmd.append(str((base / candidate).resolve()))
                            continue
                    resolved_cmd.append(token)
                entry["command"] = resolved_cmd

    installation = tools.get("installation")
    if isinstance(installation, dict):
        for key in ("helper", "format_dir", "factory_imu", "python_path"):
            if installation.get(key):
                installation[key] = _resolve_relative_path(installation[key], base)
        if not installation.get("python_path"):
            bundled_deps = BUNDLE_ROOT / "stage" / "python_deps"
            if bundled_deps.is_dir():
                installation["python_path"] = str(bundled_deps.resolve())
        if not installation.get("archive_root"):
            installation["archive_root"] = str((data_root / "installations").resolve())

    vins = tools.get("vins")
    if isinstance(vins, dict):
        if vins.get("library"):
            vins["library"] = _resolve_relative_path(vins["library"], base)
        if vins.get("imu_yaml"):
            vins["imu_yaml"] = _resolve_relative_path(vins["imu_yaml"], base)
        elif DEFAULT_IMU_YAML_PATH.is_file():
            vins["imu_yaml"] = str(DEFAULT_IMU_YAML_PATH.resolve())
        if isinstance(vins.get("runtime_libraries"), list):
            vins["runtime_libraries"] = [
                _resolve_relative_path(item, base) for item in vins["runtime_libraries"]
            ]
    return tools


class StudioCalibrationService:
    """Self-contained 4VL calibration coordinator backed by hscalib."""

    def __init__(
        self,
        data_root: str | Path,
        config_path: str | Path | None = None,
        *,
        auto_worker: bool = True,
        host_os: str | None = None,
        host_arch: str | None = None,
    ) -> None:
        self.data_root = Path(data_root).expanduser().resolve()
        self.data_root.mkdir(parents=True, exist_ok=True)
        self.store = Store(self.data_root / "workbench")
        self.config_path = (
            Path(config_path).expanduser().resolve()
            if config_path
            else (self.data_root / "studio-calibration-config.json")
        )
        self._lock = threading.RLock()
        self._settings: dict = {}
        self._tools: dict = {}
        self._profile: dict = {}
        self._b_config_path: Path = DEFAULT_B_CONFIG_PATH
        self._worker_process: subprocess.Popen | None = None
        self.runtime = SolverRuntimeManager(self.data_root, host_os=host_os, host_arch=host_arch)
        self._runtime_cache: tuple[float, dict] | None = None
        self.reload_config()
        if auto_worker:
            self.ensure_worker()

    def ensure_worker(self) -> None:
        if self._worker_process is not None and self._worker_process.poll() is None:
            return
        if worker_locked(self.store):
            return
        env = os.environ.copy()
        env["PYTHONPATH"] = str(BUNDLE_ROOT)
        with (self.data_root / "worker.log").open("ab") as log:
            self._worker_process = subprocess.Popen(
                [sys.executable, "-m", "hscalib", "worker", "--data", str(self.store.root)],
                cwd=str(BUNDLE_ROOT),
                env=env,
                stdout=log,
                stderr=subprocess.STDOUT,
                start_new_session=True,
            )

    def _default_settings(self) -> dict:
        env_tools = os.environ.get("ORBVI_CALIBRATION_TOOLS_FILE", "").strip()
        if not env_tools:
            staged_tools = BUNDLE_ROOT / "stage" / "tools.json"
            if staged_tools.is_file():
                env_tools = str(staged_tools)
        env_profile = os.environ.get("ORBVI_CALIBRATION_PROFILE_FILE", "").strip()
        env_b_config = os.environ.get("ORBVI_CALIBRATION_B_CONFIG_FILE", "").strip()
        return {
            "tools_file": env_tools,
            "profile_file": env_profile or str(DEFAULT_PROFILE_PATH),
            "b_config_file": env_b_config or str(DEFAULT_B_CONFIG_PATH),
            "vins_board_dir": DEFAULT_BOARD_VINS_DIR,
            "vins_ssh_user": "orbvi",
            "vins_ssh_port": 22,
            "tools_inline": {},
            "docker_images": {},
        }

    def _apply_imported_docker_images(self, tools: dict, docker_images: dict) -> None:
        """Wire imported offline Docker image IDs into tools.tools when Docker mode applies."""
        if not isinstance(docker_images, dict) or not docker_images:
            return
        tool_entries = tools.setdefault("tools", {})
        if not isinstance(tool_entries, dict):
            return
        prefer_native = self.runtime.host_os == "linux"
        fast_script = str((BUNDLE_ROOT / "scripts" / "fast_container.py").resolve())
        kalibr_script = str((BUNDLE_ROOT / "scripts" / "kalibr_container.py").resolve())

        fast_img = docker_images.get("fast")
        if isinstance(fast_img, dict) and fast_img.get("id"):
            fast_native = prefer_native and all(
                _is_native_command_ready((tool_entries.get(kind) or {}).get("command"))
                for kind in SOLVER_GROUPS["fast"]
            )
            if not fast_native:
                img_id = str(fast_img["id"])
                rev = str(fast_img.get("tag") or img_id[:19])
                tool_entries["extract_b"] = {
                    "command": [sys.executable, fast_script, "--image", img_id, "--mode", "extract"],
                    "revision": rev,
                }
                tool_entries["solve_b"] = {
                    "command": [sys.executable, fast_script, "--image", img_id, "--mode", "solve"],
                    "revision": rev,
                }

        kalibr_img = docker_images.get("kalibr")
        if isinstance(kalibr_img, dict) and kalibr_img.get("id"):
            kalibr_native = prefer_native and all(
                _is_native_command_ready((tool_entries.get(kind) or {}).get("command"))
                for kind in SOLVER_GROUPS["kalibr"]
            )
            if not kalibr_native:
                img_id = str(kalibr_img["id"])
                rev = str(kalibr_img.get("tag") or img_id[:19])
                tool_entries["export_vins"] = {
                    "command": [sys.executable, kalibr_script, "--image", img_id, "--mode", "export"],
                    "revision": rev,
                }
                tool_entries["solve_vins"] = {
                    "command": [sys.executable, kalibr_script, "--image", img_id, "--mode", "solve"],
                    "revision": rev,
                }

    def reload_config(self) -> None:
        with self._lock:
            settings = self._default_settings()
            if self.config_path.is_file():
                try:
                    loaded = read_json(self.config_path)
                    if isinstance(loaded, dict):
                        settings.update(loaded)
                except (OSError, ValueError):
                    pass
            self._settings = settings

            profile_path = Path(settings.get("profile_file") or DEFAULT_PROFILE_PATH).expanduser()
            self._profile = read_json(profile_path) if profile_path.is_file() else read_json(DEFAULT_PROFILE_PATH)

            b_cfg = Path(settings.get("b_config_file") or DEFAULT_B_CONFIG_PATH).expanduser()
            self._b_config_path = b_cfg if b_cfg.is_file() else DEFAULT_B_CONFIG_PATH

            raw_tools: dict = {}
            tools_base = BUNDLE_ROOT
            tools_file = (settings.get("tools_file") or "").strip()
            if not tools_file:
                staged_tools = BUNDLE_ROOT / "stage" / "tools.json"
                if staged_tools.is_file():
                    tools_file = str(staged_tools)
                    settings["tools_file"] = tools_file
            if tools_file:
                candidate = Path(tools_file).expanduser()
                if candidate.is_file():
                    raw_tools = read_json(candidate)
                    tools_base = candidate.resolve().parent
            inline_tools = settings.get("tools_inline")
            if isinstance(inline_tools, dict) and inline_tools:
                merged = copy.deepcopy(raw_tools)
                for key, value in inline_tools.items():
                    if isinstance(value, dict) and isinstance(merged.get(key), dict):
                        merged[key] = {**merged[key], **value}
                    else:
                        merged[key] = copy.deepcopy(value)
                raw_tools = merged
            normalized = _normalize_tools_config(raw_tools, tools_base, self.data_root)
            self._apply_imported_docker_images(normalized, settings.get("docker_images") or {})
            self._tools = normalized
            self._runtime_cache = None

    def get_config(self) -> dict:
        with self._lock:
            return {
                "config_path": str(self.config_path),
                "data_root": str(self.data_root),
                "tools_file": self._settings.get("tools_file", ""),
                "profile_file": self._settings.get("profile_file", str(DEFAULT_PROFILE_PATH)),
                "b_config_file": str(self._b_config_path),
                "vins_board_dir": self._settings.get("vins_board_dir", DEFAULT_BOARD_VINS_DIR),
                "vins_ssh_user": self._settings.get("vins_ssh_user", "orbvi"),
                "vins_ssh_port": self._settings.get("vins_ssh_port", 22),
                "tools_inline": copy.deepcopy(self._settings.get("tools_inline", {})),
            }

    def update_config(self, patch: dict) -> dict:
        _require(isinstance(patch, dict), "配置参数必须为 JSON 对象")
        with self._lock:
            updated = copy.deepcopy(self._settings)
            for key in ("tools_file", "profile_file", "b_config_file", "vins_board_dir", "vins_ssh_user"):
                if key in patch:
                    val = patch[key]
                    _require(isinstance(val, str), f"{key} 必须为字符串")
                    updated[key] = val.strip()
            if "vins_ssh_port" in patch:
                port = patch["vins_ssh_port"]
                _require(isinstance(port, int) and not isinstance(port, bool) and 1 <= port <= 65535, "SSH 端口无效")
                updated["vins_ssh_port"] = port
            if "tools_inline" in patch:
                _require(isinstance(patch["tools_inline"], dict), "tools_inline 必须为对象")
                updated["tools_inline"] = patch["tools_inline"]
            self.config_path.parent.mkdir(parents=True, exist_ok=True)
            write_json(self.config_path, updated)
            self.reload_config()
            return self.get_config()

    def _bind_docker_images(self, bindings: dict[str, dict]) -> None:
        """Persist imported offline Docker image IDs and reload tool commands."""
        if not bindings:
            return
        with self._lock:
            updated = copy.deepcopy(self._settings)
            existing = updated.get("docker_images")
            docker_images = copy.deepcopy(existing) if isinstance(existing, dict) else {}
            for role, info in bindings.items():
                if role in ("fast", "kalibr") and isinstance(info, dict) and info.get("id"):
                    docker_images[role] = copy.deepcopy(info)
            updated["docker_images"] = docker_images
            self.config_path.parent.mkdir(parents=True, exist_ok=True)
            write_json(self.config_path, updated)
            self.reload_config()

    def runtime_check(self, *, force: bool = False) -> dict:
        with self._lock:
            now_mono = time.monotonic()
            if not force and self._runtime_cache is not None:
                cached_at, cached_payload = self._runtime_cache
                if now_mono - cached_at < 3.0:
                    return {**cached_payload, "active_import": self.runtime.latest_import_job()}
            payload = self.runtime.check(self._tools, self._settings.get("docker_images"))
            self._runtime_cache = (now_mono, payload)
            return payload

    def start_docker(self) -> dict:
        result = self.runtime.start_docker()
        with self._lock:
            self._runtime_cache = None
        return result

    def import_offline_image(self, data: dict) -> dict:
        _require(isinstance(data, dict), "请求参数必须为 JSON 对象")
        archive_path = data.get("archive_path", "")
        target = data.get("target", "auto")
        job = self.runtime.start_offline_import(
            archive_path,
            target=target,
            on_loaded=self._bind_docker_images,
        )
        with self._lock:
            self._runtime_cache = None
        return job

    def get_import_job(self, ident: str) -> dict:
        return self.runtime.get_import_job(ident)

    def shutdown(self) -> None:
        self.runtime.cleanup_containers()
        proc = self._worker_process
        if proc is not None and proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=5)
            except (OSError, subprocess.SubprocessError):
                try:
                    proc.kill()
                except OSError:
                    pass

    def _tool_readiness(self, runtime_status: dict | None = None) -> dict:
        tools: dict[str, dict] = {}
        solvers = (runtime_status or {}).get("solvers") or {}
        role_by_kind = {
            "extract_b": "fast",
            "solve_b": "fast",
            "export_vins": "kalibr",
            "solve_vins": "kalibr",
        }
        for kind in ALL_TOOL_KINDS:
            try:
                snap = tool_snapshot(self._tools, kind)
                tools[kind] = {"available": True, "revision": snap.get("revision", "")}
            except (ValueError, OSError, KeyError, TypeError) as error:
                tools[kind] = {"available": False, "error": str(error)}

            role = role_by_kind.get(kind)
            solver = solvers.get(role) if role else None
            if isinstance(solver, dict) and solver.get("backend") == "docker" and not solver.get("ready"):
                tools[kind] = {
                    "available": False,
                    "error": solver.get("error") or tools[kind].get("error") or "Docker 求解环境未就绪",
                }

        install_cfg = self._tools.get("installation")
        if not isinstance(install_cfg, dict) or not install_cfg.get("helper"):
            tools["installation"] = {"available": False, "error": "尚未配置 SDK 标定安装工具 (installation.helper)"}
        else:
            missing = []
            for key, label in (
                ("helper", "SDK 安装工具"),
                ("format_dir", "格式校验目录"),
                ("factory_imu", "厂家 IMU 文件"),
            ):
                val = install_cfg.get(key)
                if not val or not Path(val).exists():
                    missing.append(label)
            if missing:
                tools["installation"] = {"available": False, "error": "缺少：" + "、".join(missing)}
            else:
                tools["installation"] = {"available": True, "helper": install_cfg["helper"]}
        return tools

    def status(self) -> dict:
        with self._lock:
            runtime_status = self.runtime_check(force=False)
            tools = self._tool_readiness(runtime_status)
            return {
                "service": "orbvi-studio-calibration",
                "version": "1.0.0",
                "host_platform": f"{platform.system()} / {platform.machine()}",
                "worker_ready": worker_locked(self.store),
                "data_root": str(self.data_root),
                "config_path": str(self.config_path),
                "profile": self._profile,
                "runtime": runtime_status,
                "tools": tools,
                "config": self.get_config(),
            }

    def _list_device_jobs(self, sn: str) -> list[dict]:
        with self.store.connect() as db:
            rows = db.execute(
                "SELECT * FROM jobs WHERE sn=? ORDER BY created DESC LIMIT 200",
                (sn,),
            ).fetchall()
            return [self.store.decode(row) for row in rows]

    def _vins_quality(self, job: dict) -> dict:
        result = job.get("result") or {}
        metrics = result.get("metrics") or (result.get("report") or {}).get("metrics") or []
        return evaluate_vins(metrics, self.store.directory(job["id"]) / "output")

    def _require_vins_export(self, job: dict) -> None:
        quality = self._vins_quality(job)
        _require(
            not quality["blocked"],
            f"VINS 有 {quality['failed_count']} 项不合格，请重新标定后再导出配置或写入板端",
        )

    def _job_snapshot(self, job: dict, frozen_id: str | None = None) -> dict:
        directory = self.store.directory(job["id"])
        snap = {
            "id": job["id"],
            "kind": job["kind"],
            "sn": job["sn"],
            "status": job["status"],
            "created": job["created"],
            "updated": job["updated"],
            "error": job.get("error"),
            "result": job.get("result"),
            "parameters": job["request"].get("parameters", {}),
            "b_target": job["request"].get("b_target"),
            "capture_job_id": job["request"].get("capture_dependency", {}).get("job_id"),
            "a_job_id": job["request"].get("a_dependency", {}).get("job_id"),
            "pair_id": job["request"].get("parameters", {}).get("pair_id"),
        }
        progress_file = directory / (
            "capture-progress.json" if job["kind"].startswith("capture_") else "solve-progress.json"
        )
        if progress_file.is_file():
            try:
                progress = read_json(progress_file)
                if job["status"] == "running" and progress.get("phase_started_unix_ms"):
                    progress["phase_elapsed_ms"] = max(
                        0, round(time.time() * 1000 - progress["phase_started_unix_ms"])
                    )
                snap["progress"] = progress
            except (OSError, ValueError):
                pass
        if job["kind"] == "solve_a":
            snap["frozen"] = job["id"] == frozen_id
        if job["kind"] == "solve_b" and self._tools.get("installation"):
            try:
                snap["installations"] = list_archives(self._tools["installation"], job["id"])
            except (OSError, ValueError):
                snap["installations"] = []
        if job["kind"] == "solve_vins":
            snap["board_write"] = load_vins_board_receipt(directory)
            if job["status"] == "succeeded":
                snap["vins_quality"] = self._vins_quality(job)
        return snap

    def device_state(self, sn: str) -> dict:
        _require(isinstance(sn, str) and len(sn.strip()) > 0, "请提供设备 SN")
        sn = sn.strip()
        with self._lock:
            frozen = self.store.frozen_a(sn, "4VL")
            frozen_id = frozen["job_id"] if frozen else None
            raw_jobs = self._list_device_jobs(sn)
            jobs = [self._job_snapshot(job, frozen_id) for job in raw_jobs]

            active_capture = next(
                (j for j in jobs if j["kind"].startswith("capture_") and j["status"] in ("queued", "running")),
                None,
            )
            active_offline = next(
                (j for j in jobs if not j["kind"].startswith("capture_") and j["status"] in ("queued", "running")),
                None,
            )

            # Build 4x3 Station B position matrix bound to current frozen A
            b_positions: dict[str, dict] = {}
            if frozen_id:
                for job in jobs:
                    if (
                        job["kind"] == "extract_b"
                        and job["status"] == "succeeded"
                        and (job.get("result") or {}).get("extraction_complete")
                        and job.get("a_job_id") == frozen_id
                        and isinstance(job.get("b_target"), dict)
                    ):
                        cam = job["b_target"].get("camera_index")
                        ang = job["b_target"].get("angle_index")
                        key = f"{cam}-{ang}"
                        if key not in b_positions:
                            b_positions[key] = job

            # Build 4-direction VINS summary bound to current frozen A
            vins_directions: dict[str, dict] = {}
            for pair in VINS_PAIRS:
                pid = pair["pair_id"]
                capture = next(
                    (
                        j
                        for j in jobs
                        if j["kind"] == "capture_vins"
                        and j.get("a_job_id") == frozen_id
                        and j.get("pair_id") == pid
                        and j["status"] == "succeeded"
                        and (j.get("result") or {}).get("capture_complete")
                    ),
                    None,
                )
                export = next(
                    (
                        j
                        for j in jobs
                        if j["kind"] == "export_vins"
                        and j.get("a_job_id") == frozen_id
                        and j.get("pair_id") == pid
                        and j["status"] == "succeeded"
                        and (j.get("result") or {}).get("export_complete")
                    ),
                    None,
                )
                vins_directions[str(pid)] = {
                    **pair,
                    "latest_capture": capture,
                    "latest_export": export,
                }

            latest_solve_a = next((j for j in jobs if j["kind"] == "solve_a"), None)
            latest_capture_a = next(
                (j for j in jobs if j["kind"] == "capture_a" and j["status"] == "succeeded" and (j.get("result") or {}).get("capture_complete")),
                None,
            )
            latest_solve_b = next(
                (j for j in jobs if j["kind"] == "solve_b" and (not frozen_id or j.get("a_job_id") == frozen_id)),
                None,
            )
            latest_solve_vins = next(
                (j for j in jobs if j["kind"] == "solve_vins" and (not frozen_id or j.get("a_job_id") == frozen_id)),
                None,
            )

            runtime_status = self.runtime_check(force=False)
            return {
                "sn": sn,
                "worker_ready": worker_locked(self.store),
                "profile": self._profile,
                "runtime": runtime_status,
                "tools": self._tool_readiness(runtime_status),
                "frozen_a": frozen,
                "active_capture": active_capture,
                "active_offline": active_offline,
                "camera_a": {
                    "latest_capture": latest_capture_a,
                    "latest_solve": latest_solve_a,
                },
                "camera_b": {
                    "positions": b_positions,
                    "completed_count": len(b_positions),
                    "required_count": self._profile.get("b", {}).get("required_positions", 12),
                    "latest_solve": latest_solve_b,
                },
                "vins": {
                    "frozen_a": frozen,
                    "directions": vins_directions,
                    "exported_count": sum(1 for item in vins_directions.values() if item["latest_export"] is not None),
                    "latest_solve": latest_solve_vins,
                },
                "jobs": jobs[:50],
            }

    # --- Station A ---

    def start_capture_a(self, data: dict) -> dict:
        with self._lock:
            _require(data.get("board_confirmed") is True, "请先核对实物棋盘尺寸（内角点与格长）")
            a_cfg = self._profile["a"]
            payload = {
                "kind": "capture_a",
                "model": "4VL",
                "sn": data.get("sn", ""),
                "host": data.get("host", ""),
                "port": data.get("port", 18088),
                "duration_sec": 0,
                "start_in_preview": True,
                "columns": a_cfg["columns"],
                "rows": a_cfg["rows"],
                "square_mm": a_cfg["square_mm"],
                "max_skew_ns": a_cfg.get("max_skew_ns", 0),
                "allow_stream_gaps": data.get("allow_stream_gaps", True),
            }
            if data.get("supplement_of"):
                payload["supplement_of"] = data["supplement_of"]
            job = create_job(self.store, self._tools, payload, defer_preparation=True)
            return self._job_snapshot(job)

    def start_solve_a(self, data: dict) -> dict:
        with self._lock:
            a_cfg = self._profile["a"]
            payload = {
                "kind": "solve_a",
                "model": "4VL",
                "sn": data.get("sn", ""),
                "capture_job_id": data.get("capture_job_id"),
                "columns": a_cfg["columns"],
                "rows": a_cfg["rows"],
                "square_mm": a_cfg["square_mm"],
                "max_skew_ns": a_cfg.get("max_skew_ns", 0),
                "clock": data.get("clock", a_cfg.get("clock", "realtime")),
                "max_images": a_cfg.get("max_images", 400),
                "select_samples": data.get("select_samples", True),
            }
            job = create_job(self.store, self._tools, payload, defer_preparation=True)
            return self._job_snapshot(job)

    def confirm_a(self, data: dict) -> dict:
        with self._lock:
            ident = job_id(data.get("job_id", ""))
            frozen = freeze_a(self.store, ident)
            return {"frozen_a": frozen}

    # --- Station B ---

    def start_capture_b(self, data: dict) -> dict:
        with self._lock:
            _require(data.get("board_confirmed") is True, "请先核对 B 标定板尺寸")
            _require(data.get("static_position_confirmed") is True, "请确认设备和标定板保持静止")
            selected = b_target(data)
            b_cfg = self._profile["b"]
            payload = {
                "kind": "capture_b",
                "model": "4VL",
                "sn": data.get("sn", ""),
                "host": data.get("host", ""),
                "port": data.get("port", 18088),
                "duration_sec": b_cfg.get("duration_sec", 6),
                "start_in_preview": True,
                "allow_stream_gaps": data.get("allow_stream_gaps", True),
                **selected,
            }
            job = create_job(self.store, self._tools, payload, defer_preparation=True)
            return self._job_snapshot(job)

    def start_extract_b(self, data: dict) -> dict:
        with self._lock:
            _require(data.get("board_confirmed") is True, "请确认 B 标定板尺寸已核对")
            _require(data.get("static_position_confirmed") is True, "请确认本段录制为单一静止停位")
            selected = b_target(data)
            sn = data.get("sn", "")
            a_id = data.get("a_job_id")
            if not a_id:
                frozen = self.store.frozen_a(sn, "4VL")
                _require(frozen is not None, "请先完成并确认相机标定（A）")
                a_id = frozen["job_id"]
            b_cfg = self._profile["b"]
            payload = {
                "kind": "extract_b",
                "model": "4VL",
                "sn": sn,
                "capture_job_id": data.get("capture_job_id"),
                "a_job_id": a_id,
                "extraction_config_path": str(self._b_config_path),
                "max_skew_ns": b_cfg.get("max_skew_ns", 1_000_000),
                "static_position_confirmed": True,
                "board_dimensions_confirmed": True,
                **selected,
            }
            job = create_job(self.store, self._tools, payload, defer_preparation=True)
            return self._job_snapshot(job)

    def start_solve_b(self, data: dict) -> dict:
        with self._lock:
            sn = data.get("sn", "")
            a_id = data.get("a_job_id")
            if not a_id:
                frozen = self.store.frozen_a(sn, "4VL")
                _require(frozen is not None, "请先完成并确认相机标定（A）")
                a_id = frozen["job_id"]
            scene_ids = data.get("scene_job_ids", [])
            _require(
                isinstance(scene_ids, list) and len(scene_ids) == 12 and len(set(scene_ids)) == 12,
                "请选择四路相机各 3 个角度，共 12 个有效停位",
            )
            payload = {
                "kind": "solve_b",
                "model": "4VL",
                "sn": sn,
                "a_job_id": a_id,
                "scene_job_ids": scene_ids,
                "b_camera_workflow": True,
            }
            job = create_job(self.store, self._tools, payload, defer_preparation=True)
            return self._job_snapshot(job)

    def prepare_b_installation(self, data: dict) -> dict:
        with self._lock:
            settings = self._tools.get("installation")
            _require(bool(settings and settings.get("helper")), "尚未配置 SDK 标定安装工具 (installation)")
            b_id = job_id(data.get("b_job_id", ""))
            host = data.get("host", "")
            port = data.get("port", 18088)
            _require(isinstance(host, str) and bool(host.strip()), "请提供 4VL 设备地址")
            _require(isinstance(port, int) and not isinstance(port, bool) and 1 <= port <= 65535, "设备端口无效")
            directory, receipt = prepare_install(self.store, settings, b_id, host.strip(), port)
            return {**receipt, "archive": str(directory), "state": "prepared"}

    def launch_b_installation(self, install_id: str, data: dict) -> dict:
        with self._lock:
            _require(data.get("installation_confirmed") is True, "请勾选确认将本次标定参数写入板子")
            settings = self._tools.get("installation")
            _require(bool(settings and settings.get("helper")), "尚未配置 SDK 标定安装工具")
            ident = job_id(install_id)
            state = archive_status(settings, ident)
            _require(state["state"] == "prepared", f"当前安装包状态为 {state['state']}，不能重复执行写入")
            return launch_install(self.store, settings, ident)

    def get_installation_status(self, install_id: str) -> dict:
        with self._lock:
            settings = self._tools.get("installation")
            _require(bool(settings), "尚未配置 SDK 标定安装工具")
            return archive_status(settings, job_id(install_id))

    def installation_export_path(self, install_id: str, filename: str = "board-files.zip") -> Path:
        with self._lock:
            settings = self._tools.get("installation")
            _require(bool(settings), "尚未配置 SDK 标定安装工具")
            directory = archive_directory(settings, job_id(install_id))
            allowed = {
                "board-files.zip",
                "package.json",
                "receipt.json",
                "files/camera_config.yaml",
                "files/orbvi_calibration_master.json",
            }
            _require(filename in allowed, "请求的导出文件不在允许列表中")
            path = directory / filename
            _require(
                path.is_file()
                and not path.is_symlink()
                and path.resolve().is_relative_to(directory.resolve()),
                "导出文件不存在",
            )
            return path

    # --- VINS ---

    def start_capture_vins(self, data: dict) -> dict:
        with self._lock:
            _require(data.get("board_confirmed") is True, "请先核对 VINS 标定棋盘尺寸")
            sn = data.get("sn", "")
            a_id = data.get("a_job_id")
            if not a_id:
                frozen = self.store.frozen_a(sn, "4VL")
                _require(frozen is not None, "当前设备尚无已确认的相机标定（A），请先完成并确认相机标定 A")
                a_id = frozen["job_id"]
            a_cfg = self._profile["a"]
            payload = {
                "kind": "capture_vins",
                "model": "4VL",
                "sn": sn,
                "a_job_id": a_id,
                "host": data.get("host", ""),
                "port": data.get("port", 18088),
                "pair_id": data.get("pair_id"),
                "columns": a_cfg["columns"],
                "rows": a_cfg["rows"],
                "square_mm": a_cfg["square_mm"],
                "duration_sec": data.get("duration_sec", 600),
                "start_in_preview": True,
                "allow_stream_gaps": data.get("allow_stream_gaps", True),
                "timing_confirmed": data.get("timing_confirmed", False),
                "clock": data.get("clock", a_cfg.get("clock", "realtime")),
                "camera_timestamp_semantics": data.get("camera_timestamp_semantics", "exposure_midpoint"),
                "fixed_exposure_confirmed": data.get("fixed_exposure_confirmed", False),
                "exposure_ns_by_role": data.get("exposure_ns_by_role", {}),
            }
            job = create_job(self.store, self._tools, payload, defer_preparation=True)
            return self._job_snapshot(job)

    def start_export_vins(self, data: dict) -> dict:
        with self._lock:
            payload = {
                "kind": "export_vins",
                "model": "4VL",
                "sn": data.get("sn", ""),
                "capture_job_id": data.get("capture_job_id"),
            }
            job = create_job(self.store, self._tools, payload, defer_preparation=True)
            return self._job_snapshot(job)

    def start_solve_vins(self, data: dict) -> dict:
        with self._lock:
            payload = {
                "kind": "solve_vins",
                "model": "4VL",
                "sn": data.get("sn", ""),
                "export_job_ids": data.get("export_job_ids", []),
            }
            job = create_job(self.store, self._tools, payload, defer_preparation=True)
            return self._job_snapshot(job)

    def write_vins_board(self, data: dict) -> dict:
        with self._lock:
            _require(data.get("overwrite_without_backup") is True, "写入方式已更新，请刷新页面后重试。")
            ident = job_id(data.get("job_id", ""))
            job = self.store.get(ident)
            _require(
                job["kind"] == "solve_vins"
                and job["status"] == "succeeded"
                and (job.get("result") or {}).get("solver_status") == "succeeded",
                "只能写入已成功求解的 VINS 标定结果",
            )
            self._require_vins_export(job)
            host = data.get("host", "")
            ssh_user = data.get("ssh_user") or self._settings.get("vins_ssh_user", "orbvi")
            ssh_port = data.get("ssh_port") or self._settings.get("vins_ssh_port", 22)
            board_dir = data.get("board_dir") or self._settings.get("vins_board_dir", DEFAULT_BOARD_VINS_DIR)
            identity_file = data.get("identity_file") or None
            return write_vins_to_board(
                self.store.directory(ident),
                ident,
                job["sn"],
                host,
                ssh_user=ssh_user,
                ssh_port=ssh_port,
                board_dir=board_dir,
                identity_file=identity_file,
            )

    # --- Job Controls & Live Previews ---

    def record_job(self, ident: str) -> dict:
        ident = job_id(ident)
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            job = self.store.decode(db.execute("SELECT * FROM jobs WHERE id=?", (ident,)).fetchone())
            directory = self.store.directory(ident)
            _require(
                job["kind"].startswith("capture_")
                and job["status"] == "running"
                and not (directory / "stop-requested").exists(),
                "当前任务尚未就绪，不能开始录制",
            )
            (directory / "start-recording").touch(exist_ok=True)
        return {"record_requested": True, "job_id": ident}

    def stop_job(self, ident: str) -> dict:
        ident = job_id(ident)
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            job = self.store.decode(db.execute("SELECT * FROM jobs WHERE id=?", (ident,)).fetchone())
            _require(
                job["kind"].startswith("capture_") and job["status"] in ("queued", "running"),
                "只有排队中或运行中的采集任务可以停止",
            )
            if job["status"] == "queued":
                db.execute(
                    "UPDATE jobs SET status='cancelled', error='采集开始前已取消', updated=? WHERE id=?",
                    (now(), ident),
                )
            else:
                (self.store.directory(ident) / "stop-requested").touch(exist_ok=True)
        return {"stop_requested": True, "job_id": ident}

    def cancel_vins_job(self, ident: str) -> dict:
        ident = job_id(ident)
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            job = self.store.decode(db.execute("SELECT * FROM jobs WHERE id=?", (ident,)).fetchone())
            _require(job["kind"].endswith("_vins") and job["status"] in ("queued", "running"), "只能取消运行中的 VINS 任务")
            if job["status"] == "queued":
                db.execute(
                    "UPDATE jobs SET status='cancelled', error='操作员取消 VINS 任务', updated=? WHERE id=?",
                    (now(), ident),
                )
            else:
                (self.store.directory(ident) / "cancel-requested").touch(exist_ok=True)
                if job["kind"] == "capture_vins":
                    (self.store.directory(ident) / "stop-requested").touch(exist_ok=True)
                else:
                    self.runtime.cleanup_containers(ident)
        return {"cancel_requested": True, "job_id": ident}

    def job_live(self, ident: str) -> dict:
        job = self.store.get(job_id(ident))
        _require(job["kind"].startswith("capture_"), "只有采集任务支持实时画面")
        raw_preview = preview_snapshot(self.store, job)
        for frame in raw_preview.get("frames", {}).values():
            frame["url"] = f"/api/calibration/jobs/{job['id']}/preview/{frame['file']}"

        payload: dict = {
            "job_id": job["id"],
            "kind": job["kind"],
            "status": job["status"],
            "preview": raw_preview,
        }
        if job["kind"] == "capture_a" and job["request"].get("parameters", {}).get("guidance"):
            live_g = guidance.live_snapshot(self.store, job)
            for view in live_g.get("latest", {}).values():
                if view.get("file"):
                    view["url"] = f"/api/calibration/jobs/{job['id']}/guidance/{view['file']}"
            payload["guidance"] = live_g
        if job["kind"] == "capture_vins":
            stereo = vins_preview_snapshot(self.store, job)
            for frame in stereo.get("frames", {}).values():
                frame["url"] = f"/api/calibration/jobs/{job['id']}/vins-preview/{frame['file']}"
            stereo["ready_for_record"] = bool(
                job["status"] == "running"
                and raw_preview.get("phase") == "preview"
                and not stereo.get("error")
                and not raw_preview.get("error")
                and all(raw_preview["frames"].get(role, {}).get("state") == "live" for role in ROLES)
                and all(stereo["frames"].get(side, {}).get("state") == "live" for side in ("left", "right"))
            )
            payload["vins_preview"] = stereo
        return payload

    def job_guidance(self, ident: str) -> dict:
        job = self.store.get(job_id(ident))
        _require(job["kind"] == "capture_a", "只有相机标定 A 采集支持覆盖引导")
        snap = guidance.snapshot(self.store, job)
        for view in snap.get("latest", {}).values():
            if view.get("file"):
                view["url"] = f"/api/calibration/jobs/{job['id']}/guidance/{view['file']}"
        return snap

    def job_log(self, ident: str) -> bytes:
        job = self.store.get(job_id(ident))
        file = self.store.directory(job["id"]) / "solver.log"
        if not file.is_file():
            return b""
        with file.open("rb") as stream:
            stream.seek(max(0, file.stat().st_size - 96 * 1024))
            return stream.read()

    def job_image_path(self, ident: str, bucket: str, filename: str) -> Path:
        job = self.store.get(job_id(ident))
        directory = self.store.directory(job["id"])
        if bucket == "preview":
            return preview_image_path(directory, filename)
        if bucket == "guidance":
            return guidance.image_path(directory / "guidance", filename)
        if bucket == "vins-preview":
            return vins_preview_image_path(directory, filename)
        raise KeyError("未知图片路径")

    def export_a_zip_bytes(self, ident: str) -> tuple[str, bytes]:
        job = self.store.get(job_id(ident))
        _require(
            job["kind"] == "solve_a" and job["status"] == "succeeded",
            "只有成功求解的相机标定 A 可以导出",
        )
        out = self.store.directory(job["id"]) / "output"
        files = ("camera_config.yaml", "tscm_report.json", "fisheye_result.json", "mcap_input.json")
        buf = io.BytesIO()
        with ZipFile(buf, "w", compression=ZIP_DEFLATED) as archive:
            for name in files:
                path = out / name
                if path.is_file() and not path.is_symlink():
                    archive.write(path, f"{job['sn']}-camera-a/{name}")
        return f"{job['sn']}-camera-a-calibration.zip", buf.getvalue()

    def export_vins_path(self, ident: str, filename: str = "fisheye_8s-experimental.zip") -> Path:
        job = self.store.get(job_id(ident))
        _require(job["kind"] == "solve_vins" and job["status"] == "succeeded", "VINS 尚未求解完成")
        _require(filename in ("fisheye_8s-experimental.zip", "vins-report.json"), "不支持的 VINS 导出文件")
        if filename == "fisheye_8s-experimental.zip":
            self._require_vins_export(job)
        out = self.store.directory(job["id"]) / "output"
        path = out / filename
        _require(
            path.is_file() and not path.is_symlink() and path.resolve().is_relative_to(out.resolve()),
            "VINS 导出文件不存在",
        )
        return path
