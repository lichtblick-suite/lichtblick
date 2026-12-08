# Message pipeline: changes from `main`

This document describes the message-pipeline changes relative to local
`main`, reviewed at `5a519a09e` on 2026-12-01. It covers native and
virtual channel discovery, independent converter outputs and settings, stream
selection, playback, historical reads, rendering, saved configuration and inspection UI.

All comparisons describe `main` versus the resulting implementation. Interface
excerpts omit unchanged members.

## Comparison scope

Local `main` is now `a6c0f86d7` (v1.31.0), updated from the fetched fork's
`main`. It is an ancestor of branch HEAD `5a519a09e`. This document compares
those commits: 158 changed files, 8,818 insertions, 1,652 deletions and 15 commits.
Counts exclude the uncommitted review deliverables. The earlier 387-file
comparison used an outdated local `main` and is superseded.

Bounded range arguments (`start`/`end`) and the single-argument
`IRenderer.handleSeek(oldTimeNs)` already exist on this baseline. Neither changes
in the channel branch, so neither is listed as an interface change below.
See [the branch review](MESSAGE_PIPELINE_CHANNEL_REVIEW.md) for necessity,
scope-reduction recommendations and reproduced compatibility findings.

## Architectural summary

On `main`, a topic name often serves three purposes: transport selection, stream
identity, and the key for rendering state and saved settings. That assumes one
native schema and one independently configurable output per topic.

The new implementation separates these responsibilities:

| Concept | Responsibility |
| --- | --- |
| Topic | Source name and grouping for streams; still used to aggregate transport subscriptions. |
| Native channel | One source stream, with its own identity and decoding information. |
| Virtual channel | One converter registration applied to one native input channel. |
| Schema | Describes message structure and selects compatible converters/render handlers. It does not uniquely identify a producer. |
| Render stream | Advertised channel ID, real topic, schema, label, canonical settings path and conversion metadata for renderer state. |
| Channel ID in saved configuration | Addresses per-output overrides and explicit Image/camera selections using the same advertised identity as runtime routing. |

For example, `/data` can contain native channels A and B, plus converter X and
converter Y applied to A. Even when X and Y produce the same schema, they have
different virtual channel IDs and can have separate visibility and settings.
All four streams retain `/data` as their message topic.

```mermaid
flowchart LR
    S[Source channels] --> D[Decode by native channel]
    D --> P[Pipeline: aggregate by topic, filter by channel]
    P --> A[Panel adapter]
    A --> N[Selected native events]
    A --> C[Selected converters with panel-specific settings]
    C --> V[Virtual-channel events]
    N --> R[Panel / renderer]
    V --> R
    R --> O[State and settings per output]
```

Conversions remain local to each consuming panel adapter. Virtual channel
discovery does not create a global conversion stage or share conversion results
between panels.

## Public extension interfaces

Source: [packages/suite/src/index.ts](packages/suite/src/index.ts).

### New `Channel` type and `RenderState.channels`

There is no equivalent channel catalog on `main`. Previously, panels discovered
topics and optional destination schema names through `RenderState.topics`.

```ts
// Added
export type Channel = {
  id: string;
  topic: string;
  schemaName: string;
  source:
    | { kind: "native" }
    | { kind: "converted"; inputChannelId: string; converterId: string };
};

export type RenderState = {
  // Existing
  topics?: Topic[];
  // Added
  channels?: Channel[];
};
```

IDs are opaque identities within the current data source. Consumers should use
the advertised ID rather than reconstructing one from labels.

### `Topic`: source identity and exact conversion discovery

```ts
// main
export type Topic = {
  name: string;
  schemaName: string;
  convertibleTo?: readonly string[];
};

// Current: all previous members remain; these are added
export type Topic = {
  channelId?: string;
  conversionOutputs?: readonly {
    converterId: string;
    schemaName: string;
    displayName?: string;
    defaultConfig?: unknown;
  }[];
  // ...unchanged members
};
```

