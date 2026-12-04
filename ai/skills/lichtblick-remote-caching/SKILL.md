---
name: lichtblick-remote-caching
description: "Use when loading remote MCAP or bag files over HTTP, debugging range requests, remote caching or multi-file remote playback in the Lichtblick monorepo (`packages/suite-base/src/`: `util/`, `players/IterablePlayer/Mcap/`, `players/IterablePlayer/shared/`, `dataSources/RemoteDataSourceFactory.tsx`). Covers `BrowserHttpReader`, `FetchReader`, `RequestQueue`, `CachedFilelike`, `VirtualLRUBuffer`, `getNewConnection`, `RemoteFileReadable`, `BatchingReadable`, `MultiIterableSource`, `HydratedSourcePool`, `mergeSequentialIterators`, cache budgets, indexed vs streaming MCAP and CORS pitfalls."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
user-invocable: false
---

# Remote file loading and caching

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

Remote data access in Lichtblick: loading MCAP and other file formats over HTTP with efficient range-based reading, multi-layer caching, and multi-file orchestration. This covers HTTP range requests, MCAP remote reading, the HTTP-layer cache (`CachedFilelike`, `VirtualLRUBuffer`, the `getNewConnection` connection management algorithm, `BrowserHttpReader`, `FetchReader` streaming and `RequestQueue` concurrency control), `MultiIterableSource` multi-file orchestration and file-based data source loading.

## End-to-end pipeline

### Single remote file

```text
Remote URL (.mcap / .bag)
    │
    ▼
BrowserHttpReader (fetch + Range headers: GET+abort for size, Range requests for data)
    │
    ▼
FetchReader (Streams API → EventEmitter: data/error/end)
    │
    ▼
CachedFilelike (VirtualLRUBuffer LRU cache, 500MB default, 10MB blocks)
    │
    ▼
BatchingReadable (coalesces reads <64KiB apart within a microtask tick, ≤4MiB span)
    │
    ▼
RemoteFileReadable (IReadable adapter: size(), read(offset, size))
    │
    ├─────────────────── Worker boundary ────────────────────┐
    ▼                                                        │
McapIndexedReader (footer → summary → chunk indexes)         │
    │                                                        │
    ▼                                                        │
McapIndexedIterableSource (per-chunk random access)          │
  (messageIterator, getBackfillMessages)                     │
    └────────────────────────────────────────────────────────┘
    │
    ▼
WorkerSerializedIterableSource (Comlink RPC, 17ms batch reads)
    │
    ▼
BufferedIterableSource (10s read-ahead buffer, 300MB max cache, producer-consumer)
    │
    ▼
DeserializingIterableSource (lazy deserialization + sampling)
    │
    ▼
IterablePlayer (state machine, tick loop)
```

### Multiple remote files

```text
URLs: [url1.mcap, url2.mcap, url3.mcap]
    │
    ▼
MultiIterableSource (500MB total cache ÷ N, floored by MIN_CACHE_PER_SOURCE_BYTES)
    │
    ├── shared HydratedSourcePool (bounds resident McapIndexedReaders by count + bytes)
    │      ├── McapIterableSource(url1, ~166MB cache)
    │      ├── McapIterableSource(url2, ~166MB cache)
    │      └── McapIterableSource(url3, ~166MB cache)
    │
    ▼ (each initialized under bounded concurrency)
mergeSequentialIterators (min-heap, lazy source activation)
    │
    ▼
WorkerSerializedIterableSource → BufferedIterableSource → Player
```

## Caching layers

### Three-layer cache system

1. **VirtualLRUBuffer** — block-level (10MB) LRU memory, evicts oldest blocks when full
2. **getNewConnection** — decides when to open/close HTTP streams (50MB read-ahead)
3. **BufferedIterableSource** — time-based read-ahead (10s) above the file layer

### Key constants

