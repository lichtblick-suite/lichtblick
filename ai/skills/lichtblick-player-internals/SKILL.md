---
name: lichtblick-player-internals
description: "Use when changing or debugging playback in the Lichtblick monorepo (packages/suite-base/src/players/): the IterablePlayer state machine, tick loop, seek backfill and state emission, the source layering (CachingIterableSource, BufferedIterableSource, DeserializingIterableSource, WorkerIterableSource), the Player interface, SubscribePayload and PlayerPresence, BlockLoader vs subscribeMessageRange preloading, and UserScriptPlayer."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
user-invocable: false
---

# Player internals

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

The Player layer is the core abstraction that manages data playback and live streaming. Every player implements the `Player` interface (`packages/suite-base/src/players/types.ts`) and drives the MessagePipeline with time-ordered message events via a single listener callback pattern.

## Architecture overview

### Player interface contract

```typescript
interface Player {
  setListener(listener: (playerState: PlayerState) => Promise<void>): void;
  close(): void;
  setSubscriptions(subscriptions: Immutable<SubscribePayload[]>): void;
  setPublishers(publishers: AdvertiseOptions[]): void;
  setParameter(key: string, value: ParameterValue): void;
  publish(request: PublishPayload): void;
  callService(service: string, request: unknown): Promise<unknown>;
  startPlayback?(): void;
  pausePlayback?(): void;
  seekPlayback?(time: Time): void;
  playUntil?(time: Time): void;
  setPlaybackSpeed?(speedFraction: number): void;
  getBatchIterator(topic: string, options?: { start?: Time; end?: Time }): AsyncIterableIterator<IteratorResult> | undefined;
}
```

### Player implementations

| Class | Purpose | Source |
|-------|---------|--------|
| `IterablePlayer` | File-based playback (MCAP, ROS bags, Ulog) | `packages/suite-base/src/players/IterablePlayer/IterablePlayer.ts` |
| `FoxgloveWebSocketPlayer` | Live WebSocket connection | `packages/suite-base/src/players/FoxgloveWebSocketPlayer/index.ts` |
| `UserScriptPlayer` | Wraps another player, adds user-defined script outputs | `packages/suite-base/src/players/UserScriptPlayer/index.ts` |

### Player capabilities

Defined as `PLAYER_CAPABILITIES` in `packages/suite-base/src/players/constants.ts`:

- `advertise` — publishing messages (live connections)
- `assets` — fetching assets
- `callServices` — RPC service calls
- `setSpeed` — non-real-time speed control
- `playbackControl` — play, pause, seek
- `getParameters` / `setParameters` — remote parameter access

### PlayerPresence states

`NOT_PRESENT` → `INITIALIZING` → `PRESENT` (normal), `BUFFERING` (waiting for data), `RECONNECTING` (WebSocket), `ERROR`

### Subscription model

```typescript
type SubscribePayload = {
  topic: string;
  fields?: string[];                          // Selective field subscription
  preloadType?: "full" | "partial";           // "full" → BlockLoader preloading
  samplingRequest?: { mode: "latest-per-render-tick" };  // Only for serialized sources
};
```

