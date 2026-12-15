"""Isolated SDK worker process. Loads libraries, never shells out to SDK CLIs."""
import argparse
import importlib.util
import json
import signal
import shutil
import sys
import time
import zipfile
from pathlib import Path

from .native_sdk import SDK
from .progress import PhaseProgress
from .store import read_json, write_json, sha256


def _is_mcap_crc_error(error):
    return "MCAP chunk CRC mismatch" in str(error)


def _retry_mcap_crc(fn, *, retries=2, delay_seconds=0.2):
    for attempt in range(retries + 1):
        try:
            return fn()
        except RuntimeError as error:
            if attempt >= retries or not _is_mcap_crc_error(error):
                raise
            print(f"MCAP 读取校验重试 ({attempt + 1}/{retries})：{error}", file=sys.stderr, flush=True)
            if delay_seconds > 0:
                time.sleep(delay_seconds)


def _diagnose_mcap_crc(recording_path, output_path):
    script = Path(__file__).resolve().parents[1] / "scripts/inspect_mcap_crc.py"
    if not script.is_file():
        return None
    try:
        spec = importlib.util.spec_from_file_location("inspect_mcap_crc", script)
        if spec is None or spec.loader is None:
            return None
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        diagnosis = module.inspect(recording_path)
        write_json(output_path, diagnosis)
        return diagnosis
    except Exception as error:
        print(f"MCAP CRC 只读诊断失败：{error}", file=sys.stderr, flush=True)
        return None


