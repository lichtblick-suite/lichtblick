// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { add, fromSec, isLessThan, Time } from "@lichtblick/rostime";
import { MessageEvent } from "@lichtblick/suite-base/players/types";

type TrimLiveMessagesOptions = {
  /** Seconds of history the panel shows. Without it only `maxCount` applies. */
  xAxisRange: number | undefined;
  /** Hard upper bound of kept messages. */
  maxCount: number;
  /**
   * One getter per timestamp method the panel's paths use on this topic. A message is kept while
   * any of them still shows it.
   */
  getTimestamps: readonly ((messageEvent: MessageEvent) => Time)[];
};

/**
 * Drops live messages the panel can no longer show: the ones older than `xAxisRange` before the
 * newest receive time (the live player's clock, which the chart's window follows), except the last
 * of them, so the first state still starts at the left edge. Each timestamp method decides on its
 * own; the union is kept. Returns the same array when there is nothing to drop.
 *
 * Known limit: the kept message before the window is not checked against a path's filter, so with
 * a filtered path the first state can start later than the left edge. Memory stays bounded.
 */
export function trimLiveMessages(
  messages: readonly MessageEvent[],
  { xAxisRange, maxCount, getTimestamps }: TrimLiveMessagesOptions,
): readonly MessageEvent[] {
  const newest = messages[messages.length - 1];
  if (newest == undefined) {
    return messages;
  }

  let start = Math.max(0, messages.length - maxCount);

  if (xAxisRange != undefined && Number.isFinite(xAxisRange) && xAxisRange >= 0) {
    const range = fromSec(xAxisRange);
    const anchor = newest.receiveTime;
    let keepFrom = messages.length - 1;
    for (const getTimestamp of getTimestamps) {
      let firstInRange = start;
      while (
        firstInRange < messages.length - 1 &&
        isLessThan(add(getTimestamp(messages[firstInRange]!), range), anchor)
      ) {
        firstInRange++;
      }
      keepFrom = Math.min(keepFrom, Math.max(start, firstInRange - 1));
    }
    start = getTimestamps.length > 0 ? keepFrom : start;
  }

  return start === 0 ? messages : messages.slice(start);
}
