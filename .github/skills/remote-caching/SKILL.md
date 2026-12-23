---
name: "remote-caching"
description: "Remote file loading and HTTP-layer caching: BrowserHttpReader range requests, FetchReader, RequestQueue, CachedFilelike/VirtualLRUBuffer/getNewConnection, RemoteFileReadable, MCAP indexed vs unindexed, MultiIterableSource, HydratedSourcePool, mergeSequentialIterators. Use when debugging remote/URL playback, Range/CORS errors, byte-cache budgets or multi-file sessions, or when editing packages/suite-base/src/util/{CachedFilelike,VirtualLRUBuffer,getNewConnection,BrowserHttpReader,FetchReader,RequestQueue}.ts, players/IterablePlayer/Mcap/** or players/IterablePlayer/shared/**."
---

# Remote Caching Skill

## Full Pipeline

### Single Remote File

```text
Remote URL (.mcap / .bag)
     │
     ▼
BrowserHttpReader (open: edge-range/probe/GET+abort; fetch: Range requests)
     │
     ▼
FetchReader (Streams API → EventEmitter: data/error/end; queued via globalRequestQueue)
     │
     ▼
CachedFilelike (VirtualLRUBuffer, 10 MiB blocks, ≤ maxConcurrentConnections streams)
     │
     ▼
BatchingReadable (coalesces read() calls in the same microtask tick)
     │
     ▼
RemoteFileReadable (IReadable adapter: size(), read(offset, size))
     │
     ▼                              ┌─── Worker boundary ───────────────────────┐
FooterPrefetchingReadable → McapIndexedReader (footer → summary → chunk index)  │
     │                                                                          │
     ▼                                                                          │
McapIndexedIterableSource (messageIterator, getBackfillMessages)                │
     └──────────────────────────────────────────────────────────────────────────┘
     │
     ▼
WorkerSerializedIterableSource (Comlink RPC, 17 ms batch reads)
     │
     ▼
BufferedIterableSource (10 s read-ahead, 300 MB max, producer-consumer)
     │
     ▼
DeserializingIterableSource (lazy deserialization + sampling)
     │
     ▼
IterablePlayer (tick loop, state machine)
```

### Multiple Remote Files

```text
URLs: [url1.mcap, url2.mcap, url3.mcap]   (comma-separated `url` param)
     │
     ▼
MultiIterableSource (500 MiB total ÷ N, floored at 10 MiB per source)
     ├── shared HydratedSourcePool (bounds resident McapIndexedReaders by count + bytes)
     │      ├── McapIterableSource(url1, ~166 MiB cache)
     │      ├── McapIterableSource(url2, ~166 MiB cache)
     │      └── McapIterableSource(url3, ~166 MiB cache)
     ▼ (initialized under a Semaphore)
mergeSequentialIterators (min-heap, lazy source activation)
     │
     ▼
WorkerSerializedIterableSource → BufferedIterableSource → DeserializingIterableSource → Player
```

### Cache Layers

1. **VirtualLRUBuffer** — byte-level LRU of the file (10 MiB blocks).
2. **getNewConnection** — when to open HTTP streams and how far to read ahead (50 MiB default).
3. **HydratedSourcePool** — resident parsed readers (multi-file only).
4. **BufferedIterableSource/CachingIterableSource** — time-based read-ahead of messages above the
   file layer (see [caching-internals](../caching-internals/SKILL.md)).

---

## CachedFilelike

**Source**: `packages/suite-base/src/util/CachedFilelike.ts`

### Purpose
Streamed `Filelike` backed by a `VirtualLRUBuffer`. Serves byte ranges from the LRU cache, keeps at
most `maxConcurrentConnections` underlying fetches active, and optionally performs bounded
read-ahead / reconnect behavior.

### Constants

