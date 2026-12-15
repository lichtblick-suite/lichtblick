// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import {
  ReactElement,
  SyntheticEvent,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";

import { Immutable, MessageEvent, PanelExtensionContext, Topic } from "@lichtblick/suite";

import { CameraCalibrationView } from "./CameraCalibrationView";
import { FourVlDashboard } from "./FourVlDashboard";
import { ImageControls, ImageSettingsButton } from "./ImageControls";
import { LidarPointCloud } from "./LidarPointCloud";
import { ImuSection, VioSection } from "./TelemetrySection";
import { VinsCalibrationView } from "./VinsCalibrationView";
import {
  BRIDGE_HEALTH_TOPIC,
  BridgeHealth,
  BridgeLiveness,
  bridgeLivenessAt,
  normalizeBridgeHealth,
} from "./bridgeHealth";
import { DEFAULT_CALIBRATION_SERVICE_URL, normalizeBaseUrl } from "./calibrationClient";
import {
  DEFAULT_4V_LITE_USB_PID,
  DEFAULT_4V_LITE_USB_VID,
  DEVICE_CONNECTION_COMMAND_SCHEMA,
  DEVICE_CONNECTION_COMMAND_TOPIC,
  DEVICE_CONNECTION_STATUS_TOPIC,
  DeviceConnectionConfig,
  DeviceTransport,
  isUsbTransport,
  DeviceConnectionStatus,
  DeviceConnectionState,
  buildDeviceConnectionCommand,
  formatDeviceConnectionMessage,
  normalizeDeviceConnectionConfig,
  normalizeDeviceConnectionStatus,
  prefillDeviceConnectionConfig,
  validateDeviceConnectionConfig,
} from "./deviceConnection";
import {
  CapabilityState,
  DeviceCapability,
  DeviceStatusModel,
  normalizeDeviceStatus,
} from "./deviceStatus";
import {
  RECORDING_COMMAND_SCHEMA,
  RECORDING_COMMAND_TOPIC,
  RECORDING_STATUS_TOPIC,
  RecordingStatus,
  normalizeRecordingStatus,
} from "./recording";
import type { AccumulatedCloud } from "./registeredCloudAccumulator";
import { RegisteredCloudSession } from "./registeredCloudSession";
import {
  colorizeDepthImage,
  colorizeDepthPanorama,
  colorizeLiteDepthImage,
  LITE_DEPTH_RANGE,
  ScalarPixels,
} from "./scalarImage";
import {
  DEVICE_LAYOUT_KEYS,
  FourVlLayout,
  defaultDeviceLayout,
  deviceLayoutPreset,
  isFourVlDevice,
  restoreStudioLayoutState,
} from "./studioLayout";
import {
  IMU_TOPIC,
  Telemetry,
  VIO_SOURCES,
  appendSample,
  appendTrajectorySample,
  emptyTelemetry,
  parseImu,
  parsePose,
  vioTopic,
} from "./telemetry";
import "./styles.css";

const STATUS_TOPIC = "/orbvi/device/status";
// Short SDK/control-plane pauses should not hide the last valid image.
const IMAGE_DELAYED_AFTER_MS = 2_500;
const IMAGE_STALLED_AFTER_MS = 5_000;

// Directional identity is resolved by the SDK in the adapter, not from IDs here.
const RAW_CAMERAS = [
  { id: "front", label: "前向" },
  { id: "right", label: "右向" },
  { id: "rear", label: "后向" },
  { id: "left", label: "左向" },
].map((camera) => ({
  ...camera,
  topic: `/orbvi/raw/${camera.id}/image/compressed`,
}));

const STEREO_DIRECTIONS = [
  { id: "front", label: "前", pairLabel: "1–2 前右" },
  { id: "right", label: "右", pairLabel: "2–3 右后" },
  { id: "rear", label: "后", pairLabel: "3–4 后左" },
  { id: "left", label: "左", pairLabel: "4–1 左前" },
] as const;

type StereoDirection = (typeof STEREO_DIRECTIONS)[number]["id"];

const RECTIFIED_IMAGE_TOPICS = STEREO_DIRECTIONS.flatMap(({ id }) => [
  `/orbvi/rectified/${id}/left/image/compressed`,
  `/orbvi/rectified/${id}/right/image/compressed`,
]);

const PANORAMA_TOPIC = "/orbvi/panorama/image/compressed";
const BEV_TOPIC = "/orbvi/bev/image/compressed";
const DEPTH_TOPICS = STEREO_DIRECTIONS.map(({ id }) => `/orbvi/depth/${id}/image`);
const DEPTH_PANORAMA_TOPIC = "/orbvi/depth/panorama";
const LIDAR_POINT_CLOUD_TOPIC = "/orbvi/lidar/points";
const VISUAL_POINT_CLOUD_TOPIC = "/orbvi/depth/points";
const DENSE_POINT_CLOUD_TOPIC = "/orbvi/lidar/registered/points";

export type ImageView =
  | "raw"
  | "stereo"
  | "panorama"
  | "bev"
  | "depth"
  | "depthPanorama"
  | "lidarPointCloud"
  | "visualPointCloud"
  | "densePointCloud"
  | "imuAngularVelocity"
  | "imuLinearAcceleration"
  | "vioPose";

const VIEW_CAPABILITIES: Partial<Record<ImageView, string>> = {
  raw: "raw_fisheye",
  stereo: "rectified_fisheye",
  panorama: "pano_display",
  bev: "bev_display",
  depth: "disparity",
  depthPanorama: "disparity",
  densePointCloud: "registered_cloud",
};

function imageUnavailableReason(capability?: DeviceCapability): string | undefined {
  if (capability == undefined) {
    return undefined;
  }
  const { state, status, blockedReason, note } = capability;
  const detail = [blockedReason, note].filter(Boolean);
  if (state === "unsupported") {
    return ["SDK 未提供该图像能力", ...detail].join(" · ");
  }
  // A supported stream can still be blocked by the current calibration state.
  if (/calibration_missing/i.test(`${status} ${blockedReason}`)) {
    return "该图像能力暂不可用 · 当前设备缺少有效标定";
  }
  if (state === "temporarily_unavailable" && status.toLowerCase() !== "ready") {
    return ["该图像能力暂不可用", ...detail].join(" · ");
  }
  return undefined;
}

export type ImagePageSelection = { showImages: boolean; imageView: ImageView };
type ImageLayout = "grid" | "horizontal" | "vertical";
export type ImageLayoutPreferences = {
  rawLayout: ImageLayout;
  depthLayout: ImageLayout;
  stereoDirection: StereoDirection;
};

export function restoreImageLayoutPreferences(value: unknown): ImageLayoutPreferences {
  const state = asRecord(value);
  const layouts: readonly ImageLayout[] = ["grid", "horizontal", "vertical"];
  return {
    rawLayout: layouts.find((layout) => layout === state.rawLayout) ?? "grid",
    depthLayout: layouts.find((layout) => layout === state.depthLayout) ?? "grid",
    stereoDirection:
      STEREO_DIRECTIONS.find(({ id }) => id === state.stereoDirection)?.id ?? "front",
  };
}

const IMAGE_VIEWS: readonly ImageView[] = [
  "raw",
  "stereo",
  "panorama",
  "bev",
  "depth",
  "depthPanorama",
  "lidarPointCloud",
  "visualPointCloud",
  "densePointCloud",
  "imuAngularVelocity",
  "imuLinearAcceleration",
  "vioPose",
];

export function restoreImagePageSelection(value: unknown): ImagePageSelection {
  const state = asRecord(value);
  return {
    showImages: state.showImages === true,
    imageView: IMAGE_VIEWS.find((view) => view === state.imageView) ?? "raw",
  };
}

export function persistedPanelState(
  config: DeviceConnectionConfig,
  selection: ImagePageSelection,
  preferences: ImageLayoutPreferences = restoreImageLayoutPreferences(undefined),
): DeviceConnectionConfig & ImagePageSelection & ImageLayoutPreferences {
  return { ...config, ...selection, ...preferences };
}

export function imageTopicsForView(
  view: ImageView,
  transport: DeviceTransport = "network",
): string[] {
  if (view === "densePointCloud" && transport !== "network") {
    return [];
  }
  // Saved layouts may contain views outside the 4V Lite USB image contract.
  if (transport !== "network" && view === "bev") {
    return [];
  }
  switch (view) {
    case "raw":
      return RAW_CAMERAS.map(({ topic }) => topic);
    case "stereo":
      return RECTIFIED_IMAGE_TOPICS;
    case "panorama":
      return [PANORAMA_TOPIC];
    case "bev":
      return [BEV_TOPIC];
    case "depth":
      return DEPTH_TOPICS;
    case "depthPanorama":
      return [DEPTH_PANORAMA_TOPIC];
    case "lidarPointCloud":
      return [LIDAR_POINT_CLOUD_TOPIC];
    case "visualPointCloud":
      return [VISUAL_POINT_CLOUD_TOPIC];
    case "densePointCloud":
      return [DENSE_POINT_CLOUD_TOPIC];
    case "imuAngularVelocity":
    case "imuLinearAcceleration":
      return [IMU_TOPIC];
    case "vioPose":
      return VIO_SOURCES.map(vioTopic);
  }
}

