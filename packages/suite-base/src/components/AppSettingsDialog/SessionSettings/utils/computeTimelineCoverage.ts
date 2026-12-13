// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Time, toSec } from "@lichtblick/rostime";
import { PlayerSourceFile } from "@lichtblick/suite-base/players/types";

export type CoverageSpan = {
  start: number;
  end: number;
  fileCount: number;
  label: string;
};

export type NormalizedSourceFile = {
  file: PlayerSourceFile;
  normStart: number;
  normEnd: number;
  startLabel: string;
  endLabel: string;
  durationLabel: string;
};

export type TimelineCoverage = {
  coveredSpans: CoverageSpan[];
  gapSpans: CoverageSpan[];
  overlapSpans: CoverageSpan[];
  errorSpans: CoverageSpan[];
  normalizedFiles: NormalizedSourceFile[];
  coveragePercent: number;
};

const EPS = 0.0005;

export function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000_000) {
    return `${(bytes / 1_000_000_000).toFixed(2)} GB`;
  }
  if (bytes >= 1_000_000) {
    return `${(bytes / 1_000_000).toFixed(0)} MB`;
  }
  if (bytes >= 1_000) {
    return `${(bytes / 1_000).toFixed(0)} KB`;
  }
  return `${bytes} B`;
}

export function formatCompactDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
  }
  if (mins > 0) {
    return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  }
  return `${secs}s`;
}

