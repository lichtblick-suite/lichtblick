/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { act, renderHook } from "@testing-library/react";

import { useTimelineZoom } from "./useTimelineZoom";

describe("useTimelineZoom", () => {
  // 01:00:00 (3600s) -> 01:10:00 (4200s), 600s total span
  const START_SEC = 3600;
  const END_SEC = 4200;

  it("zooms via editable From/To inputs, projects spans, and resets cleanly", () => {
    // Given
    const { result } = renderHook(() => useTimelineZoom(START_SEC, END_SEC, "session-1"));
    expect(result.current.isZoomed).toBe(false);
    expect(result.current.fromInput).toBe("01:00:00");
    expect(result.current.toInput).toBe("01:10:00");

    // When: zoom to [01:02:30 .. 01:07:30] (0.25 .. 0.75)
    act(() => {
      result.current.setFromInput("01:02:30");
      result.current.setToInput("01:07:30");
    });
    act(() => {
      result.current.applyTimeInputs();
    });

    // Then
    expect(result.current.isZoomed).toBe(true);
    expect(result.current.zoomStart).toBeCloseTo(0.25);
    expect(result.current.zoomEnd).toBeCloseTo(0.75);
    expect(result.current.projectSpan(0.0, 0.1)).toBeUndefined();
    expect(result.current.projectSpan(0.5, 0.75)).toEqual({ left: 50, width: 50 });

    // When: reset zoom
    act(() => {
      result.current.resetZoom();
    });
    expect(result.current.isZoomed).toBe(false);
  });

  it("reverts invalid or inverted time inputs back to current zoom window", () => {
    // Given
    const { result } = renderHook(() => useTimelineZoom(START_SEC, END_SEC, "session-1"));

    // When: invalid format
    act(() => {
      result.current.setFromInput("not-a-time");
    });
    act(() => {
      result.current.applyTimeInputs();
    });
    expect(result.current.fromInput).toBe("01:00:00");

    // When: end <= start
    act(() => {
      result.current.setFromInput("01:08:00");
      result.current.setToInput("01:02:00");
    });
    act(() => {
      result.current.applyTimeInputs();
    });
    expect(result.current.isZoomed).toBe(false);
    expect(result.current.fromInput).toBe("01:00:00");
    expect(result.current.toInput).toBe("01:10:00");
  });

  it("zooms in and out around center via zoomByFactor and resets on resetKey change", () => {
    // Given
    const { result, rerender } = renderHook(
      ({ key }: { key: string }) => useTimelineZoom(START_SEC, END_SEC, key),
      { initialProps: { key: "session-a" } },
    );

    // When: zoom in by 0.5x
    act(() => {
      result.current.zoomByFactor(0.5);
    });
    expect(result.current.zoomStart).toBeCloseTo(0.25);
    expect(result.current.zoomEnd).toBeCloseTo(0.75);

    // When: zoom out by 2x
    act(() => {
      result.current.zoomByFactor(2);
    });
    expect(result.current.isZoomed).toBe(false);

    // When: zoomed in and session changes
    act(() => {
      result.current.zoomByFactor(0.5);
    });
    rerender({ key: "session-b" });
    expect(result.current.isZoomed).toBe(false);
  });

  it("supports pointer brush drag zoom and clamps zoomByFactor near edges", () => {
    // Given
    const { result } = renderHook(() => useTimelineZoom(START_SEC, END_SEC, "session-1"));
    const trackEl = document.createElement("div");
    trackEl.getBoundingClientRect = () =>
      ({ left: 0, width: 200, right: 200, top: 0, bottom: 20, height: 20 }) as DOMRect;
    trackEl.setPointerCapture = jest.fn();
    trackEl.hasPointerCapture = jest.fn().mockReturnValue(true);
    trackEl.releasePointerCapture = jest.fn();
    (result.current.timelineRef as { current: HTMLDivElement }).current = trackEl;

    // When: drag from 40px (0.2) to 160px (0.8)
    act(() => {
      result.current.handlePointerDown({
        button: 0,
        pointerId: 1,
        clientX: 40,
        currentTarget: trackEl,
      } as unknown as React.PointerEvent<HTMLDivElement>);
    });
    act(() => {
      result.current.handlePointerMove({
        clientX: 160,
        currentTarget: trackEl,
      } as unknown as React.PointerEvent<HTMLDivElement>);
    });
    act(() => {
      result.current.handlePointerUp({
        pointerId: 1,
        currentTarget: trackEl,
      } as unknown as React.PointerEvent<HTMLDivElement>);
    });

    // Then
    expect(result.current.zoomStart).toBeCloseTo(0.2);
    expect(result.current.zoomEnd).toBeCloseTo(0.8);

    // When: zoom out near left/right bounds clamps cleanly within [0, 1]
    act(() => {
      result.current.setFromInput("01:00:00");
      result.current.setToInput("01:02:00");
    });
    act(() => {
      result.current.applyTimeInputs();
    });
    act(() => {
      result.current.zoomByFactor(4);
    });
    expect(result.current.zoomStart).toBe(0);

    act(() => {
      result.current.setFromInput("01:08:00");
      result.current.setToInput("01:10:00");
    });
    act(() => {
      result.current.applyTimeInputs();
    });
    act(() => {
      result.current.zoomByFactor(4);
    });
    expect(result.current.zoomEnd).toBe(1);

    // Out-of-bounds range clamps strictly within [0, 1] and syncs input text back
    act(() => {
      result.current.setFromInput("01:10:00");
      result.current.setToInput("01:11:00");
    });
    act(() => {
      result.current.applyTimeInputs();
    });
    expect(result.current.zoomEnd).toBe(1);
    expect(result.current.zoomStart).toBeCloseTo(0.998);
  });
});