def main():
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--job-input")
    mode.add_argument("--device-control", action="store_true")
    args = parser.parse_args()
    if args.device_control:
        request = json.load(sys.stdin)
        if request.get("connection"):
            SDK(request["library"]).device_read(request["connection"], request["report"])
            return
        SDK(request["library"]).device_sn(request["host"], request["port"], request["report"],
            request.get("target_sn"), request.get("expected_active_sn"), request.get("expected_saved_sn"))
        return
    path = Path(args.job_input).resolve()
    request = read_json(path)
    directory = path.parent
    if request["kind"] == "export_a":
        from .camera_export import export
        export(request, directory)
        return
    sdk = SDK(request["tool"]["library"])
    if request["kind"] == "solve_a":
        progress = PhaseProgress(directory / "solve-progress.json")
        if request.get("sample_selection"):
            from .samples import export_groups
            selected = read_json(request["sample_selection"]["manifest"])
            recordings = [item["path"] for item in request["inputs"] if item["path"].endswith(".mcap")]
            if request.get('cached_dataset'):
                write_json(directory/'dataset/selection.json', {'groups':selected['groups']})
            else:
                progress.update(phase="exporting_selected", groups=len(selected["groups"]))
                _retry_mcap_crc(lambda: export_groups(sdk, recordings, selected["groups"], directory / "dataset", directory))
            progress.update(phase="solving")
            sdk.solve_dataset(directory / "dataset", directory / "output", request["parameters"])
            write_json(directory / "output/mcap_input.json", {
                "schema_version": "hscalib-selected-mcap-input-v1", "source_sha256": selected['sources'][0]['sha256'],
                "sources": selected["sources"], "image_timestamp_domain": request["parameters"]["clock"],
                "selection_sha256": sha256(request["sample_selection"]["manifest"]),
                "selected_groups": len(selected["groups"]), "policy": request["sample_selection"]["policy"]})
            write_json(directory / "output/selected-groups.json", selected)
        else:
            progress.update(phase="solving")
            sdk.solve_a(directory / "inputs/capture.mcap", directory / "dataset", directory / "output", request["parameters"])
    elif request["kind"] == "preview_mcap":
        sdk.mcap_preview(directory / "inputs/capture.mcap", directory / "preview")
    elif request["kind"] == "replay_a":
        p = request["parameters"]
        sdk.guidance_replay(directory / "inputs/capture.mcap", directory / "guidance", p["board"], p["max_skew_ns"], p["interval_ms"])
    elif request["kind"] in ("capture_a", "capture_b"):
        stopped = False
        def stop(signum, frame):
            nonlocal stopped
            stopped = True
        signal.signal(signal.SIGINT, stop)
        signal.signal(signal.SIGTERM, stop)
        (directory / "output").mkdir()
        progress = PhaseProgress(directory / "capture-progress.json")
        progress.update(phase="connecting")
        p = request["parameters"]
        guided = bool(p.get("guidance"))
        capture_options={}
        if p.get("connection"):
            endpoint=directory/"device-connection.json"
            write_json(endpoint,p["connection"])
            capture_options["device_config"]=endpoint
        if p.get('storage_mode')=='calibration_samples':
            policy=directory/'sampling-policy.json'
            write_json(policy,{'max_groups':p['sample_max_groups'],'max_bytes':str(p['sample_max_bytes']),
                'max_skew_ns':p['max_skew_ns'],'max_rate_hz':p.get('sample_rate_hz',5),
                'min_free_bytes':str(p.get('sample_min_free_bytes',1024*1024*1024)),
                'policy':p.get('policy','FailOnLoss'),
                'allow_stream_gaps':bool(p.get('allow_stream_gaps',False))})
            capture_options['sampling_config']=policy
        try:
            sdk.capture(p["host"], p["port"], request["sn"], directory / "output/capture.mcap", directory / "output/capture-report.json",
                        p["duration_sec"], request["kind"] == "capture_b", lambda: stopped,
                        progress.update, directory / "preview",
                        lambda: not p.get("start_in_preview") or (directory / "start-recording").exists(),
                        directory / "guidance" if guided else None, p.get("board"), **capture_options)
        except RuntimeError as error:
            if _is_mcap_crc_error(error) and (directory / "output/capture.mcap").is_file():
                _diagnose_mcap_crc(directory / "output/capture.mcap", directory / "output/mcap-crc-diagnosis.json")
            raise
        if guided and (directory / "output/capture.mcap").exists():
            # Confirms live candidates against the saved file; failure leaves them pending.
            if not (directory / "output/image-index.json").exists():
                progress.update(phase="indexing_recording")
                try:
                    _retry_mcap_crc(lambda: sdk.image_index(directory / "output/capture.mcap", directory / "output/image-index.json"))
                except RuntimeError as error:
                    print(f"录制帧索引失败，在线候选保持待核对：{error}", file=sys.stderr, flush=True)
            if (directory / "output/image-index.json").exists():
                from .guidance import load
                from .samples import candidate_groups, select_groups, export_groups
                try:
                    progress.update(phase="selecting_samples")
                    records = load(directory / "guidance")
                    clocks = {r["clock"] for r in records if r["recording"]}
                    if len(clocks) != 1:
                        raise ValueError("录制检测的时间域不唯一")
                    selector = candidate_groups if p.get('sample_rate_hz') else select_groups
                    groups = selector([{"records": records, "index": read_json(directory / "output/image-index.json")}],
                        p["board"], p["max_skew_ns"], clocks.pop(), request["guidance_rules"], model=request.get("model", "4VL"))
                    if p.get('sample_rate_hz'):
                        report = read_json(directory / 'output/capture-report.json')
                        if len(groups) != report['sampled_groups']:
                            raise ValueError('候选图集数量与原始录包不一致，原包已保留，请检查检测日志')
                    if groups:
                        progress.update(phase="exporting_samples", groups=len(groups))
                        _retry_mcap_crc(lambda: export_groups(sdk, [directory / "output/capture.mcap"], groups,
                                                              directory / "output/calibration-dataset", directory))
                        sample_root = directory / "output/calibration-dataset"
                        progress.update(phase="packing_samples")
                        with zipfile.ZipFile(directory / "output/calibration-samples.zip", "w", compression=zipfile.ZIP_STORED) as archive:
                            archive.write(sample_root/'selection.json', 'selection.json')
                            for group in groups:
                                for role in group['usable_roles']:
                                    image = sample_root/'frames'/role/(group['key']+'.jpg')
                                    archive.write(image, image.relative_to(sample_root))
                    write_json(directory / "output/selected-samples.json", {"groups": groups, "selected_groups": len(groups),
                        "usable_images": sum(len(g["usable_roles"]) for g in groups),
                        "policy": "complete_board_rate_v1" if p.get('sample_rate_hz') else "detected_unique_v1"})
                except (ValueError, RuntimeError, OSError) as error:
                    # A sample-export failure cannot invalidate an intact raw recording.
                    write_json(directory / "output/sample-export-error.json", {"error": str(error)})
                    print(f"标定图集未生成，原始录包已保留：{error}", file=sys.stderr, flush=True)
    else:
        raise ValueError("不支持的 SDK 作业")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(str(error), file=sys.stderr, flush=True)
        raise SystemExit(1)
