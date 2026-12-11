# HTTP transport and readable adapters

Network-facing layers of the remote pipeline in the `lichtblick-remote-caching` skill, from `BrowserHttpReader` up to the `IReadable` adapter that `McapIndexedReader` reads from. The `CachedFilelike` cache that sits between them is described in `cachedfilelike-internals.md`.

## BrowserHttpReader

**Source**: `packages/suite-base/src/util/BrowserHttpReader.ts`

### `open()` — File Discovery

1. Makes a full GET request with `cache: "no-store"` (forces fresh response)
2. **Immediately aborts** the request (only needs headers)
3. Validates `Accept-Ranges: bytes` header (required for random access)
4. Extracts `Content-Length` for file size
5. Returns `{ size, identifier }` where identifier is `ETag` or `Last-Modified`

**Why GET instead of HEAD?**

- S3 presigned URLs often only permit GET
- Avoids CORS issues with `Content-Range` exposure

### `fetch(offset, length)` — Range Request

```typescript
const headers = new Headers({ range: `bytes=${offset}-${offset + length - 1}` });
const reader = new FetchReader(url, { headers });
reader.read();
return reader;  // FileStream interface
```

### CORS Requirements (browser)

- `Access-Control-Allow-Origin` must be set
- `Access-Control-Expose-Headers` must include `Accept-Ranges`
- Server must support `Range` request header

## FetchReader

**Source**: `packages/suite-base/src/util/FetchReader.ts`

### Purpose

Wraps the Fetch/Streams API into an EventEmitter pattern (`data`, `error`, `end`) compatible with `CachedFilelike`'s `FileStream` interface.

### Architecture

```typescript
class FetchReader extends EventEmitter<{ data, error, end }> {
  #response: Promise<Response>;    // Queued through globalRequestQueue
  #reader?: ReadableStreamDefaultReader<Uint8Array>;
  #controller: AbortController;    // For cancellation
}
```

### Read Loop

```text
read() → getReader() → reader.read() → emit("data", chunk) → read() [recursive]
                                      → if done: emit("end")
                                      → on error: emit("error") unless aborted
```

### Cancellation

- `destroy()` sets `#aborted = true` and calls `#controller.abort()`
- If stream read rejects due to abort → emits `"end"` (graceful)
- CachedFilelike calls `destroy()` when switching connections

## RequestQueue

**Source**: `packages/suite-base/src/util/RequestQueue.ts`

### Purpose

Global concurrency limiter for HTTP fetch requests. Prevents overwhelming the browser's connection pool or the server.

### Configuration

```typescript
const GLOBAL_REQUEST_QUEUE_MAX_CONCURRENT = 10;  // from constants.ts
export const globalRequestQueue = new RequestQueue(GLOBAL_REQUEST_QUEUE_MAX_CONCURRENT);
```

### Mechanism

- `run(fn)`: if `activeCount < maxConcurrent`, executes immediately
- Otherwise: queues a resolver; when a slot frees, the next queued function is unblocked
- FIFO ordering for fairness

### Impact on Remote Playback

- Each `FetchReader` construction goes through this queue
- Multi-file sources (N files) won't exceed 10 simultaneous HTTP requests even during parallel initialization
- Prevents browser from queueing requests at the TCP level (which has less visibility)

## RemoteFileReadable

**Source**: `packages/suite-base/src/players/IterablePlayer/Mcap/RemoteFileReadable.ts`

### Purpose

Thin adapter bridging `CachedFilelike` (byte-offset Filelike API) to `McapTypes.IReadable` (bigint offset/size API).

```typescript
const DEFAULT_CACHE_SIZE_BYTES = 1024 * 1024 * 500; // 500MiB

class RemoteFileReadable {
  #remoteReader: CachedFilelike;         // Cache size configurable, defaults to 500MiB
  #batchingReadable: BatchingReadable;   // Coalesces reads before CachedFilelike

  constructor(url: string, options?: { cacheSizeInBytes?: number; readAheadEnabled?: boolean }) {
    const fileReader = new BrowserHttpReader(url);
    this.#remoteReader = new CachedFilelike({
      fileReader,
      cacheSizeInBytes: options?.cacheSizeInBytes ?? DEFAULT_CACHE_SIZE_BYTES,
      readAheadEnabled: options?.readAheadEnabled,
    });
    const inner = {
      size: async () => BigInt(this.#remoteReader.size()),
      read: async (offset, size) => this.#remoteReader.read(Number(offset), Number(size)),
    };
    this.#batchingReadable = new BatchingReadable(inner);
  }

  async size(): Promise<bigint> { return BigInt(this.#remoteReader.size()); }
  async read(offset: bigint, size: bigint): Promise<Uint8Array> {
    return await this.#batchingReadable.read(offset, size);  // → coalesced → CachedFilelike
  }
}
```

## BatchingReadable

**Source**: `packages/suite-base/src/players/IterablePlayer/Mcap/BatchingReadable.ts`

### Purpose

Coalescing layer between `McapIndexedReader` and `CachedFilelike`. Accumulates `read()` calls that arrive within the same microtask tick, sorts them by offset, and merges those whose gap is `< 64 KiB` (up to a `4 MiB` merged span) into a single underlying read — cutting HTTP Range requests for MCAP files with many small chunks.

### Notes

- Single-member groups are forwarded zero-copy; multi-member groups are sliced (copied) per request so a small result does not pin the full merged buffer in memory.
- Only coalesces reads that are concurrently pending in the same tick. `McapIndexedReader` issues reads strictly sequentially (each awaited before the next), so real coalescing depends on concurrent access — validate request-count reduction empirically for a given workload.
