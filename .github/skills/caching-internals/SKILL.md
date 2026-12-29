---
name: "caching-internals"
description: "Preloading and caching internals: BufferedIterableSource read-ahead, CachingIterableSource block cache and eviction, BlockLoader preloading (progress.messageCache/allFrames), range reads behind getBatchIterator (RawRangeStore, SharedRangeReader), and unstable_subscribeMessageRange/createMessageRangeIterator. Use when tuning memory budgets, read-ahead, cache eviction, preload progress, or panel range subscriptions, or when editing BufferedIterableSource.ts, CachingIterableSource.ts, BlockLoader.ts, RawRangeStore/**, SharedRangeReader.ts, useSubscribeMessageRange.ts or messageRangeIterator.ts."
---

# Caching Internals Skill

## Architecture

IterablePlayer keeps three independent read paths over the same source (wired in
`IterablePlayer.ts` constructor and `#stateInitialize()`):

```
                        IIterableSource (serialized or deserialized)
          ┌──────────────────────┼─────────────────────────────┐
          ▼                      ▼                             ▼
  Playback (tick loop)     Range reads                   BlockLoader (if enablePreload)
  BufferedIterableSource   getBatchIterator()/           preloadType: "full" topics
    └ CachingIterableSource getBackfillMessages()        → progress.messageCache
  DeserializingIterableSource  serialized: RawRangeStore    → renderState.allFrames
  (serialized only)              → DeserializingIterableSource
          │                    deserialized: SharedRangeReader
          ▼                    (only for full-range reads)
  activeData.messages            │
                                 ▼
                     useSubscribeMessageRange → createMessageRangeIterator
                     → panel onNewRangeIterator (unstable_subscribeMessageRange)
```

Two preloading mechanisms exist:

| Mechanism | Level | Data delivery | Users |
|-----------|-------|---------------|-------|
| BlockLoader | Player | `PlayerState.progress.messageCache` blocks → `renderState.allFrames` | Extension panels subscribing with `preload: true` (string topics default to it in `PanelExtensionAdapter`). No built-in panel; deprecated path |
| `unstable_subscribeMessageRange` | Panel | `AsyncIterable<MessageEvent[]>` batches | ThreeDeeRender (transforms), Map, Plot (`PlotCoordinator`), StateTransitions (`useDecodedMessageRange`) |

## BufferedIterableSource

**Source**: `packages/suite-base/src/players/IterablePlayer/BufferedIterableSource.ts`

- Producer-consumer: `#startProducer()` reads the underlying source into a `VecQueue`; the
  `messageIterator()` consumer (IterablePlayer tick loop) dequeues. Coordination via two `Condvar`s
  (`#readSignal` wakes the consumer, `#writeSignal` wakes the producer).
- Only one `messageIterator` at a time (invariant); `stopProducer()` aborts, `terminate()` also
  clears the queue and terminates the cache.
- Always wraps the source in a `CachingIterableSource` (`maxTotalSize` = `maxCacheSizeBytes`).
- Forwards `loadedRangesChange` from the cache; `loadedRanges()`/`getCacheSize()` delegate to it.

### Read-ahead

| Setting | Value |
|---------|-------|
| `DEFAULT_READ_AHEAD_DURATION` | `{ sec: 10, nsec: 0 }` |
| `DEFAULT_MIN_READ_AHEAD_DURATION` | `{ sec: 1, nsec: 0 }` (must be ≤ read-ahead, else throws) |
| IterablePlayer default | 10 s; `maxCacheSizeBytes` 300 MB for serialized sources |
| Local MCAP / ROS 1 bag / ROS 2 bag factories | `readAheadDuration: { sec: 120, nsec: 0 }` (`dataSources/*LocalDataSourceFactory.ts`) |
| `RemoteDataSourceFactory` | 10 s |

### Backpressure

- Producer reads until `readHead + readAheadDuration` (`readUntil`), recomputed after each result.
- The consumer is only notified once `minReadAheadDuration` beyond the read head is buffered.
- The producer keeps reading while `receiveTime <= readUntil` **and** `cache.canReadMore()`;
  otherwise it waits on `#writeSignal`. It also calls `setCurrentReadHead()` on the cache so eviction
  knows what has been consumed.