| Constant | Value | Location | Purpose |
|----------|-------|----------|---------|
| Default `cacheSizeInBytes` (`DEFAULT_CACHE_SIZE_BYTES`) | 500 MiB | `RemoteFileReadable.ts` | Total in-memory cache budget |
| `CACHE_BLOCK_SIZE` | 10 MiB | `CachedFilelike.ts` | Block size: VirtualLRUBuffer block granularity |
| `CLOSE_ENOUGH_BYTES_TO_NOT_START_NEW_CONNECTION` | 5 MiB | `CachedFilelike.ts` | Close-enough threshold: don't interrupt current download if it's within 5MB of the needed byte |
| `LOGGING_INTERVAL_IN_BYTES` | 300 MiB | `CachedFilelike.ts` | Progress log frequency |
| `READ_AHEAD_BUFFER_SIZE` | 50 MiB | `getNewConnection.ts` | Read-ahead buffer: how far ahead to proactively download |
| `GLOBAL_REQUEST_QUEUE_MAX_CONCURRENT` | 10 | `RequestQueue.ts` / `constants.ts` | Max concurrent requests |
| BufferedIterableSource max cache | 300 MiB | `IterablePlayer.ts` (serialized sources) | Size cap of the time-based read-ahead buffer |
| BufferedIterableSource read-ahead | 10 sec | `IterablePlayer.ts` / `BufferedIterableSource.ts` | Time-based read-ahead above the file layer |

### Component internals

- **HTTP transport and readable adapters** — `BrowserHttpReader` (`open()` GET+abort file discovery, Range `fetch()`, CORS requirements), `FetchReader` (Streams API → `data`/`error`/`end` events, cancellation), `RequestQueue` (global FIFO concurrency limiter) and the `RemoteFileReadable` / `BatchingReadable` `IReadable` adapters: [references/http-transport.md](references/http-transport.md).
- **CachedFilelike, VirtualLRUBuffer and getNewConnection** — `CachedFilelike` read flow and error recovery, `VirtualLRUBuffer` sizing and LRU block eviction, and the `getNewConnection` decision cases (pending read vs proactive read-ahead): [references/cachedfilelike-internals.md](references/cachedfilelike-internals.md).

## Indexed vs streaming decision

`McapIterableSource.initialize()`:

1. Preloads WASM decompression handlers (avoids race under network congestion)
2. Attempts `McapIndexedReader.Initialize()` on the readable
3. If successful AND `chunkIndexes.length > 0` AND `channelsById.size > 0`:
   - → `McapIndexedIterableSource` (random access, fast seek)
4. Otherwise:
   - → `McapUnindexedIterableSource` (full streaming, no seek support)

### Why indexed reading matters for remote

- MCAP summary section is at the **end** of the file
- One Range request reads footer → gets summary offset
- Second Range request reads summary → gets all chunk indexes
- Subsequent reads fetch only needed chunks (by time range via `readMessages()`)
- Result: O(log n) seek even over network
- `McapIndexedIterableSource.getBackfillMessages()`: reads in **reverse** per-topic for efficient latest-message lookup

### McapIndexedIterableSource internals

```typescript
// Forward iteration - reads chunks sequentially by time
messageIterator({ topics, start, end }) {
  for await (const message of reader.readMessages({
    startTime: toNanoSec(start),
    endTime: toNanoSec(end),
    topics: topicNames,
    validateCrcs: false,  // Skip CRC for performance
  })) { yield { type: "message-event", msgEvent: ... }; }
}

// Backfill - one reverse iterator PER TOPIC (avoids scanning irrelevant messages)
getBackfillMessages({ topics, time }) {
  for (const topic of topics.keys()) {
    for await (const message of reader.readMessages({
      endTime: toNanoSec(time),
      topics: [topic],
      reverse: true,  // Read backwards from time
    })) { messages.push(...); break; }  // Only need the latest
  }
}
```

### Pooled indexed sources vs eager unindexed sources

