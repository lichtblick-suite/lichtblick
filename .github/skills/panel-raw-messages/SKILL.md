---
name: "panel-raw-messages"
description: "RawMessages panel knowledge: legacy RawMessages (react-json-tree) vs RawMessagesVirtual (@tanstack/react-virtual), shared RawMessagesCommon hook/diff engine, flattenTreeData, TreeNode shape, expansion state, diff mode, value actions (plot, state transitions, filter, copy) and typed-array handling. Use when debugging or changing message inspection trees, diff mode, expand/collapse, value actions or copy output, or when editing packages/suite-base/src/panels/RawMessages/**, RawMessagesVirtual/** or RawMessagesCommon/**."
---

# Panel Raw Messages Skill

Message-inspection panels that display structured message data as expandable trees. There are
**two** implementations sharing one logic/diff core.

## Architecture

```
RawMessages (legacy)                          RawMessagesVirtual (performant)
  react-json-tree <Tree>                        VirtualizedTree (@tanstack/react-virtual)
  full DOM render of expanded nodes               └── flattenTreeData (expand-aware flatten)
        │                                               │
        └──────────────┬────────────────────────────────┘
                       ▼
RawMessagesCommon/
  useSharedRawMessagesLogic  (topic resolution, message data, expansion, diff base/item)
  useRenderers               (useValueRenderer, useRenderDiffLabel)
  getDiff                    (deep diff engine)
  Value / getValueActionForValue / HighlightedValue / ObjectSummary / MaybeCollapsedValue
  Toolbar / Metadata / DiffSpan / DiffStats / useRawMessagesPanelSettings
```

## Two Implementations

Both registered in `packages/suite-base/src/panels/index.ts`:

| Panel | Wrapper | Rendering |
|-------|---------|-----------|
| `panelType: "RawMessages"` | `Panel(Object.assign(RawMessages, { panelType, defaultConfig }))` in `RawMessages/index.tsx` | `react-json-tree` `<Tree>`; all expanded nodes are in the DOM, so performance degrades on large messages |
| `panelType: "RawMessagesVirtual"` | `Panel(...)` in `RawMessagesVirtual/index.tsx` with `RAW_MESSAGES_VIRTUAL_DEFAULT_CONFIG` | `VirtualizedTree`; only visible rows in the DOM |

Legacy `<Tree>` callbacks:
- `shouldExpandNode(keypath)` — resolves `"all"`/`"none"`/per-path `NodeState` using
  `keypath.join(PATH_NAME_AGGREGATOR)`
- `valueRenderer` — delegates to `useValueRenderer` (interactive values)
- `postprocessValue` — converts typed arrays via `typedArrayToArray` (WeakMap cache) so they
  can be expanded, and unwraps single diff-label wrappers (`ADDED`/`CHANGED`/`DELETED`)
- `theme.nestedNode` — applies diff background/strike-through styling when diff is enabled

## Shared Code (`panels/RawMessagesCommon/`)

| File | Role |
|------|------|
| `types.ts` | `TreeNode`, `NodeState`, `NodeExpansion`, panel configs, props, `diffLabels` |
| `constants.ts` | `PATH_NAME_AGGREGATOR` (`"~"`), `CUSTOM_METHOD` (`"custom"`), `PREV_MSG_METHOD` (`"previous message"`), `COLLAPSE_TEXT_OVER_LENGTH` (512), `DATA_ARRAY_PREVIEW_LIMIT` (20), `FONT_SIZE_OPTIONS` |
| `useSharedRawMessagesLogic.ts` | Topic resolution, `useMessageDataItem`, expansion state, diff base/item, message-path drop config |
| `useRenderers.tsx` | `useValueRenderer`, `useRenderDiffLabel` |
| `getDiff.ts` | Deep diff computation |
| `Value.tsx` | Interactive value actions (plot, state transitions, filter, copy) |
| `getValueActionForValue.ts` | Builds `ValueAction` paths from the message-path structure |
| `ObjectSummary.tsx` | Collapsed summary: `[] N items` / `{} N keys` |
| `HighlightedValue.tsx` | Type-colored value rendering |
| `MaybeCollapsedValue.tsx` | Truncates long single values with an expand affordance |
| `Toolbar.tsx` | Topic-path `MessagePathInput`, diff toggle/method/topic, expand/collapse all |
| `Metadata.tsx` | Receive time and copy buttons (message, diff message, diff) |
| `DiffSpan.tsx`, `DiffStats.tsx` | Diff label rendering and change-count summary |
| `useRawMessagesPanelSettings.ts` | Font-size setting in the panel settings tree |
| `copyMessageReplacer.ts` | `JSON.stringify` replacer for bigints and typed arrays (copy actions) |
| `utils.tsx` | `toggleExpansion`, `generateDeepKeyPaths`, `typedArrayToArray`, `dataWithoutWrappingArray`, `getSingleValue`, `getValueString`, `formatValueForFilter`, action builders |

## Data Flow (`useSharedRawMessagesLogic`)

- Parses `topicPath` (message-path syntax) and resolves the topic + root `MessagePathStructureItem`
- `useMessageDataItem(topicPath, { historySize: 2, samplingRequest: LATEST_PER_RENDER_TICK_SAMPLING })`
  — only the latest message per render tick is shown (plus one previous for diffing); nothing
  accumulates
- Registers drag-and-drop of message paths via `setMessagePathDropConfig`
- Changing the topic path resets expansion to `"none"`

