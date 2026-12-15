# SPDX-License-Identifier: MPL-2.0
"""Unit tests for the standalone ORBVI Studio 4VL calibration backend."""

import hashlib
import io
import json
import subprocess
import sys
import threading
import time
import unittest
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from hscalib.store import write_json
from hscalib.progress import PhaseProgress
from hscalib.vins_bag import BagIndex, IMU
from hscalib.vins_quality import RULES, evaluate
from hscalib.vins_solve import commands
from hscalib.vins_task import run_container
from studio_calibration.server import CalibrationHandler, CalibrationServer
from studio_calibration.service import StudioCalibrationService
from studio_calibration.vins_board_install import VINS_FILES, default_ssh_call, write_vins_to_board


class StudioCalibrationTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.service = StudioCalibrationService(
            self.root / "data",
            self.root / "config.json",
            auto_worker=False,
        )
        self.server = ThreadingHTTPServer(
            ("127.0.0.1", 0),
            partial(CalibrationHandler, service=self.service),
        )
        self.port = self.server.server_port
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self._tmp.cleanup()

    def _get(self, path: str):
        req = Request(
            f"http://127.0.0.1:{self.port}{path}",
            headers={"Origin": "http://localhost:8080"},
        )
        with urlopen(req, timeout=5) as resp:
            return resp.status, dict(resp.headers), resp.read()

    def _post(self, path: str, body: dict):
        raw = json.dumps(body).encode("utf-8")
        req = Request(
            f"http://127.0.0.1:{self.port}{path}",
            data=raw,
            method="POST",
            headers={
                "Content-Type": "application/json",
                "Origin": "http://localhost:8080",
            },
        )
        with urlopen(req, timeout=5) as resp:
            return resp.status, dict(resp.headers), json.loads(resp.read().decode("utf-8"))

    def test_worker_supervision_respects_locks_and_no_worker(self) -> None:
        with CalibrationServer(('127.0.0.1', 0), self.service, auto_worker=True) as server, \
                patch('studio_calibration.service.worker_locked') as locked, \
                patch('studio_calibration.service.subprocess.Popen') as spawn:
            server.next_worker_check = 0
            locked.return_value = True
            server.service_actions()
            spawn.assert_not_called()
            locked.return_value = False
            server.next_worker_check = 0
            server.service_actions()
            spawn.assert_called_once()
            spawn.return_value.poll.return_value = None
            server.next_worker_check = 0
            server.service_actions()
            spawn.assert_called_once()
            spawn.return_value.poll.return_value = 1
            server.next_worker_check = 0
            server.service_actions()
            self.assertEqual(spawn.call_count, 2)
            server.auto_worker = False
            server.next_worker_check = 0
            server.service_actions()
            self.assertEqual(spawn.call_count, 2)

    def test_export_uses_recorded_clock_without_changing_capture(self) -> None:
        store = self.service.store
        capture = '77777777-7777-4777-8777-777777777777'
        root = store.directory(capture)
        artifacts = []
        for name in ('output/capture.mcap', 'output/rectification-profile.json', 'inputs/camera_config.yaml'):
            path = root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b'test')
            artifacts.append({'path': name, 'sha256': hashlib.sha256(b'test').hexdigest()})
        store.enqueue(capture, dict(kind='capture_vins', sn='test', model='4VL',
                      a_dependency={'sha256': artifacts[-1]['sha256']},
                      parameters=dict(pair_id=0, timing=dict(clock='sensor', correction='none'))))
        store.finish(capture, 'succeeded', dict(capture_complete=True, artifacts=artifacts,
                     report=dict(image_timestamp_domain='realtime')))
        with patch('hscalib.vins.tool_snapshot', return_value={}):
            job = self.service.start_export_vins(dict(sn='test', capture_job_id=capture))
        self.assertEqual(job['parameters']['timing'], dict(clock='realtime', correction='none'))
        self.assertEqual(store.get(capture)['request']['parameters']['timing']['clock'], 'sensor')

    def test_bag_readback_accepts_stereo_ties_but_rejects_bad_stamps(self) -> None:
        left, right = '/stereo/left', '/stereo/right'
        def index(entries):
            result = BagIndex()
            for topic, stamp in entries:
                result.add(topic, stamp)
            return result
        written = index([(IMU, 1), (left, 2), (right, 2)])
        written.verify(index([(IMU, 1), (right, 2), (left, 2)]))
        with self.assertRaises(ValueError):
            written.verify(index([(IMU, 1), (left, 2)]))
        with self.assertRaises(ValueError):
            written.verify(index([(IMU, 1), (left, 2), (right, 3)]))
        with self.assertRaises(ValueError):
            written.add(right, 2)

    def test_vins_time_padding_only_changes_imu_optimization(self) -> None:
        for pair in range(4):
            steps = dict(commands(self.root / f'{pair}.bag', self.root / 'imu.yaml', 30))
            self.assertNotIn('--timeoffset-padding', steps['camera'])
            imu = steps['imucam']
            self.assertAlmostEqual(float(imu[imu.index('--timeoffset-padding') + 1]), 0.08)
            self.assertNotIn('--no-time-calibration', imu)
            self.assertEqual(imu[imu.index('--cams') + 1], str(self.root / f'{pair}-camchain.yaml'))

    def test_vins_error_surfaces_pair_and_spline_failure(self) -> None:
        progress = PhaseProgress(self.root / 'solve-progress.json')
        progress.update(vins_stage='imucam', vins_pair_id=0)
        (self.root / 'output').mkdir()
        (self.root / 'output/0-imucam.log').write_text('Spline Coefficient Buffer Exceeded')
        request = {'tool': {'runner': {'command': ['kalibr']}}}
        with patch('hscalib.vins_task.subprocess.run', side_effect=subprocess.CalledProcessError(1, 'kalibr')):
            with self.assertRaisesRegex(RuntimeError, '前—右.*0.bag.*时间偏移.*0-imucam.log'):
                run_container(request, self.root, progress, 'solve')

    def test_status_and_config_roundtrip(self) -> None:
        status, headers, raw = self._get("/api/calibration/status")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Access-Control-Allow-Origin"), "http://localhost:8080")
        payload = json.loads(raw.decode("utf-8"))
        self.assertEqual(payload["service"], "orbvi-studio-calibration")
        self.assertEqual(payload["profile"]["a"]["columns"], 11)
        self.assertEqual(payload["profile"]["b"]["required_positions"], 12)
        self.assertIn("installation", payload["tools"])

        code, _, updated = self._post(
            "/api/calibration/config",
            {"vins_board_dir": "/home/orbvi/vins_config", "vins_ssh_user": "orbvi", "vins_ssh_port": 2222},
        )
        self.assertEqual(code, 200)
        self.assertEqual(updated["vins_board_dir"], "/home/orbvi/vins_config")
        self.assertEqual(updated["vins_ssh_port"], 2222)

    def test_device_state_and_export_a(self) -> None:
        sn = "ORBVI4VL000001"
        job_id = "11111111-1111-4111-8111-111111111111"
        job_dir = self.service.store.directory(job_id)
        out_dir = job_dir / "output"
        out_dir.mkdir(parents=True)
        (out_dir / "camera_config.yaml").write_text("%YAML:1.0\n---\n", encoding="utf-8")
        (out_dir / "tscm_report.json").write_text('{"schema_version":"tscm-report-v1"}\n', encoding="utf-8")
        cam_sha = hashlib.sha256((out_dir / "camera_config.yaml").read_bytes()).hexdigest()

        self.service.store.enqueue(job_id, {"kind": "solve_a", "sn": sn, "model": "4VL", "parameters": {}})
        self.service.store.finish(
            job_id,
            "succeeded",
            {
                "solver_status": "succeeded",
                "quality_status": "passed",
                "artifacts": [{"path": "output/camera_config.yaml", "sha256": cam_sha, "bytes": 15}],
                "metrics": [],
            },
        )

        # Confirm/freeze A
        code, _, confirmed = self._post("/api/calibration/a/confirm", {"job_id": job_id})
        self.assertEqual(code, 200)
        self.assertEqual(confirmed["frozen_a"]["job_id"], job_id)

        # State reflects frozen A for both Camera B and VINS
        status, _, raw = self._get(f"/api/calibration/state?sn={sn}")
        self.assertEqual(status, 200)
        state = json.loads(raw.decode("utf-8"))
        self.assertEqual(state["frozen_a"]["job_id"], job_id)
        self.assertEqual(state["vins"]["frozen_a"]["job_id"], job_id)
        self.assertEqual(state["camera_b"]["required_count"], 12)

        # Export A zip
        status, _, zip_bytes = self._get(f"/api/calibration/jobs/{job_id}/export-a")
        self.assertEqual(status, 200)
        with ZipFile(io.BytesIO(zip_bytes)) as archive:
            names = set(archive.namelist())
            self.assertIn(f"{sn}-camera-a/camera_config.yaml", names)
            self.assertIn(f"{sn}-camera-a/tscm_report.json", names)

    @patch('studio_calibration.vins_board_install.subprocess.run')
    @patch.dict('os.environ', {'SSH_ASKPASS': '', 'SSH_ASKPASS_REQUIRE': ''})
    def test_vins_ssh_uses_local_credentials(self, run) -> None:
        args = ('192.168.3.100', 'orbvi', 2222, 'true')
        run.return_value = subprocess.CompletedProcess([], 255, '', 'Permission denied (publickey,password).')
        with self.assertRaisesRegex(ValueError, 'SSH 登录失败'):
            default_ssh_call(*args)
        argv = run.call_args.args[0]
        self.assertIn('NumberOfPasswordPrompts=1', argv)
        self.assertIn('BatchMode=yes', argv)
        self.assertEqual(argv[-2:], ['orbvi@192.168.3.100', 'sh -se'])
        self.assertNotIn('env', run.call_args.kwargs)
        with patch.dict('os.environ', {'SSH_ASKPASS': '/test/helper', 'SSH_ASKPASS_REQUIRE': 'force'}):
            run.return_value = subprocess.CompletedProcess([], 0, 'ok', '')
            default_ssh_call(*args)
            self.assertIn('BatchMode=no', run.call_args.args[0])
        run.return_value = subprocess.CompletedProcess([], 1, '', 'sudo: a password is required')
        with self.assertRaisesRegex(ValueError, '免密 sudo'):
            default_ssh_call(*args)
        run.return_value = subprocess.CompletedProcess([], 0, 'ok', '')
        default_ssh_call('localhost', 'test', 22, 'true')
        self.assertIn('BatchMode=yes', run.call_args.args[0])
        key = self.root / 'identity'
        key.touch()
        default_ssh_call(*args, identity_file=str(key))
        self.assertIn('BatchMode=yes', run.call_args.args[0])
        self.assertIn(str(key.resolve()), run.call_args.args[0])

    def test_write_vins_to_board_verifies_sha256(self) -> None:
        job_id = "22222222-2222-4222-8222-222222222222"
        job_dir = self.root / "vins-job"
        fisheye_dir = job_dir / "output" / "fisheye_8s"
        fisheye_dir.mkdir(parents=True)
        expected_hashes = {}
        for name in VINS_FILES:
            content = f"# {name}\nvalue: 1\n".encode("utf-8")
            (fisheye_dir / name).write_bytes(content)
            expected_hashes[name] = hashlib.sha256(content).hexdigest()

        commands = []

        def fake_ssh(cmd: str, timeout: int = 30) -> str:
            commands.append(cmd)
            prefix = "/var/lib/board-calib/fisheye_8s"
            return "\n".join(f"{expected_hashes[n]}  {prefix}/{n}" for n in VINS_FILES) + "\n"

        receipt = write_vins_to_board(
            job_dir,
            job_id,
            "ORBVI4VL000001",
            "192.168.101.127",
            ssh_call=fake_ssh,
        )
        self.assertTrue(receipt["readback_verified"])
        self.assertEqual(len(receipt["files"]), 9)
        self.assertTrue((job_dir / "vins-board-write.json").is_file())
        self.assertEqual(len(commands), 1)
        script = commands[0]
        self.assertNotIn("backup_dir", receipt)
        self.assertNotIn(".studio-backups", script)
        self.assertNotIn("cp -", script)
        self.assertLess(script.index("sudo -n sha256sum -c"), script.index("sudo -n mv"))
        self.assertLess(script.index("sudo -n mv"), script.index("sudo -n sha256sum --"))
        self.assertEqual(script.count('sudo -n tee'), 9)
        with self.assertRaisesRegex(ValueError, '回读校验失败'):
            write_vins_to_board(job_dir, job_id, "ORBVI4VL000001", "192.168.101.127",
                                ssh_call=lambda *args, **kwargs: "")

        with self.assertRaises(ValueError):
            write_vins_to_board(
                job_dir,
                job_id,
                "ORBVI4VL000001",
                "192.168.101.127",
                board_dir="/var/lib/board-calib/../etc",
                ssh_call=fake_ssh,
            )

    def test_station_b_positions_and_vins_export_endpoints(self) -> None:
        sn = "ORBVI4VL000002"
        a_id = "33333333-3333-4333-8333-333333333333"
        a_dir = self.service.store.directory(a_id) / "output"
        a_dir.mkdir(parents=True)
        (a_dir / "camera_config.yaml").write_text("%YAML:1.0\n---\n", encoding="utf-8")
        cam_sha = hashlib.sha256((a_dir / "camera_config.yaml").read_bytes()).hexdigest()
        self.service.store.enqueue(a_id, {"kind": "solve_a", "sn": sn, "model": "4VL", "parameters": {}})
        self.service.store.finish(
            a_id,
            "succeeded",
            {
                "solver_status": "succeeded",
                "quality_status": "passed",
                "artifacts": [{"path": "output/camera_config.yaml", "sha256": cam_sha, "bytes": 15}],
            },
        )
        self.service.confirm_a({"job_id": a_id})

        # Add one Station B extracted position (cam0, angle 2)
        b_ext_id = "44444444-4444-4444-8444-444444444444"
        self.service.store.enqueue(
            b_ext_id,
            {
                "kind": "extract_b",
                "sn": sn,
                "model": "4VL",
                "a_dependency": {"job_id": a_id, "sha256": cam_sha},
                "b_target": {"camera_index": 0, "angle_index": 2},
                "parameters": {},
            },
        )
        self.service.store.finish(b_ext_id, "succeeded", {"extraction_complete": True, "camera_indices": [0]})

        # Add a completed VINS solve with export zip
        vins_id = "55555555-5555-4555-8555-555555555555"
        vins_out = self.service.store.directory(vins_id) / "output"
        vins_out.mkdir(parents=True)
        with ZipFile(vins_out / "fisheye_8s-experimental.zip", "w") as archive:
            archive.writestr("fisheye_8s/fisheye_stereo_imu_config.yaml", "%YAML:1.0\n")
        (vins_out / "vins-report.json").write_text('{"schema_version":"hscalib-vins-result-v1"}\n', encoding="utf-8")
        self.service.store.enqueue(
            vins_id,
            {
                "kind": "solve_vins",
                "sn": sn,
                "model": "4VL",
                "a_dependency": {"job_id": a_id, "sha256": cam_sha},
                "parameters": {},
            },
        )
        self.service.store.finish(vins_id, "succeeded", {"solver_status": "succeeded", "metrics": []})

        status, _, raw = self._get(f"/api/calibration/state?sn={sn}")
        self.assertEqual(status, 200)
        state = json.loads(raw.decode("utf-8"))
        self.assertEqual(state["camera_b"]["completed_count"], 1)
        self.assertIn("0-2", state["camera_b"]["positions"])
        self.assertEqual(state["vins"]["latest_solve"]["id"], vins_id)

        status, _, vins_zip = self._get(f"/api/calibration/jobs/{vins_id}/export-vins/fisheye_8s-experimental.zip")
        self.assertEqual(status, 200)
        with ZipFile(io.BytesIO(vins_zip)) as archive:
            self.assertIn("fisheye_8s/fisheye_stereo_imu_config.yaml", archive.namelist())

        status, _, report_bytes = self._get(f"/api/calibration/jobs/{vins_id}/export-vins/vins-report.json")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(report_bytes.decode("utf-8"))["schema_version"], "hscalib-vins-result-v1")

    def test_vins_trial_thresholds_and_legacy_reprojection(self) -> None:
        for grade in ('excellent', 'pass'):
            metrics = []
            for key, _, _, scale, excellent, limit, sources in RULES:
                for prefix in sources or ['']:
                    metrics.append(dict(name=f'{prefix}/{key}' if prefix else key,
                                        value=(excellent if grade == 'excellent' else limit) / scale))
            quality = evaluate(metrics, self.root)
            self.assertEqual([item['grade'] for item in quality['items']], [grade] * 9)
            self.assertFalse(quality['blocked'])

        for index in range(4):
            (self.root / f'{index}-results-imucam.txt').write_text(
                'Reprojection error (cam0) [px]:   mean 0.1, median 0.09\n'
                'Reprojection error (cam1) [px]:   mean 0.5, median 0.11\n')
        item = evaluate([], self.root)['items'][0]
        self.assertEqual(item['grade'], 'pass')
        self.assertEqual(len(item['samples']), 8)
        self.assertEqual(item['samples'][0]['value'], 0.5)
        (self.root / '0-results-imucam.txt').unlink()
        self.assertEqual(evaluate([], self.root)['items'][0]['grade'], 'unknown')

    @patch('studio_calibration.service.write_vins_to_board', return_value={'ok': True})
    def test_vins_blocks_zip_and_write_only_above_two_failed_categories(self, write_board) -> None:
        store = self.service.store
        ident = '55555555-5555-4555-8555-555555555555'
        out = store.directory(ident) / 'output'
        out.mkdir(parents=True)
        (out / 'fisheye_8s-experimental.zip').write_bytes(b'zip')
        (out / 'vins-report.json').write_text('{}')
        store.enqueue(ident, dict(kind='solve_vins', sn='test', model='4VL', parameters={}))
        metrics = [dict(name='pair0/baseline_error_m', value=0.003),
                   dict(name='pair1/baseline_error_m', value=0.004),
                   dict(name='timeshift_spread_s', value=0.0011)]
        result = dict(solver_status='succeeded', metrics=metrics)
        store.finish(ident, 'succeeded', result)
        export = f'/api/calibration/jobs/{ident}/export-vins'
        write = '/api/calibration/vins/write-board'
        body = dict(job_id=ident, overwrite_without_backup=True, host='localhost')
        quality = self.service.device_state('test')['vins']['latest_solve']['vins_quality']
        self.assertEqual(quality['failed_count'], 2)
        self.assertEqual(quality['items'][1]['samples'][0]['value'], 4)
        self.assertFalse(quality['blocked'])
        self.assertEqual(self._get(export)[0], 200)
        # A stale client promising a backup must not trigger an unbacked overwrite.
        with self.assertRaises(HTTPError) as stale:
            self._post(write, dict(job_id=ident, write_confirmed=True, host='localhost'))
        self.assertEqual(stale.exception.code, 400)
        stale.exception.close()
        write_board.assert_not_called()
        self.assertEqual(self._post(write, body)[0], 200)
        write_board.assert_called_once()
        self.assertNotIn('use_sudo', write_board.call_args.kwargs)

        metrics.append(dict(name='physical_loop_rotation_error_deg', value=0.501))
        store.finish(ident, 'succeeded', result)
        quality = self.service.device_state('test')['vins']['latest_solve']['vins_quality']
        self.assertEqual(quality['failed_count'], 3)
        self.assertTrue(quality['blocked'])
        with self.assertRaises(HTTPError) as zip_error:
            self._get(export + '/fisheye_8s-experimental.zip')
        self.assertEqual(zip_error.exception.code, 400)
        zip_error.exception.close()
        with self.assertRaises(HTTPError) as write_error:
            self._post(write, body)
        self.assertEqual(write_error.exception.code, 400)
        write_error.exception.close()
        write_board.assert_called_once()
        self.assertEqual(self._get(export + '/vins-report.json')[0], 200)

    def test_automatic_solver_policy_and_offline_only_import(self) -> None:
        # Verify online pull endpoint does NOT exist (offline import only)
        with self.assertRaises(HTTPError) as ctx:
            self._post("/api/calibration/runtime/pull", {"image": "example:latest"})
        self.assertEqual(ctx.exception.code, 404)

        # 1. Linux prefers native commands automatically when configured and present
        native_bin = self.root / "fake_native_solver.sh"
        native_bin.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        native_bin.chmod(0o755)
        linux_svc = StudioCalibrationService(
            self.root / "linux-data",
            self.root / "linux-config.json",
            auto_worker=False,
            host_os="linux",
            host_arch="x86_64",
        )
        linux_svc.update_config(
            {
                "tools_inline": {
                    "tools": {
                        "extract_b": {"command": [str(native_bin)], "revision": "native-fast-ext"},
                        "solve_b": {"command": [str(native_bin)], "revision": "native-fast-solve"},
                        "export_vins": {"command": [str(native_bin)], "revision": "native-vins-exp"},
                        "solve_vins": {"command": [str(native_bin)], "revision": "native-vins-solve"},
                    }
                }
            }
        )
        linux_rt = linux_svc.runtime_check(force=True)
        self.assertEqual(linux_rt["policy"], "linux_native_first")
        self.assertTrue(linux_rt["offline_import_only"])
        self.assertFalse(linux_rt["docker_needed"])
        self.assertEqual(linux_rt["solvers"]["fast"]["backend"], "native")
        self.assertTrue(linux_rt["solvers"]["fast"]["ready"])
        self.assertEqual(linux_rt["solvers"]["kalibr"]["backend"], "native")
        self.assertTrue(linux_rt["solvers"]["kalibr"]["ready"])

        # 2. macOS / Windows always use local Docker and support offline archive import
        mac_svc = StudioCalibrationService(
            self.root / "mac-data",
            self.root / "mac-config.json",
            auto_worker=False,
            host_os="darwin",
            host_arch="arm64",
        )
        archive = self.root / "orbvi-fast-arm64.tar.gz"
        archive.write_bytes(b"fake-tar-payload")
        fake_img_id = "sha256:" + "a" * 64

        def fake_subprocess_run(cmd, *args, **kwargs):
            joined = " ".join(str(c) for c in cmd)
            if "info --format" in joined:
                return subprocess.CompletedProcess(
                    cmd,
                    0,
                    stdout=json.dumps({"ServerVersion": "27.1.0", "Architecture": "aarch64", "MemTotal": 12 * 1024**3}),
                    stderr="",
                )
            if "load -i" in joined:
                return subprocess.CompletedProcess(cmd, 0, stdout="Loaded image: orbvi/fast-calib2:v1.2\n", stderr="")
            if "image inspect" in joined:
                return subprocess.CompletedProcess(
                    cmd,
                    0,
                    stdout=json.dumps(
                        [
                            {
                                "Id": fake_img_id,
                                "RepoTags": ["orbvi/fast-calib2:v1.2"],
                                "Architecture": "arm64",
                                "Size": 1_500_000_000,
                                "Created": "2026-12-10T00:00:00Z",
                                "Config": {"Labels": {}},
                            }
                        ]
                    ),
                    stderr="",
                )
            return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

        with (
            patch("studio_calibration.docker_runtime.find_docker_executable", return_value="/usr/local/bin/docker"),
            patch("studio_calibration.docker_runtime.subprocess.run", side_effect=fake_subprocess_run),
        ):
            before = mac_svc.runtime_check(force=True)
            self.assertEqual(before["policy"], "local_docker")
            self.assertTrue(before["docker_needed"])
            self.assertFalse(before["solvers"]["fast"]["ready"])

            import_job = mac_svc.import_offline_image({"archive_path": str(archive), "target": "fast"})
            deadline = time.time() + 5.0
            while import_job["status"] == "running" and time.time() < deadline:
                time.sleep(0.05)
                import_job = mac_svc.get_import_job(import_job["id"])

            self.assertEqual(import_job["status"], "succeeded", import_job.get("error"))
            self.assertEqual(import_job["bound_roles"], ["fast"])

            after = mac_svc.runtime_check(force=True)
            self.assertTrue(after["solvers"]["fast"]["ready"])
            self.assertEqual(after["solvers"]["fast"]["image"]["id"], fake_img_id)
            self.assertFalse(after["solvers"]["fast"]["arch_mismatch"])
            # Persisted in config and wired to fast_container.py automatically
            self.assertIn("--image", mac_svc._tools["tools"]["solve_b"]["command"])
            self.assertIn(fake_img_id, mac_svc._tools["tools"]["solve_b"]["command"])

        # Reject invalid archive extension
        bad_file = self.root / "not-an-archive.txt"
        bad_file.write_text("hello", encoding="utf-8")
        with self.assertRaises(ValueError):
            mac_svc.import_offline_image({"archive_path": str(bad_file), "target": "fast"})

    def test_guidance_live_skew_matches_sampler_policy(self) -> None:
        from hscalib.guidance import evaluate

        board = {"columns": 2, "rows": 2}
        corners = [[100.0, 100.0], [200.0, 100.0], [100.0, 200.0], [200.0, 200.0]]
        record = {
            "seq": 1,
            "recording": True,
            "clock": "realtime",
            "views": {
                "front": {"status": "detected", "width": 1280, "height": 1088, "timestamp_ns": "1000000000", "corners": corners},
                "right": {"status": "detected", "width": 1280, "height": 1088, "timestamp_ns": "1000000000", "corners": corners},
                "rear": {"status": "detected", "width": 1280, "height": 1088, "timestamp_ns": "1004995000", "corners": corners},
                "left": {"status": "detected", "width": 1280, "height": 1088, "timestamp_ns": "1000000000", "corners": corners},
            },
        }
        # With max_skew_ns=0, a 5ms skewed group must NOT light up green cells during live recording
        strict = evaluate([record], board, max_skew_ns=0)
        self.assertEqual(strict["cameras"]["rear"]["adopted"], 0)
        self.assertEqual(strict["cameras"]["rear"]["rejected"].get("skew_exceeded"), 1)

        # With default 15ms max_skew_ns, the 5ms skewed group is adopted cleanly
        relaxed = evaluate([record], board, max_skew_ns=15_000_000)
        self.assertEqual(relaxed["cameras"]["rear"]["adopted"], 1)
        self.assertEqual(self.service._profile["a"]["max_skew_ns"], 15_000_000)

    def test_capture_b_accepts_livox_custom_msg_schema(self) -> None:
        from hscalib.adapters import collect

        job_dir = self.root / "cap-b-custom-msg"
        output = job_dir / "output"
        output.mkdir(parents=True)
        (output / "capture.mcap").write_bytes(b"mcap-stub")
        (output / "capture-report.json").write_text(
            json.dumps(
                {
                    "schema_version": "hscalib-capture-v1",
                    "complete": True,
                    "device_sn": "OV4LA26ATQYX7G",
                    "device_model": "orbvi-4vl",
                    "image_messages": 240,
                }
            ),
            encoding="utf-8",
        )
        (output / "capture-report.json.inspection.json").write_text(
            json.dumps(
                {
                    "schema_version": "hscalib-mcap-inspect-v1",
                    "complete": True,
                    "topics": {
                        "/orbvi/camera/cam0": {"schema": "sensor_msgs/msg/Image", "messages": 60},
                        "/orbvi/camera/cam1": {"schema": "sensor_msgs/msg/Image", "messages": 60},
                        "/orbvi/camera/cam2": {"schema": "sensor_msgs/msg/Image", "messages": 60},
                        "/orbvi/camera/cam3": {"schema": "sensor_msgs/msg/Image", "messages": 60},
                        "/orbvi/lidar/custom": {"schema": "livox_ros_driver2/msg/CustomMsg", "messages": 57},
                    },
                }
            ),
            encoding="utf-8",
        )
        request = {
            "kind": "capture_b",
            "sn": "OV4LA26ATQYX7G",
            "model": "4VL",
            "parameters": {},
        }
        result = collect(request, job_dir, 0)
        self.assertTrue(result["capture_complete"])

    def test_fast_container_tmpfs_staging_and_rewrite(self) -> None:
        from scripts.fast_container import TMPFS_OUTPUT_ROOT, _rewrite_output_paths, _stage_tmpfs_wrapper

        wrapper = _stage_tmpfs_wrapper(["--mode", "extract", "--output", TMPFS_OUTPUT_ROOT], "/host/out")
        self.assertEqual(wrapper[0], "-c")
        self.assertIn(f"rm -rf {TMPFS_OUTPUT_ROOT}", wrapper[1])
        self.assertNotIn(f"mkdir -p {TMPFS_OUTPUT_ROOT}", wrapper[1])
        self.assertIn("copy_function=shutil.copyfile", wrapper[1])

        out_dir = self.root / "fast-out"
        (out_dir / "visualization").mkdir(parents=True)
        (out_dir / "run_0").mkdir(parents=True)
        (out_dir / "scene.json").write_text(
            json.dumps({"image": f"{TMPFS_OUTPUT_ROOT}/visualization/scene-0-cam0.jpg"}),
            encoding="utf-8",
        )
        (out_dir / "run_0" / "report.json").write_text(
            json.dumps({"out": f"{TMPFS_OUTPUT_ROOT}/run_0"}),
            encoding="utf-8",
        )
        _rewrite_output_paths(out_dir, [(TMPFS_OUTPUT_ROOT, str(out_dir))])
        self.assertNotIn(TMPFS_OUTPUT_ROOT, (out_dir / "scene.json").read_text(encoding="utf-8"))
        self.assertNotIn(TMPFS_OUTPUT_ROOT, (out_dir / "run_0" / "report.json").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
