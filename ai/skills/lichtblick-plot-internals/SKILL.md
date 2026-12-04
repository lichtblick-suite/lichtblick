---
name: lichtblick-plot-internals
description: "Use when working on the Plot panel in the Lichtblick monorepo (`packages/suite-base/src/panels/Plot/`): `PlotCoordinator`, `TimestampDatasetsBuilder`, `IndexDatasetsBuilder`, `CustomDatasetsBuilder`, `CurrentCustomDatasetsBuilder`, the Chart.js `ChartRenderer` worker on an OffscreenCanvas, the 50k `MAX_CURRENT_DATUMS_PER_SERIES` cap and downsampling, `subscribeMessageRange` history loading, scales, zoom/pan and hover. Covers time-series data extraction, dataset accumulation and chart performance."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
user-invocable: false
---

# Plot panel internals

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

The Plot panel (`packages/suite-base/src/panels/Plot/`) is a high-performance time-series chart built on
Chart.js with Worker-based rendering. Paths below are relative to that directory unless noted otherwise.

## Architecture

```text
PlotPanel (React)
    │
    ▼
PlotCoordinator (orchestrates builders + renderer)
    │
    ├── TimestampDatasetsBuilder (main thread API)
    │       │
    │       ▼ (Comlink)
    │   TimestampDatasetsBuilderImpl.worker (Worker — time-series with history)
    │
    ├── IndexDatasetsBuilder (main thread only — current frame, index X-axis)
    │
    ├── CustomDatasetsBuilder (main thread API)
    │       │
    │       ▼ (Comlink)
    │   CustomDatasetsBuilderImpl.worker (Worker — custom X-axis with history)
    │
    ├── CurrentCustomDatasetsBuilder (main thread only — current frame, custom X-axis)
    │
    └── OffscreenCanvasRenderer (main thread API)
            │
            ▼ (Comlink)
        ChartRenderer.worker (Worker — Chart.js + OffscreenCanvas)
```

Only one builder is active per panel. `hooks/usePlotDataHandling.ts` creates it from `config.xAxisVal`
(`"timestamp"` → `TimestampDatasetsBuilder`, `"index"` → `IndexDatasetsBuilder`, `"custom"` →
`CustomDatasetsBuilder`, `"currentCustom"` → `CurrentCustomDatasetsBuilder`), `hooks/useRenderer.ts` creates
the `OffscreenCanvasRenderer`, and `Plot.tsx` wires both into
`new PlotCoordinator(renderer, datasetsBuilder, subscribeMessageRange)`.

## Core components

| File | Role |
|------|------|
| `Plot.tsx` | Panel component: creates the coordinator, feeds player state, observes resize |
| `PlotCoordinator.ts` | Coordinates the builder and renderer communication |
| `builders/IDatasetsBuilder.ts` | Shared builder interface |
| `builders/TimestampDatasetsBuilder.ts` | Main-thread facade for timestamp-based data |
| `builders/TimestampDatasetsBuilderImpl.ts` | Worker-side dataset construction (50k cap) |
| `builders/IndexDatasetsBuilder.ts` | Current-frame array-index builder (no worker) |
| `builders/CustomDatasetsBuilder.ts` | Main-thread facade for custom X-axis data (with history) |
| `builders/CurrentCustomDatasetsBuilder.ts` | Current-frame-only custom X-axis builder (no worker) |
| `builders/utils.ts` | Shared builder utilities; defines `MAX_CURRENT_DATUMS_PER_SERIES` |
| `OffscreenCanvasRenderer.ts` | Main-thread facade for Chart.js rendering |
| `ChartRenderer.worker.ts` | Worker-side Chart.js instance + OffscreenCanvas |
| `ChartRenderer.ts` | The `ChartRenderer` class running inside the Worker |
| `hooks/usePlotDataHandling.ts` | Picks the builder from `xAxisVal`, sets the X path |
| `hooks/useSubscriptions.ts` | MessagePipeline subscriptions for the configured paths |
| `utils/getChartOptions.ts` | Chart.js options (linear `x` and `y` scales) |

