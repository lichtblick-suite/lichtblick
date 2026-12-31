// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import RosTimeBuilder from "@lichtblick/suite-base/testing/builders/RosTimeBuilder";

import { LivePause } from "./LivePause";

describe("LivePause", () => {
  describe("currentTime", () => {
    it("should return the live time when not paused", () => {
      // Given
      const livePause = new LivePause();
      const liveTime = RosTimeBuilder.time();

      // When
      const result = livePause.currentTime(liveTime);

      // Then
      expect(result).toEqual(liveTime);
    });

    it("should freeze the time at the first call after pausing", () => {
      // Given
      const livePause = new LivePause();
      const pausedTime = RosTimeBuilder.time({ sec: 10 });
      livePause.pause();
      livePause.currentTime(pausedTime);

      // When
      const result = livePause.currentTime(RosTimeBuilder.time({ sec: 20 }));

      // Then
      expect(result).toEqual(pausedTime);
    });

    it("should freeze the time passed when pausing", () => {
      // Given
      const livePause = new LivePause();
      const pausedTime = RosTimeBuilder.time({ sec: 10 });
      livePause.pause(pausedTime);

      // When
      const result = livePause.currentTime(RosTimeBuilder.time({ sec: 5 }));

      // Then
      expect(result).toEqual(pausedTime);
    });

    it("should return the live time again after resuming", () => {
      // Given
      const livePause = new LivePause();
      livePause.pause();
      livePause.currentTime(RosTimeBuilder.time({ sec: 10 }));
      livePause.resume();
      const liveTime = RosTimeBuilder.time({ sec: 20 });

      // When
      const result = livePause.currentTime(liveTime);

      // Then
      expect(result).toEqual(liveTime);
    });

    it("should freeze a new time when paused again after resuming", () => {
      // Given
      const livePause = new LivePause();
      livePause.pause();
      livePause.currentTime(RosTimeBuilder.time({ sec: 10 }));
      livePause.resume();
      livePause.pause();
      const secondPausedTime = RosTimeBuilder.time({ sec: 20 });

      // When
      const result = livePause.currentTime(secondPausedTime);

      // Then
      expect(result).toEqual(secondPausedTime);
    });
  });

  describe("pause", () => {
    it("should report no change when already paused", () => {
      // Given
      const livePause = new LivePause();
      livePause.pause();

      // When
      const changed = livePause.pause();

      // Then
      expect(changed).toBe(false);
    });
  });

  describe("resume", () => {
    it("should report no change when not paused", () => {
      // Given
      const livePause = new LivePause();

      // When
      const changed = livePause.resume();

      // Then
      expect(changed).toBe(false);
    });
  });
});
