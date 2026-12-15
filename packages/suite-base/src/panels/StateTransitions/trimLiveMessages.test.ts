// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { MessageEvent } from "@lichtblick/suite-base/players/types";
import MessageEventBuilder from "@lichtblick/suite-base/testing/builders/MessageEventBuilder";

import { trimLiveMessages } from "./trimLiveMessages";

const getTimestamp = (messageEvent: MessageEvent) => messageEvent.receiveTime;

// One message per second, at seconds 0..count-1.
function buildMessages(count: number): MessageEvent[] {
  return Array.from({ length: count }, (_, sec) =>
    MessageEventBuilder.messageEvent({ receiveTime: { sec, nsec: 0 } }),
  );
}

function seconds(messages: readonly MessageEvent[]): number[] {
  return messages.map(({ receiveTime }) => receiveTime.sec);
}

describe("trimLiveMessages", () => {
  const maxCount = 1000;

  it("returns an empty input as is", () => {
    const messages: MessageEvent[] = [];

    const result = trimLiveMessages(messages, {
      xAxisRange: 5,
      maxCount,
      getTimestamp,
    });

    expect(result).toBe(messages);
  });

  it("returns the same array when everything is inside the range", () => {
    const messages = buildMessages(4);

    const result = trimLiveMessages(messages, {
      xAxisRange: 10,
      maxCount,
      getTimestamp,
    });

    expect(result).toBe(messages);
  });

  it("keeps the messages inside the range and the last one before it", () => {
    const messages = buildMessages(20);

    const result = trimLiveMessages(messages, {
      xAxisRange: 5,
      maxCount,
      getTimestamp,
    });

    // Newest is 19, the range starts at 14, so 13 is the one before it.
    expect(seconds(result)).toEqual([13, 14, 15, 16, 17, 18, 19]);
  });

  it("keeps a message exactly on the range start without one before it", () => {
    const messages = buildMessages(11);

    const result = trimLiveMessages(messages, {
      xAxisRange: 10,
      maxCount,
      getTimestamp,
    });

    expect(result).toBe(messages);
  });

  it("keeps the newest and the one before it when all others are too old", () => {
    const messages = [
      MessageEventBuilder.messageEvent({ receiveTime: { sec: 0, nsec: 0 } }),
      MessageEventBuilder.messageEvent({ receiveTime: { sec: 1, nsec: 0 } }),
      MessageEventBuilder.messageEvent({ receiveTime: { sec: 100, nsec: 0 } }),
    ];

    const result = trimLiveMessages(messages, {
      xAxisRange: 5,
      maxCount,
      getTimestamp,
    });

    expect(seconds(result)).toEqual([1, 100]);
  });

  it("keeps a single message", () => {
    const messages = buildMessages(1);

    const result = trimLiveMessages(messages, {
      xAxisRange: 0,
      maxCount,
      getTimestamp,
    });

    expect(result).toBe(messages);
  });

  it("does not mutate its input", () => {
    const messages = buildMessages(20);
    const copy = [...messages];

    trimLiveMessages(messages, { xAxisRange: 5, maxCount, getTimestamp });

    expect(messages).toEqual(copy);
  });

  it("counts sub-second differences", () => {
    const messages = [
      MessageEventBuilder.messageEvent({ receiveTime: { sec: 10, nsec: 0 } }),
      MessageEventBuilder.messageEvent({
        receiveTime: { sec: 10, nsec: 400_000_000 },
      }),
      MessageEventBuilder.messageEvent({
        receiveTime: { sec: 10, nsec: 800_000_000 },
      }),
      MessageEventBuilder.messageEvent({ receiveTime: { sec: 11, nsec: 0 } }),
    ];

    const result = trimLiveMessages(messages, {
      xAxisRange: 0.5,
      maxCount,
      getTimestamp,
    });

    // Range starts at 10.5, so 10.4 is the one before it.
    expect(result.map(({ receiveTime }) => receiveTime.nsec)).toEqual([
      400_000_000, 800_000_000, 0,
    ]);
  });

  it("caps the count when there is no range", () => {
    const messages = buildMessages(20);

    const result = trimLiveMessages(messages, {
      xAxisRange: undefined,
      maxCount: 5,
      getTimestamp,
    });

    expect(seconds(result)).toEqual([15, 16, 17, 18, 19]);
  });

  it("caps the count even when the range holds more messages", () => {
    const messages = buildMessages(20);

    const result = trimLiveMessages(messages, {
      xAxisRange: 100,
      maxCount: 5,
      getTimestamp,
    });

    expect(seconds(result)).toEqual([15, 16, 17, 18, 19]);
  });

  it.each([
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ])("ignores the invalid range %s and only caps the count", (xAxisRange) => {
    const messages = buildMessages(20);

    const result = trimLiveMessages(messages, {
      xAxisRange,
      maxCount: 5,
      getTimestamp,
    });

    expect(seconds(result)).toEqual([15, 16, 17, 18, 19]);
  });

  it("uses the given timestamp, not the receive time", () => {
    const messages = buildMessages(20);
    // Header stamps run 100 s ahead, but the spacing is the same.
    const headerStamp = (messageEvent: MessageEvent) => ({
      sec: messageEvent.receiveTime.sec + 100,
      nsec: 0,
    });

    const result = trimLiveMessages(messages, {
      xAxisRange: 5,
      maxCount,
      getTimestamp: headerStamp,
    });

    expect(seconds(result)).toEqual([13, 14, 15, 16, 17, 18, 19]);
  });
});