`convertibleTo` remains available for legacy consumers. Unlike destination schema
names, `conversionOutputs` can distinguish two registrations with the same schema
pair. Multiple advertised topic entries can now share `name`.

### `Subscription`: exact channel and converter selection

```ts
// main: relevant selection members
export type Subscription = {
  topic: string;
  convertTo?: string;
  // ...preload, sampling, etc.
};

// Current: added members
export type Subscription = {
  channelId?: string;
  converterId?: string;
  // ...unchanged members
};
```

| Selection | Behavior |
| --- | --- |
| `{ topic }` | Retains topic-wide native delivery. |
| `{ topic, convertTo }` | Retains legacy schema-based converter selection. |
| `{ topic, convertTo, converterId }` | Requests an exact converter registration. An unavailable registration does not fall back. |
| `{ topic, channelId }` with a native ID | Selects exactly that native stream. |
| `{ topic, channelId }` with a virtual ID | Resolves to its native input plus its exact converter and destination schema. |
| Unknown explicit channel ID | Delivers no messages. |

An explicit native channel selection clears conversion selectors during channel
resolution. An explicit virtual selection supplies them from the channel catalog.

### `MessageEvent`: stream identity and message origin

On `main`, an event already carries `topic`, `schemaName`, timestamps, payload,
optional `topicConfig`, and optional `originalMessageEvent`. Those members remain.

```ts
// Added types
export type MessageOrigin =
  | {
      kind: "original";
      sourceSchemaName: string;
      sourceChannelId?: string;
    }
  | {
      kind: "converted";
      sourceSchemaName: string;
      converterId: string;
      sourceChannelId?: string;
    };

export type MessageStreamDescriptor = {
  channelId?: string;
  topic: string;
  schemaName: string;
  origin: MessageOrigin;
};

// Added MessageEvent members
export type MessageEvent<T = unknown> = {
  channelId?: string;
  origin?: MessageOrigin;
  // ...unchanged members
};
```

A converted event carries the virtual channel ID, destination `schemaName`, and
converter output metadata. Its `topic` remains the source topic, and its input
remains accessible through `originalMessageEvent`. Missing `origin` metadata
denotes original data. Renderer routing uses the event's channel ID, with a logical
topic/schema and converter fallback for events without IDs.

### `SubscribeMessageRangeArgs`: matching historical selection

```ts
// main: relevant members
export type SubscribeMessageRangeArgs = {
  topic: string;
  convertTo?: string;
  onNewRangeIterator: (
    batchIterator: AsyncIterable<Immutable<MessageEvent[]>>,
  ) => Promise<void>;
};

// Current: added members
export type SubscribeMessageRangeArgs = {
  channelId?: string;
  converterId?: string;
  // ...unchanged members
};
```

The existing `start?: Time` and `end?: Time` inclusive range arguments remain
unchanged from `main` v1.31.0.

The panel adapter resolves virtual selection to a native range read and then
applies the selected conversion. Current-frame and range delivery use the same
channel catalog and original-message selection rules.

### Converter registration and settings contracts

```ts
// Added to RegisterMessageConverterArgs<Src>
id?: string;
displayName?: string;

// Added to SettingsTree
messageStreams?: readonly MessageStreamDescriptor[];

// Added to SettingsTreeNode
labelBadge?: { text: string; tooltip?: string };
```

Previously, registration identity was effectively based on extension and schema
pair. Registration now derives a converter ID from the extension's qualified
name and explicit `id`, falling back to the schema pair when `id` is omitted.
Duplicate registration identities are rejected. Two registrations for the same
pair therefore need distinct explicit IDs.

The signatures of `PanelSettings.settings` and `PanelSettings.handler` do not
change. Their behavior gains an output-aware path: opted-in panels supply an
isolated output config, and handler action paths are translated to the existing
`["topics", topicName, ...]` convention.

## Internal player and pipeline interfaces

Sources: [players/types.ts](packages/suite-base/src/players/types.ts) and
[MessagePipeline/types.ts](packages/suite-base/src/components/MessagePipeline/types.ts).

### Shared subscription resolution

