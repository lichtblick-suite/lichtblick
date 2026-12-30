// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { PlayerPresence } from "@lichtblick/suite-base/players/types";
import { LivePause } from "@lichtblick/suite-base/players/utils/LivePause";
import { LIVE_EMIT_INTERVAL_MS } from "@lichtblick/suite-base/players/utils/constants";

/**
 * Emits the state of a live player again after `LIVE_EMIT_INTERVAL_MS`, so its current time keeps
 * moving even when no messages arrive. Nothing is scheduled while disconnected, since no new data
 * arrives, or while paused, since the time is frozen.
 */
export class LiveEmitTimer {
  readonly #emit: () => void;
  readonly #livePause: LivePause;
  #timeout?: ReturnType<typeof setTimeout>;

  public constructor({ emit, livePause }: { emit: () => void; livePause: LivePause }) {
    this.#emit = emit;
    this.#livePause = livePause;
  }

  /** Replaces any pending emit, scheduling a new one only while connected and not paused. */
  public schedule(presence: PlayerPresence): void {
    this.cancel();
    if (presence !== PlayerPresence.PRESENT || this.#livePause.isPaused()) {
      return;
    }
    this.#timeout = setTimeout(this.#emit, LIVE_EMIT_INTERVAL_MS);
  }

  public cancel(): void {
    if (this.#timeout != undefined) {
      clearTimeout(this.#timeout);
      this.#timeout = undefined;
    }
  }
}
