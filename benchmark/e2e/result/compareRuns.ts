// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// A/B comparison of scenario runs from two artifact directories (base vs head), used by
// `ci-helpers/compare-benchmark-runs.ts` and the `perf-verify` skill. Free of DOM/Playwright/Node
// imports.

import type { RunKpisV1 } from "./kpis.types";
import { scenarioRunsOnly } from "./runMode";
import type { PersistedResultV1 } from "./schemaV1";
import { summarizeMetric } from "./stats";
import type { MetricStats } from "./stats.types";

export type KpiDirection = "higher" | "lower";

export type ComparedKpi = {
  label: string;
  direction: KpiDirection;
  pick: (kpis: RunKpisV1) => number | undefined;
};

/** KPIs compared by default, with the direction that counts as an improvement. */
export const COMPARED_KPIS: readonly ComparedKpi[] = [
  { label: "medianFps", direction: "higher", pick: (k) => k.smoothness.medianFps },
  {
    label: "onTimeFramePercent",
    direction: "higher",
    pick: (k) => k.smoothness.onTimeFramePercent,
  },
  {
    label: "longTaskBlockedMsPerSec",
    direction: "lower",
    pick: (k) => k.smoothness.longTaskBlockedMsPerSec,
  },
  { label: "medianCpuPercent", direction: "lower", pick: (k) => k.cpu.medianCpuPercent },
  { label: "cpuSecondsPerMiB", direction: "lower", pick: (k) => k.cpu.cpuSecondsPerMiB },
  {
    label: "peakTotalWorkingSetMiB",
    direction: "lower",
    pick: (k) => k.memory.peakTotalWorkingSetMiB,
  },
  { label: "panelsReadyMs", direction: "lower", pick: (k) => k.startup.panelsReadyMs },
  { label: "firstMessageMs", direction: "lower", pick: (k) => k.startup.firstMessageMs },
  {
    label: "worstPanelP90RenderMs",
    direction: "lower",
    pick: (k) => k.renderCost.worstPanelP90RenderMs,
  },
  { label: "ingestMiBPerSec", direction: "higher", pick: (k) => k.throughput.ingestMiBPerSec },
];

/**
 * - `better` / `worse`: the exact 95 % confidence intervals of the two medians do not overlap.
 * - `within noise`: they overlap.
 * - `inconclusive`: an arm has fewer than 6 runs (no CI95 exists below that).
 */
export type ComparisonVerdict = "better" | "worse" | "within noise" | "inconclusive";

export type KpiComparison = {
  scenarioId: string;
  platform: string;
  kpi: string;
  base: MetricStats;
  head: MetricStats;
  /** `(head median − base median) / base median × 100`; omitted without both medians. */
  deltaPercent?: number;
  verdict: ComparisonVerdict;
};

export type GroupHealth = {
  scenarioId: string;
  platform: string;
  baseRuns: number;
  headRuns: number;
  baseUnhealthy: number;
  headUnhealthy: number;
};

export type RunComparison = { kpis: KpiComparison[]; health: GroupHealth[] };

type ComparableRun = Pick<PersistedResultV1, "run" | "summary">;

function groupKey(run: ComparableRun): string {
  return `${run.run.scenarioId}|${run.run.platform}`;
}

/** Telemetry-on scenario runs (overhead A/B and telemetry-off runs excluded), grouped. */
function groupRuns(runs: readonly ComparableRun[]): Map<string, ComparableRun[]> {
  const groups = new Map<string, ComparableRun[]>();
  for (const run of scenarioRunsOnly(runs)) {
    if (!run.run.telemetryEnabled) {
      continue;
    }
    const key = groupKey(run);
    const group = groups.get(key) ?? [];
    group.push(run);
    groups.set(key, group);
  }
  return groups;
}

