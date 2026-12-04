---
name: lichtblick-panel-extension-api
description: "Use when changing or debugging how panels receive data in the Lichtblick monorepo (packages/suite-base/src/components/PanelExtensionAdapter, packages/suite-base/src/PanelAPI) or when creating a new built-in panel. Covers PanelExtensionAdapter, incremental RenderState building in renderState.ts, the PanelExtensionContext contract, pauseFrame backpressure, the panel lifecycle and the PanelAPI hooks (useMessageReducer, useMessagesByTopic, useBlocksSubscriptions). Not for writing third-party extensions."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
user-invocable: false
---

# Panel extension API

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

The panel infrastructure is the framework that connects panels to the MessagePipeline and manages
their lifecycle.

## Architecture

```text
MessagePipeline (zustand store)
    │
    ▼
PanelExtensionAdapter (per-panel bridge)
    │   ├── buildRenderState()       (incremental state building)
    │   ├── pauseFrame()             (backpressure mechanism)
    │   └── PanelExtensionContext    (API exposed to panel code)
    ▼
Panel Component (renders data)
```

## PanelExtensionAdapter

The adapter bridges the panel extension API with the MessagePipeline. It consists of
`PanelExtensionAdapter.tsx` (React component that manages the panel lifecycle and subscriptions) and
`renderState.ts` (incrementally builds `RenderState` from pipeline state); full paths are listed
under Key files below.

Responsibilities:

- Creates the `PanelExtensionContext` for the panel
- Subscribes to the MessagePipeline on behalf of the panel
- Calls the panel's render callback, `onRender(renderState, done)`, when data changes
- Manages `pauseFrame()` for backpressure

## RenderState (incremental building)

```typescript
interface RenderState {
  topics?: readonly Topic[];
  currentFrame?: readonly MessageEvent[];
  allFrames?: readonly MessageEvent[];  // preloaded range
  currentTime?: Time;
  parameters?: Map<string, unknown>;
  variables?: Map<string, unknown>;
  colorScheme?: "dark" | "light";
  appSettings?: Map<string, unknown>;
}
```

- `renderState.ts` tracks which fields changed since the last render
- Only changed fields are rebuilt (e.g. if only `currentTime` changed, `topics` is skipped and
  reused)
- Reference equality on unchanged fields enables React memo optimizations in panels

## PanelExtensionContext (core API)

What panels receive and can call:

```typescript
interface PanelExtensionContext {
  // Subscribe to topics
  subscribe(topics: SubscriptionConfig[]): void;

  // Current render state
  onRender(renderState: RenderState, done: () => void): void;

  // Panel settings
  saveState(state: unknown): void;

  // Interactions
  seekPlayback(time: Time): void;
  setParameter(key: string, value: unknown): void;
}
```

This snippet is a core API introduction, not the full type surface. The complete
`PanelExtensionContext` definition (including read-only properties, watch/subscription APIs,
publish/service methods, settings APIs, and range subscriptions) is in `packages/suite/src/index.ts`
and is exported via `@lichtblick/suite`.

> The render callback is `onRender(renderState, done)`. The panel **must** call `done()` when it has
> finished processing the frame — this drives `pauseFrame` backpressure.

## pauseFrame (backpressure)

```typescript
// Panel signals it's still processing the previous frame
const done = pauseFrame(panelId);
// ... expensive rendering (GPU upload, chart update) ...
done(); // ready for next frame
```

- Prevents the pipeline from pushing new data while a panel is still rendering
- Critical for the 3D panel (GPU upload) and the Plot panel (chart update)
- If a panel doesn't call `done()` within the timeout, the next frame is forced

## Panel lifecycle

1. **Mount** — the adapter creates the context, panel `initPanel()` is called
2. **Subscribe** — the panel declares topics via `context.subscribe()`
3. **Render loop** — the pipeline pushes a new `RenderState` → `onRender()` fires
4. **Config change** — the user edits settings → the panel re-renders with the new config
5. **Unmount** — the adapter unsubscribes, panel `cleanup()` is called

## Creating a new panel

Built-in panels live in `packages/suite-base/src/panels/`. File structure:

```text
panels/MyPanel/
├── index.tsx       # panel registration + entry point
├── MyPanel.tsx     # main component
├── settings.ts     # settings tree definition
├── types.ts        # panel-specific types
└── MyPanel.test.tsx
```

## PanelAPI (internal hooks)

Internal (built-in) panels access data via React hooks in `PanelAPI`, as opposed to extension panels,
which use the `PanelExtensionContext` render-callback model.

```typescript
import * as PanelAPI from "@lichtblick/suite-base/PanelAPI";
```

### useDataSourceInfo()

Returns rarely-changing metadata (topics, datatypes, capabilities, `startTime`). Re-renders only when
metadata changes — not during playback.

### useMessageReducer(params)

Low-level hook for subscribing to topics with custom state management:

- `topics`: topics to subscribe to
- `restore(prevState?)`: initialize/reset state (called on seek or reducer change)
- `addMessages(state, messages[])`: accumulate incoming messages into state
- Wrap reducers in `useCallback` — changing them triggers `restore`

### useMessagesByTopic({ topics, historySize })

Convenience wrapper over `useMessageReducer`. Returns `{ [topic]: Message[] }` with a fixed buffer
size. Use only for small message counts — it keeps full messages in memory.

### useBlocksSubscriptions(subscriptions)

Access preloaded (block-cached) messages for large time ranges. Returns an array of `MessageBlock`
objects corresponding to cached data blocks. Used by panels that need the full recording range
(e.g. Plot with preloaded data).

### useConfigById(panelId)

Access and update panel configuration by panel ID.

### When to use which API

| Scenario | API |
|----------|-----|
| Extension panel (`.foxe`) | `PanelExtensionContext` + `onRender` callback |
| Internal panel, simple message access | `PanelAPI.useMessagesByTopic()` |
| Internal panel, custom state accumulation | `PanelAPI.useMessageReducer()` |
| Internal panel, preloaded range data | `PanelAPI.useBlocksSubscriptions()` |
| Read topic list / datatypes | `PanelAPI.useDataSourceInfo()` |

## Performance

1. **Incremental `RenderState`**: only changed fields are rebuilt — minimizes object creation
2. **`pauseFrame`**: prevents data flooding slow panels
3. **Subscription scoping**: only subscribed topics are delivered to each panel
4. **Reference stability**: unchanged `RenderState` fields keep the same reference
5. **Profile before optimizing**: measure before you optimize panel rendering. Use the React
   DevTools Profiler to confirm expensive re-renders before adding memoization, and use Chrome
   DevTools Performance to compare before/after impact.
6. **Avoid complexity without evidence**: if profiling shows no measurable issue, do not add
   optimization complexity.

## Key files

| File | Role |
|------|------|
| `packages/suite-base/src/components/PanelExtensionAdapter/PanelExtensionAdapter.tsx` | React component, manages panel lifecycle + subscriptions |
| `packages/suite-base/src/components/PanelExtensionAdapter/renderState.ts` | Incrementally builds `RenderState` from pipeline state |
| `packages/suite/src/index.ts` | Full `PanelExtensionContext` and `RenderState` types, exported via `@lichtblick/suite` |
| `packages/suite-base/src/PanelAPI/` | Internal hooks for built-in panels |

## Related skills

- `lichtblick-message-pipeline` — the upstream data bus (zustand store, subscription merging) that
  feeds the adapter
- `lichtblick-message-path` — message-path syntax and panel data extraction
- `lichtblick-performance` — panel render profiling and memoization strategy
- `lichtblick-extensions-internals` — loading and registering third-party `.foxe` extension panels
