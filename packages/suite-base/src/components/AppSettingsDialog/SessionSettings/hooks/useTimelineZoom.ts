// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { useCallback, useEffect, useRef, useState } from "react";

import {
  formatClockSeconds,
  parseClockSeconds,
  resolveInputEpochSeconds,
} from "../utils/computeTimelineCoverage";

export type TimelineZoomState = {
  timelineRef: React.RefObject<HTMLDivElement>;
  zoomStart: number;
  zoomEnd: number;
  isZoomed: boolean;
  brushRange: [number, number] | undefined;
  fromInput: string;
  toInput: string;
  setFromInput: (value: string) => void;
  setToInput: (value: string) => void;
  applyTimeInputs: () => void;
  zoomByFactor: (factor: number) => void;
  zoomToRange: (start: number, end: number) => void;
  resetZoom: () => void;
  projectSpan: (start: number, end: number) => { left: number; width: number } | undefined;
  handlePointerDown: (event: React.PointerEvent<HTMLDivElement>) => void;
  handlePointerMove: (event: React.PointerEvent<HTMLDivElement>) => void;
  handlePointerUp: (event: React.PointerEvent<HTMLDivElement>) => void;
};

const MIN_ZOOM_WIDTH = 0.002;

export function useTimelineZoom(
  sessionStartSec: number,
  sessionEndSec: number,
  resetKey: unknown,
): TimelineZoomState {
  const sessionSpanSec = Math.max(0, sessionEndSec - sessionStartSec);
  const [zoomRange, setZoomRange] = useState<[number, number]>([0, 1]);
  const [brushRange, setBrushRange] = useState<[number, number] | undefined>(undefined);
  const timelineRef = useRef<HTMLDivElement>(ReactNull);

  const [zoomStart, zoomEnd] = zoomRange;
  const isZoomed = zoomStart > 0.0001 || zoomEnd < 0.9999;
  const zoomSpan = Math.max(zoomEnd - zoomStart, 0.0001);

  const [fromInput, setFromInput] = useState(() => formatClockSeconds(sessionStartSec));
  const [toInput, setToInput] = useState(() => formatClockSeconds(sessionEndSec));

  useEffect(() => {
    setZoomRange([0, 1]);
  }, [resetKey]);

  useEffect(() => {
    if (sessionSpanSec > 0) {
      setFromInput(formatClockSeconds(sessionStartSec + zoomStart * sessionSpanSec));
      setToInput(formatClockSeconds(sessionStartSec + zoomEnd * sessionSpanSec));
    }
  }, [sessionStartSec, sessionSpanSec, zoomStart, zoomEnd]);

  const applyZoomRange = useCallback(
    (nextStart: number, nextEnd: number) => {
      let clampedStart = Math.max(0, Math.min(1, nextStart));
      let clampedEnd = Math.max(clampedStart + MIN_ZOOM_WIDTH, Math.min(1, nextEnd));
      if (clampedEnd > 1) {
        clampedEnd = 1;
        clampedStart = Math.max(0, 1 - MIN_ZOOM_WIDTH);
      }
      setZoomRange([clampedStart, clampedEnd]);
      if (sessionSpanSec > 0) {
        setFromInput(formatClockSeconds(sessionStartSec + clampedStart * sessionSpanSec));
        setToInput(formatClockSeconds(sessionStartSec + clampedEnd * sessionSpanSec));
      }
    },
    [sessionSpanSec, sessionStartSec],
  );

  const resetZoom = useCallback(() => {
    setZoomRange([0, 1]);
  }, []);

  const applyTimeInputs = useCallback(() => {
    if (sessionSpanSec <= 0) {
      return;
    }
    const parsedFrom = parseClockSeconds(fromInput);
    const parsedTo = parseClockSeconds(toInput);
    if (parsedFrom == undefined || parsedTo == undefined) {
      setFromInput(formatClockSeconds(sessionStartSec + zoomStart * sessionSpanSec));
      setToInput(formatClockSeconds(sessionStartSec + zoomEnd * sessionSpanSec));
      return;
    }
    const fromEpoch = resolveInputEpochSeconds(parsedFrom, sessionStartSec, sessionEndSec);
    const toEpoch = resolveInputEpochSeconds(parsedTo, sessionStartSec, sessionEndSec);
    if (toEpoch <= fromEpoch) {
      setFromInput(formatClockSeconds(sessionStartSec + zoomStart * sessionSpanSec));
      setToInput(formatClockSeconds(sessionStartSec + zoomEnd * sessionSpanSec));
      return;
    }
    applyZoomRange(
      (fromEpoch - sessionStartSec) / sessionSpanSec,
      (toEpoch - sessionStartSec) / sessionSpanSec,
    );
  }, [
    applyZoomRange,
    fromInput,
    sessionEndSec,
    sessionSpanSec,
    sessionStartSec,
    toInput,
    zoomEnd,
    zoomStart,
  ]);

  const zoomByFactor = useCallback(
    (factor: number) => {
      const center = (zoomStart + zoomEnd) / 2;
      const halfSpan = Math.min(0.5, Math.max(MIN_ZOOM_WIDTH / 2, (zoomSpan * factor) / 2));
      let nextStart = center - halfSpan;
      let nextEnd = center + halfSpan;
      if (nextStart < 0) {
        nextEnd = Math.min(1, nextEnd - nextStart);
        nextStart = 0;
      }
      if (nextEnd > 1) {
        nextStart = Math.max(0, nextStart - (nextEnd - 1));
        nextEnd = 1;
      }
      applyZoomRange(nextStart, nextEnd);
    },
    [applyZoomRange, zoomEnd, zoomSpan, zoomStart],
  );

  const projectSpan = useCallback(
    (start: number, end: number): { left: number; width: number } | undefined => {
      if (end < zoomStart || start > zoomEnd) {
        return undefined;
      }
      const clampedStart = Math.max(start, zoomStart);
      const clampedEnd = Math.min(end, zoomEnd);
      return {
        left: ((clampedStart - zoomStart) / zoomSpan) * 100,
        width: ((clampedEnd - clampedStart) / zoomSpan) * 100,
      };
    },
    [zoomEnd, zoomSpan, zoomStart],
  );

  const getTrackFraction = useCallback((clientX: number): number => {
    const rect = timelineRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) {
      return 0;
    }
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  }, []);

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) {
        return;
      }
      event.currentTarget.setPointerCapture(event.pointerId);
      const frac = getTrackFraction(event.clientX);
      setBrushRange([frac, frac]);
    },
    [getTrackFraction],
  );

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!brushRange) {
        return;
      }
      setBrushRange([brushRange[0], getTrackFraction(event.clientX)]);
    },
    [brushRange, getTrackFraction],
  );

  const handlePointerUp = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!brushRange) {
        return;
      }
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      const [a, b] = brushRange;
      setBrushRange(undefined);
      const selStart = Math.min(a, b);
      const selEnd = Math.max(a, b);
      if (selEnd - selStart < 0.015) {
        return;
      }
      applyZoomRange(zoomStart + selStart * zoomSpan, zoomStart + selEnd * zoomSpan);
    },
    [applyZoomRange, brushRange, zoomSpan, zoomStart],
  );

  return {
    timelineRef,
    zoomStart,
    zoomEnd,
    isZoomed,
    brushRange,
    fromInput,
    toInput,
    setFromInput,
    setToInput,
    applyTimeInputs,
    zoomByFactor,
    zoomToRange: applyZoomRange,
    resetZoom,
    projectSpan,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
  };
}