## VirtualizedTree (Performant Path)

```typescript
const virtualizer = useVirtualizer({
  count: flatData.length,
  getScrollElement,
  estimateSize: () => fontSize ?? DEFAULT_FONT_SIZE,  // 12px
  overscan: SCROLLL_OVERSCAN,                          // 5
  measureElement: (element) => element.getBoundingClientRect().height,
  useAnimationFrameWithResizeObserver: true,  // avoids "ResizeObserver loop" errors
});
```

Key constants (`RawMessagesVirtual/constants.ts`): `ROW_HEIGHT` 24px, `TREE_NODE_INDENTATION`
16px/level, `DEFAULT_FONT_SIZE` 12px, `SCROLLL_OVERSCAN` 5 (sic).

`flatData` is memoized on `[data, expandedNodes]` and passes a component-scoped
`typedArrayCache` (`WeakMap`) into `flattenTreeData`.

## flattenTreeData

Converts a nested object → flat `TreeNode[]` for virtualization:

```typescript
function flattenTreeData(
  data: unknown,
  expandedNodes: Set<string>,
  parentPath: string = "",
  depth: number = 0,
  keyPath: (string | number)[] = [],
  cache = new WeakMap<object, unknown[]>(),
): TreeNode[]
```

- Returns `[]` for `null`/non-object data
- Typed arrays (`ArrayBuffer.isView`, excluding `DataView`) are converted with
  `typedArrayToArray` (cached per instance) and are expandable when non-empty; the original
  typed array stays as the node `value`
- Only recurses into children of expanded nodes (collapsed subtrees are never traversed)
- Node keys join path segments with `PATH_NAME_AGGREGATOR` in reverse order
  (`child~parent`, e.g. `x~position~pose`)

```typescript
type TreeNode = {
  key: string;           // unique path string, e.g. "x~position~pose"
  label: string;         // display name, e.g. "x"
  value: unknown;
  depth: number;         // nesting level for indentation
  isExpandable: boolean; // non-empty object/array/typed array
  keyPath: (string | number)[];  // used for value rendering/actions
  parentPath: string;
};
```

## Expansion State

- `useSharedRawMessagesLogic` manages `expansion`: `"all" | "none" | Record<string, NodeState>`
- `toggleExpansion(state, paths, key)` flips a node Expanded ↔ Collapsed; from `"all"`/`"none"` it
  materializes a per-path record from `generateDeepKeyPaths(data)` (which skips typed arrays)
- `RawMessagesVirtual` converts `expansion` to `expandedNodesSet: Set<string>` via `useMemo`:
  - `"all"` → every path generated inline from the current base item (typed arrays included)
  - `"none"` → empty set
  - object mode → keys where `state === NodeState.Expanded`

## Diff Mode

- Shared via `getDiff()` — compares `baseItem` vs `diffItem`:
  - `CUSTOM_METHOD`: base = current topic message, diff = latest message on `diffTopicPath`
  - `PREV_MSG_METHOD`: base = previous message, diff = current message (same topic)
- Labels in `diffLabels` (`types.ts`): `ADDED`, `DELETED`, `CHANGED`, `ID`; colors/indicators
  for `DiffSpan` come from the same object
- Arrays of objects are matched by an id-like field (`isTypicalFilterName`)
- `showFullMessageForDiff` toggles showing unchanged fields; `DiffStats` shows change counts

## Value Actions (`Value.tsx`)

- **Line chart** → `openSiblingPlotPanel` with the value's message path
- **Scatter plot** → Plot in scatter mode
- **State transitions** → `openSiblingStateTransitionsPanel` for `TRANSITIONABLE_ROS_TYPES`
- **Filter** → builds a filter path (e.g. `[:]{id==5}`) for array elements
- **Copy** → copies the value to the clipboard

`getValueActionForValue.ts` builds a `ValueAction` (`singleSlicePath`, `multiSlicePath`,
`primitiveType`, `filterPath`) by walking the `MessagePathStructureItem` tree: object elements via
`nextByName`, array elements via `next` + slice/filter syntax, auto-filtering on typical id
fields (`isTypicalFilterName`).

## Performance Notes

1. Virtualization (RawMessagesVirtual): only visible rows in the DOM
2. Lazy expansion: collapsed subtrees are never flattened
3. Typed-array conversion is cached per instance in a `WeakMap` (both panels)
4. `flattenTreeData` is memoized on `data` + `expandedNodes`
5. Latest-per-render-tick sampling — no message accumulation
6. `measureElement` + `useAnimationFrameWithResizeObserver` for dynamic heights without
   ResizeObserver loop errors

## Key Files
- `packages/suite-base/src/panels/RawMessages/index.tsx`
- `packages/suite-base/src/panels/RawMessagesVirtual/RawMessagesVirtual.tsx`
- `packages/suite-base/src/panels/RawMessagesVirtual/VirtualizedTree.tsx`
- `packages/suite-base/src/panels/RawMessagesVirtual/flattenTreeData.ts`
- `packages/suite-base/src/panels/RawMessagesVirtual/constants.ts`
- `packages/suite-base/src/panels/RawMessagesCommon/` (see table above)

## Skills Reference
- Message-path syntax, value actions and field navigation: [message-path](../message-path/SKILL.md)
- Virtualization and rendering performance: [performance](../performance/SKILL.md)
