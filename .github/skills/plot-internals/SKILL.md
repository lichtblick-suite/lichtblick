---
name: "plot-internals"
description: "Plot panel internals: PlotCoordinator, the four datasets builders (Timestamp, Index, Custom, CurrentCustom) and their Workers, Chart.js rendering in a Worker via OffscreenCanvas, point caps, pixel-interval downsampling, range subscriptions, math modifiers/@derivative, zoom/pan/hover and CSV export. Use when debugging plot data, missing/culled points, downsampling, chart performance or interactions, or when editing packages/suite-base/src/panels/Plot/** or packages/suite-base/src/components/TimeBasedChart/downsample.ts."
---

# Plot Internals Skill

High-performance time-series chart built on Chart.js with Worker-based data building and
rendering. Paths below are relative to `packages/suite-base/src/panels/Plot/` unless absolute.

## Architecture

```
Plot.tsx (React)
    │  hooks/usePlotDataHandling.ts — picks the builder from config.xAxisVal
    ▼
PlotCoordinator (orchestrates builder + renderer)
    │
    ├── TimestampDatasetsBuilder (main-thread facade)
    │       └─(Comlink)→ TimestampDatasetsBuilderImpl.worker  (time series with history)
    ├── IndexDatasetsBuilder        (main thread — current frame, array-index X)
    ├── CustomDatasetsBuilder (main-thread facade)
    │       └─(Comlink)→ CustomDatasetsBuilderImpl.worker     (custom X with history)
    ├── CurrentCustomDatasetsBuilder (main thread — current frame, custom X)
    │
    └── OffscreenCanvasRenderer (main-thread facade)
            └─(Comlink)→ ChartRenderer.worker → ChartRenderer (Chart.js + OffscreenCanvas)
```

## Core Files

| File | Role |
|------|------|
| `Plot.tsx` | Panel component |
| `PlotCoordinator.ts` | Builder lifecycle, range subscriptions, debounced render/downsample dispatch, interactions |
| `hooks/usePlotDataHandling.ts` | Builder selection by `xAxisVal` |
| `hooks/useRenderer.ts` | `canvas.transferControlToOffscreen()` → `OffscreenCanvasRenderer` |
| `hooks/usePlotInteractionHandlers.ts`, `hooks/usePanning.ts` | Wheel/hover/reset and Hammer.js pan events forwarded to the coordinator |
| `builders/IDatasetsBuilder.ts` | Shared builder interface |
| `builders/TimestampDatasetsBuilder.ts` / `TimestampDatasetsBuilderImpl.ts` | Timestamp facade / worker-side datasets |
| `builders/CustomDatasetsBuilder.ts` / `CustomDatasetsBuilderImpl.ts` | Custom-X facade / worker-side datasets |
| `builders/IndexDatasetsBuilder.ts`, `builders/CurrentCustomDatasetsBuilder.ts` | Main-thread current-frame builders |
| `builders/utils.ts` | `MAX_CURRENT_DATUMS_PER_SERIES`, dataset styling, series config helpers |
| `OffscreenCanvasRenderer.ts` | Main-thread facade for the chart worker |
| `ChartRenderer.worker.ts` / `ChartRenderer.ts` | Worker entry / Chart.js owner |
| `constants.ts`, `utils/mathFunctions.ts` | `MATH_FUNCTIONS`, `mathFunctions` modifiers |
| `utils/getChartOptions.ts`, `utils/csv.ts` | Chart options (linear scales), CSV export |
| `packages/suite-base/src/components/TimeBasedChart/downsample.ts` | `MAX_POINTS`, `downsampleTimeseries`, `downsampleScatter` |

## Builders

All implement `IDatasetsBuilder`:

```typescript
interface IDatasetsBuilder {
  handlePlayerState(state): HandlePlayerStateResult | undefined;   // current-frame data
  handleMessageRange?(events, { isReset }, startTime): void;        // preloaded range data
  setSeries(series): void;
  getXTopic?(): string | undefined;                                // custom X only
  getViewportDatasets(viewport): Promise<GetViewportDatasetsResult>;
  getCsvData(): Promise<CsvDataset[]>;
}
```

Selected in `hooks/usePlotDataHandling.ts` by `config.xAxisVal`:

