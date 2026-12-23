---
name: "panel-extension-api"
description: "Panel infrastructure: PanelExtensionAdapter, PanelExtensionContext (@lichtblick/suite), watch()-gated incremental RenderState building, onRender/done and pauseFrame backpressure, initPanel lifecycle, range subscriptions, panel registration, and the PanelAPI hooks for built-in panels. Use when creating a panel, debugging panel rendering, slow renders or missing renderState fields, or when editing packages/suite-base/src/components/PanelExtensionAdapter/**, packages/suite-base/src/PanelAPI/**, packages/suite-base/src/panels/index.ts or the PanelExtensionContext types in packages/suite/src/index.ts."
---

# Panel Extension API Skill

The panel infrastructure connects panels to the MessagePipeline and manages their lifecycle.

## Architecture

```
MessagePipeline (zustand store)
    │
    ▼
PanelExtensionAdapter (per-panel bridge)
    │   ├── buildRenderState()  (initRenderStateBuilder — incremental, watch()-gated)
    │   ├── pauseFrame()        (backpressure mechanism)
    │   └── PanelExtensionContext (API exposed to panel code)
    ▼
Panel code (initPanel → onRender)
```

## Core Files

| File | Role |
|------|------|
| `packages/suite-base/src/components/PanelExtensionAdapter/PanelExtensionAdapter.tsx` | React component: builds the context, calls `initPanel`, runs the render effect, manages subscriptions |
| `packages/suite-base/src/components/PanelExtensionAdapter/renderState.ts` | `initRenderStateBuilder()` — incrementally builds `RenderState` |
| `packages/suite-base/src/components/PanelExtensionAdapter/messageProcessing.ts` | Message conversion helpers (topic schema converters) |
| `packages/suite-base/src/components/PanelExtensionAdapter/useSubscribeMessageRange.ts` | Range subscriptions (`unstable_subscribeMessageRange`; also used directly by built-in panels) |
| `packages/suite-base/src/components/PanelExtensionAdapter/panelTelemetry.ts` | Per-panel frame/render telemetry |
| `packages/suite/src/index.ts` | `PanelExtensionContext`, `RenderState`, `Subscription` types (`@lichtblick/suite`) |
| `packages/suite-base/src/PanelAPI/` | Internal hooks for built-in panels |
| `packages/suite-base/src/components/Panel.tsx` | `Panel()` HOC wrapping every built-in panel |
| `packages/suite-base/src/panels/index.ts` | Built-in panel registry |
| `packages/suite-base/src/components/MessagePipeline/pauseFrameForPromise.ts` | `MAX_PROMISE_TIMEOUT_TIME_MS` for paused frames |

## RenderState (Incremental Building)

```typescript
type RenderState = {
  currentFrame?: MessageEvent[];
  didSeek?: boolean;
  allFrames?: MessageEvent[];          // only topics subscribed with preload: true
  parameters?: Map<string, ParameterValue>;
  sharedPanelState?: Record<string, unknown>;
  variables?: Map<string, VariableValue>;
  topics?: Topic[];
  services?: string[];
  currentTime?: Time;
  startTime?: Time;
  endTime?: Time;
  previewTime?: number | undefined;
  colorScheme?: "dark" | "light";
  appSettings?: Map<string, AppSettingValue>;
};
```

- **A field is only populated if the panel called `context.watch(field)`** — the builder checks
  `watchedFields.has(...)` for each field. A missing field usually means a missing `watch()`.
- `renderState.ts` compares against previous inputs; unchanged fields keep their reference
  (enables memoization in panels)
- If nothing watched changed, the builder returns `undefined` and **no render happens**
- `allFrames` is rebuilt only when the message-cache blocks object or conversions change
- Message converters (`topicSchemaConverters`) run here; `forceConversion` re-emits the last
  message for a topic whose conversion was just requested

## PanelExtensionContext (Core API)

```typescript
type PanelExtensionContext = {
  readonly panelElement: HTMLDivElement;
  readonly initialState: unknown;
  watch(field: keyof RenderState): void;
  subscribe(topics: string[] | Subscription[]): void;   // Subscription: { topic, preload?, convertTo? }
  unsubscribeAll(): void;
  subscribeAppSettings(settings: string[]): void;
  onRender?: (renderState: Immutable<RenderState>, done: () => void) => void;
  saveState(state: Partial<unknown>): void;
  setParameter(name: string, value: ParameterValue): void;
  setVariable(name: string, value: VariableValue): void;
  setSharedPanelState(state: Record<string, unknown> | undefined): void;
  setPreviewTime(time: number | undefined): void;
  seekPlayback?: (time: number | Time) => void;
  updatePanelSettingsEditor(settings: Immutable<SettingsTree>): void;
  setDefaultPanelTitle(title: string | undefined): void;
  unstable_subscribeMessageRange(args: SubscribeMessageRangeArgs): () => void;
  // also: layout, dataSourceProfile, metadata, advertise/unadvertise/publish, callService,
  //       getMessageAtTime, getTopicSchema, getSchema
};
```

This is a summary; the full definition with doc comments is in `packages/suite/src/index.ts`.
Optional members (`seekPlayback`, `publish`, `callService`, …) are absent when the player lacks
the capability — check before calling.