| Constant | Value | Purpose |
|----------|-------|---------|
| `CACHE_BLOCK_SIZE` | 10 MiB | VirtualLRUBuffer block granularity |
| `CLOSE_ENOUGH_BYTES_TO_NOT_START_NEW_CONNECTION` | 5 MiB | Don't interrupt a download within 5 MiB of the needed byte |
| `DEFAULT_MAX_CONCURRENT_CONNECTIONS` | 1 | `McapIterableSource` URL sources and `MultiIterableSource` pass 2 |
| `LOGGING_INTERVAL_IN_BYTES` | 300 MiB | Download-speed log frequency |
| Default `cacheSizeInBytes` (RemoteFileReadable) | 500 MiB | `Mcap/constants.ts` `DEFAULT_CACHE_SIZE_BYTES` |

### Architecture
```typescript
class CachedFilelike {
  #fileReader: FileReader;              // BrowserHttpReader
  #cacheSizeInBytes: number;            // default Infinity; RemoteFileReadable sets 500 MiB
  #readAheadEnabled: boolean;           // default true
  #readAheadBufferBytes?: number;       // undefined → getNewConnection's 50 MiB default
  #maxConcurrentConnections: number;
  #virtualBuffer: VirtualLRUBuffer;
  #connections: { stream; remainingRange; retryOfErrorAt? }[];
  #readRequests: { range, resolve, reject, requestTime }[];
  #activeUncachedReads: Set<{ cancel }>;
  #lastResolvedCallbackEnd?: number;    // read-ahead hint
}
```

### `open()`
- Calls `fileReader.open()` → `{ size, prefetched? }`, sizes the `VirtualLRUBuffer` (below) and
  copies any prefetched edge ranges into it.
- `setReadAheadBufferBytes()`, `pauseIdleReadAhead()` / `resumeIdleReadAhead()` tune read-ahead
  (used by `RemoteFileReadable.limitReadAheadForStartup()` / `restoreReadAhead()` during MCAP index
  initialization, `STARTUP_READ_AHEAD_BUFFER_BYTES` = 64 KiB).

### Read Flow
1. `read(offset, length)`: if `length > cacheSizeInBytes`, `#readUncached()` fetches the exact range
   without caching (e.g. a large MCAP summary in a small per-source slice). Otherwise queue a
   `readRequest` and call `#updateState()`.
