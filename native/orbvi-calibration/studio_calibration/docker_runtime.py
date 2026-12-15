# SPDX-License-Identifier: MPL-2.0
"""Automatic solver runtime preflight and offline Docker image import manager.

Solver selection policy (automatic, non-selectable):
- Ubuntu / Linux: prefer native host solver tools when available; fall back to local Docker.
- macOS / Windows: always use local Docker.
Docker images are imported strictly from offline archives (`docker load`); online pulls are disabled.
"""

from __future__ import annotations

import json
import os
import platform
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Callable

from hscalib.docker_tools import (
    cleanup_managed_containers,
    docker_command,
    docker_env,
    find_docker_executable,
)

SUPPORTED_ARCHIVE_SUFFIXES = (".tar", ".tar.gz", ".tgz", ".tar.bz2", ".tar.xz", ".tar.zst")
MIN_RECOMMENDED_MEMORY_GB = 8.0
SOLVER_GROUPS: dict[str, tuple[str, ...]] = {
    "fast": ("extract_b", "solve_b"),
    "kalibr": ("export_vins", "solve_vins"),
}
IMAGE_PLACEHOLDER_PREFIX = "sha256:REPLACE_"


def normalize_arch(raw: str | None) -> str:
    value = (raw or "").strip().lower()
    if value in ("arm64", "aarch64"):
        return "arm64"
    if value in ("x86_64", "amd64", "x64"):
        return "amd64"
    return value or "unknown"


def normalize_os(raw: str | None = None) -> str:
    value = (raw or platform.system()).strip().lower()
    if value.startswith("darwin") or value == "macos":
        return "darwin"
    if value.startswith("win"):
        return "windows"
    if value.startswith("linux"):
        return "linux"
    return value or "unknown"


def _is_docker_command(command: list[str] | None) -> bool:
    if not isinstance(command, list) or not command:
        return False
    joined = " ".join(str(part) for part in command).lower()
    return (
        "fast_container.py" in joined
        or "kalibr_container.py" in joined
        or Path(str(command[0])).name.lower() in ("docker", "docker.exe")
    )


def _extract_image_arg(command: list[str] | None) -> str | None:
    if not isinstance(command, list):
        return None
    for index, token in enumerate(command):
        if token == "--image" and index + 1 < len(command):
            value = str(command[index + 1]).strip()
            if value and not value.startswith(IMAGE_PLACEHOLDER_PREFIX):
                return value
    return None


def _is_native_command_ready(command: list[str] | None) -> bool:
    if not isinstance(command, list) or not command or _is_docker_command(command):
        return False
    exe = shutil.which(command[0])
    if not exe:
        return False
    for token in command[1:]:
        if isinstance(token, str) and (token.endswith(".py") or token.endswith(".sh")) and not token.startswith("-"):
            candidate = Path(token)
            if candidate.is_absolute() and not candidate.is_file():
                return False
    return True


def _is_supported_archive(path: Path) -> bool:
    name = path.name.lower()
    return any(name.endswith(suffix) for suffix in SUPPORTED_ARCHIVE_SUFFIXES)


def _parse_loaded_refs(output: str) -> list[str]:
    refs: list[str] = []
    for line in output.splitlines():
        match = re.search(r"Loaded image(?: ID)?:\s*(\S+)", line)
        if match:
            ref = match.group(1).strip()
            if ref and ref not in refs:
                refs.append(ref)
    return refs


def _classify_image_roles(image_info: dict[str, Any], target: str) -> list[str]:
    if target in ("fast", "kalibr"):
        return [target]
    labels = image_info.get("labels") or {}
    label_role = str(labels.get("orbvi.calib.role", "")).strip().lower()
    if label_role == "all" or label_role == "both":
        return ["fast", "kalibr"]
    if label_role in ("fast", "kalibr"):
        return [label_role]

    tags_text = " ".join(image_info.get("tags") or []).lower()
    roles: list[str] = []
    if any(token in tags_text for token in ("fast-calib", "fast_calib", "orbvi-fast", "/fast:", "fast:")):
        roles.append("fast")
    if any(token in tags_text for token in ("kalibr", "vins", "orbvi-kalibr")):
        roles.append("kalibr")
    if not roles and any(token in tags_text for token in ("calib-solver", "orbvi-calib", "4vl-solver")):
        roles = ["fast", "kalibr"]
    return roles


def _check_mount_dir_ready(data_root: Path) -> tuple[bool, str | None]:
    try:
        data_root.mkdir(parents=True, exist_ok=True)
        probe = data_root / f".runtime-write-probe-{os.getpid()}"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink(missing_ok=True)
        return True, None
    except OSError as error:
        return False, f"数据目录不可写：{error}"