> The render callback is `onRender(renderState, done)`. The panel **must** call `done()` when it has
> finished processing the frame — this drives `pauseFrame` backpressure. Extra `done()` calls are
> ignored with a warning.

## pauseFrame (Backpressure)

```typescript
const resumeFrame = pauseFrame(panelId);   // in the adapter's render effect
renderFn(renderState, () => {
  resumeFrame();                           // panel called done()
  renderingRef.current = false;
});
```

- The pipeline waits for paused frames before emitting the next one, capped by
  `MAX_PROMISE_TIMEOUT_TIME_MS = 5000`
- If new data arrives while the panel is still rendering, the adapter skips that render and
  sets `slowRender`, which draws an orange inset outline on the panel (and records a skipped
  frame in telemetry)
- Critical for the 3D panel (GPU upload) and Plot panel (chart update)

## Panel Lifecycle

1. **Mount** — adapter creates the context and calls `initPanel(context)`
2. **Setup** — panel calls `watch(...)`, `subscribe(...)`, sets `onRender`
3. **Render loop** — pipeline update → `buildRenderState()` → `onRender(state, done)` if anything
   watched changed
4. **Config change** — `saveState()` persists; settings editor via `updatePanelSettingsEditor()`
5. **Re-init / unmount** — `initPanel` may run again when the context changes (e.g. after player
   initialization); the function returned from `initPanel` is the cleanup and is called before
   re-init and on unmount
6. Config versioning: `highestSupportedConfigVersion` prop → `PanelConfigVersionError` if the
   saved config is newer

## Creating a New Built-in Panel

```
panels/MyPanel/
├── index.tsx           # initPanel + <PanelExtensionAdapter> wrapped in Panel(...)
├── MyPanel.tsx         # main component (receives context)
├── MyPanel.style.ts    # tss-react styles
├── settings.ts         # settings tree definition
├── types.ts            # config types
├── constants.ts
├── thumbnail.png
└── MyPanel.test.tsx
```

Pattern (see `panels/Indicator/index.tsx`):
```tsx
function initPanel(crash: ReturnType<typeof useCrash>, context: PanelExtensionContext) {
  return createSyncRoot(          // returns the cleanup for initPanel
    <CaptureErrorBoundary onError={crash}>
      <ThemeProvider isDark>
        <MyPanel context={context} />
      </ThemeProvider>
    </CaptureErrorBoundary>,
    context.panelElement,
  );
}

export default Panel(
  Object.assign(MyPanelAdapter /* renders <PanelExtensionAdapter config saveConfig initPanel /> */, {
    panelType: "MyPanel",
    defaultConfig: {},
  }),
);
```

Register it in `panels/index.ts` with `title`, `type`, `description`, `thumbnail` and a lazy
`module: async () => await import("./MyPanel")`. Follow the component structure and styling
conventions in AGENTS.md.

## PanelAPI (Internal Hooks)

Some built-in panels use React hooks in `PanelAPI` instead of the `PanelExtensionContext`
render-callback model (e.g. StateTransitions):

```typescript
import * as PanelAPI from "@lichtblick/suite-base/PanelAPI";
```

| Hook | Purpose |
|------|---------|
| `useDataSourceInfo()` | Rarely-changing metadata (topics, datatypes, capabilities, `startTime`); re-renders only when metadata changes |
| `useMessageReducer({ topics, restore, addMessage \| addMessages, preloadType? })` | Custom accumulation; exactly one of `addMessage`/`addMessages`; `restore` runs on seek or when reducers change — wrap reducers in `useCallback` |
| `useMessagesByTopic({ topics, historySize })` | `Record<topic, MessageEvent[]>` with fixed history; small counts only (keeps full messages) |
| `useBlocksSubscriptions(subscriptions)` | `readonly MessageBlock[]` from the preload block cache |
| `useConfigById(panelId)` | `[config, saveConfig, extensionSettings]` for a panel |

| Scenario | API |
|----------|-----|
| Extension panel (`.foxe`) | `PanelExtensionContext` + `onRender` |
| Built-in panel via adapter | `PanelExtensionAdapter` + `initPanel` |
| Internal panel, simple message access | `PanelAPI.useMessagesByTopic()` |
| Internal panel, custom accumulation | `PanelAPI.useMessageReducer()` |
| Internal panel, full-range data | `useSubscribeMessageRange()` or `PanelAPI.useBlocksSubscriptions()` |
| Topic list / datatypes | `PanelAPI.useDataSourceInfo()` |

## Performance Notes

- Incremental `RenderState`: only watched, changed fields are rebuilt; no render when nothing changed
- `pauseFrame` prevents data flooding slow panels
- Subscription scoping: panels only get subscribed topics; only `preload: true` topics fill `allFrames`
- Watch only the fields you use — each watched field can trigger renders
- Profile (React DevTools Profiler / Chrome Performance) before adding memoization; skip
  optimization complexity without measured evidence

## Related Skills
- Upstream data bus: [message-pipeline](../message-pipeline/SKILL.md)
- Message-path extraction in panels: [message-path](../message-path/SKILL.md)
- Range subscriptions / block cache: [caching-internals](../caching-internals/SKILL.md)
- Extension packaging and registration: [extensions-internals](../extensions-internals/SKILL.md)
- Render profiling: [performance](../performance/SKILL.md)
