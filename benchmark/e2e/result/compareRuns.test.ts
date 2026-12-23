// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { RunInfoBuilder } from "./builders/RunInfoBuilder";
import { RunKpisBuilder, type RunKpisOverrides } from "./builders/RunKpisBuilder";
import { compareRuns, formatComparisonMarkdown } from "./compareRuns";
import type { PersistedResultV1 } from "./schemaV1";
import type { RunModeV1 } from "./schemaV1.types";

type Run = Pick<PersistedResultV1, "run" | "summary">;

function run(
  kpis: RunKpisOverrides,
  options: { scenarioId?: string; telemetryEnabled?: boolean; mode?: RunModeV1 } = {},
): Run {
  return {
    run: RunInfoBuilder.run({
      scenarioId: options.scenarioId ?? "sinewave",
      telemetryEnabled: options.telemetryEnabled ?? true,
      mode: options.mode ?? "scenario",
    }),
    summary: { ...RunKpisBuilder.summary(), kpis: RunKpisBuilder.kpis(kpis) },
  };
}

function fpsRuns(values: number[], options?: Parameters<typeof run>[1]): Run[] {
  return values.map((medianFps) => run({ smoothness: { medianFps } }, options));
}

describe("compareRuns", () => {
  it("Given six runs per arm with separated FPS, when compared, then head is better", () => {
    // Given
    const base = fpsRuns([40, 41, 42, 43, 44, 45]);
    const head = fpsRuns([55, 56, 57, 58, 59, 60]);

    // When
    const [fps] = compareRuns(base, head).kpis;

    // Then
    expect(fps).toMatchObject({ kpi: "medianFps", verdict: "better" });
    expect(fps!.deltaPercent).toBeCloseTo(((57.5 - 42.5) / 42.5) * 100);
  });

  it("Given a lower-is-better KPI that rose clearly, when compared, then head is worse", () => {
    // Given
    const cpu = (values: number[]) =>
      values.map((medianCpuPercent) => run({ cpu: { medianCpuPercent } }));

    // When
    const result = compareRuns(cpu([10, 11, 12, 13, 14, 15]), cpu([30, 31, 32, 33, 34, 35]));

    // Then
    expect(result.kpis.find((row) => row.kpi === "medianCpuPercent")?.verdict).toBe("worse");
  });

  it("Given overlapping distributions, when compared, then the change is within noise", () => {
    // When
    const [fps] = compareRuns(
      fpsRuns([40, 45, 50, 55, 60, 65]),
      fpsRuns([42, 47, 52, 57, 62, 67]),
    ).kpis;

    // Then
    expect(fps!.verdict).toBe("within noise");
  });

  it("Given fewer than six runs in an arm, when compared, then the verdict is inconclusive", () => {
    // When
    const [fps] = compareRuns(
      fpsRuns([40, 41, 42, 43, 44]),
      fpsRuns([90, 91, 92, 93, 94, 95]),
    ).kpis;

    // Then
    expect(fps!.verdict).toBe("inconclusive");
  });

  it("Given overhead, telemetry-off and unmatched runs, when compared, then only matching scenario runs count", () => {
    // Given
    const base = [
      ...fpsRuns([40, 41, 42, 43, 44, 45]),
      ...fpsRuns([1], { mode: "overhead" }),
      ...fpsRuns([1], { telemetryEnabled: false }),
      ...fpsRuns([30], { scenarioId: "pointcloud" }),
    ];
    const head = fpsRuns([40, 41, 42, 43, 44, 45]);

    // When
    const result = compareRuns(base, head);

    // Then
    expect(result.health).toEqual([
      expect.objectContaining({ scenarioId: "sinewave", baseRuns: 6, headRuns: 6 }),
    ]);
  });

  it("Given an unhealthy head run, when formatted, then the health line reports it", () => {
    // Given
    const head = [
      ...fpsRuns([40]),
      run({ smoothness: { medianFps: 40 }, stability: { healthy: false, reasons: ["crash"] } }),
    ];

    // When
    const markdown = formatComparisonMarkdown(compareRuns(fpsRuns([40]), head));

    // Then
    expect(markdown).toContain("head 2 runs (1 unhealthy)");
    expect(markdown).toContain("| sinewave | web | medianFps |");
  });
});
