// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import {
  DEFAULT_PLAYHEAD_POSITION,
  DEFAULT_SLIDING_WINDOW_SECONDS,
} from "@lichtblick/suite-base/panels/Plot/constants";

import { getSlidingWindow } from "./timeWindow";

type TimeWindowConfig = Parameters<typeof getSlidingWindow>[0];

describe("getSlidingWindow", () => {
  it.each<{ description: string; config: TimeWindowConfig }>([
    {
      description: "a non-timestamp x-axis",
      config: { xAxisVal: "index", timeWindowMode: "sliding", followingViewWidth: 5 },
    },
    {
      description: "the fixed mode",
      config: { xAxisVal: "timestamp", timeWindowMode: "fixed", followingViewWidth: 5 },
    },
    {
      description: "a layout saved without a time window mode or window size",
      config: { xAxisVal: "timestamp" },
    },
  ])("should not follow the playback time for $description", ({ config }) => {
    expect(getSlidingWindow(config)).toBeUndefined();
  });

  it.each([
    undefined,
    0,
    -3,
  ])("should use the default window size when the window size is %p", (followingViewWidth) => {
    expect(
      getSlidingWindow({ xAxisVal: "timestamp", timeWindowMode: "sliding", followingViewWidth }),
    ).toEqual({
      size: DEFAULT_SLIDING_WINDOW_SECONDS,
      playheadPosition: DEFAULT_PLAYHEAD_POSITION,
    });
  });
});
