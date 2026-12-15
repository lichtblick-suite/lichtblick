// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

export const DEFAULT_CALIBRATION_SERVICE_URL = "http://127.0.0.1:8858";

export type CameraRole = "front" | "right" | "rear" | "left";

export const CALIBRATION_CAMERA_ROLES: readonly {
  role: CameraRole;
  index: number;
  label: string;
  shortLabel: string;
  rawTopic: string;
}[] = [
  {
    role: "front",
    index: 0,
    label: "前向相机 (cam0)",
    shortLabel: "前向",
    rawTopic: "/orbvi/raw/front/image/compressed",
  },
  {
    role: "right",
    index: 1,
    label: "右向相机 (cam1)",
    shortLabel: "右向",
    rawTopic: "/orbvi/raw/right/image/compressed",
  },
  {
    role: "rear",
    index: 2,
    label: "后向相机 (cam2)",
    shortLabel: "后向",
    rawTopic: "/orbvi/raw/rear/image/compressed",
  },
  {
    role: "left",
    index: 3,
    label: "左向相机 (cam3)",
    shortLabel: "左向",
    rawTopic: "/orbvi/raw/left/image/compressed",
  },
];

export const VINS_DIRECTION_PAIRS: readonly {
  pairId: number;
  label: string;
  leftRole: CameraRole;
  rightRole: CameraRole;
  bagName: string;
}[] = [
  { pairId: 0, label: "前—右", leftRole: "front", rightRole: "right", bagName: "0.bag" },
  { pairId: 1, label: "右—后", leftRole: "right", rightRole: "rear", bagName: "1.bag" },
  { pairId: 2, label: "后—左", leftRole: "rear", rightRole: "left", bagName: "2.bag" },
  { pairId: 3, label: "左—前", leftRole: "left", rightRole: "front", bagName: "3.bag" },
];

export type CalibrationToolStatus = {
  available: boolean;
  revision?: string;
  helper?: string;
  error?: string;
};

export type DockerImageSummary = {
  id: string;
  tags: string[];
  architecture: string;
  size_bytes: number;
};

export type SolverBackendStatus = {
  role: "fast" | "kalibr";
  backend: "native" | "docker";
  ready: boolean;
  revision?: string;
  image?: DockerImageSummary | null;
  arch_mismatch: boolean;
  warning?: string | null;
  error?: string | null;
};

export type DockerDaemonStatus = {
  installed: boolean;
  executable: string;
  daemon_running: boolean;
  server_version: string;
  architecture: string;
  memory_gb?: number | null;
  memory_sufficient?: boolean | null;
  recommended_memory_gb: number;
  mount_ready: boolean;
  mount_error?: string | null;
  error?: string | null;
};

export type OfflineImageImportJob = {
  id: string;
  status: "running" | "succeeded" | "failed";
  target: "auto" | "fast" | "kalibr";
  archive_path: string;
  archive_name: string;
  archive_bytes: number;
  started_unix_ms: number;
  elapsed_ms: number;
  loaded_images: Array<{
    ref: string;
    id: string;
    tags: string[];
    architecture: string;
    size_bytes: number;
    assigned_roles: string[];
  }>;
  bound_roles: string[];
  log: string;
  error?: string | null;
};

export type SolverRuntimeStatus = {
  host_os: string;
  host_arch: string;
  policy: "linux_native_first" | "local_docker";
  policy_label: string;
  offline_import_only: boolean;
  supported_archive_extensions: string[];
  docker_needed: boolean;
  docker: DockerDaemonStatus;
  solvers: Partial<Record<"fast" | "kalibr", SolverBackendStatus>>;
  active_import?: OfflineImageImportJob | null;
};

export type CalibrationProfile = {
  version: string;
  a: {
    columns: number;
    rows: number;
    square_mm: number;
    max_skew_ns: number;
    clock: "sensor" | "monotonic" | "realtime";
    max_images: number;
  };
  b: {
    duration_sec: number;
    max_skew_ns: number;
    board: {
      marker_size: number;
      marker_half_width: number;
      marker_half_height: number;
      center_width: number;
      center_height: number;
      marker_ids: number[];
    };
    lidar: {
      circle_radius: number;
      annulus_half_width: number;
      board_width: number;
      board_height: number;
    };
    min_detected_markers: number;
    max_board_reproj_rms_px: number;
    camera_angles: number;
    required_positions: number;
  };
  limitations?: string[];
};

