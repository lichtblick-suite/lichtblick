#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Relocate all non-system macOS dylibs into native/orbvi-calibration/stage/lib for app bundling."""

from __future__ import annotations

import argparse
import os
import shutil
import stat
import subprocess
import sys
from pathlib import Path

SYSTEM_PREFIXES = ("/usr/lib/", "/System/Library/")
DEFAULT_SEARCH_DIRS = (
    Path("/opt/homebrew/opt/opencv@4/lib"),
    Path("/opt/homebrew/lib"),
    Path("/usr/local/opt/opencv@4/lib"),
    Path("/usr/local/lib"),
)


def _run(cmd: list[str]) -> str:
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        raise RuntimeError(f"Command failed ({proc.returncode}): {' '.join(cmd)}\n{proc.stderr.strip()}")
    return proc.stdout


def _is_macho(path: Path) -> bool:
    if not path.is_file() or path.is_symlink():
        return False
    try:
        with path.open("rb") as f:
            magic = f.read(4)
    except OSError:
        return False
    return magic in (
        b"\xcf\xfa\xed\xfe",  # MH_MAGIC_64
        b"\xce\xfa\xed\xfe",  # MH_MAGIC
        b"\xca\xfe\xba\xbe",  # FAT_MAGIC
        b"\xbe\xba\xfe\xca",  # FAT_CIGAM
    )


def _otool_deps(binary: Path) -> list[str]:
    out = _run(["otool", "-L", str(binary)])
    deps: list[str] = []
    for line in out.splitlines()[1:]:
        stripped = line.strip()
        if not stripped:
            continue
        dep = stripped.split(" (", 1)[0].strip()
        if dep:
            deps.append(dep)
    return deps


def _otool_rpaths(binary: Path) -> list[str]:
    out = _run(["otool", "-l", str(binary)])
    rpaths: list[str] = []
    lines = out.splitlines()
    for idx, line in enumerate(lines):
        if "cmd LC_RPATH" in line:
            for probe in lines[idx + 1 : idx + 6]:
                if "path " in probe:
                    raw = probe.split("path ", 1)[1].split(" (offset", 1)[0].strip()
                    if raw:
                        rpaths.append(raw)
                    break
    return rpaths


def _resolve_dep(
    dep: str,
    owner: Path,
    stage_dirs: list[Path],
    extra_dirs: list[Path],
    origin_dir: Path | None = None,
) -> Path | None:
    if dep.startswith(SYSTEM_PREFIXES):
        return None
    if dep.startswith("/"):
        p = Path(dep)
        if p.exists():
            return p
    name = Path(dep).name
    owner_bases = [owner.parent]
    if origin_dir is not None and origin_dir != owner.parent:
        owner_bases.append(origin_dir)
    if dep.startswith("@loader_path/"):
        rel = dep[len("@loader_path/") :]
        for base in owner_bases:
            candidate = (base / rel).resolve()
            if candidate.exists():
                return candidate
    if dep.startswith("@executable_path/"):
        rel = dep[len("@executable_path/") :]
        for base in owner_bases:
            candidate = (base / rel).resolve()
            if candidate.exists():
                return candidate
    if dep.startswith("@rpath/"):
        rel = dep[len("@rpath/") :]
        for rpath in _otool_rpaths(owner):
            if rpath.startswith("@loader_path"):
                sub = rpath[len("@loader_path") :].lstrip("/")
                for base in owner_bases:
                    candidate = (base / sub / rel).resolve()
                    if candidate.exists():
                        return candidate
            elif rpath.startswith("@executable_path"):
                sub = rpath[len("@executable_path") :].lstrip("/")
                for base in owner_bases:
                    candidate = (base / sub / rel).resolve()
                    if candidate.exists():
                        return candidate
            else:
                candidate = (Path(rpath) / rel).resolve()
                if candidate.exists():
                    return candidate
        for base in owner_bases:
            candidate = (base / rel).resolve()
            if candidate.exists():
                return candidate
    for directory in (*owner_bases, *stage_dirs, *extra_dirs):
        candidate = directory / name
        if candidate.exists():
            return candidate
    return None


def _ensure_writable(path: Path) -> None:
    mode = path.stat().st_mode
    if not (mode & stat.S_IWUSR):
        path.chmod(mode | stat.S_IWUSR)


def _rel_loader_path(owner: Path, target: Path) -> str:
    rel = os.path.relpath(target, owner.parent)
    return f"@loader_path/{Path(rel).as_posix()}"


