// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import EventEmitter from "eventemitter3";
import * as _ from "lodash-es";

import { minIndexBy, sortedIndexByTuple } from "@lichtblick/den/collection";
import { add, compare, subtract, toNanoSec } from "@lichtblick/rostime";
import { MessageEvent, Time } from "@lichtblick/suite";
import { TopicSelection } from "@lichtblick/suite-base/players/types";
import { Range } from "@lichtblick/suite-base/util/ranges";
import { getTelemetry } from "@lichtblick/suite-base/util/telemetry";

import {
  GetBackfillMessagesArgs,
  IIterableSource,
  Initialization,
  IteratorResult,
  MessageIteratorArgs,
} from "./IIterableSource";
import { SOURCE_CACHE_METRICS } from "./constants";

// Preloading and sampling are handled outside the raw message cache.
function missingTopics(cached: TopicSelection, requested: TopicSelection): TopicSelection {
  const missing: TopicSelection = new Map();
  for (const [topic, subscription] of requested) {
    const previous = cached.get(topic);
    if (!previous || !_.isEqual(previous.fields, subscription.fields)) {
      missing.set(topic, subscription);
    }
  }
  return missing;
}

function countTelemetry(metric: string): void {
  const telemetry = getTelemetry();
  if (telemetry.isEnabled()) {
    telemetry.counter(metric, 1, "count", "pipeline");
  }
}

// An individual cache item represents a continuous range of CacheIteratorItems
type CacheBlock<MessageType> = {
  // Coverage includes topics with no events in this interval.
  topics: TopicSelection;
  missing: TopicSelection;

  // Unique id of the cache item.
  id: bigint;

  // The start time of the cache item (inclusive).
  //
  // When reading a data source, the first message may come after the requested "start" time.
  // The start field is the request start time while the first item in items would be the first message
  // which may be after this time.
  //
  // The start time is <= first item time.
  start: Time;

  // The end time (inclusive) of the last message within the cache item. Similar to start, the data source
  // may "end" after the last message so.
  //
  // The end time is >= last item time.
  end: Time;

  // Sorted cache item tuples. The first value is the timestamp of the iterator result and the second is the result.
  items: [bigint, IteratorResult<MessageType>][];

  // The last time this block was accessed.
  lastAccess: number;

  // The size of this block in bytes
  size: number;
};

type Options = {
  maxBlockSize?: number;
  maxTotalSize?: number;
};

interface EventTypes {
  /** Dispatched when the loaded ranges have changed. Use `loadedRanges()` to get the new ranges. */
  loadedRangesChange: () => void;
}

/**
 * CachingIterableSource proxies access to IIterableSource through a memory buffer.
 *
 * Message reading occurs from the memory buffer containing previously read messages. If there is no
 * buffer for previously read messages, then the underlying source is used and the messages are
 * cached when read.
 */
