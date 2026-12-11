# MultiIterableSource and mergeSequentialIterators internals

**Source**: `packages/suite-base/src/players/IterablePlayer/shared/MultiIterableSource.ts`

Multi-file orchestration of the `lichtblick-remote-caching` skill. The per-source cache budget split (`totalCacheSizeInBytes`, `MIN_CACHE_PER_SOURCE_BYTES`, read-ahead defaults) is described in SKILL.md (Cache budget distribution); the shared reader pool in `hydrated-source-pool.md`.

## Initialization

1. Constructs one shared `HydratedSourcePool` before branching on local files vs remote URLs (`maxHydratedSources ?? 4`, `maxHydratedBytes ?? 512 MiB`) and passes `pool` to every source constructor.
2. Creates N `McapIterableSource` instances (one per URL) with the divided cache budget and the multi-file read-ahead settings (`readAheadEnabled`, `readAheadBufferBytes`; see Cache budget distribution in SKILL.md).
3. Initializes sources under a `Semaphore` (`initConcurrency ?? 4`, normalized to a positive integer) instead of unconstrained `Promise.all`; the returned `Initialization[]` still preserves input order.
4. Merges results: topics, datatypes, metadata, topicStats, alerts, publishersByTopic.
5. Sorts sources by start time (`source.getStart()`), then `#prewarmEarliestSources()` prewarms the earliest 3 sources in **reverse** order so the t=0 source ends up most-recently-used in the pool. Prewarm failures are logged at debug and treated as non-fatal.

## Termination

- `terminate()`: runs `Promise.allSettled` over `source.terminate?.()`, logs each rejection, re-throws the first rejection after cleanup, and always tears down `pool.terminate()` in a `finally` block.

## Message Iteration — Lazy Sequential Merge

```typescript
messageIterator(opt) {
  const relevantSources = filterSourcesByTimeRange(sources, opt.start, opt.end);
  yield* mergeSequentialIterators(relevantSources, opt);
}
```

## Backfill — Parallel per relevant source

```typescript
getBackfillMessages({ topics, time }) {
  const relevantSources = filterSourcesForBackfill(sources, time);
  // Only queries sources whose startTime <= backfill time
  return Promise.all(relevantSources.map(s => s.getBackfillMessages(args))).flat();
}
```

## mergeSequentialIterators (Lazy Heap Merge)

**Source**: `packages/suite-base/src/players/IterablePlayer/shared/utils/mergeSequentialIterators.ts`

### Purpose

Merges messages from multiple time-sorted sources using a min-heap, but only **activates** a source's iterator when playback reaches its time range. This prevents concurrent HTTP requests to all remote files simultaneously.

### Algorithm

1. Separate sources into `sourcesWithTime` (sorted by startTime) and `sourcesWithoutTime` (started eagerly)
2. On initial start:
   - If `args.start` provided (seek): activate sources whose `[startTime, endTime]` contains `args.start`; skip sources that end before it
   - If no start: activate only the first (earliest) source
3. Main loop:
   - Pop minimum from heap → yield it
   - Before yielding: check if next pending source's `startTime <= currentMessageTime` → activate it
   - After yielding: advance the popped iterator; if done, try activating next pending source
4. Finally: close all active iterators (releases HTTP connections)

### Min-Heap Ordering

```typescript
const heap = new Heap<{ value: IteratorResult, iterator }>(
  (a, b) => getTime(a.value) - getTime(b.value)  // by receiveTime or stamp
);
```

### Performance Impact

- **Without lazy activation**: N files → N simultaneous HTTP Range request streams → browser connection pool exhaustion
- **With lazy activation**: only 1-2 streams active at any time during sequential playback
- Seek to middle of timeline: skips files that end before seek target entirely

## Source Time Filtering

**Source**: `packages/suite-base/src/players/IterablePlayer/shared/utils/sourceTimeOverlap.ts`

| Function | Logic |
|----------|-------|
| `filterSourcesByTimeRange(sources, start, end)` | Keeps sources where `[sourceStart, sourceEnd]` overlaps `[start, end]` |
| `filterSourcesForBackfill(sources, time)` | Keeps sources where `sourceStart <= time` |

- Sources without `getStart()`/`getEnd()` are always included (conservative)
- Used to avoid triggering HTTP requests to irrelevant files
