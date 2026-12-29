---
name: "websocket-connection"
description: "Live WebSocket data path: FoxgloveWebSocketPlayer connection lifecycle and reconnect, Foxglove WebSocket protocol (serverInfo, advertise, subscribe, message, time, parameters, services, connection graph, assets), channel encoding/schema parsing, debounced state emission and frame-size cap, and the WorkerSocketAdapter worker. Use when debugging live robot/bridge connections, foxglove_bridge streaming, publishing or service calls, or when editing packages/suite-base/src/players/FoxgloveWebSocketPlayer/** or dataSources/FoxgloveWebSocketDataSourceFactory.ts."
---

# WebSocket Connection Skill

The real-time data path from a robot/simulation/bridge to visualization.

## Architecture

```text
Foxglove WebSocket Server (robot/bridge)
    │  WebSocket (subprotocols: FoxgloveClient.SUPPORTED_SUBPROTOCOL, "foxglove.sdk.v1")
    ▼
worker.ts (Worker: owns the WebSocket, binaryType "arraybuffer")
    │  raw postMessage (not Comlink), ArrayBuffers transferred
    ▼
WorkerSocketAdapter (IWebSocket on the main thread)
    │
    ▼
FoxgloveClient (@foxglove/ws-protocol) → FoxgloveWebSocketPlayer (main thread, decodes)
    │
    ▼
MessagePipeline → Panels
```

## Core Files

| File | Role |
|------|------|
| `packages/suite-base/src/players/FoxgloveWebSocketPlayer/index.ts` | `Player` implementation |
| `packages/suite-base/src/players/FoxgloveWebSocketPlayer/WorkerSocketAdapter.ts` | `IWebSocket` proxy to the worker |
| `packages/suite-base/src/players/FoxgloveWebSocketPlayer/worker.ts` | Worker-side `WebSocket` |
| `packages/suite-base/src/players/FoxgloveWebSocketPlayer/types.ts` | `ToWorkerMessage` / `FromWorkerMessage` |
| `packages/suite-base/src/players/FoxgloveWebSocketPlayer/constants.ts` | Timing and size constants |
| `packages/suite-base/src/players/FoxgloveWebSocketPlayer/JsonMessageWriter.ts` | JSON encoding for client publish |
| `packages/suite-base/src/dataSources/FoxgloveWebSocketDataSourceFactory.ts` | Creates the player |

## Foxglove WebSocket Protocol

### Handshake
1. Server sends `serverInfo` (capabilities, `sessionId`, `supportedEncodings`, `metadata`).
2. Server sends `advertise` with channels (topic, encoding, schemaName, schema).
3. Client sends `subscribe` for the channels matching requested topics.
4. Server streams `message` binary frames (subscription ID + timestamp + payload).
5. Client may `advertise` client channels and `publish`, call services, fetch assets.

### Operations handled by the player

| Event | Handling |
|-------|----------|
| `serverInfo` | Capabilities → player capabilities; new `sessionId` resets session state; `ROS_DISTRO` metadata selects `ros1`/`ros2` profile and adds common ROS datatypes |
| `advertise` / `unadvertise` | Parse channels (below), resolve pending subscriptions; topics can appear/disappear |
| `message` | Deserialize via the channel's `parseChannel` result and push to `#parsedMessages` |
| `time` | With `ServerCapability.time`: drives `clockTime`; time going backwards clears queued messages |
| `parameterValues` | Parameter sync; polled every `GET_ALL_PARAMS_PERIOD_MS` (15 s) unless `parametersSubscribe` |
| `advertiseServices` / `unadvertiseServices` / `serviceCallResponse` | Service calls (`callServices` capability) |
| `connectionGraphUpdate` | Published/subscribed topic graph |
| `fetchAssetResponse` | `fetchAsset()` (`assets` capability) |
| `status` | Server status → alerts |

### Encoding Support (`advertise`)

