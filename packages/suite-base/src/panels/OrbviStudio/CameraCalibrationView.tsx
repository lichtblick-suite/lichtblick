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
import {
  CALIBRATION_CAMERA_ROLES,
  CalibrationClient,
  CalibrationDeviceState,
  CalibrationJob,
  CalibrationServiceConfig,
  CalibrationServiceStatus,
  CameraRole,
  GuidanceSnapshot,
  InstallationArchive,
  JobLiveSnapshot,
  triggerBrowserDownload,
} from "./calibrationClient";
import {
  bPositionKey,
  collectAllBSceneIds,
  formatPhaseLabel,
  nextMissingBPosition,
} from "./calibrationGuidance";

export type CameraCalibrationStage = "camera_a" | "lidar_b";

export function CameraCalibrationView({
  sn,
  deviceHost,
  devicePort,
  rawImages,
  serviceUrl,
  onServiceUrlChange,
  onBack,
  onOpenVins,
}: {
  sn: string;
  deviceHost: string;
  devicePort: number;
  rawImages: Partial<Record<string, RawImageFrame>>;
  serviceUrl: string;
  onServiceUrlChange: (url: string) => void;
  onBack: () => void;
  onOpenVins: () => void;
}): ReactElement {
  const client = useMemo(() => new CalibrationClient(serviceUrl), [serviceUrl]);
  const [stage, setStage] = useState<CameraCalibrationStage>("camera_a");
  const [statusError, setStatusError] = useState<string | undefined>();
  const [showHeatmap, setShowHeatmap] = useState(true);
  const [selectedRole, setSelectedRole] = useState<CameraRole | undefined>();
  const [status, setStatus] = useState<CalibrationServiceStatus | undefined>();
  const [deviceState, setDeviceState] = useState<CalibrationDeviceState | undefined>();
  const [live, setLive] = useState<JobLiveSnapshot | undefined>();
  const [guidance, setGuidance] = useState<GuidanceSnapshot | undefined>();
  const [busyAction, setBusyAction] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();

  // Stage A confirmations
  const [boardAConfirmed, setBoardAConfirmed] = useState(false);

  // Stage B selection & confirmations
  const [selectedBCam, setSelectedBCam] = useState(0);
  const [selectedBAngle, setSelectedBAngle] = useState(1);
  const [boardBConfirmed, setBoardBConfirmed] = useState(false);
  const [staticConfirmed, setStaticConfirmed] = useState(false);
  const [installConfirmed, setInstallConfirmed] = useState(false);
  const [activeInstallation, setActiveInstallation] = useState<InstallationArchive | undefined>();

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
      const latestInstall = state.camera_b.latest_solve?.installations?.[0];
      if (latestInstall != undefined) {
        setActiveInstallation(latestInstall);
      }
    } catch (err: unknown) {
      setStatusError(err instanceof Error ? err.message : "无法获取标定服务状态");
    }
  }, [client, sn]);

  // Poll device state every 2s
  useEffect(() => {
    void refreshState();
    const timer = globalThis.setInterval(() => {
      void refreshState();
    }, 2_000);
    return () => {
      globalThis.clearInterval(timer);
    };
  }, [refreshState]);

  const activeCapture = deviceState?.active_capture ?? undefined;
  const activeOffline = deviceState?.active_offline ?? undefined;
  const activeCaptureId =
    activeCapture != undefined &&
    (activeCapture.kind === "capture_a" || activeCapture.kind === "capture_b")
      ? activeCapture.id
      : undefined;

  // Poll live preview every 250ms while capture_a or capture_b is running
  useEffect(() => {
    if (activeCaptureId == undefined) {
      setLive(undefined);
      return;
    }
    let cancelled = false;
    const poll = () => {
      client
        .getJobLive(activeCaptureId)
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
  }, [client, activeCaptureId]);

  // Poll Stage A coverage guidance every 1s during capture_a or on latest completed capture_a
  const guidanceJobId =
    activeCapture?.kind === "capture_a"
      ? activeCapture.id
      : deviceState?.camera_a.latest_capture?.id;

  useEffect(() => {
    if (stage !== "camera_a" || guidanceJobId == undefined) {
      setGuidance(undefined);
      return;
    }
    setGuidance(undefined);
    let cancelled = false;
    const poll = () => {
      client
        .getJobGuidance(guidanceJobId)
        .then((snap) => {
          if (!cancelled) {
            setGuidance(snap);
          }
        })
        .catch(() => {
          // ignore when guidance not yet initialized
        });
    };
    poll();
    if (activeCapture?.kind !== "capture_a") {
      return () => {
        cancelled = true;
      };
    }
    const timer = globalThis.setInterval(poll, 1_000);
    return () => {
      cancelled = true;
      globalThis.clearInterval(timer);
    };
  }, [client, stage, guidanceJobId, activeCapture?.kind]);

  // Poll installation status while installing
  useEffect(() => {
    if (activeInstallation?.state !== "starting") {
      return;
    }
    let cancelled = false;
    const timer = globalThis.setInterval(() => {
      client
        .getInstallationStatus(activeInstallation.id)
        .then((next) => {
          if (!cancelled) {
            setActiveInstallation(next);
          }
        })
        .catch(() => {
          // ignore transient error
        });
    }, 1_500);
    return () => {
      cancelled = true;
      globalThis.clearInterval(timer);
    };
  }, [client, activeInstallation]);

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

  const profile = deviceState?.profile ?? status?.profile;
  const frozenA = deviceState?.frozen_a ?? undefined;
  const latestCaptureA = deviceState?.camera_a.latest_capture ?? undefined;
  const latestSolveA = deviceState?.camera_a.latest_solve ?? undefined;
  const solveAPassed =
    latestSolveA?.status === "succeeded" && latestSolveA.result?.quality_status === "passed";
  const solveAFailed =
    latestSolveA != undefined &&
    (latestSolveA.status === "failed" ||
      (latestSolveA.status === "succeeded" && latestSolveA.result?.quality_status !== "passed"));

  // Find latest completed capture_b for the currently selected camera & angle
  const latestCaptureBForSlot: CalibrationJob | undefined = useMemo(() => {
    return deviceState?.jobs.find(
      (job) =>
        job.kind === "capture_b" &&
        job.status === "succeeded" &&
        job.result?.capture_complete === true &&
        job.b_target?.camera_index === selectedBCam &&
        job.b_target.angle_index === selectedBAngle,
    );
  }, [deviceState?.jobs, selectedBCam, selectedBAngle]);

  const latestExtractBForSlot: CalibrationJob | undefined = useMemo(() => {
    return deviceState?.jobs.find(
      (job) =>
        job.kind === "extract_b" &&
        job.b_target?.camera_index === selectedBCam &&
        job.b_target.angle_index === selectedBAngle,
    );
  }, [deviceState?.jobs, selectedBCam, selectedBAngle]);

  const bPositions = deviceState?.camera_b.positions ?? {};
  const completedBCount = deviceState?.camera_b.completed_count ?? 0;
  const requiredBCount = deviceState?.camera_b.required_count ?? 12;
  const latestSolveB = deviceState?.camera_b.latest_solve ?? undefined;
  const solveBPassed =
    latestSolveB?.status === "succeeded" && latestSolveB.result?.quality_status === "passed";
  const solveBFailed =
    latestSolveB != undefined &&
    (latestSolveB.status === "failed" ||
      (latestSolveB.status === "succeeded" && latestSolveB.result?.quality_status !== "passed"));

  const handleExtractB = async () => {
    if (latestCaptureBForSlot == undefined) {
      return;
    }
    await runAction("提取停位特征", async () => {
      await client.startExtractB({
        sn,
        captureJobId: latestCaptureBForSlot.id,
        aJobId: frozenA?.job_id,
        cameraIndex: selectedBCam,
        angleIndex: selectedBAngle,
        boardConfirmed: boardBConfirmed,
        staticPositionConfirmed: staticConfirmed,
      });
    });
  };

  // Auto-advance to next missing B slot when current slot gets extracted
  const currentSlotExtracted = bPositions[bPositionKey(selectedBCam, selectedBAngle)];
  const handleSelectNextMissingSlot = () => {
    const next = nextMissingBPosition(bPositions, selectedBCam, selectedBAngle);
    if (next != undefined) {
      setSelectedBCam(next.cameraIndex);
      setSelectedBAngle(next.angleIndex);
      setStaticConfirmed(false);
    }
  };

  const handleSaveConfig = async (patch: Partial<CalibrationServiceConfig>): Promise<void> => {
    await client.updateConfig(patch);
    await refreshState();
  };

  const currentPhase = live?.preview.phase ?? activeCapture?.progress?.phase;
  const isCaptureARunning = activeCapture?.kind === "capture_a";
  const isCaptureBRunning = activeCapture?.kind === "capture_b";
  const isRecording = currentPhase === "recording";

  return (
    <div className="calib-workbench" aria-label="4VL 相机标定工作台">
      <header className="calib-workbench__header">
        <div className="calib-workbench__title">
          <span className="eyebrow">4VL CALIBRATION // SN {sn}</span>
          <h2>相机标定（相机内参 + 相机-雷达外参）</h2>
        </div>
        <div className="calib-workbench__tabs" role="tablist" aria-label="相机标定阶段">
          <button
            type="button"
            role="tab"
            aria-selected={stage === "camera_a"}
            className={stage === "camera_a" ? "calib-tab is-active" : "calib-tab"}
            onClick={() => {
              setStage("camera_a");
            }}
          >
            1. 相机标定（A）
            {frozenA != undefined ? <span className="calib-pill calib-pill--pass">已确认</span> : undefined}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={stage === "lidar_b"}
            className={stage === "lidar_b" ? "calib-tab is-active" : "calib-tab"}
            onClick={() => {
              setStage("lidar_b");
            }}
          >
            2. 相机-雷达位置标定（B）
            <span className="calib-pill calib-pill--neutral">
              {completedBCount}/{requiredBCount}
            </span>
          </button>
        </div>
        <div className="calib-workbench__nav">
          <button type="button" className="calib-mini-btn" onClick={onOpenVins}>
            前往 VINS 标定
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
            <strong>4 目原始图像 · {deviceHost}:{devicePort}</strong>
            <div className="calib-viewport-bar__tools">
              {stage === "camera_a" ? (
                <label className="calib-checkbox-inline">
                  <input
                    type="checkbox"
                    checked={showHeatmap}
                    onChange={(event) => {
                      setShowHeatmap(event.target.checked);
                    }}
                  />
                  <span>显示 8×8 覆盖热力图与角点</span>
                </label>
              ) : undefined}
              {selectedRole != undefined ? (
                <button
                  type="button"
                  className="calib-mini-btn"
                  onClick={() => {
                    setSelectedRole(undefined);
                  }}
                >
                  恢复四宫格
                </button>
              ) : undefined}
              <span className="calib-status-chip">
                {activeCapture != undefined
                  ? `采集中：${formatPhaseLabel(currentPhase)}`
                  : activeOffline != undefined
                    ? `离线计算：${formatPhaseLabel(activeOffline.progress?.phase)}`
                    : "4VL 实时原图"}
              </span>
            </div>
          </div>

          <RawFourCameraGrid
            client={client}
            rawImages={rawImages}
            live={live}
            guidance={stage === "camera_a" ? guidance : undefined}
            showHeatmap={stage === "camera_a" && showHeatmap}
            highlightCameraIndex={stage === "lidar_b" ? selectedBCam : undefined}
            selectedRole={selectedRole}
            onSelectRole={setSelectedRole}
          />

          {stage === "lidar_b" && live?.preview.lidar != undefined ? (
            <div className="calib-lidar-bar">
              <strong>LiDAR 实时状态：</strong>
              <span>{live.preview.lidar.state === "live" ? "实时点云正常" : live.preview.lidar.state}</span>
              <span>点云消息：{live.preview.lidar.messages}</span>
              <span>单帧点数：{live.preview.lidar.points.toLocaleString()}</span>
            </div>
          ) : undefined}
        </section>

        <aside className="calib-sidebar">
          {stage === "camera_a" ? (
            <>
              <section className="calib-card">
                <h3>步骤 1：核对标定板并采集（A）</h3>
                <p className="calib-copy">
                  棋盘配置：
                  <strong>
                    内角点 {profile?.a.columns ?? 11}×{profile?.a.rows ?? 8}，格长{" "}
                    {profile?.a.square_mm ?? 50} mm
                  </strong>
                  。移动棋盘覆盖四路画面边缘、不同距离与倾角，并采集四组相邻相机共视。
                </p>
                <label className="calib-checkbox">
                  <input
                    type="checkbox"
                    checked={boardAConfirmed}
                    onChange={(event) => {
                      setBoardAConfirmed(event.target.checked);
                    }}
                  />
                  <span>
                    已核对实物棋盘为 {profile?.a.columns ?? 11}×{profile?.a.rows ?? 8}、
                    {profile?.a.square_mm ?? 50} mm
                  </span>
                </label>

                <div className="calib-action-row">
                  {!isCaptureARunning ? (
                    <>
                      <button
                        type="button"
                        className="page-action"
                        disabled={
                          !boardAConfirmed ||
                          busyAction != undefined ||
                          activeCapture != undefined ||
                          activeOffline != undefined
                        }
                        onClick={() => {
                          void runAction("启动 A 标定采集", async () => {
                            await client.startCaptureA({
                              sn,
                              host: deviceHost,
                              port: devicePort,
                              boardConfirmed: boardAConfirmed,
                            });
                          });
                        }}
                      >
                        {latestSolveA != undefined ? "重新标定（新建采集）" : "连接并预览 A"}
                      </button>
                      {latestCaptureA != undefined ? (
                        <button
                          type="button"
                          className="calib-secondary-btn"
                          disabled={
                            !boardAConfirmed ||
                            busyAction != undefined ||
                            activeCapture != undefined ||
                            activeOffline != undefined
                          }
                          onClick={() => {
                            void runAction("补充采集", async () => {
                              await client.startCaptureA({
                                sn,
                                host: deviceHost,
                                port: devicePort,
                                boardConfirmed: boardAConfirmed,
                                supplementOf: latestCaptureA.id,
                              });
                            });
                          }}
                        >
                          补充采集
                        </button>
                      ) : undefined}
                    </>
                  ) : (
                    <>
                      {!isRecording ? (
                        <button
                          type="button"
                          className="page-action"
                          disabled={busyAction != undefined}
                          onClick={() => {
                            void runAction("开始录制", async () => {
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
                          void runAction(isRecording ? "停止并保存" : "取消预览", async () => {
                            await client.stopJob(activeCapture.id);
                          });
                        }}
                      >
                        {isRecording ? "停止并保存" : "取消预览"}
                      </button>
                    </>
                  )}
                </div>

                {activeCapture?.progress != undefined && isCaptureARunning ? (
                  <>
                    <div className="calib-progress-meta">
                      <span>阶段：{formatPhaseLabel(activeCapture.progress.phase)}</span>
                      <span>图像：{activeCapture.progress.images ?? 0}</span>
                      <span>
                        体积：{((activeCapture.progress.bytes ?? 0) / 1048576).toFixed(1)} MiB
                      </span>
                    </div>
                    {!isRecording ? (
                      <p className="calib-copy">
                        当前处于预览模式，点击「开始录制」后才会正式记录标定帧。
                      </p>
                    ) : undefined}
                  </>
                ) : undefined}
              </section>

              {guidance != undefined ? (
                <section className="calib-card">
                  <h3>采集覆盖引导</h3>
                  <div className="calib-pairs-grid">
                    {Object.entries(guidance.pairs).map(([key, pair]) => (
                      <div key={key} className="calib-pair-chip">
                        <span>{pair.name}共视</span>
                        <strong>
                          {pair.count}/{pair.target}
                        </strong>
                      </div>
                    ))}
                  </div>
                </section>
              ) : undefined}

              <section className="calib-card">
                <h3>步骤 2：相机求解 A（TSCM）与确认</h3>
                <div className="calib-action-row">
                  <button
                    type="button"
                    className="page-action"
                    disabled={
                      latestCaptureA == undefined ||
                      busyAction != undefined ||
                      activeCapture != undefined ||
                      activeOffline != undefined
                    }
                    onClick={() => {
                      if (latestCaptureA == undefined) {
                        return;
                      }
                      void runAction("开始求解 A", async () => {
                        await client.startSolveA({
                          sn,
                          captureJobId: latestCaptureA.id,
                          clock: profile?.a.clock ?? "realtime",
                        });
                      });
                    }}
                  >
                    {activeOffline?.kind === "solve_a" ? "正在求解 A…" : "开始求解 A"}
                  </button>
                </div>

                {latestSolveA != undefined ? (
                  <div className="calib-result-box">
                    <div className="calib-result-box__header">
                      <strong>求解状态：</strong>
                      {solveAPassed ? (
                        <span className="calib-pill calib-pill--pass">质量通过（≤ 0.25 px）</span>
                      ) : activeOffline?.id === latestSolveA.id ? (
                        <span className="calib-pill calib-pill--running">
                          {formatPhaseLabel(latestSolveA.progress?.phase)}
                        </span>
                      ) : (
                        <span className="calib-pill calib-pill--fail">求解未通过</span>
                      )}
                    </div>
                    {latestSolveA.error != undefined && latestSolveA.error.length > 0 ? (
                      <p className="calib-error">{latestSolveA.error}</p>
                    ) : undefined}
                    <MetricsTable metrics={latestSolveA.result?.metrics} title="相机标定 A 门限指标" />
                    <JobLogDrawer client={client} jobId={latestSolveA.id} />

                    {solveAFailed ? (
                      <div className="calib-fail-recovery">
                        <p>本次相机求解未通过质量门限，建议补充采集缺失角度或重新标定。</p>
                        <div className="calib-action-row">
                          {latestCaptureA != undefined ? (
                            <button
                              type="button"
                              className="calib-secondary-btn"
                              disabled={!boardAConfirmed || busyAction != undefined || activeCapture != undefined}
                              onClick={() => {
                                void runAction("补充采集", async () => {
                                  await client.startCaptureA({
                                    sn,
                                    host: deviceHost,
                                    port: devicePort,
                                    boardConfirmed: boardAConfirmed,
                                    supplementOf: latestCaptureA.id,
                                  });
                                });
                              }}
                            >
                              补充采集并重算
                            </button>
                          ) : undefined}
                          <button
                            type="button"
                            className="page-action"
                            disabled={!boardAConfirmed || busyAction != undefined || activeCapture != undefined}
                            onClick={() => {
                              void runAction("重新标定 A", async () => {
                                await client.startCaptureA({
                                  sn,
                                  host: deviceHost,
                                  port: devicePort,
                                  boardConfirmed: boardAConfirmed,
                                });
                              });
                            }}
                          >
                            重新标定
                          </button>
                        </div>
                      </div>
                    ) : undefined}

                    {solveAPassed ? (
                      <div className="calib-confirm-actions">
                        <button
                          type="button"
                          className="calib-secondary-btn"
                          onClick={() => {
                            void runAction("导出相机标定文件", async () => {
                              await triggerBrowserDownload(
                                client.exportAUrl(latestSolveA.id),
                                `${sn}-camera-a-calibration.zip`,
                              );
                            });
                          }}
                        >
                          导出 A 标定文件
                        </button>
                        <button
                          type="button"
                          className="page-action"
                          disabled={busyAction != undefined}
                          onClick={() => {
                            void runAction("确认并固定相机标定 A", async () => {
                              await client.confirmA(latestSolveA.id);
                              setStage("lidar_b");
                            });
                          }}
                        >
                          {latestSolveA.frozen === true ? "已确认 A，进入雷达标定 B →" : "确认结果并进入雷达标定 B →"}
                        </button>
                      </div>
                    ) : undefined}
                  </div>
                ) : undefined}
              </section>
            </>
          ) : (
            <>
              <SolverRuntimeBanner
                role="fast"
                client={client}
                runtime={deviceState?.runtime ?? status?.runtime}
                onRefresh={() => {
                  void refreshState();
                }}
              />
              {frozenA == undefined ? (
                <section className="calib-card">
                  <h3>需要先确认相机标定（A）</h3>
                  <p className="calib-copy">
                    相机-雷达位置标定（B）依赖本台 4VL 已确认并固定的相机标定 A 结果（<code>camera_config.yaml</code>）。
                  </p>
                  <button
                    type="button"
                    className="page-action"
                    onClick={() => {
                      setStage("camera_a");
                    }}
                  >
                    返回阶段 1 完成相机标定 A
                  </button>
                </section>
              ) : (
                <>
                  <section className="calib-card">
                    <h3>步骤 1：4 路 × 3 角度静止停位采集与提取（B）</h3>
                    <p className="calib-copy">
                      当前绑定相机标定 A：<code>{frozenA.job_id.slice(0, 8)}</code> · 已完成{" "}
                      <strong>
                        {completedBCount}/{requiredBCount}
                      </strong>{" "}
                      个有效停位。每个停位保持设备与标定板完全静止，录制 {profile?.b.duration_sec ?? 6} 秒后提取特征。
                    </p>

                    <div className="calib-b-matrix" role="grid" aria-label="4路3角度停位矩阵">
                      {CALIBRATION_CAMERA_ROLES.map((cam) => (
                        <div key={cam.role} className="calib-b-matrix__row">
                          <span className="calib-b-matrix__cam">{cam.shortLabel}</span>
                          {[1, 2, 3].map((angle) => {
                            const doneJob = bPositions[bPositionKey(cam.index, angle)];
                            const isSelected =
                              selectedBCam === cam.index && selectedBAngle === angle;
                            return (
                              <button
                                key={angle}
                                type="button"
                                className={`calib-b-slot${doneJob != undefined ? " is-done" : ""}${isSelected ? " is-selected" : ""}`}
                                onClick={() => {
                                  setSelectedBCam(cam.index);
                                  setSelectedBAngle(angle);
                                }}
                              >
                                角度 {angle} {doneJob != undefined ? "✓" : ""}
                              </button>
                            );
                          })}
                        </div>
                      ))}
                    </div>

                    <div className="calib-b-controls">
                      <div className="calib-b-controls__target">
                        当前选中：
                        <strong>
                          {CALIBRATION_CAMERA_ROLES[selectedBCam]?.label} · 角度 {selectedBAngle}
                        </strong>
                        {currentSlotExtracted != undefined ? (
                          <span className="calib-pill calib-pill--pass">已提取</span>
                        ) : undefined}
                      </div>

                      <label className="calib-checkbox">
                        <input
                          type="checkbox"
                          checked={boardBConfirmed}
                          onChange={(event) => {
                            setBoardBConfirmed(event.target.checked);
                          }}
                        />
                        <span>
                          已核对 B 标定板尺寸（{profile?.b.lidar.board_width ?? 1.4}×
                          {profile?.b.lidar.board_height ?? 1.0} m，4 个 ArUco 标记，RMS ≤{" "}
                          {profile?.b.max_board_reproj_rms_px ?? 10} px）
                        </span>
                      </label>
                      <label className="calib-checkbox">
                        <input
                          type="checkbox"
                          checked={staticConfirmed}
                          onChange={(event) => {
                            setStaticConfirmed(event.target.checked);
                          }}
                        />
                        <span>确认当前设备和标定板完全静止，且物理角度与该相机其他编号不同</span>
                      </label>

                      <div className="calib-action-row">
                        {!isCaptureBRunning ? (
                          <button
                            type="button"
                            className="page-action"
                            disabled={
                              !boardBConfirmed ||
                              !staticConfirmed ||
                              busyAction != undefined ||
                              activeCapture != undefined ||
                              activeOffline != undefined
                            }
                            onClick={() => {
                              void runAction("开启 B 停位预览", async () => {
                                await client.startCaptureB({
                                  sn,
                                  host: deviceHost,
                                  port: devicePort,
                                  cameraIndex: selectedBCam,
                                  angleIndex: selectedBAngle,
                                  boardConfirmed: boardBConfirmed,
                                  staticPositionConfirmed: staticConfirmed,
                                });
                              });
                            }}
                          >
                            开启停位预览
                          </button>
                        ) : (
                          <>
                            {!isRecording ? (
                              <button
                                type="button"
                                className="page-action"
                                disabled={busyAction != undefined}
                                onClick={() => {
                                  void runAction("开始录制 6 秒", async () => {
                                    await client.recordJob(activeCapture.id);
                                  });
                                }}
                              >
                                录制 {profile?.b.duration_sec ?? 6} 秒
                              </button>
                            ) : undefined}
                            <button
                              type="button"
                              className="calib-danger-btn"
                              disabled={busyAction != undefined}
                              onClick={() => {
                                void runAction("停止停位采集", async () => {
                                  await client.stopJob(activeCapture.id);
                                });
                              }}
                            >
                              停止采集
                            </button>
                          </>
                        )}

                        <button
                          type="button"
                          className="calib-secondary-btn"
                          disabled={
                            latestCaptureBForSlot == undefined ||
                            !boardBConfirmed ||
                            !staticConfirmed ||
                            busyAction != undefined ||
                            activeCapture != undefined ||
                            activeOffline != undefined
                          }
                          onClick={() => {
                            void handleExtractB();
                          }}
                        >
                          {activeOffline?.kind === "extract_b" ? "正在提取…" : "提取当前停位"}
                        </button>

                        {completedBCount < requiredBCount && currentSlotExtracted != undefined ? (
                          <button
                            type="button"
                            className="calib-mini-btn"
                            onClick={handleSelectNextMissingSlot}
                          >
                            跳到下一缺失角度 →
                          </button>
                        ) : undefined}
                      </div>

                      {latestExtractBForSlot?.status === "failed" ? (
                        <div className="calib-fail-recovery">
                          <strong>本次停位提取失败：</strong>
                          <p>{latestExtractBForSlot.error ?? latestExtractBForSlot.result?.failure_reason ?? "未检出 4 个标记或重投影 RMS 超限"}</p>
                          {latestExtractBForSlot.result?.visualization?.views?.map((view, idx) => (
                            <p key={idx} className="calib-hint-inline">
                              cam{view.camera_index}: {view.reason ?? view.status}{" "}
                              {view.suggestion ? `（建议：${view.suggestion}）` : ""}
                            </p>
                          ))}
                          <JobLogDrawer client={client} jobId={latestExtractBForSlot.id} />
                        </div>
                      ) : undefined}
                    </div>
                  </section>

                  <section className="calib-card">
                    <h3>步骤 2：相机-雷达联合求解（B）</h3>
                    <div className="calib-action-row">
                      <button
                        type="button"
                        className="page-action"
                        disabled={
                          completedBCount < requiredBCount ||
                          busyAction != undefined ||
                          activeCapture != undefined ||
                          activeOffline != undefined
                        }
                        onClick={() => {
                          const sceneIds = collectAllBSceneIds(bPositions);
                          void runAction("启动 B 联合求解", async () => {
                            await client.startSolveB({
                              sn,
                              aJobId: frozenA.job_id,
                              sceneJobIds: sceneIds,
                            });
                          });
                        }}
                      >
                        {activeOffline?.kind === "solve_b"
                          ? "正在联合求解 B…"
                          : `联合求解 B（${completedBCount}/${requiredBCount}）`}
                      </button>
                    </div>

                    {latestSolveB != undefined ? (
                      <div className="calib-result-box">
                        <div className="calib-result-box__header">
                          <strong>联合求解状态：</strong>
                          {solveBPassed ? (
                            <span className="calib-pill calib-pill--pass">质量通过</span>
                          ) : activeOffline?.id === latestSolveB.id ? (
                            <span className="calib-pill calib-pill--running">
                              {formatPhaseLabel(latestSolveB.progress?.phase)}
                            </span>
                          ) : (
                            <span className="calib-pill calib-pill--fail">求解未通过</span>
                          )}
                        </div>
                        {latestSolveB.error != undefined && latestSolveB.error.length > 0 ? (
                          <p className="calib-error">{latestSolveB.error}</p>
                        ) : undefined}
                        <MetricsTable metrics={latestSolveB.result?.metrics} title="B 联合求解门限指标" />
                        <JobLogDrawer client={client} jobId={latestSolveB.id} />

                        {solveBFailed ? (
                          <p className="calib-copy">
                            B 求解未通过门限：可在上方矩阵中重新录制并替换对应相机角度的停位后，再次点击“联合求解 B”。
                          </p>
                        ) : undefined}
                      </div>
                    ) : undefined}
                  </section>

                  {solveBPassed ? (
                    <section className="calib-card calib-card--highlight">
                      <h3>步骤 3：导出标定文件与写入板子（SDK 安装与回读）</h3>
                      <p className="calib-copy">
                        通过 <code>hscalib_calibration_install</code> 校验 <code>orbvi_calibration_master.json</code>{" "}
                        并打包，支持导出完整标定文件，并将本次标定结果经 SDK 写入 4VL 板子及执行回读校验。
                      </p>

                      <div className="calib-action-row">
                        <button
                          type="button"
                          className="page-action"
                          disabled={busyAction != undefined || activeCapture != undefined}
                          onClick={() => {
                            void runAction("生成并校验标定参数包", async () => {
                              const receipt = await client.prepareBInstallation({
                                bJobId: latestSolveB.id,
                                host: deviceHost,
                                port: devicePort,
                              });
                              setActiveInstallation(receipt);
                            });
                          }}
                        >
                          {activeInstallation != undefined ? "重新生成校验包" : "1. 生成并校验标定文件包"}
                        </button>

                        {activeInstallation != undefined ? (
                          <button
                            type="button"
                            className="calib-secondary-btn"
                            disabled={busyAction != undefined}
                            onClick={() => {
                              void runAction("导出标定文件包", async () => {
                                await triggerBrowserDownload(
                                  client.exportInstallationUrl(activeInstallation.id, "board-files.zip"),
                                  `${sn}-4vl-calibration-files.zip`,
                                );
                              });
                            }}
                          >
                            导出标定文件 (.zip)
                          </button>
                        ) : undefined}
                      </div>

                      {activeInstallation != undefined ? (
                        <div className="calib-install-box">
                          <div className="calib-result-box__header">
                            <strong>安装包状态：</strong>
                            <span
                              className={`calib-pill ${
                                activeInstallation.state === "readback_verified"
                                  ? "calib-pill--pass"
                                  : activeInstallation.state === "not_confirmed"
                                    ? "calib-pill--fail"
                                    : "calib-pill--neutral"
                              }`}
                            >
                              {activeInstallation.state === "readback_verified"
                                ? "已写入板子并 SDK 回读通过"
                                : activeInstallation.state === "starting"
                                  ? "正在写入板子并回读…"
                                  : activeInstallation.state === "not_confirmed"
                                    ? "写入未确认，请核对原操作编号"
                                    : "已校验就绪（待写入）"}
                            </span>
                          </div>
                          <div className="calib-install-meta">
                            <span>包哈希：<code>{activeInstallation.bundle_hash.slice(0, 16)}…</code></span>
                            <span>目标设备：{activeInstallation.host}:{activeInstallation.port}</span>
                          </div>

                          {activeInstallation.state === "prepared" ? (
                            <>
                              <label className="calib-checkbox">
                                <input
                                  type="checkbox"
                                  checked={installConfirmed}
                                  onChange={(event) => {
                                    setInstallConfirmed(event.target.checked);
                                  }}
                                />
                                <span>确认将本次标定文件通过 SDK 写入当前 4VL 设备（{sn}）</span>
                              </label>
                              <button
                                type="button"
                                className="page-action"
                                disabled={!installConfirmed || busyAction != undefined}
                                onClick={() => {
                                  void runAction("SDK 写入板子", async () => {
                                    const next = await client.launchBInstallation({
                                      installationId: activeInstallation.id,
                                      confirmed: installConfirmed,
                                    });
                                    setActiveInstallation(next);
                                  });
                                }}
                              >
                                2. 写入板子（SDK 安装与回读）
                              </button>
                            </>
                          ) : undefined}

                          {activeInstallation.detail?.error != undefined ? (
                            <p className="calib-error">{activeInstallation.detail.error}</p>
                          ) : undefined}

                          {activeInstallation.progress != undefined &&
                          activeInstallation.progress.length > 0 ? (
                            <ul className="calib-progress-log">
                              {activeInstallation.progress.map((entry, idx) => (
                                <li key={idx}>
                                  <code>{entry.state ?? "info"}</code> {entry.message ?? ""}{" "}
                                  {entry.operation_id ? `(${entry.operation_id})` : ""}
                                </li>
                              ))}
                            </ul>
                          ) : undefined}
                        </div>
                      ) : undefined}
                    </section>
                  ) : undefined}
                </>
              )}
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
