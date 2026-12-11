# HydratedSourcePool internals

**Source**: `packages/suite-base/src/players/IterablePlayer/shared/HydratedSourcePool.ts` (types in `packages/suite-base/src/players/IterablePlayer/shared/types.ts`)

Bounded reader pool of the `lichtblick-remote-caching` skill. How indexed URL sources keep their transport and byte cache across eviction, and why unindexed sources bypass the pool, is described in SKILL.md (Pooled indexed sources vs eager unindexed sources).

## Purpose

Bounds resident heavyweight per-file reader objects (for example `McapIndexedReader` instances with chunk indexes, channel schemas, and deserializers: reader/deserializer state sized from chunk-index and channel counts) using a hybrid **count + byte** budget. This is a separate layer from `CachedFilelike`: it manages parsed reader objects, not raw downloaded file bytes and not decoded message payloads. It does **not** bound decoded message data or each source's byte cache; those still live in `BufferedIterableSource`, `CachedFilelike`, and downstream playback buffers.

## Construction in MultiIterableSource

```typescript
const pool = new HydratedSourcePool({
  maxCount: dataSource.maxHydratedSources ?? 4,
  maxBytes: dataSource.maxHydratedBytes ?? 512 * 1024 * 1024,
});
```

(`minResident` is not passed at the call site — it relies on `HydratedSourcePool`'s own internal default of `1`.)

- **Hybrid budget**: `maxCount` caps resident readers, `maxBytes` caps total estimated resident weight, and `minResident` keeps a small floor hot (clamped so it never exceeds the count cap).
- `MultiIterableSource` constructs one shared pool and passes it to **both** the local-files and remote-urls branches.

## Key Properties

- Constructor options are all optional: `HydratedSourcePoolOptions = { maxBytes?, maxCount?, minResident? }`
- `maxCount` is normalized to `Math.max(1, Math.floor(...))`, or `Infinity` when unset
- `maxBytes` defaults to `Infinity`
- `minResident` defaults to `1`, then clamps to `Math.min(maxCount, Math.max(1, Math.floor(...)))`
- Internal state is a `Map<object, Entry>` where:
  - `token` = caller-owned identity object for one source
  - `Entry = { hydrator, value: Promise<unknown>, pins: number, weight: number }`
- JavaScript `Map` preserves insertion order. Deleting and re-setting an entry on access refreshes recency, so iteration order is LRU order (first entry = least recently used).

## Architecture

```typescript
type SourceHydrator<T> = {
  open: () => Promise<T>;
  close: (value: T) => Promise<void>;
  weigh?: (value: T) => number;
};

type Entry = {
  hydrator: SourceHydrator<unknown>;
  value: Promise<unknown>;
  pins: number;
  weight: number;
};

class HydratedSourcePool {
  #entries: Map<object, Entry>;  // insertion order = LRU order
  #totalWeight: number;          // sum of resident entry weights
  #terminated: boolean;
}
```

## Operations

| Method | Description |
|--------|-------------|
| `acquire(token, hydrator)` | Returns a resident value, opening it on demand (or reusing a resident reader) and pinning it while in use: increments its pin count, refreshes LRU recency, and keeps it non-evictable until a matching `release(token)`. After `terminate()`, `acquire()` throws instead of rehydrating |
| `release(token)` | Decrements the pin count (never below 0) and opportunistically triggers eviction |
| `admit(token, hydrator, value)` | Seeds the pool with an already-open value without calling `open()`, usually from a source's own initialization path (`McapIterableSource.initialize()`; `prewarm()` uses `acquire()` + `release()` instead). If the token is already resident, or the pool is already terminated, the redundant value is closed instead of replacing the existing entry |
| `terminate()` | Marks the pool terminated first, which prevents future admission/hydration, then clears the pool and closes every resident value in parallel so late `acquire()` / `admit()` calls cannot repopulate it |

## `acquire()` / `release()` lifecycle

1. `acquire(token, hydrator)` checks `#terminated` first and immediately throws `"HydratedSourcePool has been terminated"` when shutdown has started.
2. If the token is already resident:
   - delete + re-set the `Map` entry to refresh LRU position
   - increment `pins`
   - await and return the cached `value` promise
   - if that promise rejects, roll back the pin increment and rethrow so a co-pending failed `open()` does not leak a phantom pin
3. If the token is not resident:
   - insert a new entry with `pins: 1`, `value: hydrator.open()`, `weight: 0`
   - await the value
   - compute `weight = Math.max(0, hydrator.weigh?.(value) ?? 1)`
   - add the weight to `#totalWeight`
   - run eviction and return the value
4. If a new entry's hydration rejects:
   - decrement `pins`
   - only delete the map entry when `this.#entries.get(token) === entry`
   - this identity guard prevents a late rejection from deleting a newer entry recreated for the same token by another caller
5. `release(token)` decrements `pins` when the entry still exists, then fires-and-forgets `#evictBeyondCapacity()` so newly unpinned entries can be reclaimed.

## `admit()` and `terminate()`

- `admit(token, hydrator, value)` lets callers seed the pool with an already-hydrated value, avoiding a redundant `open()` call.
- If the pool is already terminated, `admit()` immediately closes the supplied value instead of retaining it.
- If the token is already resident, the pool keeps the existing entry, refreshes its LRU position, and closes the redundant newly supplied value.
- Otherwise it inserts the value as an **unpinned** entry (`pins: 0`), computes weight, updates `#totalWeight`, and runs eviction. A newly admitted value may be evicted immediately if the pool is already over budget.
- `terminate()` sets `#terminated = true` **before** clearing the map so concurrent or later `acquire()` / `admit()` calls cannot repopulate the pool during shutdown.
- Shutdown snapshots the entries, clears the map, resets `#totalWeight` to 0, and closes every resolved value in parallel. Each close is individually guarded so one failing `close()` does not stop the rest.

## Eviction Algorithm

Entries live in a `Map<object, Entry>` whose insertion order is the LRU order; re-inserting on access moves an entry to the most-recent end. Eviction scans from oldest to newest and closes the first **unpinned** entries until the pool is back under budget.

`#isOverCapacity()` returns:

- `false` when `entries.size <= minResident`
- otherwise `true` when either:
  - `entries.size > maxCount`, or
  - `#totalWeight > maxBytes`

`#evictBeyondCapacity()` then:

1. Loops while `#isOverCapacity()` remains true
2. Scans current `Map` iteration order (LRU order)
3. Picks the **first** entry with `pins === 0`
4. Deletes it from the map **before** awaiting `close()` so concurrent eviction passes cannot target it twice
5. Subtracts its weight from `#totalWeight`
6. Awaits `hydrator.close(value)` and logs errors instead of throwing

If every remaining entry is pinned, eviction stops early. The pool may temporarily remain over `maxCount` and/or `maxBytes`; that is intentional (by design) because pinned entries are actively in use and cannot be evicted.

## Termination Semantics

- `#terminated` is a hard gate, not just a best-effort hint
- `acquire()` after termination throws immediately
- `admit()` after termination discards and closes the supplied value immediately
- Because the flag is set before the map is cleared, concurrent shutdown cannot race with a new resident entry being retained after `terminate()`

## readerWeight.ts / `estimateReaderWeightBytes`

**Source**: `packages/suite-base/src/players/IterablePlayer/Mcap/readerWeight.ts`

```typescript
export const READER_BASE_BYTES = 2 * 1024 * 1024; // fixed reader/deserializer overhead
const BYTES_PER_CHUNK_INDEX_BASE = 128; // fixed scalar fields of one ChunkIndex
const BYTES_PER_MESSAGE_INDEX_ENTRY = 64; // one messageIndexOffsets entry per (chunk, channel)
const BYTES_PER_CHANNEL = 16 * 1024; // parsed schema + per-channel deserializer

export function estimateReaderWeightBytes(reader: McapIndexedReader): number {
  let messageIndexEntries = 0;
  for (const chunkIndex of reader.chunkIndexes) {
    messageIndexEntries += chunkIndex.messageIndexOffsets.size;
  }
  return (
    READER_BASE_BYTES +
    reader.chunkIndexes.length * BYTES_PER_CHUNK_INDEX_BASE +
    messageIndexEntries * BYTES_PER_MESSAGE_INDEX_ENTRY +
    reader.channelsById.size * BYTES_PER_CHANNEL
  );
}
```

This is the `weigh()` heuristic for pooled MCAP readers (`weigh()` defaults to `1`; MCAP readers use this approximate byte estimate instead):

- `READER_BASE_BYTES` models fixed parser/deserializer overhead
- chunk-index count, message-index-entry count, and channel count scale the estimate with file complexity; `messageIndexEntries` sums `chunkIndex.messageIndexOffsets.size` across all chunk indexes
- there is no `cacheBytes` parameter (no `cacheBytes` term) — the weight reflects only reader/index/channel structure size, not each source's byte-cache allocation (for example its `CachedFilelike` budget)

Absolute values are approximate; the relative weighting is what matters. Heavier readers do not get special eviction priority directly — eviction still removes the next LRU unpinned entry — but heavier readers push the pool over `maxBytes` sooner, causing LRU eviction pressure earlier.
