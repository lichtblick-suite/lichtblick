---
name: lichtblick-websocket-connection
description: "Use when working on live data streaming in the Lichtblick monorepo (packages/suite-base/src/players/FoxgloveWebSocketPlayer/): FoxgloveWebSocketPlayer connection lifecycle, timeouts and reconnects, the Foxglove WebSocket protocol (serverInfo, advertise, subscribe, messageData, time, parameters, services), supported encodings, debounced state emission and the frame size cap, and the WorkerSocketAdapter worker that offloads WebSocket I/O."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
user-invocable: false
---

# WebSocket connection

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

Live WebSocket connections are the real-time data path from a robot/simulation/bridge to visualization: live data streaming, connection lifecycle and real-time message handling.

## Architecture

```text
Foxglove WebSocket Server (robot/bridge)
    │  WebSocket protocol
    ▼
WorkerSocketAdapter (Worker thread)
    │  postMessage (raw, not Comlink)
    ▼
FoxgloveWebSocketPlayer (main thread)
    │
    ▼
MessagePipeline → Panels
```

## Foxglove WebSocket protocol

### Handshake and message flow

1. Server sends `serverInfo` (capabilities, session ID)
2. Server sends `advertise` with available channels (topic + schema)
3. Client sends `subscribe` with channel IDs (a topic can only be subscribed once its channel is advertised)
4. Server streams `messageData` binary frames
5. Client can `publish` messages back to the server

### Operations and how the player handles them

| Operation | Meaning → FoxgloveWebSocketPlayer handling |
|-----------|--------------------------------------------|
| `serverInfo` | Server capabilities, session ID → see step 6 of the player's [connection lifecycle](#connection-lifecycle) |
| `advertise` / `unadvertise` | Channel availability (topics can appear/disappear) → channel registration, topic/schema/encoding parsing |
| `subscribe` / `unsubscribe` | Client topic selection → subscription resolution when the matching channel is advertised |
| `messageData` | Binary message payload with channel ID + timestamp → the client's `message` event: deserialization, pushes to `#parsedMessages` queue |
| `time` | Server clock synchronization → clock time updates (when `ServerCapability.time` is present) |
| `parameterValues` | Server parameters → remote parameter sync (polled every `GET_ALL_PARAMS_PERIOD_MS`) |
| `connectionGraph` | Published/subscribed topic graph |
| `service` | Service call request/response |

## FoxgloveWebSocketPlayer

### Connection lifecycle

1. Constructor calls `#open()` immediately
2. `#open()` creates `FoxgloveClient` with `WorkerSocketAdapter` (Worker available) or plain `WebSocket`
3. Connection timeout: 10s, after which the client is closed
4. On `open`: resets session state, clears alerts, re-subscribes unresolved topics
5. On `close`: sets presence to `RECONNECTING`, schedules `#open` after 3s delay — a fixed delay after every `close`, no exponential backoff
6. On `serverInfo`: configures capabilities, profile (ROS distro detection), parameters polling

Connection management:

- Handles `advertise`/`unadvertise` dynamically (topics can appear/disappear)
- Subscription changes are sent immediately to the server (no debounce)

### Encoding support

| Message Encoding | Schema Encoding |
|-----------------|-----------------|
| `json` | `jsonschema` |
| `protobuf` | `protobuf` (base64) |
| `flatbuffer` | `flatbuffer` (base64) |
| `ros1` | `ros1msg` |
| `cdr` | `ros2msg` / `ros2idl` / `omgidl` |

Channels are turned into deserializers with `parseChannel()` (see the `lichtblick-deserialization` skill).

### Message processing

- Messages arrive as binary frames via WebSocket
- **Deserialized on the main thread** in the `message` handler. File sources differ: `WorkerIterableSource` sources decode inside their Worker, while `WorkerSerializedIterableSource` sources (MCAP, ROS bags) are decoded on the main thread by `DeserializingIterableSource`.
- Accumulated in the `#parsedMessages` queue
- Every message queues a state emit through `#emitState()`; there is no `requestAnimationFrame` flush (see [State emission](#state-emission))

### State emission

- `#emitState` is `debouncePromise`-wrapped (same pattern as `IterablePlayer`): when no emit is in flight it runs immediately, and messages received while an emit is in flight are coalesced into one trailing state update
- Prevents UI thrashing during high-frequency bursts; the update rate is bounded by how fast the MessagePipeline listener resolves, not by animation frames
- Always reports `isPlaying: true`, `speed: 1` (live data)
- `#parsedMessages` queue is flushed on each emit, byte counter reset
- `startTime` and `endTime` expand as new messages arrive
- Frame size cap: if emits fall behind (timers are throttled in an inactive browser tab), `#parsedMessages` keeps growing; above `CURRENT_FRAME_MAXIMUM_SIZE_BYTES` (400MB) the oldest messages are dropped down to 80% of the limit and a `webSocketPlayer:parsedMessageCacheFull` alert is raised

## WorkerSocketAdapter

- Offloads WebSocket I/O to a dedicated Worker (`worker.ts`) to avoid main-thread blocking, e.g. during the TLS handshake; protocol frames are still parsed by `FoxgloveClient` on the main thread
- Falls back to direct `WebSocket` when `Worker` is unavailable
- Implements `IWebSocket` from `@foxglove/ws-protocol`, so `FoxgloveClient` uses it in place of a `WebSocket`
- Communicates with the main thread via raw `postMessage` (**not** Comlink), using the `ToWorkerMessage` / `FromWorkerMessage` types from `types.ts`
- Binary frames are **transferred** (zero-copy) using `Transferable` `ArrayBuffer`s
- Source: `packages/suite-base/src/players/FoxgloveWebSocketPlayer/WorkerSocketAdapter.ts`

## Performance notes

1. **Main-thread deserialization** — current limitation; high message rates can drop frames
2. **Emit coalescing** — `debouncePromise` batches every message that arrives while the previous state update is still being processed
3. **Binary transfer** — `ArrayBuffer` transferred from the Worker (zero-copy)
4. **Subscription filtering** — only subscribed topics are sent from the server → reduces bandwidth
5. **Backpressure** — the Worker forwards each frame immediately, so when the main thread can't keep up, messages accumulate in `#parsedMessages` on the main thread until the next emit, bounded by `CURRENT_FRAME_MAXIMUM_SIZE_BYTES`

## Key files

| File | Role |
|------|------|
| `packages/suite-base/src/players/FoxgloveWebSocketPlayer/index.ts` | Player implementation for WebSocket connections |
| `packages/suite-base/src/players/FoxgloveWebSocketPlayer/WorkerSocketAdapter.ts` | Offloads WebSocket I/O to a Worker |
| `packages/suite-base/src/players/FoxgloveWebSocketPlayer/worker.ts` | Worker-side WebSocket handling |
| `packages/suite-base/src/players/FoxgloveWebSocketPlayer/constants.ts` | `GET_ALL_PARAMS_PERIOD_MS`, `CURRENT_FRAME_MAXIMUM_SIZE_BYTES` |
| `packages/suite-base/src/players/FoxgloveWebSocketPlayer/types.ts` | Worker message types |

## Related skills

- `lichtblick-web-workers` — Worker/Comlink patterns for WebSocket processing
- `lichtblick-deserialization` — deserialization of incoming frames
- `lichtblick-player-internals` — the `Player` interface, `PlayerPresence` and the sibling `IterablePlayer` patterns
- `lichtblick-message-pipeline` — the downstream pipeline that consumes the emitted `PlayerState`
- `lichtblick-performance` — live-message throughput or emission-batching performance
