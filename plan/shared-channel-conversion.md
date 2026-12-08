---
goal: Produce converted channel messages once in a shared runtime and distribute them independently of panels
date_created: 2026-12-03
status: Implemented
tags: [architecture, channels, converters, playback, settings]
---

# Shared channel conversion plan

## Purpose

Move message conversion into a shared pipeline stage before subscriber dispatch. Panels subscribe to converted channels through the same delivery interfaces used for native channels.

Adding, removing, filtering, or rerendering a panel must not change another subscriber's converted messages.

The shared conversion architecture was implemented after approval. The sections below retain the design and implementation sequence.

## Implementation outcome

- `ConversionPlayer` wraps `UserScriptPlayer` before `MessagePipelineProvider`. It resolves native dependencies and owns playback conversion.
- Panel adapters, Raw Messages, preload consumers, and range consumers select output events. They no longer execute converters.
- The existing converter callback and registration interface are preserved. Extensions activate once; the runtime does not recreate callbacks or reactivate extensions.
- Shared layout `conversionSettings` owns message-changing configuration. Presentation settings remain in panel configuration. Conflicting legacy settings require an explicit shared choice.
- Historical queries share cached results and use event caches separate from playback. Bounded queries process preceding input before returning the requested interval.
- Playback converts only the source's delivered messages, including normal seek backfill. It keeps using the registered callback across seeks and never reads historical ranges to reconstruct playback.
- New subscribers receive the latest retained batch for their converted channel. Subscriber snapshots clear on seeks and do not retain the playback history.
- Original and alias views share physical channel identity and converter execution.

The initial implementation keeps one configuration per input-channel and converter pair. Separate registrations can expose distinct configured outputs. A UI for arbitrary configuration variants is outside this implementation.

Playback retains only the latest delivered batch per converted channel for late subscribers. Generic delta reconstruction and checkpoints are outside this implementation. Historical query caching retains at most eight inactive query entries under normal sequential use.

Callback closure state remains shared across channels, preload, and historical reads, as with the existing interface. Per-channel identity, settings, and event caches do not isolate that state. Independent stateful executions and a factory/lifecycle API are outside this change.

Converter inputs contain complete messages. Sampling requests pass upstream when the converter opts in and the existing authorization and subscription merge checks permit sampling.

Verification uses focused runtime and pipeline tests for shared deletion delivery, separate output settings, historical result sharing, seeks, aliases, and preload subscription changes, plus settings migration and consumer tests. Manual application validation remains separate from these automated checks.

## Finding and existing behavior

Raw Messages gained independent conversion in `23c29efa2`, which introduced `useChannelMessages`. That hook invokes registered converters for incoming messages and retained inputs.

Extension panels already invoked converters through their own `PanelExtensionAdapter` render-state builders before that change. The immediately preceding implementation did not provide application-wide conversion followed by shared distribution.

The current execution paths include:

- Raw Messages conversion in `panels/RawMessagesCommon/useChannelMessages.ts`.
- Extension-panel conversion in `components/PanelExtensionAdapter/renderState.ts`.
- Historical conversion in `components/PanelExtensionAdapter/messageRangeIterator.ts`.

These paths can invoke the same registered callback with different settings, input sequences, and execution times. A callback that captures mutable history can therefore let one consumer affect another.

The reported symptom is missing SceneUpdate deletions in 3D after selecting that converted channel in Raw Messages. Independent invocation is established by the code. The exact state interaction in the user's converter still needs a focused reproduction.

This plan supersedes the older channel and renderer plan's requirement to keep conversion local to consuming panels. That earlier document is retained on `backup/channel-renderer-before-architecture-reset-2026-12-03` at `plan/channel-renderer-refactoring.md`. This implementation replaces panel-owned conversion configuration with channel-owned conversion configuration.

## Required behavior

