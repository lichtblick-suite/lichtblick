---
name: "panel-user-scripts"
description: "User Scripts knowledge: the UserScriptEditor panel (panelType NodePlayground, Monaco editor, diagnostics/logs), UserScriptPlayer wrapper, TypeScript transform pipeline in the transformer SharedWorker, sandboxed runtime SharedWorkers, virtual output topics and the user script API. Use when debugging or changing script editing, compilation errors, script runtime/output topics or script templates/utilities, or when editing packages/suite-base/src/panels/UserScriptEditor/** or packages/suite-base/src/players/UserScriptPlayer/**."
---

# Panel User Scripts Skill

The in-app TypeScript editor that lets users write custom message transformations whose outputs
appear as additional (virtual) topics.

## Architecture

```
UserScriptEditor panel (Monaco editor, panelType "NodePlayground")
    │  setUserScripts (CurrentLayout actions; scripts are stored in the layout)
    ▼
PlayerManager → player.setUserScripts(userScripts)
    ▼
UserScriptPlayer (wraps the base Player)
    │
    ├── Transformer SharedWorker (one per player)
    │   ├── "transform"       → compile + validate + extract datatypes → diagnostics
    │   └── "generateRosLib"/"generateTypesLib" → typings for Monaco and compilation
    │
    └── Runtime SharedWorkers (pooled; one per active message processor)
        ├── "registerScript"  → evaluate transpiled code, keep default export
        └── "processMessage"  → run it per input message → output message
```

## Core Components

| File | Role |
|------|------|
| `panels/UserScriptEditor/index.tsx` | Panel: script selection, save (Ctrl/Cmd+S, auto-save on leave), settings (`autoFormatOnSave`) |
| `panels/UserScriptEditor/Editor.tsx` | Monaco setup: TS compiler options, extra libs (`rosLib`, `typesLib`, utilities), themes, formatting |
| `panels/UserScriptEditor/BottomBar/` | Problems (`DiagnosticsSection`) and Logs (`LogsSection`) tabs |
| `panels/UserScriptEditor/Sidebar/` | Scripts list, templates, utilities browser |
| `panels/UserScriptEditor/getPrettifiedCode.ts` | Formatter used for auto-format |
| `players/UserScriptPlayer/index.ts` | Player wrapper: script registration, worker pool, emitting output topics, virtual batch iterators |
| `players/UserScriptPlayer/subscriptions.ts` | `remapVirtualSubscriptions` (subscribe to inputs instead of virtual outputs), `getPreloadTypes` |
| `players/UserScriptPlayer/MemoizedLibGenerator.ts` | Memoizes generated libs; regenerates only when topics/datatypes identity changes |
| `players/UserScriptPlayer/constants.ts` | `DIAGNOSTIC_SEVERITY`, `SOURCES`, `ERROR_CODES`, `MAX_GLOBAL_BUFFER_SIZE` |
| `players/UserScriptPlayer/transformerWorker/` | Transform pipeline (`transform.ts`), lib generators, TS project config, templates, user utilities |
| `players/UserScriptPlayer/runtimeWorker/` | Sandboxed execution (`registry.ts`: `registerScript`, `processMessage`) |
| `context/UserScriptStateContext.tsx` | Per-script diagnostics/logs and current `rosLib`/`typesLib` for the editor |

## Script Lifecycle

1. User edits TypeScript in Monaco; saving calls `setUserScripts` (layout state)
2. `PlayerManager` forwards scripts to `UserScriptPlayer.setUserScripts`; changed scripts are
   marked so inputs are re-processed, and workers are reset
3. Per script, `#createScriptRegistration` sends `"transform"` to the Transformer Worker. Pipeline
   (`transform.ts`): `getOutputTopic → compile → getInputTopics → validateInputTopics →
   extractDatatypes → extractGlobalVariables`; each step appends diagnostics
4. Diagnostics (`SOURCES`: Typescript, DatatypeExtraction, InputTopicsChecker,
   OutputTopicChecker, Runtime) are shown in the editor's Problems tab
5. On first message, a Runtime Worker is taken from the pool (or created) and
   `"registerScript"` evaluates the transpiled code; then `"processMessage"` runs per input message
