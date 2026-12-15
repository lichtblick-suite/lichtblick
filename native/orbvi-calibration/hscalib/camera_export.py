"""Archive frozen Lite A bytes and prepare an identity-bound USB install package."""
import hashlib
import json
import re
import shutil
import subprocess
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile

from .progress import PhaseProgress
from .store import read_json, sha256, write_json


def install_package(serial, camera):
    if not isinstance(serial, str) or not re.fullmatch(r'[A-Za-z0-9_.-]{1,64}', serial):
        raise ValueError('Lite 标定安装包缺少有效设备 SN')
    if not 0 < len(camera) <= 512 * 1024:
        raise ValueError('Lite 相机标定文件大小无效')
    try:
        content = camera.decode('utf-8')
    except UnicodeDecodeError as error:
        raise ValueError('Lite 相机标定文件必须是 UTF-8') from error
    if '\x00' in content:
        raise ValueError('Lite 相机标定文件包含无效字符')
    manifest = {'schema_version': 'orbvi-calibration-manifest-v1', 'platform': 'x5',
                'device_sn': serial, 'device_model': 'orbvi-4v-lite', 'package_kind': 'camera_lite',
                'depends_on_camera_hash': '',
                'files': [{'path': 'camera_config.yaml', 'sha256': hashlib.sha256(camera).hexdigest()}]}
    canonical = json.dumps(manifest, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    return {'manifest': manifest, 'bundle_hash': hashlib.sha256(canonical).hexdigest(),
            'files': [{'path': 'camera_config.yaml', 'content': content}]}


def export(request, directory):
    directory = Path(directory)
    output = directory / "output"
    output.mkdir()
    progress = PhaseProgress(directory / "solve-progress.json")
    progress.update(phase="exporting_camera")
    for item in request["inputs"]:
        source = Path(item["path"])
        target = output / source.name
        shutil.copyfile(source, target)
        if sha256(target) != item["sha256"]:
            raise ValueError("导出副本 SHA 与冻结输入不一致")
    write_json(output / 'camera-install.json',
               install_package(request['sn'], (output / 'camera_config.yaml').read_bytes()))
    assets = "not_generated"
    if request["tool"].get("asset_generator"):
        details = read_json(output / "fisheye_result.json")
        if details.get("image_sizes") != [[1280, 1088]] * 4:
            raise ValueError("现有 X5 资产生成器要求四路 1280×1088 原图；不能缩放替代")
        progress.update(phase="generating_assets")
        subprocess.run([*request["tool"]["asset_generator"]["command"], "--calibration",
            str(output / "camera_config.yaml"), "--output-dir", str(output / "x5-gdc")], check=True)
        generated = output / "x5-gdc"
        if (not (generated / "stereo_contract.json").is_file()
                or len(list(generated.rglob("*.custom.txt"))) != 12
                or len(list(generated.rglob("*.json"))) != 13):
            raise ValueError("X5 源资产不完整：需要 8 组矫正、4 组全景及 stereo_contract.json")
        assets = "source_only"
    files = []
    for path in sorted(output.rglob("*")):
        if path.is_symlink() or not path.resolve().is_relative_to(output.resolve()):
            raise ValueError("导出资产路径越界")
        if path.is_file():
            files.append({"path": str(path.relative_to(output)), "bytes": path.stat().st_size, "sha256": sha256(path)})
    write_json(output / "camera-export.json", {"schema_version": "hscalib-camera-export-v1",
        "model": request["model"], "device_model": "orbvi-4v-lite", "device_sn": request["sn"],
        "platform": "x5", "a_dependency": request["a_dependency"], "sdk": request["tool"],
        "assets_status": assets, "board_installable": False, "installation_status": "not_run",
        "scope": "Frozen camera parameters and identity-bound install package; device installation and output validation remain separate",
        "files": files})
    with ZipFile(output / "camera-export.zip", "w", compression=ZIP_STORED) as archive:
        for item in files:
            archive.write(output / item["path"], item["path"])
        archive.write(output / "camera-export.json", "camera-export.json")