2. `#updateState()`:
   - `#resolveSatisfiedReadRequests()` — resolve requests whose data `hasData()`.
   - No pending reads → `#readAheadWhenIdle()` (only when no connection is open and idle read-ahead
     isn't paused).
   - Pending reads → `#openConnectionsForReadRequests()`: oldest request has priority; later requests
     can't evict connections serving earlier ones. At capacity, `#setConnection()` evicts the
     unprotected connection farthest from the new range.
3. On `data`: copy into `VirtualLRUBuffer`, advance `remainingRange`, destroy the stream when its
   range is complete, then `#updateState()`.

### Error Handling
- **With `keepReconnectingCallback`**: unlimited retries; callback notified on first interruption and
  on recovery (first data after an error).
- **Without callback**: if a *retry* connection is interrupted again within 100 ms of the error that
  caused it, `#closeWithError()` (destroys streams, rejects `#readRequests`, cancels
  `#activeUncachedReads`, resets the buffer). Concurrent connections failing together are not
  counted as retries of each other.
- **Single interruption**: destroy that stream, record `#lastErrorTime`, `#updateState()` retries.
- `close()` funnels through `#closeWithError()`.

### VirtualLRUBuffer Initialization
```typescript
if (cacheSizeInBytes >= fileSize) {
  new VirtualLRUBuffer({ size: fileSize });             // single block, no eviction
} else {
  new VirtualLRUBuffer({
    size: fileSize,
    blockSize: CACHE_BLOCK_SIZE,                         // 10 MiB
    numberOfBlocks: Math.ceil(cacheSizeInBytes / CACHE_BLOCK_SIZE) + 2,
  });
}
```

---

## VirtualLRUBuffer

**Source**: `packages/suite-base/src/util/VirtualLRUBuffer.ts`

### Purpose
Represents an entire file using fixed-size blocks, keeping at most `numberOfBlocks` allocated and
evicting the least-recently-used ones.

### Key Properties
- `byteLength`: total file size represented
- `#blockSize`: bytes per block (default `kMaxLength / 2`; CachedFilelike uses 10 MiB)
- `#numberOfBlocks`: max concurrent blocks (`Infinity` = no eviction)
- `#lastAccessedBlockIndices`: LRU order (tail = most recent)
- `#rangesWithData`: simplified ranges holding valid data

### Operations

| Method | Description |
|--------|-------------|
| `hasData(start, end)` | True if the entire range is cached (`isRangeCoveredByRanges`) |
| `slice(start, end)` | `Uint8Array` — view for single-block, copy for multi-block |
| `copyFrom(source, targetStart)` | Writes data, triggers block allocation/eviction |
| `getRangesWithData()` | Minimal list of cached ranges (input to `getNewConnection`) |

### Eviction Algorithm
1. `copyFrom()` calls `#getBlock(index)` for each spanned block.
2. `#getBlock(index)` allocates `Uint8Array(blockSize)` if missing and moves `index` to the end of
   `#lastAccessedBlockIndices`.
3. Over `#numberOfBlocks` → `shift()` the LRU index, `delete #blocks[i]`, subtract its range from
   `#rangesWithData`.

`intervals-fn` provides the range algebra (`simplify`, `unify`, `substract`).

---

## getNewConnection Algorithm

**Source**: `packages/suite-base/src/util/getNewConnection.ts`

Decides whether to open a new HTTP connection and for which byte range. Called on every
`#updateState()`. Inputs include `currentRemainingRange`, `additionalRemainingRanges` (other
concurrent connections), `readRequestRange`, `downloadedRanges`, `lastResolvedCallbackEnd`,
`maxRequestSize` (cache size), `fileSize`, `continueDownloadingThreshold` (5 MiB),
`readAheadEnabled`, `readAheadBufferBytes` (default `READ_AHEAD_BUFFER_SIZE` = 50 MiB).

#### Case 1: Active read request
```text
1. notDownloadedRanges = missingRanges(readRequest, downloadedRanges)
2. New connection if: no connection, no connection overlaps the needed ranges, or the
   overlapping one is >5 MiB away from the first needed byte
3. If cache ≥ fileSize: download from the first gap to the next downloaded range
4. If downloading to end of request: read ahead up to readAheadBufferBytes from request start
5. Otherwise: download the first missing range
```

#### Case 2: No read request, no connection (idle read-ahead)
```text
1. cache ≥ fileSize: download the whole file (prefer after lastResolvedCallbackEnd)
2. cache < fileSize: download readAheadBufferBytes from lastResolvedCallbackEnd
3. Only ranges not already cached
```

#### Case 3: Active connection, no read request
Let it continue.

Sequential reads are favored: after resolving a read, the following bytes are fetched
proactively, matching MCAP's sequential chunk access during playback.

---

## BrowserHttpReader

**Source**: `packages/suite-base/src/util/BrowserHttpReader.ts`

### `open()` — File Discovery (returns `{ size, identifier, prefetched? }`)
1. **Same-origin only**: fetch tail (`bytes=-64KiB`) and head (`bytes=0-64KiB`) in parallel
   (`EDGE_PREFETCH_BYTES`); returned as `prefetched` (footer + small summaries). Suffix ranges are
   not CORS-safelisted, hence same-origin only.
2. Otherwise a `bytes=0-0` probe (needs `Content-Range` exposed via CORS).
3. Fallback: full GET with `cache: "no-store"`, **immediately aborted**; requires
   `Accept-Ranges: bytes` and `Content-Length`.
- `identifier` = `ETag` or `Last-Modified`.
- **GET instead of HEAD**: S3 presigned URLs often allow only GET. `no-store` avoids the browser
  adding a `range` header that makes some servers omit `accept-ranges`.

### `fetch(offset, length)` — Range Request
```typescript
const headers = new Headers({ range: `bytes=${offset}-${offset + (length - 1)}` });
const reader = new FetchReader(url, { headers });
reader.read();
return reader; // FileStream
```

### CORS Requirements (browser)
- `Access-Control-Allow-Origin` set
- `Access-Control-Expose-Headers` includes `Accept-Ranges` (and `Content-Range` for the probe path)
- Server supports the `Range` header

---

## FetchReader

**Source**: `packages/suite-base/src/util/FetchReader.ts`

Wraps Fetch/Streams into an EventEmitter (`data`, `error`, `end`) implementing `FileStream`.
- `#response` is created through `globalRequestQueue.run(...)`.
- Read loop: `reader.read()` → `emit("data")` → repeat; `done` → `emit("end")`; errors →
  `emit("error")` unless aborted.
- `destroy()` sets `#aborted` and aborts the controller; an abort-caused rejection ends gracefully.

---

## RequestQueue

**Source**: `packages/suite-base/src/util/RequestQueue.ts`

```typescript
// GLOBAL_REQUEST_QUEUE_MAX_CONCURRENT = 10 (packages/suite-base/src/util/constants.ts)
export const globalRequestQueue = new RequestQueue(GLOBAL_REQUEST_QUEUE_MAX_CONCURRENT);
```
- `run(fn)` executes immediately below the limit, otherwise queues FIFO until a slot frees.
- Every `FetchReader` goes through it, so multi-file sessions never exceed 10 simultaneous fetches.

---

## RemoteFileReadable

**Source**: `packages/suite-base/src/players/IterablePlayer/Mcap/RemoteFileReadable.ts`

Adapter from `CachedFilelike` (number offsets) to `McapTypes.IReadable` (bigint offsets).

```typescript
type RemoteFileReadableOptions = {
  cacheSizeInBytes?: number;        // default 500 MiB
  readAheadEnabled?: boolean;
  readAheadBufferBytes?: number;
  maxConcurrentConnections?: number;
};
class RemoteFileReadable {
  open(): Promise<void>;            // CachedFilelike.open(); call first, may throw
  size(): Promise<bigint>;
  read(offset, size): Promise<Uint8Array>; // → BatchingReadable → CachedFilelike (+ telemetry)
  close(): void;
  limitReadAheadForStartup(): void; // ≤64 KiB read-ahead, pause idle read-ahead
  restoreReadAhead(): void;
}
```
Reads beyond `Number.MAX_SAFE_INTEGER` throw.

---

## BatchingReadable

**Source**: `packages/suite-base/src/players/IterablePlayer/Mcap/BatchingReadable.ts`

Accumulates `read()` calls in the same microtask tick, sorts by offset, merges those with a gap
`< 64 KiB` (`BATCH_GAP_THRESHOLD_BYTES`) up to a `4 MiB` span (`BATCH_MAX_COALESCED_BYTES`).
- Single-member groups are zero-copy; multi-member groups are sliced (copied) so a small result
  doesn't pin the merged buffer.
- Only concurrently pending reads coalesce; `McapIndexedReader` reads mostly sequentially, so
  validate request-count reduction empirically.

`FooterPrefetchingReadable` (`Mcap/FooterPrefetchingReadable.ts`) wraps the readable during
`McapIndexedReader.Initialize()` and starts the footer read (37 bytes) as soon as `size()` resolves,
in parallel with the header reads.

---

## Indexed vs Streaming Decision

**Source**: `packages/suite-base/src/players/IterablePlayer/Mcap/McapIterableSource.ts`

1. `loadDecompressHandlers()` preloads WASM decompression before any read.
2. `tryCreateIndexedReader()` → `indexed` | `unindexed` | `failed`:
   - `"File is not indexed"` error, or `chunkIndexes.length === 0` / `channelsById.size === 0` →
     `unindexed`.
   - Any other error → `failed` and is **thrown** (never masked as unindexed).
3. Indexed → `McapIndexedIterableSource` (random access, fast seek).
4. Unindexed URL → close the readable and stream the whole file via `fetch()` into
   `McapUnindexedIterableSource` (requires `Content-Length`; files > 1 GB rejected).

### Why indexed reading matters remotely
- The summary is at the **end** of the file: footer → summary offset → chunk indexes.
- Afterwards only needed chunks are fetched (`readMessages({ startTime, endTime, topics })`).
- `McapIndexedIterableSource` uses `validateCrcs: false`; `getBackfillMessages()` runs one
  `reverse: true` read per topic and stops at the first message.

---

## HydratedSourcePool

**Source**: `packages/suite-base/src/players/IterablePlayer/shared/HydratedSourcePool.ts`
(types in `shared/types.ts`)

### Purpose
Bounds resident heavyweight per-file reader objects (e.g. `McapIndexedReader` with chunk indexes,
channel schemas, deserializers) with a hybrid **count + byte** budget. Separate from
`CachedFilelike`: it manages parsed reader objects, not downloaded bytes or decoded messages.

### Key Properties
- `HydratedSourcePoolOptions = { maxBytes?, maxCount?, minResident?, telemetry?, poolId?, now? }`
- `maxCount` normalized to `Math.max(1, Math.floor(...))`, or `Infinity` when unset
- `maxBytes` defaults to `Infinity`
- `minResident` defaults to `1`, clamped to `Math.min(maxCount, Math.max(1, Math.floor(...)))`
- State is a `Map<object, Entry>` (`token` = caller-owned identity;
  `Entry = { hydrator, value: Promise<unknown>, pins, weight }`). Delete + re-set on access keeps
  iteration order = LRU order.
- `getStats()` and telemetry gauges/counters under `pipeline.hydratedSourcePool.*`
  (`shared/constants.ts`).

```typescript
type SourceHydrator<T> = {
  open: () => Promise<T>;
  close: (value: T) => Promise<void>;
  weigh?: (value: T) => number; // default 1 → pure count cap
};
```

### Operations

| Method | Description |
|--------|-------------|
| `acquire(token, hydrator)` | Returns a resident value, opening on demand and pinning while in use |
| `release(token)` | Decrements pins (never below 0) and fire-and-forgets eviction |
| `admit(token, hydrator, value)` | Seeds an already-open value (e.g. from `initialize()`/prewarm) |
| `terminate()` | Blocks future admission/hydration, clears the pool, closes every value |

### `acquire()` / `release()` lifecycle
1. Throws `"HydratedSourcePool has been terminated"` after shutdown starts.
2. Resident token: refresh LRU, increment `pins`, await `value`; on rejection roll back the pin and
   rethrow (no phantom pin from a co-pending failed `open()`).
3. New token: insert `{ pins: 1, value: hydrator.open(), weight: 0 }`, await, set
   `weight = Math.max(0, weigh?.(value) ?? 1)`, add to `#totalWeight` only if the entry is still
   resident, evict, return.
4. Hydration failure: decrement `pins`; delete only if `#entries.get(token) === entry` (a late
   rejection can't delete a newer entry for the same token).
5. Callers MUST `release(token)` exactly once per `acquire`, ideally in `finally`.

### `admit()` and `terminate()`
- Terminated pool → close the supplied value immediately.
- Token already resident → keep the existing entry, refresh LRU, close the redundant value.
- Otherwise insert **unpinned** (`pins: 0`), add weight, evict (may evict it immediately).
- `terminate()` sets `#terminated = true` **before** clearing, resets `#totalWeight`, then closes all
  values in parallel, each guarded so one failing `close()` doesn't stop the rest.

### Eviction Algorithm
`#isOverCapacity()`: `false` when `size <= minResident`; else `size > maxCount || totalWeight > maxBytes`.

`#evictBeyondCapacity()` repeatedly removes the first (LRU) entry with `pins === 0`, deleting it
from the map **before** awaiting `close()` (no double eviction), subtracting its weight, and logging
close errors. If every remaining entry is pinned it stops; the pool may stay over budget by design.

### `readerWeight.ts` / `estimateReaderWeightBytes`

**Source**: `packages/suite-base/src/players/IterablePlayer/Mcap/readerWeight.ts`

```typescript
export const READER_BASE_BYTES = 2 * 1024 * 1024;
const BYTES_PER_CHUNK_INDEX_BASE = 128;
const BYTES_PER_MESSAGE_INDEX_ENTRY = 64;   // per (chunk, channel)
const BYTES_PER_CHANNEL = 16 * 1024;        // parsed schema + deserializer

READER_BASE_BYTES +
  reader.chunkIndexes.length * BYTES_PER_CHUNK_INDEX_BASE +
  messageIndexEntries * BYTES_PER_MESSAGE_INDEX_ENTRY +   // Σ chunkIndex.messageIndexOffsets.size
  reader.channelsById.size * BYTES_PER_CHANNEL
```

No byte-cache term — weight reflects reader/index/channel structure only. Absolute values are
approximate; heavier readers push the pool over `maxBytes` sooner, but eviction is still plain LRU.

### Session-Persistent Connections & Unpooled Fallback

- **`type: "url"` persistent transport**: indexed URL sources create `RemoteFileReadable` once
  (`#persistentReadable`) and reuse it (connection + `CachedFilelike` cache) across every pool
  re-hydration; the hydrator's `close()` only drops the `McapIndexedReader`/parsed channels.
  `#persistentReadable` is closed when indexed init fails, when the source falls back to unindexed
  streaming, or on `terminate()` (normal session end). `type: "file"` needs no persistent transport
  (`Blob` is resident).
- **Unindexed sources bypass the pool**: they are kept in `#eagerInner` for the whole session
  (re-hydration would replay the whole stream), outside `maxHydratedSources` / `maxHydratedBytes`.

---

## MultiIterableSource

**Source**: `packages/suite-base/src/players/IterablePlayer/shared/MultiIterableSource.ts`

### Defaults

| Option (`MultiSource`) | Default | Notes |
|------------------------|---------|-------|
| `totalCacheSizeInBytes` | 500 MiB | Split across URLs |
| `minCachePerSourceBytes` | 10 MiB | Floor per source |
| `readAheadEnabled` | `true` | |
| `readAheadBufferBytes` | `min(2 MiB, perSourceCache / 4)` when `urls.length > 1` | Single URL: getNewConnection's 50 MiB |
| `maxConcurrentConnections` | 2 | Lets a disjoint seek open its own connection |
| `maxHydratedSources` | 4 | Pool `maxCount` |
| `maxHydratedBytes` | 512 MiB | Pool `maxBytes` |
| `initConcurrency` | 8 | Normalized to a positive integer |
| `PREWARM_EARLIEST_COUNT` | 3 | Fixed |

`shared/multiFileHydrationOptions.ts` merges `maxHydratedSources`/`maxHydratedBytes`/
`initConcurrency` overrides for data source factories and the MCAP worker.

### Cache Budget Distribution
```typescript
const perSourceCache = Math.max(minPerSource, Math.floor(totalCache / urls.length));
```
- 2 files → 250 MiB each, 3 → ~166 MiB, 5 → 100 MiB; hundreds → 10 MiB floor.
- `totalCacheSizeInBytes` is **not a hard cap**: when `perSourceCache * N > totalCache` a
  `log.warn` reports that the aggregate exceeds the nominal budget.
- More files = less cache per file = more re-fetches; raise `totalCacheSizeInBytes` for large sets.
- Raw byte cache (`CachedFilelike`) and `HydratedSourcePool` budgets apply simultaneously and solve
  different memory problems.

### Initialization
1. Build one shared `HydratedSourcePool` before branching on `files` vs `urls`; pass `pool` to every
   source.
2. Construct N sources with the per-source options above.
3. `initializeSources()` runs `source.initialize()` under a `Semaphore(initConcurrency)`; results
   keep input order.
4. Merge initializations (topics, datatypes, metadata, topicStats, alerts, publishers).
5. Sort sources by `getStart()`, then `#prewarmEarliestSources()` prewarms the earliest 3 in
   **reverse** order so the t=0 source is most-recently-used; failures are debug-logged.

- `terminate()`: `Promise.allSettled` over `source.terminate?.()`, logs each rejection, rethrows the
  first, and always runs `pool.terminate()` in `finally`.

### Iteration and Backfill
- `messageIterator(opt)`: `filterSourcesByTimeRange(sources, opt.start, opt.end)` →
  `mergeSequentialIterators`.
- `getBackfillMessages(args)`: `filterSourcesForBackfill(sources, time)`, then queries sources
  **newest-first, sequentially**, passing only still-missing topics and stopping once every topic
  has a message.

### mergeSequentialIterators

**Source**: `packages/suite-base/src/players/IterablePlayer/shared/utils/mergeSequentialIterators.ts`

Min-heap (`heap-js`) merge that only **activates** a source's iterator when playback reaches its
range — avoiding simultaneous HTTP streams to every file.
1. Split into `sourcesWithTime` (sorted by start) and `sourcesWithoutTime` (started eagerly).
2. With `args.start` (seek): skip sources ending before it, activate those containing it. Without:
   activate only the earliest. Empty initial sources advance to the next pending one.
3. Before taking the next timed result, activate pending sources starting no later than it. Ties
   break by source position, so repeated reads return identical order. Alerts pass through.
4. `finally` closes every active iterator — including the one mid-yield — so pinned pool entries
   are released.

### sourceTimeOverlap

**Source**: `packages/suite-base/src/players/IterablePlayer/shared/utils/sourceTimeOverlap.ts`

| Function | Logic |
|----------|-------|
| `sourceOverlapsRange(source, start, end)` | `[sourceStart, sourceEnd]` overlaps `[start, end]` |
| `filterSourcesByTimeRange(sources, start, end)` | Keeps overlapping sources |
| `filterSourcesForBackfill(sources, time)` | Keeps sources with `sourceStart <= time` |

Sources without `getStart()`/`getEnd()` are always included.

---

## Data Source Factory & Worker Pipeline

**Source**: `packages/suite-base/src/dataSources/RemoteDataSourceFactory.tsx`

- `initWorkers` maps `.bag` → `BagIterableSourceWorker.worker` and `.mcap` →
  `Mcap/McapIterableSourceWorker.worker`.
- Single URL → `initArgs: { url }`; multiple (comma-separated) →
  `addMultiFileHydrationOverrides({ urls }, ...)`.
- `new WorkerSerializedIterableSource({ initWorker, initArgs })` →
  `new IterablePlayer({ source, readAheadDuration: { sec: 10, nsec: 0 }, ... })`.

```
Main thread                          Worker
WorkerSerializedIterableSource       McapIterableSourceWorker.worker.ts
  initialize() ── Comlink ─────────►   McapIterableSource / MultiIterableSource
  messageIterator()                    WorkerSerializedIterableSourceWorker
    ── getMessageCursor() ─────────►   cursor.nextBatch(17 ms)
    ◄──── results[] ────────────────
```

17 ms batches ≈ one 60 fps frame: larger batches delay rendering, smaller ones add RPC overhead.

---

## Performance Considerations

1. Range requests read only needed MCAP chunks; indexed MCAP is required for good remote performance.
2. 500 MiB / 10 MiB-block LRU prevents redundant fetches; 50 MiB read-ahead favors sequential access.
3. Edge-range prefetch and `FooterPrefetchingReadable` cut startup round trips.
4. Worker sources keep HTTP I/O and parsing off the main thread.
5. `RequestQueue` (10) prevents connection-pool exhaustion; lazy merge keeps 1–2 streams active.
6. WASM decompression preload avoids init failures on slow networks.
7. Many small files hit the 10 MiB floor → more re-fetches and reader churn.
8. `BatchingReadable` merges same-tick reads before `CachedFilelike`.

## Common Pitfalls

- Missing `Accept-Ranges: bytes` → fails at `open()`.
- CORS not exposing `Accept-Ranges` / `Content-Range` → range support/size can't be detected.
- Unindexed MCAP over HTTP → full streaming download, limited to 1 GB.
- Too many files → per-source floor, aggregate cache above nominal budget, reader churn.
- Worker teardown races → follow the capture-before-`await` + dispose-in-`finally` pattern of
  `WorkerSerializedIterableSource.terminate()`.
- S3 presigned URLs signed for a non-GET method → `BrowserHttpReader.open()` needs GET.
- Forgetting `release(token)` after `HydratedSourcePool.acquire()` pins entries forever.

## Key Files Reference

| File | Role |
|------|------|
| `packages/suite-base/src/util/CachedFilelike.ts` | LRU-cached streaming file reader |
| `packages/suite-base/src/util/VirtualLRUBuffer.ts` | Block-level LRU memory |
| `packages/suite-base/src/util/getNewConnection.ts` | HTTP connection decision algorithm |
| `packages/suite-base/src/util/BrowserHttpReader.ts` | Open + Range requests |
| `packages/suite-base/src/util/FetchReader.ts` | Streams → EventEmitter adapter |
| `packages/suite-base/src/util/RequestQueue.ts` | Global concurrency limiter (10) |
| `packages/suite-base/src/players/IterablePlayer/Mcap/RemoteFileReadable.ts` | `IReadable` adapter (500 MiB default) |
| `packages/suite-base/src/players/IterablePlayer/Mcap/BatchingReadable.ts` | Read coalescing |
| `packages/suite-base/src/players/IterablePlayer/Mcap/FooterPrefetchingReadable.ts` | Parallel footer read on init |
| `packages/suite-base/src/players/IterablePlayer/Mcap/McapIterableSource.ts` | Indexed vs unindexed, pool integration |
| `packages/suite-base/src/players/IterablePlayer/Mcap/McapIndexedIterableSource.ts` | Chunk-index random access |
| `packages/suite-base/src/players/IterablePlayer/Mcap/readerWeight.ts` | Pool weight heuristic |
| `packages/suite-base/src/players/IterablePlayer/shared/HydratedSourcePool.ts` | Resident-reader LRU pool |
| `packages/suite-base/src/players/IterablePlayer/shared/MultiIterableSource.ts` | Multi-file orchestration |
| `packages/suite-base/src/players/IterablePlayer/shared/multiFileHydrationOptions.ts` | Hydration override merging |
| `packages/suite-base/src/players/IterablePlayer/shared/types.ts` | `SourceHydrator`, `HydratedSourcePoolOptions`, `MultiSource` |
| `packages/suite-base/src/players/IterablePlayer/shared/utils/mergeSequentialIterators.ts` | Lazy heap merge |
| `packages/suite-base/src/players/IterablePlayer/shared/utils/sourceTimeOverlap.ts` | Time-range filtering |
| `packages/suite-base/src/dataSources/RemoteDataSourceFactory.tsx` | Remote player creation |

## Related Skills

- [mcap-format](../mcap-format/SKILL.md) — MCAP structure and indexed reading
- [web-workers](../web-workers/SKILL.md) — Comlink worker patterns
- [caching-internals](../caching-internals/SKILL.md) — BufferedIterableSource, BlockLoader
- [player-internals](../player-internals/SKILL.md) — IterablePlayer state machine
- [performance](../performance/SKILL.md) — network/read latency profiling
