// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Condvar } from "@lichtblick/den/async";
import { compare } from "@lichtblick/rostime";
import { Immutable, MessageEvent } from "@lichtblick/suite";
import { getTelemetry } from "@lichtblick/suite-base/util/telemetry";

import {
  GetBackfillMessagesArgs,
  IIterableSource,
  Initialization,
  ISerializedIterableSource,
  MessageIteratorArgs,
} from "../IIterableSource";
import { DEFAULT_OPTIONS, stopSourceIterator } from "../SharedRangeReader";
import { RANGE_STORE_METRICS } from "../constants";
import { RangeEntry } from "./RangeEntry";
import { DEFAULT_CHUNK_TARGET_BYTES, DEFAULT_MAX_STORE_BYTES, STORE_SLICE_MS } from "./constants";
import { ChunkPosition, RangeEntryOptions, RawResult } from "./types";

type EvictionReason = "idleTopic" | "readChunk" | "unreadChunk";

function countTelemetry(metric: string, reason?: EvictionReason): void {
  const telemetry = getTelemetry();
  if (telemetry.isEnabled()) {
    telemetry.counter(metric, 1, "count", "pipeline", reason ? { reason } : undefined);
  }
}

// Shared by all passes and readers: together they get one slice of each task.
let sliceStart = 0;

/** Gives the browser a turn once the store and its readers have worked for a slice. */
async function yieldIfBusy(): Promise<void> {
  if (performance.now() - sliceStart < STORE_SLICE_MS) {
    return;
  }
  await nextTask();
  sliceStart = performance.now();
}

async function nextTask(): Promise<void> {
  await new Promise<void>((resolve) => {
    if (typeof MessageChannel === "undefined") {
      setTimeout(resolve, 0);
      return;
    }
    // Unlike nested setTimeout calls, a message is not delayed by at least 4 ms.
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(undefined);
  });
}

export type RawRangeStoreOptions = {
  /** Start a pass once no new topic was requested for this long. */
  quietMs: number;
  /** Start a pass at the latest this long after the first request it collects. */
  maxWaitMs: number;
  /** Raw bytes to keep; above it the least recently used data is dropped. */
  maxBytes: number | (() => number);
} & RangeEntryOptions;

type Pass = { iterator: AsyncIterator<RawResult>; slots: Set<Slot>; abort: AbortController };
type Slot = {
  entry: RangeEntry;
  changed: Condvar;
  pass?: Pass;
  lastUsed: number;
  // Where each active reader is; chunks before all of them were read by everyone.
  cursors: Set<ChunkPosition>;
};
/** Receive time of the last message a reader got, and how many it got at that time. */
type Checkpoint = { sec: number; nsec: number; count: number };

function updateCheckpoint(checkpoint: Checkpoint, result: RawResult): void {
  if (result.type !== "message-event") {
    return;
  }
  const { sec, nsec } = result.msgEvent.receiveTime;
  if (checkpoint.count > 0 && sec === checkpoint.sec && nsec === checkpoint.nsec) {
    checkpoint.count++;
    return;
  }
  checkpoint.sec = sec;
  checkpoint.nsec = nsec;
  checkpoint.count = 1;
}

/**
 * For a reader that read everything loaded so far: undefined to wait for more, otherwise whether it
 * must continue with its own read. Throws the error of a failed entry.
 */
function atEndOfLoaded(entry: RangeEntry): boolean | undefined {
  switch (entry.status()) {
    case "complete":
      return false;
    case "abandoned":
      return true;
    case "failed":
      throw entry.error();
    case "loading":
      return undefined;
  }
}

/**
 * Keeps the raw bytes of full-range topic reads so every reader, now or later, is served from one
 * source pass. Topics requested close together share a pass. Readers get their own copies of the
 * bytes and decode them themselves, so they never share message objects. Every other read goes
 * straight to the source.
 */
