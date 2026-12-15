// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { app } from "electron";
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync } from "node:fs";
import { createConnection } from "node:net";
import { delimiter, join, resolve } from "node:path";

import Logger from "@lichtblick/log";

const log = Logger.getLogger(__filename);
const HOST = "127.0.0.1";
export const DEFAULT_CALIBRATION_PORT = 8858;

function resolveCalibrationPython(root: string): string {
  const override = process.env.ORBVI_CALIBRATION_PYTHON?.trim();
  if (override != undefined && override.length > 0) {
    return override;
  }

  const bundledCandidates =
    process.platform === "win32"
      ? [
          join(root, "stage", "python", "python.exe"),
          join(root, "stage", "python", "Scripts", "python.exe"),
        ]
      : [
          join(root, "stage", "python", "bin", "python3"),
          join(root, "stage", "python", "bin", "python"),
        ];

  for (const candidate of bundledCandidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  if (process.platform === "darwin" && existsSync("/opt/homebrew/bin/python3")) {
    return "/opt/homebrew/bin/python3";
  }
  return process.platform === "win32" ? "python" : "python3";
}

export function startOrbviCalibration({
  port = DEFAULT_CALIBRATION_PORT,
}: { port?: number } = {}): void {
  const root = app.isPackaged
    ? join(process.resourcesPath, "orbvi-calibration")
    : resolve(app.getAppPath(), "../../native/orbvi-calibration");
  const entry = join(root, "studio_calibration", "__main__.py");
  if (!existsSync(entry)) {
    log.info(
      "ORBVI calibration service was not bundled. Using an existing local calibration service if available.",
    );
    return;
  }

  const probe = createConnection({ host: HOST, port });
  probe.setTimeout(1_000);
  probe.once("connect", () => {
    probe.destroy();
  });
  probe.once("timeout", () => {
    probe.destroy();
  });
  probe.once("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "ECONNREFUSED") {
      log.warn("Could not check the local ORBVI calibration service", error);
      return;
    }

    const userData = app.getPath("userData");
    const dataDir = process.env.ORBVI_CALIBRATION_DATA ?? join(userData, "orbvi-calibration");
    const configPath =
      process.env.ORBVI_CALIBRATION_CONFIG ?? join(userData, "orbvi-calibration-config.json");
    const python = resolveCalibrationPython(root);

    try {
      const logfile = openSync(join(userData, "orbvi-calibration.log"), "a");
      try {
        const existingPythonPath = process.env.PYTHONPATH;
        const pythonPath =
          existingPythonPath != undefined && existingPythonPath.length > 0
            ? `${root}${delimiter}${existingPythonPath}`
            : root;
        const child = spawn(
          python,
          [
            "-m",
            "studio_calibration",
            "--host",
            HOST,
            "--port",
            String(port),
            "--data",
            dataDir,
            "--config",
            configPath,
          ],
          {
            cwd: root,
            env: {
              ...process.env,
              PYTHONPATH: pythonPath,
            },
            stdio: ["ignore", logfile, logfile],
            windowsHide: true,
          },
        );
        const stop = () => {
          child.kill(process.platform === "win32" ? undefined : "SIGTERM");
        };
        app.once("before-quit", stop);
        child.once("close", () => {
          app.removeListener("before-quit", stop);
        });
        child.once("error", (failure) => {
          log.error("Could not start the bundled ORBVI calibration service", failure);
        });
      } finally {
        closeSync(logfile);
      }
    } catch (failure) {
      log.error("Could not open the ORBVI calibration service log", failure);
    }
  });
}