On `main`, transport subscriptions select topics and conversion dispatch uses
topic/schema collation. The working tree adds a shared internal
[`ResolvedSubscription`](packages/suite-base/src/components/PanelExtensionAdapter/subscriptionResolution.ts)
representation for channel-aware selections. It separates a topic-wide or exact
native input from the requested native or converted output, retains delivery
options, and records the selected converters and sampling eligibility.

Resolution is memoized by the subscription-list, discovered-topic and installed-
converter array references. Transport payloads and live delivery reuse the resolved
selections when those inputs match. `subscriptionPayload()` derives native player
requests; `collateResolvedSubscriptions()` derives native-delivery subscriptions
and converter dispatch maps. Preloaded history filters the resolved selections
before deriving its dispatch map. Range reads pass their resolution snapshot to
the iterator so the native read and conversion dispatch agree. Raw Messages also
uses the shared resolution for transport selection and conversion.

Topic-wide requests stay topic-wide; unavailable explicit channel IDs produce no
resolved selection. Legacy conversion requests retain namespace preference and
the same-schema native shortcut, while exact converter requests retain their
registration identity. Updated topic or converter array references produce a new
resolution for subsequent calls; an already-open range iterator keeps its supplied
snapshot. Sampling authorization remains conservative, and preload reads retain full history.
Only selection metadata is shared: conversion execution, effective settings and
stateful converter configuration caches remain local to each consumer.

### Native discovery and subscriptions

```ts
// Added to internal Topic; existing name/schema/decoding members remain
channelId?: string;

// Added to SubscribePayload; existing topic/preload/sampling members remain
channelIds?: string[];
```

The internal selector is plural because requests from several consumers are
merged for transport:

- Omitted `channelIds` means every native channel on the topic.
- An empty array means no channels.
- Two explicit selections merge by union.
- Any topic-wide request makes the merged selection topic-wide.

`TopicSelection` remains a map keyed by topic name. Its existing subscription
values now carry channel selections; the map itself is not replaced by a map
keyed by channel.

### Batch iteration and point-in-time reads

```ts
// main: Player and MessagePipelineContext
getBatchIterator: (
  topic: string,
  options?: { start?: Time; end?: Time },
) => AsyncIterableIterator<Readonly<IteratorResult>> | undefined;

// Current: Player and MessagePipelineContext
getBatchIterator: (
  topic: string,
  options?: { start?: Time; end?: Time; channelId?: string },
) => AsyncIterableIterator<Readonly<IteratorResult>> | undefined;

// main: MessagePipelineContext
getMessageAtTime: (topic: string, time: Time) => Promise<MessageEvent | undefined>;

// Current: MessagePipelineContext
getMessageAtTime: (
  topic: string,
  time: Time,
  channelId?: string,
) => Promise<MessageEvent | undefined>;
```

These internal channel arguments select native inputs. Virtual selections are
resolved in the panel adapter, where converter settings belong.

`Player.getBackfillMessages` retains its signature. Its existing topic selection
argument gains channel filtering through `SubscribePayload.channelIds`. MCAP
backfill now returns the latest message per selected channel, rather than stopping
after the first message for a topic.

### Adapter support interfaces

Source: [PanelExtensionAdapter/types.ts](packages/suite-base/src/components/PanelExtensionAdapter/types.ts).

```ts
// Added to DraggedMessagePath
channelId?: string;

// Added to CreateMessageRangeIteratorParams
channelId?: string;
converterId?: string;
resolvedConversions?: TopicSchemaConversions;
config?: ChannelSettingsConfig;
panelType?: string;

// BuiltinPanelExtensionContext extends the settings editor internally
updatePanelSettingsEditor: (
  settings: SettingsTree,
  options?: { handlesMessageStreamSettings: boolean },
) => void;
```

`InstalledMessageConverter` also gains optional `converterId` and `extensionName`.
The ID is assigned during registration; optionality supports legacy in-process
fixtures.

### Inspection input interfaces