- `preloadType: "full"` routes the topic to the BlockLoader for background preloading. Plot and StateTransitions no longer rely on it: they preload through `subscribeMessageRange` (see [Preloading](#preloading)).
- `samplingRequest` reduces deserialization cost — only the latest message per topic per tick is decoded
- `InternalSubscribePayload` adds the `samplingAuthorized` flag (set by trusted pipeline code only)

Subscription management:

- Subscriptions are set by panels via `MessagePipeline.setSubscriptions()`
- The player diffs new vs old subscriptions to avoid unnecessary re-iteration
- Topic preloading is separate from active subscriptions (handled by the BlockLoader)
- `reset-playback-iterator` state: when subscriptions change mid-play, the iterator must restart from the current time; while paused, a subscription change triggers a `seek-backfill` at the current time instead

## Iterator and buffering layers

There is no concrete `DataSource` type in this layering. Sources implement one of two interfaces: `ISerializedIterableSource` (yields raw bytes) or `IDeserializedIterableSource` (yields decoded `MessageEvent`s). The `IterablePlayer` constructor builds the playback chain around the source it receives. Deserialization sits **above** the buffer and cache: for serialized sources the cache holds raw bytes and messages are decoded only when the player consumes them.

```text
Concrete source (e.g. McapIndexedIterableSource, RemoteFileReadable-backed, BagIterableSource, …)
    │  implements ISerializedIterableSource  OR  IDeserializedIterableSource
    ▼
CachingIterableSource (block cache, evicts behind the read head;
    │  600MB default budget, 300MB for serialized sources, 50MB per block)
    │  created inside BufferedIterableSource, never wired up separately
    ▼
BufferedIterableSource (producer-consumer read-ahead into a VecQueue, default { sec: 10 })
    │
    ▼
DeserializingIterableSource (ONLY for serialized sources — applies parseChannel-based decode, lazy
    │  deserialization, sampling support)
    │  packages/suite-base/src/players/IterablePlayer/DeserializingIterableSource.ts
    │  Deserialized sources get DeserializedSourceWrapper instead (pass-through adapter)
    ▼
IterablePlayer (#bufferedSource; the tick loop consumes messages from the playback iterator)
```

> ⚠️ `DeserializingIterableSource` is **optional** — it is only inserted when the underlying source
> is serialized (`ISerializedIterableSource`). Sources that already return `IDeserializedIterableSource`
> bypass it.

- `BufferedIterableSource`: the producer reads ahead into a `VecQueue`; the consumer (playback iterator) reads from that cache
- `readAheadDuration`: default 10s (`{ sec: 10, nsec: 0 }`), configurable through the `IterablePlayer` option for serialized sources (the local MCAP, ROS 1 and ROS 2 bag data source factories pass 120 seconds)
- `maxCacheSizeBytes`: 300MB for serialized sources — the `IterablePlayer` passes it to `BufferedIterableSource`, which forwards it to its internal `CachingIterableSource`; deserialized sources keep the `CachingIterableSource` default of 600MB
- `CachingIterableSource`: underlying caching layer for block-level access
- `DeserializingIterableSource`: handles per-message deserialization, supports `setSamplingWindowEnd()` for latest-per-render-tick mode
- Side paths bypass the buffer and cache: `getBatchIterator()` (and `subscribeMessageRange`) and the BlockLoader read from the original source — directly for deserialized sources, through a separate `DeserializingIterableSource` for serialized ones — so range reads never disturb the playback read head

Memory budgets, eviction and read-ahead internals are in the `lichtblick-caching-internals` skill.

### Source types

| Interface | Description |
|-----------|-------------|
| `IIterableSource` | Base: `initialize()`, `messageIterator()`, `getBackfillMessages()` |
| `ISerializedIterableSource` | Returns raw bytes; requires `DeserializingIterableSource` wrapper |
| `IDeserializedIterableSource` | Returns already-deserialized `MessageEvent` objects |
| `WorkerIterableSource` | Runs an `IIterableSource` in a Web Worker via Comlink |
| `WorkerSerializedIterableSource` | Serialized variant for Worker-based sources |

`IIterableSource` also exposes optional lifecycle hooks: `terminate?()` for cleanup on close, and
`prewarm?(): Promise<void>` to warm a source before it becomes active (used by pooled/multi-file sources; failures are non-fatal). See the `lichtblick-remote-caching` skill for `HydratedSourcePool`.

### IteratorResult types

```typescript
type IteratorResult =
  | { type: "message-event"; msgEvent: MessageEvent }
  | { type: "alert"; connectionId: number; alert: PlayerAlert }
  | { type: "stamp"; stamp: Time };  // Time marker without messages
```

## IterablePlayer state machine

```text
preinit ──► initialize ──► start-play ──► idle
                                           │  ▲
                                           ▼  │
                                          play
                                           │
                                           ▼
                                    seek-backfill ──► idle / play

idle ──► seek-backfill (seek or subscription change while paused)
idle/play ──► reset-playback-iterator ──► idle/play (re-enters)
any ──► close
```

### State transitions

- `preinit → initialize`: triggered by `setListener()`, i.e. when the MessagePipeline registers its listener (the source is supplied via the constructor)
- `initialize → start-play`: source `initialize()` resolved, topics/schemas available
- `start-play → idle`: the first `SEEK_ON_START_NS` (99 ms) of data has been read and the first state emitted; goes to `play` instead when `startPlayback()` was already called, and to `seek-backfill` when a seek target is pending
- `idle → play`: user presses play (`startPlayback()` or `playUntil()`); `setPlaybackSpeed()` only changes the speed
- `play → idle`: reached end of data, user pauses, or the `playUntil()` time is reached
- `play → seek-backfill`: user seeks during playback
- `idle → seek-backfill`: user seeks while paused
- `seek-backfill → idle`: backfill messages found, state emitted, playback iterator reset (`play` when playing)

### State transition rules

- Only one state runs at a time (`#runningState` mutex)
- `#setState(newState)` sets `#nextState` and aborts the current state via `AbortController`
- Closing always wins: once `#nextState === "close"`, nothing can override it
- State loop: `#runState()` runs `while(#nextState)`, dispatching to the appropriate handler

### State handlers

| State | Responsibility |
|-------|---------------|
| `#stateInitialize()` | Calls `#bufferedSource.initialize()`, sets up topics/datatypes/metadata, creates BlockLoader *(deprecated — see `subscribeMessageRange`)*, starts block loading process, then → `start-play` |
| `#stateStartPlay()` | Reads initial chunk (up to `SEEK_ON_START_NS`) to populate the first frame, then → `idle` (or `play`) |
| `#stateIdle()` | Waits for abort signal; listens to `loadedRangesChange` events to update progress |
| `#statePlay()` | Runs tick loop via `#tick()`, detects subscription changes → `reset-playback-iterator` |
| `#stateSeekBackfill()` | Calls `getBackfillMessages()` for latest per-topic messages at target time, then resets iterator |
| `#stateResetPlaybackIterator()` | Closes current iterator, creates new one from `currentTime + 1ns`, then → `play` or `idle` |
| `#stateClose()` | Stops BlockLoader, terminates buffer, closes iterator, resolves `isClosed` promise |

## Tick loop

`#statePlay()` repeatedly calls `#tick()`:

```typescript
// Simplified from IterablePlayer.#statePlay()
async #statePlay() {
  const allTopics = this.#allTopics; // identity tracked to detect subscription changes
  while (this.#isPlaying && !this.#hasError && !this.#nextState) {
    if (compare(this.#currentTime, this.#end) >= 0) {
      this.#setState("idle"); // reached the end of the data
      return;
    }
    const start = Date.now();
    await this.#tick(); // reads one tick worth of messages and queues one emit
    if (this.#allTopics !== allTopics) {
      this.#setState("reset-playback-iterator");
      return;
    }
    const time = Date.now() - start;
    if (time < 16) {
      await delay(16 - time); // keep yielding to the UI for about one frame
    }
    // otherwise continue with the next tick
  }
}
```

`#tick()`:

1. Compute `rangeMillis` from wallclock delta × speed, capped at 300ms (a cap on data time read per tick, not a wall-clock budget)
2. Apply exponential smoothing: `rangeMillis = lastRange * 0.9 + newRange * 0.1`
3. Calculate `end = currentTime + fromMillis(rangeMillis)`, clamped to data bounds and `untilTime`
4. Fast-path: if `#lastStamp >= end`, skip reading — just advance `currentTime`
5. Fast-path: if `#lastMessageEvent.receiveTime > end`, skip reading — advance `currentTime` and emit without new messages (the held message belongs to a later tick)
6. Otherwise read from `#playbackIterator` until `stamp >= end` or `msgEvent.receiveTime > end`; a message that has passed `end` is kept in `#lastMessageEvent` for the next tick
7. Set BUFFERING presence if read takes >500ms (via timeout)
8. After reading: `await #queueEmitState.currentPromise` to avoid dropping messages
9. Min 16ms delay per loop iteration to prevent UI starvation (in `#statePlay()`)

## Backfill strategy

When seeking to time T:

1. For each subscribed topic, find the **last** message at or before T
2. Uses reverse iteration in indexed sources (MCAP) for efficiency
3. These messages become the "latched" state — panels see them immediately
4. Critical for panels that display "latest value" (e.g., 3D transforms, image)

## Emitting player state

- `#queueEmitState` is `#emitStateImpl()` wrapped in `debouncePromise` (from `@lichtblick/den/async`) to prevent concurrent emissions: when no emit is running it calls `#emitStateImpl()` immediately, and calls made while an emit is in flight collapse into one trailing emit (states and block-loading progress both emit)
- `#queueEmitState.currentPromise` is the in-flight emit; the tick loop awaits it before setting new messages
- Emits `PlayerState` with `activeData` containing messages, currentTime, topics, etc., plus `progress` (caching status)
- Every queued emit calls the listener — there is no changed-state check; downstream memoization relies on stable references instead
- After emission, `#messages` is reset to `EMPTY_ARRAY` (stable reference for memoization)
- `lastSeekTime` is bumped on seek to signal panels to clear stale data

## Preloading

### subscribeMessageRange (preferred preloading pattern)

The `useSubscribeMessageRange` hook (`packages/suite-base/src/components/PanelExtensionAdapter/useSubscribeMessageRange.ts`) is the modern replacement for BlockLoader-based preloading. It is used directly by built-in panels (Plot, StateTransitions) and is also exposed to extension panels via `context.unstable_subscribeMessageRange`.

```typescript
const subscribeMessageRange = useSubscribeMessageRange();

const cancel = subscribeMessageRange({
  topic: "/my/topic",
  convertTo: "my/OutputSchema",     // optional: run through a message converter
  onNewRangeIterator: async (iterable) => {
    for await (const batch of iterable) {
      for (const msgEvent of batch) {
        // process historical + live messages in order
      }
    }
  },
});

// Call cancel() to unsubscribe
```

**How it works:**

1. Calls `getBatchIterator(topic)` from the MessagePipeline context — returns an `AsyncIterableIterator` over the full time range
2. Wraps the raw iterator in `createMessageRangeIterator` which applies installed message converters and alert emission, and yields batches (`MessageEvent[]`)
3. Calls `onNewRangeIterator(iterable)` so the panel can consume the stream
4. Returns a `cancel` function — the panel must call it on cleanup to stop iteration

**Key properties:**

- Stable callback reference — safe to use in `useEffect` dependencies
- Returns `() => {}` immediately (no-op cancel) if `getBatchIterator` returns `undefined` for the topic
- Message converters are read from a ref — updating converters does not invalidate the callback
- Used by Plot panel: `new PlotCoordinator(renderer, datasetsBuilder, subscribeMessageRange)`
- Used by StateTransitions panel: `useDecodedMessageRange` wraps it

Batching, cancellation and panel usage patterns are detailed in the `lichtblick-caching-internals` skill.

### BlockLoader *(deprecated)*

- Loaded in `#stateInitialize()` when `enablePreload` is true
- Topics set via `#blockLoader.setTopics(preloadTopics)` — only `preloadType: "full"` subscriptions
- Runs continuously in `#startBlockLoading()`, reports progress via callback
- `DEFAULT_CACHE_SIZE_BYTES`, `MAX_BLOCKS`, `MIN_MEM_CACHE_BLOCK_SIZE_NS` control memory budget
- Emits `messageCache` in `PlayerState.progress`; it is read by `useBlocksSubscriptions` and the `allFrames` render-state field (`useMessageReducer` only forwards `preloadType`), and no built-in panel consumes it any more
- Being replaced by the `subscribeMessageRange` pattern — prefer that for new panel work

## FoxgloveWebSocketPlayer

`FoxgloveWebSocketPlayer` (`packages/suite-base/src/players/FoxgloveWebSocketPlayer/index.ts`) is the live-data player. It connects through `FoxgloveClient` with a `WorkerSocketAdapter` (WebSocket I/O in a Worker) when `Worker` is available, deserializes messages on the main thread, emits through a `debouncePromise`-wrapped `#emitState`, always reports `isPlaying: true` and `speed: 1`, and on disconnect switches to `RECONNECTING` and retries after 3s. Connection lifecycle, protocol operations, encoding support, emission and `WorkerSocketAdapter` details are in the `lichtblick-websocket-connection` skill.

## UserScriptPlayer

> `UserScriptPlayer` is the backing player for the **User Scripts panel** (`packages/suite-base/src/panels/UserScriptEditor/`). The panel provides the UI for writing, editing, and debugging scripts; `UserScriptPlayer` is what actually compiles and executes them at runtime.

### Architecture

- **Decorator pattern**: wraps any `Player` implementation, intercepts `setListener`
- Listens to inner player state, processes messages through registered scripts, emits enriched state
- Adds virtual topics (output topics) to the topic list and datatypes

### Worker infrastructure

- **TransformWorker** (SharedWorker): compiles TypeScript → JavaScript, extracts metadata
- **RuntimeWorker** (SharedWorker): executes transpiled scripts in sandbox
- Both use `name: uuidv4()` to prevent cross-tab sharing (intentional isolation)
- Unused RuntimeWorkers are pooled in `#unusedRuntimeWorkers` for reuse

### Script lifecycle

1. `setUserScripts()` → `#resetWorkersUnlocked()` → `#createScriptRegistration()`
2. Transform worker compiles source, extracts `inputTopics`, `outputTopic`, `outputDatatype`
3. `ScriptRegistration.processMessage()` sends messages to runtime worker via RPC
4. Output messages are merged into the final `PlayerState.activeData.messages`

### Key behaviors

- `#getMessages()`: for each input message, runs all matching script registrations in parallel
- Script subscriptions tracked separately (`#scriptSubscriptions`) — only processes if output is subscribed
- On script change: invalidates batch iterator cache, re-processes with empty upstream messages (avoids duplicate delivery)
- `#protectedState` guarded by `MutexLocked` for thread-safe access to registrations
- `#emitLock` (Mutex) prevents concurrent state emissions

### Batch iterator support

- `getBatchIterator(topic)`: provides streaming access to script output topics
- `#batchIteratorCache`: shared across multiple panel consumers (e.g., multiple Plot panels for same virtual topic)
- Cache entries: `{ results[], done, consumers, pruneOffset }` — prunes consumed results
- `#outputTopicRegistrations`: shadow copy for synchronous access (no mutex needed)

### Error handling

- Per-script alerts via `#alertStore` (keyed by `script-id-${scriptId}`)
- Diagnostics reported via `#setUserScriptDiagnostics` (shown in UserScripts panel)
- Runtime errors caught per-message, do not crash the player

## Performance critical paths

1. **Tick range cap**: at most 300ms of data is read per tick, so slow rendering cannot snowball into ever larger reads during catch-up; the 16ms minimum loop delay keeps the UI responsive
2. **Message accumulation**: messages are batched per tick, not emitted individually
3. **Iterator yielding**: `await` in the loop allows microtask scheduling
4. **Worker sources**: file reading and decompression happen off the main thread in `WorkerSerializedIterableSource` / `WorkerIterableSource` workers (a `WorkerIterableSource` also decodes there); serialized messages are decoded on the main thread by `DeserializingIterableSource`, lazily and only for consumed messages
5. **Seek optimization**: indexed MCAP enables O(log n) seek via chunk indexes

## Key files

- `packages/suite-base/src/players/IterablePlayer/IterablePlayer.ts` — main state machine
- `packages/suite-base/src/players/IterablePlayer/IIterableSource.ts` — source interface + IteratorResult types
- `packages/suite-base/src/players/IterablePlayer/BufferedIterableSource.ts` — read-ahead buffer
- `packages/suite-base/src/players/IterablePlayer/CachingIterableSource.ts` — block-level cache
- `packages/suite-base/src/players/IterablePlayer/DeserializingIterableSource.ts` — lazy deserialization + sampling
- `packages/suite-base/src/players/IterablePlayer/DeserializedSourceWrapper.ts` — pass-through wrapper for deserialized sources
- `packages/suite-base/src/players/IterablePlayer/BlockLoader.ts` — preloading for full subscriptions
- `packages/suite-base/src/players/IterablePlayer/WorkerIterableSource.ts` — Worker-based source (Comlink)
- `packages/suite-base/src/players/IterablePlayer/shared/MultiIterableSource.ts` — multi-file/multi-URL orchestration; deep dive in the `lichtblick-remote-caching` skill
- `packages/suite-base/src/players/IterablePlayer/shared/HydratedSourcePool.ts` — bounded LRU pool for resident heavyweight per-file readers; deep dive in the `lichtblick-remote-caching` skill
- `packages/suite-base/src/players/FoxgloveWebSocketPlayer/index.ts` — WebSocket player (see `lichtblick-websocket-connection`)
- `packages/suite-base/src/players/UserScriptPlayer/index.ts` — script player wrapper
- `packages/suite-base/src/players/types.ts` — Player, PlayerState, SubscribePayload, Topic
- `packages/suite-base/src/players/constants.ts` — PLAYER_CAPABILITIES

## Common pitfalls

- Forgetting to await `#queueEmitState.currentPromise` before setting new messages (causes dropped messages)
- Not handling `#nextState` checks inside loops (causes stale state processing)
- Modifying `#allTopics` identity without triggering `reset-playback-iterator` (misses new topics)
- Calling `seekPlayback` before initialization completes (must store in `#seekTarget` for later)
- Not clamping times to `[start, end]` range (causes source errors)
- When `initialize()` and `terminate()` can race on shared mutable fields, `terminate()` must capture fields into locals before any `await`, clear instance fields synchronously, and run dispose/cleanup in a `finally` block so rejections do not skip cleanup or touch newer state; this pattern is established in `WorkerSerializedIterableSource.terminate()`, and similar sibling lifecycles (for example `WorkerIterableSource`) have not yet been audited
- UserScriptPlayer: emitting upstream messages twice when scripts change (use empty messages array)

## Related skills

- `lichtblick-websocket-connection` — FoxgloveWebSocketPlayer, `WorkerSocketAdapter` and the Foxglove WebSocket protocol
- `lichtblick-caching-internals` — block caching, memory budgets, `BufferedIterableSource` read-ahead, BlockLoader and `unstable_subscribeMessageRange` internals
- `lichtblick-deserialization` — `parseChannel()` and the `DeserializingIterableSource` decode path
- `lichtblick-message-pipeline` — the consumer of `PlayerState` and the subscription merging upstream of `setSubscriptions()`
- `lichtblick-mcap-format` — MCAP format, chunk structure, or indexed reading
- `lichtblick-web-workers` — Worker/Comlink patterns used by iterators
- `lichtblick-remote-caching` — `MultiIterableSource`, `HydratedSourcePool` and remote file sources
- `lichtblick-performance` — playback throughput, tick-loop cost, or memory-budget profiling
- `lichtblick-panel-user-scripts` — the User Scripts panel backed by `UserScriptPlayer`
