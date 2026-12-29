---
name: "player-internals"
description: "Player layer internals: Player interface contract, IterablePlayer state machine (initialize/start-play/idle/play/seek-backfill/close), tick loop, backfill, buffering chain, IIterableSource contracts, subscriptions/preloading, and UserScriptPlayer. Use when changing playback, seeking, play/pause/speed, PlayerState emission, data source lifecycle or terminate races, or when editing packages/suite-base/src/players/** (IterablePlayer, UserScriptPlayer, types.ts, constants.ts)."
---

# Player Internals Skill

The Player layer implements the `Player` interface (`packages/suite-base/src/players/types.ts`) and
drives the MessagePipeline with time-ordered message events through a single listener callback.
FoxgloveWebSocketPlayer details live in [websocket-connection](../websocket-connection/SKILL.md).

## Player Interface Contract

```typescript
interface Player {
  setListener(listener: (playerState: PlayerState) => Promise<void>): void; // resolve when UI is done → backpressure
  close(): void;
  setSubscriptions(subscriptions: Immutable<SubscribePayload[]>): void;
  setPublishers(publishers: AdvertiseOptions[]): void;
  setParameter(key: string, value: ParameterValue): void;
  publish(request: PublishPayload): void;
  callService(service: string, request: unknown): Promise<unknown>;
  fetchAsset?(uri: string): Promise<Asset>;
  startPlayback?(): void;
  pausePlayback?(): void;
  seekPlayback?(time: Time): void;
  playUntil?(time: Time): void;
  setPlaybackSpeed?(speedFraction: number): void;
  setGlobalVariables(globalVariables: GlobalVariables): void;
  getMetadata?: () => ReadonlyArray<Readonly<Metadata>>;
  getBatchIterator: (
    topic: string,
    options?: { start?: Time; end?: Time; abort?: AbortSignal },
  ) => AsyncIterableIterator<Readonly<IteratorResult>> | undefined;
  getBackfillMessages?(args: GetBackfillMessagesArgs): Promise<MessageEvent[]>; // not for live sources
}
```

### Player Implementations

| Class | Purpose | Source |
|-------|---------|--------|
| `IterablePlayer` | File-based playback (MCAP, ROS bags, ULog, …) | `packages/suite-base/src/players/IterablePlayer/IterablePlayer.ts` |
| `FoxgloveWebSocketPlayer` | Live WebSocket connection | `packages/suite-base/src/players/FoxgloveWebSocketPlayer/index.ts` |
| `UserScriptPlayer` | Wraps another player, adds user-script output topics | `packages/suite-base/src/players/UserScriptPlayer/index.ts` |

Other players in `packages/suite-base/src/players/`: `RosbridgePlayer.ts`, `Ros1Player.ts`,
`VelodynePlayer.ts`, `TopicAliasingPlayer/`.

### Capabilities and Presence

- `PLAYER_CAPABILITIES` (`players/constants.ts`): `advertise`, `assets`, `callServices`, `setSpeed`,
  `playbackControl`, `getParameters`, `setParameters`.
- `PlayerPresence`: `NOT_PRESENT`, `INITIALIZING`, `RECONNECTING` (WebSocket), `BUFFERING`
  (waiting for data), `PRESENT`, `ERROR`.

### Subscription Model

```typescript
type SubscribePayload = {
  topic: string;
  fields?: string[];                                   // selective field subscription
  preloadType?: "full" | "partial";                    // "full" → BlockLoader preloading
  samplingRequest?: { mode: "latest-per-render-tick" }; // request only; may be stripped
};
type InternalSubscribePayload = SubscribePayload & { samplingAuthorized?: true };
```

- `preloadType: "full"` subscriptions become the BlockLoader topic set (`#preloadTopics`).
- `samplingRequest` reduces deserialization cost (only the latest message per topic per tick is
  decoded). The MessagePipeline strips it at merge time unless trusted code set
  `samplingAuthorized`. Sampling works only for serialized sources (via `DeserializingIterableSource`);
  deserialized sources deliver every message.
- `setSubscriptions()` diffs the new topic/preload maps against the old ones (`_.isEqual`) and
  returns early when unchanged. When paused it triggers `seek-backfill` at the current time; when
  playing, `#statePlay` notices the `#allTopics` identity change and goes to
  `reset-playback-iterator`.

---

## IterablePlayer State Machine

```
setListener() ──► initialize ──► start-play ──► idle ◄──► play
                                     │            │  ▲      │
                                     │            ▼  │      ▼
                                     └──────► seek-backfill ┘   (→ play if #isPlaying, else idle)

idle/play ──► reset-playback-iterator ──► play | idle
any ──► close   (close always wins)
```