The shared `MessagePathInputBaseProps` gains an optional `channelSelection`
containing the catalog, selected ID and `(path, channelId) => void` callback.
It also gains `schemaName?: string` and `startAdornment?: React.ReactNode`.
The shared Autocomplete adds `startAdornment?: React.ReactNode` so Raw Messages
can embed its channel picker. Callers without these options retain the existing
input contract; channel identity remains separate from message-path syntax.
Schema overrides let field traversal use the selected output schema rather than
the first schema found for the real topic. These input changes support the
inspector; core channel delivery does not require the inline-picker presentation.

`useConfigById` stops injecting schema-keyed converter defaults into topic config
for 3D and Image panels. Their renderer resolves the exact output's defaults
instead. The hook's return signature is unchanged; this behavior avoids applying
one converter's defaults to sibling outputs.

## Rendering and saved settings

Sources: [IRenderer.ts](packages/suite-base/src/panels/ThreeDeeRender/IRenderer.ts),
[renderStreams.ts](packages/suite-base/src/util/renderStreams.ts),
and [channelSettings.ts](packages/suite-base/src/util/channelSettings.ts).

### Configuration storage

```ts
// main: RendererConfig
topics: Record<string, Partial<BaseSettings> | undefined>;

// Current: topics remains; this is added
channelSettings?: Record<string, Record<string, Partial<BaseSettings>>>;
```

The added storage is `channelSettings[realTopic][channelId]`. Native channels and
converter outputs use their advertised channel IDs for both runtime addressing
and saved overrides; the real topic remains the outer grouping key.
`channelSettings` includes native and converted channels. `SettingsTree.messageStreams`
is a separate descriptor list for settings-editor integration; it does not store
channel settings.

Output-specific settings nodes use paths shaped as
`["topics", realTopic, channelId, ...]`. Editing a grouped native output creates
its own override instead of changing the topic defaults inherited by sibling
outputs. A topic with one native stream and no converter outputs retains the
existing `["topics", realTopic, ...]` settings path and `topics[realTopic]` storage.
An existing channel-specific override remains editable if that stream later
becomes a lone native output.

Effective settings merge panel defaults, converter defaults, then the saved
channel-specific override. When no override exists, `topics[realTopic]` supplies
the saved settings instead. The first output edit saves an independent snapshot
of its effective configuration, so subsequent changes to topic defaults do not
alter that output. Reading settings does not write to the layout.

Explicit Image and camera selections also save advertised channel IDs. Layouts
from `main` retain their real-topic selections and topic-based annotation
configuration. Real-topic selections keep their established first supported
output behavior; channel selections address one exact stream.

### Renderer interface changes

On `main`, renderables read settings from `config.topics[realTopic]` and construct
settings paths from topic names. The internal `IRenderer` interface adds the
following members to address individual native channels and converter outputs:

```ts
readonly renderStreams: readonly RenderStream[];
getStreamSettings(channelId: string): Partial<BaseSettings> | undefined;
getStreamSettingsByChannel(): ReadonlyMap<string, Partial<BaseSettings>>;
getRenderStreamId(event: Pick<MessageEvent, "topic" | "schemaName" | "origin" | "channelId">): string;
getStreamTopicName(channelId: string): string;
resolveStreamSelection(selection: string | undefined, schemas: ReadonlySet<string>): string | undefined;
getStreamLabel(channelId: string): string;
getStreamSettingsPath(channelId: string): string[];
streamSettingsEntry(channelId: string, node: SettingsTreeEntry["node"]): SettingsTreeEntry;
parseStreamSettingsPath(path: readonly string[]): {
  channelId: string | undefined; topicName: string; fields: string[];
};
saveStreamSettingFromPath(path: readonly string[], value: unknown): void;
setStreamSettings(draft: RendererConfig, channelId: string, settings: Partial<BaseSettings>): void;
```

Existing members map to the resulting interface as follows:

| Member on `main` | Status | Retained member or replacement |
| --- | --- | --- |
| `topics` | Retained | `topics` continues to expose the advertised topic metadata. |
| `topicsByName` | Removed | `renderStreams` exposes stream descriptors. `Renderer` indexes them internally by channel ID; `getRenderStreamId(event)` resolves an event's stream identity. There is no public replacement map keyed by topic name. |
| `setTopics(topics)` | Extended | `setTopics(topics, channels?)` also accepts the advertised channel catalog. |

Other existing `IRenderer` members retain their signatures. The added stream
helpers replace direct access patterns used by renderables on `main`, rather
than replacing existing methods with those names:

| Access pattern on `main` | Resulting member or operation |
| --- | --- |
| Use `event.topic` as the renderable identity. | `getRenderStreamId(event)` resolves the channel ID; `getStreamTopicName(channelId)` retrieves the real topic for grouping and inspection. |
| Read `config.topics[realTopic]` for renderable settings. | `getStreamSettings(channelId)` returns effective settings for one stream; `getStreamSettingsByChannel()` supports batch lookup. The configuration resolver applies real-topic inheritance. |
| Use a real-topic selection directly. | `resolveStreamSelection(selection, schemas)` resolves main's real-topic selections while retaining exact channel selections. |
| Use the real topic as the settings label. | `getStreamLabel(channelId)` supplies the appropriate topic or output label. |
| Construct `["topics", realTopic, ...fields]` paths and settings entries in each extension. | `getStreamSettingsPath(channelId)` and `streamSettingsEntry(channelId, node)` construct the stream's path and node metadata. |
| Extract the topic and relative fields directly from an action path. | `parseStreamSettingsPath(path)` returns the channel ID, real topic and relative fields explicitly. |
| Save settings directly into `config.topics[realTopic]`. | `saveStreamSettingFromPath(path, value)` saves an individual edit; `setStreamSettings(draft, channelId, settings)` writes effective stream settings to the appropriate topic or channel storage. |

`getStreamSettings(channelId)` returns effective settings for one advertised
stream. `getStreamSettingsByChannel()` provides a cached channel-only map for
batch consumers. Main's real-topic defaults remain in `config.topics` and are
applied by the configuration resolver; they are not mixed into channel lookup.
Topic names, channel IDs and field names can therefore overlap without selecting
a different stream's defaults. Unchanged effective settings retain their object
identity across unrelated configuration or catalog updates.

`getStreamLabel()` resolves a channel ID. `setStreamSettings()` persists grouped
outputs under `channelSettings[realTopic][channelId]`, while preserving topic-based
storage for lone native streams without an existing override.
`parseStreamSettingsPath()` returns the channel ID, real topic name and relative
fields explicitly. `saveStreamSettingFromPath()` applies edits at that boundary,
including main's topic storage and parameter-backed URDF settings. Parameter
settings are read directly from their saved configuration, outside channel lookup.

On `main`, the renderer consumes `Topic` entries and indexes them by real topic
name in `topicsByName`. Renderables use `MessageEvent.topic` to identify their
state and look up topic settings. There is no `RenderStream` descriptor or public
`Channel` catalog.

The working tree adds the internal `RenderStream` descriptor: `channelId`
identifies one native channel or converter output at runtime, while `topic`
contains the real topic name. It also carries the schema, display labels and
conversion metadata. Renderer state can therefore distinguish streams sharing
the same topic and schema. The public `Channel` type is also added relative to
`main`; it advertises stream identity, while `RenderStream` provides the
renderer-specific view, including the canonical settings path.

Descriptors consume `RenderState.channels` and the advertised
converter metadata; the shared discovery helper supports hosts without a catalog.
Panels use the catalog's opaque virtual IDs directly in subscriptions.
`Renderer` indexes streams by channel ID. ID-free events use logical topic/schema
and converter identity; ambiguous logical matches do not choose a native channel.
Schema handlers remain schema-based, while renderable state uses channel IDs.
Internal stream renderables, annotation synchronization state and field caches
use stream or channel names for those identities; topic names remain the basis
for transport grouping, labels and main-layout configuration.
Renderable user data gains `streamId` for state and settings lookup. Its existing
`topic` field continues to hold the real topic name for picking and Object Details.

