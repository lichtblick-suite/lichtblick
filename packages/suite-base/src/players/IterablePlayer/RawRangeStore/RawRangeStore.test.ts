// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { compare } from "@lichtblick/rostime";
import { Immutable } from "@lichtblick/suite";
import RawResultBuilder from "@lichtblick/suite-base/testing/builders/RawResultBuilder";
import { BufferedTelemetrySink, setTelemetrySink } from "@lichtblick/suite-base/util/telemetry";

import { IIterableSource, MessageIteratorArgs } from "../IIterableSource";
import { RANGE_STORE_METRICS } from "../constants";
import { RangeEntry } from "./RangeEntry";
import { RawRangeStore } from "./RawRangeStore";
import { RawResult } from "./types";
import {
  installDisabledTelemetry,
  installTestTelemetrySink,
  publishAndCollect,
} from "../testing/telemetryTestUtils";

const FAST = { quietMs: 1, maxWaitMs: 5 };

function message(topic: string, sec: number): RawResult {
  return RawResultBuilder.message({
    topic,
    receiveTime: { sec, nsec: 0 },
    message: new Uint8Array([sec]),
  });
}

/** Like a real source: yields in time order, only the requested topics, with fresh buffers. */
function createSource(results: RawResult[]) {
  const returned = jest.fn();
  const messageIterator = jest.fn((args: Immutable<MessageIteratorArgs>) => {
    const iterator = (async function* (): AsyncGenerator<RawResult> {
      for (const result of results) {
        if (result.type === "message-event") {
          if (!args.topics.has(result.msgEvent.topic)) {
            continue;
          }
          if (args.start != undefined && compare(result.msgEvent.receiveTime, args.start) < 0) {
            continue;
          }
          yield {
            ...result,
            msgEvent: { ...result.msgEvent, message: result.msgEvent.message.slice() },
          };
          continue;
        }
        yield result;
      }
    })();
    const originalReturn = iterator.return.bind(iterator);
    iterator.return = async (value) => {
      returned();
      return await originalReturn(value);
    };
    return iterator;
  });
  const source: IIterableSource<Uint8Array> = {
    initialize: jest.fn(),
    getBackfillMessages: jest.fn(),
    messageIterator,
  };
  return { source, messageIterator, returned };
}

function fullRead(store: RawRangeStore, topic: string, abort?: AbortSignal) {
  return store.messageIterator({
    topics: new Map([[topic, { topic }]]),
    consumptionType: "full",
    abort,
  });
}

async function collect(iterator: AsyncIterableIterator<RawResult>): Promise<RawResult[]> {
  const out: RawResult[] = [];
  for await (const result of iterator) {
    out.push(result);
  }
  return out;
}

const only = (results: RawResult[], topic: string) =>
  results.filter((r) => r.type === "message-event" && r.msgEvent.topic === topic);

