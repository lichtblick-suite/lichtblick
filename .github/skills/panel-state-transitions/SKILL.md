---
name: "panel-state-transitions"
description: "StateTransitions panel: discrete state timelines from message paths, range subscription with 250ms batch flush (useDecodedMessageRange), range-vs-current-frame data selection, messagesToDataset segment/label/color building, and the shared TimeBasedChart (worker Chart.js, downsampleStates, sync, zoom). Use when debugging state timeline display, missing/gray '[...]' segments, colors/labels, seek-on-click or sync, or when editing packages/suite-base/src/panels/StateTransitions/** or packages/suite-base/src/components/TimeBasedChart/**."
---

# Panel State Transitions Skill

A timeline visualization for discrete state changes extracted from messages. It is a built-in panel
using `Panel()` and internal hooks (not `PanelExtensionAdapter`).

## Architecture

```
StateTransitions (index.tsx, wrapped in Panel())
    │
    ├── useDecodedMessageRange   (range subscription per topic, 250ms batch flush)
    ├── useMessagesByPath        (current frame — only when there is no range data)
    ├── useStateTransitionsData  (paths → one dataset per path for range + one for current)
    │       └── messagesToDataset (messages → ChartDataset, perf-critical)
    ├── useChartScalesAndBounds / useStateTransitionsTime / useStateTransitionsDeltaMode
    └── TimeBasedChart (components/TimeBasedChart — Chart.js in a worker, downsampleStates)
```

## Structure

```
panels/StateTransitions/
├── index.tsx                       # panel, TimeBasedChart usage, onClick seek, Panel() export
├── messagesToDataset.ts            # message → Chart.js dataset (perf-critical)
├── PathLegend.tsx                  # per-row legend / path editing
├── types.ts                        # StateTransitionConfig, StateTransitionPath, MessageDatasetArgs
├── shared.ts, positiveModulo.ts, openSiblingStateTransitionsPanel.ts
└── hooks/
    ├── useDecodedMessageRange.ts   # range subscription, 250ms batch flush
    ├── useStateTransitionsData.ts  # builds datasets for every path
    ├── useChartScalesAndBounds.ts  # x/y scales, data bounds, width (debounced resize)
    ├── useStateTransitionsTime.ts  # start/current/end time from the MessagePipeline
    ├── useStateTransitionsDeltaMode.ts # measure (delta) mode
    ├── usePanelSettings.ts         # settings tree (memoizeWeak node builders)
    ├── useMessagePathDropConfig.ts # drag-and-drop message paths
    └── constants.ts                # ROW_SPACING, ROW_MARGIN, DEFAULT_X_END_TIME
```

All paths are relative to `packages/suite-base/src/panels/StateTransitions/`.

## Data Flow

1. User configures message paths (e.g. `/robot/state.mode`); topics are derived with
   `parseMessagePath()` (results are cached per path string in `@lichtblick/message-path`)
2. `useDecodedMessageRange(topics, pathStrings)` calls `useSubscribeMessageRange()` per topic and
   decodes paths with `useDecodeMessagePathsForMessagesByTopic`
3. Batches accumulate and are flushed to React state at most every 250ms; a final flush runs when
   the iterator completes
4. If any range data exists, current-frame subscriptions are skipped entirely
   (`useMessagesByPath(EMPTY_PATHS)`); otherwise current-frame items are used
5. `useStateTransitionsData` builds, per path, one dataset from range blocks and (if present) one
   from current-frame items; row `y = -(pathIndex + 1) * ROW_SPACING`
6. `TimeBasedChart` renders the rows; clicking seeks (`seekPlayback`) or sets delta markers in
   measure mode

## messagesToDataset (Performance Critical)

```typescript
function messagesToDataset(args: MessageDatasetArgs): ChartDataset {
  const { path, startTime, y, blocks, showPoints } = args;
  // One dataset per call; all states share it, with per-point label/color.
  // for each message in blocks:
  //   timestamp via getTimestampForMessageEvent(msg, path.timestampMethod); x = seconds since start
  //   value must be a single queried item (extractQueriedData)
  //   value === null      → push last datum + { x, y: NaN } (gap), reset segment
  //   invalid value       → skip (valid: non-NaN number, string, bigint, boolean)
  //   value changed       → push datum with label (createLabel) and labelColor (getColor)
  //   same value          → only push when showPoints; otherwise remember as lastDatum
  // finally push lastDatum so the last state extends to its final timestamp
}
```

- `getColor(value)`: `stringHash` for strings, `Math.round(Number(value))` otherwise, modulo the
  `expandedLineColors` palette
- `createLabel(constantName, value)`: `"CONSTANT (value)"` when a message-definition constant matches
- Paths that resolve to arrays are flagged (`datasetContainsArray`) and reported in path state
- Runs over every message on each update — keep it allocation-light

## 250ms Batch Flush

`useDecodedMessageRange`:
- Appends each batch to `accumulatedRef.current[topic]`
- Schedules one `setTimeout(..., 250)` if none is pending; the timeout copies the accumulated
  object into state
- Prevents a React re-render per batch — critical for topics with thousands of preloaded messages
- New range iterator for a topic resets that topic's data; removed topics are cancelled and deleted

## TimeBasedChart

`packages/suite-base/src/components/TimeBasedChart/` — StateTransitions is the only panel that
renders the `TimeBasedChart` component (Plot reuses its `downsample.ts` and types but has its own
renderer):
- Renders via `components/Chart` — Chart.js in Web Workers (`WebWorkerManager`, up to 4 workers)
  with OffscreenCanvas when supported
- `useDownsampler` → `Downsampler` → `downsampleStates()` with `MAX_POINTS / numDatasets` per
  dataset; intervals with multiple transitions render as a gray `"[...]"` point
- Zoom/pan via `@lichtblick/chartjs-plugin-zoom`; `isSynced` (default `true` for this panel) shares
  X bounds with other synced charts; `xAxisIsPlaybackTime` syncs the hover cursor
- Time on the X-axis (seconds since start), one row per path on the Y-axis

## Performance Notes

- 250ms batch flush prevents render storms from high-frequency messages
- With range data present, current-frame decoding is skipped
- `messagesToDataset` is `O(n)` per path over all range messages — chart-side `downsampleStates`
  bounds what is drawn, not what is processed
- Message-path parsing is cached (nearley grammar not re-run for known paths)
- Settings nodes are memoized with `memoizeWeak`

## Related Skills
- Message-path syntax and extraction: [message-path](../message-path/SKILL.md)
- Range subscriptions and the block cache: [caching-internals](../caching-internals/SKILL.md)
- Panel hooks / `useSubscribeMessageRange`: [panel-extension-api](../panel-extension-api/SKILL.md)
- Dataset/large-range profiling: [performance](../performance/SKILL.md)