export type CalibrationServiceConfig = {
  config_path: string;
  data_root: string;
  tools_file: string;
  profile_file: string;
  b_config_file: string;
  vins_board_dir: string;
  vins_ssh_user: string;
  vins_ssh_port: number;
  tools_inline?: Record<string, unknown>;
};

export type CalibrationServiceStatus = {
  service: string;
  version: string;
  host_platform: string;
  worker_ready: boolean;
  data_root: string;
  config_path: string;
  profile: CalibrationProfile;
  runtime?: SolverRuntimeStatus;
  tools: Record<string, CalibrationToolStatus>;
  config: CalibrationServiceConfig;
};

export type CalibrationMetric = {
  name: string;
  value: number | number[];
  unit?: string;
  threshold?: number;
  comparison?: string;
  passed?: boolean | number;
  value_valid?: boolean | number;
  kind?: string;
  rule?: string;
};

export type CalibrationJobProgress = {
  phase?: string;
  frames?: number;
  images?: number;
  imu?: number;
  bytes?: number;
  ready?: boolean;
  phase_elapsed_ms?: number;
  vins_pair_id?: number;
  vins_stage?: "camera" | "imucam";
  groups?: number;
  pair_id?: number;
  error?: string;
};

export type BPositionTarget = {
  camera_index: number;
  angle_index: number;
};

export type InstallationProgressEntry = {
  operation_id?: string;
  state?: string;
  message?: string;
};

export type InstallationArchive = {
  id: string;
  created: string;
  state: "prepared" | "starting" | "readback_verified" | "not_confirmed" | "manual_confirmed" | "superseded";
  sn: string;
  host: string;
  port: number;
  a_job_id: string;
  b_job_id: string;
  bundle_hash: string;
  package_sha256: string;
  board_files_zip?: string;
  detail?: {
    readback_verified?: boolean;
    error?: string;
    completed?: string;
    operation_id?: string;
  };
  progress?: InstallationProgressEntry[];
};

export type VinsBoardWriteReceipt = {
  schema_version: string;
  job_id: string;
  sn: string;
  host: string;
  ssh_user: string;
  ssh_port: number;
  board_dir: string;
  backup_dir?: string;
  readback_verified: boolean;
  written_at: string;
  files: { name: string; sha256: string; bytes: number }[];
};

export type CalibrationJobResult = {
  solver_status?: string;
  quality_status?: string;
  quality_scope?: string;
  capture_complete?: boolean;
  extraction_complete?: boolean;
  export_complete?: boolean;
  failure_reason?: string;
  metrics?: CalibrationMetric[];
  camera_indices?: number[];
  report?: Record<string, unknown>;
  visualization?: {
    views?: Array<{
      camera_index?: number;
      status?: string;
      reason?: string;
      suggestion?: string;
      detected_markers?: number;
      reproj_rms_px?: number;
      image?: string;
    }>;
  };
};

type VinsGrade = "excellent" | "pass" | "fail" | "unknown";

export type VinsQuality = {
  failed_count: number;
  blocked: boolean;
  items: {
    key: string;
    label: string;
    unit: string;
    excellent: number;
    limit: number;
    grade: VinsGrade;
    samples: { source: string; value: number; grade: VinsGrade }[];
  }[];
};

export type CalibrationJob = {
  id: string;
  kind:
    | "capture_a"
    | "solve_a"
    | "capture_b"
    | "extract_b"
    | "solve_b"
    | "capture_vins"
    | "export_vins"
    | "solve_vins";
  sn: string;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled" | "interrupted";
  created: string;
  updated: string;
  error?: string | null;
  result?: CalibrationJobResult | null;
  parameters?: Record<string, unknown>;
  progress?: CalibrationJobProgress;
  frozen?: boolean;
  b_target?: BPositionTarget | null;
  capture_job_id?: string | null;
  a_job_id?: string | null;
  pair_id?: number | null;
  installations?: InstallationArchive[];
  board_write?: VinsBoardWriteReceipt | null;
  vins_quality?: VinsQuality;
};

