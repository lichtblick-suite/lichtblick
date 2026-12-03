// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { RangeEntry } from "./RangeEntry";
import { ChunkPosition, RawResult } from "./types";

function rawMessage(sec: number, byteLength: number): RawResult {
  return {
    type: "message-event",
    msgEvent: {
      topic: "/a",
      schemaName: "pkg/Msg",
      receiveTime: { sec, nsec: 0 },
      publishTime: { sec, nsec: 0 },
      message: new Uint8Array(byteLength).fill(sec % 256),
      sizeInBytes: byteLength,
    },
  };
}

const stamp: RawResult = { type: "stamp", stamp: { sec: 9, nsec: 0 } };

/** Reads from `position` until nothing more is available; returns the results and the new position. */
function drain(entry: RangeEntry, position: ChunkPosition) {
  const results: RawResult[] = [];
  let current = position;
  for (;;) {
    const read = entry.readAt(current);
    if (read == undefined) {
      return { results, position: current };
    }
    results.push(read.result);
    current = read.next;
  }
}

describe("RangeEntry", () => {
  it("should seal a chunk once its message bytes reach the target size", () => {
    // Given
    const entry = new RangeEntry("/a", 100);

    // When
    for (let sec = 0; sec < 10; sec++) {
      entry.append(rawMessage(sec, 40));
    }

    // Then: 40 + 40 fits, a third message would exceed 100, so every chunk holds two messages
    expect(entry.chunkCount()).toBe(5);
    for (let index = 0; index < 5; index++) {
      expect(entry.chunkAt(index)!.length()).toBe(2);
    }
  });

  it("should put a message larger than the target into a chunk of its own", () => {
    // Given
    const entry = new RangeEntry("/a", 100);

    // When
    entry.append(rawMessage(1, 10));
    entry.append(rawMessage(2, 500));
    entry.append(rawMessage(3, 10));
    entry.finish();

    // Then
    expect([0, 1, 2].map((index) => entry.chunkAt(index)!.length())).toEqual([1, 1, 1]);
  });

  it("should return every result in order across chunks", () => {
    // Given
    const entry = new RangeEntry("/a", 100);
    const items = [rawMessage(1, 60), stamp, rawMessage(2, 60), rawMessage(3, 60), stamp];

    // When
    for (const item of items) {
      entry.append(item);
    }
    entry.finish();

    // Then
    expect(drain(entry, { chunk: 0, item: 0 }).results).toEqual(items);
  });

  it("should let a reader follow the entry while it is loading and its chunks get sealed", () => {
    // Given
    const entry = new RangeEntry("/a", 100);
    entry.append(rawMessage(1, 30));
    const first = drain(entry, { chunk: 0, item: 0 });

    // When: the open chunk the reader is in gets sealed and new chunks follow
    entry.append(rawMessage(2, 80));
    entry.append(rawMessage(3, 30));
    const second = drain(entry, first.position);
    entry.append(rawMessage(4, 30));
    entry.finish();
    const third = drain(entry, second.position);

    // Then
    expect([...first.results, ...second.results, ...third.results]).toEqual(
      [1, 2, 3, 4].map((sec) => rawMessage(sec, sec === 2 ? 80 : 30)),
    );
  });

  it("should return nothing past the end of a finished entry", () => {
    // Given
    const entry = new RangeEntry("/a", 100);
    entry.append(rawMessage(1, 10));
    entry.finish();

    // When
    const { position } = drain(entry, { chunk: 0, item: 0 });

    // Then
    expect(entry.readAt(position)).toBeUndefined();
    expect(entry.status()).toBe("complete");
  });

  it("should keep what was read and the error when the read fails", () => {
    // Given
    const entry = new RangeEntry("/a", 100);
    entry.append(rawMessage(1, 10));
    const error = new Error("broken file");

    // When
    entry.fail(error);

    // Then
    expect(entry.status()).toBe("failed");
    expect(entry.error()).toBe(error);
    expect(drain(entry, { chunk: 0, item: 0 }).results).toHaveLength(1);
  });

  it("should not accept results after it finished", () => {
    // Given
    const entry = new RangeEntry("/a", 100);
    entry.finish();

    // When
    const append = () => {
      entry.append(rawMessage(1, 10));
    };

    // Then
    expect(append).toThrow("complete");
  });

  it("should grow its byte size with appended and sealed chunks", () => {
    // Given
    const entry = new RangeEntry("/a", 100);

    // When
    entry.append(rawMessage(1, 50));
    const whileOpen = entry.byteSize();
    entry.append(rawMessage(2, 50));
    const afterSeal = entry.byteSize();

    // Then
    expect(whileOpen).toBe(50);
    expect(afterSeal).toBeGreaterThanOrEqual(100);
  });

  it("should count references and refuse to release more than acquired", () => {
    // Given
    const entry = new RangeEntry("/a");

    // When
    entry.acquire();
    entry.acquire();
    const afterRelease = entry.release();

    // Then
    expect(afterRelease).toBe(1);
    expect(entry.refCount()).toBe(1);
    entry.release();
    expect(() => entry.release()).toThrow("released more often");
  });
});