- Stamps past `readUntil` are enqueued and the producer waits for the read head to advance.

### VecQueue (`packages/den/collection/VecQueue.ts`)

FIFO backed by a growing circular buffer: `enqueue`, `dequeue`, `size`, `capacity`, `clear`.
Avoids repeated allocations during steady-state playback.

## CachingIterableSource

**Source**: `packages/suite-base/src/players/IterablePlayer/CachingIterableSource.ts`

### Structure

```typescript
type CacheBlock = {
  id: bigint;
  start: Time;          // request start (inclusive) — may precede the first item
  end: Time;            // inclusive end of known-read data
  items: [bigint, IteratorResult][]; // sorted (timestamp ns, result)
  lastAccess: number;
  size: number;         // bytes (sum of msgEvent.sizeInBytes)
};
#cache: CacheBlock[];   // sorted by start
```

| Limit | Default | Notes |
|-------|---------|-------|
| `maxTotalSize` | 600 MB (629145600) | IterablePlayer passes 300 MB for serialized sources |
| `maxBlockSize` | 50 MB | A block reaching it is closed and a new one starts after it |

- **No per-topic keys**: when `messageIterator` is called with a different topic set, the whole
  cache is purged.
- Cache hit: iterate a block containing the read head; miss: read the source and append to a new or
  continuing block. `getBackfillMessages()` serves from cached blocks when possible.
- `loadedRanges()` returns normalized `[0, 1]` ranges for the progress bar.

### Eviction

`#maybePurgeCache()` runs when adding a message would exceed `maxTotalSize`:
1. `#findEvictableBlockCandidates(readHead)` orders candidates:
   - blocks ending before the block that contains the read head, then
   - blocks after the first gap in the contiguous chain starting at the read-head block
     (furthest first).
   - If no block contains the read head (just after a seek), the least recently accessed block.
2. Evicts the first candidate; evicting the active block throws.
3. `canReadMore()` is true while under budget or while evictable candidates exist — the buffer
   producer stops reading otherwise.

```
[evictable] [evictable] [read-head block → contiguous chain] gap [evictable, furthest first]
```

## Range Reads (`getBatchIterator`)

`IterablePlayer.getBatchIterator(topic, { start, end, abort })`:
- **Deserialized sources** with no `start`/`end`: `SharedRangeReader` (`SharedRangeReader.ts`)
  groups full-range requests arriving close together into one source pass; each reader only gets
  its own topic, a lagging reader leaves the group and continues with its own iterator.
- **Otherwise**: `#messageRangeSource.messageIterator({ consumptionType: "full" })`. For serialized
  sources that is `DeserializingIterableSource(RawRangeStore)`. `RawRangeStore`
  (`RawRangeStore/RawRangeStore.ts`) keeps raw bytes of full-range topic reads so every reader is
  served from one source pass; readers decode their own copies. Budget:
  `min(DEFAULT_MAX_STORE_BYTES (512 MiB), DEFAULT_CACHE_SIZE_BYTES (1e9) − BlockLoader bytes)`.
- Public `getBackfillMessages()` also uses `#messageRangeSource`, independent of the playhead.

## BlockLoader

**Source**: `packages/suite-base/src/players/IterablePlayer/BlockLoader.ts` (deprecated path)

- Created in `#stateInitialize()` when `enablePreload` (default `true`) with
  `cacheSizeBytes: DEFAULT_CACHE_SIZE_BYTES` (1e9), `maxBlocks: MAX_BLOCKS` (100),
  `minBlockDurationNs: MIN_MEM_CACHE_BLOCK_SIZE_NS` (0.1 s). Uses its own
  `DeserializingIterableSource` over the raw source (not the playback buffer).
- Block duration = `max(minBlockDurationNs, totalNs / maxBlocks)`; block count =
  `ceil(totalNs / blockDuration)`.
- Topics come from `preloadType: "full"` subscriptions via `setTopics()`.
- `#load()` scans blocks **from block 0 upward**, merges consecutive blocks needing the same topics
  into one cursor read (`getMessageCursor` or `IteratorCursor`, `consumptionType: "full"`), and
  restarts when topics change.
- **No eviction**: when total bytes exceed `cacheSizeBytes` it raises a `cache-full` alert and stops
  loading.