// Preserve the selected stream subscription during automatic SDK retries so
// recovery returns to the same image view without another navigation step.
export function shouldCloseImagePage(
  state: DeviceConnectionState | undefined,
  { wasConnected }: { wasConnected: boolean },
): boolean {
  return (
    wasConnected && (state === "disconnecting" || state === "disconnected" || state === "error")
  );
}

const IMAGE_TOPICS = [
  ...imageTopicsForView("raw"),
  ...imageTopicsForView("stereo"),
  PANORAMA_TOPIC,
  BEV_TOPIC,
  ...DEPTH_TOPICS,
  DEPTH_PANORAMA_TOPIC,
];

const BRIDGE_LIVENESS_LABELS: Record<BridgeLiveness, string> = {
  connecting: "检测中",
  online: "在线",
  offline: "离线",
};

const DEVICE_STATE_LABELS: Record<string, string> = {
  idle: "空闲",
  connecting: "连接中",
  connected: "已连接",
  retrying: "重试中",
  disconnecting: "断开中",
  disconnected: "已断开",
  error: "错误",
};

const DEVICE_STATUS_LABELS: Record<string, string> = {
  READY: "就绪",
  RUNNING: "运行中",
  BLOCKED: "阻塞",
  ERROR: "错误",
  UNKNOWN: "未知",
};

const CAPABILITY_STATE_LABELS: Record<CapabilityState, string> = {
  supported: "支持",
  unsupported: "不支持",
  temporarily_unavailable: "暂不可用",
  unknown: "未知",
};

type ImageFrame = {
  message: unknown;
  receivedAtMs: number;
};

type PanelState = {
  status?: DeviceStatusModel;
  connection?: DeviceConnectionStatus;
  bridgeHeartbeat?: {
    health: BridgeHealth;
    receivedAtMs: number;
  };
  healthTopicAvailable: boolean;
  topicAvailable: boolean;
  lastReceiveTime?: string;
  images: Partial<Record<string, ImageFrame>>;
  pointCloud?: ImageFrame;
  visualPointCloud?: ImageFrame;
  densePointCloud?: ImageFrame;
  denseCloud?: AccumulatedCloud;
  telemetry: Telemetry;
  recording?: RecordingStatus;
};

function formatReceiveTime(message: Immutable<MessageEvent>): string {
  const millis = message.receiveTime.sec * 1000 + message.receiveTime.nsec / 1_000_000;
  return new Date(millis).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function latestMessage(
  messages: readonly Immutable<MessageEvent>[] | undefined,
  topic: string,
): Immutable<MessageEvent> | undefined {
  if (messages == undefined) {
    return undefined;
  }
  return [...messages].reverse().find((message) => message.topic === topic);
}

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord {
  return typeof value === "object" && value != undefined && !Array.isArray(value)
    ? (value as UnknownRecord)
    : {};
}

function imageMimeType(format: unknown): string {
  if (typeof format !== "string") {
    return "image/jpeg";
  }
  const normalized = format.toLowerCase();
  if (normalized.includes("png")) {
    return "image/png";
  }
  if (normalized.includes("webp")) {
    return "image/webp";
  }
  return "image/jpeg";
}

function imageSource(message: unknown): string | undefined {
  const value = asRecord(message);
  const data = value.data;
  const mimeType = imageMimeType(value.format);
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
  } else if (
    Array.isArray(data) &&
    data.every(
      (item) => typeof item === "number" && Number.isInteger(item) && item >= 0 && item <= 255,
    )
  ) {
    bytes = Uint8Array.from(data);
  }
  if (bytes == undefined || bytes.length === 0) {
    return undefined;
  }

  return globalThis.URL.createObjectURL(new Blob([bytes.slice()], { type: mimeType }));
}

function imageFrameId(frame: ImageFrame | undefined): string {
  const frameId = asRecord(frame?.message).frame_id;
  return typeof frameId === "string" && frameId.length > 0 ? frameId : "身份等待上报";
}

type ImageTileState =
  | "live"
  | "delayed"
  | "waiting"
  | "stalled"
  | "disconnected"
  | "unavailable"
  | "invalid";

function ImageTile({
  label,
  identity,
  topic,
  frame,
  nowMs,
  connected,
  emptyLabel = "等待图像",
  waitingReason,
  unavailableReason,
  zoomPercent,
  overlay,
  scalarPixels,
  rawImage = false,
  invalidReason,
}: {
  label: string;
  identity: string;
  topic: string;
  frame?: ImageFrame;
  nowMs: number;
  connected: boolean;
  emptyLabel?: string;
  waitingReason?: string;
  unavailableReason?: string;
  zoomPercent?: number;
  overlay?: ReactElement;
  scalarPixels?: ScalarPixels;
  rawImage?: boolean;
  invalidReason?: string;
}): ReactElement {
  const source = useMemo(
    () => (rawImage ? undefined : imageSource(frame?.message)),
    [frame?.message, rawImage],
  );
  const [imageAspectRatio, setImageAspectRatio] = useState<string>();
  const [decodedSource, setDecodedSource] = useState<string>();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas == undefined || scalarPixels == undefined) {
      return;
    }
    const context = canvas.getContext("2d");
    if (context == undefined) {
      return;
    }
    canvas.width = scalarPixels.width;
    canvas.height = scalarPixels.height;
    const imageData = context.createImageData(scalarPixels.width, scalarPixels.height);
    imageData.data.set(scalarPixels.rgba);
    context.putImageData(imageData, 0, 0);
  }, [scalarPixels]);
  useEffect(() => {
    return () => {
      if (source?.startsWith("blob:") === true) {
        globalThis.URL.revokeObjectURL(source);
      }
    };
  }, [source]);
  const state: ImageTileState = !connected
    ? "disconnected"
    : unavailableReason != undefined
      ? "unavailable"
      : invalidReason != undefined
        ? "invalid"
        : frame == undefined || (source == undefined && scalarPixels == undefined)
          ? "waiting"
          : nowMs - frame.receivedAtMs > IMAGE_STALLED_AFTER_MS
            ? "stalled"
            : nowMs - frame.receivedAtMs > IMAGE_DELAYED_AFTER_MS
              ? "delayed"
              : "live";
  const stateLabel: Record<ImageTileState, string> = {
    invalid: invalidReason === "本帧没有有效像素" ? "无有效像素" : "格式无效",
    live: "实时",
    delayed: "图像延迟",
    waiting: emptyLabel,
    stalled: "图像断流",
    disconnected: "设备已断开",
    unavailable:
      unavailableReason?.startsWith("该图像能力暂不可用") === true ? "暂不可用" : "能力不支持",
  };
  const handleImageLoad = (event: SyntheticEvent<HTMLImageElement>): void => {
    const { currentSrc, naturalHeight, naturalWidth } = event.currentTarget;
    if (currentSrc !== source || naturalWidth <= 0 || naturalHeight <= 0) {
      return;
    }
    setDecodedSource(source);
    const nextAspectRatio = `${naturalWidth} / ${naturalHeight}`;
    setImageAspectRatio((current) => (current === nextAspectRatio ? current : nextAspectRatio));
  };
  const handleImageError = (): void => {
    setDecodedSource((current) => (current === source ? undefined : current));
  };

  return (
    <article
      className={`image-tile image-tile--${state}`}
      aria-label={`${label}图像`}
      aria-description={
        state === "live" && source != undefined && decodedSource === source
          ? "图像已解码"
          : "图像未就绪"
      }
    >
      <div
        className={`image-tile__viewport${zoomPercent == undefined ? "" : " image-tile__viewport--zoomable"}`}
        style={
          zoomPercent != undefined || imageAspectRatio == undefined
            ? undefined
            : { aspectRatio: imageAspectRatio }
        }
      >
        {state === "unavailable" || state === "invalid" ? undefined : scalarPixels != undefined ? (
          <canvas
            aria-label={`${label}伪彩画面`}
            ref={canvasRef}
            width={scalarPixels.width}
            height={scalarPixels.height}
          />
        ) : source == undefined ? undefined : zoomPercent == undefined ? (
          <img
            alt={`${label}实时画面`}
            onError={handleImageError}
            onLoad={handleImageLoad}
            src={source}
          />
        ) : (
          <div
            className="image-tile__zoom-canvas"
            style={{ width: `${zoomPercent}%`, height: `${zoomPercent}%` }}
          >
            <img
              alt={`${label}实时画面`}
              onError={handleImageError}
              onLoad={handleImageLoad}
              src={source}
            />
          </div>
        )}
        {state === "live" || state === "delayed" ? overlay : undefined}
        {state === "delayed" ? (
          <span className="image-tile__delay" role="status">
            图像延迟 · {Math.floor((nowMs - frame!.receivedAtMs) / 1_000)} 秒未收到新帧
          </span>
        ) : undefined}
        {state === "live" || state === "delayed" ? undefined : (
          <div className="image-tile__placeholder" role="status">
            <span className="image-tile__reticle" aria-hidden="true" />
            <strong>{stateLabel[state]}</strong>
            <span>
              {state === "invalid"
                ? invalidReason
                : state === "unavailable"
                  ? unavailableReason
                  : state === "stalled"
                    ? "未收到新的图像帧"
                    : state === "waiting" && waitingReason != undefined
                      ? waitingReason
                      : topic}
            </span>
          </div>
        )}
      </div>
      <footer className="image-tile__footer">
        <div>
          <strong>{label}</strong>
          <span>{identity}</span>
        </div>
        <div className="image-tile__status">
          <span className="image-tile__status-dot" aria-hidden="true" />
          {stateLabel[state]}
        </div>
      </footer>
      <code title={topic}>{imageFrameId(frame)}</code>
    </article>
  );
}