`preinit` is the constructed state; `setListener()` requests `initialize`.

### Transition Rules

- `#setState(newState)` sets `#nextState`, aborts the running state's `AbortController`, and calls
  `#runState()`. Once `#nextState === "close"` nothing can override it.
- `#runState()` is guarded by `#runningState` so only one state runs at a time; it loops
  `while (#nextState)`. Entering any state other than `idle`/`play` discards `#playbackIterator`.
- Errors thrown in a state are caught in `#runState()`, recorded via `#setError()` (global-error
  alert, `presence: ERROR`) and emitted.

| State | Responsibility |
|-------|----------------|
| `#stateInitialize()` | `#bufferedSource.initialize()`, topics/datatypes/metadata/alerts, sets up range reading (`RawRangeStore` or `SharedRangeReader`, see [caching-internals](../caching-internals/SKILL.md)), creates the BlockLoader when `enablePreload`, then → `start-play` |
| `#stateStartPlay()` | If a `#seekTarget` was stored during init → `seek-backfill`. Otherwise reads up to `SEEK_ON_START_NS` (99 ms) from start to show a first frame (BUFFERING after 100 ms), then → `play` if `startPlayback()` was already called, else `idle` |
| `#stateIdle()` | Sets PRESENT, listens to `loadedRangesChange` on the buffer to update progress, waits for abort. Entering idle while `#isPlaying` means end of data (auto-pause) |
| `#statePlay()` | Loops `#tick()` while playing; stops at `end` (→ idle); on `#allTopics` identity change → `reset-playback-iterator`; enforces ≥16 ms per loop iteration |
| `#stateSeekBackfill()` | Clamps `#seekTarget`, calls `getBackfillMessages()` (optionally expanded by the `expandBackfill` hook, e.g. `videoSeekBackfill.ts` for video GOPs), emits with `lastSeekTime`, resets the iterator, then → `play`/`idle`. Emits an empty BUFFERING frame if backfill takes >100 ms |
| `#stateResetPlaybackIterator()` | Recreates the playback iterator from `currentTime`, then → `play`/`idle` |
| `#stateClose()` | Stops range readers and BlockLoader, terminates the buffer, returns the iterator, calls `source.terminate?.()`, resolves `isClosed` |

`seekPlayback()` during `preinit`/`initialize` only stores `#seekTarget`; it is applied in
`start-play`. Seeks to the current time or the current seek target are ignored.

## Tick Loop (`#tick()`)

1. `durationMillis` = wall-clock delta since last tick (20 ms on the first tick).
2. `rangeMillis = min(durationMillis * speed, 300)`, then smoothed:
   `rangeMillis = lastRangeMillis * 0.9 + rangeMillis * 0.1`.
3. `end = currentTime + rangeMillis`, clamped to `[start, untilTime ?? end]`; with sampling enabled,
   `setSamplingWindowEnd(end)` is called on the `DeserializingIterableSource`.
4. Fast path: if `#lastStamp >= end`, emit with no messages and advance `currentTime`.
5. Fast path: if the carried-over `#lastMessageEvent` is after `end`, emit nothing new; otherwise
   it is added to this tick's batch.
6. Read `#playbackIterator` until a `stamp >= end` or a message with `receiveTime > end` (saved as
   `#lastMessageEvent` for the next tick). Alerts go to the alert manager.
7. A 500 ms timeout sets `BUFFERING` while the read is slow.
8. `await #queueEmitState.currentPromise` before assigning `#messages` (prevents dropped messages),
   set `currentTime = end`, queue the emit; pause when `untilTime` is reached.

`pausePlayback()` and `seekPlayback()` reset `#lastTickMillis`/`#lastRangeMillis` so the next tick
doesn't read a huge range.

## State Emission

- `#queueEmitState = debouncePromise(#emitStateImpl)` — concurrent requests coalesce; at most one
  emit runs and one more is queued. The listener's returned promise provides backpressure.
- Emits `PlayerState` with `activeData` (messages, currentTime, start/end, topics, datatypes,
  `lastSeekTime`, …) and `progress` (`fullyLoadedFractionRanges`, `messageCache`, `memoryInfo`).
- After each emit `#messages` is reset to a stable `EMPTY_ARRAY` so memoized consumers don't see a
  new reference.
- `lastSeekTime` is bumped only by a completed seek so panels clear stale data; the 100 ms
  "seek ack" emit deliberately does not bump it.
- With an error, emits `presence: ERROR` and `activeData: undefined`.