export type FrozenARecord = {
  sn: string;
  job_id: string;
  camera_sha256: string;
  created: string;
};

export type VinsDirectionState = {
  pair_id: number;
  label: string;
  roles: [CameraRole, CameraRole];
  latest_capture?: CalibrationJob | null;
  latest_export?: CalibrationJob | null;
};

export type CalibrationDeviceState = {
  sn: string;
  worker_ready: boolean;
  profile: CalibrationProfile;
  runtime?: SolverRuntimeStatus;
  tools: Record<string, CalibrationToolStatus>;
  frozen_a?: FrozenARecord | null;
  active_capture?: CalibrationJob | null;
  active_offline?: CalibrationJob | null;
  camera_a: {
    latest_capture?: CalibrationJob | null;
    latest_solve?: CalibrationJob | null;
  };
  camera_b: {
    positions: Record<string, CalibrationJob>;
    completed_count: number;
    required_count: number;
    latest_solve?: CalibrationJob | null;
  };
  vins: {
    frozen_a?: FrozenARecord | null;
    directions: Record<string, VinsDirectionState>;
    exported_count: number;
    latest_solve?: CalibrationJob | null;
  };
  jobs: CalibrationJob[];
};

export type PreviewFrameMeta = {
  file: string;
  url: string;
  state: "live" | "stale" | "last_frame" | "recording_file";
  age_ms?: number;
  timestamp_ns?: string;
  width?: number;
  height?: number;
  role?: CameraRole;
};

export type GuidanceLatestView = {
  file?: string;
  url?: string;
  status: string;
  corners?: [number, number][];
  width?: number;
  height?: number;
  columns?: number;
  rows?: number;
  decision?: string;
  recording?: boolean;
  found?: [number, number];
};

export type JobLiveSnapshot = {
  job_id: string;
  kind: CalibrationJob["kind"];
  status: CalibrationJob["status"];
  preview: {
    phase: string;
    error?: string | null;
    generation?: number;
    frames: Partial<Record<CameraRole, PreviewFrameMeta>>;
    lidar?: {
      enabled: boolean;
      messages: number;
      points: number;
      state: string;
      error?: string | null;
    };
  };
  guidance?: {
    latest: Partial<Record<CameraRole, GuidanceLatestView>>;
  };
  vins_preview?: {
    pair_id: number;
    error?: string | null;
    ready_for_record: boolean;
    frames: Partial<Record<"left" | "right", PreviewFrameMeta>>;
  };
};

export type GuidanceCameraStats = {
  name: string;
  adopted: number;
  confirmed: number;
  unconfirmed: number;
  rejected: Record<string, number>;
  cells: number[][];
  zones: number[];
  scale: number[];
  tilt: { flat: number; vertical: number; horizontal: number; both: number };
};

export type GuidancePairStats = {
  name: string;
  roles: [CameraRole, CameraRole];
  count: number;
  confirmed: number;
  both_detected: number;
  target: number;
};

export type GuidanceHint = {
  kind: string;
  target: string;
  priority: number;
  text: string;
};

export type GuidanceSnapshot = {
  records: number;
  recording_records: number;
  archive_checked: boolean;
  collection_status: string;
  cameras: Record<CameraRole, GuidanceCameraStats>;
  pairs: Record<string, GuidancePairStats>;
  latest: Partial<Record<CameraRole, GuidanceLatestView>>;
  hints: GuidanceHint[];
};

export type VinsTimingConfig = {
  timingConfirmed: boolean;
  clock: "sensor" | "monotonic" | "realtime";
  cameraTimestampSemantics: "exposure_midpoint" | "exposure_start" | "exposure_end";
  fixedExposureConfirmed: boolean;
  exposureNsByRole: Partial<Record<CameraRole, number>>;
};

export class CalibrationApiError extends Error {
  public readonly status: number;

  public constructor(message: string, status: number) {
    super(message);
    this.name = "CalibrationApiError";
    this.status = status;
  }
}

export function normalizeBaseUrl(raw?: string): string {
  const trimmed = (raw ?? DEFAULT_CALIBRATION_SERVICE_URL).trim().replace(/\/+$/, "");
  return trimmed.length > 0 ? trimmed : DEFAULT_CALIBRATION_SERVICE_URL;
}

