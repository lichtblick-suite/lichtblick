# SPDX-License-Identifier: MPL-2.0
"""Cross-platform Docker argv, discovery, and managed container cleanup helpers."""

from __future__ import annotations

import os
import shlex
import shutil
import subprocess
import sys
from pathlib import Path

MANAGED_LABEL_KEY = "orbvi.studio.managed"
MANAGED_LABEL = f"{MANAGED_LABEL_KEY}=true"
JOB_LABEL_KEY = "orbvi.studio.job_id"


def find_docker_executable() -> str | None:
    """Locate the Docker CLI across macOS, Windows, and Linux."""
    override = os.environ.get("ORBVI_DOCKER_BIN", "").strip()
    if override:
        candidate = Path(override).expanduser()
        if candidate.is_file():
            return str(candidate)

    found = shutil.which("docker")
    if found:
        return found

    candidates: list[Path] = []
    if sys.platform == "darwin":
        home = Path.home()
        candidates.extend(
            [
                Path("/usr/local/bin/docker"),
                Path("/opt/homebrew/bin/docker"),
                Path("/Applications/Docker.app/Contents/Resources/bin/docker"),
                home / ".orbstack" / "bin" / "docker",
                home / ".rd" / "bin" / "docker",
            ]
        )
    elif os.name == "nt":
        program_files = Path(os.environ.get("ProgramFiles", r"C:\Program Files"))
        local_app_data = Path(os.environ.get("LOCALAPPDATA", str(Path.home())))
        candidates.extend(
            [
                program_files / "Docker" / "Docker" / "resources" / "bin" / "docker.exe",
                local_app_data / "Docker" / "docker.exe",
            ]
        )
    else:
        candidates.extend([Path("/usr/bin/docker"), Path("/usr/local/bin/docker")])

    for path in candidates:
        if path.is_file():
            return str(path)
    return None


def docker_env() -> dict[str, str]:
    """Return environment variables safe for invoking Docker across platforms."""
    env = os.environ.copy()
    if os.name == "nt":
        env["MSYS_NO_PATHCONV"] = "1"
    return env


def docker_command(arguments: list[str], *, executable: str | None = None) -> list[str]:
    """Build an argv list to invoke Docker, handling Linux docker-group membership."""
    docker_bin = executable or find_docker_executable() or "docker"
    command = [docker_bin, *arguments]
    if sys.platform.startswith("linux"):
        try:
            import grp
            import pwd

            group = grp.getgrnam("docker")
            if group.gr_gid not in os.getgroups() and pwd.getpwuid(os.getuid()).pw_name in group.gr_mem:
                return ["sg", "docker", "-c", shlex.join(command)]
        except (ImportError, KeyError, OSError):
            pass
    return command


def managed_container_labels(job_id: str | None = None) -> list[str]:
    """Return docker run --label flags so Studio can reliably clean up containers."""
    flags = ["--label", MANAGED_LABEL]
    effective_job = (job_id or os.environ.get("ORBVI_CALIB_JOB_ID") or "").strip()
    if effective_job:
        flags.extend(["--label", f"{JOB_LABEL_KEY}={effective_job}"])
    return flags


def cleanup_managed_containers(job_id: str | None = None, *, timeout: int = 15) -> list[str]:
    """Force-remove any Studio-managed calibration containers (optionally for one job)."""
    docker_bin = find_docker_executable()
    if not docker_bin:
        return []
    filters = ["--filter", f"label={MANAGED_LABEL}"]
    if job_id:
        filters.extend(["--filter", f"label={JOB_LABEL_KEY}={job_id}"])
    try:
        listed = subprocess.run(
            docker_command(["ps", "-aq", *filters], executable=docker_bin),
            capture_output=True,
            text=True,
            timeout=timeout,
            env=docker_env(),
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return []
    if listed.returncode != 0:
        return []
    ids = [line.strip() for line in listed.stdout.splitlines() if line.strip()]
    if not ids:
        return []
    try:
        subprocess.run(
            docker_command(["rm", "--force", *ids], executable=docker_bin),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=timeout,
            env=docker_env(),
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        pass
    return ids