export class RawRangeStore implements ISerializedIterableSource {
  public readonly sourceType = "serialized";
  readonly #source: IIterableSource<Uint8Array>;
  readonly #options: Partial<RawRangeStoreOptions>;
  readonly #slots = new Map<string, Slot>();
  readonly #pending = new Set<string>();
  readonly #passes = new Set<Pass>();
  readonly #fallbacks = new Set<AsyncIterator<RawResult>>();
  #quietTimer: ReturnType<typeof setTimeout> | undefined;
  #maxWaitTimer: ReturnType<typeof setTimeout> | undefined;
  #closed = false;
  #clock = 0;

  public constructor(
    source: IIterableSource<Uint8Array>,
    options: Partial<RawRangeStoreOptions> = {},
  ) {
    this.#source = source;
    this.#options = options;
  }

  public async initialize(): Promise<Initialization> {
    return await this.#source.initialize();
  }

  public async getBackfillMessages(
    args: Immutable<GetBackfillMessagesArgs>,
  ): Promise<MessageEvent<Uint8Array>[]> {
    return await this.#source.getBackfillMessages(args);
  }

  public messageIterator(args: Immutable<MessageIteratorArgs>): AsyncIterableIterator<RawResult> {
    const [topic, ...others] = args.topics.keys();
    if (
      args.consumptionType !== "full" ||
      args.start != undefined ||
      args.end != undefined ||
      topic == undefined ||
      others.length > 0
    ) {
      return this.#source.messageIterator(args);
    }
    // Nothing is registered until the first next(): an iterator returned before it starts never
    // reaches the store's cleanup.
    return this.#read(topic, args);
  }

  /** Re-applies the budget, e.g. after another cache grew. */
  public trim(): void {
    this.#enforceBudget();
  }

  /** Stops all passes and ends every reader. Later shared requests end without reading. */
  public close(): void {
    this.#closed = true;
    clearTimeout(this.#quietTimer);
    clearTimeout(this.#maxWaitTimer);
    for (const pass of this.#passes) {
      pass.slots.clear();
      pass.abort.abort();
      stopSourceIterator(pass.iterator);
    }
    for (const iterator of this.#fallbacks) {
      stopSourceIterator(iterator);
    }
    this.#fallbacks.clear();
    for (const slot of this.#slots.values()) {
      slot.changed.notifyAll();
    }
    this.#slots.clear();
    this.#pending.clear();
    this.#publishBytes();
  }

  #slotFor(topic: string): Slot {
    let slot = this.#slots.get(topic);
    if (slot == undefined) {
      slot = {
        entry: new RangeEntry(topic, this.#options),
        changed: new Condvar(),
        lastUsed: this.#clock++,
        cursors: new Set(),
      };
      this.#slots.set(topic, slot);
      this.#schedule(topic);
    }
    return slot;
  }

  async *#read(topic: string, args: Immutable<MessageIteratorArgs>): AsyncGenerator<RawResult> {
    if (this.#closed) {
      return;
    }
    const existing = this.#slots.get(topic);
    // A partly dropped entry can't serve a read from the start, and storing without room for one
    // chunk only adds a delay.
    const targetChunkBytes = this.#options.targetChunkBytes ?? DEFAULT_CHUNK_TARGET_BYTES;
    if (
      existing?.entry.headEvicted() === true ||
      (existing == undefined && this.#maxBytes() < targetChunkBytes)
    ) {
      countTelemetry(RANGE_STORE_METRICS.passthrough);
      yield* this.#source.messageIterator(args);
      return;
    }
    countTelemetry(existing ? RANGE_STORE_METRICS.hits : RANGE_STORE_METRICS.misses);
    const checkpoint: Checkpoint = { sec: 0, nsec: 0, count: 0 };
    const evicted = yield* this.#readEntry(this.#slotFor(topic), args.abort, checkpoint);
    if (evicted) {
      yield* this.#readAlone(topic, args.abort, checkpoint);
    }
  }

  /** Reads from the entry; returns true if the reader's next chunk was dropped. */
  async *#readEntry(
    slot: Slot,
    abort: AbortSignal | undefined,
    checkpoint: Checkpoint,
  ): AsyncGenerator<RawResult, boolean> {
    const { entry, changed } = slot;
    const wake = () => {
      changed.notifyAll();
    };
    const stopped = () => this.#closed || abort?.aborted === true;
    entry.acquire();
    slot.lastUsed = this.#clock++;
    // The reader's position. Eviction may move it past a chunk the reader finished.
    const cursor: ChunkPosition = { chunk: 0, item: 0 };
    slot.cursors.add(cursor);
    abort?.addEventListener("abort", wake, { once: true });
    try {
      while (!stopped()) {
        const read = entry.readAt(cursor);
        if (read === "evicted") {
          return true;
        }
        if (read == undefined) {
          const cutOff = atEndOfLoaded(entry);
          if (cutOff != undefined) {
            return cutOff;
          }
          await changed.wait();
          continue;
        }
        cursor.chunk = read.next.chunk;
        cursor.item = read.next.item;
        updateCheckpoint(checkpoint, read.result);
        await yieldIfBusy();
        if (stopped()) {
          return false;
        }
        yield read.result;
      }
      return false;
    } finally {
      slot.cursors.delete(cursor);
      abort?.removeEventListener("abort", wake);
      this.#leave(slot);
    }
  }

  /** The last reader of a loading entry stops its load; of a partial entry, drops it. */
  #leave(slot: Slot): void {
    const { entry } = slot;
    if (entry.release() !== 0) {
      return;
    }
    if (entry.status() === "loading") {
      this.#cancel(slot);
    } else if (entry.headEvicted() && this.#slots.get(entry.topic) === slot) {
      // Nobody needs the partial data, so the next request reads and keeps the topic again.
      this.#slots.delete(entry.topic);
      this.#publishBytes();
    }
  }

