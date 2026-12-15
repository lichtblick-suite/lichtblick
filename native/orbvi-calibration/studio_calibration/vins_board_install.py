# SPDX-License-Identifier: MPL-2.0
"""Write verified VINS fisheye_8s configuration files to a 4VL board directory via SSH."""

import base64
import hashlib
import os
import re
import shlex
import subprocess
from pathlib import Path

from hscalib.store import now, read_json, write_json

VINS_FILES = tuple(
    sorted(
        [
            "fisheye_stereo_imu_config.yaml",
            *(f"left{i}.yaml" for i in range(4)),
            *(f"right{i}.yaml" for i in range(4)),
        ]
    )
)

DEFAULT_BOARD_VINS_DIR = "/var/lib/board-calib/fisheye_8s"
MAX_VINS_FILE_BYTES = 2 * 1024 * 1024


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def validate_host(host: str) -> str:
    _require(
        isinstance(host, str)
        and 0 < len(host) <= 253
        and not any(c.isspace() or c == "\0" for c in host)
        and not host.startswith("-")
        and "@" not in host,
        "板端主机地址无效",
    )
    return host


def validate_ssh_user(user: str) -> str:
    _require(
        isinstance(user, str) and bool(re.fullmatch(r"[a-zA-Z0-9._][a-zA-Z0-9._-]{0,63}", user)),
        "SSH 用户名格式无效",
    )
    return user


def validate_board_dir(board_dir: str) -> str:
    _require(
        isinstance(board_dir, str)
        and board_dir.startswith("/")
        and len(board_dir) <= 256
        and "\0" not in board_dir
        and ".." not in Path(board_dir).parts
        and bool(re.fullmatch(r"/[a-zA-Z0-9._/-]+", board_dir)),
        "板端目标目录路径无效，必须为安全绝对路径",
    )
    cleaned = board_dir.rstrip("/")
    _require(len(cleaned) > 1, "板端目标目录不能为根目录")
    return cleaned


def collect_vins_files(job_directory: Path) -> dict[str, bytes]:
    """Read and verify the 9 VINS fisheye_8s YAML files from a completed solve_vins job."""
    fisheye_dir = Path(job_directory) / "output" / "fisheye_8s"
    _require(fisheye_dir.is_dir(), "VINS 输出目录 fisheye_8s 不存在")
    files: dict[str, bytes] = {}
    for name in VINS_FILES:
        path = fisheye_dir / name
        _require(
            path.is_file()
            and not path.is_symlink()
            and path.resolve().is_relative_to(fisheye_dir.resolve()),
            f"VINS 配置文件缺失：{name}",
        )
        raw = path.read_bytes()
        _require(0 < len(raw) <= MAX_VINS_FILE_BYTES, f"VINS 配置文件大小异常：{name}")
        files[name] = raw
    return files


def default_ssh_call(
    host: str,
    user: str,
    port: int,
    script: str,
    *,
    identity_file: str | None = None,
    timeout: int = 30,
) -> str:
    """Use local SSH credentials, optionally via a configured OpenSSH askpass helper."""
    askpass = bool(os.environ.get("SSH_ASKPASS")) and os.environ.get("SSH_ASKPASS_REQUIRE") == "force"
    batch_mode = "no" if askpass and not identity_file else "yes"
    argv = ["ssh", "-T", "-o", "ConnectTimeout=10", "-o", "StrictHostKeyChecking=accept-new",
            "-o", "NumberOfPasswordPrompts=1", "-o", f"BatchMode={batch_mode}", "-p", str(port)]
    if identity_file:
        key_path = Path(identity_file).expanduser().resolve()
        _require(key_path.is_file(), f"SSH 密钥文件不存在：{identity_file}")
        argv.extend(["-i", str(key_path), "-o", "IdentitiesOnly=yes"])
    argv.extend([f"{user}@{host}", "sh -se"])
    try:
        result = subprocess.run(argv, input=script, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired as exc:
        raise ValueError("SSH 写入超时，未确认板端文件是否一致，请检查连接后重试。") from exc
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "").strip()[-1000:]
        if result.returncode == 255 and "Permission denied (" in detail:
            raise ValueError(f"SSH 登录失败，请核对 {user}@{host}:{port} 的账号或配置有效的 SSH 私钥。")
        if "sudo:" in detail and "password is required" in detail:
            raise ValueError("SSH 已登录，板端未授权免密 sudo 写入，请联系管理员配置权限。")
        raise ValueError(f"SSH 写入板端失败（退出码 {result.returncode}）：{detail}")
    return result.stdout


