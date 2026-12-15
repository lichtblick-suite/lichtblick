#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Run a Kalibr job using a fixed offline Docker image across macOS, Windows, and Linux."""

from __future__ import annotations

import argparse
import json
import os
import signal
import subprocess
import sys
from pathlib import Path
from typing import Any
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from hscalib.docker_tools import docker_command, docker_env, managed_container_labels

WINDOWS_CONTAINER_ROOT = "/orbvi_job"


def _rewrite_paths_for_container(value: Any, host_root: Path, container_root: str) -> Any:
    if isinstance(value, dict):
        return {k: _rewrite_paths_for_container(v, host_root, container_root) for k, v in value.items()}
    if isinstance(value, list):
        return [_rewrite_paths_for_container(item, host_root, container_root) for item in value]
    if isinstance(value, str):
        try:
            candidate = Path(value)
            if candidate.is_absolute() and candidate.is_relative_to(host_root):
                rel = candidate.relative_to(host_root).as_posix()
                return f"{container_root}/{rel}" if rel != "." else container_root
        except (OSError, ValueError):
            pass
    return value


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--image", required=True)
    parser.add_argument("--mode", choices=("export", "solve"), required=True)
    parser.add_argument("--job-input", required=True)
    args = parser.parse_args()

    if not (args.image.startswith("sha256:") or "@sha256:" in args.image):
        parser.error("use a pinned Kalibr image ID/digest imported from an offline archive")

    source = Path(args.job_input).resolve(strict=True)
    root = source.parent
    request = json.loads(source.read_text(encoding="utf-8"))
    job_id = str(request.get("id") or "")
    container_root = WINDOWS_CONTAINER_ROOT if os.name == "nt" else str(root)
    container_inputs = f"{container_root}/inputs"

    temp_job_input: Path | None = None
    if os.name == "nt":
        rewritten = _rewrite_paths_for_container(request, root, container_root)
        temp_job_input = root / f".job-input-container-{uuid4().hex[:8]}.json"
        temp_job_input.write_text(json.dumps(rewritten, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        container_job_input = f"{container_root}/{temp_job_input.name}"
    else:
        container_job_input = str(source)

    name = "hscalib-kalibr-" + str(uuid4())
    command = [
        "run",
        "--rm",
        "--init",
        "--pull",
        "never",
        "--name",
        name,
        "--network",
        "none",
        *managed_container_labels(job_id),
    ]
    if sys.platform.startswith("linux"):
        command.extend(["--user", f"{os.getuid()}:{os.getgid()}"])
    command.extend(
        [
            "--read-only",
            "--tmpfs",
            "/tmp:rw,nosuid,size=1g",
            "--cap-drop",
            "ALL",
            "--security-opt",
            "no-new-privileges",
            "--env",
            "HOME=/tmp",
            "--env",
            "MPLBACKEND=Agg",
            "--env",
            "QT_QPA_PLATFORM=offscreen",
            "--mount",
            f"type=bind,src={root},dst={container_root}",
            "--mount",
            f"type=bind,src={root / 'inputs'},dst={container_inputs},readonly",
        ]
    )

    lite = args.mode == "solve" and request.get("parameters", {}).get("solve_profile") == "lite_front_right"
    if not lite:
        # Use the hash-pinned Studio runners with the image's ROS/Kalibr tools.
        script = "vins_bag.py" if args.mode == "export" else "vins_solve.py"
        runner = Path(__file__).resolve().parent.parent / "hscalib" / script
        command.extend(["--mount", f"type=bind,src={runner},dst=/opt/hscalib/runner.py,readonly"])
    else:
        runner = Path(__file__).resolve().parent.parent / "containers" / "kalibr" / "runner.py"
        if runner.is_file():
            command.extend(
                [
                    "--mount",
                    f"type=bind,src={runner},dst=/opt/hscalib/runner.py,readonly",
                    "--ulimit",
                    "stack=67108864:67108864",
                    "--ulimit",
                    "core=0:0",
                ]
            )

    command.extend([args.image, "--mode", args.mode, "--job-input", container_job_input])

    def stopped(*_: object) -> None:
        raise KeyboardInterrupt

    try:
        signal.signal(signal.SIGTERM, stopped)
    except (ValueError, OSError):
        pass

    env = docker_env()
    try:
        return subprocess.call(docker_command(command), env=env)
    finally:
        if temp_job_input is not None:
            try:
                temp_job_input.unlink(missing_ok=True)
            except OSError:
                pass
        subprocess.run(
            docker_command(["rm", "--force", name]),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=30,
            env=env,
            check=False,
        )


if __name__ == "__main__":
    raise SystemExit(main())
