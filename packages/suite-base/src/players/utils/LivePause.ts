// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Time } from "@lichtblick/rostime";

/**
 * Pause state of a live player (`pauseLive` capability). While paused, live players discard
 * incoming messages and emit a current time that is frozen at the first time emitted after pausing.
 */
export class LivePause {
  #isPaused = false;
  #pausedTime?: Time;

  public isPaused(): boolean {
    return this.#isPaused;
  }

  /** Returns false if already paused. */
  public pause(): boolean {
    if (this.#isPaused) {
      return false;
    }
    this.#isPaused = true;
    return true;
  }

  /** Returns false if not paused. */
  public resume(): boolean {
    if (!this.#isPaused) {
      return false;
    }
    this.#isPaused = false;
    this.#pausedTime = undefined;
    return true;
  }

  /** Returns the time frozen by `currentTime` since pausing, if any. */
  public frozenTime(): Time | undefined {
    return this.#pausedTime;
  }

  /** Returns the live time, or while paused, the live time passed in the first call after pausing. */
  public currentTime(liveTime: Time): Time {
    if (!this.#isPaused) {
      return liveTime;
    }
    this.#pausedTime ??= liveTime;
    return this.#pausedTime;
  }
}
