---
name: "deserialization"
description: "Message decoding: parseChannel dispatch by message encoding (json, protobuf, flatbuffer, ros1, cdr) and schema encoding (jsonschema, protobuf, flatbuffer, ros1msg, ros2msg, ros2idl, omgidl), per-format parsers, WASM decompression handlers, and DeserializingIterableSource (field slicing, size estimates, latest-per-render-tick sampling). Use for schema/encoding errors, wrong decoded values, decode performance, or when editing packages/mcap-support/src/** or packages/suite-base/src/players/IterablePlayer/DeserializingIterableSource.ts."
---

# Deserialization Skill

Converts raw message bytes into JavaScript objects once they are available from a source.

## Flow

```text
Serialized source (ISerializedIterableSource, raw bytes)
    │   e.g. WorkerSerializedIterableSource → bytes cross the worker boundary
    ▼
BufferedIterableSource (playback) / RawRangeStore (range reads)
    │
    ▼
DeserializingIterableSource (parseChannel per topic, on the main thread)
    │
    ▼
Decoded MessageEvents (ready for panels)
```

Deserialized sources (`IDeserializedIterableSource`, e.g. ULog via `WorkerIterableSource`) decode
inside their own implementation/worker and skip `DeserializingIterableSource`. Live
`FoxgloveWebSocketPlayer` calls `parseChannel` itself on `advertise` and decodes on the main thread
(see [websocket-connection](../websocket-connection/SKILL.md)).

## Core Entry Point: `parseChannel()`

`packages/mcap-support/src/parseChannel.ts`:

```typescript
type Channel = {
  messageEncoding: string;
  schema: { name: string; encoding: string; data: Uint8Array } | undefined;
};
type ParsedChannel = {
  deserialize: (data: ArrayBufferView) => unknown;
  datatypes: MessageDefinitionMap;
};
function parseChannel(channel: Channel, options?: { allowEmptySchema: boolean }): ParsedChannel;
```

The single function that turns a channel's schema into a deserializer + datatypes. It dispatches on
**`messageEncoding`**, then validates the schema encoding. Empty `ros1msg`/`ros2msg`/`ros2idl`
schemas throw unless the name is `std_msgs/Empty` / `std_msgs/msg/Empty` or `allowEmptySchema`.

| Message encoding | Schema encoding | Deserializer |
|------------------|-----------------|--------------|
| `json` | `jsonschema` or none | `JSON.parse`; with a schema, `parseJsonSchema` → `postprocessValue` (e.g. base64 → `Uint8Array` for bytes fields) |
| `protobuf` | `protobuf` (`FileDescriptorSet`) | `parseProtobufSchema` → `protobufjs` `Root.fromDescriptor` |
| `flatbuffer` | `flatbuffer` (binary reflection schema) | `parseFlatbufferSchema` → `flatbuffers_reflection` `Parser` |
| `ros1` | `ros1msg` | `@lichtblick/rosmsg` parse + `@lichtblick/rosmsg-serialization` `MessageReader` |
| `cdr` | `ros2msg` | `@lichtblick/rosmsg` (`ros2: true`) + `@lichtblick/rosmsg2-serialization` `MessageReader` |
| `cdr` | `ros2idl` | `@lichtblick/ros2idl-parser` + `@lichtblick/rosmsg2-serialization` `MessageReader` |
| `cdr` | `omgidl` | `@lichtblick/omgidl-parser` + `@lichtblick/omgidl-serialization` `MessageReader` (unions mapped to datatypes) |

Anything else throws (`Unsupported encoding …` / `… is not supported`).

### Per-format parsers (`packages/mcap-support/src/`)
- `parseProtobufSchema.ts` — `Root.fromDescriptor(data, { keepCase: true })` (keeps snake_case
  field names for layout/path compatibility), `resolveAll()`, `lookupType(schemaName)` once at parse
  time. `google.protobuf.Timestamp`/`Duration` are rewritten to `{ sec, nsec }` (seconds > 2^53−1
  throw). Decoding uses `toObject(..., { defaults: true, longs: BigInt })` → 64-bit ints are
  `bigint`. `protobufDefinitionsToDatatypes.ts` renames the time fields to match.
- `parseFlatbufferSchema.ts` — builds a `Parser` from the reflection schema and a
  `toObjectLambda(typeIndex, readDefaults = true)`; each message wraps the bytes in a `ByteBuffer`.
- `parseJsonSchema.ts` — datatypes + `postprocessValue` from a JSON Schema object.

## DeserializingIterableSource

`packages/suite-base/src/players/IterablePlayer/DeserializingIterableSource.ts`:

- Wraps an `IIterableSource<Uint8Array>` and itself implements `IDeserializedIterableSource`
  (`sourceType: "deserialized"`).
- `initialize()` → `initializeDeserializers(initResult)`: one `parseChannel` per topic
  (`#deserializersByTopic`); failures become init alerts. IterablePlayer calls
  `initializeDeserializers` directly when the underlying source is already initialized (BlockLoader,
  `RawRangeStore`).
- Per message: deserialize, apply `fields` slicing with `pickFields` (subscription hash =
  `topic+field1+field2…`), compute `sizeInBytes` (`estimateObjectSize` cached per subscription
  hash; sliced → estimate, else `max(byteLength, estimate)`). Decode errors are yielded as `alert`
  results, not thrown.
- **Sampling**: `setSamplingWindowEnd(end)` (driven by the IterablePlayer tick) enables the
  latest-per-render-tick path for subscriptions with `samplingRequest`. Only the latest raw message
  per sampled topic in the window is decoded; non-sampled topics are decoded as usual and results
  are sorted by receive time. No sampled topics → pass-through path.

> ⚠️ Inserted **only** for serialized sources. Sampling therefore has no effect on deserialized
> sources.

## WASM Decompression Handlers

`packages/mcap-support/src/decompressHandlers.ts` — `loadDecompressHandlers()` returns a singleton
promise shared by all readers:
- **zstd**: `@lichtblick/wasm-zstd`
- **lz4**: `@lichtblick/wasm-lz4`
- **bz2**: `@lichtblick/wasm-bz2`

`McapIterableSource` awaits it before any read so WASM is ready (see
[remote-caching](../remote-caching/SKILL.md)).

## Performance Notes

- Decoding is CPU-bound and, for serialized worker sources (MCAP, bags, remote), runs on the main
  thread in `DeserializingIterableSource`; only the read/decompress side runs in the worker.
- Parsers and readers are built once per topic/channel; per-message work is just `deserialize`.
- Sampling (`latest-per-render-tick`) and `fields` slicing are the main levers to cut decode cost.
- Size estimates are cached per subscription to avoid re-walking objects.

## Key Files

- `packages/mcap-support/src/parseChannel.ts`
- `packages/mcap-support/src/parseProtobufSchema.ts`
- `packages/mcap-support/src/parseFlatbufferSchema.ts`
- `packages/mcap-support/src/parseJsonSchema.ts`
- `packages/mcap-support/src/protobufDefinitionsToDatatypes.ts`
- `packages/mcap-support/src/decompressHandlers.ts`
- `packages/suite-base/src/players/IterablePlayer/DeserializingIterableSource.ts`

## Related Skills

- [mcap-format](../mcap-format/SKILL.md) — chunk structure and compression
- [web-workers](../web-workers/SKILL.md) — worker source patterns
- [player-internals](../player-internals/SKILL.md) — iterator layering and sampling flow
- [performance](../performance/SKILL.md) — decode throughput and allocation profiling
