// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { add, fromSec, isLessThan, Time } from "@lichtblick/rostime";
import { MessageEvent } from "@lichtblick/suite-base/players/types";

type TrimLiveMessagesOptions = {
  /** Seconds of history the panel shows. Without it only `maxCount` applies. */
  xAxisRange: number | undefined;
  /** Hard upper bound of kept messages. */
  maxCount: number;
  getTimestamp: (messageEvent: MessageEvent) => Time;
};

/**
 * Drops live messages the panel can no longer show: the ones older than `xAxisRange` before the
 * newest message, except the last of them, so the first state still starts at the left edge.
 * Returns the same array when there is nothing to drop.
 */
export function trimLiveMessages(
  messages: readonly MessageEvent[],
  { xAxisRange, maxCount, getTimestamp }: TrimLiveMessagesOptions,
): readonly MessageEvent[] {
  const newest = messages[messages.length - 1];
  if (newest == undefined) {
    return messages;
  }

  let start = Math.max(0, messages.length - maxCount);

  if (xAxisRange != undefined && Number.isFinite(xAxisRange) && xAxisRange >= 0) {
    const range = fromSec(xAxisRange);
    const newestTime = getTimestamp(newest);
    let firstInRange = start;
    while (
      firstInRange < messages.length - 1 &&
      isLessThan(add(getTimestamp(messages[firstInRange]!), range), newestTime)
    ) {
      firstInRange++;
    }
    start = Math.max(start, firstInRange - 1);
  }

  return start === 0 ? messages : messages.slice(start);
}
