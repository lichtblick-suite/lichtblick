// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { PlayerSourceFile } from "@lichtblick/suite-base/players/types";

import {
  computeTimelineCoverage,
  formatClockSeconds,
  parseClockSeconds,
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

  it("parses and formats clock timestamps", () => {
    // Given / When / Then
    expect(parseClockSeconds("08:30:15")).toBe(8 * 3600 + 30 * 60 + 15);
    expect(parseClockSeconds("25:00:00")).toBeUndefined();
    expect(parseClockSeconds("invalid")).toBeUndefined();
    expect(formatClockSeconds(8 * 3600 + 30 * 60 + 15)).toBe("08:30:15");
  });
});
