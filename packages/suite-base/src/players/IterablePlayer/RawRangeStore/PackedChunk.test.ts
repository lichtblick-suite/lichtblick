// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { MessageEvent } from "@lichtblick/suite";

import { OpenChunk, PackedChunk } from "./PackedChunk";
import { RawResult } from "./types";

function rawMessage(
  sec: number,
  bytes: number[],
  overrides: Partial<MessageEvent<Uint8Array>> = {},
): RawResult {
  return {
    type: "message-event",
    msgEvent: {
      topic: "/a",
      schemaName: "pkg/Msg",
      receiveTime: { sec, nsec: 7 },
      publishTime: { sec, nsec: 3 },
      message: new Uint8Array(bytes),
      sizeInBytes: bytes.length,
      ...overrides,
    },
  };
}

const alert: RawResult = {
  type: "alert",
  connectionId: 1,
  alert: { severity: "warn", message: "careful" },
};
const stamp: RawResult = { type: "stamp", stamp: { sec: 9, nsec: 0 } };

function pack(items: RawResult[]): PackedChunk {
  const open = new OpenChunk();
  for (const item of items) {
    open.append(item);
  }
  return open.seal();
}

function readAll(chunk: { length(): number; resultAt(position: number): RawResult }) {
  return Array.from({ length: chunk.length() }, (_, position) => chunk.resultAt(position));
}

describe("PackedChunk", () => {
  it("should return every message with the same fields and bytes it was built from", () => {
    // Given
    const items = [
      rawMessage(1, [1, 2, 3]),
      rawMessage(2, [], { schemaName: "pkg/Other", sizeInBytes: 99 }),
      rawMessage(3, [4, 5], { publishTime: undefined }),
    ];

    // When
    const chunk = pack(items);

    // Then
    expect(chunk.length()).toBe(3);
    expect(readAll(chunk)).toEqual(items);
  });

  it("should keep alerts and stamps at their position between messages", () => {
    // Given
    const items = [alert, rawMessage(1, [1]), stamp, rawMessage(2, [2]), alert];

    // When
    const chunk = pack(items);

    // Then
    expect(readAll(chunk)).toEqual(items);
    expect(chunk.resultAt(0)).toBe(alert);
    expect(chunk.resultAt(2)).toBe(stamp);
  });

  it("should give each read its own compact copy of the bytes", () => {
    // Given
    const chunk = pack([rawMessage(1, [1, 2]), rawMessage(2, [3, 4, 5])]);

    // When
    const first = chunk.resultAt(1);
    const second = chunk.resultAt(1);
    if (first.type !== "message-event" || second.type !== "message-event") {
      throw new Error("expected message events");
    }
    first.msgEvent.message[0] = 42;

    // Then
    expect(second.msgEvent.message).toEqual(new Uint8Array([3, 4, 5]));
    expect(first.msgEvent.message.byteOffset).toBe(0);
    expect(first.msgEvent.message.buffer.byteLength).toBe(3);
  });

  it("should not change when the source buffers change after packing", () => {
    // Given
    const item = rawMessage(1, [1, 2, 3]);
    const chunk = pack([item]);

    // When
    if (item.type === "message-event") {
      item.msgEvent.message[0] = 42;
    }

    // Then
    expect(chunk.resultAt(0)).toEqual(rawMessage(1, [1, 2, 3]));
  });

  it("should count message bytes and index arrays in its size", () => {
    // Given
    const chunk = pack([rawMessage(1, Array<number>(100).fill(1)), alert, rawMessage(2, [1])]);

    // When
    const size = chunk.byteSize();

    // Then
    expect(size).toBeGreaterThan(101);
    expect(size).toBeLessThan(101 + 2 * 64);
  });
});

describe("OpenChunk", () => {
  it("should give each read its own copy while still open", () => {
    // Given
    const open = new OpenChunk();
    const item = rawMessage(1, [1, 2]);
    open.append(item);

    // When
    const read = open.resultAt(0);
    if (read.type === "message-event") {
      read.msgEvent.message[0] = 42;
    }

    // Then
    expect(open.resultAt(0)).toEqual(rawMessage(1, [1, 2]));
    expect(read).not.toBe(item);
  });

  it("should count messages and message bytes but not alerts", () => {
    // Given
    const open = new OpenChunk();

    // When
    open.append(rawMessage(1, [1, 2, 3]));
    open.append(alert);
    open.append(rawMessage(2, [4]));

    // Then
    expect(open.length()).toBe(3);
    expect(open.messageCount()).toBe(2);
    expect(open.messageBytes()).toBe(4);
  });
});