def _write_script(board_dir: str, files: dict[str, bytes]) -> str:
    """Verify every staged file before replacing any board file, without a backup."""
    lines = [
        'set -eu',
        f'dest={shlex.quote(board_dir)}',
        '[ -d "$dest" ] || sudo -n install -d -m 0755 "$dest"',
        'stage=$(sudo -n mktemp -d "$dest/.studio-staging.XXXXXXXX")',
        "trap 'sudo -n rm -rf -- \"$stage\"' EXIT",
    ]
    for name, data in files.items():
        lines.extend([
            f'base64 -d <<DATA | sudo -n tee "$stage/{name}" >/dev/null',
            base64.b64encode(data).decode("ascii"),
            'DATA',
        ])
    lines.append('sudo -n sha256sum -c - >/dev/null <<HASHES')
    for name, data in files.items():
        lines.append(f'{hashlib.sha256(data).hexdigest()}  $stage/{name}')
    lines.extend([
        'HASHES',
        f'for f in {" ".join(files)}; do',
        '  sudo -n chmod 0644 "$stage/$f"',
        '  sudo -n mv -fT -- "$stage/$f" "$dest/$f"',
        'done',
        'sudo -n sha256sum -- ' + ' '.join(f'"$dest/{name}"' for name in files),
    ])
    return "\n".join(lines) + "\n"


def write_vins_to_board(
    job_directory: Path,
    job_id: str,
    sn: str,
    host: str,
    *,
    ssh_user: str = "orbvi",
    ssh_port: int = 22,
    board_dir: str = DEFAULT_BOARD_VINS_DIR,
    identity_file: str | None = None,
    ssh_call=None,
) -> dict:
    """Stage all VINS configs, replace each file atomically, and verify SHA256."""
    host = validate_host(host)
    ssh_user = validate_ssh_user(ssh_user)
    board_dir = validate_board_dir(board_dir)
    _require(
        isinstance(ssh_port, int) and not isinstance(ssh_port, bool) and 1 <= ssh_port <= 65535,
        "SSH 端口必须为 1–65535",
    )
    files = collect_vins_files(job_directory)
    script = _write_script(board_dir, files)
    if ssh_call is not None:
        final_out = ssh_call(script, timeout=30)
    else:
        final_out = default_ssh_call(host, ssh_user, ssh_port, script, identity_file=identity_file)
    expected_final = {f"{board_dir}/{name}": hashlib.sha256(data).hexdigest() for name, data in files.items()}
    _verify_sha256_output(final_out, expected_final, "板端 VINS 文件回读校验失败")

    receipt = {
        "schema_version": "orbvi-studio-vins-board-write-v1",
        "job_id": job_id,
        "sn": sn,
        "host": host,
        "ssh_user": ssh_user,
        "ssh_port": ssh_port,
        "board_dir": board_dir,
        "readback_verified": True,
        "written_at": now(),
        "files": [
            {
                "name": name,
                "sha256": hashlib.sha256(data).hexdigest(),
                "bytes": len(data),
            }
            for name, data in files.items()
        ],
    }
    receipt_path = Path(job_directory) / "vins-board-write.json"
    write_json(receipt_path, receipt)
    return receipt


def _verify_sha256_output(output: str, expected: dict[str, str], error_message: str) -> None:
    actual: dict[str, str] = {}
    for line in output.splitlines():
        line = line.strip()
        if not line:
            continue
        match = re.fullmatch(r"([0-9a-f]{64})\s+(.+)", line)
        if not match:
            raise ValueError(f"{error_message}：输出格式异常")
        digest, path = match.group(1), match.group(2)
        if path in actual:
            raise ValueError(f"{error_message}：重复文件路径")
        actual[path] = digest
    if actual != expected:
        raise ValueError(error_message)


def load_vins_board_receipt(job_directory: Path) -> dict | None:
    path = Path(job_directory) / "vins-board-write.json"
    if not path.is_file():
        return None
    try:
        return read_json(path)
    except (OSError, ValueError):
        return None