- A converted channel has one execution owner for each playback session and configuration revision.
- Each input event is converted at most once in that execution. Subscriber count and React renders do not trigger conversion.
- All subscribers receive the same immutable output events for the same channel and execution.
- Input ordering is preserved. Equal timestamps do not identify duplicate events.
- Native channel delivery and exact channel selection retain their existing semantics.
- Missing explicit channel IDs fail closed. Ambiguous legacy selections still require a user choice.
- Historical reads do not publish results into active playback subscriber queues; callback closure state retains its existing shared behavior.
- Settings changes, seeks, source changes, and converter replacement have explicit reset and invalidation behavior.
- Subscriber-specific filtering happens after conversion. A Raw Messages filter cannot remove inputs needed by a stateful converter.

## Architecture

Use a shared channel runtime between decoded source messages and subscriber dispatch.

```mermaid
flowchart LR
    Source[Decoded native messages] --> Runtime[Shared channel runtime]
    Runtime --> Native[Native channels]
    Runtime --> Conversion[Registered converter callbacks]
    Conversion --> Converted[Converted channels]
    Native --> Dispatch[Subscription dispatch]
    Converted --> Dispatch
    Dispatch --> ThreeD[3D]
    Dispatch --> Raw[Raw Messages]
    Dispatch --> Other[Other subscribers]
```

A shared cache around panel-local conversion is insufficient. Such a cache would leave execution order, configuration, and lifecycle under consumer control.

### Ownership and identity

The design has these owners:

| Data or responsibility | Owner |
| --- | --- |
| Native channel discovery and source reads | Existing source and player infrastructure |
| Converted channel definitions and conversion settings | Shared channel registry and layout configuration |
| Callback invocation, ordered playback input processing, and output events | Shared channel runtime |
| Subscription aggregation and output delivery | Message pipeline |
| Visibility, appearance, and other presentation settings | Each panel |

A converted channel definition identifies its input channel, registered converter, output schema, and conversion configuration. Preserve existing advertised channel IDs where the definition remains equivalent.

Keep configuration revision and execution generation separate from stable channel identity. Caches and converter state must include those execution boundaries. If users need different conversion configurations concurrently, expose distinct converted channel definitions with distinct IDs.

Keep real topic names in `MessageEvent.topic`. Preserve output channel identity, schema, timestamps, and input provenance in converted events. Panel rendering must not mutate shared events.

### Subscription processing

Resolve converted-channel subscriptions into native input dependencies centrally. Merge those dependencies with native subscriptions before reading the source.

The runtime processes the required input and publishes converted events before subscriber-specific projection, sampling, or message-path filtering. Request complete converter inputs unless a converter explicitly declares narrower requirements.

Deduplicate overlapping subscription dependencies. Opening another panel must attach a subscriber to the existing execution rather than independently invoke the converter.

Unsubscribing the last consumer releases the channel's event cache. React remounts must not reset a cache still used by another consumer. Reactivating a released channel uses the registered callback to convert currently delivered messages without replaying historical inputs.

### Callback ownership

Keep the existing public converter callback and registration contract. Activation and captured state remain owned by the extension.

The callback can capture mutable state in a closure. Playback, preload, historical reads, and different channels can call the same callback. Separate settings and event caches do not isolate that closure, matching the existing interface's limitation.

Do not add factories, disposal hooks, or extension reactivation to this refactor. Independent stateful execution is a separate capability.

Source replacement, conversion-setting changes, relevant global-variable changes, and extension replacement invalidate runtime event caches. They do not reset callback closure state. Seeking preserves the registered callback and clears subscriber snapshots while notifying consumers of the timeline discontinuity.

### Conversion settings

Separate settings by their effect:

- Settings that change emitted messages belong to the converted channel and apply to every subscriber.
- Settings that change presentation remain panel-specific.

Converter execution must not receive a consuming panel's configuration or panel type. Converter defaults and validation belong to its channel definition. Panels can expose an editor for shared conversion settings, but must make the shared effect clear.

Preserve old-layout import. Migrate equivalent conversion settings into one channel definition. If panels contain conflicting conversion settings, preserve both through explicit channel variants or require the user to resolve the conflict. Do not silently choose one panel's settings.

Older-version export compatibility is not required, consistent with the earlier migration decision.

### Playback, seeking, and historical reads

Use the registered callbacks for current playback, preload, backfill, and range reads. Keep their event caches separate while preserving the existing callback state contract.

