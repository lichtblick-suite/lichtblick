#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Run FAST in a fixed offline Docker image, mounting only this frozen job directory."""

from __future__ import annotations

import argparse
import json
import os
import shlex
import signal
import subprocess
import sys
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from hscalib.docker_tools import docker_command, docker_env, managed_container_labels

WINDOWS_CONTAINER_ROOT = "/orbvi_job"
TMPFS_OUTPUT_ROOT = "/tmp/orbvi_fast_out"


def _to_container_path(path: Path, host_root: Path, container_root: str) -> str:
    if os.name != "nt":
        return str(path)
    rel = path.relative_to(host_root).as_posix()
    return f"{container_root}/{rel}" if rel != "." else container_root


def _rewrite_output_paths(output_dir: Path, replacements: list[tuple[str, str]]) -> None:
    """Rewrite container-internal temporary output paths back to host paths in JSON artifacts."""
    if not replacements or not output_dir.is_dir():
        return
    targets = [
        output_dir / "scene.json",
        output_dir / "extraction-report.json",
        output_dir / "visualization/visualization.json",
        *sorted(output_dir.glob("*/report.json")),
    ]
    for target in targets:
        if not target.is_file():
            continue
        try:
            text = target.read_text(encoding="utf-8")
        except OSError:
            continue
        updated = text
        for old, new in replacements:
            if old and old != new:
                updated = updated.replace(old, new)
        if updated != text:
            target.write_text(updated, encoding="utf-8")


def _stage_tmpfs_wrapper(runner_argv: list[str], container_output: str) -> list[str]:
    """Run runner.py outputting to native Linux tmpfs, then copy back to host bind mount.

    Works around a GCC 9 libstdc++ std::filesystem::copy_file(0200) + Docker Desktop VirtioFS
    Permission denied bug on macOS/Windows bind mounts without modifying the offline image.
    """
    py_copy = (
        "import os, shutil, sys; "
        "src, dst = sys.argv[1], sys.argv[2]; "
        "os.makedirs(dst, exist_ok=True); "
        "shutil.copytree(src, dst, dirs_exist_ok=True, copy_function=shutil.copyfile) if os.path.isdir(src) else None"
    )
    script = (
        "source /opt/ros/noetic/setup.bash && "
        f"rm -rf {shlex.quote(TMPFS_OUTPUT_ROOT)} && "
        f"python3 /opt/hscalib/runner.py {' '.join(shlex.quote(a) for a in runner_argv)}; "
        "rc=$?; "
        f"chmod -R u+rwX {shlex.quote(TMPFS_OUTPUT_ROOT)} 2>/dev/null || true; "
        f"python3 -c {shlex.quote(py_copy)} {shlex.quote(TMPFS_OUTPUT_ROOT)} {shlex.quote(container_output)}; "
        "exit $rc"
    )
    return ["-c", script]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--image", required=True, help="Pinned image sha256 ID or repository@sha256 digest")
    parser.add_argument("--mode", choices=("extract", "solve"), required=True)
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--camera-config")
    parser.add_argument("--config")
    args = parser.parse_args()

    if not (args.image.startswith("sha256:") or "@sha256:" in args.image):
        parser.error("use a pinned image ID/digest imported from an offline archive")

    input_path = Path(args.input).resolve(strict=True)
    root = input_path.parent if args.mode == "extract" else input_path.parent.parent
    output = Path(args.output).resolve()
    if not output.is_relative_to(root):
        parser.error("output must be inside the job directory")

    camera_config_path = Path(args.camera_config).resolve(strict=True) if args.camera_config else None
    config_path = Path(args.config).resolve(strict=True) if args.config else None
    for path in (camera_config_path, config_path):
        if path and not path.is_relative_to(root):
            parser.error("all inputs must be inside the job directory")

    container_root = WINDOWS_CONTAINER_ROOT if os.name == "nt" else str(root)
    container_output = _to_container_path(output, root, container_root)
    use_tmpfs_staging = not sys.platform.startswith("linux")
    effective_output = TMPFS_OUTPUT_ROOT if use_tmpfs_staging else container_output

    runner_argv = [
        "--mode",
        args.mode,
        "--input",
        _to_container_path(input_path, root, container_root),
        "--output",
        effective_output,
        "--serial",
        args.serial,
    ]
    if camera_config_path is not None:
        runner_argv.extend(["--camera-config", _to_container_path(camera_config_path, root, container_root)])
    if config_path is not None:
        runner_argv.extend(["--config", _to_container_path(config_path, root, container_root)])

    name = "hscalib-fast-" + str(uuid.uuid4())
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
        *managed_container_labels(args.serial),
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
        ]
    )
    if use_tmpfs_staging:
        command.extend(["--entrypoint", "/bin/bash", args.image, *_stage_tmpfs_wrapper(runner_argv, container_output)])
    else:
        command.extend([args.image, *runner_argv])

    def stopped(_signum: int, _frame: object) -> None:
        raise KeyboardInterrupt

    try:
        signal.signal(signal.SIGTERM, stopped)
    except (ValueError, OSError):
        pass

    env = docker_env()
    try:
        rc = subprocess.call(docker_command(command), env=env)
        if use_tmpfs_staging:
            replacements: list[tuple[str, str]] = [(TMPFS_OUTPUT_ROOT, str(output))]
            if os.name == "nt" and camera_config_path is not None:
                replacements.append(
                    (_to_container_path(camera_config_path, root, container_root), str(camera_config_path))
                )
            _rewrite_output_paths(output, replacements)
        return rc
    finally:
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