| `xAxisVal` | Builder | X-axis | History | Worker | Cap / downsampling |
|------------|---------|--------|---------|--------|--------------------|
| `"timestamp"` | `TimestampDatasetsBuilder` | seconds since start (`timestampMethod`: receive time or header stamp) | full (range) + current | yes | 50k current; `downsampleTimeseries` (lines) / `downsampleScatter` |
| `"index"` | `IndexDatasetsBuilder` | array index | latest message per topic only | no | none |
| `"custom"` | `CustomDatasetsBuilder` | values at `xAxisPath` | full + current for X and Y | yes | 50k each for X and Y; `downsampleScatter` |
| `"currentCustom"` | `CurrentCustomDatasetsBuilder` | values at `xAxisPath` | current frame only | no | none |

Builder notes:
- **Timestamp** — the only builder supporting `@derivative` (first datum always dropped).
  Current data is trimmed to after the last full datum and appended to full data.
  Use for classic time series.
- **Index** — replaces its dataset every frame; meant for array paths (`float64[]`,
  `Vector3[]`, …); no `handleMessageRange`.
- **Custom** — `getXTopic()` makes `PlotCoordinator` subscribe to the X topic too; pairs
  `(x[i], y[i])` by position and reports `pathsWithMismatchedDataLengths` when lengths differ;
  changing the X path resets X and Y data (`reset-full-x` / `reset-current-x`).
- **CurrentCustom** — lightweight live custom-axis scatter with the same mismatch reporting;
  cleared when `xPath` changes.
- Math modifiers (`@abs`, `@acos`, `@asin`, `@atan`, `@ceil`, `@cos`, `@log`, `@log1p`, `@log2`,
  `@log10`, `@round`, `@sign`, `@sin`, `@sqrt`, `@tan`, `@trunc` in `MATH_FUNCTIONS`, plus
  `@negative`, `@deg2rad`, `@rad2deg` added in `utils/mathFunctions.ts`) apply per value.
  Timestamp and Index builders look modifiers up in `MATH_FUNCTIONS`; Custom and CurrentCustom
  use `mathFunctions`.

### TimestampDatasetsBuilderImpl (Worker)

```typescript
class TimestampDatasetsBuilderImpl {
  applyActions(actions: UpdateDataAction[]): void;
  // action.type: "reset-current" | "reset-full" | "append-current" | "append-full"
  //              | "update-series-config"
  getViewportDatasets(viewport: Viewport): Dataset[];  // trims to viewport, then downsamples
  getCsvData(): CsvDataset[];
}
```

- Each series keeps `full` (range/preloaded) and `current` (live) arrays
- `getViewportDatasets` trims to the viewport (keeping one point on each side), then downsamples
  only when the item count exceeds `min(viewport width, MAX_POINTS / numSeries)`
- Line series keep NaN gap points through downsampling

### Two Distinct Point Caps

There are **two separate** constants — don't conflate them:

| Constant | Value | File | Purpose |
|----------|-------|------|---------|
| `MAX_CURRENT_DATUMS_PER_SERIES` | `50_000` | `panels/Plot/builders/utils.ts` (used by `TimestampDatasetsBuilderImpl.ts` and `CustomDatasetsBuilderImpl.ts`) | Accumulation cap for live/current data per series |
| `MAX_POINTS` | `5_000` | `components/TimeBasedChart/downsample.ts` | Target rendered points across **all** series combined |

- When current data exceeds `MAX_CURRENT_DATUMS_PER_SERIES`, the builder culls the oldest data via
  `splice`, dropping the overflow **plus an extra `MAX_CURRENT_DATUMS_PER_SERIES * 0.25`** so culling
  isn't triggered every single append. Culled data is gone — it is not downsampled.
- The cap applies to `current` only; preloaded `full` data is not capped there.
- The per-series render budget is `MAX_POINTS / numSeries` — the 5,000 is shared across all signals.

### Downsampling Algorithm (NOT LTTB)

Downsampling (`components/TimeBasedChart/downsample.ts`) is a **custom stateful pixel-interval
min/max bucketing**, not LTTB:

1. The viewport is divided into intervals sized by `MINIMUM_PIXEL_DISTANCE = 3` pixels
2. Each interval emits up to `POINTS_PER_INTERVAL = 4` points: first, last, min, and max
   (`intFirst`, `intLast`, `intMin`, `intMax`)
3. State (`DownsampleState`) is carried across batches via a `cursor` so streaming data downsamples
   incrementally without reprocessing consumed points
4. Re-triggered when the viewport/zoom changes (interval sizing depends on pixel bounds)