- **`type: "url"` persistent transport**: pooled indexed URL sources create `RemoteFileReadable` once, stash it in a session-long `#persistentReadable` (`RemoteFileReadable` + `CachedFilelike` cache), and reuse that same connection + internal `CachedFilelike` byte cache across every later `HydratedSourcePool.acquire()` re-hydration (pool eviction/re-`acquire()`). The pool only evicts the heavyweight `McapIndexedReader` layer: the source hydrator's `close()` only tears down the heavyweight `McapIndexedReader` / parsed-channel state, not that transport/cache. `#persistentReadable.close()` happens in three cases: indexed initialization itself fails, the source falls back to the unindexed streaming path (raw `fetch()` bypasses the pool/readable entirely), or the whole `McapIterableSource` is `terminate()`d at normal session end (the common case for a healthy indexed source) — so it is closed unconditionally at session end, not only on failed init or unindexed fallback. `type: "file"` has no analogous persistent transport because the backing `Blob` is already resident.
- **Unindexed sources bypass the pool**: if a source ends up unindexed (`chunkIndexes.length === 0`, `channelsById.size === 0`, or the URL path falls back to raw `fetch()` streaming), `McapIterableSource` does **not** `admit()` / `acquire()` it from `HydratedSourcePool` even when a pool exists; it stores the resulting `McapUnindexedIterableSource` in `#eagerInner` for the full session instead, because re-hydrating it would require replaying the whole stream/file from scratch (`McapUnindexedIterableSource` loads the whole file into memory). Unindexed files are therefore outside the pool's count/byte budget: they bypass `maxHydratedSources` / `maxHydratedBytes` (those only bound the indexed/pooled path), so many large unindexed MCAPs can grow memory usage unbounded, outside that budget.

## Multi-file remote playback

**Source**: `packages/suite-base/src/players/IterablePlayer/shared/MultiIterableSource.ts`

### Cache budget distribution

When `MultiIterableSource` handles multiple remote URLs:

```typescript
const totalCache = dataSource.totalCacheSizeInBytes ?? 500 * 1024 * 1024;  // 500MB total
const minPerSource = dataSource.minCachePerSourceBytes ?? 10 * 1024 * 1024;  // 10MiB floor
const perSourceCache = Math.max(minPerSource, Math.floor(totalCache / urls.length));
// Each McapIterableSource gets perSourceCache for its RemoteFileReadable
```

- 2 files → 250MB each
- 3 files → ~166MB each
- 5 files → 100MB each
- Hundreds of files → floor at 10MiB per source by default (override `minCachePerSourceBytes`)

This means:

- More files = less cache per file = more network re-fetches
- `MIN_CACHE_PER_SOURCE_BYTES = 10 MiB` prevents multi-file sessions from slicing the total budget so small that a single MCAP summary/index read can crash `CachedFilelike` (it keeps `totalCache / N` from dropping below a viable per-file metadata-read budget)
- `dataSource.minCachePerSourceBytes` overrides that floor when a caller needs a different minimum
- `totalCacheSizeInBytes` is **not a hard aggregate cap**: because `perSourceCache = Math.max(minPerSource, Math.floor(totalCache / numSources))`, the per-source floor can win when there are many sources. When `perSourceCache * numSources > totalCache` (`perSourceCache * N > totalCache`), a `log.warn` reports it and the real aggregate cache usage exceeds the nominal `totalCacheSizeInBytes`
- `readAheadEnabled` still defaults to `true` for both single- and multi-file sessions (unless `dataSource.readAheadEnabled` overrides it); what changes for multi-file sessions (`numSources > 1`, i.e. `urls.length > 1`) is `readAheadBufferBytes`, which defaults to `min(2 MiB, perSourceCache / 4)` instead of the legacy 50 MiB default, bounding read-ahead so it doesn't outrun the smaller per-source cache slice
- For large multi-file datasets, consider increasing `totalCacheSizeInBytes`
- Each file's CachedFilelike manages its own VirtualLRUBuffer independently

> `totalCacheSizeInBytes` / `perSourceCache` govern the **raw byte cache** for each source's `CachedFilelike` / `RemoteFileReadable`. `HydratedSourcePool` adds a separate resident-reader-object budget (`maxBytes` / `maxCount`) for parsed `McapIndexedReader` instances. Both budgets apply at the same time and solve different memory problems.

