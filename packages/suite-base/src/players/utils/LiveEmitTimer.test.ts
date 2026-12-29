// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { PlayerPresence } from "@lichtblick/suite-base/players/types";

import { LiveEmitTimer } from "./LiveEmitTimer";
import { LivePause } from "./LivePause";
import { LIVE_EMIT_INTERVAL_MS } from "./constants";

describe("LiveEmitTimer", () => {
  let emit: jest.Mock;
  let livePause: LivePause;
  let timer: LiveEmitTimer;

  beforeEach(() => {
    jest.useFakeTimers();
    emit = jest.fn();
    livePause = new LivePause();
    timer = new LiveEmitTimer({ emit, livePause });
  });

  afterEach(() => {
    timer.cancel();
    jest.useRealTimers();
  });

  it("should emit after the interval while connected and not paused", () => {
    // Given
    timer.schedule(PlayerPresence.PRESENT);

    // When
    jest.advanceTimersByTime(LIVE_EMIT_INTERVAL_MS);

    // Then
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it("should not emit while paused", () => {
    // Given
    livePause.pause();
    timer.schedule(PlayerPresence.PRESENT);

    // When
    jest.advanceTimersByTime(LIVE_EMIT_INTERVAL_MS);

    // Then
    expect(emit).not.toHaveBeenCalled();
  });

  it("should not emit while not connected", () => {
    // Given
    timer.schedule(PlayerPresence.RECONNECTING);

    // When
    jest.advanceTimersByTime(LIVE_EMIT_INTERVAL_MS);

    // Then
    expect(emit).not.toHaveBeenCalled();
  });

  it("should not emit at the original deadline after scheduling again", () => {
    // Given
    timer.schedule(PlayerPresence.PRESENT);
    jest.advanceTimersByTime(LIVE_EMIT_INTERVAL_MS / 2);
    timer.schedule(PlayerPresence.PRESENT);

    // When
    jest.advanceTimersByTime(LIVE_EMIT_INTERVAL_MS / 2);

    // Then
    expect(emit).not.toHaveBeenCalled();
  });

  it("should emit once at the new deadline after scheduling again", () => {
    // Given
    timer.schedule(PlayerPresence.PRESENT);
    jest.advanceTimersByTime(LIVE_EMIT_INTERVAL_MS / 2);
    timer.schedule(PlayerPresence.PRESENT);

    // When
    jest.advanceTimersByTime(LIVE_EMIT_INTERVAL_MS);

    // Then
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it("should drop the pending emit when scheduling again after pausing", () => {
    // Given
    timer.schedule(PlayerPresence.PRESENT);
    livePause.pause();

    // When
    timer.schedule(PlayerPresence.PRESENT);
    jest.advanceTimersByTime(LIVE_EMIT_INTERVAL_MS);

    // Then
    expect(emit).not.toHaveBeenCalled();
  });

  it("should drop the pending emit when scheduling again after disconnecting", () => {
    // Given
    timer.schedule(PlayerPresence.PRESENT);

    // When
    timer.schedule(PlayerPresence.RECONNECTING);
    jest.advanceTimersByTime(LIVE_EMIT_INTERVAL_MS);

    // Then
    expect(emit).not.toHaveBeenCalled();
  });

  it("should not emit after cancelling", () => {
    // Given
    timer.schedule(PlayerPresence.PRESENT);

    // When
    timer.cancel();
    jest.advanceTimersByTime(LIVE_EMIT_INTERVAL_MS);

    // Then
    expect(emit).not.toHaveBeenCalled();
  });
});