class SolverRuntimeManager:
    """Checks automatic native/Docker solver readiness and manages offline image imports."""

    def __init__(
        self,
        data_root: Path,
        *,
        host_os: str | None = None,
        host_arch: str | None = None,
    ) -> None:
        self.data_root = data_root
        self.host_os = normalize_os(host_os)
        self.host_arch = normalize_arch(host_arch or platform.machine())
        self._lock = threading.RLock()
        self._import_jobs: dict[str, dict[str, Any]] = {}

    def _run_docker(self, args: list[str], *, timeout: int = 15) -> subprocess.CompletedProcess[str]:
        docker_bin = find_docker_executable()
        if not docker_bin:
            raise FileNotFoundError("未检测到 Docker CLI")
        return subprocess.run(
            docker_command(args, executable=docker_bin),
            capture_output=True,
            text=True,
            timeout=timeout,
            env=docker_env(),
            check=False,
        )

    def _inspect_docker_daemon(self) -> dict[str, Any]:
        docker_bin = find_docker_executable()
        mount_ready, mount_error = _check_mount_dir_ready(self.data_root)
        info: dict[str, Any] = {
            "installed": bool(docker_bin),
            "executable": docker_bin or "",
            "daemon_running": False,
            "server_version": "",
            "architecture": "",
            "memory_gb": None,
            "memory_sufficient": None,
            "recommended_memory_gb": MIN_RECOMMENDED_MEMORY_GB,
            "mount_ready": mount_ready,
            "mount_error": mount_error,
            "error": None,
        }
        if not docker_bin:
            info["error"] = "本机未安装 Docker"
            return info

        try:
            proc = self._run_docker(["info", "--format", "{{json .}}"], timeout=8)
        except (OSError, subprocess.SubprocessError) as error:
            info["error"] = f"无法连接 Docker 服务：{error}"
            return info

        if proc.returncode != 0:
            err_text = (proc.stderr or proc.stdout or "").strip()
            info["error"] = "Docker 服务未启动" if not err_text else f"Docker 服务未启动：{err_text.splitlines()[-1]}"
            return info

        try:
            payload = json.loads(proc.stdout.strip() or "{}")
        except ValueError:
            payload = {}

        if isinstance(payload, dict) and payload.get("ServerErrors"):
            errs = payload.get("ServerErrors")
            detail = errs[0] if isinstance(errs, list) and errs else str(errs)
            info["error"] = f"Docker 服务异常：{detail}"
            return info

        mem_bytes = payload.get("MemTotal") if isinstance(payload, dict) else None
        mem_gb = round(mem_bytes / (1024**3), 1) if isinstance(mem_bytes, (int, float)) and mem_bytes > 0 else None
        info["daemon_running"] = True
        info["server_version"] = str(payload.get("ServerVersion") or "") if isinstance(payload, dict) else ""
        info["architecture"] = normalize_arch(payload.get("Architecture")) if isinstance(payload, dict) else ""
        info["memory_gb"] = mem_gb
        if mem_gb is not None:
            info["memory_sufficient"] = mem_gb >= MIN_RECOMMENDED_MEMORY_GB
        return info

    def inspect_image(self, image_ref: str) -> dict[str, Any] | None:
        if not image_ref or image_ref.startswith(IMAGE_PLACEHOLDER_PREFIX):
            return None
        try:
            proc = self._run_docker(["image", "inspect", image_ref], timeout=10)
        except (OSError, subprocess.SubprocessError):
            return None
        if proc.returncode != 0:
            return None
        try:
            items = json.loads(proc.stdout or "[]")
        except ValueError:
            return None
        if not isinstance(items, list) or not items:
            return None
        item = items[0]
        config = item.get("Config") or {}
        labels = config.get("Labels") if isinstance(config, dict) else {}
        return {
            "id": str(item.get("Id") or ""),
            "tags": [str(tag) for tag in (item.get("RepoTags") or []) if tag and tag != "<none>:<none>"],
            "architecture": normalize_arch(item.get("Architecture")),
            "size_bytes": int(item.get("Size") or 0),
            "created": str(item.get("Created") or ""),
            "labels": labels if isinstance(labels, dict) else {},
        }

    def _resolve_configured_image_ref(
        self,
        role: str,
        tools_config: dict[str, Any],
        saved_images: dict[str, Any],
    ) -> tuple[str | None, str]:
        tool_entries = tools_config.get("tools") or {}
        for kind in SOLVER_GROUPS[role]:
            entry = tool_entries.get(kind)
            if isinstance(entry, dict):
                ref = _extract_image_arg(entry.get("command"))
                if ref:
                    return ref, str(entry.get("revision") or "")
        saved = saved_images.get(role)
        if isinstance(saved, dict) and saved.get("id"):
            return str(saved["id"]), str(saved.get("tag") or saved.get("revision") or "")
        return None, ""

    def check(self, tools_config: dict[str, Any], saved_images: dict[str, Any] | None = None) -> dict[str, Any]:
        """Compute full automatic runtime status for FAST (Station B) and Kalibr (VINS)."""
        saved_images = saved_images if isinstance(saved_images, dict) else {}
        tool_entries = tools_config.get("tools") or {}
        prefer_native = self.host_os == "linux"

        # Determine automatic backend per solver group:
        # Linux/Ubuntu prefers native when configured and present; macOS/Windows always use Docker.
        group_modes: dict[str, str] = {}
        for role, kinds in SOLVER_GROUPS.items():
            native_ready = prefer_native and all(
                _is_native_command_ready((tool_entries.get(kind) or {}).get("command"))
                for kind in kinds
            )
            group_modes[role] = "native" if native_ready else "docker"

        docker_needed = any(mode == "docker" for mode in group_modes.values())
        docker_info = self._inspect_docker_daemon() if docker_needed else {
            "installed": bool(find_docker_executable()),
            "executable": find_docker_executable() or "",
            "daemon_running": False,
            "server_version": "",
            "architecture": "",
            "memory_gb": None,
            "memory_sufficient": None,
            "recommended_memory_gb": MIN_RECOMMENDED_MEMORY_GB,
            "mount_ready": True,
            "mount_error": None,
            "error": None,
        }

        solvers: dict[str, dict[str, Any]] = {}
        for role, kinds in SOLVER_GROUPS.items():
            mode = group_modes[role]
            if mode == "native":
                revisions = [
                    str((tool_entries.get(kind) or {}).get("revision") or "native")
                    for kind in kinds
                ]
                solvers[role] = {
                    "role": role,
                    "backend": "native",
                    "ready": True,
                    "revision": " / ".join(dict.fromkeys(revisions)),
                    "image": None,
                    "arch_mismatch": False,
                    "warning": None,
                    "error": None,
                }
                continue

            image_ref, revision = self._resolve_configured_image_ref(role, tools_config, saved_images)
            inspected = self.inspect_image(image_ref) if (docker_info["daemon_running"] and image_ref) else None
            arch_mismatch = bool(
                inspected
                and inspected.get("architecture") not in ("", "unknown")
                and self.host_arch not in ("", "unknown")
                and inspected["architecture"] != self.host_arch
            )

            error: str | None = None
            warning: str | None = None
            if not docker_info["installed"]:
                error = "未检测到 Docker，请先安装 Docker Desktop（macOS 亦可使用 OrbStack）"
            elif not docker_info["daemon_running"]:
                error = docker_info.get("error") or "Docker 服务未启动，请先启动 Docker"
            elif not docker_info["mount_ready"]:
                error = docker_info.get("mount_error") or "标定数据目录不可写"
            elif not image_ref:
                error = (
                    "尚未导入 FAST-Calib2 离线求解镜像"
                    if role == "fast"
                    else "尚未导入 Kalibr (VINS) 离线求解镜像"
                )
            elif not inspected:
                error = f"本机 Docker 中未找到已配置的求解镜像 ({image_ref[:24]}…)，请重新导入离线镜像包"
            else:
                if arch_mismatch:
                    warning = (
                        f"镜像架构 ({inspected['architecture']}) 与本机 ({self.host_arch}) 不一致，"
                        "将通过转译运行，求解速度可能较慢"
                    )
                elif role == "kalibr" and docker_info.get("memory_sufficient") is False:
                    warning = (
                        f"当前 Docker 可用内存为 {docker_info['memory_gb']} GB，"
                        f"Kalibr 求解建议分配 ≥ {int(MIN_RECOMMENDED_MEMORY_GB)} GB 内存"
                    )

            solvers[role] = {
                "role": role,
                "backend": "docker",
                "ready": error is None,
                "revision": revision or ((inspected.get("tags") or [""])[0] if inspected else ""),
                "image": {
                    "id": inspected["id"],
                    "tags": inspected["tags"],
                    "architecture": inspected["architecture"],
                    "size_bytes": inspected["size_bytes"],
                }
                if inspected
                else ({"id": image_ref, "tags": [], "architecture": "unknown", "size_bytes": 0} if image_ref else None),
                "arch_mismatch": arch_mismatch,
                "warning": warning,
                "error": error,
            }

        policy_label = (
            "Ubuntu / Linux 自动优先使用本机原生求解，未部署时回退本机 Docker"
            if prefer_native
            else "macOS / Windows 自动使用本机 Docker（仅支持离线镜像包导入）"
        )
        return {
            "host_os": self.host_os,
            "host_arch": self.host_arch,
            "policy": "linux_native_first" if prefer_native else "local_docker",
            "policy_label": policy_label,
            "offline_import_only": True,
            "supported_archive_extensions": list(SUPPORTED_ARCHIVE_SUFFIXES),
            "docker_needed": docker_needed,
            "docker": docker_info,
            "solvers": solvers,
            "active_import": self.latest_import_job(),
        }

    def start_docker(self) -> dict[str, Any]:
        """Attempt to launch the local Docker Desktop / OrbStack daemon."""
        if self.host_os == "darwin":
            for app_name in ("OrbStack", "Docker"):
                app_path = Path("/Applications") / f"{app_name}.app"
                if app_path.exists():
                    subprocess.Popen(
                        ["open", "-a", app_name],
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                    )
                    return {"started": True, "app": app_name, "message": f"正在启动 {app_name}，请稍候点击重新检测"}
            raise ValueError("未在 /Applications 中找到 Docker Desktop 或 OrbStack，请先安装")
        if self.host_os == "windows":
            program_files = Path(os.environ.get("ProgramFiles", r"C:\Program Files"))
            exe = program_files / "Docker" / "Docker" / "Docker Desktop.exe"
            if exe.is_file():
                subprocess.Popen(
                    [str(exe)],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                return {"started": True, "app": "Docker Desktop", "message": "正在启动 Docker Desktop，请稍候点击重新检测"}
            raise ValueError("未找到 Docker Desktop，请先安装 Docker Desktop 并启用 WSL2")
        raise ValueError("Linux 环境请使用系统服务启动 Docker（如 systemctl start docker）")

    def latest_import_job(self) -> dict[str, Any] | None:
        with self._lock:
            if not self._import_jobs:
                return None
            latest = max(self._import_jobs.values(), key=lambda item: item.get("started_unix_ms", 0))
            return self._snapshot_import_job(latest)

    def get_import_job(self, ident: str) -> dict[str, Any]:
        with self._lock:
            job = self._import_jobs.get(ident)
            if job is None:
                raise KeyError(f"找不到离线镜像导入任务：{ident}")
            return self._snapshot_import_job(job)

    def _snapshot_import_job(self, job: dict[str, Any]) -> dict[str, Any]:
        snap = dict(job)
        if snap["status"] == "running":
            snap["elapsed_ms"] = max(0, round(time.time() * 1000 - snap["started_unix_ms"]))
        return snap

    def start_offline_import(
        self,
        archive_path: str,
        *,
        target: str = "auto",
        on_loaded: Callable[[dict[str, dict[str, Any]]], None] | None = None,
    ) -> dict[str, Any]:
        """Start importing an offline Docker image archive via `docker load`."""
        if not isinstance(archive_path, str) or not archive_path.strip():
            raise ValueError("请选择离线 Docker 镜像包路径")
        if target not in ("auto", "fast", "kalibr"):
            raise ValueError("目标求解器类型无效，应为 auto / fast / kalibr")

        resolved = Path(archive_path.strip()).expanduser().resolve()
        if not resolved.is_file():
            raise FileNotFoundError(f"找不到离线镜像包文件：{resolved}")
        if not _is_supported_archive(resolved):
            raise ValueError(
                "不支持的离线镜像包格式，仅支持 " + " / ".join(SUPPORTED_ARCHIVE_SUFFIXES)
            )

        daemon = self._inspect_docker_daemon()
        if not daemon["installed"]:
            raise ValueError("本机未安装 Docker，无法导入离线镜像包")
        if not daemon["daemon_running"]:
            raise ValueError(daemon.get("error") or "Docker 服务未启动，请先启动 Docker 后再导入")

        with self._lock:
            for existing in self._import_jobs.values():
                if existing["status"] == "running":
                    raise ValueError("当前已有正在进行的离线镜像导入任务，请等待完成")

            ident = str(uuid.uuid4())
            started_ms = round(time.time() * 1000)
            job: dict[str, Any] = {
                "id": ident,
                "status": "running",
                "target": target,
                "archive_path": str(resolved),
                "archive_name": resolved.name,
                "archive_bytes": resolved.stat().st_size,
                "started_unix_ms": started_ms,
                "elapsed_ms": 0,
                "loaded_images": [],
                "bound_roles": [],
                "log": f"正在从离线包导入镜像：{resolved.name}",
                "error": None,
            }
            self._import_jobs[ident] = job

        thread = threading.Thread(
            target=self._run_offline_import,
            args=(ident, resolved, target, on_loaded),
            daemon=True,
        )
        thread.start()
        return self.get_import_job(ident)

    def _run_offline_import(
        self,
        ident: str,
        archive: Path,
        target: str,
        on_loaded: Callable[[dict[str, dict[str, Any]]], None] | None,
    ) -> None:
        try:
            docker_bin = find_docker_executable()
            if not docker_bin:
                raise RuntimeError("未检测到 Docker CLI")

            if archive.name.lower().endswith(".tar.zst"):
                zstd_bin = shutil.which("zstd")
                if not zstd_bin:
                    raise RuntimeError("导入 .tar.zst 需要本机安装 zstd，或先解压为 .tar / .tar.gz 后再导入")
                with subprocess.Popen(
                    [zstd_bin, "-dc", str(archive)],
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                ) as decomp:
                    proc = subprocess.run(
                        docker_command(["load"], executable=docker_bin),
                        stdin=decomp.stdout,
                        capture_output=True,
                        text=True,
                        env=docker_env(),
                        check=False,
                    )
                    if decomp.stdout:
                        decomp.stdout.close()
                    decomp_err = (decomp.stderr.read().decode("utf-8", errors="replace") if decomp.stderr else "").strip()
                    decomp_rc = decomp.wait()
                    if decomp_rc != 0:
                        raise RuntimeError(f"zstd 解压失败：{decomp_err or decomp_rc}")
            else:
                proc = subprocess.run(
                    docker_command(["load", "-i", str(archive)], executable=docker_bin),
                    capture_output=True,
                    text=True,
                    env=docker_env(),
                    check=False,
                )

            combined_output = "\n".join(part for part in (proc.stdout, proc.stderr) if part).strip()
            if proc.returncode != 0:
                raise RuntimeError(combined_output or f"docker load 失败 (退出码 {proc.returncode})")

            refs = _parse_loaded_refs(combined_output)
            if not refs:
                raise RuntimeError("镜像包导入完成但未解析到任何镜像标识，请检查 tar 包是否由 docker save 生成")

            loaded_images: list[dict[str, Any]] = []
            bindings: dict[str, dict[str, Any]] = {}
            for ref in refs:
                inspected = self.inspect_image(ref)
                if not inspected or not inspected.get("id"):
                    continue
                assigned = _classify_image_roles(inspected, target)
                entry = {
                    "ref": ref,
                    "id": inspected["id"],
                    "tags": inspected["tags"],
                    "architecture": inspected["architecture"],
                    "size_bytes": inspected["size_bytes"],
                    "assigned_roles": assigned,
                }
                loaded_images.append(entry)
                for role in assigned:
                    bindings[role] = {
                        "id": inspected["id"],
                        "tag": inspected["tags"][0] if inspected["tags"] else ref,
                        "architecture": inspected["architecture"],
                        "size_bytes": inspected["size_bytes"],
                    }

            if not loaded_images:
                raise RuntimeError("未能读取已导入镜像的元数据，请确认镜像包完整")

            if bindings and on_loaded is not None:
                on_loaded(bindings)

            with self._lock:
                job = self._import_jobs[ident]
                job["status"] = "succeeded"
                job["elapsed_ms"] = max(0, round(time.time() * 1000 - job["started_unix_ms"]))
                job["loaded_images"] = loaded_images
                job["bound_roles"] = sorted(bindings.keys())
                job["log"] = combined_output
                if not bindings:
                    job["error"] = (
                        "镜像已导入本机 Docker，但未能根据镜像名自动识别用途（fast / kalibr）；"
                        "请从对应标定模块（B 站或 VINS）中重新选择导入以完成自动绑定"
                    )
        except Exception as error:
            with self._lock:
                job = self._import_jobs[ident]
                job["status"] = "failed"
                job["elapsed_ms"] = max(0, round(time.time() * 1000 - job["started_unix_ms"]))
                job["error"] = str(error)

    def cleanup_containers(self, job_id: str | None = None) -> list[str]:
        return cleanup_managed_containers(job_id)
