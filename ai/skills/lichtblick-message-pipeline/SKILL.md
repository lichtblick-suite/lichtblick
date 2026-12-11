---
name: lichtblick-message-pipeline
description: "Use when working on the data bus between players and panels in the Lichtblick monorepo (packages/suite-base/src/components/MessagePipeline/): the zustand store and React context provider, MessagePipelineContext, the store actions, subscription merging and memoization in subscriptions.ts, per-subscriber message delivery, and how PanelExtensionAdapter builds RenderState from PlayerState."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
user-invocable: false
---

# Message pipeline

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

The MessagePipeline is the central data bus that connects Players to Panels.

## Architecture

```text
Player (emits PlayerState)
    │  playerListener callback
    ▼
MessagePipeline (zustand store + React context)
    │  selector-based notifications
    ▼
PanelExtensionAdapter (per-panel bridge)
    │
    ▼
Panel (receives RenderState)
```

## Core files

| File | Role |
|------|------|
| `packages/suite-base/src/components/MessagePipeline/index.tsx` | React context provider; creates the zustand store and connects to the Player |
| `packages/suite-base/src/components/MessagePipeline/store.ts` | `MessagePipelineInternalState` + dispatch actions |
| `packages/suite-base/src/components/MessagePipeline/types.ts` | `MessagePipelineContext` — the interface panels see |
| `packages/suite-base/src/components/MessagePipeline/subscriptions.ts` | Subscription merging + memoization |
| `packages/suite-base/src/components/MessagePipeline/selectors.ts` | Selector helpers for fine-grained subscriptions |
| `packages/suite-base/src/components/PanelExtensionAdapter/renderState.ts` | Incremental per-panel `RenderState` building (downstream of the pipeline) |

## Store update flow

1. **Player emits state** → the `playerListener` callback (built by `createPlayerListener()` in `index.tsx` and registered with `player.setListener()`) fires
2. **Store dispatch** → the `"update-player-state"` action merges the new `PlayerState` into internal state
3. **Selectors react** → zustand subscribers (panels) are notified via selector equality checks
4. **Render state built** → `PanelExtensionAdapter` incrementally builds `RenderState` per panel

### Internal store actions

- `"update-player-state"` — new `PlayerState` received from the player listener (carries a `renderDone` callback)
- `"update-subscriber"` — a panel's subscriptions changed (`setSubscriptions(id, payloads)`)
- `"set-publishers"` — a panel's publishers changed (`setPublishers(id, payloads)`)

Seeking and speed changes are not store actions: `seekPlayback(time)`, `setPlaybackSpeed(speed)`, `startPlayback`, `pausePlayback` and `playUntil` are the player's own methods, bound into the context only when the player reports the `playbackControl` (or, for speed, `setSpeed`) capability.

## Subscription system

Panels declare the topics they need:

```typescript
context.subscribe([{ topic: "/camera/image" }]);
```

The pipeline:

1. Collects subscriptions from all active panels
2. Merges overlapping subscriptions (deduplicates topics) with `mergeSubscriptions()`
3. Forwards the merged set to the Player via `player.setSubscriptions()`
4. The Player only iterates topics that are actually subscribed

### Subscription memoization

- `subscriptions.ts` provides `makeSubscriptionMemoizer()`, a deep-equal memoized identity function: identical payloads keep the same reference, so reference-equality checks downstream avoid recomputing work
- Subscription updates are batched with a 0 ms `_.debounce` before `player.setSubscriptions()`; the `IterablePlayer` then ignores the call when the effective topic set (and preload set) is unchanged

## MessagePipelineContext (what panels access)

- `playerState` — current player status (playing, paused, error)
- `playerState.activeData` — messages, `currentTime`, `startTime`, `endTime`, topics, datatypes
- `messageEventsBySubscriberId` — `Map<subscriberId, MessageEvent[]>` with the current frame's messages per subscriber. Messages are bucketed through `subscriberIdsByTopic`, and a newly subscribed panel first receives the last message per topic from `lastMessageEventByTopic`.
- `sortedTopics` — alphabetically sorted topic list
- `subscriptions` — currently active subscriptions
- `seekPlayback(time)` — seek to a specific time
- `setPlaybackSpeed(speed)` — change playback rate

## Performance notes

- Zustand selectors enable per-panel, fine-grained updates (no full re-renders)
- `messageEventsBySubscriberId` is a new `Map` for every player state but is only filled when `activeData.messages` changed by reference; each subscriber gets a fresh array because downstream code detects new messages by reference
- Subscription merging prevents redundant data iteration in the Player
- `renderState.ts` builds panel render state incrementally — only changed fields are recomputed

## Related skills

- `lichtblick-panel-extension-api` — the panel-side bridge and the `RenderState` contract
- `lichtblick-player-internals` — Player internals upstream of the pipeline
- `lichtblick-performance` — render-state reference stability or subscription performance