## Builders

All builders implement `IDatasetsBuilder`: `handlePlayerState()`, `setSeries()`, `getViewportDatasets()`,
`getCsvData()`, plus the optional `handleMessageRange(messages: MessageEvent[], { isReset }, startTime)` and
`getXTopic(): string | undefined`. The builder is selected based on the configured X-axis type (`xAxisVal`) —
in `hooks/usePlotDataHandling.ts`, not in `PlotCoordinator`.

### TimestampDatasetsBuilder

- **X-axis:** elapsed time in seconds from start time (`receiveTime` or `headerStamp` — user-selectable),
  computed as `toSec(subtractTime(timestamp, startTime))`.
- **Data accumulation:** yes — accumulates both full (historical, via `handleMessageRange`) and current-frame
  data. A NaN discontinuity is inserted between the two to avoid a connecting line.
- **Worker:** yes — dataset construction runs in `TimestampDatasetsBuilderImpl.worker`. Message-path extraction
  (`simpleGetMessagePathDataItems`) runs in the main-thread facade, which queues `UpdateDataAction`s and sends
  them with `applyActions()` on the next `getViewportDatasets()` call.
- **Point cap:** `MAX_CURRENT_DATUMS_PER_SERIES = 50_000` per series in the current-frame buffer.
- **Downsampling:** `downsampleTimeseries()` (line plots, preserves shape) or `downsampleScatter()`
  (scatter-only, culls off-screen points).
- **Unique capabilities:**
  - Only builder that supports the `derivative` modifier (computes dy/dx per point; first datum is always dropped).
  - Supports all other math modifiers (`MATH_FUNCTIONS` in `constants.ts`): `abs`, `acos`, `asin`, `atan`,
    `ceil`, `cos`, `log`, `log1p`, `log2`, `log10`, `round`, `sign`, `sin`, `sqrt`, `tan`, `trunc`
    (`IndexDatasetsBuilder` applies them too).
  - Distinguishes range-sourced from current-frame data: preloaded (bag/file) data comes in via range
    subscriptions — including user-script output topics, which `UserScriptPlayer` serves through virtual batch
    iterators. Players whose `getBatchIterator()` returns `undefined` (`Ros1Player`, `RosbridgePlayer`,
    `FoxgloveWebSocketPlayer`, `VelodynePlayer`) only provide current-frame data.
- **Use when:** the user wants a classic time-series chart — sensor values, performance metrics, or any data
  evolving over time.

### IndexDatasetsBuilder

- **X-axis:** array index (0, 1, 2, …).
- **Data accumulation:** no — processes only the latest message per topic from the current frame.
- **Worker:** no — runs entirely on the main thread.
- **Point cap:** none (assumes a single message produces a reasonable number of array entries).
- **Downsampling:** none.
- **Unique capabilities:**
  - Simplest builder; replaces its entire dataset on each new frame.
  - Designed for message paths that return arrays (`float64[] sensor_readings`, `geometry_msgs/Vector3[]`, etc.).
  - Does not implement `handleMessageRange` — no historical accumulation.
- **Use when:** the user wants to plot the values of an array field as a positional/scatter plot and time is
  irrelevant.

### CustomDatasetsBuilder

- **X-axis:** values extracted from a user-specified message path (`xPath`) — e.g., `imu.temperature`.
- **Data accumulation:** yes — accumulates full (historical) and current-frame data for both X and Y topics.
- **Worker:** yes — dataset construction runs in `CustomDatasetsBuilderImpl.worker`.
- **Point cap:** `MAX_CURRENT_DATUMS_PER_SERIES = 50_000` for both X and Y buffers independently.
- **Downsampling:** `downsampleScatter()` for scatter/non-line plots.
- **Unique capabilities:**
  - Only builder implementing `getXTopic()` — signals `PlotCoordinator` to subscribe to a second topic for
    X-axis values.
  - Pairs X and Y values **by position index**: `(xValues[i], yValues[i])`. Reports
    `pathsWithMismatchedDataLengths` when array lengths differ.
  - X-path change clears all accumulated X and Y data automatically.
  - Tracks X bounds separately (`#xCurrentBounds`, `#xFullBounds`) to correctly size the x-axis.