## Buffering Chain

There is no concrete `DataSource` type. Sources implement `ISerializedIterableSource` (raw bytes,
`sourceType: "serialized"`) or `IDeserializedIterableSource` (decoded `MessageEvent`s). The
constructor builds the playback chain:

```
Serialized source                                  Deserialized source
    │                                                  │
    ▼                                                  ▼
BufferedIterableSource (readAheadDuration,         BufferedIterableSource (defaults)
  maxCacheSizeBytes = 300 MB)                          │
  └─ internally wraps CachingIterableSource            ▼
    │                                              DeserializedSourceWrapper
    ▼                                                  │
DeserializingIterableSource (decode + sampling)        │
    │                                                  │
    └──────────────────► IterablePlayer ◄──────────────┘
```

- `readAheadDuration` defaults to 10 s in `IterablePlayer`; local MCAP/ROS 1/ROS 2 bag factories
  pass 120 s, `RemoteDataSourceFactory` passes 10 s.
- `CachingIterableSource` defaults to 600 MB when no size is passed (deserialized sources).
- `getBatchIterator()`, `getBackfillMessages()` (public) and the BlockLoader do **not** use this
  chain; see [caching-internals](../caching-internals/SKILL.md).
- Worker sources: `WorkerIterableSource` / `WorkerSerializedIterableSource` run a source in a Web
  Worker via Comlink (see [web-workers](../web-workers/SKILL.md)).
- Multi-file/URL sources (`shared/MultiIterableSource.ts`, `shared/HydratedSourcePool.ts`) are
  covered in [remote-caching](../remote-caching/SKILL.md).

### Source Contracts (`IterablePlayer/IIterableSource.ts`)

| Member | Notes |
|--------|-------|
| `initialize()` | Returns `Initialization` (start/end, topics, datatypes, alerts, …) |
| `messageIterator(args)` | Forward iterator over `IteratorResult`s |
| `getBackfillMessages(args)` | Latest message per topic at or before `time` |
| `getMessageCursor?` | Optional batch cursor (used by BlockLoader / worker sources) |
| `getStart?` / `getEnd?` | Optional time bounds (multi-source filtering) |
| `terminate?()` | Cleanup on close |
| `prewarm?()` | Warm a pooled/multi-file source before it is active; failures are non-fatal |

```typescript
type IteratorResult =
  | { type: "message-event"; msgEvent: MessageEvent }
  | { type: "alert"; connectionId: number; alert: PlayerAlert }
  | { type: "stamp"; stamp: Time }; // time marker without messages
```

## Backfill Strategy

When seeking to time T:
1. For each subscribed topic, find the **last** message at or before T.
2. `McapIndexedIterableSource` uses a reverse `readMessages` per topic.
3. These messages become the latched state — panels see them immediately.
4. Critical for "latest value" panels (3D transforms, images).

## Preloading

- **BlockLoader** (`IterablePlayer/BlockLoader.ts`, deprecated path): created in `#stateInitialize()`
  when `enablePreload` (default `true`); topics via `#blockLoader.setTopics(preloadTopics)`; progress
  surfaces as `progress.messageCache`. Budget: `DEFAULT_CACHE_SIZE_BYTES` (1e9), `MAX_BLOCKS` (100),
  `MIN_MEM_CACHE_BLOCK_SIZE_NS` (0.1 s). Prefer `subscribeMessageRange` for new panel work.
- **`useSubscribeMessageRange`** (`components/PanelExtensionAdapter/useSubscribeMessageRange.ts`):
  calls `getBatchIterator(topic, { start, end })` from the MessagePipeline context, wraps it in
  `createMessageRangeIterator` (converters, alerts, 16 ms batches) and passes it to
  `onNewRangeIterator`; returns `cancel`. Stable callback (converters read from a ref); returns a
  no-op cancel when no iterator is available. Used by Plot (`new PlotCoordinator(renderer,
  datasetsBuilder, subscribeMessageRange)`), StateTransitions (`useDecodedMessageRange`) and exposed
  to extensions as `context.unstable_subscribeMessageRange`. Details in
  [caching-internals](../caching-internals/SKILL.md).

---

## UserScriptPlayer

Backing player for the User Scripts panel (`packages/suite-base/src/panels/UserScriptEditor/`); the
panel edits scripts, `UserScriptPlayer` compiles and runs them. See also
[panel-user-scripts](../panel-user-scripts/SKILL.md).

- **Decorator**: wraps any `Player`, intercepts `setListener`, processes upstream messages through
  registered scripts and emits enriched state with output topics/datatypes added.