| Message encoding | Schema encoding |
|------------------|-----------------|
| `json` | `jsonschema` (or none) |
| `protobuf` | `protobuf` (schema base64-decoded) |
| `flatbuffer` | `flatbuffer` (schema base64-decoded) |
| `ros1` | `ros1msg` |
| `cdr` | `ros2msg` (default) / `ros2idl` / `omgidl` |

Other combinations raise an alert. Client publish supports `json` and ROS encodings
(`SUPPORTED_PUBLICATION_ENCODINGS`), falling back to `json`.

## FoxgloveWebSocketPlayer

### Connection Lifecycle
1. The constructor calls `#open()` immediately.
2. `#open()` builds a `FoxgloveClient` over `WorkerSocketAdapter` when `Worker` exists, else a
   plain `WebSocket`. A 10 s connection-attempt timeout closes hanging attempts.
3. `open`: presence `PRESENT`, session state/alerts/channels/services cleared, previously resolved
   subscriptions moved back to `#unresolvedSubscriptions` for re-subscribe.
4. `close` (also fired on failed opens): presence `RECONNECTING`, parameter polling stopped,
   "Connection failed" alert, `#open` retried after a fixed **3 s** delay. Start/end times and
   datatypes are kept across disconnects.

### Subscriptions
- `setSubscriptions()` applies immediately (no debounce): unsubscribes removed topics, records them
  in `#recentlyCanceledSubscriptions` for `SUBSCRIPTION_WARNING_SUPPRESSION_MS` (2 s) to suppress
  "unknown subscription" warnings, and subscribes to newly advertised matches. Without a client,
  topics are remembered as unresolved.
- `getBatchIterator()` returns `undefined` — `unstable_subscribeMessageRange` is unavailable for
  live sources.

### Message Processing
- **Deserialized on the main thread** (file players decode in a Worker).
- `sizeInBytes = max(byteLength, per-topic estimate)`; topic stats and the high-frequency alert
  (`players/utils/isTopicHighFrequency.ts`) are updated per message.
- `CURRENT_FRAME_MAXIMUM_SIZE_BYTES` (400 MB): when queued messages exceed it (typically while the
  tab is inactive and timers are throttled), the oldest are dropped down to 80% and an alert shown.
- Receive time: server `clockTime` when the server publishes time; otherwise wall clock while
  connected (time stops while disconnected).

### State Emission
- `#emitState` is `debouncePromise`-wrapped (same pattern as IterablePlayer): emits coalesce while
  the MessagePipeline listener promise is pending, which batches high-frequency bursts.
- Each emit flushes `#parsedMessages`, resets the byte counter, expands `startTime`/`endTime` to the
  current time, and always reports `isPlaying: true`, `speed: 1`.

## WorkerSocketAdapter

- Spawns `worker.ts`, sends `{ type: "open", data: { wsUrl, protocols } }`, maps worker messages
  (`open`/`close`/`error`/`message`) to `onopen`/`onclose`/`onerror`/`onmessage`.
- Binary frames are **transferred** (zero-copy) from the worker; strings are copied.
- On `close` the worker is terminated; `send()` after close throws.
- The worker catches `Mixed Content` errors (`ws://` from `https://`), reported as
  "Insecure WebSocket connection".

## Performance Notes

1. **Main-thread deserialization** — high message rates can drop frames.
2. **Debounced emission** — one state update per completed render cycle.
3. **Zero-copy transfer** of `ArrayBuffer` frames from the worker.
4. **Subscription filtering** — only subscribed channels are streamed.
5. **No worker-side backpressure** — the worker forwards everything; the main-thread queue is
   bounded only by the 400 MB frame cap.

## Related Skills

- [web-workers](../web-workers/SKILL.md) — worker patterns
- [deserialization](../deserialization/SKILL.md) — `parseChannel` and decoders
- [player-internals](../player-internals/SKILL.md) — `Player` contract, PlayerState
- [message-pipeline](../message-pipeline/SKILL.md) — downstream consumer
- [performance](../performance/SKILL.md) — live throughput and emission batching
