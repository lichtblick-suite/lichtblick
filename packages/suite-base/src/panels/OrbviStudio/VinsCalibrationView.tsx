// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { ReactElement, useCallback, useEffect, useMemo, useState } from "react";

import {
  CalibrationSettingsPanel,
  JobLogDrawer,
  MetricsTable,
  RawFourCameraGrid,
  RawImageFrame,
  SolverRuntimeBanner,
} from "./CalibrationShared";
import { VinsQualityPanel } from "./VinsQualityPanel";
import {
  CalibrationClient,
  CalibrationDeviceState,
  CalibrationServiceConfig,
  CalibrationServiceStatus,
  JobLiveSnapshot,
  VINS_DIRECTION_PAIRS,
  VinsBoardWriteReceipt,
  VinsTimingConfig,
  triggerBrowserDownload,
} from "./calibrationClient";
import { formatPhaseLabel, formatVinsProgress } from "./calibrationGuidance";

export function VinsCalibrationView({
  sn,
  deviceHost,
  devicePort,
  rawImages,
  serviceUrl,
  onServiceUrlChange,
  onBack,
  onOpenCameraCalibration,
}: {
  sn: string;
  deviceHost: string;
  devicePort: number;
  rawImages: Partial<Record<string, RawImageFrame>>;
  serviceUrl: string;
  onServiceUrlChange: (url: string) => void;
  onBack: () => void;
  onOpenCameraCalibration: () => void;
}): ReactElement {
  const client = useMemo(() => new CalibrationClient(serviceUrl), [serviceUrl]);
  const [statusError, setStatusError] = useState<string | undefined>();
  const [status, setStatus] = useState<CalibrationServiceStatus | undefined>();
  const [deviceState, setDeviceState] = useState<CalibrationDeviceState | undefined>();
  const [live, setLive] = useState<JobLiveSnapshot | undefined>();
  const [selectedPair, setSelectedPair] = useState(0);
  const [busyAction, setBusyAction] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();

  // Board & timing confirmation
  const [boardConfirmed, setBoardConfirmed] = useState(false);
  const [timing, setTiming] = useState<VinsTimingConfig>({
    timingConfirmed: false,
    clock: "realtime",
    cameraTimestampSemantics: "exposure_midpoint",
    fixedExposureConfirmed: false,
    exposureNsByRole: {
      front: 10_000_000,
      right: 10_000_000,
      rear: 10_000_000,
      left: 10_000_000,
    },
  });

  // Board write form
  const [sshUser, setSshUser] = useState("orbvi");
  const [sshPort, setSshPort] = useState(22);
  const [boardDir, setBoardDir] = useState("/var/lib/board-calib/fisheye_8s");
  const [identityFile, setIdentityFile] = useState("");
  const [writeReceipt, setWriteReceipt] = useState<VinsBoardWriteReceipt | undefined>();

  const refreshState = useCallback(async (mode?: "recheck") => {
    try {
      if (mode === "recheck") {
        await client.checkRuntime();
      }
      const [svcStatus, state] = await Promise.all([
        client.getStatus(),
        client.getDeviceState(sn),
      ]);
      setStatusError(undefined);
      setStatus(svcStatus);
      setDeviceState(state);
      if (state.vins.latest_solve?.board_write != undefined) {
        setWriteReceipt(state.vins.latest_solve.board_write);
      }
    } catch (err: unknown) {
      setStatusError(err instanceof Error ? err.message : "无法获取标定服务状态");
    }
  }, [client, sn]);

  useEffect(() => {
    void refreshState();
    const timer = globalThis.setInterval(() => {
      void refreshState();
    }, 2_000);
    return () => {
      globalThis.clearInterval(timer);
    };
  }, [refreshState]);

  useEffect(() => {
    if (status != undefined) {
      setSshUser((prev) => (prev === "orbvi" ? status.config.vins_ssh_user : prev));
      setSshPort((prev) => (prev === 22 ? status.config.vins_ssh_port : prev));
      setBoardDir((prev) =>
        prev === "/var/lib/board-calib/fisheye_8s" ? status.config.vins_board_dir : prev,
      );
    }
  }, [status]);

  const activeCapture = deviceState?.active_capture ?? undefined;
  const activeOffline = deviceState?.active_offline ?? undefined;
  const isVinsCaptureRunning = activeCapture?.kind === "capture_vins";
  const activeVinsCaptureId = isVinsCaptureRunning ? activeCapture.id : undefined;

  useEffect(() => {
    if (activeVinsCaptureId == undefined) {
      setLive(undefined);
      return;
    }
    let cancelled = false;
    const poll = () => {
      client
        .getJobLive(activeVinsCaptureId)
        .then((snap) => {
          if (!cancelled) {
            setLive(snap);
          }
        })
        .catch(() => {
          // ignore transient poll hiccups
        });
    };
    poll();
    const timer = globalThis.setInterval(poll, 250);
    return () => {
      cancelled = true;
      globalThis.clearInterval(timer);
    };
  }, [client, activeVinsCaptureId]);

  const runAction = async (label: string, fn: () => Promise<void>): Promise<void> => {
    setBusyAction(label);
    setError(undefined);
    try {
      await fn();
      await refreshState();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : `${label}失败`);
    } finally {
      setBusyAction(undefined);
    }
  };

  const handleSaveConfig = async (patch: Partial<CalibrationServiceConfig>): Promise<void> => {
    await client.updateConfig(patch);
    await refreshState();
  };

  const profile = deviceState?.profile ?? status?.profile;
  const frozenA = deviceState?.vins.frozen_a ?? deviceState?.frozen_a ?? undefined;
  const directions = deviceState?.vins.directions ?? {};
  const exportedCount = deviceState?.vins.exported_count ?? 0;
  const latestSolveVins = deviceState?.vins.latest_solve ?? undefined;
  const qualityBlocked = latestSolveVins?.vins_quality?.blocked === true;
  const solveVinsSucceeded =
    latestSolveVins?.status === "succeeded" && latestSolveVins.result?.solver_status === "succeeded";
  const solveVinsFailed =
    latestSolveVins != undefined &&
    (latestSolveVins.status === "failed" || latestSolveVins.status === "interrupted");

  const selectedDirState = directions[String(selectedPair)];
  const selectedPairMeta = VINS_DIRECTION_PAIRS[selectedPair]!;
  const activeExport = activeOffline?.kind === "export_vins" ? activeOffline : undefined;
  const offlinePhase =
    deviceState?.worker_ready === false
      ? "等待任务执行进程就绪"
      : activeOffline?.status === "queued"
        ? "排队中"
        : formatVinsProgress(activeOffline?.progress);
  const selectedCaptureId = selectedDirState?.latest_capture?.id;
  const lastExport = deviceState?.jobs.find(
    (job) =>
      job.kind === "export_vins" &&
      selectedCaptureId != undefined &&
      job.capture_job_id === selectedCaptureId,
  );
  const currentPhase = live?.preview.phase ?? activeCapture?.progress?.phase;
  const isRecording = currentPhase === "recording";

  const exportJobIds = VINS_DIRECTION_PAIRS.map(
    (pair) => directions[String(pair.pairId)]?.latest_export?.id,
  ).filter((id): id is string => id != undefined);

  const timingReady =
    timing.timingConfirmed &&
    (timing.cameraTimestampSemantics === "exposure_midpoint" || timing.fixedExposureConfirmed);

  return (
    <div className="calib-workbench" aria-label="4VL VINS 标定工作台">
      <header className="calib-workbench__header">
        <div className="calib-workbench__title">
          <span className="eyebrow">4VL VINS CALIBRATION // SN {sn}</span>
          <h2>VINS 四方向双目-IMU 标定</h2>
        </div>
        <div className="calib-workbench__nav">
          <button type="button" className="calib-mini-btn" onClick={onOpenCameraCalibration}>
            前往相机标定（A/B）
          </button>
          <button type="button" className="page-action" onClick={onBack}>
            返回
          </button>
        </div>
      </header>

      {error != undefined ? (
        <div className="calib-alert calib-alert--error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="calib-mini-btn"
            onClick={() => {
              setError(undefined);
            }}
          >
            关闭
          </button>
        </div>
      ) : undefined}

      <CalibrationSettingsPanel
        serviceUrl={serviceUrl}
        onServiceUrlChange={onServiceUrlChange}
        status={status}
        statusError={statusError}
        onSaveConfig={handleSaveConfig}
        onRefresh={async () => {
          await refreshState("recheck");
        }}
      />

      <div className="calib-workbench__body">
        <section className="calib-stage-viewport">
          <div className="calib-viewport-bar">
            <strong>
              {isVinsCaptureRunning
                ? `VINS 矫正双目实时预览 · ${selectedPairMeta.label}`
                : `4 目原始图像 · ${deviceHost}:${devicePort}`}
            </strong>
            <div className="calib-viewport-bar__tools">
              <span className="calib-status-chip">
                {isVinsCaptureRunning
                  ? `采集中：${formatPhaseLabel(currentPhase)}`
                  : activeOffline != undefined
                    ? `离线计算：${offlinePhase}`
                    : "4VL 实时原图"}
              </span>
            </div>
          </div>

          {isVinsCaptureRunning && live?.vins_preview != undefined ? (
            <div className="calib-vins-stereo" aria-label="VINS 矫正双目预览">
              {(["left", "right"] as const).map((side) => {
                const frame = live.vins_preview?.frames[side];
                return (
                  <article key={side} className="calib-camera-tile">
                    <div className="calib-camera-tile__viewport">
                      {frame?.url != undefined ? (
                        <img
                          alt={`VINS ${side === "left" ? "左目" : "右目"}矫正预览`}
                          src={client.assetUrl(frame.url)}
                        />
                      ) : (
                        <div className="calib-camera-tile__empty">
                          等待 {side === "left" ? "左目" : "右目"}矫正画面 (320×256)
                        </div>
                      )}
                    </div>
                    <footer className="calib-camera-tile__footer">
                      <strong>
                        {selectedPairMeta.label} · {side === "left" ? "左目" : "右目"}
                      </strong>
                      <span>{frame?.state === "live" ? "实时" : "等待"}</span>
                    </footer>
                  </article>
                );
              })}
            </div>
          ) : undefined}

          <RawFourCameraGrid client={client} rawImages={rawImages} live={live} showHeatmap={false} />
        </section>

        <aside className="calib-sidebar">
          <SolverRuntimeBanner
            role="kalibr"
            client={client}
            runtime={deviceState?.runtime ?? status?.runtime}
            extraDetails={frozenA != undefined ? (
              <p className="calib-copy">
                已自动复用同 SN 最近一次确认的相机标定 A：<code>{frozenA.job_id.slice(0, 8)}</code>
                （<code>camera_config.yaml</code> SHA256: <code>{frozenA.camera_sha256.slice(0, 12)}…</code>）。
              </p>
            ) : undefined}
            onRefresh={() => {
              void refreshState();
            }}
          />
          {frozenA == undefined && (
            <section className="calib-card">
              <h3>依赖：同 SN 已确认的相机标定（A）</h3>
              <div className="calib-fail-recovery">
                <p>当前设备（{sn}）尚无已确认的相机标定 A 结果，VINS 双目矫正依赖该参数。</p>
                <button
                  type="button"
                  className="page-action"
                  onClick={onOpenCameraCalibration}
                >
                  前往完成并确认相机标定 A
                </button>
              </div>
            </section>
          )}

          <section className="calib-card">
            <h3>步骤 1：棋盘与时间语义核对</h3>
            <label className="calib-checkbox">
              <input
                type="checkbox"
                checked={boardConfirmed}
                onChange={(event) => {
                  setBoardConfirmed(event.target.checked);
                }}
              />
              <span>
                已核对 VINS 棋盘尺寸：{profile?.a.columns ?? 11}×{profile?.a.rows ?? 8}，格长{" "}
                {profile?.a.square_mm ?? 50} mm
              </span>
            </label>

            <label className="calib-checkbox">
              <input
                type="checkbox"
                checked={timing.timingConfirmed}
                onChange={(event) => {
                  setTiming((prev) => ({ ...prev, timingConfirmed: event.target.checked }));
                }}
              />
              <span>已核对 SDK 图像时间戳语义及图像与 IMU 共用时间域</span>
            </label>
          </section>

          <section className="calib-card">
            <h3>步骤 2：四方向采集与 Bag 导出（{exportedCount}/4）</h3>
            <div className="calib-vins-dirs" role="group" aria-label="选择 VINS 标定方向">
              {VINS_DIRECTION_PAIRS.map((pair) => {
                const state = directions[String(pair.pairId)];
                const exported = state?.latest_export != undefined;
                const captured = state?.latest_capture != undefined;
                return (
                  <button
                    key={pair.pairId}
                    type="button"
                    className={`calib-b-slot${exported ? " is-done" : ""}${selectedPair === pair.pairId ? " is-selected" : ""}`}
                    onClick={() => {
                      setSelectedPair(pair.pairId);
                    }}
                  >
                    <strong>{pair.label}</strong>
                    <small>{exported ? `${pair.bagName} ✓` : captured ? "已采集待导出" : "未采集"}</small>
                  </button>
                );
              })}
            </div>

            <div className="calib-action-row">
              {!isVinsCaptureRunning ? (
                <button
                  type="button"
                  className="page-action"
                  disabled={
                    frozenA == undefined ||
                    !boardConfirmed ||
                    !timingReady ||
                    busyAction != undefined ||
                    activeCapture != undefined ||
                    activeOffline != undefined
                  }
                  onClick={() => {
                    void runAction(`开启 ${selectedPairMeta.label} VINS 预览`, async () => {
                      await client.startCaptureVins({
                        sn,
                        host: deviceHost,
                        port: devicePort,
                        pairId: selectedPair,
                        aJobId: frozenA?.job_id,
                        boardConfirmed,
                        timing: { ...timing, clock: profile?.a.clock ?? timing.clock },
                      });
                    });
                  }}
                >
                  {selectedDirState?.latest_capture != undefined
                    ? `重新采集 ${selectedPairMeta.label}`
                    : `开启 ${selectedPairMeta.label} 预览`}
                </button>
              ) : (
                <>
                  {!isRecording ? (
                    <button
                      type="button"
                      className="page-action"
                      disabled={busyAction != undefined}
                      onClick={() => {
                        void runAction("开始 VINS 录制", async () => {
                          await client.recordJob(activeCapture.id);
                        });
                      }}
                    >
                      开始录制
                    </button>
                  ) : undefined}
                  <button
                    type="button"
                    className="calib-danger-btn"
                    disabled={busyAction != undefined}
                    onClick={() => {
                      void runAction("停止并保存 VINS 采集", async () => {
                        await client.stopJob(activeCapture.id);
                      });
                    }}
                  >
                    停止并保存
                  </button>
                </>
              )}

              <button
                type="button"
                className="calib-secondary-btn"
                disabled={
                  selectedDirState?.latest_capture == undefined ||
                  busyAction != undefined ||
                  activeCapture != undefined ||
                  activeOffline != undefined
                }
                onClick={() => {
                  const captureId = selectedDirState?.latest_capture?.id;
                  if (captureId == undefined) {
                    return;
                  }
                  void runAction(`导出 ${selectedPairMeta.bagName}`, async () => {
                    await client.startExportVins({ sn, captureJobId: captureId });
                  });
                }}
              >
                {activeExport != undefined
                  ? activeExport.status === "queued"
                    ? "Bag 导出排队中"
                    : "正在导出 Bag…"
                  : `导出 ${selectedPairMeta.bagName}`}
              </button>

              {activeOffline?.kind.endsWith("_vins") === true ? (
                <button
                  type="button"
                  className="calib-danger-btn"
                  disabled={busyAction != undefined}
                  onClick={() => {
                    void runAction("取消 VINS 任务", async () => {
                      await client.cancelVinsJob(activeOffline.id);
                    });
                  }}
                >
                  取消任务
                </button>
              ) : undefined}
            </div>

            {activeExport != undefined ? (
              <div className="calib-progress-meta" role="status">
                <span>
                  {VINS_DIRECTION_PAIRS[activeExport.pair_id ?? selectedPair]?.label} Bag 导出
                </span>
                <span>{offlinePhase}</span>
                {activeExport.progress?.phase_elapsed_ms != undefined ? (
                  <span>本阶段已用 {Math.floor(activeExport.progress.phase_elapsed_ms / 1000)} 秒</span>
                ) : undefined}
              </div>
            ) : lastExport?.status === "failed" || lastExport?.status === "interrupted" ? (
              <div className="calib-result-box">
                <p className="calib-error" role="alert">
                  {selectedPairMeta.label} Bag 导出{lastExport.status === "failed" ? "失败" : "中断"}：
                  {lastExport.error ?? "请查看任务日志后重试"}
                </p>
                <JobLogDrawer client={client} jobId={lastExport.id} />
              </div>
            ) : undefined}

            {isVinsCaptureRunning && activeCapture.progress != undefined ? (
              <div className="calib-progress-meta">
                <span>阶段：{formatPhaseLabel(activeCapture.progress.phase)}</span>
                <span>图像：{activeCapture.progress.images ?? 0}</span>
                <span>IMU：{activeCapture.progress.imu ?? 0}</span>
                <span>
                  {live?.vins_preview?.ready_for_record === true ? "双目与原图均已就绪" : "等待画面就绪"}
                </span>
              </div>
            ) : undefined}
          </section>

          <section className="calib-card">
            <h3>步骤 3：Kalibr 四方向联合求解</h3>
            <div className="calib-action-row">
              <button
                type="button"
                className="page-action"
                disabled={
                  exportJobIds.length !== 4 ||
                  busyAction != undefined ||
                  activeCapture != undefined ||
                  activeOffline != undefined
                }
                onClick={() => {
                  void runAction("启动 VINS 联合求解", async () => {
                    await client.startSolveVins({ sn, exportJobIds });
                  });
                }}
              >
                {activeOffline?.kind === "solve_vins"
                  ? "正在运行 Kalibr 求解…"
                  : `开始 VINS 联合求解（${exportJobIds.length}/4）`}
              </button>
            </div>

            {latestSolveVins != undefined ? (
              <div className="calib-result-box">
                <div className="calib-result-box__header">
                  <strong>VINS 求解状态：</strong>
                  {solveVinsSucceeded ? (
                    <span className="calib-pill calib-pill--pass">求解完成</span>
                  ) : activeOffline?.id === latestSolveVins.id ? (
                    <span className="calib-pill calib-pill--running">
                      {offlinePhase}
                    </span>
                  ) : (
                    <span className="calib-pill calib-pill--fail">求解失败</span>
                  )}
                </div>
                {latestSolveVins.error != undefined && latestSolveVins.error.length > 0 ? (
                  <p className="calib-error">{latestSolveVins.error}</p>
                ) : undefined}
                {latestSolveVins.vins_quality != undefined ? (
                  <VinsQualityPanel
                    key={latestSolveVins.id}
                    quality={latestSolveVins.vins_quality}
                    metrics={latestSolveVins.result?.metrics}
                  />
                ) : (
                  <MetricsTable metrics={latestSolveVins.result?.metrics} title="VINS 求解指标（信息项）" />
                )}
                <JobLogDrawer client={client} jobId={latestSolveVins.id} />

                {solveVinsFailed ? (
                  <p className="calib-copy">
                    请先查看运行日志确认失败原因。已导出的 Bag 可直接用于重试。
                  </p>
                ) : undefined}
              </div>
            ) : undefined}
          </section>

          {solveVinsSucceeded ? (
            <section className="calib-card calib-card--highlight">
              <h3>步骤 4：导出 VINS 文件与写入板端目录</h3>
              {qualityBlocked && (
                <p className="calib-error">超过 2 项不合格，请重新标定。仍可下载诊断报告。</p>
              )}
              <div className="calib-action-row">
                <button
                  type="button"
                  className="calib-secondary-btn"
                  disabled={qualityBlocked || busyAction != undefined}
                  onClick={() => {
                    void runAction("导出 VINS 配置包", async () => {
                      await triggerBrowserDownload(
                        client.exportVinsUrl(latestSolveVins.id, "fisheye_8s-experimental.zip"),
                        `${sn}-vins-fisheye_8s.zip`,
                      );
                    });
                  }}
                >
                  导出 VINS 标定文件 (.zip)
                </button>
                <button
                  type="button"
                  className="calib-mini-btn"
                  disabled={busyAction != undefined}
                  onClick={() => {
                    void runAction("导出 VINS 报告", async () => {
                      await triggerBrowserDownload(
                        client.exportVinsUrl(latestSolveVins.id, "vins-report.json"),
                        `${sn}-vins-report.json`,
                      );
                    });
                  }}
                >
                  导出报告 (.json)
                </button>
              </div>

              <details className="calib-copy">
                <summary>SSH 连接设置（{sshUser}@{deviceHost}:{sshPort}）</summary>
                <div className="calib-form-grid">
                  <label>
                    <span>板端目录路径</span>
                    <input
                      value={boardDir}
                      onChange={(event) => {
                        setBoardDir(event.target.value);
                      }}
                      placeholder="/var/lib/board-calib/fisheye_8s"
                    />
                  </label>
                  <label>
                    <span>SSH 用户名</span>
                    <input
                      value={sshUser}
                      onChange={(event) => {
                        setSshUser(event.target.value);
                      }}
                      placeholder="orbvi"
                    />
                  </label>
                  <label>
                    <span>SSH 端口</span>
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      value={sshPort}
                      onChange={(event) => {
                        const parsed = Number.parseInt(event.target.value, 10);
                        setSshPort(Number.isNaN(parsed) ? 22 : parsed);
                      }}
                    />
                  </label>
                  <label>
                    <span>SSH 私钥路径（可选）</span>
                    <input
                      value={identityFile}
                      onChange={(event) => {
                        setIdentityFile(event.target.value);
                      }}
                      placeholder="~/.ssh/id_ed25519"
                    />
                  </label>
                </div>
              </details>
              <p className="calib-copy">
                将使用 sudo 覆盖 <code>{boardDir}</code> 下的 9 份配置，<strong>不备份原文件</strong>。
                写入后逐文件回读并校验 SHA256。
              </p>

              <button
                type="button"
                className="page-action"
                disabled={qualityBlocked || busyAction != undefined}
                onClick={() => {
                  void runAction("写入 VINS 文件到板端目录", async () => {
                    const receipt = await client.writeVinsToBoard({
                      jobId: latestSolveVins.id,
                      host: deviceHost,
                      sshUser,
                      sshPort,
                      boardDir,
                      identityFile: identityFile.trim() || undefined,
                    });
                    setWriteReceipt(receipt);
                  });
                }}
              >
                {busyAction === "写入 VINS 文件到板端目录" ? "正在写入并回读…" : "写入板端目录"}
              </button>

              {writeReceipt?.job_id === latestSolveVins.id ? (
                <div className="calib-install-box">
                  <div className="calib-result-box__header">
                    <strong>板端写入回执：</strong>
                    <span className="calib-pill calib-pill--pass">
                      已写入并 SHA256 回读一致（{writeReceipt.files.length} 个文件）
                    </span>
                  </div>
                  <div className="calib-install-meta">
                    <span>目标目录：<code>{writeReceipt.board_dir}</code></span>
                    {writeReceipt.backup_dir != undefined && (
                      <span>历史备份目录：<code>{writeReceipt.backup_dir}</code></span>
                    )}
                  </div>
                </div>
              ) : undefined}
            </section>
          ) : undefined}
        </aside>
      </div>
    </div>
  );
}