class CachingIterableSource<MessageType = unknown>
  extends EventEmitter<EventTypes>
  implements IIterableSource<MessageType>
{
  #source: IIterableSource<MessageType>;

  // Selection used for reporting fully loaded ranges.
  #activeTopics: TopicSelection = new Map();

  // The producer loads results into the cache and the consumer reads from the cache.
  #cache: CacheBlock<MessageType>[] = [];

  // Cache of loaded ranges. Ranges correspond to the cache blocks and are normalized in [0, 1];
  #loadedRangesCache: Range[] = [{ start: 0, end: 0 }];

  #initResult?: Initialization;

  #totalSizeBytes: number = 0;

  // Maximum total cache size
  #maxTotalSizeBytes: number;

  // Maximum size per block
  #maxBlockSizeBytes: number;

  // The current read head, used for determining which blocks are evictable
  #currentReadHead: Time = { sec: 0, nsec: 0 };

  #nextBlockId: bigint = BigInt(0);
  #evictableBlockCandidates: CacheBlock<MessageType>["id"][] = [];

  public constructor(source: IIterableSource<MessageType>, opt?: Options) {
    super();

    this.#source = source;
    this.#maxTotalSizeBytes = opt?.maxTotalSize ?? 629145600; // 600MB (was 1GB, reduced to mitigate OOM issues)
    this.#maxBlockSizeBytes = opt?.maxBlockSize ?? 52428800; // 50MB
  }

  public async initialize(): Promise<Initialization> {
    this.#initResult = await this.#source.initialize();
    return this.#initResult;
  }

  public async terminate(): Promise<void> {
    this.#cache.length = 0;
    this.#activeTopics = new Map();
    // The cached blocks are released (the internal size counter is intentionally left untouched).
    const telemetry = getTelemetry();
    if (telemetry.isEnabled()) {
      telemetry.gauge(SOURCE_CACHE_METRICS.bytes, 0, "bytes", "pipeline");
    }
  }

  public loadedRanges(): Range[] {
    return this.#loadedRangesCache;
  }

  public getCacheSize(): number {
    return this.#totalSizeBytes;
  }

  public async *messageIterator(
    args: MessageIteratorArgs,
  ): AsyncIterableIterator<Readonly<IteratorResult<MessageType>>> {
    if (!this.#initResult) {
      throw new Error("Invariant: uninitialized");
    }

    const maxEnd = args.end ?? this.#initResult.end;
    const maxEndNanos = toNanoSec(maxEnd);

    if (!_.isEqual(args.topics, this.#activeTopics)) {
      this.#activeTopics = new Map(args.topics);
      for (const block of this.#cache) {
        block.missing = missingTopics(block.topics, args.topics);
      }
      // An interrupted iterator may have counted pending items that were never committed.
      this.#totalSizeBytes = _.sumBy(this.#cache, (block) => block.size);
      this.#recomputeLoadedRangeCache();
      this.#publishCacheBytes();
    }

    // Where we want to read messages from. As we move through blocks and messages, the read head
    // moves forward to track the next place we should be reading.
    let readHead = args.start ?? this.#initResult.start;

    const findIndexContainingPredicate = (item: CacheBlock<MessageType>) => {
      return compare(item.start, readHead) <= 0 && compare(item.end, readHead) >= 0;
    };

    const findAfterPredicate = (item: CacheBlock<MessageType>) => {
      // Find the first index where readHead is less than an existing start
      return compare(readHead, item.start) < 0;
    };

    this.#currentReadHead = readHead;

    // Compute evictable block candiates such that canReadMore() returns a correct result as the
    // callee may stop iterating when canReadMore() returns false.
    this.#evictableBlockCandidates = this.#findEvictableBlockCandidates(this.#currentReadHead);

    for (;;) {
      if (compare(readHead, maxEnd) > 0) {
        break;
      }

      const cacheBlockIndex = this.#cache.findIndex(findIndexContainingPredicate);

      let block = this.#cache[cacheBlockIndex];

      // if the block start === end and done is false, then it could have been a new block we started but never
      // got around to adding any messages into, we remove it.
      if (block && compare(block.start, block.end) === 0 && block.items.length === 0) {
        block = undefined;
        this.#cache.splice(cacheBlockIndex, 1);
        continue;
      }

      // We've found a block containing our readHead, try reading items from the block
      if (block?.missing.size === 0) {
        countTelemetry(SOURCE_CACHE_METRICS.hits);
        const cacheIndex = CachingIterableSource.#FindStartCacheItemIndex(
          block.items,
          toNanoSec(readHead),
        );

        // We have a cached item, we can consume our cache until we've read to the end
        for (let idx = cacheIndex; idx < block.items.length; ++idx) {
          const cachedItem = block.items[idx];
          if (!cachedItem) {
            break;
          }

          // We may have found a cached time that is after our max iterator time.
          // We bail with no return when that happens.
          if (cachedItem[0] > maxEndNanos) {
            return;
          }

          // update the last time this block was accessed
          block.lastAccess = Date.now();

          const result = cachedItem[1];
          if (result.type !== "message-event" || args.topics.has(result.msgEvent.topic)) {
            yield result;
          }
        }

        // We've read all the messages cached for the block, this means our next read can start
        // at 1 nanosecond after the end of the block because we know that block.end is inclusive
        // of all the messages our block represents.
        readHead = add(block.end, { sec: 0, nsec: 1 });
        continue;
      }

      // No complete block covers the read head.
      // We start reading from the source where the readHead is. We end reading from the source
      // where the next block starts (or source.end if there is no next block)

      // The block (and source) will start at the read head
      const sourceReadStart = readHead;
      countTelemetry(SOURCE_CACHE_METRICS.misses);

      // Look for the block that comes after our read head
      const nextBlockIndex = this.#cache.findIndex(findAfterPredicate);

      // If we have a next block (this is the block ours would come before), then we only need
      // to read up to that block.
      const nextBlock = this.#cache[nextBlockIndex];

      let sourceReadEnd = nextBlock ? subtract(nextBlock.start, { sec: 0, nsec: 1 }) : maxEnd;

      if (compare(sourceReadStart, sourceReadEnd) > 0) {
        throw new Error("Invariant: sourceReadStart > sourceReadEnd");
      }

      // When reading for our message iterator, we might have a nextBlock that starts
      // after the end time we want to read. This limits our reading to the end time of the iterator.
      if (compare(sourceReadEnd, maxEnd) > 0) {
        sourceReadEnd = maxEnd;
      }

      // Rebuild only the block being read. Feed the merged stream through the normal
      // block writer so timestamp boundaries and size limits apply to both inputs.
      const partial = block;
      if (partial) {
        if (compare(partial.end, sourceReadEnd) < 0) {
          sourceReadEnd = partial.end;
        }
        this.#removeInterval(cacheBlockIndex, partial, sourceReadStart, sourceReadEnd);
        block = undefined;
      }

      const sourceResults = this.#source.messageIterator({
        topics: partial?.missing ?? args.topics,
        start: sourceReadStart,
        end: sourceReadEnd,
        consumptionType: args.consumptionType,
      });
      const sourceMessageIterator =
        partial && partial.items.length > 0 && partial.missing.size < args.topics.size
          ? this.#mergeCachedMessages(partial, sourceResults, args.topics, readHead, sourceReadEnd)
          : sourceResults;

      // The cache is indexed on time, but iterator results that are problems might not have a time.
      // For these we use the lastTime that we knew about (or had a message for).
      // This variable tracks the last known time from a read.
      let lastTime = toNanoSec(sourceReadStart);

      const pendingIterResults: [bigint, IteratorResult<MessageType>][] = [];

      for await (const iterResult of sourceMessageIterator) {
        // if there is no block, we make a new block
        if (!block) {
          const newBlock: CacheBlock<MessageType> = {
            id: this.#nextBlockId++,
            topics: this.#activeTopics,
            missing: new Map(),
            start: readHead,
            end: readHead,
            items: [],
            size: 0,
            lastAccess: Date.now(),
          };

          // Find where we need to insert our new block.
          // It should come before any blocks with a start time > than new block start time.
          const insertIndex = _.sortedIndexBy(this.#cache, newBlock, (item) =>
            toNanoSec(item.start),
          );
          this.#cache.splice(insertIndex, 0, newBlock);

          block = newBlock;
          this.#recomputeLoadedRangeCache();
        }

        // When receiving a message event or stamp, we update our known time on the block to the
        // stamp or receiveTime because we know we've received all the results up to this time
        if (iterResult.type === "message-event" || iterResult.type === "stamp") {
          const receiveTime =
            iterResult.type === "stamp" ? iterResult.stamp : iterResult.msgEvent.receiveTime;
          const receiveTimeNs = toNanoSec(receiveTime);

          // There might be multiple messages at the same time, and since block end time
          // is inclusive we only update the end time once we've moved to the next time
          if (receiveTimeNs > lastTime) {
            // write any pending messages to the block
            for (const pendingIterResult of pendingIterResults) {
              const item = pendingIterResult[1];
              const pendingSizeInBytes =
                item.type === "message-event" ? item.msgEvent.sizeInBytes : 0;
              block.items.push(pendingIterResult);
              block.size += pendingSizeInBytes;
            }

            pendingIterResults.length = 0;

            // update the last time this block was accessed
            block.lastAccess = Date.now();

            // Set the end time to 1 nanosecond before the current receive time since we know we've
            // read up to this receive time.
            block.end = subtract(receiveTime, { sec: 0, nsec: 1 });

            lastTime = receiveTimeNs;
            this.#recomputeLoadedRangeCache();
          }
        }

        // Block is too big so we close it and will start a new one next loop
        if (block.size >= this.#maxBlockSizeBytes) {
          // The new block starts right after our previous one
          readHead = add(block.end, { sec: 0, nsec: 1 });

          // Will force creation of a new block on the next loop
          block = undefined;
          this.#publishCacheBytes();
        }

        const sizeInBytes =
          iterResult.type === "message-event" ? iterResult.msgEvent.sizeInBytes : 0;
        if (
          this.#maybePurgeCache({
            activeBlock: block,
            sizeInBytes,
          })
        ) {
          this.#recomputeLoadedRangeCache();
        }

        // As we add items to pending we also consider them as part of the total size
        this.#totalSizeBytes += sizeInBytes;

        // Store the latest message in pending results and flush to the block when time moves forward
        pendingIterResults.push([lastTime, iterResult]);

        yield iterResult;
      }

      // We've finished reading our source to the end, close out the block
      if (block) {
        block.end = sourceReadEnd;

        // update the last time this block was accessed
        block.lastAccess = Date.now();

        // write any pending messages to the block
        for (const pendingIterResult of pendingIterResults) {
          const item = pendingIterResult[1];
          const pendingSizeInBytes = item.type === "message-event" ? item.msgEvent.sizeInBytes : 0;
          block.items.push(pendingIterResult);
          block.size += pendingSizeInBytes;
        }

        this.#recomputeLoadedRangeCache();
      } else {
        // We don't have a block after finishing our source. This can happen if the last
        // thing we read in the source made our block be over size and we cycled to a new block.
        // This can also happen if there were no messages in our source range.
        //
        // Since we never loop again we need to insert an empty block from the readHead
        // to sourceReadEnd because we know there's nothing else in that range.
        const newBlock: CacheBlock<MessageType> = {
          id: this.#nextBlockId++,
          topics: this.#activeTopics,
          missing: new Map(),
          start: readHead,
          end: sourceReadEnd,
          items: pendingIterResults,
          size: 0,
          lastAccess: Date.now(),
        };

        for (const pendingIterResult of pendingIterResults) {
          const item = pendingIterResult[1];
          const pendingSizeInBytes = item.type === "message-event" ? item.msgEvent.sizeInBytes : 0;
          newBlock.size += pendingSizeInBytes;
        }

        // Find where we need to insert our new block.
        // It should come before any blocks with a start time > than new block start time.
        const insertIndex = _.sortedIndexBy(this.#cache, newBlock, (item) => toNanoSec(item.start));
        this.#cache.splice(insertIndex, 0, newBlock);

        this.#recomputeLoadedRangeCache();
      }

      this.#publishCacheBytes();

      // We've read everything there was to read for this source, so our next read will be after
      // the end of this source
      readHead = add(sourceReadEnd, { sec: 0, nsec: 1 });
    }
  }

  // Keep the original coverage on either side of a bounded read or seek.
  #removeInterval(index: number, block: CacheBlock<MessageType>, start: Time, end: Time): void {
    const retained: CacheBlock<MessageType>[] = [];
    const retain = (from: Time, to: Time, items: CacheBlock<MessageType>["items"]) => {
      const size = _.sumBy(items, ([, item]) =>
        item.type === "message-event" ? item.msgEvent.sizeInBytes : 0,
      );
      retained.push({
        ...block,
        id: this.#nextBlockId++,
        start: from,
        end: to,
        items,
        size,
      });
      this.#totalSizeBytes += size;
    };

    const tick = { sec: 0, nsec: 1 };
    if (compare(block.start, start) < 0) {
      const first = CachingIterableSource.#FindStartCacheItemIndex(block.items, toNanoSec(start));
      retain(block.start, subtract(start, tick), block.items.slice(0, first));
    }
    if (compare(end, block.end) < 0) {
      const after = CachingIterableSource.#FindStartCacheItemIndex(
        block.items,
        toNanoSec(end) + 1n,
      );
      retain(add(end, tick), block.end, block.items.slice(after));
    }
    this.#cache.splice(index, 1, ...retained);
    this.#totalSizeBytes -= block.size;
  }

  async *#mergeCachedMessages(
    block: CacheBlock<MessageType>,
    source: AsyncIterable<IteratorResult<MessageType>>,
    topics: TopicSelection,
    start: Time,
    end: Time,
  ): AsyncIterableIterator<IteratorResult<MessageType>> {
    let index = CachingIterableSource.#FindStartCacheItemIndex(block.items, toNanoSec(start));
    function* drainThrough(time: bigint): IterableIterator<IteratorResult<MessageType>> {
      while (index < block.items.length) {
        const [timestamp, item] = block.items[index]!;
        if (timestamp > time) {
          break;
        }
        ++index;
        if (
          item.type === "message-event" &&
          topics.has(item.msgEvent.topic) &&
          !block.missing.has(item.msgEvent.topic)
        ) {
          yield item;
        }
      }
    }

    for await (const item of source) {
      if (item.type !== "alert") {
        const time = item.type === "stamp" ? item.stamp : item.msgEvent.receiveTime;
        yield* drainThrough(toNanoSec(time));
      }
      yield item;
    }
    yield* drainThrough(toNanoSec(end));
  }

  public async getBackfillMessages(
    args: GetBackfillMessagesArgs,
  ): Promise<MessageEvent<MessageType>[]> {
    if (!this.#initResult) {
      throw new Error("Invariant: uninitialized");
    }

    // Find a block that contains args.time. We must find a block that contains args.time rather
    // than one that occurs anytime before args.time to correctly get the last message before
    // args.time rather than any message that occurs before args.time.
    const cacheBlockIndex = this.#cache.findIndex((item) => {
      return compare(item.start, args.time) <= 0 && compare(item.end, args.time) >= 0;
    });

    const out: MessageEvent<MessageType>[] = [];
    const needsTopics = new Map(args.topics);
    const fallback: TopicSelection = new Map();

    // Starting at the block we found for args.time, work backwards through blocks until:
    // * we've loaded all the topics
    // * we have a gap between our block and the previous block
    //
    // We must stop going backwards when we have a gap because we can no longer know if the source
    // actually does have messages in the gap.
    for (let idx = cacheBlockIndex; idx >= 0 && needsTopics.size > 0; --idx) {
      const cacheBlock = this.#cache[idx];
      if (!cacheBlock) {
        break;
      }

      // A coverage gap for one topic invalidates older backfill only for that topic.
      for (const [topic, subscription] of missingTopics(cacheBlock.topics, needsTopics)) {
        fallback.set(topic, subscription);
        needsTopics.delete(topic);
      }

      const targetTime = toNanoSec(args.time);
      let readIdx = sortedIndexByTuple(cacheBlock.items, targetTime);

      // If readIdx is negative then we don't have an exact match, but readIdx does tell us what that is
      // See the findCacheItem documentation for how to interpret it.
      if (readIdx < 0) {
        readIdx = ~readIdx;

        // readIdx will point to the element after our time (or 1 past the end of the array)
        // We subtract 1 to start reading from before that element or end of array
        readIdx -= 1;
      } else {
        // When readIdx is an exact match we get a positive value. For an exact match we traverse
        // forward linearly to find the last occurrence of the matching timestamp in our cache
        // block. We can then read backwards in the block to find the last messages on all requested
        // topics.
        for (let i = readIdx + 1; i < cacheBlock.items.length; ++i) {
          if (cacheBlock.items[i]?.[0] !== targetTime) {
            break;
          }
          readIdx = i;
        }
      }

      for (let i = readIdx; i >= 0; --i) {
        const record = cacheBlock.items[i];
        if (record?.[1].type !== "message-event") {
          continue;
        }

        const msgEvent = record[1].msgEvent;
        if (needsTopics.has(msgEvent.topic)) {
          needsTopics.delete(msgEvent.topic);
          out.push(msgEvent);
        }
      }

      const prevBlock = this.#cache[idx - 1];
      // If we have a gap between the start of our block and the previous block, then we must stop
      // trying to read from the block cache
      if (prevBlock && compare(add(prevBlock.end, { sec: 0, nsec: 1 }), cacheBlock.start) !== 0) {
        break;
      }
    }

    // If we found all our topics from our cache then we don't need to fallback to the source
    for (const [topic, subscription] of fallback) {
      needsTopics.set(topic, subscription);
    }
    if (needsTopics.size === 0) {
      return out;
    }

    // fallback to the source for any topics we weren't able to load
    const sourceBackfill = await this.#source.getBackfillMessages({
      ...args,
      topics: needsTopics,
    });

    out.push(...sourceBackfill);
    out.sort((a, b) => compare(a.receiveTime, b.receiveTime));

    return out;
  }

  #recomputeLoadedRangeCache(): void {
    if (!this.#initResult) {
      throw new Error("Invariant: uninitialized");
    }

    // The nanosecond time of the start of the source
    const sourceStartNs = toNanoSec(this.#initResult.start);

    const rangeNs = Number(toNanoSec(subtract(this.#initResult.end, this.#initResult.start)));
    if (rangeNs === 0) {
      this.#loadedRangesCache = [{ start: 0, end: 1 }];
      this.emit("loadedRangesChange");
      return;
    }

    if (this.#cache.length === 0) {
      this.#loadedRangesCache = [{ start: 0, end: 0 }];
      this.emit("loadedRangesChange");
      return;
    }

    // Merge continuous ranges (i.e. a block that starts 1 nanosecond after previous ends)
    // This avoids float rounding errors when computing loadedRangesCache and produces
    // continuous ranges for continuous spans
    const ranges: { start: number; end: number }[] = [];
    let prevRange: { start: bigint; end: bigint } | undefined;
    for (const block of this.#cache) {
      if (block.missing.size > 0) {
        continue;
      }
      const range = {
        start: toNanoSec(block.start),
        end: toNanoSec(block.end),
      };
      if (!prevRange) {
        prevRange = range;
      } else if (prevRange.end + 1n === range.start) {
        prevRange.end = range.end;
      } else {
        ranges.push({
          start: Number(prevRange.start - sourceStartNs) / rangeNs,
          end: Number(prevRange.end - sourceStartNs) / rangeNs,
        });
        prevRange = range;
      }
    }
    if (prevRange) {
      ranges.push({
        start: Number(prevRange.start - sourceStartNs) / rangeNs,
        end: Number(prevRange.end - sourceStartNs) / rangeNs,
      });
    }

    this.#loadedRangesCache = ranges.length > 0 ? ranges : [{ start: 0, end: 0 }];
    this.emit("loadedRangesChange");
  }

  /**
   * Update the current read head, such that the source can determine which blocks are evictable.
   * @param readHead current read head
   */
  public setCurrentReadHead(readHead: Time): void {
    this.#currentReadHead = readHead;
  }

  /**
   * Checks if the current cache size allows reading more messages into the cache or if there are
   * blocks that can be evicted.
   * @returns True if more messages can be read, false otherwise.
   */
  public canReadMore(): boolean {
    if (this.#totalSizeBytes < this.#maxTotalSizeBytes) {
      // Still room for reading new messages from the source.
      return true;
    }

    return this.#evictableBlockCandidates.length > 0;
  }

  /**
   * Determines which cache blocks can be evicted. A cache block is evictable, if
   * - its end time is before the given readHead
   * - it is not part of the continuous block chain starting from the block that contains
   *   the given readHead
   * @param readHead current read head
   * @returns A list of evictable blocks (ordered by most evictable first) or an empty list
   * if there is no evictable block.
   */
  #findEvictableBlockCandidates(readHead: Time): CacheBlock<MessageType>["id"][] {
    if (this.#cache.length === 0) {
      return [];
    }

    // Create a light, mutable copy of the current cache.
    const mappedCache = this.#cache.map((block) => ({
      id: block.id,
      incomplete: block.missing.size > 0,
      start: block.start,
      end: block.end,
    }));
    // Sort blocks by time (earlier blocks first).
    mappedCache.sort((a, b) => compare(a.end, b.end));
    // Find the index of the block that contains the current read head.
    const readHeadIdx = mappedCache.findIndex(
      (block) => compare(block.start, readHead) <= 0 && compare(block.end, readHead) >= 0,
    );

    if (readHeadIdx === -1) {
      // No block contains current read head, return the oldest cache block.
      // This can only happen when seeked to a new time and no message has been read yet, as
      // reading a new message that does not fit in any block will always create a new cache block.
      const oldestBlockIdx = minIndexBy(this.#cache, (a, b) => a.lastAccess - b.lastAccess);
      const oldestBlock = this.#cache[oldestBlockIdx];
      if (!oldestBlock) {
        // This should never happen as the cache is not empty and the index is valid.
        throw new Error("Failed to retrieve oldest block from cache");
      }
      return [oldestBlock.id];
    }

    // Blocks that are before the read head can be evicted.
    const blockIdsBeforeReadHead = mappedCache.splice(0, readHeadIdx).map((item) => item.id);

    // Iterate through remaining blocks until we find a gap in the block chain
    let prevEnd: bigint | undefined;
    let idx = 0;
    for (idx = 0; idx < mappedCache.length; ++idx) {
      const block = mappedCache[idx]!;
      if (block.incomplete) {
        break;
      }
      const start = toNanoSec(block.start);
      const end = toNanoSec(block.end);
      if (prevEnd == undefined || prevEnd + 1n === start) {
        prevEnd = end;
      } else {
        break;
      }
    }

    // All blocks that are not part of the first block chain can be considered evictable.
    const blockIdsAfterGap = mappedCache.splice(idx).map((item) => item.id);

    return [
      ...blockIdsBeforeReadHead,
      ...blockIdsAfterGap.reverse(), // Reverse order (furthest away from read head first)
    ];
  }

  // Attempt to purge a cache block if adding sizeInBytes to the cache would exceed the maxTotalSizeBytes
  // @return true if a block was purged
  //
  // Throws if the cache block we want to purge is the active block.
  #maybePurgeCache(opt: { activeBlock?: CacheBlock<MessageType>; sizeInBytes: number }): boolean {
    const { activeBlock, sizeInBytes } = opt;

    // Determine if our total size would exceed max and purge the oldest block
    if (this.#totalSizeBytes + sizeInBytes <= this.#maxTotalSizeBytes) {
      return false;
    }

    // Find evictable block candidates
    this.#evictableBlockCandidates = this.#findEvictableBlockCandidates(this.#currentReadHead);
    if (this.#evictableBlockCandidates.length === 0) {
      return false;
    }

    // Evict the first evictable candidate
    const blockId = this.#evictableBlockCandidates.splice(0, 1)[0];
    const idx = this.#cache.findIndex((item) => item.id === blockId);
    const block = this.#cache[idx];
    if (block) {
      if (block === activeBlock) {
        throw new Error("Cannot evict the active cache block.");
      }
      this.#totalSizeBytes -= block.size;
      this.#cache.splice(idx, 1);
      const telemetry = getTelemetry();
      if (telemetry.isEnabled()) {
        telemetry.counter(SOURCE_CACHE_METRICS.evictions, 1, "count", "pipeline");
        telemetry.gauge(SOURCE_CACHE_METRICS.bytes, this.#totalSizeBytes, "bytes", "pipeline");
      }
      return true;
    }

    return false;
  }

  #publishCacheBytes(): void {
    const telemetry = getTelemetry();
    if (telemetry.isEnabled()) {
      telemetry.gauge(SOURCE_CACHE_METRICS.bytes, this.#totalSizeBytes, "bytes", "pipeline");
    }
  }

  static #FindStartCacheItemIndex(items: [bigint, IteratorResult][], key: bigint) {
    // A common case is to access consecutive blocks during playback. In that case, we expect to
    // read from the first item in the block. We check this special case first to avoid a binary
    // search if we are able to find the key in the first item.
    if (items[0] != undefined && items[0][0] >= key) {
      return 0;
    }

    let idx = sortedIndexByTuple(items, key);
    if (idx < 0) {
      return ~idx;
    }

    // An exact match just means we've found a matching item, not necessarily the first or last
    // matching item. We want the first item so we linearly iterate backwards until we no longer have
    // a match.
    for (let i = idx - 1; i >= 0; --i) {
      const prevItem = items[i];
      if (prevItem != undefined && prevItem[0] !== key) {
        break;
      }
      idx = i;
    }

    return idx;
  }
}

export { CachingIterableSource };