- **Use when:** both axes are data-driven and not tied to time — e.g., altitude vs. velocity, temperature vs.
  humidity.

### CurrentCustomDatasetsBuilder

- **X-axis:** values extracted from a user-specified `xPath`, current frame only.
- **Data accumulation:** no — discards previous frame data on each update.
- **Worker:** no — runs entirely on the main thread.
- **Point cap:** none (single message assumed).
- **Downsampling:** none.
- **Unique capabilities:**
  - Lightweight alternative to `CustomDatasetsBuilder` when preloading is not needed.
  - Same mismatch detection as `CustomDatasetsBuilder` (`pathsWithMismatchedDataLengths`).
  - Cleared entirely when `xPath` changes.
- **Use when:** the user needs a live custom-axis scatter plot without historical accumulation (real-time HUD
  plots).

## Data flow

1. **Messages arrive**: current-frame messages via the MessagePipeline, full history via range-iterator batches
   (`subscribeMessageRange`)
2. **PlotCoordinator** forwards player state (`handlePlayerState()`) and range batches (`handleMessageRange()`)
   to the single active builder
3. **Builder facade** extracts numeric values using message-path on the main thread; the **builder Worker**
   accumulates them, downsamples to the viewport and builds datasets
4. **Renderer Worker** receives datasets, renders Chart.js to OffscreenCanvas
5. **Canvas visible** on screen (its control was transferred to the Worker)

## Data subscriptions and `subscribeMessageRange`

- **Current frame**: `hooks/useSubscriptions.ts` calls the MessagePipeline `setSubscriptions()` for every
  configured path (plus `xAxisPath` in `custom`/`currentCustom` mode). The preload type is `partial` for
  `index`/`currentCustom` (latest message only) and `full` otherwise.
