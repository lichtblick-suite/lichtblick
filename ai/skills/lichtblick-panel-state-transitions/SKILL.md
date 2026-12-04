---
name: lichtblick-panel-state-transitions
description: "Use when working on the StateTransitions panel in the Lichtblick monorepo (`packages/suite-base/src/panels/StateTransitions/`): discrete state timelines drawn with the shared `TimeBasedChart`, segment building in `messagesToDataset`, message-path extraction, the preloaded-range subscription in `useDecodedMessageRange` with its 250ms batch flush, and the block plus currentFrame merge in `useStateTransitionsData`."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
user-invocable: false
---

# State Transitions panel

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

A timeline visualization for discrete state changes extracted from messages.

## Architecture

```text
PanelExtensionAdapter
    │
    ▼
StateTransitions Panel (index.tsx)
    │
    ├── TimeBasedChart (shared chart component)
    ├── useStateTransitionsData (merges blocks + currentFrame)
    ├── useDecodedMessageRange (range subscription, 250ms batch flush)
    └── messagesToDataset (message → ChartDataset conversion)
```

## Core components

All files live in `packages/suite-base/src/panels/StateTransitions/`:

| File | Role |
|------|------|
| `index.tsx` | Main panel, TimeBasedChart usage, message-path config |
| `messagesToDataset.ts` | Converts messages to Chart.js datasets (perf-critical) |
| `hooks/useDecodedMessageRange.ts` | Subscribes to preloaded range data with 250ms batch flush |
| `hooks/useStateTransitionsData.ts` | Merges preloaded blocks + current frame into datasets |

## Data flow

1. User configures message paths (e.g. `/robot/state.mode`)
2. `useDecodedMessageRange` subscribes to preloaded blocks for those paths
3. Messages arrive in batches (250ms flush interval)
4. `messagesToDataset` extracts discrete values and builds chart segments
5. `useStateTransitionsData` merges block data with live current-frame data
6. `TimeBasedChart` renders colored segments on a timeline

## messagesToDataset (performance critical)

```typescript
// Converts array of messages into ChartDataset segments
// Each segment = one state value (colored bar on timeline)
function messagesToDataset(messages: MessageEvent[], path: MessagePath): ChartDataset {
  // Iterates all messages, extracts value at path
  // Creates segment boundaries at state change points
  // Returns { data: [{x: startTime, x2: endTime, y: stateLabel}] }
}
```

This function runs on every data update — it must stay fast for large datasets.

## 250ms batch flush

`useDecodedMessageRange` uses a debounced flush:

- Accumulates incoming messages for 250ms
- Then triggers a single state update with the full batch
- Prevents a React re-render on every individual message
- Critical for topics with thousands of messages in the preloaded range

## TimeBasedChart

Shared chart component (also used by other panels):

- Renders time on the X-axis, discrete values on the Y-axis
- Supports multiple series (multiple paths = multiple rows)
- Zoom/pan synchronized with global playback time
- Colored segments represent different state values

## Performance considerations

1. **Batch flush (250ms)**: prevents render storms from high-frequency messages
2. **messagesToDataset loop**: `O(n)` per path, since it must iterate every message — keep `n` bounded via downsampling if needed
3. **Block + currentFrame merge**: must avoid re-processing already-processed blocks
4. **Message-path extraction**: uses cached path parsing (nearley grammar not re-parsed)

## Key files

- `packages/suite-base/src/panels/StateTransitions/index.tsx`
- `packages/suite-base/src/panels/StateTransitions/messagesToDataset.ts`
- `packages/suite-base/src/panels/StateTransitions/hooks/useDecodedMessageRange.ts`
- `packages/suite-base/src/panels/StateTransitions/hooks/useStateTransitionsData.ts`

## Related skills

- `lichtblick-message-path` — message-path syntax and topic data extraction
- `lichtblick-performance` — dataset building and large-range rendering performance
- `lichtblick-panel-extension-api` — `PanelExtensionAdapter` and the panel API that hosts the StateTransitions panel
