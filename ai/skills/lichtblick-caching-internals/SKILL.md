---
name: lichtblick-caching-internals
description: "Use when working on caching or preloading in the Lichtblick monorepo (packages/suite-base/src/players/IterablePlayer/, components/PanelExtensionAdapter/): CachingIterableSource memory budgets and block eviction, BufferedIterableSource read-ahead and VecQueue, the deprecated BlockLoader and PlayerState.progress, and unstable_subscribeMessageRange / useSubscribeMessageRange with createMessageRangeIterator batching and cancellation."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
user-invocable: false
---

# Caching internals

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

The caching and preloading subsystem is the layer that manages memory-efficient buffering of time-series data. There are two preloading mechanisms: the **BlockLoader** (player-level, block-based, deprecated) and **unstable_subscribeMessageRange** (panel-level, streaming).

## Architecture

The playback path goes through the buffer and its cache; the BlockLoader and `getBatchIterator` read the source on their own, without the buffer or cache (for serialized sources each gets a separate `DeserializingIterableSource` wrapper):

```text
Concrete source (raw bytes for ISerializedIterableSource, decoded for IDeserializedIterableSource)
    │
    ├──► CachingIterableSource (block cache; 600MB default budget, 300MB for serialized sources;
    │        │  50MB max block size)
    │        │  created and owned by BufferedIterableSource
    │        ▼
    │    BufferedIterableSource (producer-consumer, read-ahead buffer)
    │        │
    │        ▼
    │    DeserializingIterableSource (serialized sources only)
    │        │
    │        ▼
    │    IterablePlayer playback iterator → Player (serves to MessagePipeline)
    │
    ├──► BlockLoader (fixed-duration blocks → PlayerState.progress)         [deprecated]
    │        └── panels receive via allFrames/progress in renderState
    │
    └──► getBatchIterator (per-topic async iterator)
             └── unstable_subscribeMessageRange (panel-level streaming)
                     └── createMessageRangeIterator (conversion + batching)
                             └── panels consume via onNewRangeIterator callback
```

Sources are created by the data source factories (for example `McapLocalDataSourceFactory.ts`); the player-side layering is described in the `lichtblick-player-internals` skill.

## Two preloading mechanisms

### 1. BlockLoader (player-level, deprecated)

- Panels subscribe with `preload: true` (extension API; `PanelExtensionAdapter` turns it into `preloadType: "full"`) → the Player's BlockLoader loads data
- Data exposed via `PlayerState.progress.messageCache` (block array)
- Fixed-duration blocks, memory-bounded by `cacheSizeBytes`
- Used by: no built-in panel consumes its output (`allFrames` / `messageCache`) any more — being superseded by `unstable_subscribeMessageRange`; prefer that for new panel work

### 2. unstable_subscribeMessageRange (panel-level)

- Panels call `context.unstable_subscribeMessageRange({ topic, convertTo, onNewRangeIterator })`
- Returns an unsubscribe function for cleanup
- Data streamed via `AsyncIterable<MessageEvent[]>` batches
- Panel controls its own buffering/accumulation
- Used by: ThreeDeeRender (transform preloading), Map panel (all frame messages), Plot panel (full time range), StateTransitions panel (Plot and StateTransitions call the `useSubscribeMessageRange()` hook directly)

## CachingIterableSource

### Memory budget

- Default: **600MB** total cache budget — constructor option `maxTotalSize`, stored in `#maxTotalSizeBytes` (`629145600`; was 1GB, reduced to mitigate OOM issues). Note that `cacheSizeBytes` is the BlockLoader budget argument, not a `CachingIterableSource` option.
- For serialized sources the `IterablePlayer` passes `maxCacheSizeBytes` = 300MB (`300 * MEGABYTE_IN_BYTES`) to `BufferedIterableSource`, which forwards it as `maxTotalSize`; deserialized sources keep the 600MB default
- Max block: **50MB** per individual cache block — option `maxBlockSize`, stored in `#maxBlockSizeBytes` (`52428800`)
- Eviction: blocks **behind** the current read position are evicted first; least-recently-accessed order (`lastAccess`) is only the fallback

### Cache structure

```typescript
// packages/suite-base/src/players/IterablePlayer/CachingIterableSource.ts (simplified)
type CacheBlock<MessageType> = {
  id: bigint;
  start: Time;          // inclusive; the requested start, may precede the first item
  end: Time;            // inclusive; everything up to here has been read into the block
  items: [bigint, IteratorResult<MessageType>][]; // [timestamp in ns, result], sorted by time
  lastAccess: number;   // Date.now() of the last read or write, used for LRU tracking
  size: number;         // bytes
};

class CachingIterableSource<MessageType = unknown> {
  #cache: CacheBlock<MessageType>[] = [];      // continuous time ranges, sorted by start
  #cachedTopics: TopicSelection = new Map();   // one topic set for the whole cache
  #totalSizeBytes = 0;                         // current memory usage
  #maxTotalSizeBytes: number;                  // opt.maxTotalSize ?? 629145600 (600MB budget)
  #maxBlockSizeBytes: number;                  // opt.maxBlockSize ?? 52428800 (50MB per block)
  #currentReadHead: Time;                      // decides which blocks are evictable
  #evictableBlockCandidates: bigint[] = [];    // block ids, most evictable first
}
```