Layouts from `main` open without rewriting their topic settings, Image/camera
selections or annotation configuration. Each advertised output inherits its real
topic's settings until it has a saved override. Duplicate native channels,
same-schema converters, marker namespaces and Image annotations can then retain
independent settings and visibility.

Unavailable explicit channel selections remain unavailable instead of choosing
a sibling output. Channel removal or a missing converter leaves saved overrides
and explicit selections intact. If the same channel returns, its settings apply
again. `latestMessagePerStream()` and compressed-video queue filtering use advertised
channel IDs, falling back to logical topic/schema and converter identity for
providers without IDs; producers sharing a topic do not displace each other.

Persistence follows the advertised IDs within the current data source. Reordering
catalog entries without changing IDs retains settings. Replacing a file or
reordering combined sources can assign different IDs; saved overrides do not
follow a stream whose ID changes. Reusing an ID on the same real topic can apply
its saved settings to a different stream, even if its schema changes. Combined
sources use `source:<index>:` qualification, which cannot detect reassignment of
otherwise indistinguishable sources. There is no recording-independent persistence
identity.

### Settings tree addressing and errors

On `main`, scene extensions construct settings nodes and renderable error paths
under `["topics", realTopic]`; handlers use the topic segment to identify the
renderable and save settings directly into `config.topics[realTopic]`.

The current implementation constructs settings nodes, renderable paths and errors
at each render stream's canonical `settingsPath`. Output groups use
`["topics", realTopic, channelId]`, while a lone native stream retains
`["topics", realTopic]`. `streamSettingsEntry()` supplies the path, display label
and converter badge. Handlers receive actions at those paths and use
`parseStreamSettingsPath()` to identify the stream and relative field path.
`SettingsManager` registers the supplied paths directly and dispatches actions
without changing their discriminators or paths.

Its added `setGroup(path, node)` updates a grouping node while retaining the
children registered by scene extensions. It supports the existing settings tree;
it does not introduce a second tree or an alternative action-dispatch lifecycle.

Explicit topic group nodes expose aggregate visibility and fan out group toggles
to their output nodes. Errors are registered at the same paths as their controls.
When catalog changes move a lone native node into or out of a group, retained
renderables and errors move to that stream's new path without layout writes.
In Image-only mode, the calibration validator matches nodes by their canonical
paths, exempting supported image outputs while warning about visible 3D outputs.

### Converter settings and configuration propagation

On `main`, converter settings are merged into the real-topic node and custom
handlers receive that topic's configuration. The current implementation instead
resolves output descriptors to the exact converter registration and supplies
isolated effective output settings. Output nodes use the descriptor's advertised
`channelId`; the public descriptor keeps this field optional, and the settings-path
helper uses the real-topic path when it is absent. Converter handlers retain their
existing `["topics", realTopic, ...fields]` action paths.

Default handling still precedes custom handling. Built-in 3D and Image panels
resolve the exact converter and run its handler against isolated effective output
settings after the renderer's default settings handler. The adapter passes the
existing extension catalog store across the panel's separate React root; the
panel subscribes directly to converter registrations without depending on an
inherited React provider or recreating the panel when converters change.
The panels write the final settings through `renderer.updateConfig`, refresh the
settings nodes, and use `configChange`, React panel state, and the existing
debounced save lifecycle.
The adapter is told that these panels handle output settings, so it does not
apply or save the action again. Other panels retain adapter-side handling.
Saved configuration changes trigger current-frame and preloaded-history
reconversion through the existing render-state builder, including immediate
updates while paused. Unchanged effective settings retain their cached identity
for stateful converters. Configuration ownership and the existing save lifecycle
remain the same as on `main`.

## Behavior changes at each pipeline boundary

