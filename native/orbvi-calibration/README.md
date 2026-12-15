# ORBVI Studio 4VL Calibration Service

Standalone local calibration backend for ORBVI Studio, reusing the verified `hscalib` engine from `mes-server` without PostgreSQL, NAS, or MES station login dependencies.

## Features

- **Camera Calibration (A)**: 4-camera live preview, TSCM checkerboard corner detection & 8×8 coverage guidance, supplemental capture, TSCM solving, quality gates (≤ 0.25 px mean reprojection error, ≥ 3 detections per camera, ≥ 1 adjacent co-visibility), export, and confirmation/freeze.
- **Camera–LiDAR Position Calibration (B)**: 4 cameras × 3 independent static angles (12 positions), 6-second static capture, FAST-Calib2 feature extraction, joint calibration, SDK package preparation (`validate_master.py` + `orbvi_calibration_master.json`), export (`board-files.zip`), and SDK installation with readback verification (`hscalib_calibration_install`).
- **VINS Calibration**: Independent 4-direction stereo-IMU calibration (`前—右`, `右—后`, `后—左`, `左—前`) reusing the latest confirmed Station A `camera_config.yaml`, rectified stereo preview, ROS1 bag export, Kalibr joint solve, `fisheye_8s-experimental.zip` export, and one-click SSH board directory write. Configure your local SSH agent or private key before writing. To use an existing OpenSSH password helper, set `SSH_ASKPASS` and `SSH_ASKPASS_REQUIRE=force` in the calibration service environment. It stages and verifies all nine files, overwrites them using `sudo -n` without creating backups, then checks SHA256 again on the board.

## Running Manually

```bash
PYTHONPATH=native/orbvi-calibration python3 -m studio_calibration \
  --port 8858 \
  --data ~/.orbvi-studio-calibration \
  --config /path/to/studio-calibration-config.json
```

See `config/tools.example.json` for the native tool configuration template (`sdk.library`, `extract_b`, `solve_b`, `installation`, `vins.library`, `export_vins`, `solve_vins`).
