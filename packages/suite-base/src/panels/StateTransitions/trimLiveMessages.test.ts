// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Time } from "@lichtblick/rostime";
import { MessageEvent } from "@lichtblick/suite-base/players/types";
import MessageEventBuilder from "@lichtblick/suite-base/testing/builders/MessageEventBuilder";

import { trimLiveMessages } from "./trimLiveMessages";

const getReceiveTime = (messageEvent: MessageEvent) => messageEvent.receiveTime;
const getTimestamps = [getReceiveTime];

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
      getTimestamps,
    });

    expect(result).toBe(messages);
  });

  it("returns the same array when everything is inside the range", () => {
    const messages = buildMessages(4);

    const result = trimLiveMessages(messages, {
      xAxisRange: 10,
      maxCount,
      getTimestamps,
    });

    expect(result).toBe(messages);
  });

  it("keeps the messages inside the range and the last one before it", () => {
    const messages = buildMessages(20);

    const result = trimLiveMessages(messages, {
      xAxisRange: 5,
      maxCount,
      getTimestamps,
    });

    // Newest is 19, the range starts at 14, so 13 is the one before it.
    expect(seconds(result)).toEqual([13, 14, 15, 16, 17, 18, 19]);
  });

  it("keeps a message exactly on the range start without one before it", () => {
    const messages = buildMessages(11);

    const result = trimLiveMessages(messages, {
      xAxisRange: 10,
      maxCount,
      getTimestamps,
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
      getTimestamps,
    });

    expect(seconds(result)).toEqual([1, 100]);
  });

  it("keeps a single message", () => {
    const messages = buildMessages(1);

    const result = trimLiveMessages(messages, {
      xAxisRange: 0,
      maxCount,
      getTimestamps,
    });

    expect(result).toBe(messages);
  });

  it("does not mutate its input", () => {
    const messages = buildMessages(20);
    const copy = [...messages];

    trimLiveMessages(messages, { xAxisRange: 5, maxCount, getTimestamps });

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
      getTimestamps,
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
      getTimestamps,
    });

    expect(seconds(result)).toEqual([15, 16, 17, 18, 19]);
  });

  it("caps the count even when the range holds more messages", () => {
    const messages = buildMessages(20);

    const result = trimLiveMessages(messages, {
      xAxisRange: 100,
      maxCount: 5,
      getTimestamps,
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
      getTimestamps,
    });

    expect(seconds(result)).toEqual([15, 16, 17, 18, 19]);
  });

  it("measures a header stamp path against the receive time of the newest message", () => {
    const messages = buildMessages(20);
    // Header stamps run 100 s ahead, but the spacing is the same.
    const headerStamp = (messageEvent: MessageEvent) => ({
      sec: messageEvent.receiveTime.sec + 100,
      nsec: 0,
    });

    const result = trimLiveMessages(messages, {
      xAxisRange: 5,
      maxCount,
      getTimestamps: [headerStamp],
    });

    // The window is [14, 19] in receive time, every header is later than that.
    expect(seconds(result)).toEqual(seconds(messages));
  });

  it("keeps a visible header stamp that is ahead of the clock", () => {
    // Receive times 100, 105, 110, 119 with header stamps 10 s ahead: the window is [114, 119].
    const receive = [100, 105, 110, 119];
    const messages = receive.map((sec) =>
      MessageEventBuilder.messageEvent({
        receiveTime: { sec, nsec: 0 },
        message: { header: { stamp: { sec: sec + 10, nsec: 0 } } },
      }),
    );
    const headerStamp = (messageEvent: MessageEvent) =>
      (messageEvent.message as { header: { stamp: Time } }).header.stamp;

    const result = trimLiveMessages(messages, {
      xAxisRange: 5,
      maxCount,
      getTimestamps: [headerStamp],
    });

    // Header 115 (received at 105) is inside the window, header 110 is the one before it.
    expect(seconds(result)).toEqual(receive);
  });

  it("keeps what each timestamp method still shows", () => {
    // Receive times 100..103 are all in the window [98, 103]. Header stamps 0, 1, 100, 101 are not.
    const stamps = [0, 1, 100, 101];
    const messages = stamps.map((stamp, i) =>
      MessageEventBuilder.messageEvent({
        receiveTime: { sec: 100 + i, nsec: 0 },
        message: { header: { stamp: { sec: stamp, nsec: 0 } } },
      }),
    );
    const headerStamp = (messageEvent: MessageEvent) =>
      (messageEvent.message as { header: { stamp: Time } }).header.stamp;

    const result = trimLiveMessages(messages, {
      xAxisRange: 5,
      maxCount,
      getTimestamps: [getReceiveTime, headerStamp],
    });

    expect(seconds(result)).toEqual([100, 101, 102, 103]);
  });

  it("keeps the longer history when one method needs more", () => {
    const messages = buildMessages(20);
    const ahead = (messageEvent: MessageEvent) => ({
      sec: messageEvent.receiveTime.sec + 5,
      nsec: 0,
    });

    const result = trimLiveMessages(messages, {
      xAxisRange: 5,
      maxCount,
      getTimestamps: [getReceiveTime, ahead],
    });

    // Receive time needs 13..19. A timestamp 5 s ahead is visible from 9, so it needs 8..19.
    expect(seconds(result)).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  });

  it("applies only the count cap when there is no timestamp getter", () => {
    const messages = buildMessages(20);

    const result = trimLiveMessages(messages, {
      xAxisRange: 5,
      maxCount: 5,
      getTimestamps: [],
    });

    expect(seconds(result)).toEqual([15, 16, 17, 18, 19]);
  });
});