### HydratedSourcePool (bounded reader pool)

`MultiIterableSource` constructs one shared `HydratedSourcePool` (`maxHydratedSources ?? 4`, `maxHydratedBytes ?? 512 MiB`) that bounds resident heavyweight `McapIndexedReader` instances by count + estimated bytes with pin-aware LRU eviction; it does not bound byte caches or decoded messages. API contract, eviction, termination and the `readerWeight.ts` heuristic: [references/hydrated-source-pool.md](references/hydrated-source-pool.md). Implementation: read `packages/suite-base/src/players/IterablePlayer/shared/HydratedSourcePool.ts` and `packages/suite-base/src/players/IterablePlayer/Mcap/readerWeight.ts`.

### Initialization, lazy merge and backfill

Sources are initialized under a bounded `Semaphore`, sorted by start time, and the earliest ones are prewarmed. `messageIterator()` keeps only sources overlapping the requested range and merges them with `mergeSequentialIterators` (min-heap, lazy source activation, so only 1-2 HTTP streams are active during sequential playback); backfill only queries sources whose start time is at or before the backfill time. Details, including `terminate()` and source time filtering: [references/multi-file-orchestration.md](references/multi-file-orchestration.md).

## Data source factories

### RemoteDataSourceFactory

```typescript
// Maps file extensions to worker initializers
const initWorkers = {
  ".bag": () => new Worker(new URL("...BagIterableSourceWorker.worker", import.meta.url)),
  ".mcap": () => new Worker(new URL("...McapIterableSourceWorker.worker", import.meta.url)),
};

// Single URL
const source = new WorkerSerializedIterableSource({ initWorker, initArgs: { url } });

// Multiple URLs (comma-separated)
const source = new WorkerSerializedIterableSource({ initWorker, initArgs: { urls } });

// Player creation
new IterablePlayer({ source, readAheadDuration: { sec: 10, nsec: 0 }, ... });
```

### Worker pipeline (Comlink)

```text
Main Thread                          Worker Thread
─────────────────                    ─────────────────
WorkerSerializedIterableSource       McapIterableSourceWorker.worker.ts
  │ initialize()                       │ initialize(args)
  │ ──── Comlink RPC ──────────────►   │ → new McapIterableSource / MultiIterableSource
  │                                    │ → WorkerSerializedIterableSourceWorker wraps it
  │ messageIterator()                  │
  │ ──── getMessageCursor() ────────►  │ → IteratorCursor (nextBatch: 17ms batches)
  │ ◄──── results[] ───────────────   │
```

### Why 17ms batches?

- Studio renders at up to 60fps → ~16ms per frame
- Fetching 17ms of messages ensures one batch can produce one frame
- Larger batches delay rendering; smaller batches increase Comlink RPC overhead

## Performance considerations

1. **HTTP Range requests** enable partial file loading (only read needed MCAP chunks)
2. **LRU block cache** (500MB, 10MB blocks) prevents redundant fetches during indexed reading
3. **50MB read-ahead** in getNewConnection anticipates sequential chunk access
4. **Worker-based sources** keep HTTP I/O + parsing off main thread
5. **Request queue** (10 concurrent) prevents browser connection pool exhaustion
6. **Lazy sequential merge** avoids simultaneous HTTP streams to all remote files
7. **Indexed MCAP** required for acceptable remote performance (random access via chunk indexes)
8. **WASM decompression preload** prevents initialization failures under slow network
9. **Cache budget division** for multi-file uses a 10MiB per-source floor; many small files still increase refetch pressure and reader churn
10. **BufferedIterableSource** (10s, 300MB) smooths network latency for playback
11. **Read coalescing** (`BatchingReadable`): merges `read()` calls arriving in the same microtask tick (gap <64KiB, ≤4MiB span) before they reach `CachedFilelike`

## Key files

