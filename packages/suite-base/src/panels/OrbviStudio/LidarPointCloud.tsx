// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import {
  PointerEvent as ReactPointerEvent,
  ReactElement,
  WheelEvent as ReactWheelEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { createCpuPointCloudRenderer } from "./cpuPointCloudRenderer";
import { createPointCloudDrawScheduler } from "./pointCloudDrawScheduler";
import { CloudChunk, PointCloudRenderer, createPointCloudRenderer } from "./pointCloudRenderer";
import type { AccumulatedCloud } from "./registeredCloudAccumulator";

const EMPTY_CHUNKS: readonly CloudChunk[] = [];
const DEFAULT_ORBIT = { yaw: -0.65, elevation: 0.55, zoom: 1 };

// LiDAR reflectivity is an 8-bit value: blue → cyan → green → yellow → orange → red.
// Keep the canvas palette and on-screen legend driven by the same stops.
const REFLECTIVITY_STOPS = [
  { value: 0, rgb: [53, 88, 250] },
  { value: 51, rgb: [31, 199, 255] },
  { value: 102, rgb: [76, 235, 175] },
  { value: 153, rgb: [228, 234, 76] },
  { value: 204, rgb: [255, 166, 61] },
  { value: 255, rgb: [255, 72, 70] },
] as const;

export function reflectivityColor(value: number): string {
  const intensity = Math.max(0, Math.min(255, Number.isFinite(value) ? value : 0));
  const upperIndex = REFLECTIVITY_STOPS.findIndex((stop) => stop.value >= intensity);
  const upper = REFLECTIVITY_STOPS[upperIndex]!;
  const lower = REFLECTIVITY_STOPS[Math.max(0, upperIndex - 1)]!;
  const fraction =
    upper.value === lower.value ? 0 : (intensity - lower.value) / (upper.value - lower.value);
  const rgb = lower.rgb.map((channel, index) =>
    Math.round(channel + (upper.rgb[index]! - channel) * fraction),
  );
  return `rgb(${rgb[0]!} ${rgb[1]!} ${rgb[2]!})`;
}

const REFLECTIVITY_GRADIENT = `linear-gradient(to top, ${REFLECTIVITY_STOPS.map(
  (stop) => `${reflectivityColor(stop.value)} ${(stop.value / 255) * 100}%`,
).join(", ")})`;

type Point = {
  x: number;
  y: number;
  z: number;
  reflectivity: number;
  rgb?: [number, number, number];
};
export type ParsedPointCloud = {
  frameId: string;
  pointCount: number;
  points: Point[];
};

type Field = { name: string; offset: number; type: number };

/** Decode the foxglove.PointCloud contract published by FoxgloveSdkSink, not the SDK wire payload. */
export function parsePointCloud(message: unknown): ParsedPointCloud | undefined {
  if (typeof message !== "object" || message == undefined) {
    return undefined;
  }
  const cloud = message as Record<string, unknown>;
  const data =
    cloud.data instanceof Uint8Array
      ? cloud.data
      : cloud.data instanceof ArrayBuffer
        ? new Uint8Array(cloud.data)
        : undefined;
  const stride = cloud.point_stride;
  if (
    data == undefined ||
    typeof stride !== "number" ||
    !Number.isInteger(stride) ||
    stride < 12 ||
    stride > 1024 ||
    data.byteLength % stride !== 0 ||
    !Array.isArray(cloud.fields)
  ) {
    return undefined;
  }
  const fields = cloud.fields as unknown[];
  const field = (name: string, type: number, size: number): number | undefined => {
    const match = fields.find(
      (item): item is Field =>
        typeof item === "object" &&
        item != undefined &&
        (item as Record<string, unknown>).name === name,
    );
    return match?.type === type &&
      Number.isInteger(match.offset) &&
      match.offset >= 0 &&
      match.offset + size <= stride
      ? match.offset
      : undefined;
  };
  // foxglove.PackedElementField.NumericType: FLOAT32=7, UINT8=1.
  const x = field("x", 7, 4);
  const y = field("y", 7, 4);
  const z = field("z", 7, 4);
  if (x == undefined || y == undefined || z == undefined) {
    return undefined;
  }
  const reflectivity = field("reflectivity", 1, 1);
  const red = field("red", 1, 1);
  const green = field("green", 1, 1);
  const blue = field("blue", 1, 1);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const pointCount = data.byteLength / stride;
  const points: Point[] = [];
  for (let index = 0; index < pointCount; index++) {
    const offset = index * stride;
    const px = view.getFloat32(offset + x, true);
    const py = view.getFloat32(offset + y, true);
    const pz = view.getFloat32(offset + z, true);
    if (Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz)) {
      points.push({
        x: px,
        y: py,
        z: pz,
        reflectivity: reflectivity == undefined ? 160 : view.getUint8(offset + reflectivity),
        ...(red != undefined && green != undefined && blue != undefined
          ? {
              rgb: [
                view.getUint8(offset + red),
                view.getUint8(offset + green),
                view.getUint8(offset + blue),
              ] as [number, number, number],
            }
          : {}),
      });
    }
  }
  return {
    frameId: typeof cloud.frame_id === "string" ? cloud.frame_id : "",
    pointCount,
    points,
  };
}