### Topic set

- The whole cache is built for one topic set (`#cachedTopics`). When `messageIterator()` is called with different topics, the entire cache is purged and loading starts again ("heavy-handed but avoids dealing with disjoint cached ranges across topics").
- There is no string cache key per block: the same time range with a different topic set does not get a separate entry, and there are no partial cache hits when the subscription set changes.

### Block management

- Data is divided into time-based blocks, each a continuous range of iterator results
- Each block holds the results for its time range — raw bytes for serialized sources (the cache sits below `DeserializingIterableSource`), decoded messages for deserialized sources
- Cache hit: yield the block's items from the read head (updating `lastAccess`), then continue 1 ns after `block.end`. Cache miss: read from the source from the read head up to the start of the next cached block, store the results in a new block (inserted in start order), and yield them as they arrive.
- A block is closed once its size reaches `#maxBlockSizeBytes`; the next result starts a new block

### Eviction

```text
[evicted] [evicted] [current read position] [cached] [cached] [not loaded]
                              ▲
                    Eviction happens behind here
```

1. Before each result is cached, `#maybePurgeCache()` checks `#totalSizeBytes + sizeInBytes > #maxTotalSizeBytes` (current usage plus the new result's size against the budget)
2. `#findEvictableBlockCandidates(#currentReadHead)` lists the candidates: blocks that end before the block containing the read head (already consumed, earliest first), then blocks that are not part of the continuous block chain starting at the read-head block (furthest from the read head first)
3. The first candidate is evicted (one block per check); evicting the active block throws
4. If no block contains the read head (for example right after a seek), the least recently accessed block is the only candidate
5. If there is no candidate, nothing is evicted (the result is still cached, so usage can exceed the budget) and `canReadMore()` returns `false`, so `BufferedIterableSource` stops reading ahead and only reads further as the consumer moves the read head (`setCurrentReadHead()`)

### Block lifecycle

```text
EMPTY → LOADING → CACHED → EVICTED
                     │
                     └──► ACCESSED (updates lastAccess)
```

## BufferedIterableSource

### Read-ahead configuration

```typescript
// packages/suite-base/src/players/IterablePlayer/BufferedIterableSource.ts
const DEFAULT_READ_AHEAD_DURATION = { sec: 10, nsec: 0 };
const DEFAULT_MIN_READ_AHEAD_DURATION = { sec: 1, nsec: 0 };
// Overridable per-instance via opt.readAheadDuration; defaults to 10 s.
```

> ⚠️ There is no `MCAP_READ_AHEAD_DURATION_SEC = 120` constant and nothing format-specific inside the
> buffer: the 10 s default applies unless the caller passes `readAheadDuration`. The `IterablePlayer`
> forwards its `readAheadDuration` option (default `{ sec: 10, nsec: 0 }`) to the buffer of serialized
> sources, and `McapLocalDataSourceFactory.ts`, `Ros1LocalBagDataSourceFactory.ts` and
> `Ros2LocalBagDataSourceFactory.ts` pass `{ sec: 120, nsec: 0 }`. `RemoteDataSourceFactory.tsx` keeps
> 10 s, and deserialized sources always use the default.

### Producer-consumer pattern

- **Producer** (`#startProducer()`): reads ahead from the internal `CachingIterableSource` into a `VecQueue`, filling the buffer up to `readAheadDuration` worth of messages ahead of the read head, and only while the cache can take more (`canReadMore()`)
- **Consumer**: IterablePlayer's tick loop pulls messages from the buffer, up to its tick end time, through `messageIterator()`, a generator that dequeues one item at a time
- Read-ahead: 10 seconds default, **120 seconds for local MCAP and ROS bag files** (sequential chunk reading benefits from longer prefetch)
- Backpressure: when the buffer is full, the producer pauses (awaits `#writeSignal`, the drain signal); after consuming, the consumer notifies `#writeSignal` so the producer resumes filling
- The consumer is only woken (`#readSignal`) once at least `minReadAheadDuration` (1 s default) is buffered
- Only one `messageIterator()` may be active at a time

```text
Producer (#startProducer(); same thread as the consumer, no separate Thread or Worker —
          the wrapped source itself may be Worker-backed):
  for await (result of cachingSource.messageIterator({ start: readHead })) {
    cache.enqueue(result);
    if (less than minReadAheadDuration is buffered ahead of readHead) continue;
    readSignal.notifyAll();                     // signal consumer: data available
    cachingSource.setCurrentReadHead(readHead);
    if (result is before readHead + readAheadDuration && cachingSource.canReadMore()) continue;
    await writeSignal.wait();                   // buffer full: wait for consumer
  }

Consumer (messageIterator generator, read by the IterablePlayer tick loop):
  item = cache.dequeue();
  if (!item) { await readSignal.wait(); continue; }   // or stop once the producer is done
  readHead = item receive time or stamp;
  writeSignal.notifyAll();                      // signal producer to refill
  yield item;
```

### VecQueue

- FIFO queue backed by a growing circular (ring) buffer, from `@lichtblick/den/collection`
- `enqueue()` appends at the end and grows the buffer (doubling it, unwrapping wrapped items) when full; `dequeue()` removes from the front; `size()`, `capacity()` and `clear()` complete the API
- Avoids repeated allocations during steady-state playback
- There is no bulk drain: the buffered iterator dequeues one item at a time, and the queue is cleared when a new producer starts

## BlockLoader

### Purpose

Preloads blocks of data for panels that need historical context (e.g., a plot of the full time range — the Plot panel itself now uses `subscribeMessageRange`). Deprecated — new panel work uses `unstable_subscribeMessageRange`.

### Behavior

- Divides the data source's time range into fixed-duration blocks (`#blocks`, one slot per block)
- Loads blocks based on which topics panels have subscribed to for preloading
- Reports progress to the Player, which exposes it via `PlayerState.progress`
- Memory-bounded by `cacheSizeBytes` (the `IterablePlayer` passes `DEFAULT_CACHE_SIZE_BYTES` = 1.0e9, about 1GB). When the budget is exceeded it first drops topics that are no longer requested or must be reloaded (`#removeUnusedBlockTopics()`); if still over budget it raises a `cache-full` alert and stops preloading. Blocks are not evicted by age.

### Topic-based loading

- Only preloads topics that panels have explicitly requested via `preloadType: "full"`
- Other topics are loaded on-demand during playback (not preloaded)

### Block division strategy

- Total time range divided into N blocks of equal duration
- Block count determined by: `Math.ceil(totalDuration / targetBlockDuration)`, with the block duration `Math.ceil(Math.max(minBlockDurationNs, totalNs / maxBlocks))`; the `IterablePlayer` passes `MAX_BLOCKS` = 100 and `MIN_MEM_CACHE_BLOCK_SIZE_NS` = 0.1e9 (100 ms)
- Target block duration balances granularity vs overhead

### Loading order

- Blocks are loaded in time order: `#load()` walks the blocks from the start of the range, finds the first block that still needs topics, extends the range over the following blocks that need the same topics, and reads that range through one cursor (`getMessageCursor()` or an `IteratorCursor` over `messageIterator()`)
- There is no prioritisation by playback position: the block at the current time is not loaded first
- `startLoading()` repeats these passes until `stopLoading()`, waiting for a topic change between passes

### Progress reporting

```typescript
interface Progress {
  fullyLoadedFractionRanges: Array<{ start: number; end: number }>;
  // Fraction 0..1 representing which portions of the time range are cached
}
```

The BlockLoader's progress also carries `messageCache` (`{ blocks, startTime }`) and `memoryInfo`.

## unstable_subscribeMessageRange

### API

```typescript
type SubscribeMessageRangeArgs = {
  topic: string;
  convertTo?: string;
  onNewRangeIterator: (batchIterator: AsyncIterable<Immutable<MessageEvent[]>>) => Promise<void>;
};

// Usage:
const unsubscribe = context.unstable_subscribeMessageRange({
  topic: "/tf",
  onNewRangeIterator: async (batchIterator) => {
    for await (const batch of batchIterator) {
      // process batch of messages
    }
  },
});
// cleanup:
unsubscribe();
```

### Implementation flow

1. Panel calls `unstable_subscribeMessageRange({ topic, convertTo, onNewRangeIterator })`
2. `useSubscribeMessageRange` hook gets `getBatchIterator(topic)` from MessagePipeline
3. `createMessageRangeIterator` wraps the raw iterator with:
   - Message conversion (via `collateTopicSchemaConversions` + `convertMessage`)
   - Time-based batching (`BATCH_INTERVAL_MS` = 16ms between yields)
   - Cancellation via an `AbortController` (aborted by the returned unsubscribe function)
4. `onNewRangeIterator` receives the `AsyncIterable<MessageEvent[]>` and consumes it
5. Panel accumulates messages in its own buffer (e.g., `messageBuffer` in ThreeDeeRender)

### Cancellation

- `createMessageRangeIterator` returns `{ iterable, cancel }`
- `cancel()` aborts the iterator's `AbortController`: a consumer awaiting the next batch is released at once, no batch is yielded afterwards, and the raw iterator chain is closed as soon as any in-flight read settles
- Panel cleanup (useLayoutEffect return) calls the unsubscribe function
- `useSubscribeMessageRange` also cancels every open range subscription when the data source (`playerId`) changes or the hook unmounts

### ThreeDeeRender usage pattern

```typescript
// Transform preloading in ThreeDeeRender.tsx
const unsubscribe = context.unstable_subscribeMessageRange({
  topic: topic.topic,
  convertTo: topic.convertTo,
  onNewRangeIterator: async (batchIterator) => {
    for await (const batch of batchIterator) {
      messageBuffer.push(...batch);
      // Progressive UI update every 50ms
      if (now - lastUpdateTime > UPDATE_DEBOUNCE_MS) {
        updateAllFrames();
      }
    }
  },
});
```

Key patterns:

- Accumulates in `messageBuffer: MessageEvent[]`
- Sorts by `receiveTime` and trims to `maxMessages` before setting state
- Progressive loading: updates UI every 50ms during loading
- `reloadPreloadTrigger` state allows re-subscribing (clear + reload)
- `isLoadingTransforms` / `loadedTransformCount` for loading indicator

### Map panel usage pattern

```typescript
// MapPanel.tsx subscribes per eligible topic
const unsubscribe = context.unstable_subscribeMessageRange({
  topic: topic.name,
  onNewRangeIterator: async (batchIterator) => {
    for await (const batch of batchIterator) {
      const messages = batch.map(toMapMessage);
      setAllMapMessages((prev) => [...prev, ...messages]);
    }
  },
});
```

## Performance critical paths

1. **120s read-ahead for local MCAP and ROS bag files**: Sequential chunk reads are fast; large buffer avoids seek latency
2. **Eviction behind read head**: Keeps forward data cached, frees memory from data already played
3. **50MB block cap**: a cache block is closed once it holds 50MB and the next results start a new block; eviction always removes whole blocks
4. **Topic filtering**: Only preloads subscribed topics — avoids loading unused data
5. **Batch interval (16ms)**: `createMessageRangeIterator` yields batches at frame rate to avoid blocking
6. **Progressive UI updates (50ms)**: ThreeDeeRender debounces state updates during loading
7. **Cancellation on unmount**: Prevents memory leaks from orphaned iterators

## Memory optimization patterns

1. **Shared ArrayBuffers**: Message data stored as `Uint8Array` views into shared buffers where possible
2. **Lazy deserialization**: for serialized sources raw bytes are cached and deserialized only when consumed
3. **Topic-scoped loading**: Each block only contains data for requested topics
4. **Size accounting**: each cached result counts its `msgEvent.sizeInBytes`, and the budget is checked before every result is added

## Key files

| File | Role |
|------|------|
| `packages/suite-base/src/players/IterablePlayer/BlockLoader.ts` | Divides time range into fixed-duration blocks, preloads based on subscribed topics |
| `packages/suite-base/src/players/IterablePlayer/CachingIterableSource.ts` | Block cache with 600MB default budget, 50MB max block size, eviction behind read head |
| `packages/suite-base/src/players/IterablePlayer/BufferedIterableSource.ts` | Producer-consumer with VecQueue, read-ahead 10s default (120s from the local MCAP and ROS bag data source factories) |
| `packages/den/collection/VecQueue.ts` | Growing circular-buffer FIFO used by the read-ahead buffer |
| `packages/suite-base/src/components/PanelExtensionAdapter/useSubscribeMessageRange.ts` | Hook exposing `unstable_subscribeMessageRange` to panels |
| `packages/suite-base/src/components/PanelExtensionAdapter/messageRangeIterator.ts` | Creates async iterable with conversion + time-based batching |
| `packages/suite-base/src/components/MessagePipeline/store.ts` | `getBatchIterator` |
| `packages/suite-base/src/dataSources/McapLocalDataSourceFactory.ts` | Passes the 120 s read-ahead (same in `Ros1LocalBagDataSourceFactory.ts` and `Ros2LocalBagDataSourceFactory.ts`) |
| `packages/suite-base/src/panels/ThreeDeeRender/ThreeDeeRender.tsx` | Transform preloading |
| `packages/suite-base/src/panels/Map/MapPanel.tsx` | Map message preloading |
| `packages/suite/src/index.ts` | `SubscribeMessageRangeArgs` type |

## Related skills

- `lichtblick-player-internals` — player state machine, tick loop and the full source layering
- `lichtblick-mcap-format` — MCAP chunk-level format and indexed reads
- `lichtblick-web-workers` — Worker-based source patterns and Comlink
- `lichtblick-performance` — cache budgets, eviction, or read-ahead performance tuning
- `lichtblick-panel-extension-api` — the `PanelExtensionContext` that exposes `unstable_subscribeMessageRange`