  /** Continues with an own source read after the last message the reader got. */
  async *#readAlone(
    topic: string,
    abort: AbortSignal | undefined,
    checkpoint: Checkpoint,
  ): AsyncGenerator<RawResult> {
    const isClosed = () => this.#closed;
    if (isClosed()) {
      return;
    }
    const start = checkpoint.count > 0 ? { sec: checkpoint.sec, nsec: checkpoint.nsec } : undefined;
    countTelemetry(RANGE_STORE_METRICS.fallbacks);
    const iterator = this.#source.messageIterator({
      topics: new Map([[topic, { topic }]]),
      consumptionType: "full",
      start,
      abort,
    });
    this.#fallbacks.add(iterator);
    // shortcut: skips already delivered same-time messages by count, which relies on the source
    // returning them in the same order on every read (true for MCAP and for multi-file merges);
    // track identity if that changes.
    let skip = checkpoint.count;
    try {
      for (;;) {
        const next = await iterator.next();
        if (next.done === true || isClosed()) {
          return;
        }
        const result = next.value;
        if (skip > 0 && start != undefined && result.type === "message-event") {
          if (compare(result.msgEvent.receiveTime, start) === 0) {
            skip--;
            continue;
          }
          skip = 0;
        }
        yield result;
      }
    } finally {
      if (this.#fallbacks.delete(iterator)) {
        stopSourceIterator(iterator);
      }
    }
  }

  /** Nobody reads a loading entry anymore: drop it and stop its part of the pass. */
  #cancel(slot: Slot): void {
    const topic = slot.entry.topic;
    if (this.#slots.get(topic) === slot) {
      this.#slots.delete(topic);
      this.#publishBytes();
    }
    this.#pending.delete(topic);
    const pass = slot.pass;
    if (pass != undefined && pass.slots.delete(slot) && pass.slots.size === 0) {
      // Stops the worker cursor at its next message instead of after the pending batch.
      pass.abort.abort();
      stopSourceIterator(pass.iterator);
    }
  }

  #schedule(topic: string): void {
    this.#pending.add(topic);
    clearTimeout(this.#quietTimer);
    this.#quietTimer = setTimeout(() => {
      this.#startPass();
    }, this.#options.quietMs ?? DEFAULT_OPTIONS.quietMs);
    this.#maxWaitTimer ??= setTimeout(() => {
      this.#startPass();
    }, this.#options.maxWaitMs ?? DEFAULT_OPTIONS.maxWaitMs);
  }

  #startPass(): void {
    clearTimeout(this.#quietTimer);
    clearTimeout(this.#maxWaitTimer);
    this.#quietTimer = undefined;
    this.#maxWaitTimer = undefined;
    const slots = [...this.#pending].flatMap((topic) => this.#slots.get(topic) ?? []);
    this.#pending.clear();
    if (this.#closed || slots.length === 0) {
      return;
    }
    const abort = new AbortController();
    let iterator: AsyncIterator<RawResult>;
    try {
      iterator = this.#source.messageIterator({
        topics: new Map(slots.map(({ entry }) => [entry.topic, { topic: entry.topic }])),
        consumptionType: "full",
        abort: abort.signal,
      });
    } catch (error: unknown) {
      this.#failSlots(slots, error);
      return;
    }
    const pass: Pass = { iterator, slots: new Set(slots), abort };
    for (const slot of slots) {
      slot.pass = pass;
    }
    this.#passes.add(pass);
    countTelemetry(RANGE_STORE_METRICS.passes);
    void this.#runPass(pass);
  }

  async #runPass(pass: Pass): Promise<void> {
    const state = { ended: false, first: true, lastWasAlert: false };
    const paced: AsyncIterable<RawResult> = {
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          if (!state.first) {
            await yieldIfBusy();
          }
          state.first = false;
          if (pass.slots.size === 0) {
            return { done: true, value: undefined };
          }
          const next = await pass.iterator.next();
          if (next.done === true) {
            state.ended = true;
          }
          return next;
        },
      }),
    };
    try {
      for await (const result of paced) {
        if (pass.slots.size === 0) {
          break;
        }
        state.lastWasAlert = result.type === "alert";
        this.#store(pass, result);
      }
      if (state.lastWasAlert) {
        // A source can stop for every topic after an alert on one (a ROS 1 bag does for a
        // connection without a datatype), so the data may be incomplete.
        this.#abandonSlots(pass.slots);
      }
      for (const slot of pass.slots) {
        slot.entry.finish();
        slot.changed.notifyAll();
      }
      this.#enforceBudget();
    } catch (error: unknown) {
      this.#failSlots(pass.slots, error);
    } finally {
      this.#passes.delete(pass);
      if (!state.ended) {
        stopSourceIterator(pass.iterator);
      }
      // Otherwise a topic dropped later stays reachable through the topics it shared the pass with.
      for (const slot of pass.slots) {
        slot.pass = undefined;
      }
      pass.slots.clear();
    }
  }

  /**
   * Adds a message to its topic's entry. Alerts and stamps are not kept: range readers only use
   * messages, and a source can send one alert per message.
   */
  #store(pass: Pass, result: RawResult): void {
    if (result.type !== "message-event") {
      return;
    }
    // Each entry only gets its own topic's messages: a chunk labels all of them with one topic.
    // Looked up live so a cancelled slot isn't kept alive until the pass ends.
    const slot = this.#slots.get(result.msgEvent.topic);
    if (slot == undefined || !pass.slots.has(slot)) {
      return;
    }
    const sealed = slot.entry.append(result);
    slot.changed.notifyAll();
    if (sealed) {
      this.#enforceBudget();
    }
  }

  #failSlots(slots: Iterable<Slot>, error: unknown): void {
    for (const slot of slots) {
      slot.entry.fail(error);
      // A failed entry is not kept, so the next request reads again.
      if (this.#slots.get(slot.entry.topic) === slot) {
        this.#slots.delete(slot.entry.topic);
      }
      slot.changed.notifyAll();
    }
    this.#publishBytes();
  }

  /** Drops the entries without caching them; their readers continue with their own read. */
  #abandonSlots(slots: Iterable<Slot>): void {
    for (const slot of slots) {
      slot.entry.abandon();
      if (this.#slots.get(slot.entry.topic) === slot) {
        this.#slots.delete(slot.entry.topic);
      }
      slot.changed.notifyAll();
    }
    this.#publishBytes();
  }

  /**
   * Above the budget, drops finished entries nobody reads, then chunks every reader has passed,
   * then the oldest chunks still needed, least recently used first. Readers of a dropped chunk
   * continue with their own read.
   */
  #enforceBudget(): void {
    const maxBytes = this.#maxBytes();
    // shortcut: open chunks are only counted once sealed, so the store can exceed the budget by
    // up to one open chunk per loading topic; check on every append if that becomes too much.
    let total = this.#totalBytes();
    if (total > maxBytes) {
      total = this.#evict(total, maxBytes);
    }
    this.#publishBytes(total);
  }

  #maxBytes(): number {
    const { maxBytes } = this.#options;
    return typeof maxBytes === "function"
      ? Math.max(0, maxBytes())
      : (maxBytes ?? DEFAULT_MAX_STORE_BYTES);
  }

  #totalBytes(): number {
    let total = 0;
    for (const slot of this.#slots.values()) {
      total += slot.entry.byteSize();
    }
    return total;
  }

  #publishBytes(total?: number): void {
    const telemetry = getTelemetry();
    if (telemetry.isEnabled()) {
      telemetry.gauge(RANGE_STORE_METRICS.bytes, total ?? this.#totalBytes(), "bytes", "pipeline");
    }
  }

  /** Drops data until the store fits `maxBytes`, and returns the new total. */
  #evict(startTotal: number, maxBytes: number): number {
    const byAge = [...this.#slots.values()].sort((a, b) => a.lastUsed - b.lastUsed);
    const total = this.#dropIdleTopics(byAge, startTotal, maxBytes);
    const afterRead = this.#dropChunks(byAge, total, maxBytes, "readChunk");
    return this.#dropChunks(byAge, afterRead, maxBytes, "unreadChunk");
  }

  /** Drops finished entries nobody reads, least recently used first. */
  #dropIdleTopics(byAge: readonly Slot[], startTotal: number, maxBytes: number): number {
    let total = startTotal;
    for (const slot of byAge) {
      if (total <= maxBytes) {
        break;
      }
      if (slot.entry.refCount() === 0 && slot.entry.status() !== "loading") {
        total -= slot.entry.byteSize();
        this.#slots.delete(slot.entry.topic);
        countTelemetry(RANGE_STORE_METRICS.evictions, "idleTopic");
      }
    }
    return total;
  }

  /** Drops the oldest chunks: only ones every reader has passed, or for `unreadChunk` any. */
  #dropChunks(
    byAge: readonly Slot[],
    startTotal: number,
    maxBytes: number,
    reason: "readChunk" | "unreadChunk",
  ): number {
    let total = startTotal;
    for (const slot of byAge) {
      if (total <= maxBytes) {
        break;
      }
      if (this.#slots.get(slot.entry.topic) !== slot) {
        continue;
      }
      const before = reason === "readChunk" ? this.#firstNeededChunk(slot) : Infinity;
      while (total > maxBytes) {
        const freed = slot.entry.dropOldestChunk(before);
        if (freed === 0) {
          break;
        }
        total -= freed;
        countTelemetry(RANGE_STORE_METRICS.evictions, reason);
      }
    }
    return total;
  }

  /** First chunk a reader still needs. Readers at the end of a sealed chunk move past it first. */
  #firstNeededChunk(slot: Slot): number {
    let first = Infinity;
    for (const cursor of slot.cursors) {
      const settled = slot.entry.settle(cursor);
      cursor.chunk = settled.chunk;
      cursor.item = settled.item;
      first = Math.min(first, cursor.chunk);
    }
    return first;
  }
}
