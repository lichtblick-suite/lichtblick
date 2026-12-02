// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Immutable } from "@lichtblick/suite";
import {
  DEFAULT_PLAYHEAD_POSITION,
  DEFAULT_SLIDING_WINDOW_SECONDS,
} from "@lichtblick/suite-base/panels/Plot/constants";
import { SlidingWindow } from "@lichtblick/suite-base/panels/Plot/types";
import { PlotConfig, PlotTimeWindowMode } from "@lichtblick/suite-base/panels/Plot/utils/config";
import { Bounds1D } from "@lichtblick/suite-base/types/Bounds";

/**
 * Layouts saved before the time window setting existed followed the playback whenever a window
 * size was set, so the mode is inferred from it when missing.
 */
export function getTimeWindowMode(
  config: Immutable<Pick<PlotConfig, "timeWindowMode" | "followingViewWidth">>,
): PlotTimeWindowMode {
  return config.timeWindowMode ?? (config.followingViewWidth != undefined ? "sliding" : "fixed");
}

export function isValidWindowSize(size: number): boolean {
  return Number.isFinite(size) && size > 0;
}

/** The sliding window followed by the x-axis, or undefined when the x-axis has a fixed range. */
export function getSlidingWindow(
  config: Immutable<
    Pick<PlotConfig, "xAxisVal" | "timeWindowMode" | "followingViewWidth" | "playheadPosition">
  >,
): SlidingWindow | undefined {
  if (config.xAxisVal !== "timestamp" || getTimeWindowMode(config) !== "sliding") {
    return undefined;
  }

  const { followingViewWidth } = config;
  return {
    size:
      followingViewWidth != undefined && isValidWindowSize(followingViewWidth)
        ? followingViewWidth
        : DEFAULT_SLIDING_WINDOW_SECONDS,
    playheadPosition: config.playheadPosition ?? DEFAULT_PLAYHEAD_POSITION,
  };
}

/** X-axis bounds of a sliding window placed at the playback time. */
export function getSlidingWindowBounds(
  currentSeconds: number,
  { size, playheadPosition }: Immutable<SlidingWindow>,
): Bounds1D {
  const max = playheadPosition === "center" ? currentSeconds + size / 2 : currentSeconds;
  return { min: max - size, max };
}