Reuse cached converted events when their source, channel definition, configuration revision, and execution context match. Historical reads that need new processing call the registered callback; stateful callbacks retain their existing shared-state limitation.

A stateful range query can require inputs before the requested range. Reconstruct from the source start or a valid checkpoint, then return the requested interval. If reconstruction is unavailable, report that limitation instead of returning an apparently complete result.

Playback and seeking preserve the previous conversion semantics: the registered callback processes whichever messages the source delivers. A newly attached subscriber receives the latest batch, not a reconstructed scene. Generic delta outputs can therefore omit earlier scene state, and a stateful converter can retain state from the previous timeline position after seeking. Historical reconstruction would require a separate, explicit capability.

Sampling must preserve converter input requirements and output semantics. Arbitrarily retaining the latest SceneUpdate can discard deletions. Existing converter sampling opt-ins need review against the new execution contract.

## Implementation sequence

Implement and validate each stage before moving to the next. Use focused commits that describe behavior without review issue numbers.

1. **Reproduce and define the contract.** Create one focused stateful SceneUpdate fixture. Compare 3D alone with 3D plus Raw Messages. Record converter calls, output order, and entity state. Confirm how the affected extension stores history.
2. **Settle the shared boundary.** Specify the channel definition, cache invalidation, and subscription dependency mapping while preserving the converter callback API. Choose the integration point relative to user-script outputs and aliases. Preserve source-independent behavior for both files and live sources.
3. **Create the shared runtime.** Add ordered input processing, shared output delivery, lifecycle ownership, and dependency aggregation. Keep conversion out of React render callbacks. Establish invalidation and error reporting at this boundary.
4. **Move 3D and Raw Messages together.** Make both consume shared converted events. Remove their direct converter invocation paths. Preserve exact channel selection, filtered history, custom comparisons, and per-panel presentation settings.
5. **Move preload and historical reads.** Route preload, backfill, and range access through the runtime with separate event caches and shared registered callbacks. Remove remaining consumer-local conversion calls.
6. **Migrate conversion settings.** Introduce shared configuration ownership and old-layout import. Preserve conflicting configurations explicitly. Complete this migration before releasing the shared execution path.
7. **Remove obsolete mechanisms and document the contract.** Delete panel-specific conversion configuration plumbing and redundant conversion caches. Document extension migration, lifecycle behavior, and the distinction between shared conversion settings and panel presentation settings.

Stages 3 through 6 can require coordinated changes. Do not release an intermediate state where one consumer uses shared execution while another still invokes the same stateful callback independently.

## Acceptance checks

Use focused tests around the changed runtime and one representative UI scenario. Broaden validation when a changed contract requires it. This plan does not call for recurring audits or audit artifacts.

- 3D receives identical additions and deletions with Raw Messages closed, open, filtered, or switched between channels.
- Two subscribers cause one conversion per input in the active execution. Removing either subscriber leaves the other stream unchanged.
- Rerenders and filter edits do not invoke converters again.
- Different channels that use the same converter retain separate identities, settings, and event caches.
- Different conversion configurations produce explicitly distinct channels.
- Seeking preserves the registered callback and converts only delivered backfill messages, without historical reads. Conversion-setting changes invalidate cached outputs.
- Historical results are not published to active playback subscribers. Callback closure state is not isolated.
- A subscriber attached after playback starts receives the latest retained batch without causing historical replay or resetting another subscriber's converter.
- SceneUpdate deletions survive applicable batching, sampling, and preload paths.
- Exact channel selection, ambiguous legacy selections, old-layout import, and independent presentation settings retain their intended behavior.
- Converter failures produce shared channel diagnostics without affecting unrelated channels.

## Decisions to resolve before implementation

- The exact integration boundary relative to user scripts, aliases, player progress, and cache ownership.
- Independent stateful executions, if requested later; this refactor preserves the existing callback interface.
- The persisted home of shared conversion settings and representation of explicitly configured channel variants.
- Any future opt-in reconstruction capability for stateful seeking and late subscriber attachment. Automatic playback reconstruction is excluded.
- The execution and invalidation rules for converters that depend on global variables.
- Whether converter chaining is already required. Avoid adding arbitrary conversion graphs to the first implementation without a concrete use case.
