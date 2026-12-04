// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import RawResultBuilder from "@lichtblick/suite-base/testing/builders/RawResultBuilder";

import { OpenChunk } from "./PackedChunk";
import { RangeEntry } from "./RangeEntry";
import { OPEN_CHUNK_MESSAGE_OVERHEAD_BYTES } from "./constants";
import { ChunkPosition, RawResult } from "./types";

const message = RawResultBuilder.messageAt;

/** Reads from `position` until nothing more is available; returns the results and the new position. */
function drain(entry: RangeEntry, position: ChunkPosition) {
  const results: RawResult[] = [];
  let current = position;
  for (;;) {
    const read = entry.readAt(current);
    if (read == undefined || read === "evicted") {
      return { results, position: current };
    }
    results.push(read.result);
    current = read.next;
  }
}

describe("RangeEntry", () => {
  it("should seal a chunk once its message bytes reach the target size", () => {
    // Given
    const entry = new RangeEntry("/a", { targetChunkBytes: 100 });

    // When
    for (let sec = 0; sec < 10; sec++) {
      entry.append(message(sec, 40));
    }

    // Then: 40 + 40 fits, a third message would exceed 100, so every chunk holds two messages
    expect(entry.chunkCount()).toBe(5);
    for (let index = 0; index < 5; index++) {
      expect(entry.chunkAt(index)!.length()).toBe(2);
    }
  });

  it("should seal a chunk once it holds the target number of messages", () => {
    // Given
    const entry = new RangeEntry("/a", { targetChunkMessages: 3 });

    // When
    for (let sec = 0; sec < 7; sec++) {
      entry.append(message(sec, 1));
    }

    // Then
    expect([0, 1, 2].map((index) => entry.chunkAt(index)!.length())).toEqual([3, 3, 1]);
  });

  it("should put a message larger than the target into a chunk of its own", () => {
    // Given
    const entry = new RangeEntry("/a", { targetChunkBytes: 100 });

    // When
    entry.append(message(1, 10));
    entry.append(message(2, 500));
    entry.append(message(3, 10));
    entry.finish();

    // Then
    expect([0, 1, 2].map((index) => entry.chunkAt(index)!.length())).toEqual([1, 1, 1]);
  });

  it("should return every result in order across chunks", () => {
    // Given
    const entry = new RangeEntry("/a", { targetChunkBytes: 100 });
    const stamp = RawResultBuilder.stamp(9);
    const items = [message(1, 60), stamp, message(2, 60), message(3, 60), stamp];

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
    const entry = new RangeEntry("/a", { targetChunkBytes: 100 });
    entry.append(message(1, 30));
    const first = drain(entry, { chunk: 0, item: 0 });

    // When: the open chunk the reader is in gets sealed and new chunks follow
    entry.append(message(2, 80));
    entry.append(message(3, 30));
    const second = drain(entry, first.position);
    entry.append(message(4, 30));
    entry.finish();
    const third = drain(entry, second.position);

    // Then
    expect([...first.results, ...second.results, ...third.results]).toEqual([
      message(1, 30),
      message(2, 80),
      message(3, 30),
      message(4, 30),
    ]);
  });

  it("should return nothing past the end of a finished entry", () => {
    // Given
    const entry = new RangeEntry("/a", { targetChunkBytes: 100 });
    entry.append(message(1, 10));
    entry.finish();

    // When
    const { position } = drain(entry, { chunk: 0, item: 0 });

    // Then
    expect(entry.readAt(position)).toBeUndefined();
    expect(entry.status()).toBe("complete");
  });

  it("should finish an entry that received nothing", () => {
    // Given
    const entry = new RangeEntry("/a");

    // When
    entry.finish();

    // Then
    expect(entry.status()).toBe("complete");
    expect(entry.chunkCount()).toBe(0);
    expect(entry.readAt({ chunk: 0, item: 0 })).toBeUndefined();
  });

  it("should keep what was read and the error when the read fails", () => {
    // Given
    const entry = new RangeEntry("/a", { targetChunkBytes: 100 });
    entry.append(message(1, 10));
    const error = new Error("broken file");

    // When
    entry.fail(error);

    // Then
    expect(entry.status()).toBe("failed");
    expect(entry.error()).toBe(error);
    expect(drain(entry, { chunk: 0, item: 0 }).results).toHaveLength(1);
  });

  it("should refuse a message on another topic", () => {
    // Given
    const entry = new RangeEntry("/a");

    // When
    const append = () => {
      entry.append(RawResultBuilder.message({ topic: "/b" }));
    };

    // Then
    expect(append).toThrow("got a message on /b");
  });

  it("should not accept results after it finished", () => {
    // Given
    const entry = new RangeEntry("/a", { targetChunkBytes: 100 });
    entry.finish();

    // When
    const append = () => {
      entry.append(message(1, 10));
    };

    // Then
    expect(append).toThrow("complete");
  });

  it("should count unpacked messages while open and the packed size once sealed", () => {
    // Given
    const entry = new RangeEntry("/a", { targetChunkBytes: 100 });
    const emptyOpenChunk = new OpenChunk().byteSize();

    // When
    entry.append(message(1, 50));
    const whileOpen = entry.byteSize();
    entry.append(message(2, 50));
    const afterSeal = entry.byteSize();

    // Then: the open chunk adds the source buffer and the per-message overhead to its own buffer
    expect(whileOpen - emptyOpenChunk).toBe(50 + OPEN_CHUNK_MESSAGE_OVERHEAD_BYTES);
    expect(afterSeal).toBeGreaterThanOrEqual(100);
    expect(afterSeal).toBeLessThan(100 + 2 * OPEN_CHUNK_MESSAGE_OVERHEAD_BYTES);
  });

  it("should report when an append seals a chunk", () => {
    // Given
    const entry = new RangeEntry("/a", { targetChunkMessages: 2 });

    // When
    const sealed = [message(1, 1), message(2, 1), message(3, 1)].map((m) => entry.append(m));

    // Then
    expect(sealed).toEqual([false, true, false]);
  });

  it("should drop the oldest sealed chunk and keep later positions valid", () => {
    // Given
    const entry = new RangeEntry("/a", { targetChunkMessages: 1 });
    for (let sec = 1; sec <= 3; sec++) {
      entry.append(message(sec, 10));
    }
    const before = entry.byteSize();

    // When
    const freed = entry.dropOldestChunk();

    // Then
    expect(freed).toBeGreaterThanOrEqual(10);
    expect(entry.byteSize()).toBe(before - freed);
    expect(entry.headEvicted()).toBe(true);
    expect(entry.readAt({ chunk: 0, item: 0 })).toBe("evicted");
    expect(drain(entry, { chunk: 1, item: 0 }).results).toEqual([message(2, 10), message(3, 10)]);
  });

  it("should only drop chunks below the given index", () => {
    // Given
    const entry = new RangeEntry("/a", { targetChunkMessages: 1 });
    for (let sec = 1; sec <= 3; sec++) {
      entry.append(message(sec, 10));
    }

    // When
    const freed = [entry.dropOldestChunk(1), entry.dropOldestChunk(1)];

    // Then
    expect(freed[0]).toBeGreaterThan(0);
    expect(freed[1]).toBe(0);
    expect(drain(entry, { chunk: 1, item: 0 }).results).toEqual([message(2, 10), message(3, 10)]);
  });

  it("should move a position at the end of a sealed chunk to the next chunk", () => {
    // Given
    const entry = new RangeEntry("/a", { targetChunkMessages: 2 });
    for (let sec = 1; sec <= 3; sec++) {
      entry.append(message(sec, 10));
    }

    // When
    const settled = [
      entry.settle({ chunk: 0, item: 1 }),
      entry.settle({ chunk: 0, item: 2 }),
      entry.settle({ chunk: 1, item: 1 }),
    ];

    // Then: chunk 0 is done once both its messages were read; the open chunk 1 may still grow
    expect(settled).toEqual([
      { chunk: 0, item: 1 },
      { chunk: 1, item: 0 },
      { chunk: 1, item: 1 },
    ]);
  });

  it("should fail without packing its open chunk and keep it readable", () => {
    // Given: packing would fail, e.g. because memory ran out
    const entry = new RangeEntry("/a");
    entry.append(message(1, 10));
    const seal = jest.spyOn(OpenChunk.prototype, "seal").mockImplementation(() => {
      throw new RangeError("Array buffer allocation failed");
    });

    // When
    entry.fail(new Error("broken file"));

    // Then
    expect(seal).not.toHaveBeenCalled();
    expect(entry.status()).toBe("failed");
    expect(drain(entry, { chunk: 0, item: 0 }).results).toEqual([message(1, 10)]);
  });

  it("should not drop the chunk being filled", () => {
    // Given
    const entry = new RangeEntry("/a");
    entry.append(message(1, 10));

    // When
    const freed = entry.dropOldestChunk();

    // Then
    expect(freed).toBe(0);
    expect(entry.headEvicted()).toBe(false);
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
