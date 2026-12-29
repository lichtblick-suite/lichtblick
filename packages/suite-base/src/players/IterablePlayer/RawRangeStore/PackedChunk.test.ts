// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import RawResultBuilder from "@lichtblick/suite-base/testing/builders/RawResultBuilder";

import { OpenChunk, PackedChunk } from "./PackedChunk";
import { OPEN_CHUNK_MESSAGE_OVERHEAD_BYTES } from "./constants";
import { ChunkView, RawResult } from "./types";

function pack(items: RawResult[]): PackedChunk {
  const open = new OpenChunk();
  for (const item of items) {
    open.append(item);
  }
  return open.seal();
}

function readAll(chunk: ChunkView): RawResult[] {
  return Array.from({ length: chunk.length() }, (_, position) => chunk.resultAt(position));
}

function eventOf(result: RawResult) {
  if (result.type !== "message-event") {
    throw new Error("expected a message event");
  }
  return result.msgEvent;
}

function bytesOf(result: RawResult): Uint8Array {
  return eventOf(result).message;
}

describe("PackedChunk", () => {
  it("should return every message with the same fields and bytes it was built from", () => {
    // Given
    const items = [
      RawResultBuilder.message({
        receiveTime: { sec: 1, nsec: 7 },
        publishTime: { sec: 1, nsec: 3 },
      }),
      RawResultBuilder.message({
        message: new Uint8Array(),
        schemaName: "pkg/Other",
        sizeInBytes: 99,
      }),
      RawResultBuilder.message({ message: new Uint8Array([4, 5]) }),
    ];

    // When
    const chunk = pack(items);

    // Then
    expect(chunk.length()).toBe(3);
    expect(readAll(chunk)).toEqual(items);
  });

  it("should leave out the publish time of a message that had none", () => {
    // Given
    const chunk = pack([RawResultBuilder.message({ publishTime: undefined })]);

    // When
    const result = chunk.resultAt(0);

    // Then
    expect(eventOf(result)).not.toHaveProperty("publishTime");
  });

  it("should keep alerts and stamps at their position between messages", () => {
    // Given
    const alert = RawResultBuilder.alert();
    const stamp = RawResultBuilder.stamp(9);
    const items = [
      alert,
      RawResultBuilder.messageAt(1),
      stamp,
      RawResultBuilder.messageAt(2),
      alert,
    ];

    // When
    const chunk = pack(items);

    // Then
    expect(readAll(chunk)).toEqual(items);
    expect(chunk.resultAt(0)).toBe(alert);
    expect(chunk.resultAt(2)).toBe(stamp);
  });

  it("should give each read its own compact copy of the bytes", () => {
    // Given
    const chunk = pack([RawResultBuilder.messageAt(1, 2), RawResultBuilder.messageAt(2, 3)]);

    // When
    const first = bytesOf(chunk.resultAt(1));
    const second = bytesOf(chunk.resultAt(1));
    first[0] = 42;

    // Then
    expect(second).toEqual(new Uint8Array([2, 2, 2]));
    expect(first.byteOffset).toBe(0);
    expect(first.buffer.byteLength).toBe(3);
  });

  it("should not change when the source buffers change after packing", () => {
    // Given
    const item = RawResultBuilder.messageAt(1);
    const chunk = pack([item]);

    // When
    bytesOf(item)[0] = 42;

    // Then
    expect(chunk.resultAt(0)).toEqual(RawResultBuilder.messageAt(1));
  });

  it("should count message bytes and index arrays in its size", () => {
    // Given
    const chunk = pack([
      RawResultBuilder.messageAt(1, 100),
      RawResultBuilder.alert(),
      RawResultBuilder.messageAt(2, 1),
    ]);

    // When
    const size = chunk.byteSize();

    // Then
    expect(size).toBeGreaterThan(101);
    expect(size).toBeLessThan(101 + 2 * 64);
  });

  it.each([-1, 2, 0.5])("should refuse to read position %p", (position) => {
    // Given
    const chunk = pack([RawResultBuilder.messageAt(1), RawResultBuilder.stamp(2)]);

    // When
    const read = () => chunk.resultAt(position);

    // Then
    expect(read).toThrow(RangeError);
  });
});