function DepthImageTile({
  connected,
  frame,
  nowMs,
  label,
  topic,
  panorama,
  lite,
  unavailableReason,
}: {
  connected: boolean;
  frame?: ImageFrame;
  nowMs: number;
  label: string;
  topic: string;
  panorama: boolean;
  lite: boolean;
  unavailableReason?: string;
}): ReactElement {
  const colorize = panorama
    ? colorizeDepthPanorama
    : lite
      ? colorizeLiteDepthImage
      : colorizeDepthImage;
  const pixels = useMemo(() => colorize(frame?.message), [colorize, frame?.message]);
  return (
    <ImageTile
      connected={connected}
      frame={frame}
      identity="SDK · m"
      label={label}
      nowMs={nowMs}
      topic={topic}
      rawImage
      scalarPixels={pixels}
      unavailableReason={unavailableReason}
      invalidReason={
        frame != undefined && pixels == undefined
          ? "RawImage 编码或图像尺寸不符合预期"
          : pixels?.validCount === 0
            ? "本帧没有有效像素"
            : undefined
      }
      emptyLabel={`等待${label}数据`}
    />
  );
}

function DepthImageSection({
  view,
  images,
  nowMs,
  connected,
  layout,
  onLayoutChange,
  lite,
  unavailableReason,
}: {
  view: "depth" | "depthPanorama";
  images: Partial<Record<string, ImageFrame>>;
  nowMs: number;
  connected: boolean;
  layout: "grid" | "horizontal" | "vertical";
  onLayoutChange: (layout: "grid" | "horizontal" | "vertical") => void;
  lite: boolean;
  unavailableReason?: string;
}): ReactElement {
  const panorama = view === "depthPanorama";
  const label = panorama ? "环视深度" : "深度";
  return (
    <section className="image-section" aria-label={`${label}图像`}>
      <div className="image-section__header">
        <div>
          <h3>{label}</h3>
          {lite && !panorama ? (
            <span className="eyebrow">
              {LITE_DEPTH_RANGE.min}–{LITE_DEPTH_RANGE.max} m · 近红远蓝
            </span>
          ) : undefined}
        </div>
        {!panorama ? (
          <div className="segmented-control" aria-label="深度图像布局" role="group">
            {(
              [
                { layout: "grid", label: "四宫格" },
                { layout: "horizontal", label: "横向" },
                { layout: "vertical", label: "纵向" },
              ] as const
            ).map(({ layout: nextLayout, label: layoutLabel }) => (
              <button
                aria-pressed={layout === nextLayout}
                key={nextLayout}
                onClick={() => {
                  onLayoutChange(nextLayout);
                }}
                type="button"
              >
                {layoutLabel}
              </button>
            ))}
          </div>
        ) : undefined}
      </div>
      <div
        className={
          panorama ? "image-grid image-grid--single" : `image-grid image-grid--depth-${layout}`
        }
      >
        {(panorama
          ? [{ topic: DEPTH_PANORAMA_TOPIC, label }]
          : STEREO_DIRECTIONS.map(({ id, label: direction, pairLabel }) => ({
              topic: `/orbvi/depth/${id}/image`,
              label: lite ? pairLabel : `${direction}向深度`,
            }))
        ).map(({ topic, label: tileLabel }) => (
          <DepthImageTile
            key={topic}
            connected={connected}
            frame={images[topic]}
            nowMs={nowMs}
            panorama={panorama}
            lite={lite}
            unavailableReason={unavailableReason}
            label={tileLabel}
            topic={topic}
          />
        ))}
      </div>
    </section>
  );
}

function FitTelemetrySection({
  children,
  settings,
}: {
  children: ReactElement;
  settings: ReactElement | undefined;
}): ReactElement {
  return (
    <div className="image-page__telemetry-fit">
      {children}
      {settings}
    </div>
  );
}