| Boundary | `main` | Current working tree |
| --- | --- | --- |
| MCAP discovery | Indexed discovery collapses channels by topic name. | Indexed and unindexed readers advertise individual native channels. Topic statistics aggregate counts. |
| WebSocket discovery | Rejects distinct advertised channels sharing a topic. | Retains and subscribes to matching channel IDs independently. |
| Multiple recordings | Topic-oriented merging. | Qualifies explicit IDs with `source:<index>:` and translates selectors back to source-local IDs. |
| Deserialization | Decoder lookup by topic. | Decoder lookup by channel, or logical topic/schema identity for legacy sources. |
| Sampling | Pending latest message keyed by topic. | Pending latest message keyed by channel; adapter sampling is conservatively disabled for multi-entry topics. |
| Subscription dispatch | Topic membership determines delivery. | Topic lookup narrows candidates, then channel matching determines delivery. |
| Last-message replay | One last message per topic; subscription changes compared by topic. | Separate explicit channel messages; switching channels on the same topic can replay the newly selected stream. |
| Seek/backfill | Topic is generally the unit of latest-message coverage. | Selected channels are backfilled independently; pipeline replay cache clears on seek or player changes. |
| Converter selection | Destination schema selects a matching registration. | Optional exact converter/channel selection; conversion uses the actual event schema. |
| 3D latest-message reduction | Groups messages by topic. | Groups by channel/output identity so native and converted producers do not displace each other. |
| 3D configuration | One visibility/settings block per topic. | Channel-keyed output overrides and rendering state, with inheritance from existing real-topic settings. |
| Inspection UI | Primarily topic/message-path selection. | Channels inspector and Raw Messages can select native or converted streams; channel IDs are saved separately from message-path syntax. |

## Compatibility and remaining limits

- Existing optional-field-free subscriptions remain usable. Sources without
  explicit channel IDs get logical native identities derived from topic/schema.
- Topic names on events are unchanged. Renderer state, per-output saved overrides
  and explicit Image/camera selections use advertised channel IDs. Main's
  real-topic settings, selections and annotation configuration remain supported
  without read-time layout writes.
- Channel IDs are source-local, not durable across replaced files, reordered
  recordings or live reconnects that assign different numbers. Saved overrides
  and explicit selections have the same limitation; unavailable IDs do not fall
  back to sibling outputs.
- Per-channel decoding does not resolve the global datatype registry's schema-name
  collisions. Conflicting same-name schema definitions still need a channel-scoped
  metadata registry for accurate field discovery.
- Channel-aware backfill currently bypasses the caching source's backfill cache:
  topic-level cache completeness cannot establish per-channel coverage.
- Raw Messages exposes channel-aware selection, including independent comparison
  selections. Other panels still need channel-aware pickers.
- Legacy Raw Messages selections without a channel ID currently stop reading when
  the catalog has multiple entries for the topic. This includes one native
  channel plus an available converter; it is not limited to multiple native
  producers. Reopening an existing layout can therefore require manual selection.
- The legacy same-schema conversion shortcut is still topic-wide: if any native
  input already matches `convertTo`, other native schemas can be delivered
  unconverted as well. Exact virtual-channel requests avoid this shortcut.
- Topic-only `getMessageAtTime` currently returns the first matching backfill
  result. Because MCAP backfill sorts its per-channel results in ascending time,
  this can return an older channel's result instead of the latest topic message.
  The public extension method still accepts only topic and time; only the
  internal pipeline method accepts an optional native channel ID.
- Legacy ROS bag discovery still collapses connections by topic. The new logical
  decoder key cannot recover a second, undiscovered schema on that topic:
  messages with that schema have no initialized decoder and are reported as
  deserialization failures. Channel-aware MCAP support does not migrate ROS bag
  discovery or provide independent identities for ID-free same-schema producers.
- This is an incremental extension of the topic-based pipeline. Topic-keyed
  structures and legacy schema lookup paths still exist; the implementation does
  not replace every topic-based interface with a channel-based one.

## Seek performance implications

These differences from `main` v1.31.0 can increase the cost of repeatedly seeking
while dragging the timeline. They are code-level indications, not measured
explanations of the observed slowdown; the playback controls themselves are
unchanged in this branch.

