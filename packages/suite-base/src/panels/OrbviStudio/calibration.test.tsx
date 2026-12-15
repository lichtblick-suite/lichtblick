/** @jest-environment jsdom */
// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { CalibrationSettingsPanel, MetricsTable, SolverRuntimeBanner } from "./CalibrationShared";
import { CameraCalibrationView } from "./CameraCalibrationView";
import { FourVlDashboard } from "./FourVlDashboard";
import { DeviceOverviewChrome } from "./OrbviStudioPanel";
import { VinsCalibrationView } from "./VinsCalibrationView";
import {
  CalibrationClient,
  CalibrationDeviceState,
  CalibrationServiceStatus,
  SolverRuntimeStatus,
} from "./calibrationClient";
import {
  boardOutlinePoints,
  collectAllBSceneIds,
  formatVinsProgress,
  heatmapCellFill,
  nextMissingBPosition,
} from "./calibrationGuidance";
import { defaultFourVlLayout } from "./studioLayout";

const MOCK_PROFILE: CalibrationServiceStatus["profile"] = {
  version: "4vl-test",
  a: {
    columns: 11,
    rows: 8,
    square_mm: 50,
    max_skew_ns: 0,
    clock: "realtime",
    max_images: 400,
  },
  b: {
    duration_sec: 6,
    max_skew_ns: 1_000_000,
    board: {
      marker_size: 0.2,
      marker_half_width: 0.55,
      marker_half_height: 0.35,
      center_width: 0.5,
      center_height: 0.4,
      marker_ids: [1, 2, 4, 3],
    },
    lidar: {
      circle_radius: 0.12,
      annulus_half_width: 0.025,
      board_width: 1.4,
      board_height: 1.0,
    },
    min_detected_markers: 4,
    max_board_reproj_rms_px: 10,
    camera_angles: 3,
    required_positions: 12,
  },
};

const MOCK_STATUS: CalibrationServiceStatus = {
  service: "orbvi-studio-calibration",
  version: "1.0.0",
  host_platform: "Linux / x86_64",
  worker_ready: true,
  data_root: "/tmp/calib",
  config_path: "/tmp/calib/config.json",
  profile: MOCK_PROFILE,
  tools: {
    capture_a: { available: true },
    solve_a: { available: true },
    capture_b: { available: true },
    extract_b: { available: true },
    solve_b: { available: true },
    installation: { available: true },
    capture_vins: { available: true },
    export_vins: { available: true },
    solve_vins: { available: true },
  },
  config: {
    config_path: "/tmp/calib/config.json",
    data_root: "/tmp/calib",
    tools_file: "/opt/tools.json",
    profile_file: "/opt/profile.json",
    b_config_file: "/opt/b.json",
    vins_board_dir: "/var/lib/board-calib/fisheye_8s",
    vins_ssh_user: "orbvi",
    vins_ssh_port: 22,
  },
};

function makeDeviceState(overrides?: Partial<CalibrationDeviceState>): CalibrationDeviceState {
  return {
    sn: "ORBVI4VL000001",
    worker_ready: true,
    profile: MOCK_PROFILE,
    tools: MOCK_STATUS.tools,
    frozen_a: undefined,
    active_capture: undefined,
    active_offline: undefined,
    camera_a: { latest_capture: undefined, latest_solve: undefined },
    camera_b: {
      positions: {},
      completed_count: 0,
      required_count: 12,
      latest_solve: undefined,
    },
    vins: {
      frozen_a: undefined,
      directions: {
        "0": { pair_id: 0, label: "前—右", roles: ["front", "right"] },
        "1": { pair_id: 1, label: "右—后", roles: ["right", "rear"] },
        "2": { pair_id: 2, label: "后—左", roles: ["rear", "left"] },
        "3": { pair_id: 3, label: "左—前", roles: ["left", "front"] },
      },
      exported_count: 0,
      latest_solve: undefined,
    },
    jobs: [],
    ...overrides,
  };
}

