// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { PlayerSourceFile } from "@lichtblick/suite-base/players/types";

import {
  computeTimelineCoverage,
  formatBytes,
  formatClockSeconds,
  formatCompactDuration,
  parseClockSeconds,
  resolveInputEpochSeconds,
} from "./computeTimelineCoverage";

describe("computeTimelineCoverage", () => {
  it("merges contiguous files and detects explicit gaps, overlaps, and errors", () => {
    // Given
    const files: PlayerSourceFile[] = [
      {
        id: "0",
        name: "a.mcap",
        startTime: { sec: 0, nsec: 0 },
        endTime: { sec: 30, nsec: 0 },
        status: "ready",
      },
      {
        id: "1",
        name: "b.mcap",
        startTime: { sec: 20, nsec: 0 }, // overlaps a.mcap by 10s
        endTime: { sec: 50, nsec: 0 },
        status: "ready",
      },
      // 20s gap between 50s and 70s
      {
        id: "2",
        name: "c.mcap",
        startTime: { sec: 70, nsec: 0 },
        endTime: { sec: 90, nsec: 0 },
        status: "ready",
      },
      {
        id: "3",
        name: "d.mcap",
        startTime: { sec: 90, nsec: 0 },
        endTime: { sec: 100, nsec: 0 },
        status: "error",
        errorMessage: "HTTP 403",
      },
    ];

    // When
    const result = computeTimelineCoverage(files, { sec: 0, nsec: 0 }, { sec: 100, nsec: 0 });

    // Then
    expect(result.coveredSpans).toHaveLength(2);
    expect(result.overlapSpans).toHaveLength(1);
    expect(result.gapSpans).toHaveLength(1);
    expect(result.gapSpans[0]?.label).toContain("No data:");
    expect(result.errorSpans).toHaveLength(1);
    expect(result.coveragePercent).toBe(70);
  });

  it("collapses 1000 contiguous files into a single covered span", () => {
    // Given
    const files: PlayerSourceFile[] = [];
    for (let i = 0; i < 1000; i++) {
      files.push({
        id: `f-${i}`,
        name: `chunk_${i}.mcap`,
        startTime: { sec: i * 10, nsec: 0 },
        endTime: { sec: (i + 1) * 10, nsec: 0 },
        status: "ready",
      });
    }

    // When
    const result = computeTimelineCoverage(files, { sec: 0, nsec: 0 }, { sec: 10000, nsec: 0 });

    // Then
    expect(result.coveredSpans).toHaveLength(1);
    expect(result.gapSpans).toHaveLength(0);
    expect(result.overlapSpans).toHaveLength(0);
    expect(result.coveragePercent).toBe(100);
  });

  it("parses and formats clock timestamps, sizes, durations, and midnight wrap", () => {
    // Given / When / Then
    expect(parseClockSeconds("08:30:15")).toBe(8 * 3600 + 30 * 60 + 15);
    expect(parseClockSeconds("00:00:10.250")).toBeCloseTo(10.25);
    expect(parseClockSeconds("25:00:00")).toBeUndefined();
    expect(parseClockSeconds("invalid")).toBeUndefined();
    expect(formatClockSeconds(8 * 3600 + 30 * 60 + 15)).toBe("08:30:15");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2_500)).toBe("3 KB");
    expect(formatBytes(12_000_000)).toBe("12 MB");
    expect(formatBytes(2_500_000_000)).toBe("2.50 GB");
    expect(formatCompactDuration(3600)).toBe("1h");
    expect(formatCompactDuration(3660)).toBe("1h 1m");
    expect(formatCompactDuration(120)).toBe("2m");
    expect(formatCompactDuration(125)).toBe("2m 5s");
    expect(formatCompactDuration(45)).toBe("45s");
    expect(resolveInputEpochSeconds(60, 86300, 86500)).toBe(86460);
    expect(computeTimelineCoverage([], undefined, undefined).coveragePercent).toBe(0);
  });

  it("merges adjacent error spans and multi-file overlap spans", () => {
    // Given
    const files: PlayerSourceFile[] = [
      {
        id: "0",
        name: "a.mcap",
        startTime: { sec: 0, nsec: 0 },
        endTime: { sec: 40, nsec: 0 },
        status: "ready",
      },
      {
        id: "1",
        name: "b.mcap",
        startTime: { sec: 10, nsec: 0 },
        endTime: { sec: 50, nsec: 0 },
        status: "ready",
      },
      {
        id: "2",
        name: "c.mcap",
        startTime: { sec: 20, nsec: 0 },
        endTime: { sec: 60, nsec: 0 },
        status: "ready",
      },
      {
        id: "3",
        name: "e1.mcap",
        startTime: { sec: 60, nsec: 0 },
        endTime: { sec: 80, nsec: 0 },
        status: "error",
      },
      {
        id: "4",
        name: "e2.mcap",
        startTime: { sec: 80, nsec: 0 },
        endTime: { sec: 100, nsec: 0 },
        status: "error",
      },
    ];

    // When
    const result = computeTimelineCoverage(files, { sec: 0, nsec: 0 }, { sec: 100, nsec: 0 });

    // Then
    expect(result.overlapSpans).toHaveLength(1);
    expect(result.overlapSpans[0]?.fileCount).toBe(3);
    expect(result.errorSpans).toHaveLength(1);
    expect(result.errorSpans[0]?.label).toBe("2 failed files");

    // Leading and trailing uncovered edges are also reported as gaps
    const edgeResult = computeTimelineCoverage(
      [
        {
          id: "mid",
          name: "mid.mcap",
          startTime: { sec: 20, nsec: 0 },
          endTime: { sec: 80, nsec: 0 },
          status: "ready",
        },
      ],
      { sec: 0, nsec: 0 },
      { sec: 100, nsec: 0 },
    );
    expect(edgeResult.gapSpans).toHaveLength(2);
    expect(edgeResult.coveragePercent).toBe(60);
  });
});
