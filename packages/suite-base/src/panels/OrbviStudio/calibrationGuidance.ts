// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import {
  CALIBRATION_CAMERA_ROLES,
  CalibrationJob,
  CalibrationJobProgress,
  CalibrationMetric,
  VINS_DIRECTION_PAIRS,
} from "./calibrationClient";

/**
 * Compute coverage heatmap cell RGBA fill matching hscalib's exact formula:
 * uncovered cells (n === 0) use orange tint; covered cells use green with
 * alpha = 0.1 + 0.42 * log1p(n) / log1p(max).
 */
export function heatmapCellFill(count: number, maxCount: number): string {
  if (count <= 0 || maxCount <= 0) {
    return "rgba(249, 115, 22, 0.24)";
  }
  const alpha = 0.1 + (0.42 * Math.log1p(count)) / Math.log1p(maxCount);
  return `rgba(34, 197, 94, ${alpha.toFixed(3)})`;
}

export function maxCellCount(cells?: number[][]): number {
  if (cells == undefined) {
    return 0;
  }
  let max = 0;
  for (const row of cells) {
    for (const value of row) {
      if (value > max) {
        max = value;
      }
    }
  }
  return max;
}

export function boardOutlinePoints(
  corners: [number, number][] | undefined,
  columns?: number,
  rows?: number,
): [number, number][] | undefined {
  if (
    corners == undefined ||
    columns == undefined ||
    rows == undefined ||
    columns < 2 ||
    rows < 2 ||
    corners.length !== columns * rows
  ) {
    return undefined;
  }
  const topLeft = corners[0]!;
  const topRight = corners[columns - 1]!;
  const bottomRight = corners[rows * columns - 1]!;
  const bottomLeft = corners[(rows - 1) * columns]!;
  return [topLeft, topRight, bottomRight, bottomLeft];
}

export function bPositionKey(cameraIndex: number, angleIndex: number): string {
  return `${cameraIndex}-${angleIndex}`;
}

export function nextMissingBPosition(
  positions: Record<string, CalibrationJob>,
  currentCamera = 0,
  currentAngle = 1,
): { cameraIndex: number; angleIndex: number } | undefined {
  const ordered: { cameraIndex: number; angleIndex: number }[] = [];
  for (let cam = 0; cam < CALIBRATION_CAMERA_ROLES.length; cam++) {
    for (let angle = 1; angle <= 3; angle++) {
      ordered.push({ cameraIndex: cam, angleIndex: angle });
    }
  }
  const startIdx = ordered.findIndex(
    (slot) => slot.cameraIndex === currentCamera && slot.angleIndex === currentAngle,
  );
  const rotated =
    startIdx >= 0 ? [...ordered.slice(startIdx + 1), ...ordered.slice(0, startIdx + 1)] : ordered;
  return rotated.find((slot) => positions[bPositionKey(slot.cameraIndex, slot.angleIndex)] == undefined);
}

export function collectAllBSceneIds(positions: Record<string, CalibrationJob>): string[] {
  const ids: string[] = [];
  for (let cam = 0; cam < 4; cam++) {
    for (let angle = 1; angle <= 3; angle++) {
      const job = positions[bPositionKey(cam, angle)];
      if (job != undefined) {
        ids.push(job.id);
      }
    }
  }
  return ids;
}

export function formatMetricValue(metric: CalibrationMetric): string {
  if (Array.isArray(metric.value)) {
    return metric.value.map((n) => (Number.isFinite(n) ? n.toFixed(2) : "—")).join(", ");
  }
  if (!Number.isFinite(metric.value)) {
    return "—";
  }
  const formatted =
    Math.abs(metric.value) >= 100
      ? metric.value.toFixed(1)
      : Math.abs(metric.value) >= 1
        ? metric.value.toFixed(3)
        : metric.value.toFixed(4);
  return metric.unit != undefined && metric.unit !== "count"
    ? `${formatted} ${metric.unit}`
    : formatted;
}

export function isMetricPassed(metric: CalibrationMetric): boolean | undefined {
  if (metric.passed === true || metric.passed === 1) {
    return true;
  }
  if (metric.passed === false || metric.passed === 0) {
    return false;
  }
  return undefined;
}

export const PHASE_LABELS: Record<string, string> = {
  waiting: "等待设备画面",
  connecting: "正在连接 4VL",
  preview: "预览中（未录制）",
  recording: "正在录制",
  draining: "正在停止并落盘",
  closing_detection: "正在收尾检测",
  stopping_source: "正在停止数据流",
  verifying_recording: "正在校验录包",
  indexing_recording: "正在建立帧索引",
  selecting_samples: "正在筛选标定图组",
  exporting_samples: "正在导出图集",
  packing_samples: "正在打包图集",
  preparing_inputs: "正在准备输入快照",
  validating_inputs: "正在校验输入 SHA",
  exporting_selected: "正在导出选中图组",
  solving: "正在求解",
  exporting_b: "正在导出 B 停位数据",
  extracting_b: "正在提取标定板与雷达圆心",
  rectifying_vins: "正在双目矫正并导出数据",
  writing_vins_bag: "正在生成 ROS Bag",
  calibrating_vins: "正在运行 Kalibr VINS 求解",
  converting_vins: "正在生成 VINS 配置文件",
  verifying_inputs: "正在复核输入完整性",
  hashing_recording: "正在计算录包哈希",
  collecting_results: "正在汇总结果",
  saved: "采集已完整保存",
  finished: "已完成",
  failed: "执行失败",
  interrupted: "已中断",
};

export function formatPhaseLabel(phase?: string): string {
  if (phase == undefined || phase.length === 0) {
    return "空闲";
  }
  return PHASE_LABELS[phase] ?? phase;
}

export function formatVinsProgress(progress?: CalibrationJobProgress): string {
  if (progress?.phase === "calibrating_vins" && progress.vins_pair_id != undefined) {
    const pair = VINS_DIRECTION_PAIRS[progress.vins_pair_id];
    if (pair != undefined && progress.vins_stage != undefined) {
      const stage = progress.vins_stage === "camera" ? "双目标定" : "相机与 IMU 联合优化";
      return `${pair.pairId + 1}/4 ${pair.label} · ${stage}`;
    }
  }
  return formatPhaseLabel(progress?.phase ?? "启动中");
}

export function extractRawImageSource(message: unknown): string | undefined {
  if (typeof message !== "object" || message == undefined || Array.isArray(message)) {
    return undefined;
  }
  const value = message as Record<string, unknown>;
  const data = value.data;
  const format = typeof value.format === "string" ? value.format.toLowerCase() : "";
  const mimeType = format.includes("png")
    ? "image/png"
    : format.includes("webp")
      ? "image/webp"
      : "image/jpeg";
  if (typeof data === "string") {
    if (data.length === 0) {
      return undefined;
    }
    return data.startsWith("data:") ? data : `data:${mimeType};base64,${data}`;
  }
  let bytes: Uint8Array | undefined;
  if (data instanceof Uint8Array) {
    bytes = data;
  } else if (data instanceof ArrayBuffer) {
    bytes = new Uint8Array(data);
  }
  if (bytes == undefined || bytes.length === 0) {
    return undefined;
  }
  return globalThis.URL.createObjectURL(new Blob([bytes.slice()], { type: mimeType }));
}