- **Full history**: `Plot.tsx` gets `subscribeMessageRange` from `useSubscribeMessageRange()`
  (`components/PanelExtensionAdapter/useSubscribeMessageRange.ts`, the logic behind the extension API's
  `unstable_subscribeMessageRange`, backed by the player's `getBatchIterator()`). `PlotCoordinator.subscribeTopicRanges()`
  opens one range subscription per topic used by the series, plus the builder's `getXTopic()`:

```typescript
const cancel = this.subscribeMessageRange({
  topic,
  onNewRangeIterator: async (batchIterator) => {
    let isReset = true;
    for await (const batch of batchIterator) {
      handleMessageRange(batch, { isReset }, startTime); // the builder's handleMessageRange
      isReset = false;
      this.queueDispatchDownsample();
    }
  },
});
```

- Only builders that implement `handleMessageRange` (`TimestampDatasetsBuilder`, `CustomDatasetsBuilder`) get
  range subscriptions. Subscriptions are cancelled when their topic is no longer used, re-created when the
  series keys change, invalidated when a topic object changes (e.g. user-script source updated), and all
  cancelled by `destroy()`.

### Range source flag

```typescript
#hasRangeSource: boolean; // TimestampDatasetsBuilder and CustomDatasetsBuilder (main-thread facades)
// true = preloaded data available (full time range from range batches, not blocks)
// false = only current-frame data (live or non-preloading mode)
```

When `#hasRangeSource` is true (set by the first `handleMessageRange()` call):

- Builder receives the full history (historical) in range batches
- `handlePlayerState()` no longer extracts current-frame messages; when appending current data, the Worker
  also drops items at or before the last full-data x value
- Datasets represent full recording, not just visible window (the timestamp builder's `handlePlayerState()`
  reports the range `0 … endTime - startTime` in seconds)

## PlotCoordinator responsibilities

- Receives the builder and the `OffscreenCanvasRenderer` (it does not create them; Workers are owned by those facades)
- Forwards player state and config (`handleConfig()` → `setSeries()`) to the single active builder — there is
  no per-path routing between builders
- Manages range subscriptions and feeds their batches to the builder, whose `#hasRangeSource` flag switches it
  from current-frame to preloaded data
- Handles panel resize: the `ResizeObserver` in `Plot.tsx` calls `setSize()`, which updates the renderer
  Worker (`UpdateAction.size`) and re-downsamples
- Debounces work (`queueDispatchRender`, `queueDispatchDownsample`, `queueDatasetsRender`)
- Forwards zoom/pan input (`addInteractionEvent()`, `setZoomMode()`), bounds (`setGlobalBounds()`,
  `resetBounds()`), CSV export (`getCsvData()`) and legend values (`currentValuesChanged` event)
- Hover interactions (`getElementsAtPixel()`) go straight to the renderer from `hooks/usePlotInteractionHandlers.ts`
  and `hooks/useDeltaMeasureMode.ts`, not through the coordinator

## Chart.js worker architecture

### ChartRenderer.worker.ts

```typescript
// Worker-side: owns the Chart.js instance
const fontLoaded = loadDefaultFont(); // Fetches font file via fetch()
Chart.register(LineElement, PointElement, LineController, ScatterController, CategoryScale,
  LinearScale, TimeScale, TimeSeriesScale, Filler, Tooltip, AnnotationPlugin);

Comlink.expose({
  async init(args: InitArgs): Promise<ChartRenderer> {
    await fontLoaded;  // Wait for fonts before first render
    return Comlink.proxy(new ChartRenderer(args));
  }
});
```

### ChartRenderer class

- Owns a single `Chart` instance (Chart.js) — a `scatter` chart on the transferred OffscreenCanvas
- Receives `UpdateAction` messages from main thread
- Returns `Bounds` (data range) and `HoverElement[]` (interaction)
- Manages scales, datasets, annotations all within the Worker

### OffscreenCanvas rendering

```typescript
// hooks/useRenderer.ts — canvas transferred once at init
const offscreenCanvas = canvas.transferControlToOffscreen();
new OffscreenCanvasRenderer(offscreenCanvas, theme);

// All Chart.js operations happen in the Worker
await renderer.update(action);     // Update options/scales
await renderer.updateDatasets(ds); // Push new data
```

The constructor sends the canvas to `ChartRenderer.worker` with `Comlink.transfer(…, [canvas])`, together with
`devicePixelRatio` and the theme colors.

### Font loading

Worker must load fonts before rendering (no DOM access): `loadDefaultFont()` (`panels/shared/loadFont.ts`)
fetches the IBM Plex Mono font and adds it to the Worker's font set. Every new `ChartRenderer` awaits
`fontLoaded` before creating the Chart instance.

## Dataset building

### TimestampDatasetsBuilderImpl (Worker)

```typescript
// Main thread (TimestampDatasetsBuilder): Extract numeric values using message-path logic
// (simpleGetMessagePathDataItems) and queue UpdateDataAction[] until getViewportDatasets()

// Worker
class TimestampDatasetsBuilderImpl {
  #seriesByKey = new Map<SeriesConfigKey, Series>(); // Series = { config, full: FullDatum[], current: FullDatum[] }

  // Called via Comlink with the queued actions:
  // update-series-config | reset-full | reset-current | append-full | append-current
  applyActions(actions: UpdateDataAction[]): void {
    // Append to the per-series full/current arrays
    // Enforce the 50,000-datum accumulation cap (MAX_CURRENT_DATUMS_PER_SERIES) on current data
  }

  // Returns datasets for the viewport: derivative, NaN gap between full and current data,
  // downsampling to MAX_POINTS / numSeries
  getViewportDatasets(viewport: Viewport): Dataset[];

  getCsvData(): CsvDataset[];
}
```

### Two distinct point caps

There are **two separate** constants — don't conflate them:

| Constant | Value | File | Purpose |
|----------|-------|------|---------|
| `MAX_CURRENT_DATUMS_PER_SERIES` | `50_000` | defined in `panels/Plot/builders/utils.ts`, enforced in `panels/Plot/builders/TimestampDatasetsBuilderImpl.ts` (also `CustomDatasetsBuilderImpl.ts`) | Accumulation cap for live/current data per series |
| `MAX_POINTS` | `5_000` | `components/TimeBasedChart/downsample.ts` | Target rendered points across **all** series combined |

- When current data exceeds `MAX_CURRENT_DATUMS_PER_SERIES`, the builder culls the oldest data via
  `splice`, dropping the overflow **plus an extra `MAX_CURRENT_DATUMS_PER_SERIES * 0.25`** so culling
  isn't triggered every single append. Culled points are discarded, not downsampled.
- The cap is per-series, not global — 10 series = up to 500k current points in total. It prevents Chart.js
  performance degradation with massive datasets; full (range) data is not limited by it.
- The per-series render budget is `MAX_POINTS / numSeries` — the 5,000 is shared across all signals.
  Series with fewer items than `min(viewport width, MAX_POINTS / numSeries)` are not downsampled;
  downsampled line series hide their points (`pointRadius = 0`).

### Downsampling algorithm (NOT LTTB)

Downsampling (`components/TimeBasedChart/downsample.ts`) is a **custom stateful pixel-interval
min/max bucketing**, not LTTB:

1. The viewport is divided into intervals sized by `MINIMUM_PIXEL_DISTANCE = 3` pixels
2. Each interval emits up to `POINTS_PER_INTERVAL = 4` points: first, last, min, and max
   (`intFirst`, `intLast`, `intMin`, `intMax`)
3. State (`DownsampleState`) is carried across batches via a `cursor` so streaming data downsamples
   incrementally without reprocessing consumed points
4. Re-triggered when the viewport/zoom changes (interval sizing depends on pixel bounds)

## Scale management

### X axis

- A Chart.js `linear` scale (`utils/getChartOptions.ts`). `TimeScale`/`TimeSeriesScale` are registered in the
  Worker but not used, and no date adapter such as `chartjs-adapter-luxon` is installed
- Timestamp plots use seconds since the player start time, so nanosecond `Time` values are converted on the
  main thread before they reach Chart.js
- Zoom/pan interactions update visible time range

### Y axis

- Auto-scaling based on visible data range
- A single `y` scale — `ChartRenderer` only supports `x` and `y` scales, so there is no per-series left/right axis
- Manual bounds via panel settings (`minYValue`/`maxYValue`, `minXValue`/`maxXValue` → `UpdateAction.yBounds`
  and `xBounds`)

## Interaction handling

### Hover/tooltip

```typescript
// Main thread asks Worker for elements at mouse position (hooks/usePlotInteractionHandlers.ts)
const elements = await renderer.getElementsAtPixel({ x, y });
// Returns HoverElement[] ({ configIndex, data }): series index + datum (x, y, value) — used for tooltip rendering
```

### Zoom/pan

- Handled via `@lichtblick/chartjs-plugin-zoom` (`ZoomPlugin`, wired in `ChartRenderer.ts` through a fake DOM
  node because the Worker has no DOM); `chartjs-plugin-annotation` is only used for reference lines
- Zoom: scroll wheel → `addInteractionEvent()` → `UpdateAction.interactionEvents` → new bounds → PlotCoordinator
  requests new viewport datasets from the builder (re-downsample)
- Pan: drag (`panstart`/`panmove`/`panend` from `hooks/usePanning.ts`) → same flow
- Zoom mode `x`, `y` or `xy` via `setZoomMode()`

## Performance

1. **Worker isolation**: Chart.js runs entirely in a Worker — no main thread blocking. There are three Worker
   types (`TimestampDatasetsBuilderImpl.worker`, `CustomDatasetsBuilderImpl.worker`, `ChartRenderer.worker`);
   a panel runs at most one builder Worker plus the renderer Worker, and message-path extraction stays on
   the main thread
2. **50k cap**: Prevents Chart.js from processing unbounded datasets
3. **OffscreenCanvas**: Rendering doesn't block main thread; canvas operations don't trigger main-thread
   compositing
4. **Incremental updates**: Only new messages processed, not full re-build
5. **Batch updates**: Multiple dataset changes coalesced into single `chart.update()`
6. **Lazy rendering**: Chart only re-renders when data or options actually change
7. **Transfers**: only the OffscreenCanvas is transferred; dataset arrays and actions are structured-cloned
   on every Comlink call
8. **FinalizationRegistry**: Workers are cleaned up if the owning facade (`TimestampDatasetsBuilder`,
   `CustomDatasetsBuilder`, `OffscreenCanvasRenderer`) is GC'd
9. **Memory**: 50k cap × ~32 bytes/point × N series = bounded memory for current-frame data

## Key files

- `packages/suite-base/src/panels/Plot/Plot.tsx`
- `packages/suite-base/src/panels/Plot/PlotCoordinator.ts`
- `packages/suite-base/src/panels/Plot/builders/IDatasetsBuilder.ts` — shared interface
- `packages/suite-base/src/panels/Plot/builders/TimestampDatasetsBuilder.ts`
- `packages/suite-base/src/panels/Plot/builders/TimestampDatasetsBuilderImpl.ts`
- `packages/suite-base/src/panels/Plot/builders/IndexDatasetsBuilder.ts`
- `packages/suite-base/src/panels/Plot/builders/CustomDatasetsBuilder.ts`
- `packages/suite-base/src/panels/Plot/builders/CustomDatasetsBuilderImpl.ts`
- `packages/suite-base/src/panels/Plot/builders/CurrentCustomDatasetsBuilder.ts`
- `packages/suite-base/src/panels/Plot/builders/utils.ts` — shared builder utilities
- `packages/suite-base/src/panels/Plot/OffscreenCanvasRenderer.ts`
- `packages/suite-base/src/panels/Plot/ChartRenderer.worker.ts`
- `packages/suite-base/src/panels/Plot/ChartRenderer.ts`
- `packages/suite-base/src/panels/Plot/hooks/usePlotDataHandling.ts`
- `packages/suite-base/src/panels/Plot/hooks/useSubscriptions.ts`
- `packages/suite-base/src/components/TimeBasedChart/downsample.ts`
- `packages/suite-base/src/components/PanelExtensionAdapter/useSubscribeMessageRange.ts`

## Common pitfalls

- Do not describe the downsampling as LTTB / "Largest-Triangle-Three-Buckets". It is interval min/max
  decimation keyed on pixel distance, and the 50k cap culls the oldest data rather than downsampling it.
- Do not conflate `MAX_CURRENT_DATUMS_PER_SERIES` (accumulation, per series) with `MAX_POINTS` (rendering,
  shared by all series).
- Changing `xAxisVal` creates a new builder (a new Worker for timestamp/custom) and therefore a new
  `PlotCoordinator`.
- Once a builder has a range source it ignores current-frame messages, so file-source data must arrive through
  the range subscription.

## Related skills

- `lichtblick-message-path` — message-path syntax and topic data extraction
- `lichtblick-web-workers` — Worker/Comlink patterns (OffscreenCanvas, datasets Workers, `FinalizationRegistry`)
- `lichtblick-performance` — chart rendering throughput and dataset-size profiling
- `lichtblick-panel-extension-api` — `useSubscribeMessageRange` and the panel extension bridge
- `lichtblick-caching-internals` — how range iterators and preloaded data are served
- `lichtblick-player-internals` — which players support `getBatchIterator()`
- `lichtblick-message-pipeline` — `setSubscriptions()` and preload types
