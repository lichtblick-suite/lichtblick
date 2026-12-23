---
name: "message-pipeline"
description: "MessagePipeline internals: the Player-to-panel data bus — zustand store per player, MessagePipelineProvider and player listener backpressure (renderDone, messageRate, pauseFrame), per-subscriber message bucketing, subscription merging (fields, preloadType, sampling authorization), last-message replay, and useMessagePipeline hooks. Use when debugging dropped/duplicate frames, subscription or setSubscriptions behavior, playback controls exposure, or when editing packages/suite-base/src/components/MessagePipeline/**."
---

# Message Pipeline Skill

The MessagePipeline is the central data bus connecting Players to Panels.

## Data Flow

```
Player (emits PlayerState via listener)
    │  createPlayerListener → dispatch("update-player-state")
    ▼
MessagePipeline (zustand store, one per player, exposed through React context)
    │  useMessagePipeline(selector) / useMessagePipelineGetter / useMessagePipelineSubscribe
    ▼
PanelExtensionAdapter (per-panel bridge, subscriber id = panelId)
    │
    ▼
Panel (receives RenderState)
```

## Core Files

| File | Role |
|------|------|
| `packages/suite-base/src/components/MessagePipeline/index.tsx` | `MessagePipelineProvider`, hooks, `createPlayerListener` |
| `packages/suite-base/src/components/MessagePipeline/store.ts` | `createMessagePipelineStore`, `MessagePipelineInternalState`, reducer |
| `packages/suite-base/src/components/MessagePipeline/types.ts` | `MessagePipelineContext` — what consumers see |
| `packages/suite-base/src/components/MessagePipeline/subscriptions.ts` | `mergeSubscriptions`, `makeSubscriptionMemoizer` |
| `packages/suite-base/src/components/MessagePipeline/selectors.ts` | `getTopicToSchemaNameMap` (WeakMap-cached by `sortedTopics`) |
| `packages/suite-base/src/components/MessagePipeline/pauseFrameForPromise.ts` | Waits for `pauseFrame` promises (5 s `MAX_PROMISE_TIMEOUT_TIME_MS`) |
| `packages/suite-base/src/components/MessagePipeline/MessageOrderTracker.ts` | Alerts on out-of-order / drifting messages (>1 s) unless `lastSeekTime` changed |
| `packages/suite-base/src/components/MessagePipeline/pipelineTelemetry.ts` | `pipeline.*` telemetry metrics |
| `packages/suite-base/src/components/MessagePipeline/MockMessagePipelineProvider.tsx` | Test/story provider |
| `packages/suite-base/src/players/samplingGuard.ts` | Strips unauthorized sampling requests |

## MessagePipelineProvider (`index.tsx`)

- **New store per player** (`useMemo([player])`): publishers/subscribers from the previous player
  are discarded; `<Workspace>` re-mounts panels on player change. A `playerId` change within the
  listener calls `store.reset()` and clears alerts.
- **Subscriptions → player**: an effect forwards `public.subscriptions` through a lodash
  `_.debounce` (0 ms) to `player.setSubscriptions()`, batching subscribe calls from many panels into
  one update. Players diff internally (e.g. IterablePlayer `_.isEqual`).
- **Global variables**: forwarded to `player.setGlobalVariables()` via a `CurrentLayoutContext`
  layout-state listener (no React re-render).
- On unmount/player change: `cleanupListener()`, `player.close()`, reset to `defaultPlayerState()`.

### Player listener and backpressure (`createPlayerListener`)

1. Throws `"New playerState was emitted before last playerState was rendered."` if the player
   emits before the previous promise resolved — players must await the listener.
2. `MessageOrderTracker` alerts are prepended to `playerState.alerts`.
3. Dispatches `update-player-state` with a `renderDone` callback; the provider calls it from a
   `useLayoutEffect` after React commits.
4. `renderDone` waits the remainder of the frame budget
   (`msPerFrame = 1000 / (AppSetting.MESSAGE_RATE ?? 60)`), then awaits any `pauseFrame` promises
   registered by panels (timeout 5 s), then resolves the listener promise.
5. Extracted to a module-level function to avoid V8 closure-context leaks that retained previous
   players' state (see the comment in `index.tsx`).

## Store (`store.ts`)