> ⚠️ Do not describe this as LTTB / "Largest-Triangle-Three-Buckets". It is interval min/max
> decimation keyed on pixel distance.

### Range Source Flag
```typescript
#hasRangeSource: boolean; // in TimestampDatasetsBuilder / CustomDatasetsBuilder
// true once handleMessageRange has been called (file/bag source with range iteration)
// false = only current-frame data (live or non-preloading mode)
```

- `PlotCoordinator.subscribeTopicRanges()` calls `subscribeMessageRange` per topic and feeds each
  batch to `handleMessageRange(batch, { isReset }, startTime)`, then queues a downsample
- Subscriptions are only recreated when a topic's series keys change (or the previous one was
  inactive)
- With a range source, builders merge range data with current-frame messages; without it,
  current data accumulates (Custom does not reset X data on seek since it cannot be recovered)

## Chart.js Worker Architecture

### ChartRenderer.worker.ts
```typescript
const fontLoaded = loadDefaultFont();   // panels/shared/loadFont.ts — fetches the woff2, adds to self.fonts
Chart.register(LineElement, PointElement, LineController, ScatterController, CategoryScale,
  LinearScale, TimeScale, TimeSeriesScale, Filler, Tooltip, AnnotationPlugin);

Comlink.expose({
  async init(args: InitArgs) {          // { canvas: OffscreenCanvas, devicePixelRatio, colors… }
    await fontLoaded;                   // fonts must load before first render (no DOM)
    return Comlink.proxy(new ChartRenderer(args));
  },
});
```

### ChartRenderer / OffscreenCanvasRenderer
- `OffscreenCanvasRenderer` transfers the `OffscreenCanvas` once (`Comlink.transfer`) and exposes
  `update(action)` → `Bounds`, `updateDatasets(datasets)` → scales, `getElementsAtPixel(pixel)` →
  `HoverElement[]`
- `ChartRenderer` owns one `Chart` instance; uses `@lichtblick/chartjs-plugin-zoom` (canvas swapped
  for a fake DOM node so the plugin can attach listeners) and `chartjs-plugin-annotation` for
  reference lines (`DEFAULT_ANNOTATION`)
- Updates call `chart.update("none")` — animations disabled because whole datasets are replaced
- `FinalizationRegistry` in `OffscreenCanvasRenderer`, `TimestampDatasetsBuilder` and
  `CustomDatasetsBuilder` disposes Workers if the facade is GC'd

## Scale Management
- Both axes use Chart.js `linear` scales (`utils/getChartOptions.ts`); the timestamp X axis is
  seconds since start, not a Chart.js time scale
- Y auto-scales to data unless `minYValue` / `maxYValue` are set in panel config
- `setGlobalBounds()` / `setShouldSync()` sync the X range across plots (`hooks/useGlobalSync.ts`)

## Interaction Handling
- Hover: main thread calls `renderer.getElementsAtPixel({ x, y })` → tooltip
- Zoom: wheel events → `coordinator.addInteractionEvent({ type: "wheel", … })` → applied to the
  zoom plugin in the worker; `setZoomMode("x" | "xy" | "y")`
- Pan: Hammer.js pan events (`hooks/usePanning.ts`) → `addInteractionEvent`
- `resetBounds()` restores the default view; `setSize()` handles resize
- Delta measurement: `hooks/useDeltaMeasureMode.ts`, `DeltaMarkerBars.tsx`

## Performance Considerations
1. **Worker isolation**: dataset building (Timestamp/Custom) and Chart.js rendering run off the main thread
2. **OffscreenCanvas**: canvas transferred once; drawing never blocks the main thread
3. **Debounced dispatch**: `queueDispatchRender`, `queueDispatchDownsample`, `queueDatasetsRender`
   (`debouncePromise`) coalesce bursts of updates
4. **Viewport trim + downsample** before datasets cross to the render worker
5. **No animations**: `chart.update("none")`
6. **Bounded memory**: current data capped per series; downsampled output ≤ `MAX_POINTS` total
7. Index/CurrentCustom builders run on the main thread — keep their array sizes reasonable

## Related Skills
- Message-path syntax and modifiers: [message-path](../message-path/SKILL.md)
- Worker/Comlink and OffscreenCanvas patterns: [web-workers](../web-workers/SKILL.md)
- Range subscriptions and block cache: [caching-internals](../caching-internals/SKILL.md)
- Chart throughput profiling: [performance](../performance/SKILL.md)
