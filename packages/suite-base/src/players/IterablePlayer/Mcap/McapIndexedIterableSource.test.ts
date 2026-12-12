// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { McapIndexedReader, McapWriter, TempBuffer } from "@mcap/core";
import { Blob } from "node:buffer";

import { loadDecompressHandlers } from "@lichtblick/mcap-support";
import { BlobReadable } from "@lichtblick/suite-base/players/IterablePlayer/Mcap/BlobReadable";
import { McapIndexedIterableSource } from "@lichtblick/suite-base/players/IterablePlayer/Mcap/McapIndexedIterableSource";

describe("McapIndexedIterableSource", () => {
  it("lists attachments and reads the selected record even when names and times match", async () => {
    const buffer = new TempBuffer();
    const writer = new McapWriter({ writable: buffer });
    await writer.start({ library: "", profile: "" });
    for (const value of [11, 22]) {
      await writer.addAttachment({
        name: "sample.bin",
        mediaType: "application/octet-stream",
        createTime: 1n,
        logTime: 2n,
        data: Uint8Array.of(value),
      });
    }
    await writer.end();

    const readable = new BlobReadable(new Blob([buffer.get()]) as unknown as globalThis.Blob);
    const reader = await McapIndexedReader.Initialize({ readable });
    const source = new McapIndexedIterableSource(reader, readable);
    const reads = jest.spyOn(readable, "read");
    const { attachments } = await source.initialize();
    expect(attachments).toHaveLength(2);
    expect(attachments?.[1]).toMatchObject({ name: "sample.bin", size: 1 });
    expect(reads).not.toHaveBeenCalled();
    const blob = await source.readAttachment(1);
    expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(Uint8Array.of(22));
    expect(await source.readAttachment(2)).toBeUndefined();
  });

  it.each([
    true,
    false,
  ])("finds records when their optional summary indexes are omitted (statistics=%s)", async (useStatistics) => {
    const buffer = new TempBuffer();
    const writer = new McapWriter({
      writable: buffer,
      useAttachmentIndex: false,
      useMetadataIndex: false,
      useStatistics,
    });
    await writer.start({ library: "", profile: "" });
    const channelId = await writer.registerChannel({
      topic: "/sample",
      schemaId: 0,
      messageEncoding: "json",
      metadata: new Map(),
    });
    await writer.addMessage({
      channelId,
      logTime: 1n,
      publishTime: 1n,
      sequence: 0,
      data: new TextEncoder().encode("{}"),
    });
    await writer.addMetadata({
      name: "record",
      metadata: new Map([["key", "value"]]),
    });
    await writer.addAttachment({
      name: "empty.bin",
      mediaType: "",
      createTime: 1n,
      logTime: 1n,
      data: new Uint8Array(),
    });
    await writer.end();
    const readable = new BlobReadable(new Blob([buffer.get()]) as unknown as globalThis.Blob);
    const reader = await McapIndexedReader.Initialize({ readable });
    const source = new McapIndexedIterableSource(reader, readable);
    const init = await source.initialize();
    expect(init.metadata).toEqual([{ name: "record", metadata: { key: "value" } }]);
    expect(init.attachments).toMatchObject([{ name: "empty.bin", size: 0 }]);
    expect((await source.readAttachment(0))?.size).toBe(0);
  });

  it("bounds concurrent metadata reads and returns records in file order", async () => {
    const buffer = new TempBuffer();
    const writer = new McapWriter({ writable: buffer });
    await writer.start({ library: "", profile: "" });
    const names = ["third", "first", "second", "last"];
    for (const name of names) {
      await writer.addMetadata({ name, metadata: new Map() });
    }
    await writer.end();
    const readable = new BlobReadable(new Blob([buffer.get()]) as unknown as globalThis.Blob);
    const reader = await McapIndexedReader.Initialize({ readable });
    const read = readable.read.bind(readable);
    let inFlight = 0;
    let peak = 0;
    jest.spyOn(readable, "read").mockImplementation(async (offset, length) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      try {
        return await read(offset, length);
      } finally {
        inFlight--;
      }
    });
    const source = new McapIndexedIterableSource(reader, readable);
    const { metadata } = await source.initialize();
    expect(peak).toBe(2);
    expect(metadata?.map((record) => record.name)).toEqual(names);
  });

  it("returns the correct metadata", async () => {
    const tempBuffer = new TempBuffer();

    const writer = new McapWriter({ writable: tempBuffer, startChannelId: 1 });
    await writer.start({ library: "", profile: "" });
    await writer.registerSchema({
      data: new Uint8Array(),
      encoding: "test",
      name: "test",
    });
    await writer.registerChannel({
      messageEncoding: "1",
      schemaId: 1,
      metadata: new Map(),
      topic: "test",
    });
    await writer.addMessage({
      channelId: 1,
      data: new Uint8Array(),
      logTime: 0n,
      publishTime: 0n,
      sequence: 1,
    });
    await writer.addMetadata({
      name: "metadata1",
      metadata: new Map(Object.entries({ key: "value" })),
    });
    await writer.end();

    const readable = new BlobReadable(new Blob([tempBuffer.get()]) as unknown as globalThis.Blob);
    const decompressHandlers = await loadDecompressHandlers();
    const reader = await McapIndexedReader.Initialize({ readable, decompressHandlers });

    const source = new McapIndexedIterableSource(reader, readable);

    const { metadata } = await source.initialize();

    expect(metadata).toBeDefined();
    expect(metadata).toEqual([
      {
        name: "metadata1",
        metadata: { key: "value" },
      },
    ]);
  });

  it("returns an empty array when no metadata is on the file", async () => {
    const tempBuffer = new TempBuffer();

    const writer = new McapWriter({ writable: tempBuffer, startChannelId: 1 });
    await writer.start({ library: "", profile: "" });
    await writer.registerSchema({
      data: new Uint8Array(),
      encoding: "test",
      name: "test",
    });
    await writer.registerChannel({
      messageEncoding: "1",
      schemaId: 1,
      metadata: new Map(),
      topic: "test",
    });
    await writer.addMessage({
      channelId: 1,
      data: new Uint8Array(),
      logTime: 0n,
      publishTime: 0n,
      sequence: 1,
    });
    await writer.end();

    const readable = new BlobReadable(new Blob([tempBuffer.get()]) as unknown as globalThis.Blob);
    const decompressHandlers = await loadDecompressHandlers();
    const reader = await McapIndexedReader.Initialize({ readable, decompressHandlers });

    const source = new McapIndexedIterableSource(reader, readable);

    const { metadata } = await source.initialize();

    expect(metadata).toBeDefined();
    expect(metadata).toEqual([]);
  });

  it("returns topicStats with numMessages and global start/end times separately", async () => {
    const tempBuffer = new TempBuffer();

    const writer = new McapWriter({
      writable: tempBuffer,
      startChannelId: 1,
      useStatistics: true, // Enable statistics so channelMessageCounts is populated
    });
    await writer.start({ library: "", profile: "" });
    await writer.registerSchema({
      data: new TextEncoder().encode("string data"),
      encoding: "ros1msg",
      name: "std_msgs/String",
    });
    await writer.registerChannel({
      messageEncoding: "ros1",
      schemaId: 1,
      metadata: new Map(),
      topic: "test",
    });
    // Add messages with specific timestamps
    await writer.addMessage({
      channelId: 1,
      data: new Uint8Array(),
      logTime: 1000000000n, // 1 second
      publishTime: 1000000000n,
      sequence: 1,
    });
    await writer.addMessage({
      channelId: 1,
      data: new Uint8Array(),
      logTime: 5000000000n, // 5 seconds
      publishTime: 5000000000n,
      sequence: 2,
    });
    await writer.end();

    const readable = new BlobReadable(new Blob([tempBuffer.get()]) as unknown as globalThis.Blob);
    const decompressHandlers = await loadDecompressHandlers();
    const reader = await McapIndexedReader.Initialize({ readable, decompressHandlers });

    const source = new McapIndexedIterableSource(reader, readable);

    const { topicStats, start, end } = await source.initialize();

    expect(topicStats).toBeDefined();
    const testTopicStats = topicStats.get("test");
    expect(testTopicStats).toBeDefined();
    // topicStats only contains numMessages (MCAP footer doesn't have per-topic time boundaries)
    expect(testTopicStats?.numMessages).toBe(2);
    expect(testTopicStats?.firstMessageTime).toBeUndefined();
    expect(testTopicStats?.lastMessageTime).toBeUndefined();
    // Global start/end times are exposed separately via Initialization
    expect(start).toEqual({ sec: 1, nsec: 0 });
    expect(end).toEqual({ sec: 5, nsec: 0 });
  });

  describe("getEnd", () => {
    it("should return undefined before initialization", async () => {
      // Given an indexed source that has not been initialized
      const tempBuffer = new TempBuffer();
      const writer = new McapWriter({ writable: tempBuffer, startChannelId: 1 });
      await writer.start({ library: "", profile: "" });
      await writer.registerSchema({
        data: new Uint8Array(),
        encoding: "test",
        name: "test",
      });
      await writer.registerChannel({
        messageEncoding: "1",
        schemaId: 1,
        metadata: new Map(),
        topic: "test",
      });
      await writer.addMessage({
        channelId: 1,
        data: new Uint8Array(),
        logTime: 0n,
        publishTime: 0n,
        sequence: 1,
      });
      await writer.end();

      const readable = new BlobReadable(new Blob([tempBuffer.get()]) as unknown as globalThis.Blob);
      const decompressHandlers = await loadDecompressHandlers();
      const reader = await McapIndexedReader.Initialize({ readable, decompressHandlers });
      const source = new McapIndexedIterableSource(reader, readable);

      // When calling getEnd before initialize
      // Then it should return undefined
      expect(source.getEnd()).toBeUndefined();
    });

    it("should return the latest message end time after initialization", async () => {
      // Given an indexed MCAP with messages spanning from 2s to 10s
      const tempBuffer = new TempBuffer();
      const writer = new McapWriter({ writable: tempBuffer, startChannelId: 1 });
      await writer.start({ library: "", profile: "" });
      await writer.registerSchema({
        data: new Uint8Array(),
        encoding: "test",
        name: "test",
      });
      await writer.registerChannel({
        messageEncoding: "1",
        schemaId: 1,
        metadata: new Map(),
        topic: "test",
      });
      await writer.addMessage({
        channelId: 1,
        data: new Uint8Array(),
        logTime: 2_000_000_000n,
        publishTime: 0n,
        sequence: 1,
      });
      await writer.addMessage({
        channelId: 1,
        data: new Uint8Array(),
        logTime: 10_000_000_000n,
        publishTime: 0n,
        sequence: 2,
      });
      await writer.end();

      const readable = new BlobReadable(new Blob([tempBuffer.get()]) as unknown as globalThis.Blob);
      const decompressHandlers = await loadDecompressHandlers();
      const reader = await McapIndexedReader.Initialize({ readable, decompressHandlers });
      const source = new McapIndexedIterableSource(reader, readable);

      // When initializing and calling getEnd
      await source.initialize();

      // Then getEnd should return the latest message time
      expect(source.getEnd()).toEqual({ sec: 10, nsec: 0 });
    });
  });

  describe("messageIterator", () => {
    async function makeSource(): Promise<McapIndexedIterableSource> {
      const tempBuffer = new TempBuffer();
      const writer = new McapWriter({ writable: tempBuffer, startChannelId: 1 });
      await writer.start({ library: "", profile: "" });
      await writer.registerSchema({
        data: new TextEncoder().encode("string data"),
        encoding: "ros1msg",
        name: "std_msgs/String",
      });
      await writer.registerChannel({
        messageEncoding: "ros1",
        schemaId: 1,
        metadata: new Map(),
        topic: "test",
      });
      for (const [sequence, logTime] of [2_000_000_000n, 5_000_000_000n].entries()) {
        await writer.addMessage({
          channelId: 1,
          data: new Uint8Array(),
          logTime,
          publishTime: 0n,
          sequence,
        });
      }
      await writer.end();

      const readable = new BlobReadable(new Blob([tempBuffer.get()]) as unknown as globalThis.Blob);
      const decompressHandlers = await loadDecompressHandlers();
      const reader = await McapIndexedReader.Initialize({ readable, decompressHandlers });
      const source = new McapIndexedIterableSource(reader, readable);
      await source.initialize();
      return source;
    }

    it("should yield nothing when start is after end", async () => {
      // Given an initialized source
      const source = await makeSource();

      // When iterating with an inverted range
      const results = [];
      for await (const result of source.messageIterator({
        topics: new Map([["test", { topic: "test" }]]),
        start: { sec: 5, nsec: 0 },
        end: { sec: 2, nsec: 0 },
      })) {
        results.push(result);
      }

      // Then no results are yielded and no error is thrown
      expect(results).toEqual([]);
    });

    it("should yield messages within a valid range", async () => {
      // Given an initialized source
      const source = await makeSource();

      // When iterating with a valid range covering both messages
      const results = [];
      for await (const result of source.messageIterator({
        topics: new Map([["test", { topic: "test" }]]),
        start: { sec: 2, nsec: 0 },
        end: { sec: 5, nsec: 0 },
      })) {
        results.push(result);
      }

      // Then both messages are yielded
      expect(results).toHaveLength(2);
      expect(results.every((r) => r.type === "message-event")).toBe(true);
    });
  });
});
