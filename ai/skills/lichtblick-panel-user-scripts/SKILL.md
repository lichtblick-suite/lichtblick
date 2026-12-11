---
name: lichtblick-panel-user-scripts
description: "Use when working on the User Scripts panel or its script runtime in the Lichtblick monorepo (`packages/suite-base/src/panels/UserScriptEditor/`, `packages/suite-base/src/players/UserScriptPlayer/`): the Monaco editor and inline TypeScript diagnostics, `UserScriptPlayer` wrapping the base Player, TS compilation in the transformer worker, sandboxed script execution in runtime workers, SharedWorker isolation via `uuidv4()` names, and the user script API (`inputs`, `output`, `transform`)."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
user-invocable: false
---

# User Scripts panel

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

The in-app TypeScript editor that lets users write custom message transformations.

## Architecture

```text
UserScripts Panel (Monaco editor)
    │
    ▼
UserScriptPlayer (wraps base Player)
    │
    ├── Transformer SharedWorker (compiles + reports diagnostics)
    │   └── TypeScript compiler (in-Worker)
    │
    └── Runtime SharedWorker (sandboxed script execution)
        └── User code runs here (isolated)
```

The Transformer Worker does not run user code; user scripts run in the Runtime Worker.

## Core components

Paths are relative to `packages/suite-base/src/`:

| File | Role |
|------|------|
| `panels/UserScriptEditor/` | Monaco editor UI, diagnostics display |
| `players/UserScriptPlayer/index.ts` | Player wrapper, Worker pool management |
| `players/UserScriptPlayer/transformerWorker/` | TypeScript compilation in a Worker |
| `players/UserScriptPlayer/runtimeWorker/` | Sandboxed script execution |

## Script lifecycle

1. User writes TypeScript in the Monaco editor
2. On save: code is sent to the Transformer Worker for compilation
3. Transformer compiles TS → JS and reports diagnostics (errors/warnings)
4. If compilation succeeds: the JS bundle is sent to the Runtime Worker
5. During playback: messages matching an input topic → Runtime Worker → output messages
6. Output messages are injected into `PlayerState` as additional topics

## SharedWorker naming pattern

```typescript
// Each worker uses a unique name per instance: isolates workers per tab (prevents cross-tab sharing)
new SharedWorker(new URL("./transformerWorker/index", import.meta.url), {
  name: uuidv4(),
});
```

- This is intentional: unique names isolate workers per tab so script state is not shared across tabs.
- `SharedWorker` is the worker type, but cross-tab instance reuse is explicitly **disabled** by naming.
- In practice, sharing happens within a single player lifetime via worker reuse/pooling (for example, runtime workers are reused when possible), not across tabs.
- Multiple scripts still map to isolated runtime execution contexts (one runtime worker per active script processor).

## Monaco editor integration

- Full TypeScript language service (autocomplete, errors, hover info)
- Custom type definitions for the Lichtblick script API are injected
- Diagnostics are displayed inline and in a panel below the editor

## Script API (what users can use)

```typescript
// Input: messages from subscribed topics
export const inputs = ["/camera/image"];
export const output = "/processed_image";

// Called for each input message
export default function transform(event: MessageEvent): OutputMessage {
  return {
    // processed data
  };
}
```

## Performance considerations

1. **Worker isolation**: script execution never blocks the main thread
2. **Compilation caching**: unchanged scripts don't recompile
3. **Subscription scoping**: only subscribed input topics are forwarded to the Worker
4. **Error containment**: runtime errors in user code are contained and don't crash the app
5. **Memory**: each Runtime Worker has its own heap — prevents cross-script interference

## Key files

- `packages/suite-base/src/panels/UserScriptEditor/`
- `packages/suite-base/src/players/UserScriptPlayer/index.ts`
- `packages/suite-base/src/players/UserScriptPlayer/transformerWorker/`
- `packages/suite-base/src/players/UserScriptPlayer/runtimeWorker/`

## Related skills

- `lichtblick-web-workers` — SharedWorker patterns used for script compilation and execution
- `lichtblick-player-internals` — the base Player that `UserScriptPlayer` wraps