- **Workers**: `transformerWorker/` (SharedWorker; compiles TypeScript, extracts `inputTopics`,
  `outputTopic`, `outputDatatype`) and `runtimeWorker/` (SharedWorker; executes scripts). Each is
  created with `name: uuidv4()` so instances are not shared across tabs. Idle runtime workers are
  pooled in `#unusedRuntimeWorkers`.
- **Lifecycle**: `setUserScripts()` → `#resetWorkersUnlocked()` → `#createScriptRegistration()`;
  `processMessage` sends each input message to the runtime worker over RPC.
- `#getMessages()` runs matching registrations in parallel, only for outputs present in
  `#scriptSubscriptions`.
- `#protectedState` is a `MutexLocked`; `#emitLock` (`Mutex`) serializes emits;
  `#outputTopicRegistrations` is a shadow copy for synchronous `getBatchIterator`.
- **Batch iterators**: `getBatchIterator(topic)` streams script output topics; `#batchIteratorCache`
  shares results across consumers (`{ results, done, consumers, pruneOffset }`) and prunes consumed
  entries. Script changes call `#invalidateBatchIteratorCache()` and re-process with an empty
  upstream message array so upstream messages are not delivered twice.
- **Errors**: per-script alerts in `#alertStore` keyed `script-id-${scriptId}`; diagnostics via
  `#setUserScriptDiagnostics`; runtime errors are caught per message and never crash the player.

---

## Key Files

| File | Role |
|------|------|
| `packages/suite-base/src/players/types.ts` | `Player`, `PlayerState`, `SubscribePayload`, `PlayerPresence` |
| `packages/suite-base/src/players/constants.ts` | `PLAYER_CAPABILITIES` |
| `packages/suite-base/src/players/IterablePlayer/IterablePlayer.ts` | State machine, tick loop |
| `packages/suite-base/src/players/IterablePlayer/IIterableSource.ts` | Source interfaces, `IteratorResult` |
| `packages/suite-base/src/players/IterablePlayer/BufferedIterableSource.ts` | Read-ahead buffer |
| `packages/suite-base/src/players/IterablePlayer/CachingIterableSource.ts` | Block cache under the buffer |
| `packages/suite-base/src/players/IterablePlayer/DeserializingIterableSource.ts` | Lazy decode + sampling |
| `packages/suite-base/src/players/IterablePlayer/BlockLoader.ts` | Preloading for `preloadType: "full"` |
| `packages/suite-base/src/players/IterablePlayer/WorkerIterableSource.ts` | Worker-based source (Comlink) |
| `packages/suite-base/src/players/IterablePlayer/WorkerSerializedIterableSource.ts` | Serialized worker source |
| `packages/suite-base/src/players/IterablePlayer/shared/MultiIterableSource.ts` | Multi-file orchestration |
| `packages/suite-base/src/players/UserScriptPlayer/index.ts` | Script player wrapper |

## Common Pitfalls

- Not awaiting `#queueEmitState.currentPromise` before replacing `#messages` (dropped messages).
- Missing `#nextState` checks inside read loops (stale state keeps running).
- Changing subscriptions without changing `#allTopics` identity (play loop misses new topics).
- Seeking before initialization completes — must be stored in `#seekTarget`.
- Not clamping times to `[start, end]` (source errors).
- `initialize()`/`terminate()` races on shared fields: `terminate()` must capture fields into
  locals before any `await`, clear instance fields synchronously, and dispose in `finally` (see
  `WorkerSerializedIterableSource.terminate()`); apply the same pattern to sibling lifecycles such
  as `WorkerIterableSource`.
- UserScriptPlayer: re-emitting upstream messages when scripts change (use an empty array).

## Performance Critical Paths

1. **300 ms range cap + smoothing** keeps catch-up ticks bounded after slow frames.
2. **≥16 ms per play loop** prevents UI starvation.
3. **Batching**: messages are emitted once per tick, not individually.
4. **Worker sources** keep parsing off the main thread.
5. **Indexed MCAP** makes seeks cheap via chunk indexes; backfill reads in reverse per topic.

## Related Skills

- [mcap-format](../mcap-format/SKILL.md) — chunk structure, indexed reading
- [web-workers](../web-workers/SKILL.md) — Comlink patterns used by worker sources
- [caching-internals](../caching-internals/SKILL.md) — caches, BlockLoader, range reads
- [remote-caching](../remote-caching/SKILL.md) — HTTP layer, multi-file sources
- [performance](../performance/SKILL.md) — tick-loop cost, memory profiling
