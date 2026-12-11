---
name: lichtblick-deserialization
description: "Use when debugging message decoding, schema resolution or decoding performance in the Lichtblick monorepo (packages/mcap-support/src/, DeserializingIterableSource.ts): parseChannel dispatch for ros1msg, ros2msg, ros2idl, omgidl, jsonschema, protobuf and flatbuffer schemas, the per-encoding schema parsers, WASM decompression handlers (zstd, lz4, bz2), sampling, and on which thread messages are decoded."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
user-invocable: false
---

# Deserialization

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

The deserialization layer converts raw binary message data into structured JavaScript objects once message bytes are available from a source: schema parsing, message decoding for protobuf/flatbuffer/ROS/JSON, and the related data format issues.

## Flow

```text
Raw bytes (from source)
    │
    ▼
DeserializingIterableSource (applies parseChannel-based decode)
    │
    ▼
Decoded message objects (ready for panels)
```

## Schema encodings

`parseChannel()` dispatches on the channel's message encoding and then checks the schema encoding:

| Message encoding | Schema encoding | Schema format | Deserializer |
|------------------|-----------------|---------------|--------------|
| `ros1` | `ros1msg` | ROS 1 message definition text | `@lichtblick/rosmsg-serialization` `MessageReader` |
| `cdr` | `ros2msg` | ROS 2 message definition text | `@lichtblick/rosmsg2-serialization` `MessageReader` |
| `cdr` | `ros2idl` | IDL text in the ROS 2 dialect (`parseRos2idl` from `@lichtblick/ros2idl-parser`) | `@lichtblick/rosmsg2-serialization` `MessageReader` |
| `cdr` | `omgidl` | OMG IDL text (`parseIDL` from `@lichtblick/omgidl-parser`) | `@lichtblick/omgidl-serialization` `MessageReader` |
| `json` | `jsonschema` (or no schema) | JSON Schema object | `JSON.parse` + `postprocessValue` (base64 decode; only when a schema is present) |
| `protobuf` | `protobuf` | `FileDescriptorSet` binary | `protobufjs` `Root.fromDescriptor` |
| `flatbuffer` | `flatbuffer` | Binary reflection schema | `flatbuffers_reflection` `Parser` |

## Core entry point: `parseChannel()`

`packages/mcap-support/src/parseChannel.ts`:

```typescript
function parseChannel(channel: Channel, options?: { allowEmptySchema: boolean }): ParsedChannel {
  // Returns { deserialize: (data: ArrayBufferView) => unknown, datatypes: Map }
  // Dispatches on channel.messageEncoding (json, flatbuffer, protobuf, ros1, cdr),
  // then checks channel.schema.encoding
}
```

This is the single function that resolves any channel's schema into a deserializer. Besides `DeserializingIterableSource`, `FoxgloveWebSocketPlayer` uses it to decode live channels (see the `lichtblick-websocket-connection` skill).

### Per-encoding parsers

- `packages/mcap-support/src/parseProtobufSchema.ts` — Protobuf handling
- `packages/mcap-support/src/parseFlatbufferSchema.ts` — Flatbuffer handling
- `packages/mcap-support/src/parseJsonSchema.ts` — JSON Schema handling

## DeserializingIterableSource

`packages/suite-base/src/players/IterablePlayer/DeserializingIterableSource.ts`:

- Wraps a serialized source (`ISerializedIterableSource`)
- Applies `parseChannel()` to each channel's schema at initialization
- Deserializes messages on-the-fly as they are iterated
- Produces `IDeserializedIterableSource` (messages are JS objects, not raw bytes)
- Supports sampling (`setSamplingWindowEnd()` for latest-per-render-tick mode)

> ⚠️ This wrapper is **only** inserted for serialized sources. Sources that already implement
> `IDeserializedIterableSource` skip it.

In the `IterablePlayer` it wraps `BufferedIterableSource`, so the read-ahead cache keeps raw bytes and messages are decoded only when the player consumes them. `getBatchIterator()` and the BlockLoader use their own `DeserializingIterableSource` instances over the original source (`initializeDeserializers()` reuses the existing initialization result). The full layering is in the `lichtblick-player-internals` skill.

## WASM decompression handlers

`packages/mcap-support/src/decompressHandlers.ts` (`loadDecompressHandlers()`):

- **zstd**: `@lichtblick/wasm-zstd` — best compression ratio
- **lz4**: `@lichtblick/wasm-lz4` — fastest decompression
- **bz2**: `@lichtblick/wasm-bz2` — legacy support

Handlers are loaded once (singleton promise) and shared across all readers.

## Performance notes

- Deserialization is CPU-bound. Where it runs depends on the source: `WorkerIterableSource` (deserialized) sources decode inside their Worker, while `WorkerSerializedIterableSource` sources (MCAP, ROS 1 and ROS 2 bags, remote files) only read and decompress in the Worker and `DeserializingIterableSource` decodes on the main thread, lazily, for the messages the player consumes. Live WebSocket messages are also decoded on the main thread.
- Protobuf: `root.lookupType()` is cached after first call
- JSON: `postprocessValue` handles base64 → `Uint8Array` for `bytes` fields
- Flatbuffers: zero-copy read from the shared buffer (fastest)
- ROS: `MessageReader` precompiles field offsets at schema-parse time

## Key files

- `packages/mcap-support/src/parseChannel.ts` — schema → deserializer dispatch
- the per-encoding parsers listed under [Per-encoding parsers](#per-encoding-parsers)
- `packages/mcap-support/src/decompressHandlers.ts` — WASM decompression handlers
- `packages/suite-base/src/players/IterablePlayer/DeserializingIterableSource.ts`

## Related skills

- `lichtblick-mcap-format` — MCAP format, chunk structure, and indexed reading
- `lichtblick-web-workers` — Worker/Comlink patterns for offloading reading and decoding to a Worker
- `lichtblick-player-internals` — the iterator layering around `DeserializingIterableSource`
- `lichtblick-websocket-connection` — decoding of incoming live WebSocket frames
- `lichtblick-performance` — decode throughput profiling or allocation reduction