function compareStats(base: MetricStats, head: MetricStats, direction: KpiDirection) {
  if (base.ci95 == undefined || head.ci95 == undefined) {
    return "inconclusive";
  }
  if (head.ci95.lower > base.ci95.upper) {
    return direction === "higher" ? "better" : "worse";
  }
  if (head.ci95.upper < base.ci95.lower) {
    return direction === "higher" ? "worse" : "better";
  }
  return "within noise";
}

/** Compares every scenario/platform group present in both `baseRuns` and `headRuns`. */
export function compareRuns(
  baseRuns: readonly ComparableRun[],
  headRuns: readonly ComparableRun[],
  kpis: readonly ComparedKpi[] = COMPARED_KPIS,
): RunComparison {
  const baseGroups = groupRuns(baseRuns);
  const headGroups = groupRuns(headRuns);
  const result: RunComparison = { kpis: [], health: [] };
  const keys = [...baseGroups.keys()].filter((key) => headGroups.has(key)).sort();
  for (const key of keys) {
    const base = baseGroups.get(key)!;
    const head = headGroups.get(key)!;
    const { scenarioId, platform } = base[0]!.run;
    const unhealthy = (runs: ComparableRun[]) =>
      runs.filter((run) => !run.summary.kpis.stability.healthy).length;
    result.health.push({
      scenarioId,
      platform,
      baseRuns: base.length,
      headRuns: head.length,
      baseUnhealthy: unhealthy(base),
      headUnhealthy: unhealthy(head),
    });
    for (const kpi of kpis) {
      const baseStats = summarizeMetric(base.map((run) => kpi.pick(run.summary.kpis)));
      const headStats = summarizeMetric(head.map((run) => kpi.pick(run.summary.kpis)));
      if (baseStats.n === 0 && headStats.n === 0) {
        continue;
      }
      const comparison: KpiComparison = {
        scenarioId,
        platform,
        kpi: kpi.label,
        base: baseStats,
        head: headStats,
        verdict: compareStats(baseStats, headStats, kpi.direction),
      };
      if (
        baseStats.median != undefined &&
        headStats.median != undefined &&
        baseStats.median !== 0
      ) {
        comparison.deltaPercent = ((headStats.median - baseStats.median) / baseStats.median) * 100;
      }
      result.kpis.push(comparison);
    }
  }
  return result;
}

function formatNumber(value: number | undefined): string {
  if (value == undefined) {
    return "–";
  }
  return Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(2);
}

function formatStats(stats: MetricStats): string {
  const ci = stats.ci95
    ? ` [${formatNumber(stats.ci95.lower)}, ${formatNumber(stats.ci95.upper)}]`
    : "";
  return `${formatNumber(stats.median)}${ci} (n=${stats.n})`;
}

/** Markdown table in the shape of the PR template's Performance Evidence section. */
export function formatComparisonMarkdown(comparison: RunComparison): string {
  if (comparison.health.length === 0) {
    return "No scenario/platform present in both base and head telemetry-on scenario runs.\n";
  }
  const lines = [
    "| Scenario | Platform | KPI | Base median [CI95] | Head median [CI95] | Δ | Verdict |",
    "| -------- | -------- | --- | ------------------ | ------------------ | - | ------- |",
  ];
  for (const row of comparison.kpis) {
    const delta =
      row.deltaPercent == undefined
        ? "–"
        : `${row.deltaPercent >= 0 ? "+" : ""}${row.deltaPercent.toFixed(1)} %`;
    lines.push(
      `| ${row.scenarioId} | ${row.platform} | ${row.kpi} | ${formatStats(row.base)} | ${formatStats(row.head)} | ${delta} | ${row.verdict} |`,
    );
  }
  lines.push("");
  for (const group of comparison.health) {
    lines.push(
      `- ${group.scenarioId} / ${group.platform}: base ${group.baseRuns} runs (${group.baseUnhealthy} unhealthy), head ${group.headRuns} runs (${group.headUnhealthy} unhealthy)`,
    );
  }
  return `${lines.join("\n")}\n`;
}