function renderChunk(cloud: ParsedPointCloud): CloudChunk {
  const positions = new Float32Array(cloud.points.length * 3);
  const colors = new Uint8Array(cloud.points.length * 3);
  cloud.points.forEach((point, index) => {
    positions.set([point.x, point.y, point.z], index * 3);
    const rgb = point.rgb ?? reflectivityColor(point.reflectivity).match(/\d+/g)!.map(Number);
    colors.set(rgb, index * 3);
  });
  return { positions, colors, pointCount: cloud.points.length };
}

export function LidarPointCloud({
  message,
  receivedAtMs,
  nowMs,
  connected,
  title = "LiDAR 3D 点云",
  colorMode = "reflectivity",
  unavailableReason,
  accumulatedCloud,
  resetVersion,
}: {
  message?: unknown;
  receivedAtMs?: number;
  nowMs: number;
  connected: boolean;
  title?: string;
  colorMode?: "reflectivity" | "rgb";
  unavailableReason?: string;
  accumulatedCloud?: AccumulatedCloud;
  resetVersion?: number;
}): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cpuCanvasRef = useRef<HTMLCanvasElement>(null);
  const lastPointer = useRef<[number, number] | undefined>();
  const [orbit, setOrbit] = useState(DEFAULT_ORBIT);
  const [mode, setMode] = useState<"gpu" | "cpu" | "failed">("gpu");
  // The accumulator already decoded each new scan. Never reparse its latest raw
  // message, rebuild a combined map, or scan historical positions while orbiting.
  const cloud = useMemo(
    () =>
      accumulatedCloud != undefined || message == undefined || unavailableReason != undefined
        ? undefined
        : parsePointCloud(message),
    [accumulatedCloud, message, unavailableReason],
  );
  const chunks = useMemo(
    () => accumulatedCloud?.chunks ?? (cloud == undefined ? EMPTY_CHUNKS : [renderChunk(cloud)]),
    [accumulatedCloud, cloud],
  );
  const radius = useMemo(
    () =>
      accumulatedCloud?.radius ??
      Math.max(
        4,
        cloud?.points.reduce(
          (current, { x, y, z }) => Math.max(current, Math.min(100, Math.hypot(x, y, z))),
          4,
        ) ?? 20,
      ),
    [accumulatedCloud, cloud],
  );
  const viewRadius = accumulatedCloud?.viewRadius ?? radius;
  const age = receivedAtMs == undefined ? Infinity : Math.max(0, nowMs - receivedAtMs);
  const state = !connected
    ? "已断开"
    : (unavailableReason ??
      (message == undefined
        ? "等待点云"
        : cloud == undefined && accumulatedCloud == undefined
          ? "点云格式无效"
          : age > 5_000
            ? "点云中断"
            : age > 2_500
              ? "点云延迟"
              : "实时"));

  const notice = mode === "failed"
    ? "点云绘制失败，请清空点云或重新打开视图"
    : accumulatedCloud?.notice ?? (state !== "实时" ? state : undefined);
  const drawState = useRef({ chunks, radius, viewRadius, orbit });
  drawState.current = { chunks, radius, viewRadius, orbit };
  const requestDraw = useRef<() => void>(() => undefined);
  const retryRenderer = useRef<() => void>(() => undefined);
  const lastResetVersion = useRef(resetVersion);

  useEffect(() => {
    const canvas = canvasRef.current;
    const cpuCanvas = cpuCanvasRef.current;
    if (canvas == undefined || cpuCanvas == undefined) {
      return;
    }
    let renderer: PointCloudRenderer | undefined;
    let usingCpu = false;
    const schedule = () => {
      scheduler.request();
    };
    const fallback = () => {
      renderer?.dispose();
      renderer = undefined;
      if (!usingCpu) {
        usingCpu = true;
        try {
          renderer = createCpuPointCloudRenderer(cpuCanvas);
        } catch {
          // Canvas allocation can fail under memory pressure.
        }
      }
      setMode(renderer == undefined ? "failed" : "cpu");
      if (renderer != undefined) {
        schedule();
      }
    };
    const draw = () => {
      const current = drawState.current;
      try {
        renderer?.draw(current.chunks, current.orbit, current.radius, current.viewRadius);
        if (renderer?.needsRedraw() === true) {
          schedule();
        }
      } catch {
        fallback();
      }
    };
    const scheduler = createPointCloudDrawScheduler(draw, {
      request: (callback) => window.requestAnimationFrame(callback),
      cancel: (handle) => {
        window.cancelAnimationFrame(handle);
      },
    });
    const initialize = () => {
      let gpu: PointCloudRenderer | undefined;
      try {
        gpu = createPointCloudRenderer(canvas);
      } catch {
        // A driver can also fail during capability detection.
      }
      if (gpu == undefined) {
        if (!usingCpu || renderer == undefined) {
          usingCpu = false;
          fallback();
        }
        return;
      }
      renderer?.dispose();
      renderer = gpu;
      usingCpu = false;
      setMode("gpu");
      schedule();
    };
    const lost = (event: Event) => {
      event.preventDefault();
      if (!usingCpu) {
        fallback();
      }
    };
    requestDraw.current = schedule;
    retryRenderer.current = () => {
      if (usingCpu) {
        initialize();
      }
    };
    canvas.addEventListener("webglcontextlost", lost);
    canvas.addEventListener("webglcontextrestored", initialize);
    initialize();
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(schedule);
    observer?.observe(canvas);
    return () => {
      requestDraw.current = () => undefined;
      retryRenderer.current = () => undefined;
      scheduler.dispose();
      observer?.disconnect();
      canvas.removeEventListener("webglcontextlost", lost);
      canvas.removeEventListener("webglcontextrestored", initialize);
      renderer?.dispose();
    };
  }, []);

  useEffect(() => {
    requestDraw.current();
  }, [chunks, radius, viewRadius, orbit]);
  useEffect(() => {
    if (resetVersion !== lastResetVersion.current) {
      lastResetVersion.current = resetVersion;
      retryRenderer.current();
    }
  }, [resetVersion]);

  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (lastPointer.current == undefined) {
      return;
    }
    const [x, y] = lastPointer.current;
    setOrbit((current) => ({
      ...current,
      yaw: current.yaw + (event.clientX - x) * 0.008,
      elevation: Math.max(-1.45, Math.min(1.45, current.elevation + (event.clientY - y) * 0.008)),
    }));
    lastPointer.current = [event.clientX, event.clientY];
  };
  const onWheel = (event: ReactWheelEvent<HTMLCanvasElement>): void => {
    event.preventDefault();
    // The robust default view must not prevent zooming out to a much larger map.
    const minimumZoom = Math.min(0.2, (viewRadius / radius) * 0.5);
    setOrbit((current) => ({
      ...current,
      zoom: Math.max(minimumZoom, Math.min(12, current.zoom * Math.exp(-event.deltaY * 0.001))),
    }));
  };

  return (
    <section className="image-section lidar-section" aria-label={title}>
      <div className="image-section__header">
        <h3>{title}</h3>
        {mode === "cpu" && <span title="图形加速不可用，已自动切换">CPU 渲染</span>}
      </div>
      <div className="lidar-section__viewport">
        <canvas
          ref={canvasRef}
          aria-label="可旋转的 3D 点云画布"
          title="拖动旋转，滚轮缩放，双击查看全部点云"
          onDoubleClick={() => {
            setOrbit((current) => ({
              ...current,
              zoom: Math.min(1, viewRadius / radius),
            }));
          }}
          onPointerDown={(event) => {
            lastPointer.current = [event.clientX, event.clientY];
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={onPointerMove}
          onPointerUp={() => {
            lastPointer.current = undefined;
          }}
          onPointerCancel={() => {
            lastPointer.current = undefined;
          }}
          onWheel={onWheel}
        />
        {/* A canvas which already owns WebGL cannot acquire a 2D context. */}
        <canvas
          ref={cpuCanvasRef}
          className="lidar-section__cpu"
          aria-hidden="true"
          hidden={mode !== "cpu"}
        />
        {colorMode === "reflectivity" && (
          <aside className="lidar-section__legend" aria-label="反射强度色标 0 到 255">
            <span className="lidar-section__legend-title">反射强度</span>
            <div className="lidar-section__legend-scale">
              <span
                className="lidar-section__legend-ramp"
                style={{ background: REFLECTIVITY_GRADIENT }}
              />
              <div className="lidar-section__legend-ticks">
                {[255, 204, 153, 102, 51, 0].map((value) => (
                  <span key={value}>{value}</span>
                ))}
              </div>
            </div>
          </aside>
        )}
        {notice != undefined && (
          <div className="lidar-section__notice" role="status">
            {notice}
          </div>
        )}
      </div>
    </section>
  );
}
