// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { MessageEvent } from "@lichtblick/suite";
import { mockTopicSelection } from "@lichtblick/suite-base/test/mocks/mockTopicSelection";
import { setTelemetrySink } from "@lichtblick/suite-base/util/telemetry";

import { CachingIterableSource } from "./CachingIterableSource";
import {
  GetBackfillMessagesArgs,
  IIterableSource,
  Initialization,
  IteratorResult,
  MessageIteratorArgs,
} from "./IIterableSource";
import {
  installDisabledTelemetry,
  installTestTelemetrySink,
  publishAndCollect,
} from "./testing/telemetryTestUtils";

class TestSource implements IIterableSource {
  public async initialize(): Promise<Initialization> {
    return {
      start: { sec: 0, nsec: 0 },
      end: { sec: 10, nsec: 0 },
      topics: [],
      topicStats: new Map(),
      profile: undefined,
      alerts: [],
      datatypes: new Map(),
      publishersByTopic: new Map(),
    };
  }

  public async *messageIterator(
    _args: MessageIteratorArgs,
  ): AsyncIterableIterator<Readonly<IteratorResult>> {}

  public async getBackfillMessages(_args: GetBackfillMessagesArgs): Promise<MessageEvent[]> {
    return [];
  }
}

describe("CachingIterableSource", () => {
  it("should construct and initialize", async () => {
    const source = new TestSource();
    const bufferedSource = new CachingIterableSource(source);

    await bufferedSource.initialize();
    expect(bufferedSource.loadedRanges()).toEqual([{ start: 0, end: 0 }]);
  });

  it("should produce messages that the source produces", async () => {
    const source = new TestSource();
    const bufferedSource = new CachingIterableSource(source);

    await bufferedSource.initialize();

    source.messageIterator = async function* messageIterator(
      _args: MessageIteratorArgs,
    ): AsyncIterableIterator<Readonly<IteratorResult>> {
      for (let i = 0; i < 8; ++i) {
        yield {
          type: "message-event",
          msgEvent: {
            topic: "a",
            receiveTime: { sec: 0, nsec: i * 1e8 },
            message: undefined,
            sizeInBytes: 0,
            schemaName: "foo",
          },
        };
      }
    };

    {
      const messageIterator = bufferedSource.messageIterator({
        topics: mockTopicSelection("a"),
      });

      // confirm messages are what we expect
      for (let i = 0; i < 8; ++i) {
        const iterResult = messageIterator.next();
        await expect(iterResult).resolves.toEqual({
          done: false,
          value: {
            type: "message-event",
            msgEvent: {
              receiveTime: { sec: 0, nsec: i * 1e8 },
              message: undefined,
              sizeInBytes: 0,
              topic: "a",
              schemaName: "foo",
            },
          },
        });
      }

      // The message iterator should be done since we have no more data to read from the source
      const iterResult = messageIterator.next();
      await expect(iterResult).resolves.toEqual({
        done: true,
      });

      expect(bufferedSource.loadedRanges()).toEqual([{ start: 0, end: 1 }]);
    }

    // because we have cached we shouldn't be calling source anymore
    source.messageIterator = function messageIterator(
      _args: MessageIteratorArgs,
    ): AsyncIterableIterator<Readonly<IteratorResult>> {
      throw new Error("should not be called");
    };

    {
      const messageIterator = bufferedSource.messageIterator({
        topics: mockTopicSelection("a"),
      });

      // confirm messages are what we expect
      for (let i = 0; i < 8; ++i) {
        const iterResult = messageIterator.next();
        await expect(iterResult).resolves.toEqual({
          done: false,
          value: {
            type: "message-event",
            msgEvent: {
              receiveTime: { sec: 0, nsec: i * 1e8 },
              message: undefined,
              sizeInBytes: 0,
              topic: "a",
              schemaName: "foo",
            },
          },
        });
      }

      // The message iterator should be done since we have no more data to read from the source
      const iterResult = messageIterator.next();
      await expect(iterResult).resolves.toEqual({
        done: true,
      });

      expect(bufferedSource.loadedRanges()).toEqual([{ start: 0, end: 1 }]);
    }
  });

  it("retains coverage without replaying messages when all topics are removed", async () => {
    const source = new TestSource();
    const bufferedSource = new CachingIterableSource(source);

    await bufferedSource.initialize();

    source.messageIterator = async function* messageIterator(
      _args: MessageIteratorArgs,
    ): AsyncIterableIterator<Readonly<IteratorResult>> {
      yield {
        type: "message-event",
        msgEvent: {
          topic: "a",
          receiveTime: { sec: 0, nsec: 1 },
          message: undefined,
          sizeInBytes: 0,
          schemaName: "foo",
        },
      };
    };

    {
      const messageIterator = bufferedSource.messageIterator({
        topics: mockTopicSelection("a"),
      });

      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      for await (const _ of messageIterator) {
        // no-op
      }

      expect(bufferedSource.loadedRanges()).toEqual([{ start: 0, end: 1 }]);
    }

    {
      const messageIterator = bufferedSource.messageIterator({
        topics: new Map(),
      });

      expect((await messageIterator.next()).done).toBe(true);
      expect(bufferedSource.loadedRanges()).toEqual([{ start: 0, end: 1 }]);
    }
  });

  it("should yield correct messages when starting a new iterator before the the cached items", async () => {
    const source = new TestSource();
    const bufferedSource = new CachingIterableSource(source);

    await bufferedSource.initialize();

    {
      source.messageIterator = async function* messageIterator(
        _args: MessageIteratorArgs,
      ): AsyncIterableIterator<Readonly<IteratorResult>> {
        yield {
          type: "message-event",
          msgEvent: {
            topic: "a",
            receiveTime: { sec: 5, nsec: 0 },
            message: undefined,
            sizeInBytes: 0,
            schemaName: "foo",
          },
        };
      };

      const messageIterator = bufferedSource.messageIterator({
        topics: mockTopicSelection("a"),
        start: { sec: 5, nsec: 0 },
      });

      // Read one message
      {
        const iterResult = await messageIterator.next();
        expect(iterResult).toEqual({
          done: false,
          value: {
            type: "message-event",
            msgEvent: {
              receiveTime: { sec: 5, nsec: 0 },
              message: undefined,
              sizeInBytes: 0,
              topic: "a",
              schemaName: "foo",
            },
          },
        });
      }

      {
        const iterResult = await messageIterator.next();
        expect(iterResult).toEqual({
          done: true,
        });
      }

      expect(bufferedSource.loadedRanges()).toEqual([{ start: 0.5, end: 1 }]);
    }

    // A new message iterator at the start time should emit the new message
    {
      source.messageIterator = async function* messageIterator(
        _args: MessageIteratorArgs,
      ): AsyncIterableIterator<Readonly<IteratorResult>> {
        yield {
          type: "message-event",
          msgEvent: {
            topic: "a",
            receiveTime: { sec: 0, nsec: 0 },
            message: undefined,
            sizeInBytes: 0,
            schemaName: "foo",
          },
        };
      };

      const messageIterator = bufferedSource.messageIterator({
        topics: mockTopicSelection("a"),
        start: { sec: 0, nsec: 0 },
      });

      // Read one message
      {
        const iterResult = await messageIterator.next();
        expect(iterResult).toEqual({
          done: false,
          value: {
            type: "message-event",
            msgEvent: {
              receiveTime: { sec: 0, nsec: 0 },
              message: undefined,
              sizeInBytes: 0,
              topic: "a",
              schemaName: "foo",
            },
          },
        });
      }

      {
        const iterResult = await messageIterator.next();
        expect(iterResult).toEqual({
          done: false,
          value: {
            type: "message-event",
            msgEvent: {
              receiveTime: { sec: 5, nsec: 0 },
              message: undefined,
              sizeInBytes: 0,
              topic: "a",
              schemaName: "foo",
            },
          },
        });
      }

      {
        const iterResult = await messageIterator.next();
        expect(iterResult).toEqual({
          done: true,
        });
      }

      expect(bufferedSource.loadedRanges()).toEqual([{ start: 0, end: 1 }]);
    }
  });

  it("should purge blocks when filled", async () => {
    const source = new TestSource();
    const bufferedSource = new CachingIterableSource(source, {
      maxBlockSize: 100,
      maxTotalSize: 300,
    });

    await bufferedSource.initialize();

    source.messageIterator = async function* messageIterator(
      _args: MessageIteratorArgs,
    ): AsyncIterableIterator<Readonly<IteratorResult>> {
      yield {
        type: "message-event",
        msgEvent: {
          topic: "a",
          receiveTime: { sec: 0, nsec: 0 },
          message: undefined,
          sizeInBytes: 101,
          schemaName: "foo",
        },
      };

      yield {
        type: "message-event",
        msgEvent: {
          topic: "a",
          receiveTime: { sec: 5, nsec: 1 },
          message: undefined,
          sizeInBytes: 101,
          schemaName: "foo",
        },
      };

      yield {
        type: "message-event",
        msgEvent: {
          topic: "a",
          receiveTime: { sec: 10, nsec: 0 },
          message: undefined,
          sizeInBytes: 101,
          schemaName: "foo",
        },
      };
    };

    const messageIterator = bufferedSource.messageIterator({
      topics: mockTopicSelection("a"),
    });

    // Reads the next message and updates the read head. The latter is done for the source to know
    // which blocks it can evict.
    const readNextMsgAndUpdateReadHead = async () => {
      const { done, value } = await messageIterator.next();
      if (done ?? false) {
        return;
      }
      if (value.type === "message-event") {
        bufferedSource.setCurrentReadHead(value.msgEvent.receiveTime);
      }
    };

    await readNextMsgAndUpdateReadHead();
    // Nothing has been actually saved into the cache but we did emit the first item
    expect(bufferedSource.loadedRanges()).toEqual([{ start: 0, end: 0 }]);

    await readNextMsgAndUpdateReadHead();
    // We've read another message which let us setup a block for all the time we've read till now
    expect(bufferedSource.loadedRanges()).toEqual([{ start: 0, end: 0.5 }]);

    await readNextMsgAndUpdateReadHead();
    expect(bufferedSource.loadedRanges()).toEqual([{ start: 0.5000000001, end: 0.9999999999 }]);

    await readNextMsgAndUpdateReadHead();
    expect(bufferedSource.loadedRanges()).toEqual([{ start: 0.5000000001, end: 1 }]);
  });

  it("should return fully cached when there is no data in the source", async () => {
    const source = new TestSource();
    const bufferedSource = new CachingIterableSource(source, {
      maxBlockSize: 100,
      maxTotalSize: 300,
    });

    await bufferedSource.initialize();

    source.messageIterator = async function* messageIterator(
      _args: MessageIteratorArgs,
    ): AsyncIterableIterator<Readonly<IteratorResult>> {
      // no-op
    };

    const messageIterator = bufferedSource.messageIterator({
      topics: mockTopicSelection("a"),
    });

    await messageIterator.next();
    expect(bufferedSource.loadedRanges()).toEqual([{ start: 0, end: 1 }]);
  });

  it("should respect end bounds when loading the cache", async () => {
    const source = new TestSource();
    const bufferedSource = new CachingIterableSource(source);

    await bufferedSource.initialize();

    source.messageIterator = async function* messageIterator(
      args: MessageIteratorArgs,
    ): AsyncIterableIterator<Readonly<IteratorResult>> {
      yield {
        type: "message-event",
        msgEvent: {
          topic: "a",
          receiveTime: { sec: 3, nsec: 0 },
          message: undefined,
          sizeInBytes: 0,
          schemaName: "foo",
        },
      };

      if ((args.end?.sec ?? 100) < 6) {
        return;
      }

      yield {
        type: "message-event",
        msgEvent: {
          topic: "a",
          receiveTime: { sec: 6, nsec: 0 },
          message: undefined,
          sizeInBytes: 0,
          schemaName: "foo",
        },
      };
    };

    const messageIterator = bufferedSource.messageIterator({
      topics: mockTopicSelection("a"),
      end: { sec: 4, nsec: 0 },
    });

    {
      const res = await messageIterator.next();
      expect(res.value).toEqual({
        type: "message-event",
        msgEvent: {
          topic: "a",
          receiveTime: { sec: 3, nsec: 0 },
          message: undefined,
          sizeInBytes: 0,
          schemaName: "foo",
        },
      });
    }

    {
      const res = await messageIterator.next();
      expect(res.done).toEqual(true);
    }
  });

  it("should respect end bounds when reading the cache", async () => {
    const source = new TestSource();
    const bufferedSource = new CachingIterableSource(source);

    await bufferedSource.initialize();

    source.messageIterator = async function* messageIterator(
      _args: MessageIteratorArgs,
    ): AsyncIterableIterator<Readonly<IteratorResult>> {
      yield {
        type: "message-event",
        msgEvent: {
          topic: "a",
          receiveTime: { sec: 3, nsec: 0 },
          message: undefined,
          sizeInBytes: 0,
          schemaName: "foo",
        },
      };

      yield {
        type: "message-event",
        msgEvent: {
          topic: "a",
          receiveTime: { sec: 6, nsec: 0 },
          message: undefined,
          sizeInBytes: 0,
          schemaName: "foo",
        },
      };
    };

    {
      const messageIterator = bufferedSource.messageIterator({
        topics: mockTopicSelection("a"),
      });

      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      for await (const _ of messageIterator) {
        // no-op
      }
    }

    const messageIterator = bufferedSource.messageIterator({
      topics: mockTopicSelection("a"),
      end: { sec: 4, nsec: 0 },
    });

    {
      const res = await messageIterator.next();
      expect(res.value).toEqual({
        type: "message-event",
        msgEvent: {
          topic: "a",
          receiveTime: { sec: 3, nsec: 0 },
          message: undefined,
          sizeInBytes: 0,
          schemaName: "foo",
        },
      });
    }

    {
      const res = await messageIterator.next();
      expect(res.done).toEqual(true);
    }
  });

  it("should getBackfillMessages from cache", async () => {
    const source = new TestSource();
    const bufferedSource = new CachingIterableSource(source);

    await bufferedSource.initialize();

    source.messageIterator = async function* messageIterator(
      _args: MessageIteratorArgs,
    ): AsyncIterableIterator<Readonly<IteratorResult>> {
      for (let i = 0; i < 8; ++i) {
        yield {
          type: "message-event",
          msgEvent: {
            topic: "a",
            receiveTime: { sec: 0, nsec: i * 1e8 },
            message: undefined,
            sizeInBytes: 0,
            schemaName: "foo",
          },
        };
      }
    };

    {
      const messageIterator = bufferedSource.messageIterator({
        topics: mockTopicSelection("a"),
      });

      // load all the messages into cache
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      for await (const _ of messageIterator) {
        // no-op
      }

      expect(bufferedSource.loadedRanges()).toEqual([{ start: 0, end: 1 }]);
    }

    // because we have cached we shouldn't be calling source anymore
    source.messageIterator = function messageIterator(
      _args: MessageIteratorArgs,
    ): AsyncIterableIterator<Readonly<IteratorResult>> {
      throw new Error("should not be called");
    };

    const backfill = await bufferedSource.getBackfillMessages({
      topics: mockTopicSelection("a"),
      time: { sec: 2, nsec: 0 },
    });
    expect(backfill).toEqual([
      {
        message: undefined,
        receiveTime: { sec: 0, nsec: 700000000 },
        sizeInBytes: 0,
        topic: "a",
        schemaName: "foo",
      },
    ]);
  });

  it("should getBackfillMessages from multiple cache blocks", async () => {
    const source = new TestSource();
    const bufferedSource = new CachingIterableSource(source, {
      maxBlockSize: 100,
    });

    await bufferedSource.initialize();

    source.messageIterator = async function* messageIterator(
      _args: MessageIteratorArgs,
    ): AsyncIterableIterator<Readonly<IteratorResult>> {
      yield {
        type: "message-event",
        msgEvent: {
          topic: "a",
          receiveTime: { sec: 1, nsec: 0 },
          message: undefined,
          sizeInBytes: 101,
          schemaName: "foo",
        },
      };
      yield {
        type: "message-event",
        msgEvent: {
          topic: "b",
          receiveTime: { sec: 2, nsec: 0 },
          message: undefined,
          sizeInBytes: 101,
          schemaName: "foo",
        },
      };
    };

    {
      const messageIterator = bufferedSource.messageIterator({
        topics: mockTopicSelection("a", "b"),
      });

      // load all the messages into cache
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      for await (const _ of messageIterator) {
        // no-op
      }

      expect(bufferedSource.loadedRanges()).toEqual([{ start: 0, end: 1 }]);
    }

    // because we have cached we shouldn't be calling source anymore
    source.messageIterator = function messageIterator(
      _args: MessageIteratorArgs,
    ): AsyncIterableIterator<Readonly<IteratorResult>> {
      throw new Error("should not be called");
    };

    const backfill = await bufferedSource.getBackfillMessages({
      topics: mockTopicSelection("a", "b"),
      time: { sec: 2, nsec: 500 },
    });
    expect(backfill).toEqual([
      {
        message: undefined,
        receiveTime: { sec: 2, nsec: 0 },
        sizeInBytes: 101,
        topic: "b",
        schemaName: "foo",
      },
      {
        message: undefined,
        receiveTime: { sec: 1, nsec: 0 },
        sizeInBytes: 101,
        topic: "a",
        schemaName: "foo",
      },
    ]);
  });

  it("should evict blocks as cache fills up", async () => {
    const source = new TestSource();
    const bufferedSource = new CachingIterableSource(source, {
      maxBlockSize: 102,
      maxTotalSize: 202,
    });

    await bufferedSource.initialize();

    source.messageIterator = async function* messageIterator(
      _args: MessageIteratorArgs,
    ): AsyncIterableIterator<Readonly<IteratorResult>> {
      for (let i = 0; i < 8; ++i) {
        yield {
          type: "message-event",
          msgEvent: {
            topic: "a",
            receiveTime: { sec: i, nsec: 0 },
            message: undefined,
            sizeInBytes: 101,
            schemaName: "foo",
          },
        };
      }
    };

    {
      const messageIterator = bufferedSource.messageIterator({
        topics: mockTopicSelection("a"),
      });

      // load all the messages into cache
      for await (const result of messageIterator) {
        // Update the current read head so the source knows which blocks it can evict.
        if (result.type === "message-event") {
          bufferedSource.setCurrentReadHead(result.msgEvent.receiveTime);
        }
      }

      expect(bufferedSource.loadedRanges()).toEqual([{ start: 0.6, end: 1 }]);
    }
  });

  it("should report full cache as cache fills up", async () => {
    const source = new TestSource();
    const bufferedSource = new CachingIterableSource(source, {
      maxBlockSize: 102,
      maxTotalSize: 202,
    });

    await bufferedSource.initialize();

    source.messageIterator = async function* messageIterator(
      _args: MessageIteratorArgs,
    ): AsyncIterableIterator<Readonly<IteratorResult>> {
      for (let i = 0; i < 8; ++i) {
        yield {
          type: "message-event",
          msgEvent: {
            topic: "a",
            receiveTime: { sec: i, nsec: 0 },
            message: undefined,
            sizeInBytes: 101,
            schemaName: "foo",
          },
        };
      }
    };

    {
      const messageIterator = bufferedSource.messageIterator({
        topics: mockTopicSelection("a"),
      });

      // At the start the cache is empty and the source can read messages
      expect(bufferedSource.canReadMore()).toBeTruthy();

      // The cache size after reading the first message should still allow reading a new message
      await messageIterator.next();
      expect(bufferedSource.canReadMore()).toBeTruthy();

      // Next message fills up the cache and the source can not read more messages
      await messageIterator.next();
      expect(bufferedSource.canReadMore()).toBeFalsy();
    }
  });

  it("keeps every loaded range stable when toggling A off and on with B and C active", async () => {
    const source = new TestSource();
    const cache = new CachingIterableSource(source);
    await cache.initialize();
    const topics = mockTopicSelection("A", "B", "C");
    const start = { sec: 2, nsec: 0 };
    const end = { sec: 8, nsec: 0 };
    source.messageIterator = async function* (): AsyncIterableIterator<IteratorResult> {
      for (const topic of topics.keys()) {
        yield {
          type: "message-event",
          msgEvent: {
            topic,
            receiveTime: { sec: 4, nsec: 0 },
            message: undefined,
            sizeInBytes: 100,
            schemaName: "foo",
          },
        };
      }
    };
    async function read(selection: MessageIteratorArgs["topics"]): Promise<string[]> {
      const result: string[] = [];
      for await (const item of cache.messageIterator({
        topics: selection,
        start,
        end,
      })) {
        if (item.type === "message-event") {
          result.push(item.msgEvent.topic);
        }
      }
      return result;
    }

    expect(await read(topics)).toEqual(["A", "B", "C"]);
    const expected = [{ start: 0.2, end: 0.8 }];
    expect(cache.loadedRanges()).toEqual(expected);
    source.messageIterator = () => {
      throw new Error("toggling A should not trigger another source read");
    };
    cache.on("loadedRangesChange", () => {
      expect(cache.loadedRanges()).toEqual(expected);
    });
    for (const selection of [mockTopicSelection("B", "C"), topics]) {
      expect(await read(selection)).toEqual([...selection.keys()]);
      expect(cache.loadedRanges()).toEqual(expected);
    }
  });

  it("reads only missing topics and reuses cached supersets", async () => {
    const source = new TestSource();
    const cache = new CachingIterableSource(source);
    await cache.initialize();
    const reads: string[][] = [];
    source.messageIterator = async function* (args): AsyncIterableIterator<IteratorResult> {
      reads.push([...args.topics.keys()]);
      const messages = [
        ["a", 1],
        ["b", 2],
        ["a", 3],
        ["b", 3],
      ] as const;
      for (const [topic, sec] of messages) {
        if (args.topics.has(topic)) {
          yield {
            type: "message-event",
            msgEvent: {
              topic,
              receiveTime: { sec, nsec: 0 },
              message: undefined,
              sizeInBytes: 100,
              schemaName: "foo",
            },
          };
        }
      }
    };

    async function read(topics: MessageIteratorArgs["topics"]): Promise<string[]> {
      const events: string[] = [];
      for await (const item of cache.messageIterator({ topics })) {
        if (item.type === "message-event") {
          events.push(item.msgEvent.topic);
        }
      }
      return events;
    }

    expect(await read(mockTopicSelection("a"))).toEqual(["a", "a"]);
    const both = mockTopicSelection("a", "b");
    expect(await read(both)).toEqual(["a", "b", "a", "b"]);
    const subset = mockTopicSelection("b");
    subset.set("b", { topic: "b", preloadType: "full" });
    expect(await read(subset)).toEqual(["b", "b"]);
    expect(cache.loadedRanges()).toEqual([{ start: 0, end: 1 }]);
    expect(await read(both)).toEqual(["a", "b", "a", "b"]);
    expect(reads).toEqual([["a"], ["b"]]);
    expect(cache.getCacheSize()).toBe(400);

    const changed = mockTopicSelection("a", "b");
    changed.set("b", { topic: "b", fields: ["x"] });
    source.getBackfillMessages = async ({ topics }) => {
      expect([...topics.keys()]).toEqual(["b"]);
      return [];
    };
    const backfill = await cache.getBackfillMessages({
      topics: changed,
      time: { sec: 4, nsec: 0 },
    });
    expect(backfill.map((event) => event.topic)).toEqual(["a"]);
    expect(await read(changed)).toEqual(["a", "b", "a", "b"]);
    expect(reads).toEqual([["a"], ["b"], ["b"]]);
  });

  it("preserves both sides of a bounded incremental read", async () => {
    const source = new TestSource();
    const cache = new CachingIterableSource(source);
    await cache.initialize();
    const topics = mockTopicSelection("a");
    await cache.messageIterator({ topics }).next();
    await cache
      .messageIterator({
        topics: mockTopicSelection("a", "b"),
        start: { sec: 3, nsec: 0 },
        end: { sec: 6, nsec: 0 },
      })
      .next();
    expect(cache.loadedRanges()).toEqual([{ start: 0.3, end: 0.6 }]);
    source.messageIterator = () => {
      throw new Error("all three blocks already cover a");
    };
    await cache.messageIterator({ topics }).next();
    expect(cache.loadedRanges()).toEqual([{ start: 0, end: 1 }]);
  });

  it("reports only ranges that cover every requested topic", async () => {
    const source = new TestSource();
    const cache = new CachingIterableSource(source);
    await cache.initialize();
    const both = mockTopicSelection("a", "b");
    const start = { sec: 5, nsec: 0 };
    await cache.messageIterator({ topics: both, start }).next();
    await cache.messageIterator({ topics: mockTopicSelection("a") }).next();
    expect(cache.loadedRanges()).toEqual([{ start: 0, end: 1 }]);
    await cache.messageIterator({ topics: both, start }).next();
    expect(cache.loadedRanges()).toEqual([{ start: 0.5, end: 1 }]);
    await cache.messageIterator({ topics: both }).next();
    expect(cache.loadedRanges()).toEqual([{ start: 0, end: 1 }]);
  });

  it("should produce messages that have the same timestamp", async () => {
    const source = new TestSource();
    const bufferedSource = new CachingIterableSource(source, {
      maxBlockSize: 100,
    });

    await bufferedSource.initialize();

    source.messageIterator = async function* messageIterator(
      _args: MessageIteratorArgs,
    ): AsyncIterableIterator<Readonly<IteratorResult>> {
      for (let i = 0; i < 10; ++i) {
        yield {
          type: "message-event",
          msgEvent: {
            topic: "a",
            receiveTime: { sec: Math.floor(i / 3), nsec: 0 },
            message: { value: i },
            sizeInBytes: 50,
            schemaName: "foo",
          },
        };
      }
    };

    {
      const messageIterator = bufferedSource.messageIterator({
        topics: mockTopicSelection("a"),
      });

      // confirm messages are what we expect
      for (let i = 0; i < 10; ++i) {
        const iterResult = messageIterator.next();
        await expect(iterResult).resolves.toEqual({
          done: false,
          value: {
            type: "message-event",
            msgEvent: {
              receiveTime: { sec: Math.floor(i / 3), nsec: 0 },
              message: { value: i },
              sizeInBytes: 50,
              topic: "a",
              schemaName: "foo",
            },
          },
        });
      }

      // The message iterator should be done since we have no more data to read from the source
      const iterResult = messageIterator.next();
      await expect(iterResult).resolves.toEqual({
        done: true,
      });

      expect(bufferedSource.loadedRanges()).toEqual([{ start: 0, end: 1 }]);
    }

    // because we have cached we shouldn't be calling source anymore
    source.messageIterator = function messageIterator(
      _args: MessageIteratorArgs,
    ): AsyncIterableIterator<Readonly<IteratorResult>> {
      throw new Error("should not be called");
    };

    {
      const messageIterator = bufferedSource.messageIterator({
        topics: mockTopicSelection("a"),
      });

      // confirm messages are what we expect when reading from the cache
      for (let i = 0; i < 10; ++i) {
        const iterResult = messageIterator.next();
        await expect(iterResult).resolves.toEqual({
          done: false,
          value: {
            type: "message-event",
            msgEvent: {
              receiveTime: { sec: Math.floor(i / 3), nsec: 0 },
              message: { value: i },
              sizeInBytes: 50,
              topic: "a",
              schemaName: "foo",
            },
          },
        });
      }

      // The message iterator should be done since we have no more data to read from the source
      const iterResult = messageIterator.next();
      await expect(iterResult).resolves.toEqual({
        done: true,
      });

      expect(bufferedSource.loadedRanges()).toEqual([{ start: 0, end: 1 }]);
    }
  });

  it("should getBackfillMessages from cache where messages have same timestamp", async () => {
    const source = new TestSource();
    const bufferedSource = new CachingIterableSource(source);

    await bufferedSource.initialize();

    source.messageIterator = async function* messageIterator(
      _args: MessageIteratorArgs,
    ): AsyncIterableIterator<Readonly<IteratorResult>> {
      for (let i = 0; i < 10; ++i) {
        yield {
          type: "message-event",
          msgEvent: {
            topic: "a",
            receiveTime: { sec: Math.floor(i / 3), nsec: 0 },
            message: { value: i },
            sizeInBytes: 0,
            schemaName: "foo",
          },
        };
        yield {
          type: "message-event",

          msgEvent: {
            topic: "b",
            receiveTime: { sec: Math.floor(i / 3), nsec: 0 },
            message: { value: i },
            sizeInBytes: 0,
            schemaName: "foo",
          },
        };
      }
    };

    {
      const messageIterator = bufferedSource.messageIterator({
        topics: mockTopicSelection("a", "b"),
      });

      // load all the messages into cache
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      for await (const _ of messageIterator) {
        // no-op
      }

      expect(bufferedSource.loadedRanges()).toEqual([{ start: 0, end: 1 }]);
    }

    // because we have cached we shouldn't be calling source anymore
    source.messageIterator = function messageIterator(
      _args: MessageIteratorArgs,
    ): AsyncIterableIterator<Readonly<IteratorResult>> {
      throw new Error("should not be called");
    };

    const backfill = await bufferedSource.getBackfillMessages({
      topics: mockTopicSelection("a", "b"),
      time: { sec: 2, nsec: 0 },
    });

    expect(backfill).toEqual([
      {
        message: { value: 8 },
        receiveTime: { sec: 2, nsec: 0 },
        sizeInBytes: 0,
        topic: "b",
        schemaName: "foo",
      },
      {
        message: { value: 8 },
        receiveTime: { sec: 2, nsec: 0 },
        sizeInBytes: 0,
        topic: "a",
        schemaName: "foo",
      },
    ]);
  });
});