describe("RawRangeStore", () => {
  const stream = [message("/a", 1), message("/b", 2), message("/c", 3), message("/a", 4)];

  it("should read topics requested together in one pass and give each reader only its topic", async () => {
    // Given
    const { source, messageIterator } = createSource(stream);
    const store = new RawRangeStore(source, FAST);

    // When
    const [a, b] = await Promise.all([
      collect(fullRead(store, "/a")),
      collect(fullRead(store, "/b")),
    ]);

    // Then
    expect(messageIterator).toHaveBeenCalledTimes(1);
    expect([...messageIterator.mock.calls[0]![0].topics.keys()]).toEqual(["/a", "/b"]);
    expect(a).toEqual(only(stream, "/a"));
    expect(b).toEqual(only(stream, "/b"));
  });

  it("should let other tasks run while it serves stored data", async () => {
    // Given: a complete entry, and a clock where every reading is 5 ms later
    const many = Array.from({ length: 20 }, (_, index) => message("/a", index + 1));
    const store = new RawRangeStore(createSource(many).source, FAST);
    await collect(fullRead(store, "/a"));
    let now = performance.now();
    const clock = jest.spyOn(performance, "now").mockImplementation(() => (now += 5));

    // When: only microtasks run, then the event loop gets turns
    let done = false;
    const reading = collect(fullRead(store, "/a")).then((results) => {
      done = true;
      return results;
    });
    for (let index = 0; index < 1000; index++) {
      await Promise.resolve();
    }
    const doneWithMicrotasksOnly = done;
    const results = await reading;
    clock.mockRestore();

    // Then
    expect(doneWithMicrotasksOnly).toBe(false);
    expect(results).toEqual(many);
  });

  it("should serve readers of the same topic from one read with independent bytes", async () => {
    // Given
    const { source, messageIterator } = createSource(stream);
    const store = new RawRangeStore(source, FAST);

    // When
    const [first, second] = await Promise.all([
      collect(fullRead(store, "/a")),
      collect(fullRead(store, "/a")),
    ]);
    const firstMessage = first[0]!;
    if (firstMessage.type === "message-event") {
      firstMessage.msgEvent.message[0] = 42;
    }

    // Then
    expect(messageIterator).toHaveBeenCalledTimes(1);
    expect(second).toEqual(only(stream, "/a"));
  });

  it("should serve a reader that comes after loading finished from memory", async () => {
    // Given
    const { source, messageIterator } = createSource(stream);
    const store = new RawRangeStore(source, FAST);
    await collect(fullRead(store, "/a"));

    // When
    const late = await collect(fullRead(store, "/a"));

    // Then
    expect(messageIterator).toHaveBeenCalledTimes(1);
    expect(late).toEqual(only(stream, "/a"));
  });

  it("should give a reader that joins while loading everything from the start", async () => {
    // Given
    const many = Array.from({ length: 200 }, (_, sec) => message("/a", sec));
    const { source, messageIterator } = createSource(many);
    const store = new RawRangeStore(source, FAST);
    const early = fullRead(store, "/a");
    await early.next();

    // When
    const [rest, joined] = await Promise.all([collect(early), collect(fullRead(store, "/a"))]);

    // Then
    expect(messageIterator).toHaveBeenCalledTimes(1);
    expect(rest).toEqual(many.slice(1));
    expect(joined).toEqual(many);
  });

  it("should stop the pass when the last reader of a loading topic leaves", async () => {
    // Given
    const endless = Array.from({ length: 100_000 }, (_, sec) => message("/a", sec));
    const { source, messageIterator, returned } = createSource(endless);
    const store = new RawRangeStore(source, FAST);
    const reader = fullRead(store, "/a");
    await reader.next();

    // When
    await reader.return!();

    // Then
    expect(returned).toHaveBeenCalled();
    expect(messageIterator.mock.calls[0]![0].abort?.aborted).toBe(true);
  });

  it("should not let a reader that stops pulling block the others", async () => {
    // Given
    const { source } = createSource(stream);
    const store = new RawRangeStore(source, FAST);
    const idle = fullRead(store, "/a");
    await idle.next();

    // When
    const b = await collect(fullRead(store, "/b"));

    // Then
    expect(b).toEqual(only(stream, "/b"));
  });

  it("should not keep alerts and stamps", async () => {
    // Given
    const alert = RawResultBuilder.alert();
    const stamp = RawResultBuilder.stamp(9);
    const { source } = createSource([alert, ...stream, stamp]);
    const store = new RawRangeStore(source, FAST);

    // When
    const [a, b] = await Promise.all([
      collect(fullRead(store, "/a")),
      collect(fullRead(store, "/b")),
    ]);

    // Then
    expect(a).toEqual(only(stream, "/a"));
    expect(b).toEqual(only(stream, "/b"));
  });

  it.each([
    ["bounded", { start: { sec: 2, nsec: 0 } }],
    ["partial", { consumptionType: "partial" as const }],
  ])("should pass %s reads straight to the source", async (_, extra) => {
    // Given
    const { source, messageIterator } = createSource(stream);
    const store = new RawRangeStore(source, FAST);
    const args = { topics: new Map([["/a", { topic: "/a" }]]), consumptionType: "full" as const };

    // When
    await collect(store.messageIterator({ ...args, ...extra }));

    // Then
    expect(messageIterator).toHaveBeenCalledWith({ ...args, ...extra });
  });

  it("should send readers to their own read when the pass ends right after an alert", async () => {
    // Given: the shared pass stops after an alert, like a ROS 1 bag with a bad connection
    const full = [message("/a", 1), message("/b", 1), message("/a", 2), message("/b", 2)];
    const { source, messageIterator } = createSource(full);
    messageIterator.mockImplementationOnce(() =>
      (async function* (): AsyncGenerator<RawResult> {
        yield full[0]!;
        yield full[1]!;
        yield RawResultBuilder.alert();
      })(),
    );
    const store = new RawRangeStore(source, FAST);

    // When
    const [a, b] = await Promise.all([
      collect(fullRead(store, "/a")),
      collect(fullRead(store, "/b")),
    ]);
    const callsBefore = messageIterator.mock.calls.length;
    await collect(fullRead(store, "/a"));

    // Then: every topic got its full history, and the partial data was not kept
    expect(a).toEqual(only(full, "/a"));
    expect(b).toEqual(only(full, "/b"));
    expect(messageIterator.mock.calls).toHaveLength(callsBefore + 1);
  });

  it("should pass multi-topic reads straight to the source", async () => {
    // Given
    const { source, messageIterator } = createSource(stream);
    const store = new RawRangeStore(source, FAST);
    const args = {
      topics: new Map([
        ["/a", { topic: "/a" }],
        ["/b", { topic: "/b" }],
      ]),
      consumptionType: "full" as const,
    };

    // When
    const results = await collect(store.messageIterator(args));

    // Then
    expect(messageIterator).toHaveBeenCalledWith(args);
    expect(results).toHaveLength(3);
  });

  it("should fail the readers of a failed pass and read again on the next request", async () => {
    // Given
    const { source, messageIterator } = createSource(stream);
    messageIterator.mockImplementationOnce(() =>
      (async function* () {
        yield message("/a", 1);
        throw new Error("broken file");
      })(),
    );
    const store = new RawRangeStore(source, FAST);

    // When
    const failed = collect(fullRead(store, "/a"));
    await expect(failed).rejects.toThrow("broken file");
    const retried = await collect(fullRead(store, "/a"));

    // Then
    expect(messageIterator).toHaveBeenCalledTimes(2);
    expect(retried).toEqual(only(stream, "/a"));
  });

  it("should fail the readers and read again when the source can't start a read", async () => {
    // Given
    const { source, messageIterator } = createSource(stream);
    messageIterator.mockImplementationOnce(() => {
      throw new Error("cannot open");
    });
    const store = new RawRangeStore(source, FAST);

    // When
    const failed = collect(fullRead(store, "/a"));
    await expect(failed).rejects.toThrow("cannot open");
    const retried = await collect(fullRead(store, "/a"));

    // Then
    expect(retried).toEqual(only(stream, "/a"));
  });

  it("should end a waiting reader when its abort signal fires", async () => {
    // Given
    const { source } = createSource(stream);
    source.messageIterator = jest.fn(() =>
      (async function* () {
        await new Promise(() => {});
        yield message("/a", 1);
      })(),
    );
    const store = new RawRangeStore(source, FAST);
    const controller = new AbortController();
    const reader = fullRead(store, "/a", controller.signal);
    const pending = reader.next();

    // When
    controller.abort();

    // Then
    await expect(pending).resolves.toEqual({ done: true, value: undefined });
  });

  it("should end a reader whose abort fires while it gives other tasks a turn", async () => {
    // Given: a complete entry, and a clock that makes the reader yield before every message
    const { source } = createSource(stream);
    const store = new RawRangeStore(source, FAST);
    await collect(fullRead(store, "/a"));
    let now = performance.now();
    jest.spyOn(performance, "now").mockImplementation(() => (now += 10));
    const controller = new AbortController();
    const reader = fullRead(store, "/a", controller.signal);
    const pending = reader.next();

    // When
    controller.abort();

    // Then
    await expect(pending).resolves.toEqual({ done: true, value: undefined });
  });

  it("should give a reader created before another one cancelled the topic all its messages", async () => {
    // Given: the first pass delivers one message and then stalls
    const { source, messageIterator } = createSource(stream);
    messageIterator.mockImplementationOnce(() =>
      (async function* (): AsyncGenerator<RawResult> {
        yield message("/a", 1);
        await new Promise(() => {});
      })(),
    );
    const store = new RawRangeStore(source, FAST);
    const late = fullRead(store, "/a");
    const early = fullRead(store, "/a");
    await early.next();

    // When: the only started reader leaves, which cancels the loading topic
    await early.return!();
    const results = await collect(late);

    // Then
    expect(results).toEqual(only(stream, "/a"));
    expect(messageIterator).toHaveBeenCalledTimes(2);
  });

  it("should not start a read for an iterator returned before its first next()", async () => {
    // Given
    const { source, messageIterator } = createSource(stream);
    const store = new RawRangeStore(source, FAST);
    const reader = fullRead(store, "/a");

    // When: the panel cancels before reading, e.g. it unmounts right away
    await reader.return!();
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Then
    expect(messageIterator).not.toHaveBeenCalled();
  });

  it("should close the source read when storing a result fails", async () => {
    // Given
    const { source, returned } = createSource(stream);
    jest.spyOn(RangeEntry.prototype, "append").mockImplementation(() => {
      throw new Error("out of memory");
    });
    const store = new RawRangeStore(source, FAST);

    // When
    const reading = collect(fullRead(store, "/a"));

    // Then
    await expect(reading).rejects.toThrow("out of memory");
    expect(returned).toHaveBeenCalled();
  });

  it("should end readers and not read for new requests after close", async () => {
    // Given
    const endless = Array.from({ length: 100_000 }, (_, sec) => message("/a", sec));
    const { source, messageIterator, returned } = createSource(endless);
    const store = new RawRangeStore(source, FAST);
    const reader = fullRead(store, "/a");
    await reader.next();

    // When
    store.close();
    const late = await collect(fullRead(store, "/b"));

    // Then
    expect(returned).toHaveBeenCalled();
    expect(messageIterator.mock.calls[0]![0].abort?.aborted).toBe(true);
    expect(await reader.next()).toEqual({ done: true, value: undefined });
    expect(late).toEqual([]);
    expect(messageIterator).toHaveBeenCalledTimes(1);
  });

  describe("budget", () => {
    // One message per chunk, so every message seals a chunk and the budget is checked.
    const SMALL = { ...FAST, targetChunkMessages: 1, targetChunkBytes: 1000 };
    const big = (topic: string, sec: number, fill = sec) =>
      RawResultBuilder.message({
        topic,
        receiveTime: { sec, nsec: 0 },
        message: new Uint8Array(1000).fill(fill),
      });
    const sixOnA = [1, 2, 3, 4, 5, 6].map((sec) => big("/a", sec));

    it("should drop the least recently used finished topic nobody reads", async () => {
      // Given: room for about two of the three topics
      const threeTopics = ["/a", "/b", "/c"].flatMap((topic) => [big(topic, 1), big(topic, 2)]);
      const { source, messageIterator } = createSource(threeTopics);
      const store = new RawRangeStore(source, { ...SMALL, maxBytes: 4500 });
      await collect(fullRead(store, "/a"));
      await collect(fullRead(store, "/b"));

      // When
      await collect(fullRead(store, "/c"));
      const callsBefore = messageIterator.mock.calls.length;
      const b = await collect(fullRead(store, "/b"));
      const a = await collect(fullRead(store, "/a"));

      // Then: /b came from memory, /a had to be read again
      expect(b).toEqual(only(threeTopics, "/b"));
      expect(a).toEqual(only(threeTopics, "/a"));
      expect(messageIterator.mock.calls).toHaveLength(callsBefore + 1);
      expect([...messageIterator.mock.calls.at(-1)![0].topics.keys()]).toEqual(["/a"]);
    });

    it("should drop chunks every reader has passed before ones a reader still needs", async () => {
      // Given: /b's reader waits at its first chunk while /a's reader moves ahead
      const both = [big("/b", 1), big("/b", 2), big("/b", 3)].concat(
        [1, 2, 3, 4, 5, 6].map((sec) => big("/a", sec)),
      );
      const { source, messageIterator } = createSource(both);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      // The pass pauses after /a's third message until /a's reader has it.
      messageIterator.mockImplementationOnce(() =>
        (async function* (): AsyncGenerator<RawResult> {
          for (const [index, result] of both.entries()) {
            if (index === 6) {
              await gate;
            }
            yield result;
          }
        })(),
      );
      // Room for seven of the nine chunks.
      const store = new RawRangeStore(source, { ...SMALL, maxBytes: 7500 });
      const b = fullRead(store, "/b");
      const a = fullRead(store, "/a");
      const [firstBResult, firstAResult] = await Promise.all([b.next(), a.next()]);
      const firstB = firstBResult.value as RawResult;
      const firstA = [firstAResult, await a.next(), await a.next()].map(
        (r) => r.value as RawResult,
      );

      // When: /b's reader only continues after /a is done
      release();
      const restA = await collect(a);
      const restB = await collect(b);

      // Then: no reader had to read on its own
      expect(messageIterator).toHaveBeenCalledTimes(1);
      expect([...firstA, ...restA]).toEqual(only(both, "/a"));
      expect([firstB, ...restB]).toEqual(only(both, "/b"));
    });

    it("should not send a reader to its own read when it finished a chunk before it was sealed", async () => {
      // Given: the reader reads the first message while its chunk is still open
      const two = [big("/a", 1), big("/a", 2)];
      const { source, messageIterator } = createSource(two);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      messageIterator.mockImplementationOnce(() =>
        (async function* (): AsyncGenerator<RawResult> {
          yield two[0]!;
          await gate;
          yield two[1]!;
        })(),
      );
      // The second message seals the first chunk, and the budget only fits the new open chunk.
      const store = new RawRangeStore(source, {
        ...FAST,
        targetChunkBytes: 1500,
        maxBytes: 67_000,
      });
      const reader = fullRead(store, "/a");
      const first = (await reader.next()).value as RawResult;

      // When
      release();
      await new Promise((resolve) => setTimeout(resolve, 20));
      const rest = await collect(reader);

      // Then
      expect([first, ...rest]).toEqual(two);
      expect(messageIterator).toHaveBeenCalledTimes(1);
    });

    it("should let a reader whose next chunk was dropped continue with its own read", async () => {
      // Given: several messages with different bytes share the time where the reader stops
      const sameTimeTies = [1, 2, 3, 3, 3, 4, 5, 6, 7, 8].map((sec, index) =>
        big("/a", sec, index),
      );
      const { source, messageIterator } = createSource(sameTimeTies);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      // The shared pass pauses after three messages until the reader has them.
      messageIterator.mockImplementationOnce(() =>
        (async function* (): AsyncGenerator<RawResult> {
          for (const [index, result] of sameTimeTies.entries()) {
            if (index === 3) {
              await gate;
            }
            yield result;
          }
        })(),
      );
      const store = new RawRangeStore(source, { ...SMALL, maxBytes: 3500 });
      const reader = fullRead(store, "/a");
      const firstThree = [await reader.next(), await reader.next(), await reader.next()].map(
        (r) => r.value as RawResult,
      );
      release();
      await new Promise((resolve) => setTimeout(resolve, 20));

      // When
      const rest = await collect(reader);

      // Then: every message exactly once, resumed at the last delivered time
      expect([...firstThree, ...rest]).toEqual(sameTimeTies);
      expect(messageIterator).toHaveBeenLastCalledWith(
        expect.objectContaining({ start: { sec: 3, nsec: 0 } }),
      );
    });

    it("should not deliver results of a reader's own read after close", async () => {
      // Given: the reader's next chunk was dropped, and its own read waits at a gate
      const { source, messageIterator } = createSource(sixOnA);
      const store = new RawRangeStore(source, { ...SMALL, maxBytes: 2500 });
      const reader = fullRead(store, "/a");
      await reader.next();
      await new Promise((resolve) => setTimeout(resolve, 20));
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      messageIterator.mockImplementationOnce(() =>
        (async function* (): AsyncGenerator<RawResult> {
          await gate;
          yield* sixOnA.slice(1);
        })(),
      );
      const pending = reader.next();
      await new Promise((resolve) => setTimeout(resolve, 0));

      // When
      store.close();
      release();

      // Then
      await expect(pending).resolves.toEqual({ done: true, value: undefined });
    });

    it("should stop a reader's own fallback iterator when the store closes", async () => {
      // Given: the reader's next chunk was dropped and its fallback read is pending
      const { source, messageIterator } = createSource(sixOnA);
      const store = new RawRangeStore(source, { ...SMALL, maxBytes: 2500 });
      const reader = fullRead(store, "/a");
      await reader.next();
      await new Promise((resolve) => setTimeout(resolve, 20));
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const fallbackIterator = (async function* (): AsyncGenerator<RawResult> {
        await gate;
        yield* sixOnA.slice(1);
      })();
      const originalReturn = fallbackIterator.return.bind(fallbackIterator);
      const fallbackReturn = jest.fn(async () => {
        release();
        return await originalReturn(undefined);
      });
      fallbackIterator.return = fallbackReturn;
      messageIterator.mockImplementationOnce(() => fallbackIterator);
      const pending = reader.next();
      await new Promise((resolve) => setTimeout(resolve, 0));

      // When
      store.close();

      // Then
      expect(fallbackReturn).toHaveBeenCalledTimes(1);
      await expect(pending).resolves.toEqual({ done: true, value: undefined });
    });

    it("should respect a dynamic maxBytes budget function", async () => {
      // Given: enough budget for both /a and /b at first
      let budget = 20_000;
      const onA = [1, 2].map((sec) => big("/a", sec));
      const onB = [1, 2].map((sec) => big("/b", sec));
      const { source, messageIterator } = createSource([...onA, ...onB]);
      const store = new RawRangeStore(source, { ...SMALL, maxBytes: () => budget });
      await collect(fullRead(store, "/a"));

      // When: the budget shrinks before /b is loaded
      budget = 2500;
      await collect(fullRead(store, "/b"));
      const passesBefore = messageIterator.mock.calls.length;
      await collect(fullRead(store, "/a"));

      // Then: /a was evicted when /b exceeded the shrunk budget, so reading /a hits the source again
      expect(messageIterator.mock.calls).toHaveLength(passesBefore + 1);
    });

    it("should read straight from the source for a topic whose start was dropped", async () => {
      // Given
      const { source, messageIterator } = createSource(sixOnA);
      const store = new RawRangeStore(source, { ...SMALL, maxBytes: 2500 });
      const holder = fullRead(store, "/a");
      await holder.next();
      await new Promise((resolve) => setTimeout(resolve, 20));

      // When
      const callsBefore = messageIterator.mock.calls.length;
      const late = await collect(fullRead(store, "/a"));

      // Then: the late reader got its own source read
      expect(messageIterator.mock.calls).toHaveLength(callsBefore + 1);
      expect(late).toEqual(sixOnA);
      await holder.return!();
    });

    it("should keep the topic again once nobody reads its partial entry", async () => {
      // Given
      const { source } = createSource(sixOnA);
      const store = new RawRangeStore(source, { ...SMALL, maxBytes: 2500 });
      const holder = fullRead(store, "/a");
      await holder.next();
      await new Promise((resolve) => setTimeout(resolve, 20));

      // When
      await holder.return!();
      const sink = installTestTelemetrySink();
      const next = await collect(fullRead(store, "/a"));

      // Then: the request was served by a new store entry, not passed straight through
      const samples = publishAndCollect(sink);
      setTelemetrySink(undefined);
      expect(next).toEqual(sixOnA);
      expect(samples.get(RANGE_STORE_METRICS.passthrough)).toBeUndefined();
      expect(samples.get(RANGE_STORE_METRICS.misses)?.value).toBe(1);
    });

    it("should read straight from the source when not even one chunk fits the budget", async () => {
      // Given
      const { source, messageIterator } = createSource(stream);
      const store = new RawRangeStore(source, { ...FAST, maxBytes: () => 0 });

      // When
      const [a, b] = await Promise.all([
        collect(fullRead(store, "/a")),
        collect(fullRead(store, "/b")),
      ]);

      // Then: no shared pass, each reader read on its own
      expect(a).toEqual(only(stream, "/a"));
      expect(b).toEqual(only(stream, "/b"));
      expect(messageIterator.mock.calls.map(([args]) => [...args.topics.keys()])).toEqual([
        ["/a"],
        ["/b"],
      ]);
    });

    it("should drop idle topics when trimmed after the budget shrank", async () => {
      // Given
      let budget = 20_000;
      const { source, messageIterator } = createSource(sixOnA);
      const store = new RawRangeStore(source, { ...SMALL, maxBytes: () => budget });
      await collect(fullRead(store, "/a"));
      const callsBefore = messageIterator.mock.calls.length;

      // When
      budget = 0;
      store.trim();
      const again = await collect(fullRead(store, "/a"));

      // Then: the topic was dropped, so it is read from the source again
      expect(again).toEqual(sixOnA);
      expect(messageIterator.mock.calls).toHaveLength(callsBefore + 1);
    });

    it("should release a dropped topic that shared a finished pass with a kept one", async () => {
      // Given: /a and /b loaded in one pass, and weak handles on their entries
      setFlagsFromString("--expose-gc");
      const gc = runInNewContext("gc") as () => void;
      let budget = 20_000;
      const both = [big("/a", 1), big("/a", 2), big("/b", 1), big("/b", 2)];
      const store = new RawRangeStore(createSource(both).source, {
        ...SMALL,
        maxBytes: () => budget,
      });
      const spy = jest.spyOn(RangeEntry.prototype, "finish");
      await Promise.all([collect(fullRead(store, "/a")), collect(fullRead(store, "/b"))]);
      const entries = spy.mock.contexts.map((entry) => new WeakRef(entry as RangeEntry));
      spy.mockRestore();

      // When: the budget only fits one topic, so the least recently used /a is dropped
      budget = 2500;
      store.trim();
      await new Promise((resolve) => setTimeout(resolve, 0));
      gc();

      // Then
      expect(entries.map((ref) => ref.deref()?.topic)).toEqual([undefined, "/b"]);
    });
  });

  describe("telemetry", () => {
    const big = (topic: string, sec: number) =>
      RawResultBuilder.message({
        topic,
        receiveTime: { sec, nsec: 0 },
        message: new Uint8Array(1000).fill(sec),
      });

    /** Latest cumulative value per metric and `reason` label. */
    function countersByReason(sink: BufferedTelemetrySink): Map<string, number> {
      sink.publishNow();
      const out = new Map<string, number>();
      for (const record of sink.drain().records) {
        if (record.kind === "sample") {
          out.set(`${record.metric}:${record.labels?.reason ?? ""}`, record.value);
        }
      }
      return out;
    }

    afterEach(() => {
      setTelemetrySink(undefined);
    });

    it("should count misses, hits and passes, and gauge the kept bytes", async () => {
      // Given
      const sink = installTestTelemetrySink();
      const store = new RawRangeStore(createSource(stream).source, FAST);

      // When: two topics read together, then one of them again
      await Promise.all([collect(fullRead(store, "/a")), collect(fullRead(store, "/b"))]);
      await collect(fullRead(store, "/a"));

      // Then
      const samples = publishAndCollect(sink);
      expect(samples.get(RANGE_STORE_METRICS.misses)).toMatchObject({
        value: 2,
        unit: "count",
        scope: "pipeline",
        metricType: "counter",
      });
      expect(samples.get(RANGE_STORE_METRICS.hits)?.value).toBe(1);
      expect(samples.get(RANGE_STORE_METRICS.passes)?.value).toBe(1);
      expect(samples.get(RANGE_STORE_METRICS.bytes)).toMatchObject({
        unit: "bytes",
        metricType: "gauge",
      });
      expect(samples.get(RANGE_STORE_METRICS.bytes)!.value).toBeGreaterThan(0);
    });

    it("should count evictions by reason, fallbacks and pass-through requests", async () => {
      // Given: one message per chunk and room for two chunks
      const sink = installTestTelemetrySink();
      const six = [1, 2, 3, 4, 5, 6].map((sec) => big("/a", sec));
      const store = new RawRangeStore(createSource(six).source, {
        ...FAST,
        targetChunkMessages: 1,
        targetChunkBytes: 1000,
        maxBytes: 2500,
      });
      const reader = fullRead(store, "/a");
      await reader.next();
      await new Promise((resolve) => setTimeout(resolve, 20));

      // When: a second request arrives, then the first reader continues
      await collect(fullRead(store, "/a"));
      await collect(reader);

      // Then
      const counters = countersByReason(sink);
      expect(counters.get(`${RANGE_STORE_METRICS.evictions}:unreadChunk`)).toBeGreaterThan(0);
      expect(counters.get(`${RANGE_STORE_METRICS.fallbacks}:`)).toBe(1);
      expect(counters.get(`${RANGE_STORE_METRICS.passthrough}:`)).toBe(1);
    });

    it("should gauge zero kept bytes after a pass fails", async () => {
      // Given: every message seals a chunk, then the read fails
      const sink = installTestTelemetrySink();
      const { source, messageIterator } = createSource([]);
      messageIterator.mockImplementationOnce(() =>
        (async function* (): AsyncGenerator<RawResult> {
          yield big("/a", 1);
          yield big("/a", 2);
          throw new Error("broken file");
        })(),
      );
      const store = new RawRangeStore(source, { ...FAST, targetChunkMessages: 1 });

      // When
      await expect(collect(fullRead(store, "/a"))).rejects.toThrow("broken file");

      // Then
      expect(publishAndCollect(sink).get(RANGE_STORE_METRICS.bytes)?.value).toBe(0);
    });

    it("should gauge the kept bytes again when the last reader of a loading topic leaves", async () => {
      // Given: /a has stored chunks, and /b keeps the pass open while it waits
      const sink = installTestTelemetrySink();
      const { source, messageIterator } = createSource([]);
      messageIterator.mockImplementationOnce(() =>
        (async function* (): AsyncGenerator<RawResult> {
          yield big("/a", 1);
          yield big("/a", 2);
          await new Promise(() => {});
        })(),
      );
      const store = new RawRangeStore(source, { ...FAST, targetChunkMessages: 1 });
      void fullRead(store, "/b").next();
      const a = fullRead(store, "/a");
      await a.next();
      await a.next();
      expect(publishAndCollect(sink).get(RANGE_STORE_METRICS.bytes)?.value).toBeGreaterThan(0);

      // When
      await a.return!();

      // Then
      expect(publishAndCollect(sink).get(RANGE_STORE_METRICS.bytes)?.value).toBe(0);
      expect(messageIterator.mock.calls[0]![0].abort?.aborted).toBe(false);
      store.close();
    });

    it("should record nothing when telemetry is disabled", async () => {
      // Given
      const telemetry = installDisabledTelemetry();
      const store = new RawRangeStore(createSource(stream).source, FAST);

      // When
      await collect(fullRead(store, "/a"));
      store.close();

      // Then
      expect(telemetry.counter).not.toHaveBeenCalled();
      expect(telemetry.gauge).not.toHaveBeenCalled();
    });
  });
});