describe("4VL calibration guidance helpers", () => {
  it("only displays the Kalibr pair and substage during optimization", () => {
    const progress = { phase: "calibrating_vins", vins_pair_id: 0, vins_stage: "imucam" } as const;
    expect(formatVinsProgress(progress)).toBe("1/4 前—右 · 相机与 IMU 联合优化");
    expect(formatVinsProgress({ ...progress, vins_pair_id: 3, vins_stage: "camera" })).toBe(
      "4/4 左—前 · 双目标定",
    );
    expect(formatVinsProgress({ ...progress, phase: "converting_vins" })).toBe("正在生成 VINS 配置文件");
  });

  it("computes hscalib heatmap colors accurately", () => {
    expect(heatmapCellFill(0, 10)).toBe("rgba(249, 115, 22, 0.24)");
    expect(heatmapCellFill(10, 10)).toBe("rgba(34, 197, 94, 0.520)");
    expect(heatmapCellFill(1, 10)).toContain("rgba(34, 197, 94,");
  });

  it("extracts board outline corners and finds next missing B slot", () => {
    const corners: [number, number][] = [
      [0, 0],
      [10, 0],
      [0, 10],
      [10, 10],
    ];
    expect(boardOutlinePoints(corners, 2, 2)).toEqual([
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);

    const dummyJob = {
      id: "job-0-1",
      kind: "extract_b" as const,
      sn: "SN1",
      status: "succeeded" as const,
      created: "",
      updated: "",
    };
    const positions = { "0-1": dummyJob };
    expect(nextMissingBPosition(positions, 0, 1)).toEqual({ cameraIndex: 0, angleIndex: 2 });
    expect(collectAllBSceneIds(positions)).toEqual(["job-0-1"]);
  });
});

describe("4VL calibration entry points", () => {
  it("shows independent Camera Calibration and VINS Calibration buttons on 4VL overview and dashboard", () => {
    const onCamera = jest.fn();
    const onVins = jest.fn();
    const { rerender } = render(
      <DeviceOverviewChrome
        showImages={false}
        connectionConsole={<div />}
        status={{ deviceModel: "orbvi-4vl", state: "READY", sdkVersion: "2.0.0" }}
        connected
        showCalibrationActions
        onShowImages={jest.fn()}
        onOpenCameraCalibration={onCamera}
        onOpenVinsCalibration={onVins}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "相机标定" }));
    fireEvent.click(screen.getByRole("button", { name: "VINS 标定" }));
    expect(onCamera).toHaveBeenCalledTimes(1);
    expect(onVins).toHaveBeenCalledTimes(1);

    rerender(
      <FourVlDashboard
        preset="4vl"
        layout={defaultFourVlLayout()}
        controls={<div />}
        onBack={jest.fn()}
        onChange={jest.fn()}
        renderTile={() => <div />}
        onOpenCameraCalibration={onCamera}
        onOpenVinsCalibration={onVins}
      />,
    );
    expect(screen.getByRole("button", { name: "相机标定" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "VINS 标定" })).toBeTruthy();
  });

  it("hides 4VL calibration buttons on non-4VL dashboards", () => {
    render(
      <FourVlDashboard
        preset="lite"
        layout={defaultFourVlLayout()}
        controls={<div />}
        onBack={jest.fn()}
        onChange={jest.fn()}
        renderTile={() => <div />}
        onOpenCameraCalibration={jest.fn()}
        onOpenVinsCalibration={jest.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "相机标定" })).toBeNull();
    expect(screen.queryByRole("button", { name: "VINS 标定" })).toBeNull();
  });
});

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  return input.url;
}

const MOCK_GUIDANCE = {
  records: 10,
  recording_records: 8,
  archive_checked: true,
  collection_status: "not_evaluated",
  cameras: {},
  pairs: {
    "front-right": { name: "前右", roles: ["front", "right"], count: 4, confirmed: 4, both_detected: 5, target: 20 },
  },
  latest: {},
  hints: [{ kind: "pair", target: "front-right", priority: 1, text: "请补充前右共视" }],
};

function mockJsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify(body),
    json: async () => body,
  } as unknown as Response;
}

describe("CalibrationSettingsPanel", () => {
  const props = {
    serviceUrl: "http://127.0.0.1:8858",
    onServiceUrlChange: jest.fn(),
    onSaveConfig: jest.fn().mockResolvedValue(undefined),
    onRefresh: jest.fn().mockResolvedValue(undefined),
  };

  it("keeps configuration and revisions collapsed and preserves drafts during polling", async () => {
    const { rerender } = render(<CalibrationSettingsPanel {...props} status={MOCK_STATUS} />);
    expect(screen.getByText("标定环境正常 · 9/9 项就绪")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText(/数据目录/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "高级设置" }));
    const input = screen.getByDisplayValue<HTMLInputElement>("/opt/tools.json");
    fireEvent.change(input, { target: { value: "/new/tools.json" } });
    rerender(<CalibrationSettingsPanel {...props} statusError="暂时无法连接" />);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "保存并重载工具配置" }).disabled).toBe(true);
    rerender(
      <CalibrationSettingsPanel {...props} status={{ ...MOCK_STATUS, config: { ...MOCK_STATUS.config } }} />,
    );
    expect(input.value).toBe("/new/tools.json");
    fireEvent.click(screen.getByRole("button", { name: "保存并重载工具配置" }));
    await screen.findByText("配置已保存并重新加载");
    expect(props.onSaveConfig).toHaveBeenCalledWith(expect.objectContaining({ tools_file: "/new/tools.json" }));
    fireEvent.click(screen.getByRole("button", { name: "收起高级设置" }));
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("surfaces missing tools, worker and service failures without exposing configuration", () => {
    const status = { ...MOCK_STATUS, tools: { ...MOCK_STATUS.tools, solve_vins: { available: false } } };
    const { rerender } = render(<CalibrationSettingsPanel {...props} status={status} />);
    expect(screen.getByText("标定环境异常 · 8/9 项就绪")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("VINS 联合求解 (Kalibr) 未就绪");
    expect(screen.queryByRole("textbox")).toBeNull();
    rerender(<CalibrationSettingsPanel {...props} status={{ ...MOCK_STATUS, worker_ready: false }} />);
    expect(screen.getByRole("alert").textContent).toContain("请重启本地标定服务");
    rerender(<CalibrationSettingsPanel {...props} status={MOCK_STATUS} statusError="连接失败" />);
    expect(screen.getByRole("alert").textContent).toContain("服务地址");
    expect(screen.queryByText(/9\/9 项就绪/)).toBeNull();
    rerender(<CalibrationSettingsPanel {...props} status={MOCK_STATUS} />);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("CameraCalibrationView and VinsCalibrationView", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it("displays 4-camera raw images and failed-solve re-calibration recovery in CameraCalibrationView", async () => {
    const failedState = makeDeviceState({
      camera_a: {
        latest_capture: {
          id: "cap-a-1",
          kind: "capture_a",
          sn: "ORBVI4VL000001",
          status: "succeeded",
          created: "",
          updated: "",
          result: { capture_complete: true },
        },
        latest_solve: {
          id: "solve-a-1",
          kind: "solve_a",
          sn: "ORBVI4VL000001",
          status: "succeeded",
          created: "",
          updated: "",
          result: {
            solver_status: "succeeded",
            quality_status: "failed",
            metrics: [
              {
                name: "front/mean_reprojection_error_px",
                value: 0.34,
                unit: "px",
                threshold: 0.25,
                comparison: "<=",
                passed: false,
              },
            ],
          },
        },
      },
    });

    globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      if (url.includes("/status")) {
        return mockJsonResponse(MOCK_STATUS);
      }
      if (url.includes("/guidance")) {
        return mockJsonResponse(MOCK_GUIDANCE);
      }
      return mockJsonResponse(failedState);
    }) as typeof fetch;

    render(
      <CameraCalibrationView
        sn="ORBVI4VL000001"
        deviceHost="192.168.101.127"
        devicePort={18088}
        rawImages={{}}
        serviceUrl="http://127.0.0.1:8858"
        onServiceUrlChange={jest.fn()}
        onBack={jest.fn()}
        onOpenVins={jest.fn()}
      />,
    );

    expect(screen.getByText("前向相机 (cam0)")).toBeTruthy();
    expect(screen.getByText("右向相机 (cam1)")).toBeTruthy();
    expect(screen.getByText("后向相机 (cam2)")).toBeTruthy();
    expect(screen.getByText("左向相机 (cam3)")).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByText("求解未通过")).toBeTruthy();
    });
    expect(screen.getByRole("button", { name: "重新标定" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "补充采集并重算" })).toBeTruthy();
    expect(screen.getByText("标定环境正常 · 9/9 项就绪")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重新检测" }));
    await screen.findByRole("button", { name: "重新检测" });
    expect(globalThis.fetch).toHaveBeenCalledWith(expect.stringContaining("/runtime/check"), expect.anything());
  });

  it.each([
    ["queued", false, "等待任务执行进程就绪"],
    ["queued", true, "排队中"],
    ["running", true, "正在生成 ROS Bag"],
    ["failed", true, "时间域不一致"],
  ] as const)("reports Bag export %s with worker ready=%s", async (status, ready, message) => {
    const state = makeDeviceState({ worker_ready: ready });
    const capture = {
      id: "cap-0",
      kind: "capture_vins",
      sn: state.sn,
      status: "succeeded",
      created: "",
      updated: "",
    } as const;
    state.vins.directions["0"]!.latest_capture = capture;
    const job = {
      ...capture,
      id: "export-0",
      kind: "export_vins",
      capture_job_id: capture.id,
      pair_id: 0,
      status,
      progress:
        status === "running" ? { phase: "writing_vins_bag", phase_elapsed_ms: 4100 } : undefined,
      error: status === "failed" ? message : undefined,
    } as const;
    state.jobs = [job, capture];
    state.active_offline = status === "failed" ? undefined : job;
    globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
      return mockJsonResponse(requestUrl(input).includes("/status") ? MOCK_STATUS : state);
    }) as typeof fetch;
    render(
      <VinsCalibrationView
        sn={state.sn}
        deviceHost="192.168.101.127"
        devicePort={18088}
        rawImages={{}}
        serviceUrl="http://127.0.0.1:8858"
        onServiceUrlChange={jest.fn()}
        onBack={jest.fn()}
        onOpenCameraCalibration={jest.fn()}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole(status === "failed" ? "alert" : "status").textContent).toContain(
        message,
      );
    });
    expect(screen.getByRole("button", { name: "前往完成并确认相机标定 A" }).closest("details")).toBeNull();
    expect(screen.queryByText("离线计算：空闲")).toBeNull();
    expect(screen.queryByText("本阶段已用 4 秒") != undefined).toBe(status === "running");
  });

  it.each([0, 2, 3])("shows VINS trial limits and gates step 4 with %i failed items", async (count) => {
    const state = makeDeviceState();
    const blocked = count > 2;
    state.vins.latest_solve = {
      id: "vins-solve",
      kind: "solve_vins",
      sn: state.sn,
      status: "succeeded",
      created: "",
      updated: "",
      result: { solver_status: "succeeded" },
      vins_quality: {
        failed_count: count,
        blocked,
        items: Array.from({ length: 9 }, (_, index) => ({
          key: `metric-${index}`,
          label: `测试指标 ${index}`,
          unit: "mm",
          excellent: 1,
          limit: 2,
          grade: index < count ? "fail" : "pass",
          samples: [
            { source: "后—左", value: index < count ? 3 : 2, grade: index < count ? "fail" : "pass" },
          ],
        })),
      },
    };
    globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
      return mockJsonResponse(requestUrl(input).includes("/status") ? MOCK_STATUS : state);
    }) as typeof fetch;
    render(
      <VinsCalibrationView
        sn={state.sn}
        deviceHost="192.168.101.127"
        devicePort={18088}
        rawImages={{}}
        serviceUrl="http://127.0.0.1:8858"
        onServiceUrlChange={jest.fn()}
        onBack={jest.fn()}
        onOpenCameraCalibration={jest.fn()}
      />,
    );
    const limits = await screen.findByRole("button", { name: "查看优秀和合格门限" });
    expect(screen.getByText(`质量评价 · ${9 - count}/9 项达标`)).toBeTruthy();
    expect(screen.queryByText(/超过 2 项不合格，请重新标定/) != undefined).toBe(blocked);
    const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
    expect(button("导出 VINS 标定文件 (.zip)").disabled).toBe(blocked);
    expect(button("导出报告 (.json)").disabled).toBe(false);
    expect(screen.queryByRole("checkbox", { name: /确认备份|使用终端|sudo/ })).toBeNull();
    expect(screen.getByText("不备份原文件")).toBeTruthy();
    expect(button("写入板端目录").disabled).toBe(blocked);
    fireEvent.mouseOver(limits);
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip.textContent).toContain("≤ 1 mm");
    expect(tooltip.textContent).toContain("≤ 2 mm");
    expect(tooltip.querySelectorAll("tbody tr")).toHaveLength(9);
    expect(tooltip.textContent).toContain("须重新标定后再导出配置或写入板端");
    const content = tooltip.querySelector("table")!.parentElement!;
    expect(getComputedStyle(content).getPropertyValue("scrollbar-width")).toBe("none");
  });

  it("reuses frozen A and exposes export and board directory write in VinsCalibrationView", async () => {
    const vinsReadyState = makeDeviceState({
      runtime: {
        host_os: "darwin",
        host_arch: "arm64",
        policy: "local_docker",
        policy_label: "本机 Docker",
        offline_import_only: true,
        supported_archive_extensions: [".tar"],
        docker_needed: true,
        docker: {
          installed: true,
          executable: "docker",
          daemon_running: true,
          server_version: "27",
          architecture: "arm64",
          memory_gb: 7.7,
          recommended_memory_gb: 8,
          mount_ready: true,
        },
        solvers: {
          kalibr: {
            role: "kalibr",
            backend: "docker",
            ready: true,
            arch_mismatch: true,
            warning: "镜像将通过转译运行",
            image: { id: "img", tags: ["kalibr:test"], architecture: "amd64", size_bytes: 1024 },
          },
        },
      },
      frozen_a: {
        sn: "ORBVI4VL000001",
        job_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        camera_sha256: "abcdef0123456789abcdef0123456789",
        created: "2026-12-10T00:00:00Z",
      },
      vins: {
        frozen_a: {
          sn: "ORBVI4VL000001",
          job_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          camera_sha256: "abcdef0123456789abcdef0123456789",
          created: "2026-12-10T00:00:00Z",
        },
        directions: {
          "0": { pair_id: 0, label: "前—右", roles: ["front", "right"] },
          "1": { pair_id: 1, label: "右—后", roles: ["right", "rear"] },
          "2": { pair_id: 2, label: "后—左", roles: ["rear", "left"] },
          "3": { pair_id: 3, label: "左—前", roles: ["left", "front"] },
        },
        exported_count: 4,
        latest_solve: {
          id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          kind: "solve_vins",
          sn: "ORBVI4VL000001",
          status: "succeeded",
          created: "",
          updated: "",
          result: {
            solver_status: "succeeded",
            quality_status: "not_evaluated",
            metrics: [{ name: "timeshift_spread_s", value: 0.0002 }],
          },
        },
      },
    });

    globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      return mockJsonResponse(url.includes("/status") ? MOCK_STATUS : vinsReadyState);
    }) as typeof fetch;

    render(
      <VinsCalibrationView
        sn="ORBVI4VL000001"
        deviceHost="192.168.101.127"
        devicePort={18088}
        rawImages={{}}
        serviceUrl="http://127.0.0.1:8858"
        onServiceUrlChange={jest.fn()}
        onBack={jest.fn()}
        onOpenCameraCalibration={jest.fn()}
      />,
    );

    const summary = await screen.findByText("环境与标定详情");
    const details = summary.closest("details");
    expect(details?.open).toBe(false);
    expect(screen.getByText("kalibr:test").closest("summary")).toBe(summary.closest("summary"));
    for (const text of [/架构：amd64/, /大小：1 KB/, /Docker 内存：7.7 GB/, /转译运行/, /已自动复用/]) {
      expect(screen.getByText(text).closest("details")).toBe(details);
    }
    fireEvent.click(summary);
    expect(details?.open).toBe(true);
    fireEvent.click(summary);
    expect(details?.open).toBe(false);
    expect(screen.getByRole("button", { name: "导出 VINS 标定文件 (.zip)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "写入板端目录" })).toBeTruthy();
    expect(screen.getByText(/SSH 连接设置/).textContent).toContain("orbvi@192.168.101.127:22");
    const write = jest.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      if (url.endsWith("/write-board")) {
        return mockJsonResponse({ job_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", files: [] });
      }
      return mockJsonResponse(url.includes("/status") ? MOCK_STATUS : vinsReadyState);
    });
    globalThis.fetch = write as typeof fetch;
    fireEvent.click(screen.getByRole("button", { name: "写入板端目录" }));
    expect(write).toHaveBeenCalledWith(
      expect.stringContaining("/vins/write-board"),
      expect.objectContaining({
        body: JSON.stringify({
          job_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          host: "192.168.101.127",
          ssh_user: "orbvi",
          ssh_port: 22,
          board_dir: "/var/lib/board-calib/fisheye_8s",
          overwrite_without_backup: true,
        }),
      }),
    );
    await screen.findByText(/已写入并 SHA256 回读一致/);
    expect(screen.queryByText(/备份目录/)).toBeNull();
  });
});

