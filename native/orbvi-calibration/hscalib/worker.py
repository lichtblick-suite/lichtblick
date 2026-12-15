import fcntl
import os
import signal
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from .adapters import artifacts, collect
from .jobs import command_for, prepare_inputs
from .progress import PhaseProgress
from .store import Store, now, read_json, sha256, write_json


def run_job(store, job, stop=lambda: False, lock_fd=None):
    request = job["request"]
    directory = store.directory(job["id"])
    result = None
    process = None
    progress = PhaseProgress(directory / ("capture-progress.json" if request["kind"].startswith("capture_") else "solve-progress.json"))
    try:
        if request.get('preparation'):
            prepare_inputs(request, progress, stop)
        progress.update(phase="validating_inputs")
        for item in request["inputs"]:
            if sha256(item["path"]) != item["sha256"]:
                raise ValueError("输入快照 SHA 改变，拒绝求解")
        tool = request["tool"]
        if sha256(tool["command"][0]) != tool["executable_sha256"]:
            raise ValueError("求解器文件已改变，请新建作业")
        for path, expected in tool.get("command_file_sha256", {}).items():
            if sha256(path) != expected:
                raise ValueError("求解命令引用的文件已改变，请新建作业")
        command = command_for(request, directory)
        started = now()
        write_json(directory / "execution.json", {"command": command, "started": started, "tool": tool})
        with (directory / "solver.log").open("wb") as log:
            # A surviving native solver holds this lock if the worker is killed.
            # A new worker cannot recover/reuse the queue while that solve writes.
            environment = os.environ.copy()
            if tool.get("backend") in ("sdk_library", "vins"):
                from pathlib import Path
                environment["PYTHONPATH"] = str(Path(__file__).resolve().parent.parent)
            process = subprocess.Popen(command, cwd=directory, env=environment, stdout=log, stderr=subprocess.STDOUT,
                                       start_new_session=True, pass_fds=() if lock_fd is None else (lock_fd,))
            write_json(directory / "execution.json", {"command": command, "started": started, "pid": process.pid, "tool": tool})
            deadline = time.monotonic() + request["timeout_seconds"] if request["timeout_seconds"] else float("inf")
            stop_sent = False
            while process.poll() is None:
                if request["kind"].startswith("capture_") and (directory / "stop-requested").exists() and not stop_sent and read_json(progress.path).get("phase") != "validating_inputs":
                    process.send_signal(signal.SIGINT)
                    stop_sent = True
                if request["kind"].endswith("_vins") and (directory / "cancel-requested").exists():
                    raise InterruptedError("操作员取消 VINS 任务，已保留日志和产物")
                if stop() or time.monotonic() >= deadline:
                    raise InterruptedError("worker 停止" if stop() else "求解超过配置的时间预算")
                time.sleep(0.2)
        progress.update(phase="verifying_inputs")
        for item in request["inputs"]:
            if sha256(item["path"]) != item["sha256"]:
                raise ValueError("执行期间输入快照 SHA 改变，拒绝接受结果")
        progress.update(phase='hashing_recording' if request['kind']=='capture_a' else "collecting_results")
        result = collect(request, directory, process.returncode)
        status = "succeeded" if result["solver_status"] == "succeeded" or result.get("capture_complete") or result.get("preview_complete") or result.get("guidance_complete") or result.get("extraction_complete") or result.get("export_complete") else "failed"
        write_json(directory / "job-result.json", result)
        store.finish(job["id"], status, result, result.get("failure_reason") or None)
        progress.update(phase="finished" if status == "succeeded" else "failed")
    except Exception as error:
        if process is not None and process.poll() is None:
            try:
                os.killpg(process.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait()
        status = "interrupted" if isinstance(error, InterruptedError) else "failed"
        result = {"solver_status": "failed", "quality_status": "not_evaluated", "failure_reason": str(error),
                  "exit_code": process.returncode if process else None, "installation_status": "not_run"}
        if request["kind"] in ("extract_b", "solve_b", "capture_vins", "export_vins", "solve_vins"):
            try:
                result["artifacts"] = artifacts(directory, skip=("dataset/left", "dataset/right") if request["kind"] == "export_vins" else ())
                visual = directory / "output/visualization/visualization.json"
                if visual.is_file():
                    result["visualization"] = read_json(visual, opencv=True)
            except (OSError, ValueError) as artifact_error:
                result["artifact_error"] = str(artifact_error)
        write_json(directory / "job-result.json", result)
        store.finish(job["id"], status, result, str(error))
        progress.update(phase=status, error=str(error))
    finally:
        if process is not None:
            execution = {"command": command, "started": started, "finished": now(), "exit_code": process.returncode, "tool": tool}
            write_json(directory / "execution.json", execution)


def _schedule(store, stop, lock_fd, once=False, runner=None):
    runner = run_job if runner is None else runner
    if once:
        write_json(store.root / "worker-heartbeat.json", {"pid": os.getpid(), "updated": now()})
        job = None if stop() else store.claim()
        if job:
            runner(store, job, stop, lock_fd)
        return
    # Device access is exclusive; an already-frozen offline input can be processed
    # while a preview or capture owns the device. Each resource keeps FIFO order.
    resources = (("capture", ("capture_a", "capture_b", "capture_vins")),
                 ("offline", ("solve_a", "solve_b", "replay_a", "preview_mcap", "extract_b", "export_a", "export_vins", "solve_vins")))
    cancelled = threading.Event()
    stopping = lambda: cancelled.is_set() or stop()
    active = {}
    with ThreadPoolExecutor(max_workers=2, thread_name_prefix="hscalib-job") as executor:
        try:
            while not stopping():
                for resource, future in list(active.items()):
                    if future.done():
                        future.result()
                        del active[resource]
                write_json(store.root / "worker-heartbeat.json", {"pid": os.getpid(), "updated": now()})
                for resource, kinds in resources:
                    if stopping():
                        break
                    if resource not in active:
                        job = store.claim(kinds=kinds)
                        if job:
                            active[resource] = executor.submit(runner, store, job, stopping, lock_fd)
                time.sleep(.2)
        finally:
            # Stop callbacks remain live until every runner has reaped its child.
            # The caller retains the sole worker lock throughout this shutdown.
            cancelled.set()
    for future in active.values():
        future.result()


def work(root, once=False):
    store = Store(root)
    with (store.root / "worker.lock").open("w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit("此数据目录已有 worker")
        stopped = threading.Event()

        def stop(signum, frame):
            stopped.set()

        signal.signal(signal.SIGTERM, stop)
        signal.signal(signal.SIGINT, stop)
        store.recover()
        _schedule(store, stopped.is_set, lock.fileno(), once)