6. Output messages are emitted on the script's output topic with the extracted output datatype;
   if paused, the last active data is re-emitted (with no upstream messages) so panels update
7. Runtime errors become `Runtime` diagnostics plus a player alert; a script that returns nothing
   produces a "did not produce a message" warning

## Worker Pattern (SharedWorker with unique names)

```typescript
public static CreateTransformWorker = (): SharedWorker => {
  return new SharedWorker(new URL("./transformerWorker/index", import.meta.url), {
    // Although we are using SharedWorkers, we do not actually want to share worker instances
    name: uuidv4(),
  });
};
```

- `SharedWorker` is used because, in Chrome, SharedWorkers take their CSP from their own source
  headers (dedicated workers inherit the page's); the CSP plus `enforceFetchIsBlocked` prevents
  user code from making web requests. Both workers throw if not running in a SharedWorker.
- Cross-tab instance reuse is **disabled** by a unique `uuidv4()` name per instance.
- Within a player lifetime, runtime worker RPCs are pooled (`#unusedRuntimeWorkers`) and returned
  to the pool when a processor terminates.
- Each registration has separate processors for current-frame messages and block (preload)
  messages; virtual-topic batch iterators build their own processors.

## Virtual Output Topics

- `getBatchIterator(outputTopic)` runs the script over merged input iterators. Full-range
  requests share one producer per topic (`#batchIteratorCache`) and multiple panels replay from it;
  ranged requests get an independent iterator.
- The shared replay buffer is bounded by `MAX_GLOBAL_BUFFER_SIZE` (100): the slowest consumer is
  evicted and an alert says late-joining panels may see incomplete data.
- `getBackfillMessages` does not support script output topics (only real topics pass through).

## Monaco Integration

- TypeScript language service (autocomplete, inline errors, hover) with compiler options matching
  the transform step
- `rosLib` (datatypes from the data source) and `typesLib` (message types by schema name and by
  topic) are added via `addExtraLib`/models; user utilities from
  `transformerWorker/typescript/userUtils/` are importable
- Custom light/dark editor themes in `panels/UserScriptEditor/theme/`

## Script API

```typescript
import { Input, Message } from "./types";

type Output = {};

export const inputs = ["/topic"];
export const output = "/studio_script/output_topic";

export default function script(event: Input<"/topic">): Output {
  return {};
}
```

- `inputs` must be a non-empty array of string literals; `output` is a string literal (default
  prefix `/studio_script/`) that must be non-empty, unique across scripts and not an existing
  data-source topic
- The default export receives `(event, globalVariables)`; the return type must be a type the
  datatype extractor supports (no unions, functions, classes, tuples, etc. — see
  `ERROR_CODES.DatatypeExtraction`)
- A global `log(...)` writes to the Logs tab (function arguments are rejected)
- Templates: `transformerWorker/typescript/templates/*.ts.template` (skeleton, marker,
  multipleInputs, locationFix)

## Performance Notes

- Script compilation and execution never block the main thread (Workers)
- Registrations are cached by script id + deep-equal script (`scriptRegistrationCache`, pruned to
  script count + 1 so undo/redo doesn't recompile); generated libs are memoized
- Only the input topics of subscribed virtual topics are subscribed upstream
  (`remapVirtualSubscriptions`)
- Runtime errors in user code are contained and surfaced as diagnostics/alerts
- Each Runtime Worker has its own heap (no cross-script interference)

## Key Files
- `packages/suite-base/src/panels/UserScriptEditor/index.tsx`
- `packages/suite-base/src/panels/UserScriptEditor/Editor.tsx`
- `packages/suite-base/src/players/UserScriptPlayer/index.ts`
- `packages/suite-base/src/players/UserScriptPlayer/transformerWorker/transform.ts`
- `packages/suite-base/src/players/UserScriptPlayer/runtimeWorker/registry.ts`
- `packages/suite-base/src/players/UserScriptPlayer/subscriptions.ts`

## Skills Reference
- SharedWorker/Rpc patterns: [web-workers](../web-workers/SKILL.md)
- Player wrapping and state emission: [player-internals](../player-internals/SKILL.md)
