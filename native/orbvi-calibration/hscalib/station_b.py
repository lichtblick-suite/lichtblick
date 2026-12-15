"""Run a frozen stationary MCAP through SDK export and the FAST ROS frontend."""
import argparse
import subprocess
from pathlib import Path

from .b_positions import target
from .native_sdk import SDK
from .progress import PhaseProgress
from .store import read_json, sha256, write_json


def run(request, directory):
    directory = Path(directory)
    progress = PhaseProgress(directory / "solve-progress.json")
    parameters = request["parameters"]
    progress.update(phase="exporting_b")
    SDK(request["tool"]["library"]).export_b(directory / "inputs/capture.mcap", directory / "dataset",
        parameters["max_skew_ns"], parameters["max_points"])
    selected = target(request["b_target"]) if "b_target" in request else None
    if selected is not None:
        export_path = directory / "dataset/export.json"
        exported = read_json(export_path)
        images = [image for image in exported["images"] if image["camera_index"] == selected["camera_index"]]
        if len(images) != 1:
            raise ValueError("B 录包未导出指定相机的唯一图像")
        # Keep all exported evidence; only the selected camera enters FAST this attempt.
        write_json(directory / "dataset/export-all-cameras.json", exported)
        write_json(export_path, {**exported, "images": images, "b_target": selected})
    progress.update(phase="extracting_b")
    config = directory / "inputs/extraction.json"
    command = request["tool"]["extractor"]["command"] + [
        "--input", str(directory / "dataset"), "--output", str(directory / "output"),
        "--camera-config", str(directory / "inputs/camera_config.yaml"),
        "--config", str(config), "--serial", request["id"]]
    write_json(directory / "extraction-execution.json", {"command": command})
    subprocess.run(command, check=True)
    manifest = read_json(directory / "output/scene.json", opencv=True)
    if manifest.get("camera_config_path") != str(directory / "inputs/camera_config.yaml"):
        raise ValueError("B 提取器未使用本次固定 A")
    if len(manifest.get("scenes", [])) != 1:
        raise ValueError("一次静止停位必须恰好生成一个 scene")
    if selected is not None:
        scene = manifest["scenes"][0]
        if [observation.get("camera_index") for observation in scene.get("observations", [])] != [selected["camera_index"]]:
            raise ValueError("B 提取产物与指定相机不一致")
        scene["b_target"] = selected
        manifest["b_target"] = selected
        write_json(directory / "output/scene.json", manifest)
    if sha256(directory / "inputs/camera_config.yaml") != request["a_dependency"]["sha256"]:
        raise ValueError("提取期间固定 A 已改变")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--job-input", required=True)
    args = parser.parse_args()
    path = Path(args.job_input).resolve()
    run(read_json(path), path.parent)


if __name__ == "__main__":
    main()