export class CalibrationClient {
  public readonly baseUrl: string;

  public constructor(baseUrl: string = DEFAULT_CALIBRATION_SERVICE_URL) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
  }

  public assetUrl(path: string): string {
    if (path.startsWith("http://") || path.startsWith("https://")) {
      return path;
    }
    return `${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
  }

  private async requestJson<T>(
    path: string,
    options?: { method?: "GET" | "POST"; body?: Record<string, unknown> },
  ): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method: options?.method ?? "GET",
        headers:
          options?.body != undefined ? { "Content-Type": "application/json" } : undefined,
        body: options?.body != undefined ? JSON.stringify(options.body) : undefined,
      });
    } catch {
      throw new CalibrationApiError(
        `无法连接本地标定服务 (${this.baseUrl})，请确认标定服务已启动`,
        0,
      );
    }
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text.length > 0 ? JSON.parse(text) : {};
    } catch {
      throw new CalibrationApiError(
        `标定服务返回异常格式 (HTTP ${response.status})`,
        response.status,
      );
    }
    if (!response.ok) {
      const errorMessage =
        typeof parsed === "object" &&
        parsed != undefined &&
        "error" in parsed &&
        typeof parsed.error === "string"
          ? parsed.error
          : `请求失败 (HTTP ${response.status})`;
      throw new CalibrationApiError(errorMessage, response.status);
    }
    return parsed as T;
  }

  public async getStatus(): Promise<CalibrationServiceStatus> {
    return await this.requestJson<CalibrationServiceStatus>("/api/calibration/status");
  }

  public async checkRuntime(): Promise<SolverRuntimeStatus> {
    return await this.requestJson<SolverRuntimeStatus>("/api/calibration/runtime/check");
  }

  public async startDocker(): Promise<{ started: boolean; app?: string; message: string }> {
    return await this.requestJson<{ started: boolean; app?: string; message: string }>(
      "/api/calibration/runtime/start-docker",
      { method: "POST", body: {} },
    );
  }

  public async importOfflineImage(params: {
    archivePath: string;
    target?: "auto" | "fast" | "kalibr";
  }): Promise<OfflineImageImportJob> {
    return await this.requestJson<OfflineImageImportJob>("/api/calibration/runtime/import-image", {
      method: "POST",
      body: {
        archive_path: params.archivePath,
        target: params.target ?? "auto",
      },
    });
  }

  public async getImportJob(importId: string): Promise<OfflineImageImportJob> {
    return await this.requestJson<OfflineImageImportJob>(
      `/api/calibration/runtime/import-jobs/${encodeURIComponent(importId)}`,
    );
  }

  public async updateConfig(patch: Record<string, unknown>): Promise<CalibrationServiceConfig> {
    return await this.requestJson<CalibrationServiceConfig>("/api/calibration/config", {
      method: "POST",
      body: patch,
    });
  }

  public async getDeviceState(sn: string): Promise<CalibrationDeviceState> {
    return await this.requestJson<CalibrationDeviceState>(
      `/api/calibration/state?sn=${encodeURIComponent(sn)}`,
    );
  }

  public async startCaptureA(params: {
    sn: string;
    host: string;
    port: number;
    boardConfirmed: boolean;
    supplementOf?: string;
  }): Promise<CalibrationJob> {
    return await this.requestJson<CalibrationJob>("/api/calibration/a/capture", {
      method: "POST",
      body: {
        sn: params.sn,
        host: params.host,
        port: params.port,
        board_confirmed: params.boardConfirmed,
        ...(params.supplementOf != undefined ? { supplement_of: params.supplementOf } : {}),
      },
    });
  }

  public async startSolveA(params: {
    sn: string;
    captureJobId: string;
    clock?: "sensor" | "monotonic" | "realtime";
  }): Promise<CalibrationJob> {
    return await this.requestJson<CalibrationJob>("/api/calibration/a/solve", {
      method: "POST",
      body: {
        sn: params.sn,
        capture_job_id: params.captureJobId,
        ...(params.clock != undefined ? { clock: params.clock } : {}),
      },
    });
  }

  public async confirmA(jobId: string): Promise<{ frozen_a: FrozenARecord }> {
    return await this.requestJson<{ frozen_a: FrozenARecord }>("/api/calibration/a/confirm", {
      method: "POST",
      body: { job_id: jobId },
    });
  }

  public async startCaptureB(params: {
    sn: string;
    host: string;
    port: number;
    cameraIndex: number;
    angleIndex: number;
    boardConfirmed: boolean;
    staticPositionConfirmed: boolean;
  }): Promise<CalibrationJob> {
    return await this.requestJson<CalibrationJob>("/api/calibration/b/capture", {
      method: "POST",
      body: {
        sn: params.sn,
        host: params.host,
        port: params.port,
        camera_index: params.cameraIndex,
        angle_index: params.angleIndex,
        board_confirmed: params.boardConfirmed,
        static_position_confirmed: params.staticPositionConfirmed,
      },
    });
  }

  public async startExtractB(params: {
    sn: string;
    captureJobId: string;
    aJobId?: string;
    cameraIndex: number;
    angleIndex: number;
    boardConfirmed: boolean;
    staticPositionConfirmed: boolean;
  }): Promise<CalibrationJob> {
    return await this.requestJson<CalibrationJob>("/api/calibration/b/extract", {
      method: "POST",
      body: {
        sn: params.sn,
        capture_job_id: params.captureJobId,
        ...(params.aJobId != undefined ? { a_job_id: params.aJobId } : {}),
        camera_index: params.cameraIndex,
        angle_index: params.angleIndex,
        board_confirmed: params.boardConfirmed,
        static_position_confirmed: params.staticPositionConfirmed,
      },
    });
  }

  public async startSolveB(params: {
    sn: string;
    aJobId?: string;
    sceneJobIds: string[];
  }): Promise<CalibrationJob> {
    return await this.requestJson<CalibrationJob>("/api/calibration/b/solve", {
      method: "POST",
      body: {
        sn: params.sn,
        ...(params.aJobId != undefined ? { a_job_id: params.aJobId } : {}),
        scene_job_ids: params.sceneJobIds,
      },
    });
  }

  public async prepareBInstallation(params: {
    bJobId: string;
    host: string;
    port: number;
  }): Promise<InstallationArchive> {
    return await this.requestJson<InstallationArchive>("/api/calibration/b/prepare-install", {
      method: "POST",
      body: {
        b_job_id: params.bJobId,
        host: params.host,
        port: params.port,
      },
    });
  }

  public async launchBInstallation(params: {
    installationId: string;
    confirmed: boolean;
  }): Promise<InstallationArchive> {
    return await this.requestJson<InstallationArchive>(
      `/api/calibration/installations/${encodeURIComponent(params.installationId)}/install`,
      {
        method: "POST",
        body: { installation_confirmed: params.confirmed },
      },
    );
  }

  public async getInstallationStatus(installationId: string): Promise<InstallationArchive> {
    return await this.requestJson<InstallationArchive>(
      `/api/calibration/installations/${encodeURIComponent(installationId)}`,
    );
  }

  public async startCaptureVins(params: {
    sn: string;
    host: string;
    port: number;
    pairId: number;
    aJobId?: string;
    boardConfirmed: boolean;
    timing: VinsTimingConfig;
    durationSec?: number;
  }): Promise<CalibrationJob> {
    return await this.requestJson<CalibrationJob>("/api/calibration/vins/capture", {
      method: "POST",
      body: {
        sn: params.sn,
        host: params.host,
        port: params.port,
        pair_id: params.pairId,
        ...(params.aJobId != undefined ? { a_job_id: params.aJobId } : {}),
        board_confirmed: params.boardConfirmed,
        timing_confirmed: params.timing.timingConfirmed,
        clock: params.timing.clock,
        camera_timestamp_semantics: params.timing.cameraTimestampSemantics,
        fixed_exposure_confirmed: params.timing.fixedExposureConfirmed,
        exposure_ns_by_role: params.timing.exposureNsByRole,
        duration_sec: params.durationSec ?? 600,
      },
    });
  }

  public async startExportVins(params: {
    sn: string;
    captureJobId: string;
  }): Promise<CalibrationJob> {
    return await this.requestJson<CalibrationJob>("/api/calibration/vins/export", {
      method: "POST",
      body: {
        sn: params.sn,
        capture_job_id: params.captureJobId,
      },
    });
  }

  public async startSolveVins(params: {
    sn: string;
    exportJobIds: string[];
  }): Promise<CalibrationJob> {
    return await this.requestJson<CalibrationJob>("/api/calibration/vins/solve", {
      method: "POST",
      body: {
        sn: params.sn,
        export_job_ids: params.exportJobIds,
      },
    });
  }

  public async writeVinsToBoard(params: {
    jobId: string;
    host: string;
    sshUser: string;
    sshPort: number;
    boardDir: string;
    identityFile?: string;
  }): Promise<VinsBoardWriteReceipt> {
    return await this.requestJson<VinsBoardWriteReceipt>("/api/calibration/vins/write-board", {
      method: "POST",
      body: {
        job_id: params.jobId,
        host: params.host,
        ssh_user: params.sshUser,
        ssh_port: params.sshPort,
        board_dir: params.boardDir,
        ...(params.identityFile != undefined && params.identityFile.length > 0
          ? { identity_file: params.identityFile }
          : {}),
        overwrite_without_backup: true,
      },
    });
  }

  public async recordJob(jobId: string): Promise<{ record_requested: boolean }> {
    return await this.requestJson<{ record_requested: boolean }>(
      `/api/calibration/jobs/${encodeURIComponent(jobId)}/record`,
      { method: "POST", body: {} },
    );
  }

  public async stopJob(jobId: string): Promise<{ stop_requested: boolean }> {
    return await this.requestJson<{ stop_requested: boolean }>(
      `/api/calibration/jobs/${encodeURIComponent(jobId)}/stop`,
      { method: "POST", body: {} },
    );
  }

  public async cancelVinsJob(jobId: string): Promise<{ cancel_requested: boolean }> {
    return await this.requestJson<{ cancel_requested: boolean }>(
      `/api/calibration/jobs/${encodeURIComponent(jobId)}/cancel`,
      { method: "POST", body: {} },
    );
  }

  public async getJobLive(jobId: string): Promise<JobLiveSnapshot> {
    return await this.requestJson<JobLiveSnapshot>(
      `/api/calibration/jobs/${encodeURIComponent(jobId)}/live`,
    );
  }

  public async getJobGuidance(jobId: string): Promise<GuidanceSnapshot> {
    return await this.requestJson<GuidanceSnapshot>(
      `/api/calibration/jobs/${encodeURIComponent(jobId)}/guidance`,
    );
  }

  public async getJobLog(jobId: string): Promise<string> {
    const response = await fetch(
      `${this.baseUrl}/api/calibration/jobs/${encodeURIComponent(jobId)}/log`,
    );
    if (!response.ok) {
      throw new CalibrationApiError(`日志读取失败 (HTTP ${response.status})`, response.status);
    }
    return await response.text();
  }

  public exportAUrl(jobId: string): string {
    return `${this.baseUrl}/api/calibration/jobs/${encodeURIComponent(jobId)}/export-a`;
  }

  public exportInstallationUrl(installationId: string, filename = "board-files.zip"): string {
    return `${this.baseUrl}/api/calibration/installations/${encodeURIComponent(installationId)}/export/${filename}`;
  }

  public exportVinsUrl(jobId: string, filename = "fisheye_8s-experimental.zip"): string {
    return `${this.baseUrl}/api/calibration/jobs/${encodeURIComponent(jobId)}/export-vins/${filename}`;
  }
}

export async function triggerBrowserDownload(url: string, fallbackFilename: string): Promise<void> {
  const response = await fetch(url);
  if (!response.ok) {
    let message = `下载失败 (HTTP ${response.status})`;
    try {
      const json = (await response.json()) as { error?: string };
      if (typeof json.error === "string") {
        message = json.error;
      }
    } catch {
      // ignore parse failure
    }
    throw new CalibrationApiError(message, response.status);
  }
  const blob = await response.blob();
  const objectUrl = globalThis.URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = fallbackFilename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    globalThis.URL.revokeObjectURL(objectUrl);
  }
}
