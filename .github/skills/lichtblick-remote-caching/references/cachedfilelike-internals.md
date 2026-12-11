# CachedFilelike, VirtualLRUBuffer and getNewConnection internals

HTTP byte-cache layer of the remote pipeline in the `lichtblick-remote-caching` skill. Constant values (`CACHE_BLOCK_SIZE`, `CLOSE_ENOUGH_BYTES_TO_NOT_START_NEW_CONNECTION`, `LOGGING_INTERVAL_IN_BYTES`, `READ_AHEAD_BUFFER_SIZE`, default `cacheSizeInBytes`) are listed in the Key constants table of SKILL.md.

## CachedFilelike

**Source**: `packages/suite-base/src/util/CachedFilelike.ts`

### Purpose

Provides in-memory LRU caching for streaming file reads. Sits between `BrowserHttpReader` (network) and `RemoteFileReadable` (MCAP reader). Manages a single HTTP connection at a time and intelligently decides when to open new connections.

### Architecture

```typescript
class CachedFilelike {
  #fileReader: FileReader;           // BrowserHttpReader instance
  #cacheSizeInBytes: number;         // Max memory (default: Infinity, RemoteFileReadable sets 500MB)
  #virtualBuffer: VirtualLRUBuffer;  // Block-based LRU memory
  #currentConnection?: { stream, remainingRange };  // Single active HTTP stream
  #readRequests: { range, resolve, reject }[];      // Pending read queue
  #lastResolvedCallbackEnd?: number;                // Read-ahead hint
}
```

### Read Flow

1. `read(offset, length)` → queues a `readRequest` with range and promise
2. `#updateState()` fires:
   - Resolves any read requests whose data is already cached (`virtualBuffer.hasData()`, i.e. `VirtualLRUBuffer.hasData()`)
   - Calls `getNewConnection()` to decide if a new HTTP stream is needed
3. If new connection needed → `#setConnection(range)`:
   - Destroys previous stream
   - Opens `fileReader.fetch(start, length)` → streaming `FetchReader`
   - On each `data` chunk: copies into `VirtualLRUBuffer` (`VirtualLRUBuffer.copyFrom()`), updates `remainingRange.start`
   - After each chunk: calls `#updateState()` to resolve newly-satisfiable reads

### Error Handling

- **With `keepReconnectingCallback`** (browser mode): unlimited retries, callback (UI) notified of reconnection state
- **Without callback**: two errors within 100ms → fatal via `#closeWithError()` (destroys the active stream, rejects all pending `#readRequests`, cancels all `#activeUncachedReads`, resets `#virtualBuffer` to an empty `VirtualLRUBuffer`, and closes)
- **Single error / connection interrupted**: destroys stream, clears connection, calls `#updateState()` to retry, so it retries automatically
- `close()` also funnels through `#closeWithError()` so explicit close and fatal shutdown share the same cleanup path: both routes go through the shared `#closeWithError(error)` cleanup and destroy the active stream, reject pending `#readRequests`, cancel `#activeUncachedReads`, and reset `#virtualBuffer`

### VirtualLRUBuffer Initialization

```typescript
if (cacheSizeInBytes >= fileSize) {
  // Single block covering entire file (no eviction needed)
  new VirtualLRUBuffer({ size: fileSize });
} else {
  // Multiple 10MB blocks with LRU eviction
  new VirtualLRUBuffer({
    size: fileSize,
    blockSize: CACHE_BLOCK_SIZE,  // 10MB
    numberOfBlocks: Math.ceil(cacheSizeInBytes / CACHE_BLOCK_SIZE) + 2,
  });
}
```

## VirtualLRUBuffer

**Source**: `packages/suite-base/src/util/VirtualLRUBuffer.ts`

### Purpose

Represents an entire file in memory using fixed-size blocks, but only keeps `numberOfBlocks` blocks allocated at any time. Evicts least-recently-used blocks to stay within budget.

### Key Properties

- `byteLength`: total file size this buffer represents
- `#blockSize`: bytes per block (default ~1GiB, CachedFilelike uses 10MiB)
- `#numberOfBlocks`: max concurrent blocks (Infinity = no eviction)
- `#lastAccessedBlockIndices`: LRU order array (tail = most recent)
- `#rangesWithData`: simplified range array tracking which byte ranges have valid data

### Operations

| Method | Description |
|--------|-------------|
| `hasData(start, end)` | Returns true if entire range is cached (backed by `isRangeCoveredByRanges`) |
| `slice(start, end)` | Returns `Uint8Array` — efficient single-block slice or multi-block copy |
| `copyFrom(source, targetStart)` | Writes data, triggers block allocation/eviction |
| `getRangesWithData()` | Returns minimal list of cached ranges (for `getNewConnection`) |

### Eviction Algorithm

1. `copyFrom()` calls `#getBlock(index)` for each block the data spans
2. `#getBlock(index)`:
   - If block doesn't exist → allocate new `Uint8Array(blockSize)`
   - Move `index` to end of `#lastAccessedBlockIndices` (mark as most recently used)
   - If `#lastAccessedBlockIndices.length > #numberOfBlocks`:
     - `shift()` the least-recently-used index
     - `delete #blocks[deleteIndex]` (allows GC)
     - Remove evicted block's range from `#rangesWithData` via interval subtraction

### Performance Notes

- When all data fits in one block: `slice()` returns a view (no copy)
- Multi-block `slice()` requires copying into a new buffer
- `intervals-fn` library used for range algebra (`simplify`, `unify`, `substract`)

## getNewConnection Algorithm

**Source**: `packages/suite-base/src/util/getNewConnection.ts`

### Purpose

Determines whether CachedFilelike should open a new HTTP connection and what byte range to request. Called every time state changes (data received, read resolved, connection closed).

`READ_AHEAD_BUFFER_SIZE` (50 MiB) is how far ahead to proactively download.

### Decision Logic

#### Case 1: Active read request exists

```text
1. Compute notDownloadedRanges = missingRanges(readRequest, downloadedRanges)
2. Start new connection if:
   a. No current connection exists, OR
   b. Current connection doesn't overlap with needed ranges, OR
   c. Current connection is >5MB away from first needed byte
3. If cache ≥ fileSize: download from first gap to next downloaded range
4. If downloading to end of request: read-ahead up to 50MB from request start
5. Otherwise: download first missing range
```

#### Case 2: No read request, no connection (proactive read-ahead)

```text
1. If cache ≥ fileSize: try to download entire file (prefer after lastResolvedCallbackEnd)
2. If cache < fileSize: download 50MB starting from lastResolvedCallbackEnd
3. Only download ranges not already cached (via missingRanges)
```

#### Case 3: Active connection, no read request

- No action needed — let the current connection continue

### Key Insight

The algorithm prioritizes **sequential reads** — after resolving a read request, it proactively fills the 50MB following that request. This matches MCAP's sequential chunk access pattern during playback.