describe("SolverRuntimeBanner (offline-only Docker & automatic Linux native policy)", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it("shows automatic Linux native status with no Docker warning and no mode selector", () => {
    const runtime: SolverRuntimeStatus = {
      host_os: "linux",
      host_arch: "amd64",
      policy: "linux_native_first",
      policy_label: "Ubuntu / Linux 自动优先使用本机原生求解，未部署时回退本机 Docker",
      offline_import_only: true,
      supported_archive_extensions: [".tar", ".tar.gz", ".tgz", ".tar.zst"],
      docker_needed: false,
      docker: {
        installed: false,
        executable: "",
        daemon_running: false,
        server_version: "",
        architecture: "",
        recommended_memory_gb: 8,
        mount_ready: true,
      },
      solvers: {
        fast: {
          role: "fast",
          backend: "native",
          ready: true,
          revision: "native-fast-v1",
          arch_mismatch: false,
        },
      },
    };

    render(
      <SolverRuntimeBanner
        role="fast"
        client={new CalibrationClient("http://127.0.0.1:8858")}
        runtime={runtime}
        onRefresh={jest.fn()}
      />,
    );

    expect(screen.getByText(/本机原生 \(amd64\)/)).toBeTruthy();
    expect(screen.getByText("就绪")).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByText(/在线拉取/)).toBeNull();
  });

  it("shows offline archive import without any online pull button on macOS/Windows Docker mode", async () => {
    const runtime: SolverRuntimeStatus = {
      host_os: "darwin",
      host_arch: "arm64",
      policy: "local_docker",
      policy_label: "macOS / Windows 自动使用本机 Docker（仅支持离线镜像包导入）",
      offline_import_only: true,
      supported_archive_extensions: [".tar", ".tar.gz", ".tgz", ".tar.zst"],
      docker_needed: true,
      docker: {
        installed: true,
        executable: "/usr/local/bin/docker",
        daemon_running: true,
        server_version: "27.1.0",
        architecture: "arm64",
        memory_gb: 12,
        memory_sufficient: true,
        recommended_memory_gb: 8,
        mount_ready: true,
      },
      solvers: {
        kalibr: {
          role: "kalibr",
          backend: "docker",
          ready: false,
          arch_mismatch: false,
          error: "尚未导入 Kalibr (VINS) 离线求解镜像",
        },
      },
    };

    const fetchMock = jest.fn(async () =>
      mockJsonResponse({
        id: "imp-1",
        status: "running",
        target: "kalibr",
        archive_path: "/tmp/kalibr.tar.gz",
        archive_name: "kalibr.tar.gz",
        archive_bytes: 1_000_000,
        started_unix_ms: Date.now(),
        elapsed_ms: 100,
        loaded_images: [],
        bound_roles: [],
        log: "loading",
      }),
    );
    globalThis.fetch = fetchMock as typeof fetch;

    render(
      <SolverRuntimeBanner
        role="kalibr"
        client={new CalibrationClient("http://127.0.0.1:8858")}
        runtime={runtime}
        onRefresh={jest.fn()}
      />,
    );

    expect(screen.getByText(/本机 Docker \(arm64\)/)).toBeTruthy();
    expect(screen.getByText(/仅支持离线 Docker 镜像包导入/)).toBeTruthy();
    expect(screen.queryByText(/在线拉取/)).toBeNull();
    expect(screen.queryByText(/一键下载/)).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();

    fireEvent.change(screen.getByLabelText("离线镜像包路径"), {
      target: { value: "/tmp/kalibr.tar.gz" },
    });
    fireEvent.click(screen.getByRole("button", { name: "导入离线包" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "http://127.0.0.1:8858/api/calibration/runtime/import-image",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ archive_path: "/tmp/kalibr.tar.gz", target: "kalibr" }),
        }),
      );
    });
  });

  it("shows start-docker button when Docker daemon is stopped on macOS/Windows", async () => {
    const runtime: SolverRuntimeStatus = {
      host_os: "windows",
      host_arch: "amd64",
      policy: "local_docker",
      policy_label: "macOS / Windows 自动使用本机 Docker（仅支持离线镜像包导入）",
      offline_import_only: true,
      supported_archive_extensions: [".tar", ".tar.gz", ".tgz", ".tar.zst"],
      docker_needed: true,
      docker: {
        installed: true,
        executable: "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe",
        daemon_running: false,
        server_version: "",
        architecture: "",
        recommended_memory_gb: 8,
        mount_ready: true,
        error: "Docker 服务未启动",
      },
      solvers: {
        fast: {
          role: "fast",
          backend: "docker",
          ready: false,
          arch_mismatch: false,
          error: "Docker 服务未启动",
        },
      },
    };

    const fetchMock = jest.fn(async () =>
      mockJsonResponse({ started: true, app: "Docker Desktop", message: "正在启动 Docker Desktop" }),
    );
    globalThis.fetch = fetchMock as typeof fetch;

    render(
      <SolverRuntimeBanner
        role="fast"
        client={new CalibrationClient("http://127.0.0.1:8858")}
        runtime={runtime}
        onRefresh={jest.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "启动 Docker" }));
    await waitFor(() => {
      expect(screen.getByText("正在启动 Docker Desktop")).toBeTruthy();
    });
  });

  it("collapses MetricsTable by default and expands detailed rows on click", () => {
    render(
      <MetricsTable
        title="相机标定 A 门限指标"
        metrics={[
          {
            name: "front/mean_reprojection_error_px",
            value: 0.1504,
            unit: "px",
            threshold: 0.25,
            comparison: "<=",
            passed: true,
          },
        ]}
      />,
    );

    expect(screen.queryByText("front/mean_reprojection_error_px")).toBeNull();
    const toggle = screen.getByRole("button", { name: /相机标定 A 门限指标/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("front/mean_reprojection_error_px")).toBeTruthy();
  });
});