| File | Role |
|------|------|
| `packages/suite-base/src/util/BrowserHttpReader.ts` | HTTP Range request implementation (Range requests via Fetch API) |
| `packages/suite-base/src/util/FetchReader.ts` | Streams API → EventEmitter adapter |
| `packages/suite-base/src/util/CachedFilelike.ts` | LRU-cached streaming file reader |
| `packages/suite-base/src/util/VirtualLRUBuffer.ts` | Block-level LRU memory management |
| `packages/suite-base/src/util/getNewConnection.ts` | HTTP connection decision algorithm |
| `packages/suite-base/src/util/RequestQueue.ts` | Global concurrency limiter (10 max) |
| `packages/suite-base/src/players/IterablePlayer/Mcap/RemoteFileReadable.ts` | `IReadable` adapter wrapping CachedFilelike (500MB default); reads pass through BatchingReadable |
| `packages/suite-base/src/players/IterablePlayer/Mcap/BatchingReadable.ts` | Coalesces nearby `IReadable.read()` calls (gap <64KiB, ≤4MiB span) into fewer, larger inner reads |
| `packages/suite-base/src/players/IterablePlayer/Mcap/McapIterableSource.ts` | Factory: indexed vs streaming decision |
| `packages/suite-base/src/players/IterablePlayer/Mcap/McapIndexedIterableSource.ts` | Random access via chunk indexes |
| `packages/suite-base/src/players/IterablePlayer/Mcap/readerWeight.ts` | Heuristic byte-weight estimate for a pooled MCAP `McapIndexedReader`, used as the pool's `weigh()` hook |
| `packages/suite-base/src/players/IterablePlayer/shared/HydratedSourcePool.ts` | Bounded pool of resident heavyweight per-file readers with LRU eviction across count and byte budgets |
| `packages/suite-base/src/players/IterablePlayer/shared/types.ts` | `SourceHydrator` and `HydratedSourcePoolOptions` type definitions |
| `packages/suite-base/src/players/IterablePlayer/shared/multiFileHydrationOptions.ts` | Shared multi-file hydration-override merging (`maxHydratedSources`/`maxHydratedBytes`/`initConcurrency`), used by both data source factories and the MCAP worker |
| `packages/suite-base/src/players/IterablePlayer/shared/MultiIterableSource.ts` | Multi-file orchestration |
| `packages/suite-base/src/players/IterablePlayer/shared/utils/mergeSequentialIterators.ts` | Heap-based lazy iterator merge |
| `packages/suite-base/src/players/IterablePlayer/shared/utils/sourceTimeOverlap.ts` | Time range filtering |
| `packages/suite-base/src/dataSources/RemoteDataSourceFactory.tsx` | Creates player with remote URL source |

## Common pitfalls

- Server missing `Accept-Ranges: bytes` header → fails at open
- CORS not exposing `Accept-Ranges` header → browser can't detect range support
- Unindexed MCAP over remote → falls back to full streaming (slow, limited to 1GB)
- Too many remote files → per-source cache hits the 10MiB floor, aggregate cache may exceed the nominal total, and readers churn more often
- Worker teardown races → follow the capture-before-`await` plus `disposeRemote()`-in-`finally` pattern from `WorkerSerializedIterableSource.terminate()` or an older terminate can leak/dispose the wrong worker
- S3 presigned URLs with non-GET method → `BrowserHttpReader.open()` requires GET

## Related skills

- `lichtblick-mcap-format` — MCAP format structure and indexed reading (summary section, chunk indexes, unindexed fallback).
- `lichtblick-web-workers` — Worker/Comlink patterns behind `WorkerSerializedIterableSource` and the MCAP source workers.
- `lichtblick-caching-internals` — `BufferedIterableSource` or `BlockLoader` details above the file layer.
- `lichtblick-performance` — network/read latency profiling and buffering performance.
- `lichtblick-player-internals` — `IterablePlayer` state machine and tick loop that consume this pipeline.
- `lichtblick-websocket-connection` — live WebSocket connections instead of file-based remote playback.