- Progress: `{ fullyLoadedFractionRanges, messageCache: { blocks, startTime }, memoryInfo }`.

## unstable_subscribeMessageRange

### API (`packages/suite/src/index.ts`)

```typescript
type SubscribeMessageRangeArgs = {
  topic: string;
  start?: Time;        // inclusive, log time; default: source start
  end?: Time;          // inclusive; default: source end
  convertTo?: string;  // message converter target schema
  onNewRangeIterator: (batchIterator: AsyncIterable<Immutable<MessageEvent[]>>) => Promise<void>;
};
// unstable_subscribeMessageRange: (args) => () => void  — returns cleanup
```

Unavailable for real-time sources (foxglove_bridge, rosbridge, ROS 1): use `subscribe()` +
`watch("currentFrame")` there.

### Implementation Flow

1. `PanelExtensionAdapter` exposes `unstable_subscribeMessageRange`, backed by
   `useSubscribeMessageRange` (`components/PanelExtensionAdapter/useSubscribeMessageRange.ts`).
2. The hook calls `getBatchIterator(topic, { start, end })` from the MessagePipeline context
   (`components/MessagePipeline/store.ts` forwards to the player). No iterator → no-op cancel.
3. `createMessageRangeIterator` (`messageRangeIterator.ts`) wraps it:
   - converters via `collateTopicSchemaConversions` + `convertMessage`,
   - batches yielded every `BATCH_INTERVAL_MS` (16 ms, `constants.ts`),
   - cancellation via an `AbortController`: `cancel()` releases a consumer awaiting the next batch
     immediately, never yields after cancel, and closes the raw iterator once.
4. `onNewRangeIterator` consumes batches; the panel owns accumulation.

### ThreeDeeRender Pattern (`panels/ThreeDeeRender/ThreeDeeRender.tsx`)

- Accumulates into `messageBuffer: MessageEvent[]`, sorts by `receiveTime`, trims to `maxMessages`.
- Progressive UI update every `UPDATE_DEBOUNCE_MS` (50 ms) during loading.
- `reloadPreloadTrigger` re-subscribes; `isLoadingTransforms` / `loadedTransformCount` drive the
  loading indicator.

### Map Pattern (`panels/Map/MapPanel.tsx`)

Subscribes per eligible, enabled topic with `convertTo: topic.schemaName`, filters with
`isValidMapMessage`, appends to `allMapMessages`; clears on subscription change.

## Performance Critical Paths

1. **Eviction behind the read head** keeps forward data cached during playback.
2. **50 MB block cap** bounds the granularity of eviction.
3. **Topic-set purge**: changing subscribed topics drops the playback cache entirely.
4. **Shared range passes** (`RawRangeStore`, `SharedRangeReader`) avoid re-reading the file once
   per panel/topic.
5. **16 ms batches** in `createMessageRangeIterator` keep panels responsive.
6. **Cancel on unmount**: always call the cleanup to stop orphaned reads.
7. **Lazy decode**: serialized caches hold raw bytes; decoding happens above the cache.

## Key Files

- `packages/suite-base/src/players/IterablePlayer/BufferedIterableSource.ts`
- `packages/suite-base/src/players/IterablePlayer/CachingIterableSource.ts`
- `packages/suite-base/src/players/IterablePlayer/BlockLoader.ts`
- `packages/suite-base/src/players/IterablePlayer/RawRangeStore/RawRangeStore.ts`
- `packages/suite-base/src/players/IterablePlayer/SharedRangeReader.ts`
- `packages/suite-base/src/components/PanelExtensionAdapter/useSubscribeMessageRange.ts`
- `packages/suite-base/src/components/PanelExtensionAdapter/messageRangeIterator.ts`
- `packages/suite-base/src/components/MessagePipeline/store.ts` (`getBatchIterator`)
- `packages/suite/src/index.ts` (`SubscribeMessageRangeArgs`)

## Related Skills

- [player-internals](../player-internals/SKILL.md) — state machine and tick loop
- [mcap-format](../mcap-format/SKILL.md) — chunk-level format, indexed reads
- [web-workers](../web-workers/SKILL.md) — worker sources and Comlink
- [remote-caching](../remote-caching/SKILL.md) — HTTP byte cache below the source
- [performance](../performance/SKILL.md) — budget and read-ahead tuning