/** Formats epoch seconds (or relative seconds) as HH:MM:SS in UTC for compact timeline display. */
export function formatClockSeconds(
  epochSeconds: number,
  options?: { includeMs?: boolean },
): string {
  const totalMs = Math.max(0, Math.round(epochSeconds * 1000));
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const secs = totalSec % 60;
  const mins = Math.floor(totalSec / 60) % 60;
  const hrs = Math.floor(totalSec / 3600) % 24;
  const base = `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  return options?.includeMs === true ? `${base}.${String(ms).padStart(3, "0")}` : base;
}

/** Parses HH:MM:SS(.mmm) into seconds-of-day (0..86399.999). Returns undefined if invalid. */
export function parseClockSeconds(label: string): number | undefined {
  const match = /^(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d+))?$/.exec(label.trim());
  if (!match) {
    return undefined;
  }
  const hrs = Number(match[1]);
  const mins = Number(match[2]);
  const secs = Number(match[3]);
  if (hrs > 23 || mins > 59 || secs > 59) {
    return undefined;
  }
  const frac = match[4] != undefined ? Number(`0.${match[4]}`) : 0;
  return hrs * 3600 + mins * 60 + secs + frac;
}

/** Maps a time-of-day input (seconds-of-day) onto the session's epoch-second range. */
export function resolveInputEpochSeconds(
  clockSecOfDay: number,
  sessionStartSec: number,
  sessionEndSec: number,
): number {
  const dayStart = Math.floor(sessionStartSec / 86400) * 86400;
  const candidate = dayStart + clockSecOfDay;
  if (candidate < sessionStartSec && candidate + 86400 <= sessionEndSec) {
    return candidate + 86400;
  }
  return candidate;
}

function normalizeSingleFile(
  file: PlayerSourceFile,
  startSec: number,
  spanSec: number,
): NormalizedSourceFile {
  const fStart = file.startTime ? toSec(file.startTime) : startSec;
  const fEnd = file.endTime ? toSec(file.endTime) : fStart;
  const normStart = spanSec > 0 ? Math.max(0, Math.min(1, (fStart - startSec) / spanSec)) : 0;
  const normEnd = spanSec > 0 ? Math.max(normStart, Math.min(1, (fEnd - startSec) / spanSec)) : 1;
  return {
    file,
    normStart,
    normEnd,
    startLabel: file.startTime ? formatClockSeconds(fStart, { includeMs: true }) : "—",
    endLabel: file.endTime ? formatClockSeconds(fEnd, { includeMs: true }) : "—",
    durationLabel: file.startTime && file.endTime ? formatCompactDuration(fEnd - fStart) : "—",
  };
}

function normalizeSourceFiles(
  files: readonly PlayerSourceFile[],
  startSec: number,
  spanSec: number,
): NormalizedSourceFile[] {
  const normalized: NormalizedSourceFile[] = [];
  for (const file of files) {
    normalized.push(normalizeSingleFile(file, startSec, spanSec));
  }
  return normalized;
}

function appendUnionSpan(
  spans: { start: number; end: number }[],
  start: number,
  end: number,
): void {
  const prev = spans.at(-1);
  if (!prev || start > prev.end + EPS) {
    spans.push({ start, end });
  } else if (end > prev.end) {
    prev.end = end;
  }
}

function appendErrorSpan(errorSpans: CoverageSpan[], item: NormalizedSourceFile): void {
  const prev = errorSpans.at(-1);
  if (!prev || item.normStart > prev.end + EPS) {
    errorSpans.push({
      start: item.normStart,
      end: item.normEnd,
      fileCount: 1,
      label: `${item.file.name}: ${item.file.errorMessage ?? "Error"}`,
    });
    return;
  }
  if (item.normEnd > prev.end) {
    prev.end = item.normEnd;
  }
  prev.fileCount += 1;
  prev.label = `${prev.fileCount} failed files`;
}

function appendOverlapSpan(
  overlapSpans: CoverageSpan[],
  start: number,
  end: number,
  fileName: string,
): void {
  const prev = overlapSpans.at(-1);
  if (prev && start <= prev.end + EPS) {
    if (end > prev.end) {
      prev.end = end;
    }
    prev.fileCount += 1;
    return;
  }
  overlapSpans.push({ start, end, fileCount: 2, label: `Overlap involving ${fileName}` });
}

function appendCoveredSpan(
  coveredSpans: CoverageSpan[],
  overlapSpans: CoverageSpan[],
  item: NormalizedSourceFile,
): void {
  const prev = coveredSpans.at(-1);
  if (!prev || item.normStart > prev.end + EPS) {
    coveredSpans.push({
      start: item.normStart,
      end: item.normEnd,
      fileCount: 1,
      label: `${item.file.name} (${item.startLabel} → ${item.endLabel})`,
    });
    return;
  }
  if (item.normStart < prev.end - EPS) {
    appendOverlapSpan(
      overlapSpans,
      item.normStart,
      Math.min(prev.end, item.normEnd),
      item.file.name,
    );
  }
  if (item.normEnd > prev.end) {
    prev.end = item.normEnd;
  }
  prev.fileCount += 1;
  prev.label = `${prev.fileCount} contiguous files`;
}

function makeGapSpan(start: number, end: number, startSec: number, spanSec: number): CoverageSpan {
  const gapStartSec = startSec + start * spanSec;
  const gapEndSec = startSec + end * spanSec;
  return {
    start,
    end,
    fileCount: 0,
    label: `No data: ${formatClockSeconds(gapStartSec)} → ${formatClockSeconds(gapEndSec)} (${formatCompactDuration(gapEndSec - gapStartSec)} gap)`,
  };
}

function buildGapSpans(
  allMerged: readonly { start: number; end: number }[],
  startSec: number,
  spanSec: number,
): CoverageSpan[] {
  const gapSpans: CoverageSpan[] = [];
  const first = allMerged[0];
  if (first && first.start > EPS) {
    gapSpans.push(makeGapSpan(0, first.start, startSec, spanSec));
  }
  for (let i = 0; i < allMerged.length - 1; i++) {
    const curr = allMerged[i]!;
    const next = allMerged[i + 1]!;
    if (next.start - curr.end > EPS) {
      gapSpans.push(makeGapSpan(curr.end, next.start, startSec, spanSec));
    }
  }
  const last = allMerged.at(-1);
  if (last && 1 - last.end > EPS) {
    gapSpans.push(makeGapSpan(last.end, 1, startSec, spanSec));
  }
  return gapSpans;
}

/**
 * Single O(N log N) sweep that normalizes per-file intervals onto [0..1] and merges them into
 * compact covered, gap ("No data"), overlap, and error spans so 800+ files render cleanly.
 */
export function computeTimelineCoverage(
  files: readonly PlayerSourceFile[],
  sessionStart?: Time,
  sessionEnd?: Time,
): TimelineCoverage {
  const startSec = sessionStart ? toSec(sessionStart) : 0;
  const endSec = sessionEnd ? toSec(sessionEnd) : 0;
  const spanSec = endSec - startSec;
  const normalizedFiles = normalizeSourceFiles(files, startSec, spanSec);

  if (files.length === 0 || spanSec <= 0) {
    return {
      coveredSpans: [],
      gapSpans: [],
      overlapSpans: [],
      errorSpans: [],
      normalizedFiles,
      coveragePercent: 0,
    };
  }

  const sortedAll = [...normalizedFiles].sort((a, b) => a.normStart - b.normStart);
  const coveredSpans: CoverageSpan[] = [];
  const overlapSpans: CoverageSpan[] = [];
  const errorSpans: CoverageSpan[] = [];
  const allMerged: { start: number; end: number }[] = [];

  for (const item of sortedAll) {
    appendUnionSpan(allMerged, item.normStart, item.normEnd);
    if (item.file.status === "error") {
      appendErrorSpan(errorSpans, item);
    } else {
      appendCoveredSpan(coveredSpans, overlapSpans, item);
    }
  }

  let coveredTotal = 0;
  for (const span of coveredSpans) {
    coveredTotal += span.end - span.start;
  }

  return {
    coveredSpans,
    gapSpans: buildGapSpans(allMerged, startSec, spanSec),
    overlapSpans,
    errorSpans,
    normalizedFiles: sortedAll,
    coveragePercent: Math.min(100, Math.round(coveredTotal * 1000) / 10),
  };
}