- **Backfill cache bypass:** `CachingIterableSource.getBackfillMessages()` now
  delegates directly to the source if any discovered topic has a channel ID, or
  a request specifies channel IDs. Since MCAP discovery assigns channel IDs to
  every native channel, this also bypasses the cache for recordings with one
  channel per topic. Repeated seeks within loaded ranges can redo source reads
  and decoding. The bypass preserves correctness until cache coverage is tracked
  per channel; removing it alone would not preserve that guarantee.
- **Combined-recording reads:** when channel namespaces are present,
  `MultiIterableSource.getBackfillMessages()` now awaits every relevant source
  sequentially. Relevant sources include every recording that starts at or before
  the target time. On `main`, it searches newest-first and stops once every
  requested topic has a result. Independent channel coverage prevents reusing
  that topic-only stopping rule unchanged.
- **Longer reverse scans:** indexed MCAP backfill now continues until every
  selected native channel has a result, instead of stopping at the first result
  for the topic. A sparse channel, or one with no message before the seek target,
  can require scanning much further backward. The indexed backfill loop does not
  check the supplied abort signal, so superseded seeks can continue doing work.
  Missing cancellation checks already exist on `main`; their interaction with
  the new cache bypass and longer scans is the branch-related concern.

Sources: [backfill cache](packages/suite-base/src/players/IterablePlayer/CachingIterableSource.ts),
[combined sources](packages/suite-base/src/players/IterablePlayer/shared/MultiIterableSource.ts),
and [indexed MCAP backfill](packages/suite-base/src/players/IterablePlayer/Mcap/McapIndexedIterableSource.ts).

## Relevant verification coverage

The working tree contains tests for exact native/virtual selection, unavailable
IDs, producer-specific converter settings, range delivery, same-name schema
decoding, per-channel sampling and backfill, combined-recording namespaces,
seeking with synchronized channels, independent video queues, inherited topic and
annotation settings, channel-keyed persistence, and paused-frame reconversion.
Useful entry points:

- [Renderer settings, selections and persistence](packages/suite-base/src/panels/ThreeDeeRender/Renderer.test.ts)
- [Output settings and identity](packages/suite-base/src/util/channelSettings.test.ts)
- [Converter output configuration and sampling](packages/suite-base/src/components/PanelExtensionAdapter/topicOutputs.test.ts)
- [Paused-frame and history reconversion](packages/suite-base/src/components/PanelExtensionAdapter/renderState.test.ts)
- [Independent video queues](packages/suite-base/src/panels/ThreeDeeRender/renderables/Images/filterCompressedVideoQueue.test.ts)
- [Adapter channel access](packages/suite-base/src/components/PanelExtensionAdapter/channelAccess.test.ts)
- [Subscription resolution](packages/suite-base/src/components/PanelExtensionAdapter/subscriptionResolution.test.ts)
- [Range subscription](packages/suite-base/src/components/PanelExtensionAdapter/useSubscribeMessageRange.test.ts)
- [MCAP channel access](packages/suite-base/src/players/IterablePlayer/Mcap/channelAccess.test.ts)
- [Seek channels](packages/suite-base/src/players/IterablePlayer/seekChannels.test.ts)
- [Pipeline subscriptions](packages/suite-base/src/components/MessagePipeline/subscriptions.test.ts)
- [Pipeline store](packages/suite-base/src/components/MessagePipeline/store.test.ts)

These references describe test coverage present in source, not a test pass result.

Review and reevaluation validation on 2026-12-01: 315 existing tests passed across 16 targeted
suites, covering resolution, adapter access/settings, renderer persistence,
pipeline dispatch, range delivery, MCAP access, seeking and Raw Messages, plus
adapter-host, conversion-processing, settings-tree and 3D/Image host integration.
Three temporary compatibility probes reproduced the Raw Messages, topic-only
point-in-time and mixed-schema conversion findings above; all three failed their
expected compatibility assertions at the same unchanged HEAD. The temporary probe
file was removed after the initial review; reevaluation re-inspected the affected
conditions without rerunning the probes. Full type checking, desktop/web smoke tests and performance validation
were not run. These results do not establish that the full branch passes CI.