def bundle_stage(stage_dir: Path, extra_search_dirs: list[Path], python_dir: Path | None = None) -> dict:
    stage_dir = stage_dir.resolve()
    lib_dir = stage_dir / "lib"
    sdk_lib_dir = stage_dir / "sdk" / "lib"
    bin_dir = stage_dir / "bin"
    lib_dir.mkdir(parents=True, exist_ok=True)

    stage_lib_dirs = [d for d in (sdk_lib_dir, lib_dir) if d.is_dir()]
    search_dirs = [*extra_search_dirs, *[d for d in DEFAULT_SEARCH_DIRS if d.is_dir()]]

    # 1. Discover initial Mach-O roots in stage/
    queue: list[Path] = []
    seen: set[Path] = set()
    for folder in (sdk_lib_dir, lib_dir, bin_dir):
        if not folder.is_dir():
            continue
        for entry in sorted(folder.iterdir()):
            if _is_macho(entry):
                queue.append(entry)

    # Map every soname (basename) to its staged target path
    staged_by_name: dict[str, Path] = {}
    for folder in (sdk_lib_dir, lib_dir):
        if folder.is_dir():
            for entry in sorted(folder.iterdir()):
                if entry.suffix == ".dylib" and entry.exists():
                    staged_by_name[entry.name] = entry

    copied: list[str] = []
    origin_dirs: dict[Path, Path] = {}
    # 2. Recursively pull all third-party dylibs into stage/lib/
    while queue:
        current = queue.pop(0)
        if current in seen:
            continue
        seen.add(current)

        for dep in _otool_deps(current):
            if dep.startswith(SYSTEM_PREFIXES):
                continue
            dep_name = Path(dep).name
            if dep_name == current.name:
                continue
            if dep_name in staged_by_name:
                target = staged_by_name[dep_name]
                if target.is_symlink():
                    target = target.resolve()
                if target not in seen and _is_macho(target):
                    queue.append(target)
                continue

            resolved = _resolve_dep(
                dep,
                current,
                stage_lib_dirs,
                search_dirs,
                origin_dir=origin_dirs.get(current),
            )
            if resolved is None:
                # Fallback: check Homebrew opt/*/lib for keg-only libs (e.g. gcc, suitesparse)
                for brew_root in (Path("/opt/homebrew/opt"), Path("/usr/local/opt")):
                    if brew_root.is_dir():
                        matches = list(brew_root.glob(f"*/lib/**/{dep_name}"))
                        if matches:
                            resolved = matches[0]
                            break
            if resolved is None:
                raise RuntimeError(f"Unable to locate dylib dependency {dep} required by {current}")
            dest = lib_dir / dep_name
            if not dest.exists():
                shutil.copy2(resolved.resolve(), dest)
                _ensure_writable(dest)
                copied.append(dep_name)
            origin_dirs[dest] = resolved.resolve().parent
            staged_by_name[dep_name] = dest
            queue.append(dest)

    # 3. Rewrite install names & dependency references using @loader_path
    all_machos: list[Path] = []
    for folder in (sdk_lib_dir, lib_dir, bin_dir):
        if folder.is_dir():
            for entry in sorted(folder.iterdir()):
                if _is_macho(entry):
                    all_machos.append(entry)

    for binary in all_machos:
        _ensure_writable(binary)
        if binary.suffix == ".dylib":
            _run(["install_name_tool", "-id", f"@loader_path/{binary.name}", str(binary)])
        for dep in _otool_deps(binary):
            if dep.startswith(SYSTEM_PREFIXES):
                continue
            dep_name = Path(dep).name
            if dep_name == binary.name:
                continue
            target = staged_by_name.get(dep_name)
            if target is None:
                continue
            new_ref = _rel_loader_path(binary, target)
            if dep != new_ref:
                _run(["install_name_tool", "-change", dep, new_ref, str(binary)])

    # 4. Ad-hoc codesign all modified Mach-O binaries (required on Apple Silicon)
    for binary in all_machos:
        _run(["codesign", "--force", "--sign", "-", str(binary)])

    # 5. Optionally bundle embedded Python runtime into stage/python/
    if python_dir is not None:
        src_py = python_dir.expanduser().resolve()
        if not src_py.is_dir():
            raise RuntimeError(f"--python-dir does not exist: {src_py}")
        dst_py = stage_dir / "python"
        if dst_py.exists():
            shutil.rmtree(dst_py)
        shutil.copytree(src_py, dst_py, symlinks=True)

    # 6. Verify zero external Homebrew / local absolute references remain
    leaks: list[str] = []
    for binary in all_machos:
        for dep in _otool_deps(binary):
            if dep.startswith(SYSTEM_PREFIXES) or dep.startswith("@loader_path/"):
                continue
            leaks.append(f"{binary.name} -> {dep}")
    if leaks:
        raise RuntimeError("External dylib references remain after relocation:\n" + "\n".join(leaks))

    return {
        "stage_dir": str(stage_dir),
        "bundled_dylibs": len(copied),
        "total_machos_verified": len(all_machos),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Bundle macOS calibration native dependencies into stage/lib")
    parser.add_argument(
        "--stage-dir",
        default=str(Path(__file__).resolve().parent.parent / "stage"),
        help="Path to native/orbvi-calibration/stage",
    )
    parser.add_argument(
        "--search-dir",
        action="append",
        default=[],
        help="Additional directory to search for third-party dylibs",
    )
    parser.add_argument(
        "--python-dir",
        default="",
        help="Optional relocatable python-build-standalone directory to copy into stage/python",
    )
    args = parser.parse_args()
    if sys.platform != "darwin":
        print("bundle_macos_stage.py is only intended for macOS hosts.", file=sys.stderr)
        return 1
    result = bundle_stage(
        Path(args.stage_dir),
        [Path(p).expanduser().resolve() for p in args.search_dir],
        Path(args.python_dir) if args.python_dir else None,
    )
    print(
        f"Relocated {result['bundled_dylibs']} third-party dylibs; "
        f"verified {result['total_machos_verified']} self-contained Mach-O binaries in {result['stage_dir']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