describe("CachingIterableSource telemetry", () => {
  // `count` messages on topic "a", one per second starting at 0 s, each `sizeInBytes` large.
  function makeSource(count: number, sizeInBytes: number): TestSource {
    const source = new TestSource();
    source.messageIterator = async function* messageIterator(
      args: MessageIteratorArgs,
    ): AsyncIterableIterator<Readonly<IteratorResult>> {
      for (let sec = 0; sec < count; ++sec) {
        if (args.start != undefined && sec < args.start.sec) {
          continue;
        }
        yield {
          type: "message-event",
          msgEvent: {
            topic: "a",
            receiveTime: { sec, nsec: 0 },
            message: undefined,
            sizeInBytes,
            schemaName: "foo",
          },
        };
      }
    };
    return source;
  }

  async function readAll(cachingSource: CachingIterableSource): Promise<number> {
    let messages = 0;
    for await (const result of cachingSource.messageIterator({
      topics: mockTopicSelection("a"),
    })) {
      if (result.type === "message-event") {
        messages++;
        // Lets the cache know which blocks are behind the read head and therefore evictable.
        cachingSource.setCurrentReadHead(result.msgEvent.receiveTime);
      }
    }
    return messages;
  }

  afterEach(() => {
    setTelemetrySink(undefined);
  });

  it("should count one miss for a source read and one hit for a cached re-read, per block lookup", async () => {
    // Given: 8 messages of 10 bytes that fit in a single cache block
    const sink = installTestTelemetrySink();
    const cachingSource = new CachingIterableSource(makeSource(8, 10));
    await cachingSource.initialize();

    // When: the range is read twice
    const firstRead = await readAll(cachingSource);
    const secondRead = await readAll(cachingSource);

    // Then: counts are per block lookup, not per message
    expect(firstRead).toBe(8);
    expect(secondRead).toBe(8);
    const samples = publishAndCollect(sink);
    expect(samples.get("pipeline.sourceCache.misses")).toMatchObject({
      value: 1,
      unit: "count",
      scope: "pipeline",
      metricType: "counter",
    });
    expect(samples.get("pipeline.sourceCache.hits")).toMatchObject({
      value: 1,
      unit: "count",
    });
    expect(samples.get("pipeline.sourceCache.bytes")).toMatchObject({
      value: 80,
      unit: "bytes",
      metricType: "gauge",
    });
    expect(samples.has("pipeline.sourceCache.evictions")).toBe(false);
  });

  it("should count evicted blocks and gauge the remaining cache bytes", async () => {
    // Given: a cache that holds at most two 101-byte messages, one per block
    const sink = installTestTelemetrySink();
    const cachingSource = new CachingIterableSource(makeSource(8, 101), {
      maxBlockSize: 102,
      maxTotalSize: 202,
    });
    await cachingSource.initialize();

    // When
    await readAll(cachingSource);

    // Then: blocks [0, 2), [2, 4) and [4, 6) s were evicted; [6, 10] s remains
    expect(cachingSource.loadedRanges()).toEqual([{ start: 0.6, end: 1 }]);
    const samples = publishAndCollect(sink);
    expect(samples.get("pipeline.sourceCache.evictions")).toMatchObject({
      value: 3,
      unit: "count",
      metricType: "counter",
    });
    expect(samples.get("pipeline.sourceCache.bytes")?.value).toBe(cachingSource.getCacheSize());
    expect(cachingSource.getCacheSize()).toBeLessThanOrEqual(202);
  });

  it("should gauge zero bytes after terminate releases the cache", async () => {
    // Given
    const sink = installTestTelemetrySink();
    const cachingSource = new CachingIterableSource(makeSource(4, 10));
    await cachingSource.initialize();
    await readAll(cachingSource);

    // When
    await cachingSource.terminate();

    // Then
    expect(publishAndCollect(sink).get("pipeline.sourceCache.bytes")?.value).toBe(0);
  });

  it("should not record anything when telemetry is disabled", async () => {
    // Given
    const telemetry = installDisabledTelemetry();
    const cachedSource = new CachingIterableSource(makeSource(8, 10));
    const evictingSource = new CachingIterableSource(makeSource(8, 101), {
      maxBlockSize: 102,
      maxTotalSize: 202,
    });
    await cachedSource.initialize();
    await evictingSource.initialize();

    // When: a miss, a hit, evictions, block finalization and terminate
    await readAll(cachedSource);
    await readAll(cachedSource);
    await readAll(evictingSource);
    await cachedSource.terminate();

    // Then
    expect(telemetry.gauge).not.toHaveBeenCalled();
    expect(telemetry.counter).not.toHaveBeenCalled();
  });
});