describe("OpenChunk", () => {
  it("should hand the source buffer to the first reader and copies to later ones", () => {
    // Given
    const open = new OpenChunk();
    const item = RawResultBuilder.messageAt(1);
    open.append(item);

    // When
    const first = bytesOf(open.resultAt(0));
    first[0] = 42;
    const second = bytesOf(open.resultAt(0));

    // Then
    expect(first).toBe(bytesOf(item));
    expect(second).toEqual(bytesOf(RawResultBuilder.messageAt(1)));
    expect(readAll(open.seal())).toEqual([RawResultBuilder.messageAt(1)]);
  });

  it("should give the first reader a compact copy of a view into a larger buffer", () => {
    // Given
    const open = new OpenChunk();
    const view = new Uint8Array(100).fill(7).subarray(10, 12);
    open.append(RawResultBuilder.message({ message: view }));

    // When
    const first = bytesOf(open.resultAt(0));

    // Then
    expect(first).toEqual(new Uint8Array([7, 7]));
    expect(first.buffer.byteLength).toBe(2);
  });

  it("should keep its bytes when the first reader transfers the buffer away", () => {
    // Given
    const open = new OpenChunk();
    open.append(RawResultBuilder.messageAt(1));
    const first = bytesOf(open.resultAt(0));

    // When
    structuredClone(first.buffer, { transfer: [first.buffer] });

    // Then
    expect(first.byteLength).toBe(0);
    expect(open.resultAt(0)).toEqual(RawResultBuilder.messageAt(1));
  });

  it("should give each read its own time objects", () => {
    // Given
    const open = new OpenChunk();
    open.append(RawResultBuilder.messageAt(1));
    const first = open.resultAt(0);

    // When
    if (first.type === "message-event") {
      first.msgEvent.receiveTime.sec = 99;
      first.msgEvent.publishTime!.sec = 99;
    }

    // Then
    expect(open.resultAt(0)).toEqual(RawResultBuilder.messageAt(1));
  });

  it("should count messages and message bytes but not alerts", () => {
    // Given
    const open = new OpenChunk();

    // When
    open.append(RawResultBuilder.messageAt(1, 3));
    open.append(RawResultBuilder.alert());
    open.append(RawResultBuilder.messageAt(2, 1));

    // Then
    expect(open.length()).toBe(3);
    expect(open.messageCount()).toBe(2);
    expect(open.messageBytes()).toBe(4);
  });

  it("should include the cost of unpacked messages in its size", () => {
    // Given
    const open = new OpenChunk();
    const empty = open.byteSize();

    // When
    open.append(RawResultBuilder.messageAt(1, 10));
    open.append(RawResultBuilder.messageAt(2, 10));

    // Then: the copy fits the initial buffer, so the source buffers and the overhead add up
    expect(open.byteSize() - empty).toBe(2 * 10 + 2 * OPEN_CHUNK_MESSAGE_OVERHEAD_BYTES);
  });

  it("should refuse to read past its end", () => {
    // Given
    const open = new OpenChunk();
    open.append(RawResultBuilder.messageAt(1));

    // When
    const read = () => open.resultAt(1);

    // Then
    expect(read).toThrow(RangeError);
  });

  it("should not expose a message when buffer growth fails during append", () => {
    // Given
    const open = new OpenChunk();
    open.append(RawResultBuilder.messageAt(1, 4));
    const oversized = RawResultBuilder.messageAt(2, 70 * 1024);
    const spy = jest.spyOn(globalThis, "Uint8Array").mockImplementationOnce(() => {
      throw new RangeError("allocation failed");
    });

    // When
    try {
      expect(() => {
        open.append(oversized);
      }).toThrow(RangeError);
    } finally {
      spy.mockRestore();
    }

    // Then
    expect(open.length()).toBe(1);
    expect(open.messageCount()).toBe(1);
    expect(open.resultAt(0)).toEqual(RawResultBuilder.messageAt(1, 4));
  });
});