### Internal state (selected)
- `player`, `lastCapabilities`
- `subscriptionsById: Map<id, SubscribePayload[]>`, `subscriberIdsByTopic: Map<topic, id[]>`
  (array, not Set — faster on the hot path)
- `lastMessageEventByTopic` — last message per topic for replay to new subscribers
- `publishersById`, `allPublishers`
- `renderDone`, `subscriptionMemoizer`, `public: MessagePipelineContext`

### Actions

| Action | Effect |
|--------|--------|
| `update-player-state` | Buckets `activeData.messages` per subscriber into **new arrays** in `messageEventsBySubscriberId` (only when the messages reference changed), updates `lastMessageEventByTopic`; recomputes `sortedTopics`/`sortedServices`/`datatypes` only when their references change; rebinds playback functions when capabilities change |
| `update-subscriber` | Sets/removes a subscriber's payloads, rebuilds `subscriberIdsByTopic`, drops `lastMessageEventByTopic` entries for topics nobody subscribes to anymore, replays the last message of newly added topics to that subscriber only, recomputes `subscriptions = mergeSubscriptions(...)` |
| `set-publishers` | Updates `publishersById`/`allPublishers`; `setPublishers()` then calls `player.setPublishers(allPublishers)` |

Playback controls are exposed only with matching capabilities: `startPlayback`, `playUntil`,
`pausePlayback`, `seekPlayback` need `playbackControl`; `setPlaybackSpeed` needs `setSpeed`.

## Subscription System

Panels subscribe through `PanelExtensionAdapter`, which calls
`setSubscriptions(panelId, payloads)` (and `[]` on unsubscribe/unmount).

`mergeSubscriptions()` (`subscriptions.ts`):
1. A `preloadType: "full"` payload also implies a `"partial"` one for the same topic.
2. Full and partial payloads are merged separately, grouped by topic.
3. `fields`: if any payload wants all fields, the merge wants all; otherwise the union of trimmed,
   non-empty fields. Groups whose payloads all have empty `fields` are dropped.
4. `samplingRequest` survives only when both payloads request the same mode; `samplingAuthorized`
   is OR'ed. `applySamplingGuardToSubscription` then strips sampling unless authorized.

`makeSubscriptionMemoizer()` is a `moize` deep-equal identity function kept on the state
(`subscriptionMemoizer`) for stabilizing payload references; it is recreated on `reset()`.

## MessagePipelineContext (`types.ts`)

| Field | Notes |
|-------|-------|
| `playerState` | Full `PlayerState` (presence, progress, capabilities, `activeData`, alerts, …) |
| `sortedTopics`, `sortedServices`, `datatypes` | Derived from `activeData`, reference-stable when unchanged |
| `subscriptions` | Merged payloads sent to the player |
| `messageEventsBySubscriberId` | `Map<subscriberId, MessageEvent[]>` for the current frame |
| `setSubscriptions(id, payloads)`, `setPublishers(id, payloads)` | Per-subscriber registration |
| `setParameter`, `publish`, `callService`, `fetchAsset`, `getMetadata` | Forwarded to the player (`fetchAsset` handles `package://` fallbacks) |
| `startPlayback?`, `pausePlayback?`, `playUntil?`, `setPlaybackSpeed?`, `seekPlayback?` | Capability-gated |
| `pauseFrame(name)` | Delay the next frame until the returned resume function is called |
| `getBatchIterator(topic, { start, end, abort })` | Forwarded to the player (range reads) |
| `getMessageAtTime(topic, time)` | Uses `player.getBackfillMessages`; `undefined` for live sources |

## Performance Notes

- Selector-based `useMessagePipeline` gives per-consumer fine-grained updates; use
  `useMessagePipelineGetter` inside callbacks to avoid dependency churn.
- Messages are bucketed only when the player emits a new `messages` array; each subscriber gets a
  fresh array so reference checks detect new data.
- 0 ms debounce batches subscription changes before the player re-reads data.
- `messageRate` (app setting) caps the pipeline frame rate below 60 FPS.
- Long `pauseFrame` holds stall playback (up to 5 s before timing out).

## Related Skills

- [panel-extension-api](../panel-extension-api/SKILL.md) — panel bridge and `RenderState`
- [player-internals](../player-internals/SKILL.md) — upstream Player contract and emission
- [caching-internals](../caching-internals/SKILL.md) — `getBatchIterator` / range subscriptions
- [performance](../performance/SKILL.md) — render-state reference stability, subscription cost