export function ImagePage({
  images,
  pointCloud,
  visualPointCloud,
  densePointCloud,
  denseCloud,
  denseCloudResetVersion,
  onClearDenseCloud,
  nowMs,
  connected,
  onBack,
  view = "raw",
  onViewChange = () => undefined,
  initialLayoutPreferences,
  onLayoutPreferencesChange = () => undefined,
  capabilities = [],
  lite = false,
  rectifiedStreamRateHz,
  telemetry = emptyTelemetry(),
  transport = "network",
  recording,
  recordingPath = "",
  onRecordingPathChange = () => undefined,
  onRecordingToggle = () => undefined,
  recordingError,
  showSettings = true,
  onRestoreDefault,
}: {
  telemetry?: Telemetry;
  images: Partial<Record<string, ImageFrame>>;
  pointCloud?: ImageFrame;
  visualPointCloud?: ImageFrame;
  densePointCloud?: ImageFrame;
  denseCloud?: AccumulatedCloud;
  denseCloudResetVersion?: number;
  onClearDenseCloud?: () => void;
  nowMs: number;
  connected: boolean;
  onBack: () => void;
  view?: ImageView;
  onViewChange?: (view: ImageView) => void;
  initialLayoutPreferences?: ImageLayoutPreferences;
  onLayoutPreferencesChange?: (preferences: ImageLayoutPreferences) => void;
  capabilities?: DeviceCapability[];
  lite?: boolean;
  rectifiedStreamRateHz?: number;
  transport?: DeviceTransport;
  recording?: RecordingStatus;
  recordingPath?: string;
  onRecordingPathChange?: (path: string) => void;
  onRecordingToggle?: () => void;
  recordingError?: string;
  showSettings?: boolean;
  onRestoreDefault?: () => void;
}): ReactElement {
  const [showImageControls, setShowImageControls] = useState(false);
  const [layoutPreferences, setLayoutPreferences] = useState<ImageLayoutPreferences>(
    () => initialLayoutPreferences ?? restoreImageLayoutPreferences(undefined),
  );
  useEffect(() => {
    if (initialLayoutPreferences != undefined) {
      setLayoutPreferences(initialLayoutPreferences);
    }
  }, [initialLayoutPreferences]);
  const { rawLayout, depthLayout, stereoDirection: direction } = layoutPreferences;
  const changeLayoutPreferences = (next: Partial<ImageLayoutPreferences>): void => {
    const updated = { ...layoutPreferences, ...next };
    setLayoutPreferences(updated);
    onLayoutPreferencesChange(updated);
  };
  const cameras = RAW_CAMERAS;
  const capabilityName = VIEW_CAPABILITIES[view];
  const selectedCapability =
    capabilityName == undefined
      ? undefined
      : capabilities.find(
          ({ name }) => name === capabilityName || name === `${capabilityName}_stream`,
        );
  const unavailableReason = imageUnavailableReason(selectedCapability);
  const stereoPairLabel = STEREO_DIRECTIONS.find(({ id }) => id === direction)?.pairLabel;

  const telemetryView =
    view === "imuAngularVelocity" || view === "imuLinearAcceleration" || view === "vioPose";
  const settings = showSettings ? (
    <div className="image-page__toolbar">
      <ImageSettingsButton
        expanded={showImageControls}
        onToggle={() => {
          setShowImageControls((current) => !current);
        }}
      />
    </div>
  ) : undefined;

  return (
    <div className="image-page">
      {showSettings && showImageControls ? (
        <>
          <ImageControls
            connected={connected}
            onBack={onBack}
            view={view}
            onViewChange={onViewChange}
            onRestoreDefault={onRestoreDefault}
            transport={transport}
            recording={recording}
            recordingPath={recordingPath}
            onRecordingPathChange={onRecordingPathChange}
            onRecordingToggle={onRecordingToggle}
            recordingError={recordingError}
            onClearDenseCloud={view === "densePointCloud" ? onClearDenseCloud : undefined}
          />
        </>
      ) : undefined}

      <div className="image-page__viewer">
        {!telemetryView ? settings : undefined}
        {view === "depth" || view === "depthPanorama" ? (
          <DepthImageSection
            key={view}
            view={view}
            images={images}
            nowMs={nowMs}
            connected={connected}
            layout={depthLayout}
            lite={lite}
            unavailableReason={unavailableReason}
            onLayoutChange={(layout) => {
              changeLayoutPreferences({ depthLayout: layout });
            }}
          />
        ) : undefined}

        {view === "raw" ? (
          <section className="image-section" aria-label="四路原始图像">
            <div className="image-section__header">
              <div>
                <h3>四路原始图像</h3>
              </div>
              <div className="segmented-control" aria-label="原始图像布局" role="group">
                {(
                  [
                    { layout: "grid", label: "四宫格" },
                    { layout: "horizontal", label: "横向" },
                    { layout: "vertical", label: "纵向" },
                  ] as const
                ).map(({ layout, label }) => (
                  <button
                    aria-pressed={rawLayout === layout}
                    key={layout}
                    onClick={() => {
                      changeLayoutPreferences({ rawLayout: layout });
                    }}
                    type="button"
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className={`image-grid image-grid--raw-${rawLayout}`}>
              {cameras.map((camera) => (
                <ImageTile
                  connected={connected}
                  frame={images[camera.topic]}
                  identity="原始鱼眼"
                  key={camera.id}
                  label={camera.label}
                  nowMs={nowMs}
                  topic={camera.topic}
                  unavailableReason={unavailableReason}
                />
              ))}
            </div>
          </section>
        ) : undefined}

        {view === "stereo" ? (
          <section className="image-section" aria-label="四方向双目图像">
            <div className="image-section__header">
              <div>
                {lite ? undefined : <span className="eyebrow">RECTIFIED STEREO // 8 CHANNELS</span>}
                <h3>{lite ? <>矫正图 · {stereoPairLabel}</> : "四方向左右目"}</h3>
              </div>
              {lite && !showSettings ? undefined : (
                <div className="direction-selector" aria-label="选择双目方向" role="group">
                  {STEREO_DIRECTIONS.map((item) => (
                    <button
                      aria-pressed={direction === item.id}
                      key={item.id}
                      onClick={() => {
                        changeLayoutPreferences({ stereoDirection: item.id });
                      }}
                      type="button"
                    >
                      {lite ? item.pairLabel : `${item.label}向`}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="stereo-pair">
              {(["left", "right"] as const).map((side) => {
                const topic = `/orbvi/rectified/${direction}/${side}/image/compressed`;
                return (
                  <ImageTile
                    connected={connected}
                    frame={images[topic]}
                    identity={`${direction.toUpperCase()} · ${side.toUpperCase()}`}
                    key={side}
                    label={side === "left" ? "左目" : "右目"}
                    nowMs={nowMs}
                    topic={topic}
                    unavailableReason={unavailableReason}
                    waitingReason={
                      rectifiedStreamRateHz === 0
                        ? "设备状态报告矫正图像流 0 Hz，当前没有上游帧"
                        : undefined
                    }
                  />
                );
              })}
            </div>
          </section>
        ) : undefined}

        {view === "panorama" ? (
          <section className="image-section" aria-label="全景画面">
            <div className="image-section__header">
              <div>
                <h3>全景画面</h3>
              </div>
            </div>
            <ImageTile
              connected={connected}
              frame={images[PANORAMA_TOPIC]}
              identity="SDK · 2:1 全景"
              label="全景"
              nowMs={nowMs}
              topic={PANORAMA_TOPIC}
              emptyLabel="暂无全景数据"
              unavailableReason={unavailableReason}
            />
          </section>
        ) : undefined}

        {view === "bev" ? (
          <section className="image-section" aria-label="鸟瞰画面">
            <div className="image-section__header">
              <div>
                <span className="eyebrow">BEV // SDK DISPLAY</span>
                <h3>鸟瞰画面</h3>
              </div>
              <span className="bev-frame-label">base_link · 上前 · 左左</span>
            </div>
            <ImageTile
              connected={connected}
              frame={images[BEV_TOPIC]}
              identity="SDK · BEV · base_link"
              label="鸟瞰"
              nowMs={nowMs}
              topic={BEV_TOPIC}
              emptyLabel="暂无鸟瞰数据"
              unavailableReason={unavailableReason}
              overlay={
                <div className="bev-directions" aria-label="鸟瞰方向：上前、右右、下后、左左">
                  <span className="bev-directions__front">前</span>
                  <span className="bev-directions__right">右</span>
                  <span className="bev-directions__rear">后</span>
                  <span className="bev-directions__left">左</span>
                </div>
              }
            />
          </section>
        ) : undefined}

        {view === "densePointCloud" ? (
          <LidarPointCloud
            message={densePointCloud?.message}
            accumulatedCloud={denseCloud}
            resetVersion={denseCloudResetVersion}
            receivedAtMs={densePointCloud?.receivedAtMs}
            nowMs={nowMs}
            connected={connected}
            title="稠密彩色点云"
            colorMode="rgb"
            unavailableReason={
              transport !== "network"
                ? "稠密彩色点云需要网络连接"
                : selectedCapability?.state === "unsupported"
                  ? "设备不支持稠密彩色点云"
                  : selectedCapability?.state === "temporarily_unavailable"
                    ? [
                        "稠密彩色点云暂不可用",
                        selectedCapability.blockedReason,
                        selectedCapability.note,
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : undefined
            }
          />
        ) : undefined}

        {view === "visualPointCloud" ? (
          <LidarPointCloud
            message={visualPointCloud?.message}
            receivedAtMs={visualPointCloud?.receivedAtMs}
            nowMs={nowMs}
            connected={connected}
            title="视觉点云"
            colorMode="rgb"
          />
        ) : undefined}

        {view === "lidarPointCloud" ? (
          <LidarPointCloud
            message={pointCloud?.message}
            receivedAtMs={pointCloud?.receivedAtMs}
            nowMs={nowMs}
            connected={connected}
          />
        ) : undefined}

        {view === "imuAngularVelocity" || view === "imuLinearAcceleration" ? (
          <FitTelemetrySection settings={settings}>
            <ImuSection
              key={view}
              telemetry={telemetry}
              nowMs={nowMs}
              connected={connected}
              metric={view === "imuAngularVelocity" ? "angularVelocity" : "linearAcceleration"}
            />
          </FitTelemetrySection>
        ) : undefined}
        {view === "vioPose" ? (
          <FitTelemetrySection settings={settings}>
            <VioSection telemetry={telemetry} nowMs={nowMs} connected={connected} />
          </FitTelemetrySection>
        ) : undefined}
      </div>
    </div>
  );
}

function StatusMark({ state }: { state: string }): ReactElement {
  const ready = state.toLowerCase() === "ready";
  const label = DEVICE_STATUS_LABELS[state.toUpperCase()] ?? state;
  return (
    <span className={ready ? "status-mark status-mark--ready" : "status-mark"}>
      <span className="status-mark__pulse" />
      {label}
    </span>
  );
}

export function DeviceInfoCard({ status }: { status: DeviceStatusModel }): ReactElement {
  const fields = [
    ["产品", status.product],
    ["设备型号", status.deviceModel],
    ["序列号", status.serialNumber],
    ["设备软件版本", status.appVersion],
    ["SDK 版本", status.sdkVersion],
  ] as const;

  return (
    <section className="device-info" aria-label="设备信息">
      <div className="device-info__header">
        <span className="eyebrow">DEVICE IDENTITY</span>
        <span className="device-info__connection">SDK CONNECTED</span>
      </div>
      <dl className="device-info__grid">
        {fields.map(([label, value]) => (
          <div className="device-info__item" key={label}>
            <dt>{label}</dt>
            <dd title={value}>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function CapabilityList({
  capabilities,
}: {
  capabilities: DeviceCapability[];
}): ReactElement {
  return (
    <section className="capability-list" aria-label="设备能力列表">
      <div className="capability-list__header">
        <span className="eyebrow">CAPABILITY MATRIX</span>
        <span className="capability-list__count">{capabilities.length} 项</span>
      </div>
      {capabilities.length === 0 ? (
        <p className="capability-list__empty">SDK 未返回能力列表</p>
      ) : (
        <ul className="capability-list__items">
          {capabilities.map((capability) => {
            const detail = [capability.status, capability.blockedReason, capability.note]
              .filter((value) => value.length > 0)
              .join(" · ");
            return (
              <li className="capability-list__item" key={capability.name}>
                <span className="capability-list__name" title={capability.name}>
                  {capability.name}
                </span>
                <span className="capability-list__detail" title={detail || undefined}>
                  {detail || "—"}
                </span>
                <span
                  className={`capability-list__state capability-list__state--${capability.state}`}
                >
                  {CAPABILITY_STATE_LABELS[capability.state]}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function ConnectionConsole({
  config,
  connection,
  bridgeLiveness,
  publishAvailable,
  validationError,
  onConfigChange,
  onConnect,
  onDisconnect,
}: {
  config: DeviceConnectionConfig;
  connection?: DeviceConnectionStatus;
  bridgeLiveness: BridgeLiveness;
  publishAvailable: boolean;
  validationError?: string;
  onConfigChange: (config: DeviceConnectionConfig) => void;
  onConnect: () => void;
  onDisconnect: () => void;
}): ReactElement {
  const bridgeOnline = bridgeLiveness === "online";
  const deviceState = validationError != undefined ? "error" : (connection?.state ?? "idle");
  const connecting = deviceState === "connecting";
  const retrying = deviceState === "retrying";
  const disconnecting = deviceState === "disconnecting";
  const connected = deviceState === "connected";
  const cancellable = connecting || retrying;
  const streamWarning =
    connected && connection?.errorCode != undefined && connection.errorCode.length > 0;
  const messageTone =
    validationError != undefined || deviceState === "error" || retrying
      ? "error"
      : streamWarning
        ? "warning"
        : deviceState;
  const busy = disconnecting;
  const inputsLocked = connected || disconnecting || cancellable;
  const connectionMessage =
    connection == undefined ? undefined : formatDeviceConnectionMessage(connection);
  const message =
    bridgeLiveness === "connecting"
      ? "已发现本地 ORBVI STUDIO，等待首个健康心跳"
      : !bridgeOnline
        ? "本地设备服务未连接。请重新打开 ORBVI STUDIO，或在数据源中检查连接。"
        : !publishAvailable
          ? "本地 ORBVI STUDIO 在线，但当前数据源不支持发送控制命令"
          : (validationError ??
            connectionMessage ??
            (isUsbTransport(config.transport)
              ? "输入 USB 序列号后连接 4V Lite"
              : "输入设备 IP 和端口，然后按 Enter 或点击“连接”"));
  const buttonLabel = !bridgeOnline
    ? bridgeLiveness === "connecting"
      ? "服务启动中"
      : "本机服务离线"
    : !publishAvailable
      ? "暂不可连接"
      : disconnecting
        ? "正在断开"
        : cancellable
          ? "取消"
          : connected
            ? "断开"
            : "连接";

  return (
    <form
      aria-label="ORBVI 设备连接"
      className="connection-console"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (connected || cancellable) {
          onDisconnect();
        } else {
          onConnect();
        }
      }}
    >
      <div className="connection-console__header">
        <span
          className={`connection-console__bridge-dot connection-console__bridge-dot--${bridgeLiveness}`}
        />
        <span className="connection-console__bridge-label">本地服务</span>
        <strong>{BRIDGE_LIVENESS_LABELS[bridgeLiveness]}</strong>
        <span className="connection-console__divider" aria-hidden="true" />
        <span
          className={`connection-console__device-state connection-console__device-state--${deviceState}`}
        >
          设备 {DEVICE_STATE_LABELS[deviceState] ?? deviceState}
        </span>
      </div>
      <div className="connection-console__transport">
        <label>
          设备类型
          <select
            aria-label="设备类型"
            disabled={inputsLocked}
            value={config.transport ?? "network"}
            onChange={(event) => {
              onConfigChange({
                ...config,
                transport: event.target.value as DeviceTransport,
              });
            }}
          >
            <option value="network">4V · 网口</option>
            <option value="bulk">4V Lite · USB</option>
          </select>
        </label>
      </div>
      <div className="connection-console__controls">
        {isUsbTransport(config.transport) ? (
          <>
            <label className="connection-console__port">
              USB VID
              <input
                aria-label="USB VID"
                disabled={inputsLocked}
                value={config.usbVendorId ?? DEFAULT_4V_LITE_USB_VID}
                onChange={(event) => {
                  onConfigChange({
                    ...config,
                    usbVendorId: Number(event.target.value),
                    usbSerial: config.usbSerial ?? "",
                  });
                }}
                type="number"
                min={1}
                max={65535}
              />
            </label>
            <label className="connection-console__port">
              USB PID
              <input
                aria-label="USB PID"
                disabled={inputsLocked}
                value={config.usbProductId ?? DEFAULT_4V_LITE_USB_PID}
                onChange={(event) => {
                  onConfigChange({
                    ...config,
                    usbProductId: Number(event.target.value),
                    usbSerial: config.usbSerial ?? "",
                  });
                }}
                type="number"
                min={1}
                max={65535}
              />
            </label>
            <label className="connection-console__host">
              USB 序列号
              <input
                aria-label="USB 序列号"
                disabled={inputsLocked}
                value={config.usbSerial ?? ""}
                onChange={(event) => {
                  onConfigChange({ ...config, usbSerial: event.target.value });
                }}
                placeholder="设备序列号"
              />
            </label>
          </>
        ) : (
          <>
            <label className="connection-console__host">
              <span className="connection-console__label">设备 IP</span>
              <input
                aria-label="ORBVI 设备 IP 或主机名"
                autoCapitalize="none"
                autoComplete="off"
                disabled={inputsLocked}
                enterKeyHint="go"
                onChange={(event) => {
                  onConfigChange({ ...config, deviceHost: event.target.value });
                }}
                placeholder="192.168.101.127"
                spellCheck={false}
                value={config.deviceHost}
              />
            </label>
            <label className="connection-console__port">
              <span className="connection-console__label">端口</span>
              <input
                aria-label="ORBVI 设备控制端口"
                disabled={inputsLocked}
                inputMode="numeric"
                max={65535}
                min={1}
                onChange={(event) => {
                  const parsed = Number.parseInt(event.target.value, 10);
                  onConfigChange({
                    ...config,
                    devicePort: Number.isNaN(parsed) ? 0 : parsed,
                  });
                }}
                type="number"
                value={config.devicePort}
              />
            </label>
          </>
        )}
        <button
          className={
            connected || disconnecting || cancellable ? "connection-console__disconnect" : undefined
          }
          disabled={!bridgeOnline || !publishAvailable || busy}
          type="submit"
        >
          {buttonLabel}
        </button>
      </div>
      <span
        aria-live="polite"
        className={`connection-console__message connection-console__message--${messageTone}`}
        title={message}
      >
        {message}
      </span>
    </form>
  );
}

export function EmptyState({
  topicAvailable,
  connectionConsole,
  connectionState,
}: {
  topicAvailable: boolean;
  connectionConsole: ReactElement;
  connectionState?: DeviceConnectionStatus["state"];
}): ReactElement {
  return (
    <main className="control-deck control-deck--empty">
      {connectionConsole}
      <div className="empty-scope" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
      <p className="eyebrow">ORBVI STUDIO // 实时遥测</p>
      <h1>
        {connectionState === "error"
          ? "设备连接失败"
          : connectionState === "disconnected"
            ? "设备已断开"
            : topicAvailable
              ? "等待首个状态帧"
              : "状态通道未发布"}
      </h1>
      <p className="empty-copy">
        {connectionState === "error"
          ? "自动重试已停止。设备就绪后点击「连接」。"
          : connectionState === "disconnected"
            ? "本地 ORBVI STUDIO 仍在线。需要恢复设备遥测时，请点击“连接”。"
            : topicAvailable
              ? `已订阅 ${STATUS_TOPIC}，收到首帧后 ORBVI STUDIO 将开始显示数据。`
              : `请让 Foxglove 连接 ORBVI STUDIO WebSocket，并发布 ${STATUS_TOPIC}。`}
      </p>
      <code>{STATUS_TOPIC}</code>
    </main>
  );
}

export function DeviceOverviewChrome({
  showImages,
  connectionConsole,
  status,
  lastReceiveTime,
  connected,
  onShowImages,
  showCalibrationActions = false,
  onOpenCameraCalibration,
  onOpenVinsCalibration,
}: {
  showImages: boolean;
  connectionConsole: ReactElement;
  status: Pick<DeviceStatusModel, "deviceModel" | "state" | "sdkVersion">;
  lastReceiveTime?: string;
  connected: boolean;
  onShowImages: () => void;
  showCalibrationActions?: boolean;
  onOpenCameraCalibration?: () => void;
  onOpenVinsCalibration?: () => void;
}): ReactElement | null {
  if (showImages) {
    return null;
  }
  return (
    <>
      {connectionConsole}
      <header className="deck-header">
        <div>
          <p className="eyebrow">ORBVI STUDIO // 实时遥测</p>
          <h1>{status.deviceModel}</h1>
        </div>
        <div className="deck-header__actions">
          <div className="deck-header__meta">
            <StatusMark state={status.state} />
            <span>SDK {status.sdkVersion}</span>
            <span>接收 {lastReceiveTime ?? "—"}</span>
          </div>
          {connected ? (
            <div className="deck-header__buttons" role="group" aria-label="设备监看操作">
              {showCalibrationActions && onOpenCameraCalibration != undefined ? (
                <button className="page-action" onClick={onOpenCameraCalibration} type="button">
                  相机标定
                </button>
              ) : undefined}
              {showCalibrationActions && onOpenVinsCalibration != undefined ? (
                <button className="page-action" onClick={onOpenVinsCalibration} type="button">
                  VINS 标定
                </button>
              ) : undefined}
              <button className="page-action" onClick={onShowImages} type="button">
                查看图像
                <span aria-hidden="true">→</span>
              </button>
            </div>
          ) : undefined}
        </div>
      </header>
    </>
  );
}

export function DeckFooter({ showImages }: { showImages: boolean }): ReactElement | null {
  if (showImages) {
    return null;
  }
  return (
    <footer className="deck-footer">
      <span>控制面板 0.1</span>
      <span>{STATUS_TOPIC}</span>
      <span className="deck-footer__live">实时链路</span>
    </footer>
  );
}

export function OrbviStudioPanel({ context }: { context: PanelExtensionContext }): ReactElement {
  const [panel, setPanel] = useState<PanelState>({
    healthTopicAvailable: false,
    topicAvailable: false,
    images: {},
    telemetry: emptyTelemetry(),
  });
  const [config, setConfig] = useState<DeviceConnectionConfig>(() =>
    normalizeDeviceConnectionConfig(context.initialState),
  );
  const [showValidation, setShowValidation] = useState(false);
  const [dismissedErrorRequestId, setDismissedErrorRequestId] = useState<string | undefined>();
  const [renderDone, setRenderDone] = useState<(() => void) | undefined>();
  const [heartbeatClockMs, setHeartbeatClockMs] = useState(() => Date.now());
  const initialSelection = useMemo(
    () => restoreImagePageSelection(context.initialState),
    [context],
  );
  const [showImages, setShowImages] = useState(initialSelection.showImages);
  const [imageView, setImageView] = useState<ImageView>(initialSelection.imageView);
  const [layoutPreferences, setLayoutPreferences] = useState<ImageLayoutPreferences>(() =>
    restoreImageLayoutPreferences(context.initialState),
  );
  const [studioLayout, setStudioLayout] = useState(() =>
    restoreStudioLayoutState(context.initialState),
  );
  const [calibrationMode, setCalibrationMode] = useState<"none" | "camera" | "vins">("none");
  const [calibrationServiceUrl, setCalibrationServiceUrl] = useState<string>(() => {
    const saved = asRecord(context.initialState).calibrationServiceUrl;
    return typeof saved === "string" && saved.trim().length > 0
      ? normalizeBaseUrl(saved)
      : DEFAULT_CALIBRATION_SERVICE_URL;
  });
  const transport = panel.connection?.transport ?? config.transport;
  const devicePreset = deviceLayoutPreset(panel.status);
  const useDashboard = studioLayout.viewerMode === devicePreset;
  const dashboardPreset = studioLayout.viewerMode === "single" ? "4vl" : studioLayout.viewerMode;
  const dashboardLayoutKey = DEVICE_LAYOUT_KEYS[dashboardPreset];
  const dashboardLayout = studioLayout[dashboardLayoutKey];
  const updateDashboardLayout = (layout: FourVlLayout) => {
    setStudioLayout((previous) => ({
      ...previous,
      [dashboardLayoutKey]: layout,
    }));
  };
  // Split/size changes must not unsubscribe and restart the SDK data streams.
  const activeViewKey = useDashboard
    ? dashboardLayout.tiles.map(({ view }) => view).join(",")
    : imageView;
  const activeViews = useMemo(() => activeViewKey.split(",") as ImageView[], [activeViewKey]);
  const [recordingPath, setRecordingPath] = useState("");
  const [recordingError, setRecordingError] = useState<string | undefined>();
  const [denseCloudResetVersion, setDenseCloudResetVersion] = useState(0);
  const denseSession = useRef(new RegisteredCloudSession());
  const denseActive = useRef(false);
  denseActive.current = showImages && activeViews.includes("densePointCloud");
  const wasConnectedRef = useRef(false);
  const dashboardOpenedRef = useRef(false);
  const publishAvailable = context.advertise != undefined && context.publish != undefined;
  const bridgeLiveness = bridgeLivenessAt({
    receivedAtMs: panel.bridgeHeartbeat?.receivedAtMs,
    nowMs: heartbeatClockMs,
    healthTopicAvailable: panel.healthTopicAvailable,
  });

  useLayoutEffect(() => {
    context.onRender = (renderState, done) => {
      const topics: Immutable<Topic[]> = renderState.topics ?? [];
      const statusMessage = latestMessage(renderState.currentFrame, STATUS_TOPIC);
      const connectionMessage = latestMessage(
        renderState.currentFrame,
        DEVICE_CONNECTION_STATUS_TOPIC,
      );
      const healthMessage = latestMessage(renderState.currentFrame, BRIDGE_HEALTH_TOPIC);
      const recordingMessage = latestMessage(renderState.currentFrame, RECORDING_STATUS_TOPIC);
      const recording =
        recordingMessage == undefined
          ? undefined
          : normalizeRecordingStatus(recordingMessage.message);
      const connection =
        connectionMessage == undefined
          ? undefined
          : normalizeDeviceConnectionStatus(connectionMessage.message);
      const health =
        healthMessage == undefined ? undefined : normalizeBridgeHealth(healthMessage.message);
      const receivedAtMs = Date.now();
      const imageUpdates: Partial<Record<string, ImageFrame>> = {};
      for (const topic of IMAGE_TOPICS) {
        const imageMessage = latestMessage(renderState.currentFrame, topic);
        if (imageMessage != undefined) {
          imageUpdates[topic] = { message: imageMessage.message, receivedAtMs };
        }
      }

      const pointCloudMessage = latestMessage(renderState.currentFrame, LIDAR_POINT_CLOUD_TOPIC);
      const visualPointCloudMessage = latestMessage(
        renderState.currentFrame,
        VISUAL_POINT_CLOUD_TOPIC,
      );
      // Keep every scan in a Foxglove batch, even when React coalesces renders.
      const denseResult = denseSession.current.update(renderState.currentFrame ?? [], {
        active: denseActive.current,
        didSeek: renderState.didSeek,
        receivedAtMs,
        retentionNowMs: performance.now(),
      });
      const imuMessage = latestMessage(renderState.currentFrame, IMU_TOPIC);
      const imuSample =
        imuMessage == undefined ? undefined : parseImu(imuMessage.message, receivedAtMs);
      const poseSamples = VIO_SOURCES.map((source) => {
        const message = latestMessage(renderState.currentFrame, vioTopic(source));
        return {
          source,
          sample: message == undefined ? undefined : parsePose(message.message, receivedAtMs),
        };
      });

      const optimizedSample = poseSamples.find(({ source }) => source === "optimized")?.sample;
      const propagatedSample = poseSamples.find(({ source }) => source === "propagated")?.sample;

      setPanel((previous) => {
        const nextConnection = connection ?? previous.connection;
        const nextBridgeHeartbeat =
          health == undefined
            ? previous.bridgeHeartbeat
            : previous.bridgeHeartbeat?.health.instanceId === health.instanceId &&
                previous.bridgeHeartbeat.health.sequence === health.sequence
              ? previous.bridgeHeartbeat
              : { health, receivedAtMs };
        const disconnected =
          nextConnection?.state === "disconnected" || nextConnection?.state === "error";
        return {
          status: disconnected
            ? undefined
            : statusMessage == undefined
              ? previous.status
              : normalizeDeviceStatus(statusMessage.message),
          connection: nextConnection,
          recording: recording ?? previous.recording,
          bridgeHeartbeat: nextBridgeHeartbeat,
          healthTopicAvailable: topics.some((topic) => topic.name === BRIDGE_HEALTH_TOPIC),
          topicAvailable: topics.some((topic) => topic.name === STATUS_TOPIC),
          lastReceiveTime: disconnected
            ? undefined
            : statusMessage == undefined
              ? previous.lastReceiveTime
              : formatReceiveTime(statusMessage),
          images: disconnected ? {} : { ...previous.images, ...imageUpdates },
          pointCloud: disconnected
            ? undefined
            : pointCloudMessage == undefined
              ? previous.pointCloud
              : { message: pointCloudMessage.message, receivedAtMs },
          visualPointCloud: disconnected
            ? undefined
            : visualPointCloudMessage == undefined
              ? previous.visualPointCloud
              : { message: visualPointCloudMessage.message, receivedAtMs },
          densePointCloud: denseResult.frame,
          denseCloud: denseResult.cloud,
          telemetry: disconnected
            ? emptyTelemetry()
            : {
                imu:
                  imuSample == undefined
                    ? previous.telemetry.imu
                    : appendSample(previous.telemetry.imu, imuSample),
                trajectory: {
                  optimized:
                    optimizedSample == undefined
                      ? previous.telemetry.trajectory.optimized
                      : appendTrajectorySample(
                          previous.telemetry.trajectory.optimized,
                          optimizedSample,
                          500,
                        ),
                  propagated:
                    propagatedSample == undefined
                      ? previous.telemetry.trajectory.propagated
                      : appendTrajectorySample(
                          previous.telemetry.trajectory.propagated,
                          propagatedSample,
                          500,
                        ),
                },
                vio: {
                  optimized:
                    optimizedSample == undefined
                      ? previous.telemetry.vio.optimized
                      : appendSample(previous.telemetry.vio.optimized, optimizedSample),
                  propagated:
                    propagatedSample == undefined
                      ? previous.telemetry.vio.propagated
                      : appendSample(previous.telemetry.vio.propagated, propagatedSample),
                },
              },
        };
      });
      if (connection != undefined) {
        setConfig((previous) => prefillDeviceConnectionConfig(previous, connection));
      }
      setRenderDone(() => done);
    };

    context.watch("topics");
    context.watch("currentFrame");
    context.watch("didSeek");
    context.advertise?.(DEVICE_CONNECTION_COMMAND_TOPIC, DEVICE_CONNECTION_COMMAND_SCHEMA);
    context.advertise?.(RECORDING_COMMAND_TOPIC, RECORDING_COMMAND_SCHEMA);
    context.setDefaultPanelTitle("ORBVI STUDIO");

    return () => {
      context.unadvertise?.(DEVICE_CONNECTION_COMMAND_TOPIC);
      context.unadvertise?.(RECORDING_COMMAND_TOPIC);
      context.unsubscribeAll();
    };
  }, [context]);

  useEffect(() => {
    renderDone?.();
  }, [renderDone]);

  useEffect(() => {
    const calibrationTopics =
      calibrationMode !== "none" ? RAW_CAMERAS.map(({ topic }) => topic) : [];
    const viewerTopics =
      calibrationMode === "none" && showImages
        ? activeViews.flatMap((view) => imageTopicsForView(view, transport))
        : [];
    const dynamicTopics = [...new Set([...calibrationTopics, ...viewerTopics])].map((topic) => ({
      topic,
    }));
    context.subscribe([
      { topic: STATUS_TOPIC },
      { topic: DEVICE_CONNECTION_STATUS_TOPIC },
      { topic: BRIDGE_HEALTH_TOPIC },
      { topic: RECORDING_STATUS_TOPIC },
      ...dynamicTopics,
    ]);
  }, [context, showImages, activeViews, transport, calibrationMode]);

  useEffect(() => {
    if (!showImages || !activeViews.includes("densePointCloud")) {
      denseSession.current.clear();
    }
    setPanel((previous) => {
      const clearLidar = !showImages || !activeViews.includes("lidarPointCloud");
      const clearVisual = !showImages || !activeViews.includes("visualPointCloud");
      const clearDense = !showImages || !activeViews.includes("densePointCloud");
      if (
        (!clearLidar || previous.pointCloud == undefined) &&
        (!clearVisual || previous.visualPointCloud == undefined) &&
        (!clearDense || previous.densePointCloud == undefined)
      ) {
        return previous;
      }
      return {
        ...previous,
        pointCloud: clearLidar ? undefined : previous.pointCloud,
        visualPointCloud: clearVisual ? undefined : previous.visualPointCloud,
        densePointCloud: clearDense ? undefined : previous.densePointCloud,
        denseCloud: clearDense ? undefined : previous.denseCloud,
      };
    });
  }, [showImages, activeViews]);

  useEffect(() => {
    context.saveState({
      ...persistedPanelState(config, { showImages, imageView }, layoutPreferences),
      ...studioLayout,
      calibrationServiceUrl,
    });
  }, [config, context, showImages, imageView, layoutPreferences, studioLayout, calibrationServiceUrl]);

  useEffect(() => {
    if (panel.connection?.state !== "connected") {
      dashboardOpenedRef.current = false;
      return;
    }
    if (
      devicePreset == undefined ||
      (studioLayout.layoutInitialized && studioLayout.viewerMode === "single")
    ) {
      return;
    }
    // Keep a separate saved arrangement per device family, including when switching devices.
    if (!studioLayout.layoutInitialized || studioLayout.viewerMode !== devicePreset) {
      setStudioLayout((previous) => ({
        ...previous,
        layoutInitialized: true,
        viewerMode: devicePreset,
      }));
    }
    if (!dashboardOpenedRef.current) {
      dashboardOpenedRef.current = true;
      setShowImages(true);
    }
  }, [
    panel.connection?.state,
    devicePreset,
    studioLayout.layoutInitialized,
    studioLayout.viewerMode,
  ]);

  useEffect(() => {
    const timer = globalThis.setInterval(() => {
      setHeartbeatClockMs(Date.now());
      if (denseActive.current) {
        const result = denseSession.current.expire(performance.now());
        setPanel((previous) =>
          previous.denseCloud === result.cloud
            ? previous
            : {
                ...previous,
                denseCloud: result.cloud,
                densePointCloud: result.frame,
              },
        );
      }
    }, 1_000);
    return () => {
      globalThis.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (panel.connection?.state === "connected") {
      wasConnectedRef.current = true;
    } else if (
      shouldCloseImagePage(panel.connection?.state, {
        wasConnected: wasConnectedRef.current,
      })
    ) {
      // An initial offline status must not erase the saved layout selection.
      setShowImages(false);
      setCalibrationMode("none");
    }
  }, [panel.connection?.state]);

  const connect = () => {
    const error = validateDeviceConnectionConfig(config);
    setShowValidation(error != undefined);
    if (
      error != undefined ||
      bridgeLiveness !== "online" ||
      context.publish == undefined ||
      context.advertise == undefined
    ) {
      return;
    }
    const normalized = normalizeDeviceConnectionConfig(config);
    const requestId = globalThis.crypto.randomUUID();
    setConfig(normalized);
    setPanel((previous) => ({
      ...previous,
      connection: {
        requestId,
        host: isUsbTransport(normalized.transport) ? "" : normalized.deviceHost,
        port: isUsbTransport(normalized.transport) ? 0 : normalized.devicePort,
        transport: normalized.transport,
        usbSerial: normalized.usbSerial,
        state: "connecting",
        message: "",
      },
    }));
    context.publish(
      DEVICE_CONNECTION_COMMAND_TOPIC,
      buildDeviceConnectionCommand(normalized, requestId, "connect"),
    );
  };

  const disconnect = () => {
    if (
      bridgeLiveness !== "online" ||
      context.publish == undefined ||
      context.advertise == undefined
    ) {
      return;
    }
    const normalized = normalizeDeviceConnectionConfig(config);
    const requestId = globalThis.crypto.randomUUID();
    setShowValidation(false);
    setPanel((previous) => ({
      ...previous,
      connection: {
        requestId,
        host: isUsbTransport(normalized.transport) ? "" : normalized.deviceHost,
        port: isUsbTransport(normalized.transport) ? 0 : normalized.devicePort,
        transport: normalized.transport,
        usbSerial: normalized.usbSerial,
        state: "disconnecting",
        message: "正在断开设备",
      },
    }));
    context.publish(
      DEVICE_CONNECTION_COMMAND_TOPIC,
      buildDeviceConnectionCommand(normalized, requestId, "disconnect"),
    );
  };

  const restoreDefaultLayout = () => {
    if (devicePreset == undefined) {
      return;
    }
    const key = DEVICE_LAYOUT_KEYS[devicePreset];
    setStudioLayout((previous) => ({
      ...previous,
      layoutInitialized: true,
      viewerMode: devicePreset,
      [key]: defaultDeviceLayout(devicePreset),
    }));
    setShowImages(true);
  };

  const connectionConsole = (
    <ConnectionConsole
      config={config}
      connection={
        panel.connection?.state === "error" &&
        panel.connection.requestId === dismissedErrorRequestId
          ? undefined
          : panel.connection
      }
      bridgeLiveness={bridgeLiveness}
      onConfigChange={(next) => {
        const transportChanged = next.transport !== config.transport;
        const endpointChanged =
          transportChanged ||
          next.deviceHost !== config.deviceHost ||
          next.usbSerial !== config.usbSerial ||
          next.usbVendorId !== config.usbVendorId ||
          next.usbProductId !== config.usbProductId;
        setShowValidation(false);
        if (endpointChanged && panel.connection?.state === "error") {
          setDismissedErrorRequestId(panel.connection.requestId);
        }
        setConfig(transportChanged ? prefillDeviceConnectionConfig(next, panel.connection) : next);
      }}
      onConnect={connect}
      onDisconnect={disconnect}
      publishAvailable={publishAvailable}
      validationError={showValidation ? validateDeviceConnectionConfig(config) : undefined}
    />
  );

  const connected = panel.connection?.state === "connected";
  if (panel.status == undefined) {
    return (
      <EmptyState
        connectionConsole={connectionConsole}
        connectionState={panel.connection?.state}
        topicAvailable={panel.topicAvailable}
      />
    );
  }

  const status = panel.status;
  const imageControlsProps = {
    connected,
    transport,
    recording: panel.recording,
    recordingPath,
    recordingError,
    onBack: () => {
      setShowImages(false);
    },
    onRestoreDefault: devicePreset != undefined ? restoreDefaultLayout : undefined,
    onClearDenseCloud: activeViews.includes("densePointCloud")
      ? () => {
          const cleared = denseSession.current.clear();
          setPanel((previous) => ({
            ...previous,
            densePointCloud: cleared.frame,
            denseCloud: cleared.cloud,
          }));
          setDenseCloudResetVersion((previous) => previous + 1);
        }
      : undefined,
    onRecordingPathChange: (path: string) => {
      setRecordingPath(path);
      setRecordingError(undefined);
    },
    onRecordingToggle: () => {
      if (!publishAvailable) {
        return;
      }
      if (
        panel.recording?.active !== true &&
        (!recordingPath.startsWith("/") || !recordingPath.endsWith(".mcap"))
      ) {
        setRecordingError("请输入本地绝对路径，文件名须以 .mcap 结尾");
        return;
      }
      setRecordingError(undefined);
      context.publish?.(RECORDING_COMMAND_TOPIC, {
        action: panel.recording?.active === true ? "stop" : "start",
        request_id: globalThis.crypto.randomUUID(),
        path: recordingPath,
      });
    },
  };
  const selectImageView = (nextView: ImageView) => {
    setImageView(nextView);
    setStudioLayout((previous) => ({
      ...previous,
      layoutInitialized: true,
      viewerMode: "single",
    }));
  };

  const renderImageView = (
    view: ImageView,
    preferences: ImageLayoutPreferences,
    onPreferencesChange: (next: ImageLayoutPreferences) => void,
    onViewChange: (next: ImageView) => void,
  ) => (
    <ImagePage
      showSettings={!useDashboard}
      {...imageControlsProps}
      images={panel.images}
      pointCloud={panel.pointCloud}
      visualPointCloud={panel.visualPointCloud}
      densePointCloud={panel.densePointCloud}
      denseCloud={panel.denseCloud}
      denseCloudResetVersion={denseCloudResetVersion}
      rectifiedStreamRateHz={
        status.streams?.find((stream) => stream.streamId === "rectified_fisheye")?.observedRateHz
      }
      telemetry={panel.telemetry}
      capabilities={status.capabilities}
      lite={devicePreset === "lite"}
      view={view}
      initialLayoutPreferences={preferences}
      onLayoutPreferencesChange={onPreferencesChange}
      onViewChange={onViewChange}
      nowMs={heartbeatClockMs}
    />
  );

  const fourVlConnected = connected && isFourVlDevice(status);
  const activeDeviceHost =
    panel.connection?.host != undefined && panel.connection.host.length > 0
      ? panel.connection.host
      : config.deviceHost;
  const activeDevicePort =
    panel.connection?.port != undefined && panel.connection.port > 0
      ? panel.connection.port
      : config.devicePort > 0
        ? config.devicePort
        : 18088;
  const inCalibration = fourVlConnected && calibrationMode !== "none";

  return (
    <main
      className={
        showImages || inCalibration ? "control-deck control-deck--images" : "control-deck"
      }
    >
      <DeviceOverviewChrome
        showImages={showImages || inCalibration}
        connectionConsole={connectionConsole}
        status={status}
        lastReceiveTime={panel.lastReceiveTime}
        connected={connected}
        showCalibrationActions={fourVlConnected}
        onOpenCameraCalibration={() => {
          setCalibrationMode("camera");
        }}
        onOpenVinsCalibration={() => {
          setCalibrationMode("vins");
        }}
        onShowImages={() => {
          setCalibrationMode("none");
          setShowImages(true);
          setStudioLayout((previous) => ({
            ...previous,
            layoutInitialized: true,
          }));
        }}
      />

      {inCalibration && calibrationMode === "camera" ? (
        <CameraCalibrationView
          sn={status.serialNumber}
          deviceHost={activeDeviceHost}
          devicePort={activeDevicePort}
          rawImages={panel.images}
          serviceUrl={calibrationServiceUrl}
          onServiceUrlChange={(url) => {
            setCalibrationServiceUrl(normalizeBaseUrl(url));
          }}
          onBack={() => {
            setCalibrationMode("none");
          }}
          onOpenVins={() => {
            setCalibrationMode("vins");
          }}
        />
      ) : inCalibration && calibrationMode === "vins" ? (
        <VinsCalibrationView
          sn={status.serialNumber}
          deviceHost={activeDeviceHost}
          devicePort={activeDevicePort}
          rawImages={panel.images}
          serviceUrl={calibrationServiceUrl}
          onServiceUrlChange={(url) => {
            setCalibrationServiceUrl(normalizeBaseUrl(url));
          }}
          onBack={() => {
            setCalibrationMode("none");
          }}
          onOpenCameraCalibration={() => {
            setCalibrationMode("camera");
          }}
        />
      ) : showImages ? (
        useDashboard ? (
          <FourVlDashboard
            layout={dashboardLayout}
            preset={dashboardPreset}
            onOpenCameraCalibration={
              fourVlConnected
                ? () => {
                    setCalibrationMode("camera");
                  }
                : undefined
            }
            onOpenVinsCalibration={
              fourVlConnected
                ? () => {
                    setCalibrationMode("vins");
                  }
                : undefined
            }
            controls={
              <ImageControls
                {...imageControlsProps}
                view="default"
                onViewChange={selectImageView}
                defaultLayoutModified={
                  JSON.stringify(dashboardLayout) !==
                  JSON.stringify(defaultDeviceLayout(dashboardPreset))
                }
              />
            }
            onBack={() => {
              setShowImages(false);
            }}
            onChange={updateDashboardLayout}
            renderTile={(tile, index) => {
              const updateTile = (next: Partial<typeof tile>) => {
                setStudioLayout((previous) => ({
                  ...previous,
                  [dashboardLayoutKey]: {
                    ...previous[dashboardLayoutKey],
                    tiles: previous[dashboardLayoutKey].tiles.map((current, slot) =>
                      slot === index ? { ...current, ...next } : current,
                    ),
                  },
                }));
              };
              return renderImageView(
                tile.view,
                tile.preferences,
                (preferences) => {
                  updateTile({ preferences });
                },
                (view) => {
                  updateTile({ view });
                },
              );
            }}
          />
        ) : (
          renderImageView(imageView, layoutPreferences, setLayoutPreferences, selectImageView)
        )
      ) : (
        <>
          {connected ? (
            <>
              <DeviceInfoCard status={status} />
              <CapabilityList capabilities={status.capabilities} />
            </>
          ) : undefined}

          <section className="summary-grid" aria-label="时间同步">
            <article
              className={`datum-card datum-card--time ${status.time.synced ? "is-synced" : "is-unlocked"}`}
            >
              <span className="datum-card__index">时间同步</span>
              <span className="datum-card__label">时间域</span>
              <strong>{status.time.synced ? "已同步" : "未同步"}</strong>
              <span>{status.time.source}</span>
            </article>
          </section>
        </>
      )}

      <DeckFooter showImages={showImages || inCalibration} />
    </main>
  );
}

export function initOrbviStudioPanel(context: PanelExtensionContext): () => void {
  const previousOverflow = context.panelElement.style.overflow;
  const previousHeight = context.panelElement.style.height;
  context.panelElement.classList.add("orbvi-panel-host");
  context.panelElement.style.overflow = "hidden";
  context.panelElement.style.height = "100%";

  const root = createRoot(context.panelElement);
  root.render(<OrbviStudioPanel context={context} />);

  return () => {
    root.unmount();
    context.panelElement.classList.remove("orbvi-panel-host");
    context.panelElement.style.overflow = previousOverflow;
    context.panelElement.style.height = previousHeight;
  };
}
